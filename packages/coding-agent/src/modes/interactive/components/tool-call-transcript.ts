import { Container, Spacer, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { AssistantMessageComponent, type AssistantTranscriptPart } from "./assistant-message.ts";
import { ToolExecutionComponent } from "./tool-execution.ts";
import { ToolExecutionGroup } from "./tool-execution-group.ts";

interface TranscriptOptions {
	grouped: () => boolean;
	expanded: () => boolean;
	outputPad: () => number;
}

interface PartCursor {
	parts: readonly AssistantTranscriptPart[];
	index: number;
}

/** Keep the original chat slots and project only assistant/tool rows when grouping is enabled. */
export class ToolCallTranscript extends Container {
	private cards = new WeakMap<AssistantMessageComponent, readonly ToolExecutionComponent[]>();
	private owners = new WeakMap<ToolExecutionComponent, AssistantMessageComponent>();
	private groups = new WeakMap<ToolExecutionComponent, ToolExecutionGroup>();
	private groupedView = new Container();
	private options: TranscriptOptions;

	constructor(options: TranscriptOptions) {
		super();
		this.options = options;
	}

	getToolCards(assistant: AssistantMessageComponent): readonly ToolExecutionComponent[] {
		return this.cards.get(assistant) ?? [];
	}

	setToolCards(assistant: AssistantMessageComponent, cards: readonly ToolExecutionComponent[]): void {
		const previous = this.getToolCards(assistant);
		const appendOnly = previous.every((card, i) => card === cards[i]);
		if (appendOnly && previous.length === cards.length) return;
		this.cards.set(assistant, cards);
		for (const card of cards) this.owners.set(card, assistant);
		if (appendOnly) {
			this.children.push(...cards.slice(previous.length));
			return;
		}

		// Match final calls to the existing tool slots; other rows keep their positions.
		let next = 0;
		this.children = this.children.flatMap((child) => {
			if (!(child instanceof ToolExecutionComponent) || this.owners.get(child) !== assistant) return [child];
			return next < cards.length ? [cards[next++]] : [];
		});
		this.children.push(...cards.slice(next));
	}

	override clear(): void {
		super.clear();
		this.resetGroupViews();
	}

	resetGroupViews(): void {
		this.groups = new WeakMap();
		this.groupedView.clear();
	}

	setGroupsOpen(expanded: boolean): void {
		for (const child of this.groupedView.children) {
			if (child instanceof ToolExecutionGroup) child.setOpen(expanded);
		}
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		return this.options.grouped() ? this.groupedView.handleMouse(event) : super.handleMouse(event);
	}

	override render(width: number): readonly string[] {
		if (!this.options.grouped()) return super.render(width);
		this.groupedView.clear();
		const cursors = new Map<AssistantMessageComponent, PartCursor>();
		let run: ToolExecutionComponent[] = [];
		let pending: { calls: ToolExecutionComponent[]; onlyTool: string | undefined } | undefined;
		const appendPending = () => {
			if (!pending) return;
			const anchor = pending.calls[0];
			const padding = this.options.outputPad();
			const group = this.groups.get(anchor) ?? new ToolExecutionGroup(this.options.expanded(), padding);
			this.groups.set(anchor, group);
			group.setOutputPad(padding);
			group.setCalls(pending.calls);
			this.groupedView.addChild(group);
			pending = undefined;
		};
		const finishRun = () => {
			if (run.length === 0) return;
			const first = run[0].getToolName();
			const onlyTool = run.every((card) => card.getToolName() === first) ? first : undefined;
			if (onlyTool !== undefined && pending?.onlyTool === onlyTool) {
				pending.calls.push(...run);
			} else {
				appendPending();
				pending = { calls: run, onlyTool };
			}
			run = [];
		};
		const appendParts = (cursor: PartCursor) => {
			for (; cursor.index < cursor.parts.length; cursor.index++) {
				const part = cursor.parts[cursor.index];
				if (part.kind === "call") return;
				finishRun();
				if (part.kind === "boundary" && part.emptyThinking) continue;
				appendPending();
				if (part.kind === "content") {
					if (part.spacer || this.groupedView.children.at(-1) instanceof ToolExecutionGroup) {
						this.groupedView.addChild(new Spacer(1));
					}
					this.groupedView.addChild(part.component);
				}
			}
		};

		for (const child of this.children) {
			if (child instanceof AssistantMessageComponent) {
				const parts = child.getToolTranscriptParts();
				if (parts) {
					const cursor = { parts, index: 0 };
					cursors.set(child, cursor);
					appendParts(cursor);
					continue;
				}
			} else if (child instanceof ToolExecutionComponent) {
				const owner = this.owners.get(child);
				const cursor = owner && cursors.get(owner);
				if (cursor) {
					run.push(child);
					cursor.index++;
					appendParts(cursor);
					continue;
				}
			}
			finishRun();
			appendPending();
			this.groupedView.addChild(child);
		}
		finishRun();
		appendPending();
		return this.groupedView.render(width);
	}
}
