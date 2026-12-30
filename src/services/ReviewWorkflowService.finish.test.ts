import { describe, it, expect, vi } from "vitest";
import { ReviewWorkflowService } from "./ReviewWorkflowService";
import type { ReviewSweepRegistryEntry } from "../models/ReviewImport";
import type { ReviewStore } from "../state/ReviewStore";
import type { ReviewRegistryService } from "./ReviewRegistryService";

const GUIDED_SWEEP = {
	batchId: "batch-1",
	currentNoteIndex: 0,
	notePaths: ["a.md"],
	startedAt: 1,
};

function makeService(isComplete: boolean, isReviewTargetPath?: (path: string) => boolean) {
	const setGuidedSweep = vi.fn();
	const setCompletedSweep = vi.fn();
	const updateSweepRegistry = vi.fn().mockResolvedValue(undefined);
	const notify = vi.fn();
	const clearReviewSelection = vi.fn().mockResolvedValue(undefined);
	const enterCompletedSweepAudit = vi.fn().mockResolvedValue(undefined);
	const recordCompletedSceneRevision = vi.fn().mockResolvedValue(null);

	const store = {
		getGuidedSweep: () => GUIDED_SWEEP,
		setGuidedSweep,
		setCompletedSweep,
	} as unknown as ReviewStore;

	const registry = {
		isSweepRegistryComplete: vi.fn().mockReturnValue(isComplete),
		updateSweepRegistry,
		syncSceneInventory: vi.fn().mockResolvedValue(undefined),
		getSweepRegistryEntry: vi.fn().mockReturnValue({ totalSuggestions: 3 }),
	} as unknown as ReviewRegistryService;

	const host = {
		isReviewTargetPath,
		clearReviewSelection,
		cleanupBatchById: vi.fn().mockResolvedValue(undefined),
		enterCompletedSweepAudit,
		notify,
		openNoteForReview: vi.fn().mockResolvedValue(undefined),
		recordCompletedSceneRevision,
	};

	const service = new ReviewWorkflowService(store, registry, host);
	return { service, setGuidedSweep, setCompletedSweep, updateSweepRegistry, notify, enterCompletedSweepAudit };
}

describe("ReviewWorkflowService.finishGuidedSweep — completion guard", () => {
	it("cannot mark a sweep complete when pending/deferred/unresolved remain", async () => {
		const { service, setCompletedSweep, updateSweepRegistry, enterCompletedSweepAudit, notify } =
			makeService(false);

		await service.finishGuidedSweep();

		expect(setCompletedSweep).not.toHaveBeenCalled();
		expect(enterCompletedSweepAudit).not.toHaveBeenCalled();
		expect(updateSweepRegistry).toHaveBeenCalledWith("batch-1", { status: "in_progress" });
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("paused"));
	});

	it("completes the sweep when no open items remain", async () => {
		const { service, setCompletedSweep, updateSweepRegistry, enterCompletedSweepAudit } =
			makeService(true);

		await service.finishGuidedSweep();

		expect(updateSweepRegistry).toHaveBeenCalledWith("batch-1", { status: "completed" });
		expect(setCompletedSweep).toHaveBeenCalledTimes(1);
		expect(enterCompletedSweepAudit).toHaveBeenCalledTimes(1);
	});
});


it("does not complete or revise notes after a sweep leaves the manuscript target", async () => {
	const { service, setCompletedSweep, updateSweepRegistry, notify } = makeService(true, () => false);
	await service.finishGuidedSweep();
	expect(setCompletedSweep).not.toHaveBeenCalled();
	expect(updateSweepRegistry).not.toHaveBeenCalled();
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("manuscript target"));
});

