// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { ReviewFileStep } from "./ReviewFileStep";
import { createReviewAttachment } from "./primitives/ReviewAttachment";

vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));
vi.mock("./primitives/ReviewAttachment", () => ({ createReviewAttachment: vi.fn() }));

function view(scope: "book" | "folder" | "individual") {
	const root = document.body.createDiv();
	const sources = ["A", "B", "C"].map(title => ({ title, path: title + ".md", note: title, sceneId: "scn_" + title }));
	const step = new ReviewFileStep({ sources, currentPath: "B.md", scope, read: async s => "Prose " + s.title }, "Novel", "scene");
	step.mount(root);
	const choose = (value: string) => {
		const select = root.querySelector("select")!;
		select.value = value;
		select.dispatchEvent(new Event("change"));
	};
	return { step, root, choose };
}

describe("Revision notes send step", () => {
	it("prepares only checked scenes, drags the saved file and discards it on change", async () => {
		const file = { drag: vi.fn(() => true), reveal: vi.fn(), dispose: vi.fn().mockResolvedValue(undefined) };
		vi.mocked(createReviewAttachment).mockResolvedValue(file);
		const { root, choose, step } = view("book");
		expect(root.querySelector("select")!.value).toBe("current");
		choose("choose");
		const boxes = root.querySelectorAll("input");
		boxes[1]!.click();
		expect(root.querySelector("button")!.disabled).toBe(true);
		boxes[2]!.click();
		boxes[0]!.click();
		root.querySelector("button")!.click();
		await vi.waitFor(() => expect(root.textContent).toContain("Novel — Review.md"));
		expect(step.instructions().context.sceneIds?.map(s => s.id)).toEqual(["scn_A", "scn_C"]);
		const drag = root.querySelector("[draggable]")!;
		drag.dispatchEvent(new Event("dragstart"));
		expect(file.drag).toHaveBeenCalledOnce();
		expect(file.reveal).not.toHaveBeenCalled();
		root.querySelector("button")!.click();
		expect(file.dispose).toHaveBeenCalledOnce();
		expect(root.querySelector("[draggable]")).toBeNull();
	});

	it("keeps whole-vault targets opt-in per file", () => {
		const { root } = view("individual");
		expect(root.querySelector("option[value=all]")).toBeNull();
		root.querySelector("select")!.value = "choose";
		root.querySelector("select")!.dispatchEvent(new Event("change"));
		expect(root.textContent).not.toContain("Select all");
	});

	it("offers the entire manuscript only for structured books", () => {
		const { root, choose, step } = view("book");
		choose("all");
		expect(root.textContent).toContain("Entire manuscript");
		expect(step.instructions().context.sceneIds).toHaveLength(3);
	});

	it("opens a folder with only the current note selected, then selects and clears the visible list", () => {
		const { root, step } = view("folder");
		expect(root.querySelector("select")!.value).toBe("choose");
		expect(root.textContent).toContain("Novel · 1 note selected");
		expect(step.instructions().context.sceneIds?.map(s => s.id)).toEqual(["scn_B"]);
		const all = root.querySelector<HTMLInputElement>(".editorialist-review-file__all input")!;
		expect(all.indeterminate).toBe(true);
		all.click();
		expect(step.instructions().context.sceneIds).toHaveLength(3);
		expect(all.checked).toBe(true);
		all.click();
		expect(root.querySelector("button")!.disabled).toBe(true);
		root.querySelectorAll<HTMLInputElement>("input")[1]!.click();
		expect(all.indeterminate).toBe(true);
		expect(step.instructions().context.sceneIds?.map(s => s.id)).toEqual(["scn_A"]);
		expect(root.querySelector("option[value=all]")).toBeNull();
	});

	it("discards a file that finishes after closing the dialog", async () => {
		const file = { drag: vi.fn(), reveal: vi.fn(), dispose: vi.fn().mockResolvedValue(undefined) };
		const { root, step } = view("book");
		vi.mocked(createReviewAttachment).mockImplementationOnce(async () => { step.clear(); return file; });
		root.querySelector("button")!.click();
		await vi.waitFor(() => expect(file.dispose).toHaveBeenCalledOnce());
		expect(root.querySelector("[draggable]")).toBeNull();
	});
});

