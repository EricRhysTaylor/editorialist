// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHOR_PLAN_SCOPE, type AuthorTarget } from "../core/planning/AuthorPlan";
import { createEditorialProject } from "../core/planning/EditorialProject";
import { emptyRevisionPlan, localDate, type RevisionPlan } from "../core/planning/RevisionPlan";
import { RevisionPlanPanel } from "./RevisionPlanPanel";

vi.mock("obsidian", async () => ({
	...(await import("../../tests/mocks/obsidianDom")),
	FuzzySuggestModal: class {},
	SuggestModal: class {},
	PluginSettingTab: class {},
	Menu: class {},
}));

// Planner logic depends on the weekday, the week boundary and the date itself, so pin the clock
// (Date only; timers stay real) to an ordinary mid-week noon instead of whenever the suite runs.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0)); });
afterEach(() => vi.useRealTimers());

const shift = (days: number): string => { const date = new Date(); date.setDate(date.getDate() + days); return localDate(date); };

/** The author planner's page for one goal and one book's engagement, as `renderAuthor` draws it. */
function authorPage(): { root: HTMLElement; panel: RevisionPlanPanel; plugin: { openAuthorScheduler: ReturnType<typeof vi.fn> } } {
	const goal: AuthorTarget = { id: "g", title: "November Writers' Month", description: "", file: "", bookLabel: "Book 2 Saturn & Jupiter", start: shift(-12), due: shift(16), hardDeadline: false, done: false, lowMinutes: null, highMinutes: null, words: { target: 25000, folder: "Book 2", startCount: 10000, days: {} } };
	const author: RevisionPlan = { ...emptyRevisionPlan(), capacity: [120, 120, 120, 120, 120, 120, 120], targets: [goal], entries: [
		{ id: "s1", source: { kind: "preparation", path: AUTHOR_PLAN_SCOPE, locator: "g" }, title: "November Writers' Month", lowMinutes: 60, highMinutes: 90, day: shift(3), required: true, done: false, afterId: null },
		{ id: "s2", source: { kind: "preparation", path: AUTHOR_PLAN_SCOPE, locator: "g" }, title: "November Writers' Month", lowMinutes: 120, highMinutes: 150, day: shift(4), required: true, done: false, afterId: null },
	] };
	const project = createEditorialProject("Morgan Lee", shift(16), () => "p");
	project.expectedReturn = shift(58);
	project.history.push({ at: `${shift(-30)}T12:00:00.000Z`, text: "Editor engagement created" });
	project.milestones.push({ id: "m", title: "Manuscript frozen", day: shift(2) });
	project.tasks.push({ id: "t", title: "Resolve final pass", materialId: null, milestoneId: "m", done: false });
	const book: RevisionPlan = { ...emptyRevisionPlan(), project };
	const plugin = {
		getEditorialDeliveries: () => [],
		getReviewerProfiles: () => [],
		openAuthorScheduler: vi.fn(),
		radialBookGoals: { warning: () => null },
		folderWords: { count: async () => 0 },
	};
	const app = { vault: { getAbstractFileByPath: () => null } };
	const candidates = [{ kind: "preparation", path: AUTHOR_PLAN_SCOPE, locator: "other", title: "Revise outline", detail: "", complete: false }];
	const panel = Object.assign(Object.create(RevisionPlanPanel.prototype) as object, {
		author: true, plugin, app, plan: author, candidates, warnings: [], loaded: true, busy: false, stale: false, section: "overview",
		sectionOpen: new Map(), goalWords: { g: 15480 }, search: "", sourceFilter: "all", deliveryFilter: "all", backlogLimit: 12, focusDay: null, revealPending: false, pendingGoal: null,
		vault: { plans: [{ scope: JSON.stringify(["folder", "Book 2"]), plan: book, candidates: [], warnings: [], folder: "Book 2", label: "Book 2" }, { scope: AUTHOR_PLAN_SCOPE, plan: author, candidates, warnings: [], folder: null, label: null }], notices: [], activeLabel: "Book 2" },
	}) as unknown as RevisionPlanPanel;
	const root = document.body.appendChild(document.createElement("div"));
	Reflect.apply(Reflect.get(panel, "renderAuthor") as (root: HTMLElement) => void, panel, [root]);
	return { root, panel, plugin };
}

