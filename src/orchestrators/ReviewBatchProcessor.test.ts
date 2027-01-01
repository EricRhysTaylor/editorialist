// Orchestration tests for ReviewBatchProcessor. We exercise the decision /
// ordering logic — NOT modal or DOM internals. Notice/TFile come from the
// obsidian test mock (no-ops); the choice modal is never reached because
// findDuplicateSweep returns null in the import paths.

import { describe, it, expect, vi } from "vitest";
import { ReviewBatchProcessor, describeImportedEntries, type ReviewBatchProcessorHost } from "./ReviewBatchProcessor";
import type { ReviewImportBatch, ReviewImportNoteGroup } from "../models/ReviewImport";
import { buildReviewTemplate } from "../core/ReviewTemplate";
import { createReviewBlock, removeImportedReviewBlocks } from "../core/ReviewBlockFormat";

function makeHost(overrides: Partial<ReviewBatchProcessorHost> = {}) {
	const calls: string[] = [];
	const importEngine = {
		inspectBatch: vi.fn(),
		validateImportTarget: vi.fn(),
		importBatch: vi.fn(),
	};
	const host: ReviewBatchProcessorHost = {
		app: {} as never,
		getImportEngine: () => importEngine as never,
		getActiveNoteContext: () => null,
		getReviewNoteContext: () => null,
		getNoteContextByPath: () => null,
		getResolvedCompletedSweepState: () => null,
		getGuidedSweep: () => null,
		setGuidedSweep: () => calls.push("setGuidedSweep"),
		persistContributorProfilesIfNeeded: async () => { calls.push("persistProfiles"); },
		savePluginData: async () => { calls.push("savePluginData"); },
		resyncSessionForActiveNote: () => calls.push("resync"),
		refreshReviewPanel: () => calls.push("refreshPanel"),
		findDuplicateSweep: () => null,
		recordImportedBatch: async () => { calls.push("recordImportedBatch"); },
		getSweepRegistryEntry: () => null,
		updateSweepRegistry: async () => { calls.push("updateSweepRegistry"); },
		syncSceneInventory: async () => { calls.push("syncSceneInventory"); },
		getBatchDecisionStats: () => ({ accepted: 0, rejected: 0, rewritten: 0, deferred: 0 }),
		openChoiceModal: async () => null,
		confirmPassCleanup: async () => [],
		resetBatchHistoryInRegistry: async () => ({
			removedDecisions: 3,
			removedSignals: 2,
			removedSweep: true,
		}),
		openExistingSweep: async () => { calls.push("openExistingSweep"); },
		startGuidedSweep: async () => { calls.push("startGuidedSweep"); },
		// Only reached through the duplicate-import modal, which these tests never
		// open (findDuplicateSweep returns null), so the label is never read.
		formatRelativeTime: () => "just now",
		...overrides,
	};
	return { host, calls, importEngine };
}

// An open note's editor, over what reads the note's text and what writes it.
function editorOf(read: () => string, write: (text: string) => void) {
	return {
		getValue: read,
		offsetToPos: (offset: number) => offset,
		replaceRange: (text: string, from: number, to: number) => write(read().slice(0, from) + text + read().slice(to)),
	};
}

const batch = {
	batchId: "b1",
	createdAt: 123,
	summary: {},
	results: [],
} as unknown as ReviewImportBatch;

describe("ReviewBatchProcessor.resetBatchHistory", () => {
	it("resets registry then saves, resyncs and refreshes — in order", async () => {
		const { host, calls } = makeHost();
		const result = await new ReviewBatchProcessor(host).resetBatchHistory("b1");
		expect(result).toEqual({ removedDecisions: 3, removedSignals: 2, removedSweep: true });
		expect(calls).toEqual(["savePluginData", "resync", "refreshPanel"]);
	});
});

