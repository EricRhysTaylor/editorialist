// Direct unit tests for the extracted sweep-registry computation. The Pass-2
// service invariants (ReviewRegistryService.invariants.test.ts: sweep
// attachment, completion, and the updatedAt-idempotency fix) remain the
// primary safety net; these pin the manager's own contracts: duplicate
// detection, completion, the updateEntry meaningful-change gate, and the
// updatedAt-stability rule under an unchanged buildFromSceneInventory.

import { describe, it, expect } from "vitest";
import { SweepRegistryManager } from "./SweepRegistryManager";
import { normalizeSweepRegistry } from "./ReviewRegistryNormalization";
import type { SceneReviewRecord } from "../../models/ContributorProfile";
import type { ReviewImportBatch, ReviewSweepRegistryEntry } from "../../models/ReviewImport";
import type { ActiveBookScopeInfo } from "../../core/VaultScope";

function entry(over: Partial<ReviewSweepRegistryEntry> = {}): ReviewSweepRegistryEntry {
	return {
		batchId: "b1",
		contentHash: "h1",
		importedAt: 100,
		importedNotePaths: ["s1.md"],
		currentNotePath: "s1.md",
		sceneOrder: ["s1.md"],
		editorialRevisionUpdatedNotePaths: [],
		status: "in_progress",
		totalSuggestions: 3,
		updatedAt: 100,
		...over,
	};
}

function sceneRecord(over: Partial<SceneReviewRecord> = {}): SceneReviewRecord {
	return {
		notePath: "s1.md",
		noteTitle: "S1",
		batchIds: ["b1"],
		batchCount: 1,
		pendingCount: 0,
		unresolvedCount: 0,
		deferredCount: 0,
		acceptedCount: 0,
		rejectedCount: 0,
		rewrittenCount: 0,
		status: "in_progress",
		lastUpdated: 0,
		...over,
	};
}

const noScope: ActiveBookScopeInfo = { label: null, sourceFolder: null, structured: false };

function makeManager(
	sceneIndex: Record<string, SceneReviewRecord> = {},
	now: () => number = () => 999,
) {
	return new SweepRegistryManager({
		getSceneReviewIndex: () => sceneIndex,
		getActiveBookScope: () => noScope,
		now,
	});
}

describe("SweepRegistryManager — entries & duplicate detection", () => {
	it("sorts entries by updatedAt desc", () => {
		const m = makeManager();
		const reg = { a: entry({ batchId: "a", updatedAt: 1 }), b: entry({ batchId: "b", updatedAt: 9 }) };
		expect(m.getEntries(reg).map((e) => e.batchId)).toEqual(["b", "a"]);
	});

	it("getEntry returns null for missing/blank id", () => {
		const m = makeManager();
		expect(m.getEntry({}, undefined)).toBeNull();
		expect(m.getEntry({ b1: entry() }, "b1")?.batchId).toBe("b1");
	});

	// Was "only matches an in_progress sweep". That answered "can I resume this?"
	// rather than "have I already imported this?", so re-importing a batch the
	// author had already finished — or finished and cleaned — matched nothing and
	// warned about nothing. Whether resuming is offered is now the caller's call,
	// made from the status on the entry this returns.
	it("findDuplicate matches the same contentHash whatever became of the sweep", () => {
		const m = makeManager();
		const batch = { contentHash: "h1" } as ReviewImportBatch;
		for (const status of ["in_progress", "completed", "cleaned"] as const) {
			expect(m.findDuplicate({ b1: entry({ status }) }, batch)?.batchId, status).toBe("b1");
		}
	});

	it("findDuplicate still returns null when nothing matches the contentHash", () => {
		const m = makeManager();
		expect(m.findDuplicate({ b1: entry({ status: "completed" }) }, { contentHash: "other" } as ReviewImportBatch)).toBeNull();
	});

	it("findDuplicate prefers a resumable sweep when several share the contentHash", () => {
		const m = makeManager();
		const registry = {
			done: entry({ batchId: "done", status: "completed", updatedAt: 900 }),
			open: entry({ batchId: "open", status: "in_progress", updatedAt: 100 }),
		};
		expect(m.findDuplicate(registry, { contentHash: "h1" } as ReviewImportBatch)?.batchId).toBe("open");
	});

	it("findDuplicate falls back to the most recent finished sweep", () => {
		const m = makeManager();
		const registry = {
			older: entry({ batchId: "older", status: "completed", updatedAt: 100 }),
			newer: entry({ batchId: "newer", status: "cleaned", updatedAt: 900 }),
		};
		expect(m.findDuplicate(registry, { contentHash: "h1" } as ReviewImportBatch)?.batchId).toBe("newer");
	});
});