describe("an engagement's schedule", () => {
	it("shows one list until a day is selected and returns to all sessions without rescheduling", () => {
		const { panel, root } = authorPage();
		const render = () => {
			root.empty();
			Reflect.apply(Reflect.get(panel, "renderSessions") as (parent: HTMLElement) => void, panel, [root]);
		};
		Object.assign(panel, { render });
		render();
		expect(root.querySelectorAll(".editorialist-plan__entry")).toHaveLength(2);
		expect(root.querySelector("[data-plan-day]")).toBeNull();
		Reflect.apply(Reflect.get(panel, "openDay") as (day: string) => void, panel, [shift(3)]);
		expect(root.querySelectorAll(".editorialist-plan__entry")).toHaveLength(1);
		expect(root.querySelector("[data-plan-day]")?.getAttribute("data-plan-day")).toBe(shift(3));
		root.querySelector<HTMLButtonElement>(".editorialist-plan__clear-day")!.click();
		expect(root.querySelectorAll(".editorialist-plan__entry")).toHaveLength(2);
		expect(root.querySelector("[data-plan-day]")).toBeNull();
	});

	it("keeps available work collapsed on a populated plan and combines type and delivery filters", () => {
		const { panel, root } = authorPage();
		root.empty();
		const candidates = [
			{ kind: "pending", path: "s", locator: "a", title: "Scene note", detail: "", complete: false },
			{ kind: "response", path: "s", locator: "b", title: "Reply to Morgan", detail: "", complete: false, deliveryId: "m" },
			{ kind: "response", path: "s", locator: "c", title: "Reply to Lee", detail: "", complete: false, deliveryId: "l" },
		];
		const plan = emptyRevisionPlan();
		plan.entries.push({ id: "s1", source: { kind: "pending", path: "s", locator: "d" }, title: "First edit", lowMinutes: null, highMinutes: null, day: null, required: true, done: false, afterId: null });
		Object.assign(panel, { author: false, plan, candidates,
			plugin: { getEditorialDeliveries: () => [{ id: "m", title: "Morgan" }, { id: "l", title: "Lee" }] } });
		const draw = () => Reflect.apply(Reflect.get(panel, "renderBacklog") as (host: HTMLElement) => void, panel, [root]);
		draw();
		const work = root.querySelector<HTMLDetailsElement>('[data-plan-section="book-work"]')!;
		expect(work.open).toBe(false);
		expect(work.querySelector("summary")?.textContent).toContain("Add work from this book");
		work.open = true;
		const [type, delivery] = Array.from(work.querySelectorAll("select"));
		expect(Array.from(type!.options, (option) => option.value)).toEqual(["all", "pending", "response"]);
		type!.value = "response";
		type!.dispatchEvent(new Event("change"));
		expect(work.querySelectorAll("[data-work-kind]")).toHaveLength(2);
		expect(work.querySelector(".editorialist-plan__autoplan")).toBeNull();
		delivery!.value = "m";
		delivery!.dispatchEvent(new Event("change"));
		expect(work.querySelectorAll("[data-work-kind]")).toHaveLength(1);
		expect(work.querySelector("[data-work-kind]")?.textContent).toContain("Reply to Morgan");
	});

	it("draws the book's days as squares, its editor's start ringed, and opens a day in its sessions", () => {
		const project = createEditorialProject("Morgan Lee", shift(16), () => "p");
		project.expectedReturn = shift(58);
		project.tasks.push({ id: "t", title: "Resolve final pass", materialId: null, milestoneId: null, done: false });
		const plan: RevisionPlan = { ...emptyRevisionPlan(), capacity: [120, 120, 120, 120, 120, 120, 120], project, entries: [
			{ id: "s1", source: { kind: "preparation", path: "p", locator: "t" }, title: "Resolve final pass", lowMinutes: 90, highMinutes: 100, day: shift(3), required: true, done: false, afterId: null },
		] };
		const plugin = { getEditorialDeliveries: () => [], getReviewerProfiles: () => [] };
		const panel = Object.assign(Object.create(RevisionPlanPanel.prototype) as object, {
			author: false, plugin, plan, candidates: [], book: "b", busy: false, stale: false, sectionOpen: new Map(), focusDay: null, revealPending: false,
			render: vi.fn(),
		}) as { render: ReturnType<typeof vi.fn>; focusDay: string | null };
		const root = document.body.appendChild(document.createElement("div"));
		Reflect.apply(Reflect.get(panel, "renderBookDays") as (root: HTMLElement) => void, panel, [root]);
		expect(root.querySelector(`[data-day="${shift(3)}"]`)?.classList.contains("is-full")).toBe(true);
		expect(root.querySelector(`[data-day="${shift(16)}"]`)?.classList.contains("is-hard")).toBe(true);
		expect(root.querySelector(".editorialist-author__panel-foot span")?.textContent).toBe("1 session planned");
		expect(root.querySelector(".editorialist-author__panel-foot button")?.textContent).toBe("Fill my days");
		root.querySelector<HTMLButtonElement>(`[data-day="${shift(3)}"]`)!.click();
		expect(panel.focusDay).toBe(shift(3));
		expect(panel.render).toHaveBeenCalled();
	});
});

describe("the author planner on one page", () => {
	it("shows what lies ahead, the days, the goals, then folds the sessions and setup", () => {
		const { root, plugin } = authorPage();
		expect([...root.querySelectorAll(".editorialist-runway__title")].map((item) => item.textContent)).toEqual(["Book 2 · Morgan Lee", "November Writers' Month"]);
		expect(root.querySelectorAll(".editorialist-runway__detail")[1]?.textContent).toMatch(/^22% · due /);
		expect(root.querySelectorAll(".editorialist-days button.editorialist-days__day").length % 7).toBe(0);
		expect(root.querySelector(`[data-day="${shift(3)}"]`)?.classList.contains("is-full")).toBe(true);
		expect(root.querySelector(`[data-day="${shift(16)}"]`)?.classList.contains("is-hard")).toBe(true);
		expect(root.querySelector(".editorialist-author__panel-foot")?.textContent).toContain("2 sessions planned");
		expect([...root.querySelectorAll(".editorialist-author__fold > summary")].map((item) => item.textContent)).toEqual(["Sessions2 open", "Capacity & work14 h a week · 1 to schedule"]);
		expect(root.querySelector(".editorialist-author__goals-head")?.textContent).toBe("Your goals1 open");
		[...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Fill my days")!.click();
		expect(plugin.openAuthorScheduler).toHaveBeenCalled();
	});
});
