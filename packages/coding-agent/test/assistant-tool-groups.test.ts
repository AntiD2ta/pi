import { type AssistantMessage, fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { Text, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { describe, expect, test } from "vitest";
import { codemodeRenderers } from "../src/extensions/codemode/renderer.ts";
import { AssistantMessageComponent } from "../src/modes/interactive/components/assistant-message.ts";
import { ToolCallTranscript } from "../src/modes/interactive/components/tool-call-transcript.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { ToolExecutionGroup } from "../src/modes/interactive/components/tool-execution-group.ts";
import { createInteractiveTui } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("assistant tool groups", () => {
	test("summarizes a details-only result from an untyped tool", () => {
		initTheme("dark");
		const ui = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, logDirectory: "/tmp" });
		const call = fauxToolCall("custom_tool", {});
		const tool = new ToolExecutionComponent(
			call.name,
			call.id,
			call.arguments,
			{ showImages: false },
			{ renderResult: () => new Text("details preview") },
			ui,
			"/tmp",
		);
		const group = new ToolExecutionGroup(false, 1);
		group.setCalls([tool]);
		// A JavaScript extension can omit the typed content field.
		const liveResult = { details: {}, isError: false } as unknown as Parameters<
			ToolExecutionComponent["updateResult"]
		>[0];
		tool.updateResult(liveResult);
		expect(stripAnsi(group.render(100).join("\n"))).toContain("Tool activity · 1 call · 0 failed · ≈0 result tokens");
	});

	test("labels mixed activity, sums final results, and shows cards only when expanded", () => {
		initTheme("dark");
		const ui = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, logDirectory: "/tmp" });
		const first = fauxToolCall("read", { path: "one.txt" });
		const second = fauxToolCall("grep", { path: "two.txt", pattern: "private pattern" });
		const firstCard = new ToolExecutionComponent(first.name, first.id, first.arguments, {}, undefined, ui, "/tmp");
		const secondCard = new ToolExecutionComponent(
			second.name,
			second.id,
			second.arguments,
			{},
			undefined,
			ui,
			"/tmp",
		);
		const group = new ToolExecutionGroup(false, 1);
		group.setCalls([firstCard, secondCard]);
		secondCard.updateResult({ content: [{ type: "text", text: "error!" }], isError: true, durationMs: 1800 });
		firstCard.updateResult({ content: [{ type: "text", text: "ignored partial result" }], isError: false }, true);
		const rendered = (width = 110) => stripAnsi(group.render(width).join("\n")).trim();
		expect(rendered()).toBe(
			"▸ Reading files and searching text · 2 calls · 1 failed · 1 pending · 1.8s tool time · ≈2 result tokens",
		);
		firstCard.updateResult({ content: [{ type: "text", text: "Payload" }], isError: false, durationMs: 600 });
		expect(rendered()).toBe(
			"▸ File reads and text searches · 2 calls · 1 failed · 2.4s tool time · ≈4 result tokens",
		);
		expect(group.render(110)[1]).toContain(theme.fg("syntaxOperator", "▸ File reads and text searches"));
		const click: TuiMouseEvent = {
			type: "click",
			button: "left",
			x: 1,
			y: 1,
			screenX: 1,
			screenY: 1,
			width: 110,
			height: 2,
			shift: false,
			alt: false,
			ctrl: false,
			clickCount: 1,
		};
		expect(group.handleMouse(click)?.handled).toBe(true);
		const expanded = rendered();
		expect(expanded).toContain("▾ File reads and text searches");
		expect(expanded).toContain("one.txt");
		expect(expanded).toContain("Payload");
		expect(expanded.indexOf("one.txt")).toBeLessThan(expanded.indexOf("two.txt"));
		expect(group.handleMouse(click)?.handled).toBe(true);
		expect(rendered()).not.toContain("Payload");
		expect(rendered(28)).toContain("2 calls · 1 failed");
		expect(rendered(14)).toContain("1 failed");
	});

	test("opens a codemode preview without expanding its output", () => {
		initTheme("dark");
		const width = 100;
		const ui = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, logDirectory: "/tmp" });
		const call = fauxToolCall("codemode", { code: "text('fixture');" });
		const tool = new ToolExecutionComponent(call.name, call.id, call.arguments, {}, codemodeRenderers, ui, "/tmp");
		const group = new ToolExecutionGroup(false, 1);
		group.setCalls([tool]);
		tool.updateResult({
			content: [
				{
					type: "text",
					text: ["first result", ...Array.from({ length: 24 }, () => "filler"), "last result"].join("\n"),
				},
			],
			isError: false,
		});
		const render = () => group.render(width).map(stripAnsi);
		const click = (y: number, height: number) =>
			group.handleMouse({
				type: "click",
				button: "left",
				x: 3,
				y,
				screenX: 3,
				screenY: y,
				width,
				height,
				shift: false,
				alt: false,
				ctrl: false,
				clickCount: 1,
			})?.handled;
		expect(click(1, render().length)).toBe(true);
		const preview = render();
		const firstResult = preview.findIndex((line) => line.includes("first result"));
		expect(firstResult).toBeGreaterThan(0);
		expect(preview.join("\n")).not.toContain("last result");
		expect(click(firstResult, preview.length)).toBe(true);
		expect(render().join("\n")).toContain("last result");
		group.setOpen(false);
		expect(render().join("\n")).not.toContain("first result");
		group.setOpen(true);
		expect(render().join("\n")).toContain("last result");
	});

	test("joins same-tool groups across empty thinking without absorbing a mixed group", () => {
		initTheme("dark");
		const width = 110;
		const ui = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, logDirectory: "/tmp" });
		const transcript = new ToolCallTranscript({ grouped: () => true, expanded: () => false, outputPad: () => 0 });
		const append = (content: AssistantMessage["content"]) => {
			const message = fauxAssistantMessage(content, { stopReason: "toolUse" });
			const component = new AssistantMessageComponent(message, true, undefined, "", 0);
			transcript.addChild(component);
			const cards = content
				.filter((part) => part.type === "toolCall")
				.map((call) => {
					const card = new ToolExecutionComponent(call.name, call.id, call.arguments, {}, undefined, ui, "/tmp");
					card.updateResult({ content: [{ type: "text", text: "result" }], isError: false, durationMs: 1000 });
					return card;
				});
			transcript.setToolCards(component, cards);
		};
		const marker = { ...fauxThinking(""), thinkingSignature: "opaque fixture" };
		const script = (code: string) => fauxToolCall("codemode", { code });
		append([{ type: "text", text: "About to run scripts" }, script("first script")]);
		append([marker, script("second script"), marker]);
		append([script("third script")]);
		append([marker, script("mixed script")]);
		expect(stripAnsi(transcript.render(width).join("\n"))).toContain("Script runs · 4 calls");
		// The group after the last marker becomes mixed in a later assistant turn.
		append([fauxToolCall("bash", { command: "fixture" })]);

		const lines = transcript.render(width).map((line) => stripAnsi(line).trim());
		expect(lines).toEqual([
			"",
			"About to run scripts",
			"",
			"▸ Script runs · 3 calls · 0 failed · 3.0s tool time · ≈6 result tokens",
			"",
			"▸ Script runs and shell commands · 2 calls · 0 failed · 2.0s tool time · ≈4 result tokens",
		]);
		expect(
			transcript.handleMouse({
				type: "click",
				button: "left",
				x: 3,
				y: 3,
				screenX: 3,
				screenY: 3,
				width,
				height: lines.length,
				shift: false,
				alt: false,
				ctrl: false,
				clickCount: 1,
			})?.handled,
		).toBe(true);
		const expanded = stripAnsi(transcript.render(width).join("\n"));
		expect(expanded.indexOf("first script")).toBeGreaterThan(0);
		expect(expanded.indexOf("second script")).toBeGreaterThan(expanded.indexOf("first script"));
		expect(expanded.indexOf("third script")).toBeGreaterThan(expanded.indexOf("second script"));
		expect(expanded).not.toContain("mixed script");
	});

	test.each([
		{ name: "empty thinking", block: fauxThinking(" "), groups: 1 },
		{ name: "hidden non-empty thinking", block: fauxThinking("reasoning"), groups: 2 },
		{ name: "redacted thinking", block: { ...fauxThinking(""), redacted: true }, groups: 2 },
		{ name: "assistant prose", block: { type: "text" as const, text: "prose" }, groups: 2 },
	])("applies the boundary for $name within one message", ({ block, groups }) => {
		initTheme("dark");
		const ui = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, logDirectory: "/tmp" });
		const message = fauxAssistantMessage(
			[fauxToolCall("read", { path: "one" }), block, fauxToolCall("read", { path: "two" })],
			{ stopReason: "toolUse" },
		);
		const transcript = new ToolCallTranscript({ grouped: () => true, expanded: () => false, outputPad: () => 0 });
		const component = new AssistantMessageComponent(message, true, undefined, "", 0);
		transcript.addChild(component);
		transcript.setToolCards(
			component,
			message.content
				.filter((part) => part.type === "toolCall")
				.map((call) => new ToolExecutionComponent(call.name, call.id, call.arguments, {}, undefined, ui, "/tmp")),
		);
		const summaries = transcript
			.render(80)
			.map(stripAnsi)
			.filter((line) => line.startsWith("▸ Reading files"));
		expect(summaries).toHaveLength(groups);
	});

	test("preserves the original row objects when changing the presentation", () => {
		initTheme("dark");
		const ui = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, logDirectory: "/tmp" });
		let grouped = false;
		const transcript = new ToolCallTranscript({ grouped: () => grouped, expanded: () => false, outputPad: () => 0 });
		const first = fauxToolCall("read", { path: "one" });
		const second = fauxToolCall("read", { path: "two" });
		const firstCard = new ToolExecutionComponent(first.name, first.id, first.arguments, {}, undefined, ui, "/tmp");
		const secondCard = new ToolExecutionComponent(
			second.name,
			second.id,
			second.arguments,
			{},
			undefined,
			ui,
			"/tmp",
		);
		const assistant = new AssistantMessageComponent(fauxAssistantMessage([first, second], { stopReason: "toolUse" }));
		const transient = new Text("Transient row", 0, 0);
		transcript.addChild(assistant);
		transcript.setToolCards(assistant, [firstCard]);
		transcript.addChild(transient);
		transcript.setToolCards(assistant, [firstCard, secondCard]);
		const rows = [...transcript.children];
		const preview = transcript.render(80);
		grouped = true;
		const collapsed = transcript.render(80).map(stripAnsi);
		expect(collapsed.filter((line) => line.includes("Reading files"))).toHaveLength(2);
		grouped = false;
		expect(transcript.render(80)).toEqual(preview);
		expect(transcript.children.every((row, i) => row === rows[i])).toBe(true);
		expect(transcript.children[2]).toBe(transient);
	});

	test("keeps groups in content order and splits at hidden thinking and text", () => {
		initTheme("dark");
		const ui = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, logDirectory: "/tmp" });
		const message = fauxAssistantMessage(
			[
				fauxToolCall("read", { path: "first" }),
				fauxToolCall("read", { path: "second" }),
				fauxThinking("hidden boundary"),
				fauxToolCall("bash", { command: "private command" }),
				{ type: "text", text: "Visible boundary" },
				fauxToolCall("custom_tool", { path: "fourth" }),
				fauxThinking("another hidden boundary"),
				fauxToolCall("find", { pattern: "*.ts" }),
				fauxToolCall("edit", { path: "fourth" }),
				fauxToolCall("ls", { path: "fourth" }),
			],
			{ stopReason: "toolUse" },
		);
		const transcript = new ToolCallTranscript({ grouped: () => true, expanded: () => false, outputPad: () => 0 });
		const component = new AssistantMessageComponent(message, true, undefined, "", 0);
		transcript.addChild(component);
		transcript.setToolCards(
			component,
			message.content
				.filter((part) => part.type === "toolCall")
				.map((call) => new ToolExecutionComponent(call.name, call.id, call.arguments, {}, undefined, ui, "/tmp")),
		);
		const lines = transcript.render(80).map((line) => stripAnsi(line).trim());
		expect(lines[lines.indexOf("Visible boundary") + 1]).toBe("");
		expect(lines.filter(Boolean)).toEqual([
			"▸ Reading files · 2 calls · 2 pending",
			"▸ Running shell commands · 1 call · 1 pending",
			"Visible boundary",
			"▸ Running tools · 1 call · 1 pending",
			"▸ Running tools · 3 calls · 3 pending",
		]);
	});
});