describe("SweepRegistryManager — completion", () => {
	it("is complete when every sweep path's scene record is resolved (or batchCount 0 / missing)", () => {
		const m = makeManager({ "s1.md": sceneRecord({ pendingCount: 0, unresolvedCount: 0, deferredCount: 0 }) });
		expect(m.isComplete({ b1: entry() }, "b1")).toBe(true);
	});

	it("is incomplete while a path still has open items", () => {
		const m = makeManager({ "s1.md": sceneRecord({ pendingCount: 1 }) });
		expect(m.isComplete({ b1: entry() }, "b1")).toBe(false);
	});

	it("missing entry -> not complete", () => {
		expect(makeManager().isComplete({}, "ghost")).toBe(false);
	});

	it("reconcileStatus flips an in_progress sweep to completed when its paths resolve", () => {
		const m = makeManager({ "s1.md": sceneRecord() });
		const reg = { b1: entry({ status: "in_progress", updatedAt: 100 }) };
		m.reconcileStatus(reg, sceneRecord());
		expect(reg.b1.status).toBe("completed");
		expect(reg.b1.updatedAt).toBe(999);
	});
});

describe("SweepRegistryManager — updateEntry meaningful-change gate", () => {
	it("returns false (no mutation) for missing entry or no-op update", () => {
		const m = makeManager();
		expect(m.updateEntry({}, "ghost", { status: "cleaned" })).toBe(false);
		const reg = { b1: entry({ status: "in_progress" }) };
		expect(m.updateEntry(reg, "b1", { status: "in_progress" })).toBe(false);
		expect(reg.b1.updatedAt).toBe(100);
	});

	it("applies a real change and stamps updatedAt", () => {
		const m = makeManager();
		const reg = { b1: entry({ status: "in_progress", updatedAt: 100 }) };
		expect(m.updateEntry(reg, "b1", { status: "cleaned" })).toBe(true);
		expect(reg.b1.status).toBe("cleaned");
		expect(reg.b1.updatedAt).toBe(999);
	});
});

describe("SweepRegistryManager — updatedAt idempotency (Pass-2 fix)", () => {
	it("does NOT churn updatedAt when buildFromSceneInventory sees no material change", () => {
		// Status must match what the scene counts derive (zero blocking → completed)
		// so the reconciliation sees no material change and leaves updatedAt alone.
		const scene = sceneRecord({ acceptedCount: 0, rejectedCount: 0, rewrittenCount: 0, deferredCount: 0 });
		const m = makeManager({ "s1.md": scene });
		const reg = {
			b1: entry({ status: "completed", totalSuggestions: 0, updatedAt: 100, acceptedCount: 0, rejectedCount: 0, rewrittenCount: 0, deferredCount: 0 }),
		};
		const presence = new Map([["b1", new Set(["s1.md"])]]);

		const next = m.buildFromSceneInventory(reg, presence, { "s1.md": scene }, 777);
		expect(next.b1!.updatedAt).toBe(100); // preserved, NOT bumped to 777
	});

	it("stamps the new clock value when a material field changes", () => {
		const scene = sceneRecord({ acceptedCount: 5 });
		const m = makeManager({ "s1.md": scene });
		const reg = { b1: entry({ updatedAt: 100, acceptedCount: 0 }) };
		const presence = new Map([["b1", new Set(["s1.md"])]]);

		const next = m.buildFromSceneInventory(reg, presence, { "s1.md": scene }, 777);
		expect(next.b1!.acceptedCount).toBe(5);
		expect(next.b1!.updatedAt).toBe(777);
	});

	it("resurrects a stale 'cleaned' entry when its block reappears in a scene", () => {
		// A block that reappears (re-import, or a detection bug that hid it) must
		// pull the entry out of "cleaned" so the clean button can act on it again.
		const scene = sceneRecord({ acceptedCount: 3, pendingCount: 0 });
		const m = makeManager({ "s1.md": scene });
		const reg = { b1: entry({ status: "cleaned", cleanedAt: 50, updatedAt: 100, acceptedCount: 0 }) };
		const presence = new Map([["b1", new Set(["s1.md"])]]);

		const next = m.buildFromSceneInventory(reg, presence, { "s1.md": scene }, 777);
		expect(next.b1!.status).toBe("completed");
		expect(next.b1!.cleanedAt).toBeUndefined();
		expect(next.b1!.acceptedCount).toBe(3);
	});

	it("marks a batch with no remaining scenes as cleaned", () => {
		const m = makeManager({});
		const reg = { b1: entry({ status: "in_progress", updatedAt: 100 }) };
		const next = m.buildFromSceneInventory(reg, new Map(), {}, 777);
		expect(next.b1!.status).toBe("cleaned");
		expect(next.b1!.importedNotePaths).toEqual([]);
	});
});

