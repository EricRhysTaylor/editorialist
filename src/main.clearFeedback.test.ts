import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MatchEngine } from "./core/MatchEngine";
import { createReviewBlock, noteContainsReviewBlock } from "./core/ReviewBlockFormat";
import { ReviewEngine } from "./core/ReviewEngine";
import { SuggestionParser } from "./core/SuggestionParser";
import EditorialistPlugin from "./main";
import type { ReviewSweepRegistryEntry } from "./models/ReviewImport";
import { ReviewBatchProcessor, type ReviewBatchProcessorHost } from "./orchestrators/ReviewBatchProcessor";
import { ContributorDirectory } from "./state/ContributorDirectory";
import { openEditorialistChoiceModal, type EditorialistChoiceModalOptions } from "./ui/EditorialistChoiceModal";

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
}));
vi.mock("./ui/EditorialistChoiceModal", () => ({ openEditorialistChoiceModal: vi.fn() }));

const WARNING = "Clear feedback from scenes?";
const EDITOR = "Reviewer: Morgan Lee\nReviewerType: copy-editor";
const MODEL = "Reviewer: GPT-5.4\nReviewerType: ai-editor";
const AUTHOR = "Reviewer: June\nReviewerType: author";
const EDIT = "=== EDIT ===\nOriginal: She grinned widely.\nRevised: She smiled.";
const MEMO = "=== MEMO ===\nBody: A strong opening.";

// Every action that takes a pass's feedback out of the scenes. Settings asks its own question before it calls the plugin.
const COMMANDS = {
	"Clear feedback from scenes": (plugin: EditorialistPlugin) => plugin.endCurrentReviewRound(),
	"Clean review blocks": (plugin: EditorialistPlugin) => plugin.cleanupCompletedSweepReviewBlocks(),
	"Clean resolved passes": (plugin: EditorialistPlugin) => plugin.cleanReadyBatches(),
	"Clean in Recent Reviews": (plugin: EditorialistPlugin, ids: string[]) => plugin.cleanupReviewBatchesById(ids),
	"Clean on one scene": (plugin: EditorialistPlugin) => plugin.cleanSceneReviewNote("Book/1.md"),
	"Clean all scenes in Settings": (plugin: EditorialistPlugin) => plugin.cleanupAllSceneReviewNotes(),
	"Clean completed scenes in Settings": (plugin: EditorialistPlugin) => plugin.cleanupCompletedSceneReviewNotes(),
};
type Command = keyof typeof COMMANDS;
const EVERY_COMMAND = Object.keys(COMMANDS) as Command[];
const FIRST_QUESTION: Partial<Record<Command, string>> = {
	"Clear feedback from scenes": "Clear this feedback?", "Clean review blocks": "Clean review blocks?", "Clean resolved passes": "Clean review blocks?",
	"Clean in Recent Reviews": "Clean review blocks?", "Clean on one scene": "Clean review blocks?",
};

// One command, run on a book of one-scene passes; `answers` maps each dialog's title to the button chosen.
async function run(command: Command, passes: { reviewer: string; status?: string; entry?: string; scene?: number }[], answers: Record<string, string | null> = {}) {
	const texts = new Map<string, string>();
	const entries = new Map<string, ReviewSweepRegistryEntry>();
	passes.forEach(({ reviewer, status = "completed", entry = EDIT, scene }, index) => {
		const batchId = `pass-${index + 1}`, path = `Book/${scene ?? index + 1}.md`;
		texts.set(path, `${texts.get(path) ?? "She smiled."}\n\n${createReviewBlock(`${reviewer}\nBatchId: ${batchId}\nImportedBy: Editorialist\n\n${entry}`)}`);
		entries.set(batchId, { batchId, status, importedNotePaths: [path], sceneOrder: [path], importedAt: 1, totalSuggestions: 1 } as unknown as ReviewSweepRegistryEntry);
	});
	const files = new Map([...texts.keys()].map((path) => [path, Object.assign(new TFile(), { path })]));
	const app = {
		workspace: { getLeavesOfType: () => [] },
		vault: {
			getAbstractFileByPath: (path: string) => files.get(path) ?? null,
			read: async (file: TFile) => texts.get(file.path), cachedRead: async (file: TFile) => texts.get(file.path),
			process: async (file: TFile, change: (text: string) => string) => { texts.set(file.path, change(texts.get(file.path)!)); },
		},
	};
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	Object.assign(plugin, {
		app,
		reviewEngine: new ReviewEngine(new SuggestionParser(new ContributorDirectory()), new MatchEngine()),
		registry: {
			getSweepRegistryEntries: () => [...entries.values()], syncSceneInventory: async () => {}, rereadSceneInventory: async () => {}, applyPersistedReviewState: (value: unknown) => value, getSceneIdForNotePath: () => null, getEditorReplies: () => ({}),
			updateSweepRegistry: async (id: string, updates: object) => { Object.assign(entries.get(id)!, updates); },
		},
		store: { getCompletedSweep: () => null, setAppliedReview: () => {} },
		getActiveBookScopeInfo: () => ({ sourceFolder: "Book", label: "Book" }),
		getEndableRoundBatches: () => [...entries.values()], getSweepRegistryEntry: (id: string) => entries.get(id) ?? null,
		getBatchDecisionStats: () => ({ accepted: 1, rejected: 0, rewritten: 0, deferred: 0 }),
		getGuidedSweep: () => null, getCurrentBatchId: () => null, getNoteContextByPath: () => null, resolveOpenNoteText: () => null,
		getNoteDisplayLabel: (path: string) => path, savePluginData: async () => {},
		resyncSessionForActiveNote: () => {}, refreshReviewPanel: () => {},
		manuscriptPathSet: () => new Set(texts.keys()), syncSceneReviewIndex: async () => {},
		getSceneReviewRecords: () => [...texts.keys()].map((notePath) => ({ notePath, status: "completed", batchCount: 1 })),
	});
	Object.assign(plugin, {
		batchProcessor: new ReviewBatchProcessor({
			app, getNoteContextByPath: () => null, getGuidedSweep: () => null,
			getResolvedCompletedSweepState: () => ({ batchId: "pass-1" }),
			getSweepRegistryEntry: (id: string) => entries.get(id) ?? null,
			getBatchDecisionStats: (id: string) => plugin.getBatchDecisionStats(id),
			updateSweepRegistry: async (id: string, updates: object) => { Object.assign(entries.get(id)!, updates); },
			syncSceneInventory: async () => {}, resyncSessionForActiveNote: () => {},
			openChoiceModal: (options: EditorialistChoiceModalOptions<string>) => openEditorialistChoiceModal(app as never, options),
			confirmClearingAnsweredPass: (ids: string[]) => plugin["confirmClearingAnsweredPass"](ids),
		} as unknown as ReviewBatchProcessorHost),
	});
	const dialogs: EditorialistChoiceModalOptions<string>[] = [];
	vi.mocked(openEditorialistChoiceModal).mockImplementation(async (_app, options) => {
		dialogs.push(options);
		const chosen: Record<string, string | null> = { "Clear feedback from scenes": "all", "Clear this feedback?": "end", "Clean review blocks?": "confirm", ...answers };
		return (chosen[options.title] ?? null) as never;
	});
	await COMMANDS[command](plugin, [...entries.keys()]);
	return {
		titles: dialogs.map((dialog) => dialog.title),
		warnings: dialogs.filter((dialog) => dialog.title === WARNING),
		cleared: [...texts.values()].every((text) => !noteContainsReviewBlock(text)),
		untouched: [...texts.values()].every((text) => noteContainsReviewBlock(text)),
		response: () => plugin.collectEditorResponse("pass-1"),
	};
}

