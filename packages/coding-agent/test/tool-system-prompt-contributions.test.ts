import { Type } from "typebox";
import { describe, expect, test } from "vitest";
import type { ToolDefinition } from "../src/core/extensions/types.ts";
import { bashToolSystemPromptContribution, createBashTool, createBashToolDefinition } from "../src/core/tools/bash.ts";
import { createEditTool, createEditToolDefinition, editToolSystemPromptContribution } from "../src/core/tools/edit.ts";
import { createFindTool, createFindToolDefinition, findToolSystemPromptContribution } from "../src/core/tools/find.ts";
import { createGrepTool, createGrepToolDefinition, grepToolSystemPromptContribution } from "../src/core/tools/grep.ts";
import { createLsTool, createLsToolDefinition, lsToolSystemPromptContribution } from "../src/core/tools/ls.ts";
import {
	createPowerShellTool,
	createPowerShellToolDefinition,
	powershellToolSystemPromptContribution,
} from "../src/core/tools/powershell.ts";
import { createReadTool, createReadToolDefinition, readToolSystemPromptContribution } from "../src/core/tools/read.ts";
import { wrapToolDefinition } from "../src/core/tools/tool-definition-wrapper.ts";
import {
	createWriteTool,
	createWriteToolDefinition,
	writeToolSystemPromptContribution,
} from "../src/core/tools/write.ts";
import { codemodeToolSystemPromptContribution, createCodemodeTool } from "../src/extensions/codemode/tool.ts";

const cases = [
	["read", readToolSystemPromptContribution, createReadToolDefinition, createReadTool],
	["bash", bashToolSystemPromptContribution, createBashToolDefinition, createBashTool],
	["powershell", powershellToolSystemPromptContribution, createPowerShellToolDefinition, createPowerShellTool],
	["edit", editToolSystemPromptContribution, createEditToolDefinition, createEditTool],
	["write", writeToolSystemPromptContribution, createWriteToolDefinition, createWriteTool],
	["grep", grepToolSystemPromptContribution, createGrepToolDefinition, createGrepTool],
	["find", findToolSystemPromptContribution, createFindToolDefinition, createFindTool],
	["ls", lsToolSystemPromptContribution, createLsToolDefinition, createLsTool],
] as const;

describe("built-in tool system prompt contributions", () => {
	test.each(cases)(
		"keeps the %s tool definition aligned with its contribution",
		(_name, contribution, createDefinition) => {
			const definition = createDefinition("/workspace");

			expect(definition.promptSnippet).toBe(contribution.snippet);
			expect(definition.promptGuidelines ?? []).toEqual(contribution.guidelines);
		},
	);

	test.each([
		["bash", createBashToolDefinition],
		["powershell", createPowerShellToolDefinition],
	] as const)("keeps %s session-environment guidance conditional", (_name, createDefinition) => {
		const definition = createDefinition("/workspace", { exposeSessionEnvironment: false });

		expect(definition.promptGuidelines).toBeUndefined();
	});
});

describe("wrapped tool prompt metadata", () => {
	test.each(cases)(
		"keeps the %s tool aligned with its contribution once wrapped",
		(_name, contribution, _createDefinition, createTool) => {
			const tool = createTool("/workspace");

			expect(tool.promptSnippet).toBe(contribution.snippet);
			expect(tool.promptGuidelines ?? []).toEqual(contribution.guidelines);
		},
	);

	test("keeps the codemode tool aligned with its contribution once wrapped", () => {
		const tool = createCodemodeTool();

		expect(tool.promptSnippet).toBe(codemodeToolSystemPromptContribution.snippet);
		expect(tool.promptGuidelines).toEqual(codemodeToolSystemPromptContribution.guidelines);
	});

	test("carries the prompt metadata of any definition onto its wrapped tool", () => {
		const definition: ToolDefinition = {
			name: "custom_tool",
			label: "Custom Tool",
			description: "A custom tool",
			promptSnippet: "Run the custom tool",
			promptGuidelines: ["Use custom_tool for custom work."],
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
		};

		const tool = wrapToolDefinition(definition);

		expect(tool.promptSnippet).toBe("Run the custom tool");
		expect(tool.promptGuidelines).toEqual(["Use custom_tool for custom work."]);
	});
});
