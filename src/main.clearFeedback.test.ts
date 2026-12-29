import { TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MatchEngine } from "./core/MatchEngine";
import { createReviewBlock, noteContainsReviewBlock } from "./core/ReviewBlockFormat";
import { ReviewEngine } from "./core/ReviewEngine";
import { SuggestionParser } from "./core/SuggestionParser";
import EditorialistPlugin from "./main";
import { isExternalReviewPass, type ReviewSweepRegistryEntry } from "./models/ReviewImport";
import { ReviewBatchProcessor, type ReviewBatchProcessorHost } from "./orchestrators/ReviewBatchProcessor";
import { ContributorDirectory } from "./state/ContributorDirectory";
import { openEditorialistChoiceModal, type EditorialistChoiceModalOptions } from "./ui/EditorialistChoiceModal";

const notices = vi.hoisted((): string[] => []);
vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	Notice: class { constructor(text: string) { notices.push(text); } },
	FuzzySuggestModal: class {},
}));
vi.mock("./ui/EditorialistChoiceModal", () => ({ openEditorialistChoiceModal: vi.fn() }));

const WARNING = "Clear feedback from scenes?";
const EDITOR = "Reviewer: Morgan Lee\nReviewerType: copy-editor";
const MODEL = "Reviewer: GPT-5.4\nReviewerType: ai-editor";
const AUTHOR = "Reviewer: June\nReviewerType: author";
const EDIT = "=== EDIT ===\nOriginal: She grinned widely.\nRevised: She smiled.";
const MEMO = "=== MEMO ===\nBody: A strong opening.";

// Settings hands the plugin its own question.
const settingsQuestion = vi.fn(async () => true);

// Every action that takes a pass's feedback out of the scenes.
const COMMANDS = {
	"Clear feedback from scenes": (plugin: EditorialistPlugin) => plugin.endCurrentReviewRound(),
	"Clean review blocks": (plugin: EditorialistPlugin) => plugin.cleanupCompletedSweepReviewBlocks(),
	"Clean resolved passes": (plugin: EditorialistPlugin) => plugin.cleanReadyBatches(),
	"Clean in Recent Reviews": (plugin: EditorialistPlugin, ids: string[]) => plugin.cleanupReviewBatchesById(ids),
	"Clean on one scene": (plugin: EditorialistPlugin) => plugin.cleanSceneReviewNote("Book/1.md"),
	"Clean all scenes in Settings": (plugin: EditorialistPlugin) => plugin.cleanupAllSceneReviewNotes(() => settingsQuestion()),
	"Clean completed scenes in Settings": (plugin: EditorialistPlugin) => plugin.cleanupCompletedSceneReviewNotes(() => settingsQuestion()),
};
type Command = keyof typeof COMMANDS;
const EVERY_COMMAND = Object.keys(COMMANDS) as Command[];
const FIRST_QUESTION: Partial<Record<Command, string>> = {
	"Clear feedback from scenes": "Clear this feedback?", "Clean review blocks": "Clean review blocks?", "Clean resolved passes": "Clean review blocks?",
	"Clean in Recent Reviews": "Clean review blocks?", "Clean on one scene": "Clean review blocks?",
};

