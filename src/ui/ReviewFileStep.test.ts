// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { ReviewFileStep } from "./ReviewFileStep";
import { createReviewAttachment } from "./primitives/ReviewAttachment";

vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));
vi.mock("./primitives/ReviewAttachment", () => ({ createReviewAttachment: vi.fn() }));

function view(allowManuscript: boolean) {
	const root = document.body.createDiv();
	const sources = ["A", "B", "C"].map(title => ({ title, path: title + ".md", note: title, sceneId: "scn_" + title }));
	const step = new ReviewFileStep({ sources, currentPath: "B.md", allowManuscript, read: async s => "Prose " + s.title }, "Novel", "scene");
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
		const { root, choose, step } = view(true);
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
		const { root } = view(false);
		expect(root.querySelector("option[value=all]")).toBeNull();
	});

	it("discards a file that finishes after closing the dialog", async () => {
		const file = { drag: vi.fn(), reveal: vi.fn(), dispose: vi.fn().mockResolvedValue(undefined) };
		const { root, step } = view(true);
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
		allowManuscript: true, read: async () => "Prose\n~~~\nPrivate block\n~~~",
	}, "Novel", "scene");
	step.mount(root);
	root.querySelector("button")!.click();
	await vi.waitFor(() => expect(root.textContent).toContain("1 fenced block left out"));
	step.clear();
});