describe("SweepRegistryManager — recordImportedBatch", () => {
	it("writes a fresh entry using the injected scope and clock", () => {
		const m = makeManager({}, () => 555);
		const reg: Record<string, ReviewSweepRegistryEntry> = {};
		m.recordImportedBatch(
			reg,
			{ batchId: "bN", contentHash: "hN", createdAt: 50, summary: { totalSuggestions: 2 } } as ReviewImportBatch,
			[{ filePath: "x.md" }] as never,
			"in_progress",
		);
		expect(reg.bN).toMatchObject({
			batchId: "bN",
			contentHash: "hN",
			importedAt: 50,
			importedNotePaths: ["x.md"],
			sceneOrder: ["x.md"],
			currentNotePath: "x.md",
			status: "in_progress",
			totalSuggestions: 2,
			updatedAt: 555,
		});
	});
});

describe("SweepRegistryManager — recovering batches that have blocks but no entry", () => {
	it("synthesizes a minimal entry from the scene records, then leaves it alone on the next scan", () => {
		const sceneIndex = {
			"s1.md": sceneRecord({ batchIds: ["b9"], pendingCount: 1, acceptedCount: 2, lastUpdated: 40 }),
			"s2.md": sceneRecord({ notePath: "s2.md", noteTitle: "S2", batchIds: ["b9"], rejectedCount: 1, status: "completed", lastUpdated: 70 }),
		};
		const m = makeManager(sceneIndex);
		const presence = new Map([["b9", new Set(["s2.md", "s1.md"])]]);

		const first = m.buildFromSceneInventory({}, presence, sceneIndex, 999);
		expect(first.b9).toMatchObject({
			batchId: "b9",
			contentHash: "",
			importedAt: 40,
			importedNotePaths: ["s1.md", "s2.md"],
			currentNotePath: "s1.md",
			sceneOrder: ["s1.md", "s2.md"],
			status: "in_progress",
			totalSuggestions: 4,
			acceptedCount: 2,
			rejectedCount: 1,
			updatedAt: 999,
		});

		// Once it exists it goes through the ordinary path: no churn on an unchanged scan.
		const second = m.buildFromSceneInventory(first, presence, sceneIndex, 1000);
		expect(second.b9).toEqual(first.b9);
	});

	it("reports a recovered batch as completed when every suggestion is decided", () => {
		const sceneIndex = { "s1.md": sceneRecord({ batchIds: ["b9"], acceptedCount: 3, status: "completed" }) };
		const m = makeManager(sceneIndex);
		const built = m.buildFromSceneInventory({}, new Map([["b9", new Set(["s1.md"])]]), sceneIndex, 999);
		expect(built.b9?.status).toBe("completed");
		expect(built.b9?.totalSuggestions).toBe(3);
	});
});


