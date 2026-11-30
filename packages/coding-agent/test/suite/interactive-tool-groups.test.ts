import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { getKeybindings, setKeybindings, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { InMemorySettingsStorage, type Settings, SettingsManager } from "../../src/core/settings-manager.ts";
import type { AgentToolResult, ExtensionFactory } from "../../src/index.ts";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";
import { createHarness, type Harness, type HarnessOptions } from "./harness.ts";

function probe(
	result: AgentToolResult = { content: [{ type: "text", text: "result" }], details: undefined },
): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: "probe",
			label: "Probe",
			description: "Exercise the tool display",
			parameters: Type.Object({}),
			execute: async () => result,
			renderResult: (_result, { expanded }) => new Text(expanded ? "PROBE_DETAIL" : "PROBE_PREVIEW", 0, 0),
		});
	};
}

afterEach(() => vi.unstubAllEnvs());

async function withInteractive<T>(harness: Harness, run: (terminal: VirtualTerminal) => Promise<T>): Promise<T> {
	vi.stubEnv("PI_CODING_AGENT_DIR", harness.tempDir);
	const previousKeybindings = getKeybindings();
	const terminal = new VirtualTerminal(110, 42);
	const runtime = new AgentSessionRuntime(
		harness.session,
		{
			cwd: harness.sessionManager.getCwd(),
			agentDir: harness.tempDir,
			modelRuntime: harness.session.modelRuntime,
			settingsManager: harness.settingsManager,
			resourceLoader: harness.session.resourceLoader,
			diagnostics: [],
		},
		async () => {
			throw new Error("The fixture opens resumed sessions separately");
		},
	);
	const mode = new InteractiveMode(runtime, { terminal });
	try {
		await mode.init();
		return await run(terminal);
	} finally {
		mode.stop("resume-hint");
		await runtime.dispose();
		setKeybindings(previousKeybindings);
		harness.cleanup();
	}
}

async function runProbe(harness: Harness): Promise<void> {
	harness.setResponses([
		fauxAssistantMessage([fauxToolCall("probe", {})], { stopReason: "toolUse" }),
		fauxAssistantMessage("Probe complete."),
	]);
	await harness.session.prompt("Run the probe");
}

async function view(terminal: VirtualTerminal): Promise<string> {
	await terminal.waitForRender();
	return (await terminal.flushAndGetViewport()).join("\n");
}

async function cycleSetting(terminal: VirtualTerminal, label: string): Promise<void> {
	terminal.sendInput("/settings");
	terminal.sendInput("\r");
	await terminal.waitForRender();
	for (const ch of label) terminal.sendInput(ch);
	terminal.sendInput("\r");
	terminal.sendInput("\x1b");
}

async function recordAndReplay(
	options: Omit<HarnessOptions, "sessionManager">,
	run: (harness: Harness) => Promise<void>,
) {
	const cwd = mkdtempSync(join(tmpdir(), "pi-tool-group-replay-"));
	try {
		const sessionDir = join(cwd, "sessions");
		const sessionManager = SessionManager.create(cwd, sessionDir);
		const live = await createHarness({ ...options, sessionManager });
		const liveScreen = await withInteractive(live, async (terminal) => {
			await run(live);
			return view(terminal);
		});
		const file = sessionManager.getSessionFile();
		if (!file) throw new Error("The fixture did not save a session");
		const replay = await createHarness({ ...options, sessionManager: SessionManager.open(file, sessionDir) });
		return { live: liveScreen, replay: await withInteractive(replay, view) };
	} finally {
		rmSync(cwd, { recursive: true });
	}
}

