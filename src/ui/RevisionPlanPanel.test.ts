// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { notices } from "../../tests/mocks/obsidianDom";
import { emptyRevisionPlan, type PlanEntry, type RevisionPlan } from "../core/planning/RevisionPlan";
import { ContributorDirectory } from "../state/ContributorDirectory";
import { DebouncedSaver } from "../state/DebouncedSaver";
import { ReviewRegistryService } from "../services/ReviewRegistryService";
import { RevisionPlanPanel } from "./RevisionPlanPanel";

vi.mock("./AuthorTargetPanel", () => ({ AuthorTargetPanel: class {} }));
vi.mock("./primitives/PanelHeader", () => ({ renderPanelHeader: () => {} }));
vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));

const book = JSON.stringify(["folder", "Book"]);
const session = (id: string): PlanEntry => ({ id, source: { kind: "pending", path: `Book/${id}.md`, locator: id }, title: id, lowMinutes: 10, highMinutes: 20, day: "2026-12-21", locked: true, required: true, done: false, afterId: null });

/** The schedule page as the author sees it, with two kept sessions, over plans saved the way the registry saves them. */
function schedulePage(registry?: ReviewRegistryService) {
	let saved: RevisionPlan = { ...emptyRevisionPlan(), entries: [session("first"), session("second")] };
	const saveRevisionPlan = vi.fn(async (_book: string, next: RevisionPlan) => { saved = structuredClone(next); });
	const panel = new RevisionPlanPanel({ app: {} } as never, {
		getActiveBookScopeInfo: () => ({ sourceFolder: "Book" }),
		getRevisionPlan: (scope: string) => registry ? registry.getRevisionPlan(scope) : structuredClone(saved),
		saveRevisionPlan: registry ? (scope: string, next: RevisionPlan) => registry.setRevisionPlan(scope, next) : saveRevisionPlan,
		getEditorialDeliveries: () => [], getReviewerProfiles: () => [],
	} as never);
	Object.assign(panel, { book, loaded: true, section: "schedule", plan: structuredClone(saved) });
	document.body.replaceChildren(panel.contentEl);
	const render = () => { panel["render"](); };
	render();
	const row = (id: string) => panel.contentEl.querySelector<HTMLElement>(`[data-plan-section="${id}"]`)!;
	const day = (id: string) => row(id).querySelector<HTMLInputElement>('input[type="date"]')!;
	const button = (id: string, name: string) => [...row(id).querySelectorAll("button")].find((item) => item.textContent === name)!;
	const entry = (id: string) => saved.entries.find((item) => item.id === id);
	return { panel, saveRevisionPlan, render, row, day, button, entry };
}
/** Leaves Day with only part of a date. Chromium then reports an empty value with badInput set, which happy-dom lacks, and no events when Day was empty before. */
function halfType(input: HTMLInputElement) {
	input.focus();
	const hadDate = input.value !== "";
	input.value = "";
	Object.defineProperty(input, "validity", { configurable: true, value: { badInput: true, valid: false } });
	Object.defineProperty(input, "checkValidity", { configurable: true, value: () => false });
	if (hadDate) for (const name of ["input", "change"]) input.dispatchEvent(new Event(name));
}
/** Clears every part of Day and leaves it. */
function leaveEmpty(input: HTMLInputElement) {
	input.focus();
	input.value = "";
	input.dispatchEvent(new Event("input"));
	input.blur();
}

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

it("unschedules a kept session with its button without changing the work", async () => {
	const page = schedulePage();
	page.button("first", "Unschedule").click();
	const { locked: _locked, ...work } = session("first");
	expect(page.entry("first")).toEqual({ ...work, day: null });
	await vi.waitFor(() => expect(page.button("first", "Unschedule")).toBeUndefined());
});

it("unschedules a kept session when its Day is left empty, then redraws once the author pauses", async () => {
	vi.useFakeTimers();
	const page = schedulePage();
	leaveEmpty(page.day("first"));
	const { locked: _locked, ...work } = session("first");
	expect(page.entry("first")).toEqual({ ...work, day: null });
	expect(page.entry("second")).toEqual(session("second"));
	expect(page.saveRevisionPlan).toHaveBeenCalledOnce();
	await vi.advanceTimersByTimeAsync(1000);
	expect(page.button("first", "Unschedule")).toBeUndefined();
	expect(page.button("second", "Unschedule")).toBeDefined();
});