describe("ReviewBatchProcessor.importReviewBatch", () => {
	it("does not write an active-note import after target validation fails", async () => {
		const write = vi.fn();
		const context = { filePath: "Other/Note.md", text: "Author prose.", view: { editor: editorOf(() => "Author prose.", write) } };
		const { host, importEngine, calls } = makeHost({ getActiveNoteContext: () => context as never });
		const snapshot = { key: "selected-book", label: "Book", paths: ["Book/Scene.md"] };
		importEngine.inspectBatch.mockResolvedValue({ ...batch, targetSnapshot: snapshot });
		importEngine.validateImportTarget.mockRejectedValue(new Error("The manuscript target changed."));
		await expect(new ReviewBatchProcessor(host).importReviewBatchToActiveNote("```editorialist-review\nReviewer: Editor\n=== EDIT ===\nOriginal: Before\nRevised: After\n```", false)).rejects.toThrow("target changed");
		expect(write).not.toHaveBeenCalled();
		expect(calls).not.toContain("recordImportedBatch");
	});

	it("does not import into a view that opened another note during validation", async () => {
		const write = vi.fn();
		const view = { file: { path: "Book/Chapter.md" }, editor: editorOf(() => "Other prose.", write) };
		const context = { filePath: "Book/Chapter.md", text: "Author prose.", view };
		const { host, importEngine, calls } = makeHost({ getActiveNoteContext: () => context as never });
		importEngine.inspectBatch.mockResolvedValue({ ...batch, targetSnapshot: { key: "book", label: "Book", paths: [context.filePath] } });
		importEngine.validateImportTarget.mockImplementation(async () => { view.file.path = "Other/Note.md"; });
		await new ReviewBatchProcessor(host).importReviewBatchToActiveNote("```editorialist-review\nReviewer: Editor\n=== EDIT ===\nOriginal: Before\nRevised: After\n```", false);
		expect(write).not.toHaveBeenCalled();
		expect(calls).not.toContain("recordImportedBatch");
	});

	it.each([null, "open"])("does not append a duplicate when the author chooses %s", async (choice) => {
		const { host, calls, importEngine } = makeHost({
			findDuplicateSweep: () => ({
				batchId: "previous", contentHash: "same", importedAt: 1,
				importedNotePaths: ["Working/Scene.md"], sceneOrder: ["Working/Scene.md"],
				status: "in_progress", totalSuggestions: 1, updatedAt: 1,
			}),
			openChoiceModal: async (options) => options.choices.find(option => option.value === choice)?.value ?? null,
		});
		expect(await new ReviewBatchProcessor(host).importReviewBatch(batch, true)).toBe(false);
		expect(importEngine.importBatch).not.toHaveBeenCalled();
		expect(calls).not.toContain("recordImportedBatch");
		if (choice === "open") expect(calls).toContain("openExistingSweep");
	});

	it("notifies and stops when nothing was imported", async () => {
		const { host, calls, importEngine } = makeHost();
		importEngine.importBatch.mockResolvedValue([]);
		expect(await new ReviewBatchProcessor(host).importReviewBatch(batch, true)).toBe(false);
		expect(calls).not.toContain("recordImportedBatch");
		expect(calls).not.toContain("startGuidedSweep");
	});

	it("records the batch and starts the sweep when startReview is true", async () => {
		const { host, calls, importEngine } = makeHost();
		const groups = [
			{ filePath: "a.md", suggestions: [{}, {}], memos: [] },
		] as unknown as ReviewImportNoteGroup[];
		importEngine.importBatch.mockResolvedValue(groups);
		expect(await new ReviewBatchProcessor(host).importReviewBatch(batch, true)).toBe(true);
		expect(calls).toEqual(["recordImportedBatch", "startGuidedSweep"]);
	});

	it("keeps the source after the batch is recorded and before starting the review", async () => {
		const { host, calls, importEngine } = makeHost();
		importEngine.importBatch.mockResolvedValue([{ filePath: "a.md", suggestions: [{}], memos: [] }]);
		expect(await new ReviewBatchProcessor(host).importReviewBatch(batch, true, async () => { calls.push("keepWord"); })).toBe(true);
		expect(calls).toEqual(["recordImportedBatch", "keepWord", "startGuidedSweep"]);
	});

	it("records the batch but does NOT start a sweep when startReview is false", async () => {
		const { host, calls, importEngine } = makeHost();
		importEngine.importBatch.mockResolvedValue([
			{ filePath: "a.md", suggestions: [{}], memos: [] },
		] as unknown as ReviewImportNoteGroup[]);
		await new ReviewBatchProcessor(host).importReviewBatch(batch, false);
		expect(calls).toContain("recordImportedBatch");
		expect(calls).not.toContain("startGuidedSweep");
	});
});