it.each(["a scene leaves the manuscript", "the pass is left"])("checks the pass again before it records a completed scene: %s", async (how) => {
	let isOpen = true;
	const recorded: boolean[] = [];
	const setCompletedSweep = vi.fn();
	// SAFE: the workflow reaches these only through the members given here.
	const service = new ReviewWorkflowService(
		{ getGuidedSweep: () => isOpen || how !== "the pass is left" ? GUIDED_SWEEP : null, setGuidedSweep: () => {}, setCompletedSweep } as unknown as ReviewStore,
		{ isSweepRegistryComplete: () => true, updateSweepRegistry: async () => {}, syncSceneInventory: async () => {}, getSweepRegistryEntry: () => ({ totalSuggestions: 3 }) } as unknown as ReviewRegistryService,
		{ noteExists: () => true, isReviewTargetPath: () => isOpen || how === "the pass is left", notify: () => {}, clearReviewSelection: async () => {}, enterCompletedSweepAudit: async () => {},
			openNoteForReview: async () => {}, recordCompletedSceneRevision: async () => { recorded.push(isOpen); return null; } },
	);
	const finished = service.finishGuidedSweep();
	isOpen = false;
	await finished;
	// It may be recorded before the change, never after it.
	expect(recorded).not.toContain(false);
});

it("does not start a sweep that includes notes outside the selected manuscript", async () => {
	const { service, setGuidedSweep, updateSweepRegistry } = makeService(false, (path) => path === "A.md");
	await service.startGuidedSweep("batch", 1, ["A.md", "B.md"]);
	expect(setGuidedSweep).not.toHaveBeenCalled();
	expect(updateSweepRegistry).not.toHaveBeenCalled();
});

describe("a guided pass with a deleted scene", () => {
	const setup = (index: number) => {
		let sweep: unknown = { batchId: "batch-1", currentNoteIndex: index, notePaths: ["a.md", "gone.md", "c.md", "gone-too.md"], startedAt: 1 };
		const opened: string[] = [], notify = vi.fn(), setCompletedSweep = vi.fn(), recordCompletedSceneRevision = vi.fn(async () => null);
		const exists = (path: string) => !path.startsWith("gone");
		// SAFE: the workflow reaches these only through the members given here.
		const service = new ReviewWorkflowService(
			{ getGuidedSweep: () => sweep, setGuidedSweep: (next: unknown) => { sweep = next; }, setCompletedSweep } as unknown as ReviewStore,
			{ isSweepRegistryComplete: () => true, updateSweepRegistry: async () => {}, syncSceneInventory: async () => {}, getSweepRegistryEntry: () => ({ totalSuggestions: 3 }) } as unknown as ReviewRegistryService,
			{ noteExists: exists, isReviewTargetPath: exists, notify, clearReviewSelection: async () => {}, enterCompletedSweepAudit: async () => {},
				openNoteForReview: async (path: string) => { opened.push(path); }, recordCompletedSceneRevision },
		);
		return { service, opened, notify, setCompletedSweep, sweep: () => sweep };
	};
	const entry = { batchId: "batch-1", importedAt: 1, sceneOrder: ["gone.md", "a.md", "c.md"], importedNotePaths: ["a.md"], currentNotePath: "gone.md" } as unknown as ReviewSweepRegistryEntry;

	it("opens at a scene that is left", async () => {
		const { service, opened, notify, sweep } = setup(0);
		await service.openExistingSweep(entry);
		expect(opened).toEqual(["a.md"]);
		expect(sweep()).toMatchObject({ currentNoteIndex: 0, notePaths: ["a.md", "c.md"] });
		expect(notify).not.toHaveBeenCalled();
	});

	it("goes past it to the next scene, and finishes after the last one left", async () => {
		const { service, opened, notify, setCompletedSweep, sweep } = setup(0);
		await service.advanceGuidedSweep();
		expect(opened).toEqual(["c.md"]);
		expect(sweep()).toMatchObject({ currentNoteIndex: 2 });
		await service.advanceGuidedSweep();
		expect(setCompletedSweep).toHaveBeenCalledOnce();
		expect(notify.mock.calls).toEqual([["Pass complete."]]);
	});
});