describe("ended rounds", () => {
	it("preserves ended status and frozen counts through repeated inventory rebuilds", () => {
		const manager = makeManager();
		const original = entry({ status: "ended_early", endedAt: 500, acceptedCount: 4, rejectedCount: 1, rewrittenCount: 1, deferredCount: 2 });
		const next = manager.buildFromSceneInventory({ b1: original }, new Map(), {}, 600);
		const again = manager.buildFromSceneInventory(next, new Map(), {}, 700);
		expect(again.b1).toMatchObject({ status: "ended_early", endedAt: 500, acceptedCount: 4, rejectedCount: 1, rewrittenCount: 1, deferredCount: 2, importedNotePaths: [], sceneOrder: ["s1.md"] });
		expect(again.b1!.updatedAt).toBe(next.b1!.updatedAt);
	});
});

describe("batch accounting compatibility", () => {
	it("does not finish or invent counts for an unscanned legacy mixed scene", () => {
		const scene = sceneRecord({ batchIds: ["b1", "b2"], batchCount: 2, acceptedCount: 3 });
		const manager = makeManager({ "s1.md": scene });
		const registry = { b1: entry({ acceptedCount: 1, status: "in_progress" }) };
		expect(manager.isComplete(registry, "b1")).toBe(false);
		const result = manager.buildFromSceneInventory(registry, new Map([
			["b1", new Set(["s1.md"])], ["b2", new Set(["s1.md"])],
		]), { "s1.md": scene }, 999);
		expect(result.b1).toMatchObject({ acceptedCount: 1, totalSuggestions: 3, status: "in_progress" });
		expect(result.b2).toBeUndefined();
	});

	it("retains a round's historical total after one of its scene blocks is removed", () => {
		const scene = sceneRecord({ acceptedCount: 1 });
		const manager = makeManager({ "s1.md": scene });
		const result = manager.buildFromSceneInventory({ b1: entry({ totalSuggestions: 3, sceneOrder: ["s1.md", "s2.md"] }) },
			new Map([["b1", new Set(["s1.md"])]]), { "s1.md": scene }, 999);
		expect(result.b1).toMatchObject({ totalSuggestions: 3, importedNotePaths: ["s1.md"], sceneOrder: ["s1.md", "s2.md"] });
	});
});

it("moves a Word comment link even when its note is no longer in the sweep order", () => {
	const reg = { b1: entry({ wordMemoLinks: [{ path: "old.md", ids: ["7"], fingerprints: ["1:55"] }] }) };
	expect(makeManager().renameNotePath(reg, "old.md", "new.md")).toBe(true);
	expect(reg.b1.wordMemoLinks?.[0]).toEqual({ path: "new.md", ids: ["7"], fingerprints: ["1:55"] });
});

it("retires a separate review only after an explicit archive event", () => {
	const batchId = "external-batch-abc-01234567";
	const saved = { [batchId]: entry({ batchId }) };
	let archived = false;
	const manager = new SweepRegistryManager({
		getActiveBookScope: () => noScope, getSceneReviewIndex: () => ({}), isArchivedReview: () => archived,
	});
	const scan = () => manager.buildFromSceneInventory(saved, new Map(), {}, 999)[batchId];
	expect(scan()).toEqual({ ...saved[batchId], separateReview: true });
	expect(makeManager().getEntries(saved)).toEqual([]);
	expect(manager.getEntries(saved)).toHaveLength(1);
	const partial = manager.buildFromSceneInventory({
		[batchId]: entry({ batchId, sceneOrder: ["s1.md", "s2.md"], importedNotePaths: ["s1.md", "s2.md"] }),
	}, new Map([[batchId, new Set(["s2.md"])]]), { "s2.md": sceneRecord({ notePath: "s2.md", batchIds: [batchId] }) }, 999);
	expect(partial[batchId]).toMatchObject({ status: "in_progress", importedNotePaths: ["s2.md"] });
	archived = true;
	expect(scan()).toMatchObject({ status: "cleaned", importedNotePaths: [], sceneOrder: ["s1.md"] });
});