describe("InteractiveMode tool groups", () => {
	it("preserves the chronological compaction boundary on replay", async () => {
		const sessionManager = SessionManager.inMemory();
		const first = fauxToolCall("probe", {});
		const second = fauxToolCall("probe", {});
		const firstKept = sessionManager.appendMessage(fauxAssistantMessage([first], { stopReason: "toolUse" }));
		sessionManager.appendMessage({
			role: "toolResult",
			toolCallId: first.id,
			toolName: first.name,
			content: [],
			isError: false,
			timestamp: 1,
		});
		sessionManager.appendCompaction("Recorded compaction summary", firstKept, 3000);
		sessionManager.appendMessage(fauxAssistantMessage([fauxThinking(""), second], { stopReason: "toolUse" }));
		sessionManager.appendMessage({
			role: "toolResult",
			toolCallId: second.id,
			toolName: second.name,
			content: [],
			isError: false,
			timestamp: 2,
		});
		const harness = await createHarness({
			sessionManager,
			settings: { quietStartup: true, toolCallDisplay: "collapsed" },
			extensionFactories: [probe()],
		});
		await withInteractive(harness, async (terminal) => {
			const screen = await view(terminal);
			const rows = screen.split("\n").filter((line) => line.trimStart().startsWith("▸"));
			expect(rows).toHaveLength(2);
			expect(rows.every((line) => line.includes("· 1 call ·"))).toBe(true);
			expect(screen.indexOf("[compaction]")).toBeGreaterThanOrEqual(0);
			expect(screen.indexOf("[compaction]")).toBeLessThan(screen.indexOf(rows[0]));
		});
	});

	it("keeps a late visible custom entry between tool groups live and on resume", async () => {
		const second = fauxToolCall("probe", {});
		let written = false;
		const insertEntry: ExtensionFactory = (pi) => {
			pi.registerEntryRenderer("fixture-divider", () => new Text("VISIBLE_ENTRY", 0, 0));
			pi.on("message_update", ({ message }) => {
				if (
					written ||
					message.role !== "assistant" ||
					!message.content.some((part) => part.type === "toolCall" && part.id === second.id)
				)
					return;
				written = true;
				pi.appendEntry("fixture-divider");
			});
		};
		const { live, replay } = await recordAndReplay(
			{
				settings: { quietStartup: true, toolCallDisplay: "collapsed" },
				extensionFactories: [probe(), insertEntry],
			},
			async (harness) => {
				harness.setResponses([
					fauxAssistantMessage([fauxToolCall("probe", {})], { stopReason: "toolUse" }),
					fauxAssistantMessage([fauxThinking(""), second], { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				]);
				await harness.session.prompt("Test the custom entry");
			},
		);
		for (const screen of [live, replay]) {
			const rows = screen
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line.startsWith("▸") || line === "VISIBLE_ENTRY");
			expect(rows).toEqual([
				expect.stringContaining("Tool activity · 1 call ·"),
				"VISIBLE_ENTRY",
				expect.stringContaining("Tool activity · 1 call ·"),
			]);
		}
	});

	it("preserves transient rows in their original tool slots across display changes", async () => {
		const second = fauxToolCall("probe", {});
		let notified = false;
		const insertNotice: ExtensionFactory = (pi) => {
			pi.on("message_update", ({ message }, ctx) => {
				if (
					notified ||
					message.role !== "assistant" ||
					!message.content.some((part) => part.type === "toolCall" && part.id === second.id)
				)
					return;
				notified = true;
				ctx.ui.notify("TRANSIENT_NOTICE");
			});
		};
		const harness = await createHarness({
			settings: { quietStartup: true, toolCallDisplay: "preview" },
			extensionFactories: [probe(), insertNotice],
		});
		await withInteractive(harness, async (terminal) => {
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("probe", {}), second], { stopReason: "toolUse" }),
				fauxAssistantMessage("Done."),
			]);
			await harness.session.prompt("Test a transient notice");
			const assertOrder = (screen: string, marker: string) => {
				const first = screen.indexOf(marker);
				const notice = screen.indexOf("TRANSIENT_NOTICE");
				expect(first).toBeGreaterThanOrEqual(0);
				expect(notice).toBeGreaterThan(first);
				expect(screen.lastIndexOf(marker)).toBeGreaterThan(notice);
			};
			assertOrder(await view(terminal), "PROBE_PREVIEW");
			await cycleSetting(terminal, "Tool calls");
			assertOrder(await view(terminal), "Tool activity · 1 call");
			await cycleSetting(terminal, "Tool calls");
			await cycleSetting(terminal, "Tool calls");
			assertOrder(await view(terminal), "PROBE_PREVIEW");
		});
	});

	it.each(["insert prose", "drop the second call"])(
		"reconciles streamed tool cards when the final message will %s",
		async (edit) => {
			const insertProse: ExtensionFactory = (pi) => {
				pi.on("message_end", ({ message }) => {
					if (message.role !== "assistant") return;
					const [first, second] = message.content.filter((part) => part.type === "toolCall");
					if (!first || !second) return;
					const content =
						edit === "insert prose"
							? [first, { type: "text" as const, text: "Final prose between calls" }, second]
							: [first];
					return { message: { ...message, content } };
				});
			};
			const { live, replay } = await recordAndReplay(
				{
					settings: { quietStartup: true, toolCallDisplay: "collapsed" },
					extensionFactories: [probe(), insertProse],
				},
				async (harness) => {
					harness.setResponses([
						fauxAssistantMessage([fauxToolCall("probe", {}), fauxToolCall("probe", {})], {
							stopReason: "toolUse",
						}),
						fauxAssistantMessage("Done."),
					]);
					await harness.session.prompt("Test final grouping");
				},
			);
			for (const screen of [live, replay]) {
				const rows = screen
					.split("\n")
					.map((line) => line.trim())
					.filter((line) => line.startsWith("▸") || line.includes("Final prose"));
				const result = expect.stringContaining("Tool activity · 1 call · 0 failed");
				expect(rows).toEqual(edit === "insert prose" ? [result, "Final prose between calls", result] : [result]);
			}
		},
	);

	it("does not count a skipped sequential call as pending live or on resume", async () => {
		let abort!: () => void;
		const slowProbe: ExtensionFactory = (pi) => {
			pi.registerTool({
				name: "slow_probe",
				label: "Slow probe",
				description: "Wait for the fixture to abort",
				parameters: Type.Object({}),
				execute: async () => {
					abort();
					return { content: [{ type: "text", text: "aborted" }], details: undefined };
				},
			});
		};
		const { live, replay } = await recordAndReplay(
			{
				settings: { quietStartup: true, toolCallDisplay: "collapsed" },
				extensionFactories: [slowProbe, probe()],
			},
			async (harness) => {
				harness.session.agent.toolExecution = "sequential";
				harness.session.agent.finishTurn = async () => ({ action: "end" });
				harness.setResponses([
					fauxAssistantMessage([fauxToolCall("slow_probe", {}), fauxToolCall("probe", {})], {
						stopReason: "toolUse",
					}),
				]);
				abort = () => harness.session.agent.abort();
				await harness.session.prompt("Start probes");
				expect(harness.eventsOfType("tool_execution_end").map((event) => event.toolName)).toEqual([
					"slow_probe",
					"probe",
				]);
			},
		);
		for (const screen of [live, replay]) {
			const summary = screen.split("\n").find((line) => line.includes("· 2 calls"));
			// Since #9986 the abort answers the skipped call with an "Operation aborted" error result.
			expect(summary).toContain("1 failed");
			expect(summary).not.toContain("pending");
		}
	});

	it("renders a details-only tool result consistently live and on resume", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "pi-tool-group-replay-"));
		try {
			const sessionDir = join(cwd, "sessions");
			const sessionManager = SessionManager.create(cwd, sessionDir);
			const settings: Partial<Settings> = {
				quietStartup: true,
				toolCallDisplay: "collapsed",
				terminal: { showImages: false },
			};
			const detailsOnly = { details: undefined } as unknown as AgentToolResult;
			const extensionFactories = [probe(detailsOnly)];
			const live = await createHarness({ sessionManager, settings, extensionFactories });
			const liveSummary = await withInteractive(live, async (terminal) => {
				await runProbe(live);
				const screen = await view(terminal);
				const summary = screen
					.split("\n")
					.find((line) => line.includes("Tool activity · 1 call"))
					?.trim();
				expect(summary).toContain("0 failed");
				expect(summary).toContain("≈0 result tokens");
				return summary;
			});
			const file = sessionManager.getSessionFile();
			if (!file) throw new Error("The fixture did not save a session");
			const replay = await createHarness({
				sessionManager: SessionManager.open(file, sessionDir),
				settings,
				extensionFactories,
			});
			await withInteractive(replay, async (terminal) => {
				const screen = await view(terminal);
				expect(
					screen
						.split("\n")
						.find((line) => line.includes("Tool activity · 1 call"))
						?.trim(),
				).toBe(liveSummary);
			});
		} finally {
			rmSync(cwd, { recursive: true });
		}
	});

	it("keeps the project tool display active when changing the user preference", async () => {
		const storage = new InMemorySettingsStorage();
		storage.withLock("global", () => JSON.stringify({ quietStartup: true, toolCallDisplay: "preview" }));
		storage.withLock("project", () => JSON.stringify({ toolCallDisplay: "collapsed" }));
		const settingsManager = SettingsManager.fromStorage(storage);
		const harness = await createHarness({ settingsManager, extensionFactories: [probe()] });
		await withInteractive(harness, async (terminal) => {
			await runProbe(harness);
			expect(await view(terminal)).toContain("Tool activity · 1 call");
			await cycleSetting(terminal, "Tool calls");
			await settingsManager.flush();
			let userSettings: string | undefined;
			storage.withLock("global", (current) => {
				userSettings = current;
				return undefined;
			});
			expect(userSettings).toContain('"toolCallDisplay": "expanded"');
			expect(settingsManager.getToolCallDisplay()).toBe("collapsed");
			const screen = await view(terminal);
			expect(screen).toContain("Tool activity · 1 call");
			expect(screen).not.toContain("PROBE_DETAIL");
		});
	});

	it.each([
		{ display: "expanded" as const, regularDetail: false, fullscreenRow: "PROBE_DETAIL" },
		{ display: "collapsed" as const, regularDetail: true, fullscreenRow: "Tool activity · 1 call" },
	])(
		"keeps fullscreen $display configured after regular Ctrl+O",
		async ({ display, regularDetail, fullscreenRow }) => {
			const harness = await createHarness({
				settings: { quietStartup: true, tuiMode: "regular", toolCallDisplay: display },
				extensionFactories: [probe()],
			});
			await withInteractive(harness, async (terminal) => {
				await runProbe(harness);
				expect(await view(terminal)).toContain("PROBE_PREVIEW");
				terminal.sendInput("\x0f");
				expect(await view(terminal)).toContain("PROBE_DETAIL");
				if (!regularDetail) {
					terminal.sendInput("\x0f");
					expect(await view(terminal)).toContain("PROBE_PREVIEW");
				}
				await cycleSetting(terminal, "TUI mode");
				const fullscreen = await view(terminal);
				expect(fullscreen).toContain("TUI mode: fullscreen");
				expect(fullscreen).toContain(fullscreenRow);
				if (display === "collapsed") expect(fullscreen).not.toContain("PROBE_DETAIL");
			});
		},
	);
});
