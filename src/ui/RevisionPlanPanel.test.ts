// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { RevisionPlanPanel } from "./RevisionPlanPanel";

vi.mock("./AuthorTargetPanel", () => ({ AuthorTargetPanel: class {} }));
vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));

it.each(["button", "manual clear"])("unschedules a kept session using the %s without changing the work", mode => {
	const panel = new RevisionPlanPanel({ app: {} } as never, {} as never);
	const entry = { id: "session", day: "2026-12-21", locked: true, lowMinutes: 10, highMinutes: 20, done: false, afterId: "first" };
	const edit = vi.fn((id: string, update: (item: typeof entry) => void) => { expect(id).toBe(entry.id); update(entry); });
	Object.assign(panel, { edit });
	const root = panel.contentEl;
	const draw = () => Reflect.get(panel, "renderSessionDate").call(panel, root, entry);
	draw();
	const button = root.querySelector("button")!;
	expect(button.textContent).toBe("Unschedule");
	if (mode === "button") button.click();
	else {
		const input = root.querySelector("input")!;
		input.value = "";
		input.dispatchEvent(new Event("change"));
		// Retyping one part of the date empties the field for a moment; that keeps the date and lock.
		expect(edit).not.toHaveBeenCalled();
		input.dispatchEvent(new Event("blur"));
	}
	expect(edit).toHaveBeenCalledOnce();
	expect(entry).toEqual({ id: "session", day: null, lowMinutes: 10, highMinutes: 20, done: false, afterId: "first" });
	root.empty();
	draw();
	expect(root.querySelector("button")).toBeNull();
});

it("keeps a kept session's date and lock while one part of its date is retyped", () => {
	const panel = new RevisionPlanPanel({ app: {} } as never, {} as never);
	const entry = { id: "session", day: "2026-12-21" as string | null, locked: true };
	const edit = vi.fn((_id: string, update: (item: typeof entry) => void) => { update(entry); });
	Object.assign(panel, { edit });
	const root = panel.contentEl;
	Reflect.get(panel, "renderSessionDate").call(panel, root, entry);
	const input = root.querySelector("input")!;
	input.value = "";
	input.dispatchEvent(new Event("change"));
	input.value = "2026-11-21";
	input.dispatchEvent(new Event("change"));
	input.dispatchEvent(new Event("blur"));
	expect(edit).toHaveBeenCalledOnce();
	expect(entry).toEqual({ id: "session", day: "2026-11-21", locked: true });
});

it("opens the work list with Auto-plan first when a book has no sessions", () => {
	const openDeliveryScheduler = vi.fn();
	const panel = new RevisionPlanPanel({ app: {} } as never, { getEditorialDeliveries: () => [], openDeliveryScheduler } as never);
	const work = { kind: "pending", path: "Book/1.md", locator: "Fix the ending", title: "Fix the ending", detail: "Chapter one" };
	Object.assign(panel, { candidates: [work] });
	const root = panel.contentEl;
	// A populated book's collapsed list must not hide an empty book's first action.
	panel["sectionOpen"].set("book-work", false);
	panel["renderBacklog"](root);
	panel["restoreSections"](root);
	const fold = root.querySelector("details")!;
	expect(fold.open).toBe(true);
	const start = fold.querySelector<HTMLButtonElement>(".editorialist-plan__backlog-list button")!;
	expect(start.textContent).toBe("Auto-plan all 1 open item");
	start.click();
	expect(openDeliveryScheduler).toHaveBeenCalledWith(null);
	expect(fold.querySelector(".editorialist-plan__add")).toBeTruthy();
});