it("keeps a kept session's date and lock while one part of its date is retyped", () => {
	const page = schedulePage();
	const input = page.day("first");
	halfType(input);
	expect(page.saveRevisionPlan).not.toHaveBeenCalled();
	Reflect.deleteProperty(input, "validity");
	Reflect.deleteProperty(input, "checkValidity");
	input.value = "2026-11-21";
	input.dispatchEvent(new Event("change"));
	expect(page.saveRevisionPlan).toHaveBeenCalledOnce();
	expect(page.entry("first")).toEqual({ ...session("first"), day: "2026-11-21" });
});

it("keeps the date and lock, and shows the date again, when a half-typed Day is left", () => {
	const page = schedulePage();
	halfType(page.day("first"));
	page.day("first").blur();
	expect(page.saveRevisionPlan).not.toHaveBeenCalled();
	expect(page.entry("first")).toEqual(session("first"));
	expect(page.day("first").value).toBe("2026-12-21");
});

it.each([["first", "Remove from plan"], ["second", "Remove from plan"], ["first", "Move down"]])("carries out the click that leaves an emptied Day (%s, %s)", async (id, name) => {
	const page = schedulePage();
	const target = page.button(id, name);
	leaveEmpty(page.day("first"));
	expect(target.isConnected && !target.disabled).toBe(true);
	target.click();
	await vi.waitFor(() => expect(page.panel["busy"]).toBe(false));
	if (name === "Move down") expect(page.panel["plan"].entries.map((item) => item.id)).toEqual(["second", "first"]);
	else expect(page.entry(id)).toBeUndefined();
	if (page.entry("first")) expect(page.entry("first")).toMatchObject({ day: null });
	expect(page.entry("first")?.locked).toBeUndefined();
});

it("leaves no lock on a session without a date when Keep this date is clicked after emptying Day", async () => {
	const page = schedulePage();
	const keep = [...page.row("first").querySelectorAll("label")].find((label) => label.textContent === "Keep this date")!.querySelector("input")!;
	keep.checked = false;
	leaveEmpty(page.day("first"));
	keep.click();
	await vi.waitFor(() => expect(page.saveRevisionPlan).toHaveBeenCalledTimes(2));
	expect(page.entry("first")).toMatchObject({ day: null, locked: false });
});

it("waits to redraw while the author types in the next field", async () => {
	vi.useFakeTimers();
	const page = schedulePage();
	const next = page.row("first").querySelector<HTMLInputElement>('input[type="number"]')!;
	leaveEmpty(page.day("first"));
	next.focus();
	await vi.advanceTimersByTimeAsync(1000);
	expect(next.isConnected).toBe(true);
	next.blur();
	await vi.advanceTimersByTimeAsync(1000);
	expect(next.isConnected).toBe(false);
	expect(page.button("first", "Unschedule")).toBeUndefined();
});

it("does not show a cleared date again when a half-typed Day is left before the redraw", async () => {
	vi.useFakeTimers();
	const page = schedulePage();
	const input = page.day("first");
	leaveEmpty(input);
	page.row("first").querySelector<HTMLInputElement>('input[type="number"]')!.focus();
	await vi.advanceTimersByTimeAsync(1000);
	halfType(input);
	input.blur();
	expect(input.isConnected && input.value).toBe("");
	expect(page.entry("first")).toMatchObject({ day: null });
	expect(page.saveRevisionPlan).toHaveBeenCalledOnce();
});

it("says so and shows the date again when an emptied Day cannot be saved", async () => {
	vi.useFakeTimers();
	const page = schedulePage();
	page.saveRevisionPlan.mockRejectedValueOnce(new Error("disk full"));
	leaveEmpty(page.day("first"));
	await vi.advanceTimersByTimeAsync(1000);
	expect(notices.at(-1)).toContain("Could not save the revision plan");
	expect(page.day("first").value).toBe("2026-12-21");
	expect(page.entry("first")).toEqual(session("first"));
});

it("does not clear a Day again when the author tabs back through it after a failed save", async () => {
	vi.useFakeTimers();
	const page = schedulePage();
	page.saveRevisionPlan.mockRejectedValueOnce(new Error("disk full"));
	const input = page.day("first");
	leaveEmpty(input);
	page.row("first").querySelector<HTMLInputElement>('input[type="number"]')!.focus();
	await vi.advanceTimersByTimeAsync(1000);
	expect(input.isConnected && input.value).toBe("2026-12-21");
	input.focus();
	input.blur();
	expect(page.saveRevisionPlan).toHaveBeenCalledOnce();
	expect(page.entry("first")).toEqual(session("first"));
});

