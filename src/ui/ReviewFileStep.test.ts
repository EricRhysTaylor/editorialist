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
		expect((await step.instructions()).context.sceneIds?.map(s => s.id)).toEqual(["scn_A", "scn_C"]);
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

	it("offers the entire manuscript only for structured books", async () => {
		const { root, choose, step } = view("book");
		choose("all");
		expect(root.textContent).toContain("Entire manuscript");
		expect((await step.instructions()).context.sceneIds).toHaveLength(3);
	});

	it("opens a folder with only the current note selected, then selects and clears the visible list", async () => {
		const { root, step } = view("folder");
		expect(root.querySelector("select")!.value).toBe("choose");
		expect(root.textContent).toContain("Novel · 1 note selected");
		expect((await step.instructions()).context.sceneIds?.map(s => s.id)).toEqual(["scn_B"]);
		const all = root.querySelector<HTMLInputElement>(".editorialist-review-file__all input")!;
		expect(all.indeterminate).toBe(true);
		all.click();
		expect((await step.instructions()).context.sceneIds).toHaveLength(3);
		expect(all.checked).toBe(true);
		all.click();
		expect(root.querySelector("button")!.disabled).toBe(true);
		root.querySelectorAll<HTMLInputElement>("input")[1]!.click();
		expect(all.indeterminate).toBe(true);
		expect((await step.instructions()).context.sceneIds?.map(s => s.id)).toEqual(["scn_A"]);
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

it.each([true, false])("keeps folder exports opt-in when selected text is present or the note is outside the folder (%s)", async selected => {
	const root = document.body.createDiv();
	const step = new ReviewFileStep({
		sources: [{ title: "Draft", path: "Draft.md", note: "Draft" }],
		currentPath: selected ? "Draft.md" : "Other.md", selectedText: "Draft text",
		scope: "folder", read: async () => "Draft text",
	}, "Novel", "note");
	step.mount(root);
	expect(root.querySelector("select")!.value).toBe(selected ? "selection" : "choose");
	expect(root.querySelector("button")!.disabled).toBe(!selected);
	expect((await step.instructions()).passage).toBe(selected ? "Draft text" : undefined);
	expect(root.querySelector("option[value=all]")).toBeNull();
});

it("copies a passage only as it can be prepared, by the note as it is now", async () => {
	const root = document.body.createDiv();
	let note = "Prose\n~~~\nQuill\n~~~";
	const step = new ReviewFileStep({
		sources: [{ title: "A", path: "A.md", note: "A" }], currentPath: "A.md", selectedText: "Quill",
		scope: "book", read: async () => note,
	}, "Novel", "scene");
	step.mount(root);
	expect((await step.instructions()).passage).toBeUndefined();
	expect((await step.instructions()).context.noteNames).toEqual(["A"]);
	root.querySelector("button")!.click();
	expect((await step.instructions()).passage).toBeUndefined();
	await vi.waitFor(() => expect(root.textContent).toContain("Prepare for AI"));
	expect((await step.instructions()).passage).toBeUndefined();

	note = "Quill prose";
	expect((await step.instructions()).passage).toBe("Quill");
	const file = { drag: vi.fn(() => false), reveal: vi.fn(), dispose: vi.fn().mockResolvedValue(undefined) };
	vi.mocked(createReviewAttachment).mockResolvedValueOnce(file);
	root.querySelector("button")!.click();
	await vi.waitFor(() => expect(root.textContent).toContain("Change"));
	expect((await step.instructions()).passage).toBeUndefined();
	step.clear();
	expect((await step.instructions()).passage).toBe("Quill");
});

it.each([
	["Quill %%x%% prose.", "Quill  prose."],
	["Quill <!-- x --> prose.\n~~~\ny\n~~~\nEnd.", "Quill  prose.\n\nEnd."],
	["Quill %%query: Too long?%% prose. %%x%%", "%%query: Too long?%%Quill  prose."],
	["%%query: Too long?%%", "%%query: Too long?%%"],
	["Quill\n\n[//]: # (%%query: x?%%)\n\nprose.", "Quill\n\nprose."],
	["Quill\n\n[//]: # (x) %%query: x?%%\n\nprose.", "Quill\n\nprose."],
	["%%query: Too long?%%\n\n> [//]: # \"x %%query: x?%%\"\n\nQuill ![[a]] %%query: Too short?%% prose.", "%%query: Too long?%%%%query: Too short?%%>\n\nQuill   prose."],
	["Quill <!-- %%query: x?%% --> prose.", "Quill  prose."],
	["Quill %%x", undefined],
	["y%% Quill", undefined],
])("copies the text and the author's questions of a passage (%s)", async (selectedText, copied) => {
	const step = new ReviewFileStep({
		sources: [{ title: "A", path: "A.md", note: "A" }], currentPath: "A.md", selectedText,
		scope: "book", read: async () => "Opening. " + selectedText + "\nEnding.",
	}, "Novel", "scene");
	expect((await step.instructions()).passage).toBe(copied);
});

it.each(["Opening.\n~~~\nTEXT\n~~~\nEnding.", "Opening.\n\n[//]: # (TEXT)\n\nEnding.", "Opening. <!-- TEXT --> Ending."])("copies no question that the note holds in something else (%s)", async note => {
	const selectedText = "%%query: Too long?%%";
	const step = new ReviewFileStep({
		sources: [{ title: "A", path: "A.md", note: "A" }], currentPath: "A.md", selectedText,
		scope: "book", read: async () => note.replace("TEXT", selectedText),
	}, "Novel", "scene");
	expect((await step.instructions()).passage).toBeUndefined();
});
