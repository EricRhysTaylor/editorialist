import { describe, expect, it, vi } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { TFile } from "obsidian";
import { createReviewBlock } from "../core/ReviewBlockFormat";
import { endReviewRound, getEndableRoundBatches, type EndReviewRoundHost } from "./EndReviewRound";
import type { ReviewSweepRegistryEntry } from "../models/ReviewImport";

function entry(id = "old", paths = ["Book/A.md", "Book/B.md"]): ReviewSweepRegistryEntry {
	return { batchId: id, contentHash: id, importedAt: 1, updatedAt: 1, status: "in_progress", importedNotePaths: paths, sceneOrder: paths, totalSuggestions: 17 };
}
function block(id: string) {
	return createReviewBlock(`BatchId: ${id}\nImportedBy: Editorialist\n\n=== EDIT ===\nOriginal: Before\nRevised: After`);
}
function fixture(open = false) {
	const notes = new Map([
		["Book/A.md", `Already edited prose.\n\n${block("old")}\n\n${block("new")}\n`],
		["Book/B.md", `Untouched prose.\n\n${block("old")}\n`],
	]);
	const originals = new Map(notes);
	const entries: Record<string, ReviewSweepRegistryEntry> = { old: entry(), new: entry("new", ["Book/A.md"]) };
	const files = new Map([...notes.keys()].map(path => { const file = new TFile(); file.path = path; return [path, file]; }));
	const process = vi.fn(async (file: TFile, transform: (text: string) => string) => { notes.set(file.path, transform(notes.get(file.path)!)); });
	const editors = new Map<string, ReturnType<typeof openEditor>>();
	const host: EndReviewRoundHost = {
		app: { workspace: { getLeavesOfType: () => [] }, vault: { getAbstractFileByPath: (path: string) => files.get(path), read: async (file: TFile) => notes.get(file.path)!, process } } as never,
		getNoteContextByPath: path => open ? { filePath: path, text: notes.get(path)!, view: { editor: editors.get(path) ?? editors.set(path, openEditor(notes, path)).get(path) } } as never : null,
		getScopeFolder: () => "Book",
		getEntry: id => entries[id] ?? null,
		getDecisionStats: () => ({ accepted: 4, rejected: 1, rewritten: 1, deferred: 2 }),
		updateEntry: vi.fn(async (id, updates) => { entries[id] = { ...entries[id]!, ...updates }; }),
		sync: vi.fn(async () => {}),
		clearNavigation: vi.fn(),
	};
	return { host, entries, notes, originals, process, files, editors };
}

// An open note in Obsidian's editor, which is CodeMirror. It keeps `notes` in step,
// and `select` and `selection` are the author's selection, as offsets in the note.
function openEditor(notes: Map<string, string>, path: string) {
	let state = EditorState.create({ doc: notes.get(path)! });
	const change = (from: number, to: number, insert: string) => {
		state = state.update({ changes: { from, to, insert } }).state;
		notes.set(path, state.doc.toString());
	};
	return {
		getValue: () => state.doc.toString(),
		// As Obsidian does it: the whole text in one change.
		setValue: (text: string) => change(0, state.doc.length, text),
		offsetToPos: (offset: number) => offset,
		replaceRange: (text: string, from: number, to: number) => change(from, to, text),
		select: (anchor: number, head: number) => { state = state.update({ selection: EditorSelection.range(anchor, head) }).state; },
		selection: () => [state.selection.main.anchor, state.selection.main.head],
	};
}

