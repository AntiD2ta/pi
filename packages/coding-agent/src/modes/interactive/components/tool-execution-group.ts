import { Container, MouseRegion, Spacer, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatToolDuration } from "../../../core/tools/render-utils.ts";
import { theme } from "../theme/theme.ts";
import { formatTokens } from "./footer.ts";
import type { ToolExecutionComponent } from "./tool-execution.ts";

type ToolActivity = readonly [working: string, settled: string];

const SHELL_ACTIVITY: ToolActivity = ["running shell commands", "shell commands"];
const GENERIC_ACTIVITY: ToolActivity = ["running tools", "tool activity"];
const TOOL_ACTIVITIES = new Map<string, ToolActivity>([
	["read", ["reading files", "file reads"]],
	["grep", ["searching text", "text searches"]],
	["find", ["finding files", "file searches"]],
	["ls", ["listing directories", "directory listings"]],
	["edit", ["editing files", "file edits"]],
	["write", ["writing files", "file writes"]],
	["bash", SHELL_ACTIVITY],
	["powershell", SHELL_ACTIVITY],
	["codemode", ["running scripts", "script runs"]],
]);

/** A consecutive run of tool calls, with a clickable summary above its existing cards. */
export class ToolExecutionGroup extends Container {
	private calls: readonly ToolExecutionComponent[] = [];
	private activities = new Set<ToolActivity>();
	private details = new Container();
	private label: Text;
	private expanded: boolean;
	private padding: number;

	constructor(expanded: boolean, padding: number) {
		super();
		this.expanded = expanded;
		this.padding = padding;
		this.label = new Text("", padding, 0);
		this.addChild(new Spacer(1));
		this.addChild(
			new MouseRegion(this.label, (event) => {
				if (event.type !== "click" || event.button !== "left") return undefined;
				this.setOpen(!this.expanded);
				return { handled: true };
			}),
		);
		if (expanded) this.addChild(this.details);
	}

	setCalls(calls: readonly ToolExecutionComponent[]): void {
		if (this.calls.length === calls.length && this.calls.every((call, i) => call === calls[i])) return;
		this.calls = calls;
		this.activities.clear();
		for (const call of calls) this.activities.add(TOOL_ACTIVITIES.get(call.getToolName()) ?? GENERIC_ACTIVITY);
	}

	setOpen(expanded: boolean): void {
		if (expanded === this.expanded) return;
		this.expanded = expanded;
		if (expanded) this.addChild(this.details);
		else {
			this.removeChild(this.details);
			this.details.clear();
		}
	}

	setOutputPad(padding: number): void {
		if (this.padding === padding) return;
		this.padding = padding;
		this.label.setPaddingX(padding);
	}

	override render(width: number): readonly string[] {
		if (this.expanded) this.details.clear();
		const count = this.calls.length;
		let finished = 0;
		let incomplete = 0;
		let failed = 0;
		let duration = 0;
		let timed = 0;
		let tokens = 0;
		for (const tool of this.calls) {
			if (this.expanded) this.details.addChild(tool);
			const summary = tool.getSummary();
			if (!summary) continue;
			if (summary.kind === "incomplete") {
				incomplete++;
				continue;
			}
			finished++;
			if (summary.isError) failed++;
			if (summary.durationMs !== undefined) {
				timed++;
				duration += summary.durationMs;
			}
			tokens += summary.resultTokens;
		}
		const pending = count - finished - incomplete;
		const callCount = theme.fg("muted", `${count} call${count === 1 ? "" : "s"}`);
		const failures = failed || !pending ? theme.fg(failed ? "error" : "muted", `${failed} failed`) : "";
		const progress = pending ? theme.fg("muted", `${pending} pending`) : "";
		const separator = " · ";
		const skipped = incomplete ? theme.fg("muted", `${incomplete} incomplete`) : "";
		const facts = [callCount, failures, progress, skipped].filter(Boolean);
		const contentWidth = Math.max(1, width - 2 * this.padding);
		const titleWidth = contentWidth - visibleWidth(facts.join(separator)) - separator.length;
		const marker = this.expanded ? "▾" : "▸";
		const showActivity = titleWidth > 2;
		const title = theme.fg(
			"syntaxOperator",
			showActivity ? truncateToWidth(`${marker} ${this.getActivityLabel(pending > 0)}`, titleWidth) : marker,
		);
		// If the title has no room, show failures before other stats.
		const fields = !showActivity && failed ? [failures, callCount, progress, skipped].filter(Boolean) : facts;
		if (timed) {
			const coverage = timed < finished ? ` (${timed}/${finished} timed)` : "";
			fields.push(theme.fg("muted", `${formatToolDuration(duration)} tool time${coverage}`));
		}
		if (finished) fields.push(theme.fg("muted", `≈${formatTokens(tokens)} result tokens`));
		let label = title;
		for (const field of fields) {
			const joiner = !showActivity && label === title ? " " : separator;
			const candidate = label + joiner + field;
			if (visibleWidth(candidate) <= contentWidth) label = candidate;
		}
		this.label.setText(label);
		return super.render(width);
	}

	private getActivityLabel(working: boolean): string {
		const activities =
			this.activities.has(GENERIC_ACTIVITY) || this.activities.size > 2 ? [GENERIC_ACTIVITY] : this.activities;
		const text = Array.from(activities, (activity) => activity[working ? 0 : 1]).join(" and ");
		return text.charAt(0).toUpperCase() + text.slice(1);
	}
}