describe("ReviewBatchProcessor.importReviewBatchToActiveNote with separate review files", () => {
	const raw = "```editorialist-review\nReviewer: Editor\n=== EDIT ===\nOriginal: Before\nRevised: After\n```";
	const here = { filePath: "Book/Open.md", isReady: true, suggestions: [{}], memos: [] };
	const elsewhere = { ...here, filePath: "Book/Other.md" };
	const earlier = {
		batchId: "previous", contentHash: "same", importedAt: 1,
		importedNotePaths: [here.filePath], sceneOrder: [here.filePath],
		status: "in_progress" as const, totalSuggestions: 1, updatedAt: 1,
	};

	function separateHost(groups: unknown[], overrides: Partial<ReviewBatchProcessorHost> = {}, unroutedMemos: unknown[] = []) {
		const write = vi.fn();
		const view = { file: { path: here.filePath }, editor: editorOf(() => "Author prose.", write) };
		const made = makeHost({
			getActiveNoteContext: () => ({ filePath: here.filePath, text: "Author prose.", view }) as never,
			...overrides,
		});
		Object.assign(made.importEngine, { externalReviews: {} });
		made.importEngine.inspectBatch.mockResolvedValue({ ...batch, groups, unroutedMemos });
		made.importEngine.importBatch.mockResolvedValue(groups);
		return { ...made, write };
	}

	it.each([
		["matches another scene", [elsewhere], []],
		["matches several scenes", [here, elsewhere], []],
		["has a memo with nowhere to go", [here], [{}]],
	])("asks for a destination check, before any duplicate prompt, when the feedback %s", async (_case, groups, unroutedMemos) => {
		const openChoiceModal = vi.fn(async () => null);
		const { host, calls, importEngine, write } = separateHost(groups, { findDuplicateSweep: () => earlier, openChoiceModal }, unroutedMemos);
		expect(await new ReviewBatchProcessor(host).importReviewBatchToActiveNote(raw, true)).toBe("check_destinations");
		expect(openChoiceModal).not.toHaveBeenCalled();
		expect(importEngine.importBatch).not.toHaveBeenCalled();
		expect(calls).toEqual(["persistProfiles"]);
		expect(write).not.toHaveBeenCalled();
	});

	it("imports feedback for the open scene without writing in it", async () => {
		const { host, calls, write } = separateHost([here]);
		expect(await new ReviewBatchProcessor(host).importReviewBatchToActiveNote(raw, true)).toBe("done");
		expect(calls).toEqual(["persistProfiles", "recordImportedBatch", "startGuidedSweep"]);
		expect(write).not.toHaveBeenCalled();
	});

	it.each([["open", "done"], [null, "stopped"]])("reports a duplicate answered with %s as %s", async (choice, result) => {
		const { host, importEngine } = separateHost([here], {
			findDuplicateSweep: () => earlier,
			openChoiceModal: async (options) => options.choices.find(option => option.value === choice)?.value ?? null,
		});
		expect(await new ReviewBatchProcessor(host).importReviewBatchToActiveNote(raw, true)).toBe(result);
		expect(importEngine.importBatch).not.toHaveBeenCalled();
	});
});

describe("ReviewBatchProcessor.cleanupReviewBatch", () => {
	it("returns early without touching the registry when the entry is missing", async () => {
		const { host, calls } = makeHost({ getSweepRegistryEntry: () => null });
		await new ReviewBatchProcessor(host).cleanupReviewBatch("missing");
		expect(calls).toEqual([]);
	});

	it("stops cleanup if the target changes during the operation", async () => {
		const note = "Prose.\n```editorialist-review\nImportedBy: Editorialist\nBatchId: b1\n=== EDIT ===\nReviewer: Editor\n```";
		let targetKey = "book-1";
		const writeSecond = vi.fn();
		const { host, calls } = makeHost({
			getSweepRegistryEntry: () => ({ importedNotePaths: ["A.md", "B.md"] }) as never,
			isReviewTargetPath: () => true,
			getReviewTargetKey: () => targetKey,
			getNoteContextByPath: (path) => ({ filePath: path, view: { editor: editorOf(() => note, path === "A.md" ? () => { targetKey = "book-2"; } : writeSecond) } }) as never,
		});
		const outcome = await new ReviewBatchProcessor(host).cleanupReviewBatch("b1");
		expect(writeSecond).not.toHaveBeenCalled();
		expect(outcome).toMatchObject({ removedCount: 1, skipped: true });
		expect(calls).not.toContain("updateSweepRegistry");
	});

	// Obsidian holds no properties for a note for a few milliseconds after a
	// write, so a scene the run has just cleaned reads as outside a Radial
	// Timeline book. That is the run's own write, not a changed target.
	it("cleans every scene though a scene it just wrote briefly reads as outside the target", async () => {
		const note = "Prose.\n```editorialist-review\nImportedBy: Editorialist\nBatchId: b1\n=== EDIT ===\nReviewer: Editor\n```";
		const written = new Set<string>();
		const { host, calls } = makeHost({
			getSweepRegistryEntry: () => ({ importedNotePaths: ["A.md", "B.md", "C.md"] }) as never,
			isReviewTargetPath: (path) => !written.has(path),
			getReviewTargetKey: () => "book-1",
			getNoteContextByPath: (path) => ({ filePath: path, view: { editor: editorOf(() => note, () => { written.add(path); }) } }) as never,
		});
		const outcome = await new ReviewBatchProcessor(host).cleanupReviewBatch("b1");
		expect([...written]).toEqual(["A.md", "B.md", "C.md"]);
		expect(outcome).toEqual({ removedCount: 3, skippedUnfencedCount: 0 });
		expect(calls).toContain("updateSweepRegistry");
	});
	it("marks cleaned, clears the matching guided sweep, syncs and resyncs", async () => {
		const { host, calls } = makeHost({
			getSweepRegistryEntry: () => ({ importedNotePaths: [] }) as never,
			getGuidedSweep: () => ({ batchId: "b1" }) as never,
		});
		await new ReviewBatchProcessor(host).cleanupReviewBatch("b1");
		expect(calls).toEqual([
			"updateSweepRegistry",
			"setGuidedSweep",
			"syncSceneInventory",
			"resync",
		]);
	});

	it("does not call a pass cleaned while a block with a damaged fence is left in place", async () => {
		const note = "```editorialist-review\nImportedBy: Editorialist\nBatchId: b1\n=== EDIT ===\nOriginal: a\n\nProse.\n\n```js\nconst x = 1;\n```\n";
		const write = vi.fn();
		const { host, calls } = makeHost({
			getSweepRegistryEntry: () => ({ importedNotePaths: ["A.md"] }) as never,
			getNoteContextByPath: (path) => ({ filePath: path, view: { editor: editorOf(() => note, write) } }) as never,
		});
		const outcome = await new ReviewBatchProcessor(host).cleanupReviewBatch("b1");
		expect(outcome).toEqual({ removedCount: 0, skippedUnfencedCount: 1 });
		expect(write).not.toHaveBeenCalled();
		expect(calls).toEqual(["syncSceneInventory", "resync"]);
	});

	it("does not clear an unrelated guided sweep", async () => {
		const { host, calls } = makeHost({
			getSweepRegistryEntry: () => ({ importedNotePaths: [] }) as never,
			getGuidedSweep: () => ({ batchId: "other" }) as never,
		});
		await new ReviewBatchProcessor(host).cleanupReviewBatch("b1");
		expect(calls).not.toContain("setGuidedSweep");
		expect(calls).toEqual(["updateSweepRegistry", "syncSceneInventory", "resync"]);
	});
});

