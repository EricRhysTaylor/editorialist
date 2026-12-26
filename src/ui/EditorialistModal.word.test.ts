// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorialistModal } from "./EditorialistModal";
import type { ReviewImportBatch } from "../models/ReviewImport";

vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));

const NONE = { formatting: 0, headings: 0, paragraphBreaks: 0, unplacedComments: 0, unconverted: 0 };

function preview(options: { skipped?: Partial<typeof NONE>; hasSceneIds?: boolean; authors?: string[]; studio?: boolean; commentCount?: number; prompt?: string; unmatched?: boolean } = {}): HTMLElement {
	const modal = new EditorialistModal({} as never, { noteUnitLabel: "scene" } as never);
	const conversion = { text: "Reviewer: Morgan Lee", edits: 5, cuts: 1, memos: options.studio ? 1 : 0,
		placements: options.studio ? [{ sceneId: "scn_a", studioReply: { passage: "Wait.", prompt: options.prompt ?? "Studio · Question · Too soon?", reply: "I would wait." } }] : [],
		hasSceneIds: options.hasSceneIds ?? true, skipped: { ...NONE, ...options.skipped } };
	Object.assign(modal, {
		clipboardState: "empty", showManualPaste: true, manualText: conversion.text,
		wordImport: {
			fileName: "Chapters 1-12 edits.docx", bytes: new Uint8Array(), document: {},
			authors: (options.authors ?? ["Morgan Lee"]).map((name) => ({ name, changes: 6 })),
			author: "Morgan Lee", reviewerType: "copy-editor", conversion,
		},
	});
	if (options.commentCount) {
		const n = options.commentCount;
		Object.assign(conversion, { edits: 0, cuts: 0, memos: n });
		Object.assign(modal, {
			manualValidationState: "ok",
			manualBatch: { results: [], groups: [
				{ isReady: true, fileName: "Other scene", memos: [{ routing: { sceneId: "scn_b" } }], suggestions: [] },
				{ isReady: true, fileName: "Jane’s Admiration", memos: options.unmatched ? [] : [{ routing: { sceneId: "scn_a" } }], suggestions: [] },
			], unroutedMemos: options.unmatched ? [{ memo: { routing: { sceneId: "scn_a" } } }] : [],
				summary: { totalSuggestions: 0, totalMemos: n, totalRoutedMemos: n, totalMatchedScenes: n, totalUnresolvedMatches: 0, totalExactMatches: 0 } },
		});
	}
	(Reflect.get(modal, "render") as () => void).call(modal);
	return modal.contentEl;
}

beforeEach(() => document.body.replaceChildren());

describe("Revision notes import actions", () => {
	it("checks the new paste before letting an earlier import button write it", async () => {
		const batch = {
			results: [], groups: [{ isReady: true, memos: [], suggestions: [] }], unroutedMemos: [],
			summary: { totalSuggestions: 1, totalMemos: 0, totalMatchedScenes: 1, totalExactMatches: 1, totalUnresolvedMatches: 0 },
		};
		const unrelated = { ...batch, summary: { ...batch.summary, totalUnresolvedMatches: 1, totalExactMatches: 0 } };
		const onImportBatch = vi.fn().mockResolvedValue(false);
		const onInspectBatch = vi.fn().mockResolvedValue(unrelated);
		const modal = new EditorialistModal({} as never, { onInspectBatch, onImportBatch } as never);
		Object.assign(modal, {
			clipboardState: "empty", showManualPaste: true, manualText: "Reviewer: Morgan",
			manualBatch: batch, manualValidationState: "ok",
		});
		(Reflect.get(modal, "render") as () => void).call(modal);
		const action = (text: string) => [...modal.modalEl.querySelectorAll("button")].find((b) => b.textContent === text);
		const previous = action("Import and start review")!;
		const input = modal.modalEl.querySelector("textarea")!;
		input.value = "Reviewer: Another editor";
		input.dispatchEvent(new Event("input"));
		previous.click();
		await vi.waitFor(() => expect(action("Import anyway")).toBeDefined());
		expect(onImportBatch).not.toHaveBeenCalled();
		expect(modal.modalEl.querySelector(".editorialist-control-modal__validation-ok")).toBeNull();
		action("Preview scenes")!.click();
		await vi.waitFor(() => expect(action("Hide preview")).toBeDefined());
		const summary = modal.modalEl.querySelector(".editorialist-control-modal__summary");
		expect(summary?.textContent).toContain("1 proposed scene");
		expect(summary?.textContent).not.toContain("matched");
		action("Hide preview")!.click();
		await vi.waitFor(() => expect(action("Preview scenes")).toBeDefined());
		expect(modal.modalEl.querySelector(".editorialist-control-modal__summary")).toBeNull();
		expect(onImportBatch).not.toHaveBeenCalled();
		action("Import anyway")!.click();
		await vi.waitFor(() => expect(onImportBatch).toHaveBeenCalledOnce());
		modal.close();
	});
});

