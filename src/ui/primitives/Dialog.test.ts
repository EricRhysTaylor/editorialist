// @vitest-environment happy-dom
import { Modal, type App } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDialog } from "./Dialog";

vi.mock("obsidian", () => import("../../../tests/mocks/obsidianDom"));

beforeEach(() => document.body.replaceChildren());

describe("Instrument Panel dialogs", () => {
	it("keeps the native title and actions outside the scrolling body across steps", () => {
		const modal = new Modal({} as App);
		const title = modal.titleEl;
		const initial = buildDialog(modal, "Manuscript target", "medium", "Pride & Prejudice");
		expect(initial.context.textContent).toBe("Pride & Prejudice");
		expect(initial.body.nextElementSibling).toBe(initial.footer);
		initial.footer.createEl("button", { text: "Use target" });
		const next = buildDialog(modal, "Review changes", "large");
		expect(modal.modalEl.dataset.size).toBe("large");
		expect(modal.contentEl.querySelectorAll(".modal-title")).toHaveLength(1);
		expect(modal.contentEl.querySelector(".modal-title")).toBe(title);
		expect(title.textContent).toBe("Review changes");
		expect(next.context.textContent).toBe("");
		expect(modal.contentEl.contains(initial.footer)).toBe(false);
		expect(next.body.previousElementSibling?.contains(title)).toBe(true);
	});
});