describe.each(EVERY_COMMAND)("%s", (command) => {
	beforeEach(() => { vi.mocked(openEditorialistChoiceModal).mockReset(); });

	it("warns before clearing a finished pass from a person", async () => {
		const { warnings } = await run(command, [{ reviewer: EDITOR }]);
		expect(warnings).toEqual([{
			title: "Clear feedback from scenes?",
			description: "Your response to your editor is built from this feedback. Once it's cleared, you can't build that response from these scenes.",
			choices: [{ label: "Cancel", value: "cancel" }, { label: "Clear anyway", value: "clear" }],
		}]);
	});

	it.each([["Cancel", "cancel"], ["closing the warning", null]])("leaves the scenes alone on %s", async (_name, answer) => {
		const { untouched, response } = await run(command, [{ reviewer: EDITOR }], { [WARNING]: answer });
		expect(untouched).toBe(true);
		expect((await response())?.reviewer).toBe("Morgan Lee");
	});

	it("clears on Clear anyway, and the response can't be built after it", async () => {
		const { cleared, response } = await run(command, [{ reviewer: EDITOR }], { [WARNING]: "clear" });
		expect(cleared).toBe(true);
		expect(await response()).toBeNull();
	});

	it("warns for a pass that holds only comments", async () => {
		expect((await run(command, [{ reviewer: EDITOR, entry: MEMO }])).warnings).toHaveLength(1);
	});

	it("asks its usual question first", async () => {
		const { titles } = await run(command, [{ reviewer: EDITOR }], { [WARNING]: "clear" });
		expect(titles.at(-2)).toBe(FIRST_QUESTION[command]);
		expect(titles.at(-1)).toBe(WARNING);
	});

	// These two work on the one pass just finished, or on one scene.
	it.runIf(command !== "Clean review blocks" && command !== "Clean on one scene")("warns once when an editor's pass is among several", async () => {
		const { warnings, untouched } = await run(command, [{ reviewer: MODEL }, { reviewer: EDITOR }, { reviewer: EDITOR }]);
		expect(warnings).toHaveLength(1);
		expect(untouched).toBe(true);
	});

	it.each([
		["an AI's pass", { reviewer: MODEL }],
		["the author's own pass", { reviewer: AUTHOR }],
	])("clears %s without the warning, as before", async (_name, pass) => {
		const { warnings, cleared } = await run(command, [pass]);
		expect(warnings).toEqual([]);
		expect(cleared).toBe(true);
	});

	it("does not warn about an editor's pass that is not finished", async () => {
		const { warnings, cleared, untouched } = await run(command, [{ reviewer: EDITOR, status: "in_progress" }]);
		expect(warnings).toEqual([]);
		// These two clean finished passes only.
		if (command === "Clean resolved passes" || command === "Clean in Recent Reviews") expect(untouched).toBe(true);
		else expect(cleared).toBe(true);
	});
});

describe("Clean on one scene", () => {
	beforeEach(() => { vi.mocked(openEditorialistChoiceModal).mockReset(); });

	it("warns once when the scene holds two editors' passes", async () => {
		const { warnings, untouched } = await run("Clean on one scene", [{ reviewer: EDITOR }, { reviewer: EDITOR, scene: 1 }]);
		expect(warnings).toHaveLength(1);
		expect(untouched).toBe(true);
	});

	it("does not warn about an editor's pass in another scene", async () => {
		expect((await run("Clean on one scene", [{ reviewer: MODEL }, { reviewer: EDITOR }])).warnings).toEqual([]);
	});
});