// One command, run on a book of one-scene passes; `answers` maps each dialog's title to the button chosen.
// `meanwhile` is what the next reading finds after the first question, given the passes and the notes' texts.
type Meanwhile = (entries: Map<string, ReviewSweepRegistryEntry>, texts: Map<string, string>, book: { active: string }) => void;
async function run(command: Command, passes: { reviewer: string; separate?: boolean; status?: string; entry?: string; scene?: number; folder?: string }[], answers: Record<string, string | null> = {}, meanwhile?: Meanwhile, activeFolder = "Book", beforeWrite?: (path: string, texts: Map<string, string>, book: { active: string }) => void, openPaths: readonly string[] = []) {
	const book = { active: activeFolder };
	const texts = new Map<string, string>();
	const entries = new Map<string, ReviewSweepRegistryEntry>();
	passes.forEach(({ reviewer, separate, status = "completed", entry = EDIT, scene, folder = "Book" }, index) => {
		const batchId = `pass-${index + 1}`, path = `${folder}/${scene ?? index + 1}.md`;
		texts.set(path, `${texts.get(path) ?? "She smiled."}\n\n${createReviewBlock(`${reviewer}\nBatchId: ${batchId}\nImportedBy: Editorialist\n\n${entry}`)}`);
		entries.set(batchId, { batchId, separateReview: separate, status, importedNotePaths: [path], sceneOrder: [path], importedAt: 1, totalSuggestions: 1 } as unknown as ReviewSweepRegistryEntry);
	});
	const files = new Map([...texts.keys()].map((path) => [path, Object.assign(new TFile(), { path })]));
	const found: Array<() => void> = [];
	const reread = async () => { found.splice(0).forEach((change) => change()); };
	const asked = () => { if (meanwhile) { const change = meanwhile; meanwhile = undefined; found.push(() => change(entries, texts, book)); } };
	// An open note is read and written through its editor.
	const contextFor = (path: string) => openPaths.includes(path) ? { filePath: path, view: { editor: {
		getValue: () => texts.get(path)!,
		setValue: (text: string) => { texts.set(path, text); },
	} } } : null;
	settingsQuestion.mockReset().mockImplementation(async () => { asked(); return true; });
	const app = {
		workspace: { getLeavesOfType: () => [] },
		vault: {
			getAbstractFileByPath: (path: string) => files.get(path) ?? null,
			read: async (file: TFile) => texts.get(file.path), cachedRead: async (file: TFile) => texts.get(file.path),
			process: async (file: TFile, change: (text: string) => string) => { beforeWrite?.(file.path, texts, book); texts.set(file.path, change(texts.get(file.path)!)); },
		},
	};
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	Object.assign(plugin, {
		app,
		reviewEngine: new ReviewEngine(new SuggestionParser(new ContributorDirectory()), new MatchEngine()),
		registry: {
			isSeparateReviewPass: (id: string) => isExternalReviewPass(id, entries.get(id)),
			getSweepRegistryEntries: () => [...entries.values()], syncSceneInventory: async () => {}, rereadSceneInventory: reread, applyPersistedReviewState: (value: unknown) => value, getSceneIdForNotePath: () => null, getEditorReplies: () => ({}),
			updateSweepRegistry: async (id: string, updates: object) => { Object.assign(entries.get(id)!, updates); },
		},
		store: { getCompletedSweep: () => null, setAppliedReview: () => {} },
		getActiveBookScopeInfo: () => ({ sourceFolder: book.active, label: book.active }),
		getEndableRoundBatches: () => [...entries.values()], getSweepRegistryEntry: (id: string) => entries.get(id) ?? null,
		getBatchDecisionStats: () => ({ accepted: 1, rejected: 0, rewritten: 0, deferred: 0 }),
		getGuidedSweep: () => null, getCurrentBatchId: () => null, getNoteContextByPath: contextFor, resolveOpenNoteText: () => null,
		getNoteDisplayLabel: (path: string) => path, savePluginData: async () => {},
		resyncSessionForActiveNote: () => {}, refreshReviewPanel: () => {},
		manuscriptPathSet: () => new Set(texts.keys()), syncSceneReviewIndex: async () => {},
		getSweepUnitLabel: () => "scenes",
		getSceneReviewRecords: (options?: { activeBookOnly?: boolean }) => [...texts.keys()].filter(path => !options?.activeBookOnly || path.startsWith(book.active + "/")).map((notePath) => {
			const held = [...entries.values()].filter((entry) => entry.importedNotePaths.includes(notePath));
			return { notePath, batchIds: held.map((entry) => entry.batchId), batchCount: held.length, status: held.every((entry) => entry.status === "completed") ? "completed" : "in_progress" };
		}),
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
			confirmPassCleanup: (...args: Parameters<ReviewBatchProcessorHost["confirmPassCleanup"]>) => plugin["confirmPassCleanup"](...args),
		} as unknown as ReviewBatchProcessorHost),
	});
	// Whether every scene still held its feedback each time the book's record of edits was gathered.
	const gatheredWithFeedback: boolean[] = [];
	Object.assign(plugin, {
		collectEditMatrix: async () => {
			gatheredWithFeedback.push([...texts.values()].every((text) => noteContainsReviewBlock(text)));
			return { scenes: [], startedAt: 0, rounds: [] };
		},
	});
	const dialogs: EditorialistChoiceModalOptions<string>[] = [];
	vi.mocked(openEditorialistChoiceModal).mockImplementation(async (_app, options) => {
		dialogs.push(options);
		asked();
		const chosen: Record<string, string | null> = { "Clear feedback from scenes": "all", "Clear this feedback?": "end", "Clean review blocks?": "confirm", ...answers };
		return (chosen[options.title] ?? null) as never;
	});
	const result = await COMMANDS[command](plugin, [...entries.keys()]);
	return {
		result,
		texts, titles: dialogs.map((dialog) => dialog.title),
		warnings: dialogs.filter((dialog) => dialog.title === WARNING),
		cleared: [...texts.values()].every((text) => !noteContainsReviewBlock(text)),
		untouched: [...texts.values()].every((text) => noteContainsReviewBlock(text)),
		stillHeld: [...texts].filter(([, text]) => noteContainsReviewBlock(text)).map(([path]) => path),
		response: () => plugin.collectEditorResponse("pass-1"),
		gatheredWithFeedback,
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

	// The record of edits keeps an edit's last gathered decision once its block is
	// gone, and nothing gathers during a review. Without this an edit accepted in
	// the review just open stays "to do" on the Line edits strip.
	it("gathers the edits' decisions after the last answer, while the feedback is still in the scenes", async () => {
		const { cleared, gatheredWithFeedback } = await run(command, [{ reviewer: EDITOR }], { [WARNING]: "clear" });
		expect(cleared).toBe(true);
		expect(gatheredWithFeedback).toEqual([true]);
	});

	it("does not gather when the author keeps the feedback", async () => {
		const { untouched, gatheredWithFeedback } = await run(command, [{ reviewer: EDITOR }], { [WARNING]: "cancel" });
		expect(untouched).toBe(true);
		expect(gatheredWithFeedback).toEqual([]);
	});

	it("does not warn about an editor's pass that is not finished", async () => {
		const { warnings, cleared, untouched } = await run(command, [{ reviewer: EDITOR, status: "in_progress" }]);
		expect(warnings).toEqual([]);
		// These two say they clear everything; the rest clean finished work only.
		if (command === "Clear feedback from scenes" || command === "Clean all scenes in Settings") expect(cleared).toBe(true);
		else expect(untouched).toBe(true);
	});
});

