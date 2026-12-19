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
	}
	expect(edit).toHaveBeenCalledOnce();
	expect(entry).toEqual({ id: "session", day: null, lowMinutes: 10, highMinutes: 20, done: false, afterId: "first" });
	root.empty();
	draw();
	expect(root.querySelector("button")).toBeNull();
});
