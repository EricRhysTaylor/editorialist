// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRevisionPlan, localDate } from "../core/planning/RevisionPlan";
import { createEditorialProject } from "../core/planning/EditorialProject";
import type EditorialistPlugin from "../main";
import { TodayPanel } from "./TodayPanel";
import { readVaultPlans, type VaultPlanHost } from "../core/planning/TodayAgenda";

// Every leaf change, Today's own focus included, refreshes the view after a
// pause. A redraw of unchanged content replaced the button under the pointer,
// so a click landing then was lost; Today redraws only when what it shows has
// changed. The tests call that refresh directly.

vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));

function mount() {
	let goalWarnings: string[] = [];
	const bookPlan = emptyRevisionPlan();
	const plugin = {
		synchronizeAuthorTargets: vi.fn(async () => {}),
		collectBooksWork: vi.fn(async (): Promise<unknown[]> => []),
		recordRevisionProgress: vi.fn(async () => {}),
		getRevisionPlan: () => bookPlan,
		materialWordCounts: vi.fn(async () => ({})),
		getEditorialDeliveries: () => [],
		getReviewerProfiles: () => [],
		openPlanSection: vi.fn(async () => {}),
		getActiveBookScopeInfo: () => ({ sourceFolder: "Book" }),
		collectVaultPlans() { return readVaultPlans(this as unknown as VaultPlanHost); },
		collectAuthorWork: () => ({ candidates: [], warnings: goalWarnings }),
		getAuthorPlanningPlan: () => emptyRevisionPlan(),
		recordAuthorWordGoals: vi.fn(async () => ({ counts: {} })),
		openAuthorPlanner: vi.fn(async () => {}),
		collectEditMatrix: vi.fn(async () => ({ scenes: [], startedAt: 0, rounds: [] })),
		// A revision note in the edited scene, and an Inquiry follow-up in another.
		pendingEdits: {
			refreshPendingEditsSummary: vi.fn(async () => {}),
			getPendingEditsSummary: () => ({
				scenes: [
					{ scenePath: "Book/1 Opening.md", title: "1 Opening", segments: [{ id: "h", inquiry: false, excerpt: "Open on the rain." }] },
					{ scenePath: "Book/4 Harbor.md", title: "4 Harbor", segments: [{ id: "i", inquiry: true, excerpt: "Why does she stay?" }] },
				],
			}),
		},
	};
	const app = { vault: { on: () => ({}) }, workspace: { on: () => ({}) }, saveLocalStorage: () => {} };
	// SAFE: the view reaches the plugin and app only through the members stubbed above.
	const panel = new TodayPanel({ app } as never, plugin as unknown as EditorialistPlugin);
	const warn = (warning: string): void => { goalWarnings = [warning]; };
	return { panel, plugin, warn, bookPlan };
}

const planGoals = (panel: TodayPanel): HTMLElement | null =>
	[...panel.contentEl.querySelectorAll<HTMLElement>("button")].find((button) => button.textContent === "Plan your goals") ?? null;

beforeEach(() => document.body.replaceChildren());
// The engagement card counts days from today, so pin the clock (Date only; timers stay real)
// to an ordinary mid-week noon instead of whenever the suite runs.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0)); });
afterEach(() => vi.useRealTimers());