describe("a scene that changes while the question is open", () => {
	beforeEach(() => { vi.mocked(openEditorialistChoiceModal).mockReset(); });
	const reopen = (id: string): Meanwhile => (entries) => { entries.get(id)!.status = "in_progress"; };

	it.each(["Clean review blocks", "Clean on one scene", "Clean completed scenes in Settings"] as const)("%s leaves a reopened scene alone and does not ask again", async (command) => {
		const { untouched, titles } = await run(command, [{ reviewer: MODEL }], {}, reopen("pass-1"));
		expect(untouched).toBe(true);
		expect(titles.length + settingsQuestion.mock.calls.length).toBe(1);
	});

	it("Clean completed scenes asks again and drops only the scene that reopened", async () => {
		const { stillHeld } = await run("Clean completed scenes in Settings", [{ reviewer: MODEL }, { reviewer: MODEL }], {}, reopen("pass-2"));
		expect(settingsQuestion).toHaveBeenCalledTimes(2);
		expect(stillHeld).toEqual(["Book/2.md"]);
	});

	it("Clean completed scenes reads again after the editor warning, the last answer", async () => {
		const { stillHeld, warnings } = await run("Clean completed scenes in Settings", [{ reviewer: EDITOR }, { reviewer: EDITOR }], { [WARNING]: "clear" }, reopen("pass-1"));
		expect(warnings).toHaveLength(2);
		expect(stillHeld).toEqual(["Book/1.md"]);
	});

	it("Clean review blocks asks again when the pass reaches another scene", async () => {
		const { titles } = await run("Clean review blocks", [{ reviewer: MODEL }, { reviewer: MODEL }], {}, (entries) => { entries.get("pass-1")!.importedNotePaths.push("Book/2.md"); });
		expect(titles).toEqual(["Clean review blocks?", "Clean review blocks?"]);
	});

	it.each(["Clean all scenes in Settings", "Clean completed scenes in Settings"] as const)("%s cleans the active book only", async command => {
		const { stillHeld } = await run(command, [{ reviewer: MODEL }, { reviewer: MODEL, folder: "Other" }]);
		expect(settingsQuestion).toHaveBeenCalledOnce();
		expect(stillHeld).toEqual(["Other/2.md"]);
	});

	it.each(["Clean all scenes in Settings", "Clean completed scenes in Settings"] as const)("%s asks nothing when the active book has no feedback", async command => {
		const { untouched } = await run(command, [{ reviewer: MODEL, folder: "Other" }]);
		expect(settingsQuestion).not.toHaveBeenCalled();
		expect(untouched).toBe(true);
	});

	it.each(["Clean all scenes in Settings", "Clean completed scenes in Settings"] as const)("%s asks again when Radial Timeline switched books, even for the same scenes", async command => {
		await run(command, [{ reviewer: MODEL, folder: "Library/Book" }], {}, (_entries, _texts, book) => { book.active = "Library/Book"; }, "Library");
		expect(settingsQuestion).toHaveBeenCalledTimes(2);
	});

	it.each(["Clean on one scene", "Clean in Recent Reviews"] as const)("%s refuses a stale row from another book", async command => {
		const { untouched } = await run(command, [{ reviewer: MODEL }], {}, undefined, "Other");
		expect(untouched).toBe(true);
	});

	it("Clean all scenes asks again when another scene has gained feedback, and still clears unfinished feedback", async () => {
		const { cleared } = await run("Clean all scenes in Settings", [{ reviewer: MODEL, status: "in_progress" }, { reviewer: MODEL, status: "cleaned" }], {}, (entries) => {
			entries.get("pass-1")!.importedNotePaths.push("Book/2.md");
		});
		expect(settingsQuestion).toHaveBeenCalledTimes(2);
		expect(cleared).toBe(true);
	});

	it("Clean on one scene ignores a change in another scene", async () => {
		const { titles, stillHeld } = await run("Clean on one scene", [{ reviewer: MODEL }, { reviewer: MODEL }], {}, reopen("pass-2"));
		expect(titles).toEqual(["Clean review blocks?"]);
		expect(stillHeld).toEqual(["Book/2.md"]);
	});
});

