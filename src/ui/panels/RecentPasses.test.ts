// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type EditorialistPlugin from "../../main";
import type { ReviewSweepRegistryEntry } from "../../models/ReviewImport";
import { renderRecentActivityBlock } from "./ReviewPanelIdleSections";

vi.mock("obsidian", () => import("../../../tests/mocks/obsidianDom"));

function pass(batchId: string, scenes: string[], updates: Partial<ReviewSweepRegistryEntry> = {}): ReviewSweepRegistryEntry {
	return {
		batchId, contentHash: batchId, importedAt: 1, updatedAt: 1, status: "completed",
		importedNotePaths: scenes, sceneOrder: scenes, totalSuggestions: 2, ...updates,
	};
}

function render(passes: ReviewSweepRegistryEntry[]) {
	const cleanupReviewBatchesById = vi.fn();
	const plugin = {
		getManuscriptFiles: () => ["Book/1.md", "Book/2.md", "Book/3.md"].map((path) => ({ path })),
		getSweepRegistryEntries: () => passes,
		getActiveBookScopeInfo: () => ({ sourceFolder: "Book" }),
		getBatchDecisionStats: () => ({ accepted: 2, rejected: 0, rewritten: 0, deferred: 0 }),
		cleanupReviewBatchesById,
	};
	const parent = document.body.createDiv();
	// SAFE: the block reaches the plugin only through the members stubbed above.
	renderRecentActivityBlock(plugin as unknown as EditorialistPlugin, parent);
	return {
		lastFinished: parent.querySelector(".editorialist-panel__history-batch")?.textContent,
		count: parent.querySelector(".editorialist-panel__disclosure-count")?.textContent,
		meta: [...parent.querySelectorAll(".editorialist-panel__history-meta")].map((row) => row.textContent),
		press: () => {
			parent.querySelector<HTMLElement>(".editorialist-panel__review-state-row-clean")?.click();
			return cleanupReviewBatchesById.mock.calls[0]?.[0];
		},
		clean: [...parent.querySelectorAll(".editorialist-panel__review-state-row-clean")].map((button) => button.getAttribute("aria-label")),
	};
}

describe("Recent passes", () => {
	it("counts passes, not rows, when two passes share the same scenes", () => {
		const { count, meta } = render([pass("a", ["Book/1.md"]), pass("b", ["Book/1.md"]), pass("c", ["Book/2.md"])]);
		expect(count).toBe("3");
		expect(meta).toHaveLength(2);
		expect(meta[0]).toContain("2 passes");
	});

	it("names the scenes a clean-up touches", () => {
		expect(render([pass("a", ["Book/1.md"])]).clean).toEqual(["Clean this pass's review blocks from 1 scene"]);
		expect(render([pass("a", ["Book/1.md", "Book/2.md", "Book/3.md"])]).clean).toEqual(["Clean this pass's review blocks from 3 scenes"]);
	});

	it("counts a scene shared by two passes once, and leaves out scenes already cleaned", () => {
		const scenes = ["Book/1.md", "Book/2.md", "Book/3.md"];
		expect(render([pass("a", scenes, { importedNotePaths: scenes.slice(0, 2) }), pass("b", scenes, { importedNotePaths: scenes.slice(1, 2) })]).clean)
			.toEqual(["Clean the review blocks of 2 passes from 2 scenes"]);
	});

	it("keeps a pass whose feedback is all cleaned, with nothing left to clean", () => {
		const { count, meta, clean, lastFinished } = render([pass("a", ["Book/1.md", "Book/2.md"], { importedNotePaths: [], status: "cleaned" })]);
		expect(count).toBe("1");
		expect(meta).toHaveLength(1);
		expect(clean).toEqual([]);
		expect(lastFinished).toContain("Last cleaned");
	});

	it("offers Clean only for passes whose remaining scenes are all in the manuscript", () => {
		const wide = pass("wide", ["Book/1.md", "Other/2.md"], { importedNotePaths: ["Other/2.md"] });
		const { meta, clean, press } = render([wide, pass("narrow", ["Book/1.md"])]);
		expect(meta).toHaveLength(1);
		expect(clean).toEqual(["Clean this pass's review blocks from 1 scene"]);
		expect(press()).toEqual(["narrow"]);
		expect(render([wide]).clean).toEqual([]);
	});

	it("leaves out a cleaned pass of another book", () => {
		expect(render([pass("a", ["Other/1.md"], { importedNotePaths: [], status: "cleaned" })]).count).toBe("0");
	});
});