it.each([
	["every scene left is decided", 1, 0, "completed"],
	["a scene left is undecided", 1, 1, "in_progress"],
	["a scene that still exists can't show its feedback", 2, 0, "in_progress"],
	["its files can't be counted", undefined, 0, "in_progress"],
])("reads a separate review with a deleted scene as it should when %s", (_name, live, pendingCount, status) => {
	const batchId = "external-batch-abc-01234567";
	const manager = new SweepRegistryManager({
		getActiveBookScope: () => noScope, getSceneReviewIndex: () => ({}), isArchivedReview: () => false, liveSceneCount: () => live,
	});
	const left = sceneRecord({ notePath: "s2.md", batchIds: [batchId], acceptedCount: 1, pendingCount });
	const next = manager.buildFromSceneInventory(
		{ [batchId]: entry({ batchId, sceneOrder: ["s1.md", "s2.md"], importedNotePaths: ["s1.md", "s2.md"] }) },
		new Map([[batchId, new Set(["s2.md"])]]), { "s2.md": left }, 999);
	expect(next[batchId]).toMatchObject({ status, sceneOrder: ["s1.md", "s2.md"], importedNotePaths: ["s2.md"], totalSuggestions: 3 });
});

it("does not finish a guided pass while a scene can't show its feedback or the files can't be read", () => {
	const batchId = "external-batch-abc-01234567";
	let live: number | undefined = 2;
	const manager = new SweepRegistryManager({
		getActiveBookScope: () => noScope, isArchivedReview: () => false, liveSceneCount: () => live,
		getSceneReviewIndex: () => ({ "s2.md": sceneRecord({ notePath: "s2.md", batchIds: [batchId], acceptedCount: 1 }) }),
	});
	const registry = { [batchId]: entry({ batchId, sceneOrder: ["s1.md", "s2.md"] }) };
	expect(manager.isComplete(registry, batchId)).toBe(false);
	live = undefined;
	expect(manager.isComplete(registry, batchId)).toBe(false);
	live = 1;
	expect(manager.isComplete(registry, batchId)).toBe(true);
});

it("finishes a guided pass of an archived review once the feedback written in its notes is decided", () => {
	const batchId = "external-batch-abc-01234567";
	let pendingCount = 1;
	const manager = new SweepRegistryManager({
		getActiveBookScope: () => noScope, isArchivedReview: () => true, liveSceneCount: () => 2,
		getSceneReviewIndex: () => ({ "s2.md": sceneRecord({ notePath: "s2.md", batchIds: [batchId], acceptedCount: 1, pendingCount }) }),
	});
	const registry = { [batchId]: entry({ batchId, sceneOrder: ["s2.md"] }) };
	expect(manager.isComplete(registry, batchId)).toBe(false);
	pendingCount = 0;
	expect(manager.isComplete(registry, batchId)).toBe(true);
});

it("finishes a guided pass when the only scene left out has no note, and its review stays complete", () => {
	const batchId = "external-batch-abc-01234567";
	const left = sceneRecord({ notePath: "s2.md", batchIds: [batchId], acceptedCount: 1 });
	const manager = new SweepRegistryManager({
		getActiveBookScope: () => noScope, isArchivedReview: () => false, getSceneReviewIndex: () => ({ "s2.md": left }),
		liveSceneCount: () => 1,
	});
	const registry = { [batchId]: entry({ batchId, sceneOrder: ["s1.md", "s2.md"] }) };
	expect(manager.isComplete(registry, batchId)).toBe(true);
	expect(manager.buildFromSceneInventory(registry, new Map([[batchId, new Set(["s2.md"])]]), { "s2.md": left }, 999)[batchId]).toMatchObject({ status: "completed" });
});