describe("ReviewBatchProcessor.removeImportedReviewBlocksInCurrentNote", () => {
	it("no-ops without an active note", async () => {
		const { host, calls } = makeHost({ getActiveNoteContext: () => null });
		await new ReviewBatchProcessor(host).removeImportedReviewBlocksInCurrentNote();
		expect(calls).toEqual([]);
	});

	it("rewrites the note then syncs inventory and resyncs when blocks are removed", async () => {
		let written: string | null = null;
		const note = "before\n```editorialist-review\nImportedBy: Editorialist\nBatchId: x\n=== EDIT ===\nReviewer: r\n```\nafter";
		const { host, calls } = makeHost({
			getActiveNoteContext: () =>
				({
					filePath: "n.md",
					text: note,
					view: { file: { path: "n.md" }, editor: editorOf(() => note, (v) => { written = v; }) },
				}) as never,
		});
		await new ReviewBatchProcessor(host).removeImportedReviewBlocksInCurrentNote();
		expect(written).not.toBeNull();
		expect(written).not.toContain("editorialist-review");
		expect(calls).toEqual(["syncSceneInventory", "resync"]);
	});
});

describe("ReviewBatchProcessor.loadClipboardReviewBatch", () => {
	it("treats the copied formatting instructions as an empty clipboard", async () => {
		const { host, importEngine } = makeHost();
		const readText = vi.fn(async () => buildReviewTemplate("Passage.", { activeSceneId: "scn_abc123" }));
		vi.stubGlobal("navigator", { clipboard: { readText } });
		try {
			const result = await new ReviewBatchProcessor(host).loadClipboardReviewBatch();
			expect(result).toBeNull();
			expect(importEngine.inspectBatch).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("describeImportedEntries", () => {
	const group = (suggestions: number, memos: number) =>
		({ suggestions: new Array(suggestions).fill({}), memos: new Array(memos).fill({}) }) as unknown as ReviewImportNoteGroup;

	it("counts suggestions alone when there are no memos", () => {
		expect(describeImportedEntries([group(3, 0)])).toBe("3 suggestions");
		expect(describeImportedEntries([group(1, 0)])).toBe("1 suggestion");
	});

	it("names memos on their own for a memo-only import instead of reporting zero suggestions", () => {
		expect(describeImportedEntries([group(0, 2), group(0, 1)])).toBe("3 memos");
		expect(describeImportedEntries([group(0, 1)])).toBe("1 memo");
	});

	it("joins both when a batch carries both", () => {
		expect(describeImportedEntries([group(2, 1)])).toBe("2 suggestions and 1 memo");
	});

	it("reports zero suggestions for an empty import", () => {
		expect(describeImportedEntries([])).toBe("0 suggestions");
	});
});