describe("a clean-up that changes under way", () => {
	beforeEach(() => { vi.mocked(openEditorialistChoiceModal).mockReset(); notices.length = 0; });
	const SETTINGS = ["Clean all scenes in Settings", "Clean completed scenes in Settings"] as const;
	const LATE = `\n\n${createReviewBlock(`${MODEL}\nBatchId: late\nImportedBy: Editorialist\n\n${EDIT}`)}`;

	it.each(["Clean on one scene", ...SETTINGS] as const)("%s leaves a scene alone when feedback arrives just before the write", async (command) => {
		const { texts, result } = await run(command, [{ reviewer: MODEL }], {}, undefined, "Book", (path, now) => { now.set(path, now.get(path)! + LATE); });
		expect(texts.get("Book/1.md")).toContain("BatchId: pass-1");
		expect(texts.get("Book/1.md")).toContain("BatchId: late");
		expect(notices).toEqual(["Scene changed during cleanup: Book/1.md"]);
		expect(result ?? null).toBeNull();
	});

	it.each(SETTINGS)("%s leaves a scene alone when its feedback was rewritten under the same pass", async (command) => {
		const { stillHeld, result } = await run(command, [{ reviewer: MODEL }, { reviewer: MODEL }], {}, undefined, "Book", (path, now) => {
			if (path === "Book/1.md") now.set(path, now.get(path)!.replace("She smiled.\n```", "She laughed.\n```"));
		});
		expect(stillHeld).toEqual(["Book/1.md"]);
		expect(result).toEqual({ removedCount: 1, skippedUnfencedCount: 0 });
	});

	it.each(SETTINGS)("%s still clears a scene whose prose changed", async (command) => {
		const { cleared, texts } = await run(command, [{ reviewer: MODEL }], {}, undefined, "Book", (path, now) => { now.set(path, `New line.\n\n${now.get(path)!}`); });
		expect(cleared).toBe(true);
		expect(texts.get("Book/1.md")).toContain("New line.");
	});

	it.each(SETTINGS)("%s stops when the manuscript changes just before the first write", async (command) => {
		const { stillHeld, result } = await run(command, [{ reviewer: MODEL }, { reviewer: MODEL }], {}, undefined, "Book", (_path, _texts, book) => { book.active = "Book/1.md"; });
		expect(stillHeld).toEqual(["Book/1.md", "Book/2.md"]);
		expect(notices).toEqual(["Cleanup stopped because the manuscript target changed. 0 review blocks were removed before it changed; remaining blocks were retained."]);
		expect(result).toBeNull();
	});

	it.each(SETTINGS)("%s stops before an open note when the manuscript changed after the scene before it", async (command) => {
		let writes = 0;
		const { stillHeld } = await run(command, [{ reviewer: MODEL }, { reviewer: MODEL }, { reviewer: MODEL }], {}, undefined, "Book", (_path, _texts, book) => {
			if (++writes === 1) queueMicrotask(() => { book.active = "Book/1.md"; });
		}, ["Book/2.md"]);
		expect(stillHeld).toEqual(["Book/2.md", "Book/3.md"]);
		expect(notices).toEqual(["Cleanup stopped because the manuscript target changed. 1 review block was removed before it changed; remaining blocks were retained."]);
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

it.each(["Clean on one scene", "Clean all scenes in Settings", "Clean completed scenes in Settings"] as const)("preserves a separate pass still in the scene during %s", async command => {
	const result = await run(command, [{ reviewer: AUTHOR, scene: 1 }, { reviewer: AUTHOR, scene: 1, separate: true }]);
	expect(result.texts.get("Book/1.md")).toContain("BatchId: pass-2");
	expect(result.texts.get("Book/1.md")).not.toContain("BatchId: pass-1");
});
