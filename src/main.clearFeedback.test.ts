import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MatchEngine } from "./core/MatchEngine";
import { createReviewBlock, noteContainsReviewBlock } from "./core/ReviewBlockFormat";
import { ReviewEngine } from "./core/ReviewEngine";
import { SuggestionParser } from "./core/SuggestionParser";
import EditorialistPlugin from "./main";
import type { ReviewSweepRegistryEntry } from "./models/ReviewImport";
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

// The command, run on a book of one-scene passes; `answers` maps each dialog's title to the button chosen.
async function clearFeedback(passes: { reviewer: string; status?: string; entry?: string }[], answers: Record<string, string | null> = {}) {
	const texts = new Map<string, string>();
	const entries = new Map<string, ReviewSweepRegistryEntry>();
	passes.forEach(({ reviewer, status = "completed", entry = EDIT }, index) => {
		const batchId = `pass-${index + 1}`, path = `Book/${index + 1}.md`;
		texts.set(path, `She smiled.\n\n${createReviewBlock(`${reviewer}\nBatchId: ${batchId}\nImportedBy: Editorialist\n\n${entry}`)}`);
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
			syncSceneInventory: async () => {}, applyPersistedReviewState: (value: unknown) => value, getSceneIdForNotePath: () => null, getEditorReplies: () => ({}),
			updateSweepRegistry: async (id: string, updates: object) => { Object.assign(entries.get(id)!, updates); },
		},
		store: { getCompletedSweep: () => null, setAppliedReview: () => {} },
		getActiveBookScopeInfo: () => ({ sourceFolder: "Book", label: "Book" }),
		getEndableRoundBatches: () => [...entries.values()], getSweepRegistryEntry: (id: string) => entries.get(id) ?? null,
		getBatchDecisionStats: () => ({ accepted: 1, rejected: 0, rewritten: 0, deferred: 0 }),
		getGuidedSweep: () => null, getCurrentBatchId: () => null, getNoteContextByPath: () => null, resolveOpenNoteText: () => null,
		getNoteDisplayLabel: (path: string) => path, savePluginData: async () => {},
		resyncSessionForActiveNote: () => {}, refreshReviewPanel: () => {},
	});
	const dialogs: EditorialistChoiceModalOptions<string>[] = [];
	vi.mocked(openEditorialistChoiceModal).mockImplementation(async (_app, options) => {
		dialogs.push(options);
		const chosen: Record<string, string | null> = { "Clear feedback from scenes": "all", "Clear this feedback?": "end", ...answers };
		return (chosen[options.title] ?? null) as never;
	});
	await plugin.endCurrentReviewRound();
	return {
		warnings: dialogs.filter((dialog) => dialog.title === WARNING),
		cleared: [...texts.values()].every((text) => !noteContainsReviewBlock(text)),
		untouched: [...texts.values()].every((text) => noteContainsReviewBlock(text)),
		response: () => plugin.collectEditorResponse("pass-1"),
	};
}

describe("Clear feedback from scenes", () => {
	beforeEach(() => { vi.mocked(openEditorialistChoiceModal).mockReset(); });

	it("warns before clearing a finished pass from a person", async () => {
		const { warnings } = await clearFeedback([{ reviewer: EDITOR }]);
		expect(warnings).toEqual([{
			title: "Clear feedback from scenes?",
			description: "Your response to your editor is built from this feedback. Once it's cleared, you can't build that response from these scenes.",
			choices: [{ label: "Cancel", value: "cancel" }, { label: "Clear anyway", value: "clear" }],
		}]);
	});

	it.each([["Cancel", "cancel"], ["closing the warning", null]])("leaves the scenes alone on %s", async (_name, answer) => {
		const { untouched, response } = await clearFeedback([{ reviewer: EDITOR }], { [WARNING]: answer });
		expect(untouched).toBe(true);
		expect((await response())?.reviewer).toBe("Morgan Lee");
	});

	it("clears on Clear anyway, and the response can't be built after it", async () => {
		const { cleared, response } = await clearFeedback([{ reviewer: EDITOR }], { [WARNING]: "clear" });
		expect(cleared).toBe(true);
		expect(await response()).toBeNull();
	});

	it("warns for a pass that holds only comments", async () => {
		expect((await clearFeedback([{ reviewer: EDITOR, entry: MEMO }])).warnings).toHaveLength(1);
	});

	it("warns once when an editor's pass is among several", async () => {
		const { warnings, untouched } = await clearFeedback([{ reviewer: MODEL }, { reviewer: EDITOR }, { reviewer: EDITOR }]);
		expect(warnings).toHaveLength(1);
		expect(untouched).toBe(true);
	});

	it.each([
		["an AI's pass", { reviewer: MODEL }],
		["the author's own pass", { reviewer: AUTHOR }],
		["an editor's pass that is not finished", { reviewer: EDITOR, status: "in_progress" }],
	])("clears %s without the warning, as before", async (_name, pass) => {
		const { warnings, cleared } = await clearFeedback([pass]);
		expect(warnings).toEqual([]);
		expect(cleared).toBe(true);
	});
});