describe("Clipboard feedback that names no scene", () => {
	async function clickCard(result: string) {
		const batch = {
			batchId: "preview-pass", results: [], groups: [{ isReady: true, filePath: "Book/Other.md", fileName: "Other scene", memos: [], suggestions: [] }], unroutedMemos: [],
			summary: { totalSuggestions: 1, totalMemos: 0, totalRoutedMemos: 0, totalMatchedScenes: 1, totalExactMatches: 1, totalUnresolvedMatches: 0 },
		};
		const onImportRawToActiveNote = vi.fn().mockResolvedValue(result);
		const onImportBatch = vi.fn().mockResolvedValue(true);
		const modal = new EditorialistModal({} as never, { onImportRawToActiveNote, onImportBatch, isBatchImported: () => false } as never);
		Object.assign(modal, { clipboardState: "ready", clipboardBatch: { batch, rawText: "Reviewer: Morgan" } });
		const close = vi.spyOn(modal, "close").mockImplementation(() => {});
		await (Reflect.get(modal, "handleDetectionAction") as (id: string) => Promise<void>).call(modal, "active-book");
		expect(onImportRawToActiveNote).toHaveBeenCalledWith("Reviewer: Morgan", true);
		return { modal, batch, close, onImportBatch };
	}

	it("stays open on a preview that can import when the destination needs checking", async () => {
		const { modal, batch, close, onImportBatch } = await clickCard("check_destinations");
		expect(close).not.toHaveBeenCalled();
		const action = [...modal.modalEl.querySelectorAll("button")].find(button => button.textContent === "Import and start review");
		expect(action).toBeDefined();
		action!.click();
		await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
		expect(onImportBatch).toHaveBeenCalledWith(batch, true, undefined);
	});

	it.each([["done", 1], ["stopped", 0]])("closes only when the import is %s", async (result, closed) => {
		const { modal, close } = await clickCard(result);
		expect(close).toHaveBeenCalledTimes(closed);
		expect(Reflect.get(modal, "showAssignments")).toBe(false);
	});
});

it.each([true, false])("offers to import a block in the note only when reviews stay in notes (separate files: %s)", separateReviews => {
	const modal = new EditorialistModal({} as never, {
		detectFileWrittenReviewBlocks: true, currentNoteReviewBlockState: "unimported", separateReviews,
	} as never);
	Object.assign(modal, { clipboardState: "empty" });
	(Reflect.get(modal, "render") as () => void).call(modal);
	const buttons = [...modal.modalEl.querySelectorAll("button")].map(button => button.textContent);
	expect(buttons.includes("Import & start review")).toBe(!separateReviews);
	expect(buttons.includes("Paste AI feedback")).toBe(separateReviews);
});