describe("a pass cleaned one scene at a time", () => {
	const scene = (notePath: string, over: Partial<SceneReviewRecord> = {}) => sceneRecord({ notePath, sceneId: notePath, ...over });
	const pass = () => entry({ sceneOrder: ["s1.md", "s2.md"], importedNotePaths: ["s1.md", "s2.md"], totalSuggestions: 3 });
	const full = { "s1.md": scene("s1.md", { acceptedCount: 2 }), "s2.md": scene("s2.md", { rejectedCount: 1 }) };

	/** Each step is what one scan found; the last step's entry is returned. */
	function scan(start: ReviewSweepRegistryEntry, ...steps: Record<string, SceneReviewRecord>[]): ReviewSweepRegistryEntry {
		let index: Record<string, SceneReviewRecord> = {};
		let registry: Record<string, ReviewSweepRegistryEntry> = { b1: start };
		const manager = new SweepRegistryManager({ getSceneReviewIndex: () => index, getActiveBookScope: () => noScope });
		for (const step of steps) {
			registry = manager.buildFromSceneInventory(registry, new Map([["b1", new Set(Object.keys(step))]]), step, 999);
			index = step;
			// What is saved has to survive a restart.
			registry = normalizeSweepRegistry(JSON.parse(JSON.stringify(registry)));
		}
		return registry.b1!;
	}

	it("keeps every scene's decisions, through repeated scans and a restart", () => {
		const left = { "s2.md": full["s2.md"] };
		expect(scan(pass(), full, left, left)).toMatchObject({ status: "completed", acceptedCount: 2, rejectedCount: 1, totalSuggestions: 3 });
		expect(scan(pass(), full, left, {}, {})).toMatchObject({ status: "cleaned", acceptedCount: 2, rejectedCount: 1, totalSuggestions: 3 });
	});

	it("counts a scene once when its feedback comes back", () => {
		const left = { "s2.md": full["s2.md"] };
		expect(scan(pass(), full, left, full)).toMatchObject({ acceptedCount: 2, rejectedCount: 1 });
		expect(scan(pass(), full, left, {}, left)).toMatchObject({ acceptedCount: 2, rejectedCount: 1 });
	});

	it("counts feedback moved to another scene once", () => {
		const moved = { "s2.md": full["s2.md"], "s3.md": scene("s3.md", { acceptedCount: 2 }) };
		expect(scan(pass(), full, moved)).toMatchObject({ acceptedCount: 2, rejectedCount: 1 });
	});

	it("never counts moved feedback in place of a decision in a scene cleaned at the same time", () => {
		const two = () => ({ ...pass(), totalSuggestions: 2 });
		const both = { "s1.md": scene("s1.md", { acceptedCount: 1 }), "s2.md": scene("s2.md", { rejectedCount: 1 }) };
		const moved = { "s3.md": scene("s3.md", { acceptedCount: 1 }) };
		// The counts can't say which scene's feedback moved, so neither is guessed.
		const unsure = scan(two(), both, moved);
		expect(unsure).toMatchObject({ acceptedCount: 1, rejectedCount: 0 });
		expect(unsure.clearedTallies).toBeUndefined();
		// Cleaned before the move, it is certain.
		expect(scan(two(), both, { "s1.md": both["s1.md"] }, moved)).toMatchObject({ acceptedCount: 1, rejectedCount: 1 });
	});

	it("counts moved feedback once after an undecided scene was cleaned", () => {
		const three = { ...full, "s1.md": scene("s1.md", { acceptedCount: 1 }), "s4.md": scene("s4.md", { pendingCount: 1 }) };
		const start = { ...pass(), sceneOrder: Object.keys(three), importedNotePaths: Object.keys(three) };
		const cleaned = { "s1.md": three["s1.md"], "s2.md": three["s2.md"] };
		const moved = { "s2.md": three["s2.md"], "s3.md": scene("s3.md", { acceptedCount: 1 }) };
		expect(scan(start, three, cleaned, moved)).toMatchObject({ acceptedCount: 1, rejectedCount: 1, totalSuggestions: 3 });
	});

	it("counts a renamed scene once", () => {
		const renamed = { "new.md": scene("new.md", { sceneId: "s1.md", acceptedCount: 2 }), "s2.md": full["s2.md"] };
		expect(scan(pass(), full, renamed)).toMatchObject({ acceptedCount: 2, rejectedCount: 1 });
		const registry = { b1: scan(pass(), full, { "s2.md": full["s2.md"] }) };
		makeManager().renameNotePath(registry, "s1.md", "new.md");
		expect(scan(registry.b1, { "s2.md": full["s2.md"] }, renamed)).toMatchObject({ acceptedCount: 2, rejectedCount: 1 });
	});
});