it("clears neither Day again when two clears fail and the author tabs back through them", async () => {
	vi.useFakeTimers();
	const writes: ((error: Error) => void)[] = [];
	const saver = new DebouncedSaver(() => registry.write([], () => new Promise((_resolve, reject) => { writes.push(reject); })), 300);
	const registry: ReviewRegistryService = new ReviewRegistryService({} as never, {} as never, new ContributorDirectory(), () => saver.request(), () => null);
	registry.load({ revisionPlans: { version: 1, books: { [book]: { ...emptyRevisionPlan(), entries: [session("first"), session("second")] } } } } as never);
	const page = schedulePage(registry);
	const inputs = [page.day("first"), page.day("second")];
	const useNext = () => { page.row("first").querySelector<HTMLInputElement>('input[type="number"]')!.focus(); };
	leaveEmpty(inputs[0]!);
	useNext();
	await vi.advanceTimersByTimeAsync(300);
	leaveEmpty(inputs[1]!);
	useNext();
	await vi.advanceTimersByTimeAsync(300);
	writes[0]!(new Error("disk full"));
	await vi.advanceTimersByTimeAsync(10);
	// Before its own save fails too, the first field may still be empty. Passing through it clears nothing.
	inputs[0]!.focus();
	inputs[0]!.blur();
	useNext();
	writes[1]!(new Error("disk full"));
	await vi.advanceTimersByTimeAsync(1000);
	expect(inputs.map((input) => input.isConnected && input.value)).toEqual(["2026-12-21", "2026-12-21"]);
	for (const input of inputs) { input.focus(); input.blur(); }
	await vi.advanceTimersByTimeAsync(1000);
	expect(writes).toHaveLength(2);
	expect(registry.getRevisionPlan(book).entries).toEqual([session("first"), session("second")]);
});

it.each(["another field", "the cleared Day"])("shows the date again when the save fails after a redraw, with %s in use", async (used) => {
	vi.useFakeTimers();
	const writes: ((error: Error) => void)[] = [];
	const saver = new DebouncedSaver(() => registry.write([], () => new Promise((_resolve, reject) => { writes.push(reject); })), 300);
	const registry: ReviewRegistryService = new ReviewRegistryService({} as never, {} as never, new ContributorDirectory(), () => saver.request(), () => null);
	registry.load({ revisionPlans: { version: 1, books: { [book]: { ...emptyRevisionPlan(), entries: [session("first"), session("second")] } } } } as never);
	const page = schedulePage(registry);
	const before = page.day("first");
	leaveEmpty(before);
	await vi.advanceTimersByTimeAsync(400);
	const input = page.day("first");
	expect([before.isConnected, input.value]).toEqual([false, ""]);
	const other = page.row("second").querySelector<HTMLInputElement>('input[type="number"]')!;
	(used === "another field" ? other : input).focus();
	writes[0]!(new Error("disk full"));
	await vi.advanceTimersByTimeAsync(1000);
	other.focus();
	await vi.advanceTimersByTimeAsync(1000);
	expect(input.isConnected && input.value).toBe("2026-12-21");
	expect(writes).toHaveLength(1);
	expect(registry.getRevisionPlan(book).entries).toEqual([session("first"), session("second")]);
});

it("returns both sessions when an emptied Day and the removal clicked next cannot be saved", async () => {
	vi.useFakeTimers();
	let disk: "ok" | "full" = "ok";
	const saver = new DebouncedSaver(() => registry.write([], async () => { if (disk === "full") throw new Error("disk full"); }), 300);
	const registry: ReviewRegistryService = new ReviewRegistryService({} as never, {} as never, new ContributorDirectory(), () => saver.request(), () => null);
	const page = schedulePage(registry);
	const start = registry.setRevisionPlan(book, { ...emptyRevisionPlan(), entries: [session("first"), session("second")] });
	await vi.advanceTimersByTimeAsync(300);
	await start;
	disk = "full";
	leaveEmpty(page.day("first"));
	page.button("second", "Remove from plan").click();
	expect(registry.getRevisionPlan(book).entries).toMatchObject([{ id: "first", day: null }]);
	await vi.advanceTimersByTimeAsync(1000);
	expect(registry.getRevisionPlan(book).entries).toEqual([session("first"), session("second")]);
	expect([page.day("first").value, page.day("second").value]).toEqual(["2026-12-21", "2026-12-21"]);
});

it("keeps the clear when the panel closes right after", async () => {
	const page = schedulePage();
	leaveEmpty(page.day("first"));
	page.panel.contentEl.remove();
	await Promise.resolve();
	expect(page.entry("first")).toMatchObject({ day: null });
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