describe("Word import preview", () => {
	it.each([false, true])("keeps the Word file only if the batch was imported (%s)", async (imported) => {
		const onImportBatch = vi.fn(async (_batch: ReviewImportBatch, _start: boolean, afterImport?: () => Promise<void>) => { if (imported) await afterImport?.(); return imported; });
		const onKeepWordFile = vi.fn().mockResolvedValue(undefined);
		const modal = new EditorialistModal({} as never, { onImportBatch, onKeepWordFile } as never);
		const bytes = new Uint8Array([1, 2]);
		Object.assign(modal, { manualText: "word conversion", wordImport: { fileName: "Review.docx", author: "Morgan", bytes, conversion: { text: "word conversion" } } });
		const batch = { batchId: "batch-1" } as ReviewImportBatch;
		const result = await (Reflect.get(modal, "importManualBatch") as (batch: ReviewImportBatch) => Promise<boolean>).call(modal, batch);
		expect(result).toBe(imported);
		if (imported) expect(onKeepWordFile).toHaveBeenCalledWith("batch-1", "Review.docx", "Morgan", bytes);
		else expect(onKeepWordFile).not.toHaveBeenCalled();
	});

	it("keeps the Word file when placed entries are imported from the destinations preview", async () => {
		const onImportBatch = vi.fn(async (_batch: ReviewImportBatch, _start: boolean, afterImport?: () => Promise<void>) => { await afterImport?.(); return true; });
		const onKeepWordFile = vi.fn().mockResolvedValue(undefined);
		const modal = new EditorialistModal({} as never, { onImportBatch, onKeepWordFile } as never);
		const bytes = new Uint8Array([1, 2]);
		Object.assign(modal, { manualText: "word conversion", wordImport: { fileName: "Review.docx", author: "Morgan", bytes, conversion: { text: "word conversion" } } });
		vi.spyOn(modal as unknown as { render(): void }, "render").mockImplementation(() => {});
		vi.spyOn(modal as unknown as { finishBatchImport(): Promise<void> }, "finishBatchImport").mockResolvedValue(undefined);
		const batch = { batchId: "batch-1", results: [], unroutedMemos: [{}], groups: [{ isReady: true }] } as unknown as ReviewImportBatch;
		const root = document.createElement("div");
		(Reflect.get(modal, "renderAssignmentsActions") as (parent: HTMLElement, batch: ReviewImportBatch) => void).call(modal, root, batch);
		root.querySelector<HTMLButtonElement>("button")!.click();
		await vi.waitFor(() => expect(onKeepWordFile).toHaveBeenCalledWith("batch-1", "Review.docx", "Morgan", bytes));
	});

	it("retries a failed Word-file save without importing the review a second time", async () => {
		const onImportBatch = vi.fn(async (_batch: ReviewImportBatch, _start: boolean, afterImport?: () => Promise<void>) => { await afterImport?.(); return true; });
		const onKeepWordFile = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(undefined);
		const modal = new EditorialistModal({} as never, { onImportBatch, onKeepWordFile } as never);
		Object.assign(modal, { manualText: "word conversion", wordImport: { fileName: "Review.docx", author: "Morgan", bytes: new Uint8Array([1]), conversion: { text: "word conversion" } } });
		const batch = { batchId: "batch-1" } as ReviewImportBatch;
		const importBatch = (Reflect.get(modal, "importManualBatch") as (batch: ReviewImportBatch) => Promise<boolean>).bind(modal);
		expect(await importBatch(batch)).toBe(false);
		// Re-inspecting the same Word text may produce a different batch ID.
		expect(await importBatch({ batchId: "batch-2" } as ReviewImportBatch)).toBe(true);
		expect(onImportBatch).toHaveBeenCalledOnce();
		expect(onKeepWordFile).toHaveBeenCalledTimes(2);
		expect(onKeepWordFile).toHaveBeenLastCalledWith("batch-1", "Review.docx", "Morgan", expect.any(Uint8Array));
	});
	it("names the editor, shows the file, and counts only what came in", () => {
		const el = preview();
		expect(el.querySelector(".editorialist-dialog__bar .editorialist-control-modal__word-file")?.getAttribute("aria-label")).toBe("Word file: Chapters 1-12 edits.docx");
		expect(el.querySelector(".editorialist-control-modal__word-controls")?.textContent).toContain("Morgan Lee’s tracked changes");
		expect(el.querySelector(".editorialist-control-modal__word-counts")?.textContent).toBe("5 edits · 1 cut");
	});

	it("pairs the passage, question and reply with the routed scene, regardless of group order", () => {
		const el = preview({ studio: true, commentCount: 2 });
		const thread = el.querySelector(".editorialist-control-modal__word-thread")!;
		expect(thread.querySelector(".editorialist-control-modal__word-source")?.textContent).toBe("Jane’s Admiration“Wait.”");
		expect([...thread.querySelectorAll(".editorialist-control-modal__word-line")].map(row => row.textContent))
			.toEqual(["You askedToo soon?", "Morgan LeeI would wait."]);
		expect(el.textContent).not.toContain("Studio ·");
		expect([...el.querySelectorAll(".editorialist-dialog__footer button")].map(b => b.textContent))
			.toEqual(["Back", "Preview scenes", "Import and start review"]);
		expect(el.querySelector(".editorialist-control-modal__word-hint")?.textContent).toContain("leaves your Studio notes open");
	});

	it("retains the replacement and the complete reason for a suggested edit", () => {
		const el = preview({ studio: true, prompt: "Studio · Suggest edit · Stop. · Shorter · More urgent." });
		expect(el.querySelector(".editorialist-control-modal__word-line")?.textContent).toBe("You suggested“Stop.” · Shorter · More urgent.");
		expect(el.querySelector(".editorialist-control-modal__word-counts")?.textContent).toBe("5 edits · 1 cut · 1 comment");
	});

	it("keeps unknown kinds and all prompt text when a scene cannot be placed", () => {
		const el = preview({ studio: true, prompt: "Studio · Nota · Wait · really?", unmatched: true, commentCount: 2 });
		const row = el.querySelector(".editorialist-control-modal__word-thread")!;
		expect(row.textContent).toContain("Scene not matched");
		expect(row.textContent).not.toContain("Other scene");
		expect(row.textContent).toContain("NotaWait · really?");
		expect(el.querySelector(".editorialist-control-modal__validation-warn")?.textContent).toContain("1 comment");
	});

	it.each([0, 2])("keeps Word diagnostics about the file when no scenes match (%i comments)", count => {
		const modal = new EditorialistModal({} as never, {} as never);
		Object.assign(modal, { manualText: "Word", wordImport: { conversion: { text: "Word" } } });
		const error = Reflect.get(modal, "diagnoseManualBatch").call(modal, {
			summary: { totalSuggestions: 0, totalMemos: count, totalRoutedMemos: 0 }, groups: [],
		});
		expect(error.headline).toBe(count ? "No matching scenes for this Word file" : "No edits or comments to import");
		expect(JSON.stringify(error)).not.toMatch(/\bAI\b|paste|template/i);
	});

	it("offers the author picker only when the file has several authors", () => {
		expect(preview().querySelectorAll(".editorialist-control-modal__word-field")).toHaveLength(1);
		expect(preview({ authors: ["Morgan Lee", "Sam Ortiz"] }).querySelectorAll(".editorialist-control-modal__word-field")).toHaveLength(2);
	});

	it("flags editor's words that did not come in, apart from layout Word keeps", () => {
		const el = preview({ hasSceneIds: false, skipped: { unconverted: 1, unplacedComments: 2, formatting: 3, paragraphBreaks: 1 } });
		const warning = el.querySelector(".editorialist-control-modal__word-callout.is-warning")?.textContent ?? "";
		expect(warning).toContain("1 change could not be brought in");
		expect(warning).toContain("2 comments not tied to a scene");
		expect(warning).not.toContain("formatting");
		expect(el.querySelector("details summary")?.textContent).toBe("What stays in Word (2)");
		expect(el.querySelectorAll("details li")).toHaveLength(2);
		expect(el.querySelectorAll(".editorialist-control-modal__word-callout")).toHaveLength(2);
	});

	it("shows no notes when everything came in", () => {
		const el = preview();
		expect(el.querySelector(".editorialist-control-modal__word-callout")).toBeNull();
		expect(el.querySelector("details")).toBeNull();
	});
});