describe("endReviewRound", () => {
	it.each([false, true])("keeps prose and other batches with open editor %s, preserving partial decisions", async open => {
		const { host, entries, notes } = fixture(open);
		await endReviewRound(host, ["old"], "Book");
		expect(notes.get("Book/A.md")).toContain("Already edited prose.");
		expect(notes.get("Book/A.md")).toContain(block("new"));
		for (const text of notes.values()) expect(text).not.toContain("BatchId: old");
		expect(entries.old).toMatchObject({ status: "ended_early", acceptedCount: 4, rejectedCount: 1, rewrittenCount: 1, deferredCount: 2, totalSuggestions: 17 });
		expect(entries.new!.status).toBe("in_progress");
		expect(host.clearNavigation).toHaveBeenCalledWith(["old"]);
	});
	// A card that was shown or accepted leaves its words selected in the open scene.
	it.each([
		["a selected word", 8, 14],
		["a word selected backwards", 14, 8],
		["the cursor in the text", 8, 8],
		["the cursor at the end of the prose", 21, 21],
	])("leaves %s as it was in an open scene, never the whole scene selected", async (_name, anchor, head) => {
		const { host, notes, editors } = fixture(true);
		host.getNoteContextByPath("Book/A.md");
		const editor = editors.get("Book/A.md")!;
		editor.select(anchor, head);
		await endReviewRound(host, ["old", "new"], "Book");
		expect(notes.get("Book/A.md")!.trim()).toBe("Already edited prose.");
		expect(editor.getValue()).toBe(notes.get("Book/A.md"));
		expect(editor.selection()).toEqual([anchor, head]);
	});
	it("leaves the selection as it was when the feedback is put back after a failed save", async () => {
		const { host, notes, originals, editors } = fixture(true);
		host.getNoteContextByPath("Book/A.md");
		const editor = editors.get("Book/A.md")!;
		editor.select(8, 14);
		vi.mocked(host.sync).mockRejectedValueOnce(new Error("Save failed"));
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Changes were rolled back");
		expect(notes).toEqual(originals);
		expect(editor.selection()).toEqual([8, 14]);
	});
	it("ends all selected batches sharing a scene without removing prose", async () => {
		const { host, notes, entries } = fixture();
		await endReviewRound(host, ["old", "new"], "Book");
		expect(notes.get("Book/A.md")?.trim()).toBe("Already edited prose.");
		expect(notes.get("Book/B.md")?.trim()).toBe("Untouched prose.");
		expect(Object.values(entries).every(e => e.status === "ended_early")).toBe(true);
	});
	it("marks a finished pass cleaned and only an unfinished one ended early", async () => {
		const { host, entries, notes } = fixture();
		entries.old = { ...entries.old!, status: "completed" };
		await endReviewRound(host, ["old", "new"], "Book");
		expect(entries.old).toMatchObject({ status: "cleaned", acceptedCount: 4, rejectedCount: 1, rewrittenCount: 1 });
		expect(entries.old!.endedAt).toBeUndefined();
		expect(entries.new!.status).toBe("ended_early");
		for (const text of notes.values()) expect(text).not.toContain("BatchId: old");
	});
	it("puts a finished pass back as finished if saving fails", async () => {
		const { host, entries } = fixture();
		entries.old = { ...entries.old!, status: "completed" };
		vi.mocked(host.sync).mockRejectedValueOnce(new Error("Save failed"));
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Changes were rolled back");
		expect(entries.old!.status).toBe("completed");
	});
	it("stops before any mutation when a scene is missing", async () => {
		const { host, files, notes, originals, process } = fixture(); files.delete("Book/B.md");
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Scene unavailable");
		expect(process).not.toHaveBeenCalled(); expect(notes).toEqual(originals);
	});
	it("stops before any mutation for unfenced feedback", async () => {
		const { host, notes, process } = fixture(); notes.set("Book/B.md", "BatchId: old\nImportedBy: Editorialist\n\n=== EDIT ===\nOriginal: Before\nRevised: After");
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Unfenced feedback");
		expect(process).not.toHaveBeenCalled();
	});
	it("stops before any mutation when a block's closing fence is missing", async () => {
		const { host, notes, process, entries } = fixture();
		notes.set("Book/B.md", "```editorialist-review\nBatchId: old\nImportedBy: Editorialist\n\n=== EDIT ===\nOriginal: Before\nRevised: After\n\nProse.\n\n```js\nconst x = 1;\n```\n");
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Unfenced feedback");
		expect(process).not.toHaveBeenCalled();
		expect(entries.old!.status).toBe("in_progress");
	});
	it("rolls back earlier scenes after a write failure", async () => {
		const { host, notes, originals, process, entries } = fixture();
		process.mockImplementationOnce(async (file, transform) => { notes.set(file.path, transform(notes.get(file.path)!)); });
		process.mockRejectedValueOnce(new Error("Disk error"));
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Changes were rolled back");
		expect(notes).toEqual(originals); expect(entries.old!.status).toBe("in_progress");
		expect(host.clearNavigation).not.toHaveBeenCalled();
	});
	it("restores notes and status if saving fails", async () => {
		const { host, notes, originals, entries } = fixture();
		vi.mocked(host.sync).mockRejectedValueOnce(new Error("Save failed"));
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Changes were rolled back");
		expect(notes).toEqual(originals); expect(entries.old!.status).toBe("in_progress");
	});
	it("keeps a concurrent prose edit and rolls back earlier removals", async () => {
		const { host, notes, originals, process } = fixture();
		process.mockImplementationOnce(async (file, transform) => { notes.set(file.path, transform(notes.get(file.path)!)); notes.set("Book/B.md", "Concurrent edit"); });
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("Scene changed");
		expect(notes.get("Book/A.md")).toBe(originals.get("Book/A.md"));
		expect(notes.get("Book/B.md")).toBe("Concurrent edit");
	});
	// A closing fence the author nudged in still ends the block in Markdown. The
	// scene's own paragraphs and fenced letter after it are not feedback.
	it.each([[" "], ["   "], ["\t"], ["    "]])("keeps the manuscript after a block whose closing fence is indented by %j", async indent => {
		for (const open of [false, true]) {
			const { host, notes } = fixture(open);
			const feedback = createReviewBlock("BatchId: old\nImportedBy: Editorialist\n\n=== EDIT ===\nOriginal: Before\nRevised: After\nWhy: Tighter.").replace(/```$/, `${indent}\`\`\``);
			const rest = "Another paragraph of the scene.\n\n```\nDear June,\nCome home.\n```\n\nThe last sentence.\n";
			notes.set("Book/B.md", `The accepted sentence.\n\n${feedback}\n\n${rest}`);
			await endReviewRound(host, ["old"], "Book");
			expect(notes.get("Book/B.md")).toBe(`The accepted sentence.\n\n${rest}`);
		}
	});
	it("refuses a changed active book", async () => {
		const { host, process } = fixture(); host.getScopeFolder = () => "Other";
		await expect(endReviewRound(host, ["old"], "Book")).rejects.toThrow("active book changed");
		expect(process).not.toHaveBeenCalled();
	});
});

describe("round selection", () => {
	it("excludes other books, mixed-book batches and already retired batches", () => {
		const entries = [entry(), entry("other", ["Other/A.md"]), entry("mixed", ["Book/A.md", "Other/B.md"]), { ...entry("ended"), status: "ended_early" as const }];
		expect(getEndableRoundBatches(entries, "Book", "old").map(e => e.batchId)).toEqual(["old"]);
	});
	it("without a configured book only offers the current batch", () => {
		expect(getEndableRoundBatches([entry(), entry("other")], null, "old").map(e => e.batchId)).toEqual(["old"]);
		expect(getEndableRoundBatches([entry()], null, null)).toEqual([]);
	});
});