it("names omitted fenced blocks in the ready row", async () => {
	const file = { drag: vi.fn(() => false), reveal: vi.fn(), dispose: vi.fn().mockResolvedValue(undefined) };
	vi.mocked(createReviewAttachment).mockResolvedValueOnce(file);
	const root = document.body.createDiv();
	const step = new ReviewFileStep({
		sources: [{ title: "A", path: "A.md", note: "A" }], currentPath: "A.md",
		scope: "book", read: async () => "Prose\n~~~\nPrivate block\n~~~",
	}, "Novel", "scene");
	step.mount(root);
	root.querySelector("button")!.click();
	await vi.waitFor(() => expect(root.textContent).toContain("1 fenced block left out"));
	step.clear();
});

it.each([true, false])("keeps folder exports opt-in when selected text is present or the note is outside the folder (%s)", selected => {
	const root = document.body.createDiv();
	const step = new ReviewFileStep({
		sources: [{ title: "Draft", path: "Draft.md", note: "Draft" }],
		currentPath: selected ? "Draft.md" : "Other.md", selectedText: "Draft text",
		scope: "folder", read: async () => "Draft text",
	}, "Novel", "note");
	step.mount(root);
	expect(root.querySelector("select")!.value).toBe(selected ? "selection" : "choose");
	expect(root.querySelector("button")!.disabled).toBe(!selected);
	expect(step.instructions().passage).toBe(selected ? "Draft text" : undefined);
	expect(root.querySelector("option[value=all]")).toBeNull();
});

it("keeps a passage out of the instructions once it could not be prepared", async () => {
	const root = document.body.createDiv();
	let note = "Prose\n~~~\nQuill\n~~~";
	const step = new ReviewFileStep({
		sources: [{ title: "A", path: "A.md", note: "A" }], currentPath: "A.md", selectedText: "Quill",
		scope: "book", read: async () => note,
	}, "Novel", "scene");
	step.mount(root);
	const choose = (value: string) => {
		const select = root.querySelector("select")!;
		select.value = value;
		select.dispatchEvent(new Event("change"));
	};
	expect(step.instructions().passage).toBe("Quill");
	root.querySelector("button")!.click();
	expect(step.instructions().passage).toBeUndefined();
	await vi.waitFor(() => expect(root.textContent).toContain("Prepare for AI"));
	expect(step.instructions().passage).toBeUndefined();
	choose("current");
	choose("selection");
	expect(step.instructions().passage).toBeUndefined();

	note = "Quill prose";
	const file = { drag: vi.fn(() => false), reveal: vi.fn(), dispose: vi.fn().mockResolvedValue(undefined) };
	vi.mocked(createReviewAttachment).mockResolvedValueOnce(file);
	root.querySelector("button")!.click();
	await vi.waitFor(() => expect(root.textContent).toContain("Change"));
	step.clear();
	expect(step.instructions().passage).toBe("Quill");
});

it.each([true, false])("goes by the newest preparation when an older one ends later (newest refused: %s)", async refused => {
	const fenced = "Prose\n~~~\nQuill\n~~~";
	const file = { drag: vi.fn(() => false), reveal: vi.fn(), dispose: vi.fn().mockResolvedValue(undefined) };
	vi.mocked(createReviewAttachment).mockResolvedValue(file);
	const root = document.body.createDiv();
	const reads: ((note: string) => void)[] = [];
	const step = new ReviewFileStep({
		sources: [{ title: "A", path: "A.md", note: "A" }], currentPath: "A.md", selectedText: "Quill",
		scope: "book", read: () => new Promise(resolve => { reads.push(resolve); }),
	}, "Novel", "scene");
	step.mount(root);
	const prepare = () => root.querySelector("button")!.click();
	const choose = (value: string) => {
		const select = root.querySelector("select")!;
		select.value = value;
		select.dispatchEvent(new Event("change"));
	};
	prepare();
	choose("current");
	choose("selection");
	expect(step.instructions().passage).toBe("Quill");
	prepare();
	reads[1]!(refused ? fenced : "Quill prose");
	await vi.waitFor(() => expect(root.textContent).toContain(refused ? "Prepare for AI" : "Change"));
	reads[0]!(refused ? "Quill prose" : fenced);
	await new Promise(resolve => { window.setTimeout(resolve, 0); });
	step.clear();
	expect(step.instructions().passage).toBe(refused ? undefined : "Quill");
});