it.each(["clipboardBatch", "clipboardEditorialism"])("keeps preparation available with %s present", key => {
	const source = { path: "A.md", title: "A", note: "A" };
	const modal = new EditorialistModal({} as never, {
		reviewSources: { sources: [source], currentPath: source.path, scope: "book" },
	} as never);
	Object.assign(modal, { [key]: {} });
	const root = document.body.createDiv();
	Reflect.get(modal, "renderSendStep").call(modal, root);
	expect(root.textContent).toContain("Prepare for AI");
	expect(root.querySelector("select")?.value).toBe("current");
});

it.each([["scene", "Preview scenes"], ["note", "Preview notes"]])("labels clipboard actions for a %s", (noteUnitLabel, previewLabel) => {
	const modal = new EditorialistModal({} as never, { noteUnitLabel } as never);
	const batch = {
		results: [], groups: [{ isReady: true, memos: [], suggestions: [] }], unroutedMemos: [],
		summary: { totalSuggestions: 1, totalMemos: 0, totalMatchedScenes: 1, totalExactMatches: 0, totalUnresolvedMatches: 1 },
	};
	Object.assign(modal, { clipboardState: "ready", clipboardBatch: { batch, rawText: "Reviewer: Morgan" } });
	const root = document.body.createDiv();
	Reflect.get(modal, "renderBringBackStep").call(modal, root);
	const buttons = [...root.querySelectorAll("button")].map(button => button.textContent);
	expect(buttons).toContain(previewLabel);
	expect(buttons).toContain("Paste AI feedback");
});

it.each([1, 2])("gives a single comment count for a Word reply batch (%i)", count => {
	const el = preview({ studio: true, commentCount: count });
	const text = el.textContent!;
	const label = count === 1 ? "1 comment" : "2 comments";
	expect(text.split(label)).toHaveLength(2);
	expect(text).toContain(label + " ready");
	expect(text).not.toMatch(/memo/i);
});