describe("Today refreshing after a leaf change", () => {
	it("keeps the view in place when nothing changed, so a click then still lands", async () => {
		const { panel, plugin } = mount();
		await panel.onOpen();
		const button = planGoals(panel);
		expect(button).not.toBeNull();

		await panel.refresh();

		expect(plugin.collectBooksWork).toHaveBeenCalledTimes(2);
		expect(planGoals(panel)).toBe(button);
		button!.click();
		expect(plugin.openAuthorPlanner).toHaveBeenCalledTimes(1);
	});

	it("redraws when what it shows has changed", async () => {
		const { panel, warn } = mount();
		await panel.onOpen();
		const button = planGoals(panel);

		warn("The goal's folder is missing.");
		await panel.refresh();

		expect(button?.isConnected).toBe(false);
		expect(panel.contentEl.textContent).toContain("The goal's folder is missing.");
	});

	it("shows the book's edit grid, and leaves its dots in place when the edits are unchanged", async () => {
		const { panel, plugin } = mount();
		const dot = { key: "1", id: "review-1-1", source: "copy", state: "open", status: "pending", summary: "“teh” → “the”", viaWord: true, ai: false, live: true };
		plugin.collectEditMatrix.mockResolvedValue({ scenes: [{ notePath: "Book/1 Opening.md", title: "1 Opening", dots: [dot] }], startedAt: 0, rounds: [] } as never);
		await panel.onOpen();
		await vi.waitFor(() => expect(panel.contentEl.querySelector(".editorialist-matrix__grid .editorialist-matrix__dot")).not.toBeNull());
		const shown = panel.contentEl.querySelector(".editorialist-matrix__grid .editorialist-matrix__dot");
		expect(panel.contentEl.querySelector(".editorialist-today__edits h3")?.textContent).toBe("Edits");
		expect(panel.contentEl.querySelector(".editorialist-today__edits")?.classList.contains("is-empty")).toBe(false);
		// Pending edits join their scenes, after the scene's edits, and are
		// counted apart from the round.
		expect([...panel.contentEl.querySelectorAll(".editorialist-matrix__scene")].map((scene) =>
			[scene.getAttribute("aria-label"), [...scene.querySelectorAll(".editorialist-matrix__dot")].map((item) => item.classList[1])])).toEqual([
			["1 Opening", ["is-copy", "is-pending"]],
			["4 Harbor", ["is-pending"]],
		]);
		expect(panel.contentEl.querySelector(".editorialist-panel__review-state-summary")?.textContent).toBe("1 to do · 2 pending");

		await panel.refresh();
		await vi.waitFor(() => expect(plugin.collectEditMatrix).toHaveBeenCalledTimes(2));
		await Promise.resolve();

		expect(panel.contentEl.querySelector(".editorialist-matrix__grid .editorialist-matrix__dot")).toBe(shown);
	});

	it("keeps a book's editor engagement on its track, which opens the engagement", async () => {
		const { panel, plugin, bookPlan } = mount();
		const start = new Date(); start.setDate(start.getDate() + 18);
		bookPlan.project = createEditorialProject("Morgan Lee", localDate(start), () => "project");
		bookPlan.project.title = "Developmental edit";
		const back = new Date(start); back.setDate(back.getDate() + 40);
		bookPlan.project.expectedReturn = localDate(back);
		bookPlan.project.history.push({ at: `${localDate(new Date(Date.now() - 30 * 86400000))}T12:00:00.000Z`, text: "Editor engagement created" });
		plugin.collectBooksWork.mockResolvedValue([{ folder: "Book", label: "Shail + Trisan", active: true, work: { held: [], warnings: [], candidates: [] } }]);
		await panel.onOpen();
		const card = panel.contentEl.querySelector(".editorialist-today__engagement")!;
		expect(card.querySelector(".editorialist-today__row-title")?.textContent).toBe("Morgan Lee · Developmental edit");
		expect(card.querySelector(".editorialist-today__day")?.textContent).toBe("Starts in 18 days");
		expect(card.querySelectorAll(".editorialist-phases__segment").length).toBeGreaterThan(0);
		card.querySelector<HTMLButtonElement>(".editorialist-today__row-actions button")!.click();
		await vi.waitFor(() => expect(plugin.openPlanSection).toHaveBeenCalledWith(false, "overview"));
	});
});

it("allows layout restoration to finish before the first review read", async () => {
	const { panel, plugin } = mount();
	panel.app.workspace.layoutReady = false;
	await panel.onOpen();
	expect(plugin.collectEditMatrix).not.toHaveBeenCalled();
	panel.app.workspace.layoutReady = true;
	await panel.refresh();
	await vi.waitFor(() => expect(plugin.collectEditMatrix).toHaveBeenCalledOnce());
	await panel.onClose();
});
