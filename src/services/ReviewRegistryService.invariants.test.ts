import { createManuscriptTarget } from "../core/ManuscriptTarget";
// Invariant tests for ReviewRegistryService — corruption-prevention before
// any decomposition. These do NOT snapshot internal shapes; they assert the
// CONSISTENCY properties the service must never violate:
//
//  - reviewer stats always equal a direct tally of the signal index
//    (incremental delta path must not drift from the authoritative rebuild)
//  - every persisted decision key resolves back onto a real session
//    suggestion (no orphan decision keys)
//  - scene-inventory rebuild is deterministic and idempotent (re-running
//    over an unchanged manuscript writes nothing new)
//  - sweep registry entries stay attached to scenes that still exist
//  - reset / cleanup paths fully remove stale data
//  - malformed / legacy persisted data normalizes to valid enums
//  - repeated sync/rebuild never duplicates counts or orphans records
//
// The registry's pure index logic (decisions / signals / sweep / normalize)
// is driven directly with hand-built sessions. Only scene-inventory needs a
// vault + engine; a minimal in-memory app + a deterministic fake engine
// keep those fixtures small.

import { createEditorialProject } from "../core/planning/EditorialProject";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { TFile } from "obsidian";
import { ReviewRegistryService } from "./ReviewRegistryService";
import { ReviewWorkflowService } from "./ReviewWorkflowService";
import { ReviewStore } from "../state/ReviewStore";
import { DebouncedSaver } from "../state/DebouncedSaver";
import { ContributorDirectory } from "../state/ContributorDirectory";
import { createReviewBlock, findImportedReviewBlocks } from "../core/ReviewBlockFormat";
import type { ReviewEngine } from "../core/ReviewEngine";
import type { ReviewSession, ReviewSuggestion } from "../models/ReviewSuggestion";
import type { ReviewImportBatch, ReviewImportNoteGroup } from "../models/ReviewImport";
import { endReviewRound } from "../orchestrators/EndReviewRound";
import { isBatchReadyToClean } from "../core/review/SweepCompletion";
import type {
	ContributorProfile,
	EditorialistPluginData,
	ReviewerStats,
} from "../models/ContributorProfile";

const FIXED_NOW = 1_700_000_000_000;

// ── fixtures ─────────────────────────────────────────────────────────────

function profile(id: string, displayName: string): ContributorProfile {
	return {
		id,
		displayName,
		kind: "ai",
		reviewerType: "ai-editor",
		aliases: [],
		createdAt: FIXED_NOW,
		updatedAt: FIXED_NOW,
	};
}

let suggestionSeq = 0;
function suggestion(
	reviewerId: string,
	status: ReviewSuggestion["status"],
	overrides: Partial<ReviewSuggestion> = {},
): ReviewSuggestion {
	suggestionSeq += 1;
	const seq = suggestionSeq;
	return {
		id: `s${seq}`,
		operation: "edit",
		status,
		// matchType "exact" with offsets prevents isImplicitlyAcceptedSuggestion
		// from reclassifying a pending suggestion as accepted.
		location: {
			primary: { text: `orig-${seq}`, startOffset: 0, endOffset: 5, matchType: "exact" },
		},
		source: { blockIndex: 0, entryIndex: seq },
		executionMode: "direct",
		contributor: {
			id: reviewerId,
			displayName: reviewerId,
			kind: "ai",
			reviewerType: "ai-editor",
			reviewerId,
			resolutionStatus: "exact",
			suggestedReviewerIds: [],
			raw: { rawName: reviewerId },
		},
		payload: { original: `orig-${seq}`, revised: `rev-${seq}` },
		...overrides,
	} as ReviewSuggestion;
}

function session(notePath: string, suggestions: ReviewSuggestion[]): ReviewSession {
	return { notePath, hasReviewBlock: true, parsedAt: FIXED_NOW, suggestions, memos: [] };
}

// Tally the signal index exactly the way rebuildReviewerStatsFromSignals
// should, independently, so we can assert the service never drifts from it.
function tallySignalIndex(data: EditorialistPluginData): Map<string, ReviewerStats> {
	const totals = new Map<string, ReviewerStats>();
	const blank = (): ReviewerStats => ({
		totalSuggestions: 0,
		accepted: 0,
		pending: 0,
		deferred: 0,
		rejected: 0,
		rewritten: 0,
		unresolved: 0,
		acceptedEdits: 0,
		acceptedMoves: 0,
	});
	for (const record of Object.values(data.reviewerSignalIndex)) {
		const stats = totals.get(record.reviewerId) ?? blank();
		stats.totalSuggestions += 1;
		if (record.status === "accepted") {
			stats.accepted += 1;
			if (record.operation === "move") stats.acceptedMoves = (stats.acceptedMoves ?? 0) + 1;
			else stats.acceptedEdits = (stats.acceptedEdits ?? 0) + 1;
		} else if (record.status === "pending") stats.pending = (stats.pending ?? 0) + 1;
		else if (record.status === "deferred") stats.deferred += 1;
		else if (record.status === "rejected") stats.rejected += 1;
		else if (record.status === "rewritten") stats.rewritten += 1;
		else stats.unresolved += 1;
		totals.set(record.reviewerId, stats);
	}
	return totals;
}

interface MockFile {
	path: string;
	text: string;
	frontmatter?: Record<string, unknown>;
}

function makeApp(files: MockFile[]) {
	const tfiles = new Map<string, TFile>();
	const fmByPath = new Map<string, Record<string, unknown>>();
	const textByPath = new Map<string, string>();
	for (const f of files) {
		const tf = new TFile();
		tf.path = f.path;
		tf.basename = f.path.replace(/\.md$/, "").split("/").pop() ?? f.path;
		tf.extension = "md";
		tf.stat = { ctime: FIXED_NOW, mtime: FIXED_NOW, size: f.text.length };
		tfiles.set(f.path, tf);
		fmByPath.set(f.path, f.frontmatter ?? {});
		textByPath.set(f.path, f.text);
	}
	return {
		vault: {
			configDir: ".obsidian",
			adapter: {
				exists: async () => false,
				read: async () => "",
			},
			getMarkdownFiles: () => [...tfiles.values()],
			getAbstractFileByPath: (path: string) => tfiles.get(path) ?? null,
			cachedRead: async (file: TFile) => textByPath.get(file.path) ?? "",
		},
		metadataCache: {
			getFileCache: (file: TFile) => ({ frontmatter: fmByPath.get(file.path) ?? {} }),
		},
		workspace: { getLeavesOfType: () => [] },
	} as unknown as ConstructorParameters<typeof ReviewRegistryService>[0];
}

// Deterministic engine: every call for the same path returns the same
// suggestions. Status comes from a per-path table the test controls.
function makeEngine(sessions: Record<string, ReviewSuggestion[]>): ReviewEngine {
	return {
		buildSession: (notePath: string, text: string): ReviewSession => {
			const blocks = findImportedReviewBlocks(text);
			return session(notePath, (sessions[notePath] ?? []).map((item) => ({ ...item,
				source: { ...item.source, batchId: item.source.batchId ?? blocks[item.source.blockIndex]?.batchId },
			})));
		},
		refreshSuggestions: (_text: string, s: ReviewSuggestion[]) => s,
	} as unknown as ReviewEngine;
}

// A review block must carry metadata AND a section header to be recognized
// by findImportedReviewBlocks (looksLikeReviewBody requires a section).
function reviewNote(batchId: string): string {
	return createReviewBlock(
		`ImportedBy: Editorialist\nBatchId: ${batchId}\n=== EDIT ===\nReviewer: r1`,
	);
}

function makeService(options?: {
	save?: () => Promise<void>;
	app?: ConstructorParameters<typeof ReviewRegistryService>[0];
	engine?: ReviewEngine;
	profiles?: ContributorProfile[];
}) {
	const directory = new ContributorDirectory();
	directory.setProfiles(options?.profiles ?? [profile("r1", "r1"), profile("r2", "r2")]);
	let persistCalls = 0;
	const service = new ReviewRegistryService(
		options?.app ?? makeApp([]),
		options?.engine ?? makeEngine({}),
		directory,
		async () => {
			persistCalls += 1;
			await options?.save?.();
		},
		// Tests do not exercise the "live editor buffer" branch — every read
		// falls through to vault.cachedRead. Inject a constant null resolver
		// to keep the invariants suite decoupled from workspace state.
		() => null,
	);
	return { service, directory, persistCalls: () => persistCalls };
}

beforeEach(() => {
	suggestionSeq = 0;
	vi.useFakeTimers();
	vi.setSystemTime(FIXED_NOW);
});

afterEach(() => {
	vi.useRealTimers();
});

// ── reviewer totals == signal population ─────────────────────────────────

describe("invariant: reviewer stats equal a direct tally of the signal index", () => {
	it("incremental sync path never drifts from the authoritative rebuild", async () => {
		const { service, directory } = makeService();
		const s = session("n.md", [
			suggestion("r1", "accepted"),
			suggestion("r1", "rejected"),
			suggestion("r2", "pending"),
		]);

		await service.syncReviewerSignalsForSession(s, { persist: false });

		// Stats produced by the incremental delta path.
		const incremental = directory
			.getProfiles()
			.map((p) => [p.id, p.stats] as const);

		// Authoritative recompute from the signal index.
		service.rebuildReviewerStatsFromSignals();
		const rebuilt = new Map(directory.getProfiles().map((p) => [p.id, p.stats]));

		for (const [id, stats] of incremental) {
			expect(stats).toEqual(rebuilt.get(id));
		}

		// And both equal an independent tally of the persisted signal index.
		const expected = tallySignalIndex(service.buildPluginData(directory.getProfiles()));
		for (const p of directory.getProfiles()) {
			const want = expected.get(p.id);
			if (want) {
				expect(p.stats?.totalSuggestions).toBe(want.totalSuggestions);
				const sum =
					(p.stats?.accepted ?? 0) +
					(p.stats?.pending ?? 0) +
					(p.stats?.deferred ?? 0) +
					(p.stats?.rejected ?? 0) +
					(p.stats?.rewritten ?? 0) +
					(p.stats?.unresolved ?? 0);
				expect(sum).toBe(want.totalSuggestions);
			}
		}
	});

	it.each([true, false])("preserves missing pass totals on a shared note until archive, session ID present %s", async hasId => {
		const { service, directory } = makeService();
		const first = suggestion("r1", "accepted", { source: { blockIndex: 0, entryIndex: 0, batchId: "migrated" } });
		const second = suggestion("r2", "pending", { source: { blockIndex: 1, entryIndex: 0, batchId: "visible" } });
		await service.syncReviewerSignalsForSession(session("n.md", [first, second]), { persist: false });
		if (!hasId) {
			const saved = service.buildPluginData(directory.getProfiles());
			for (const record of Object.values(saved.reviewerSignalIndex)) if (record.sessionId === "migrated") delete record.sessionId;
			service.load(saved);
		}
		service.hasReviewFiles = id => id === "migrated";
		service.isArchivedReview = () => undefined;
		const partial = session("n.md", [{ ...second, status: "rejected" }]);
		await service.syncReviewerSignalsForSession(partial, { persist: false });
		expect(directory.getProfileById("r1")?.stats?.accepted).toBe(1);
		expect(directory.getProfileById("r2")?.stats?.rejected).toBe(1);
		expect(Object.keys(service.buildPluginData([]).reviewerSignalIndex)).toHaveLength(2);
		service.isArchivedReview = id => id === "migrated" ? true : undefined;
		await service.syncReviewerSignalsForSession(partial, { persist: false });
		expect(Object.keys(service.buildPluginData([]).reviewerSignalIndex)).toHaveLength(1);
		expect(directory.getProfileById("r1")?.stats?.accepted).toBe(0);
	});

	it("repeated identical sync does not multiply counts", async () => {
		const { service, directory } = makeService();
		const s = session("n.md", [suggestion("r1", "accepted"), suggestion("r1", "pending")]);

		await service.syncReviewerSignalsForSession(s, { persist: false });
		const after1 = directory.getProfileById("r1")?.stats?.totalSuggestions;
		await service.syncReviewerSignalsForSession(s, { persist: false });
		await service.syncReviewerSignalsForSession(s, { persist: false });
		const after3 = directory.getProfileById("r1")?.stats?.totalSuggestions;

		expect(after1).toBe(2);
		expect(after3).toBe(2);
		expect(Object.keys(service.buildPluginData(directory.getProfiles()).reviewerSignalIndex)).toHaveLength(
			2,
		);
	});

	it("status transition replaces, not appends, the reviewer signal", async () => {
		const { service, directory } = makeService();
		const sug = suggestion("r1", "pending");
		await service.syncReviewerSignalsForSession(session("n.md", [sug]), { persist: false });
		expect(directory.getProfileById("r1")?.stats?.pending).toBe(1);

		await service.syncReviewerSignalsForSession(
			session("n.md", [{ ...sug, status: "accepted" } as ReviewSuggestion]),
			{ persist: false },
		);
		const stats = directory.getProfileById("r1")?.stats;
		expect(stats?.pending).toBe(0);
		expect(stats?.accepted).toBe(1);
		expect(stats?.totalSuggestions).toBe(1);
	});
});

// ── batch stats read the durable signal index ────────────────────────────

describe("invariant: batch decision stats come from durable reviewer signals", () => {
	it("tallies exact sessionId-attributed signals instead of frozen sweep counts", async () => {
		const { service } = makeService();
		await service.syncReviewerSignalsForSession(
			session("n.md", [
				suggestion("r1", "accepted"),
				suggestion("r1", "rejected"),
				suggestion("r2", "rewritten"),
				suggestion("r2", "deferred"),
			]),
			{ persist: false, sessionId: "batch-1" },
		);
		await service.syncReviewerSignalsForSession(
			session("other.md", [suggestion("r1", "accepted")]),
			{ persist: false, sessionId: "other" },
		);
		service.load({
			...service.buildPluginData([]),
			sweepRegistry: {
				"batch-1": {
					acceptedCount: 0,
					deferredCount: 0,
					importedNotePaths: ["n.md"],
					rejectedCount: 0,
					rewrittenCount: 0,
				},
			},
		});

		expect(service.getBatchDecisionStats("batch-1")).toEqual({
			accepted: 1,
			deferred: 1,
			rejected: 1,
			rewritten: 1,
		});
	});

	it("falls back to note-identity matching for legacy signals without sessionId", () => {
		const { service } = makeService();
		service.load({
			reviewerSignalIndex: {
				a: {
					key: "n.md::0::1::edit::direct::orig-a",
					reviewerId: "r1",
					status: "accepted",
					operation: "edit",
				},
				b: {
					key: "n.md::0::2::edit::direct::orig-b",
					reviewerId: "r1",
					status: "rewritten",
					operation: "edit",
				},
				c: {
					key: "other.md::0::3::edit::direct::orig-c",
					reviewerId: "r2",
					status: "rejected",
					operation: "edit",
				},
			},
			sweepRegistry: {
				"batch-1": {
					acceptedCount: 0,
					importedNotePaths: [],
					rejectedCount: 0,
					rewrittenCount: 0,
					sceneOrder: ["n.md"],
				},
			},
		});

		expect(service.getBatchDecisionStats("batch-1")).toEqual({
			accepted: 1,
			deferred: 0,
			rejected: 0,
			rewritten: 1,
		});
	});

	it("counts only the exact records once a batch has any, leaving legacy records on the same note out", async () => {
		// A batch whose attribution repair was partial: one record carries the
		// batch stamp, another on the same note never got one. The unstamped
		// record could belong to a different batch that shared the note, so
		// the stats do not guess; they report the exact set alone. This is the
		// deliberate, conservative choice — change it knowingly.
		const { service } = makeService();
		await service.syncReviewerSignalsForSession(session("n.md", [suggestion("r1", "accepted")]), {
			persist: false,
			sessionId: "batch-1",
		});
		const data = service.buildPluginData([]);
		service.load({
			...data,
			reviewerSignalIndex: {
				...data.reviewerSignalIndex,
				legacy: {
					key: "n.md::0::9::edit::direct::orig-legacy",
					reviewerId: "r1",
					status: "rejected",
					operation: "edit",
				},
			},
			sweepRegistry: {
				"batch-1": {
					acceptedCount: 0,
					deferredCount: 0,
					importedNotePaths: ["n.md"],
					rejectedCount: 0,
					rewrittenCount: 0,
					sceneOrder: ["n.md"],
				},
			},
		});

		expect(service.getBatchDecisionStats("batch-1")).toEqual({
			accepted: 1,
			deferred: 0,
			rejected: 0,
			rewritten: 0,
		});
	});
});

// ── persisted decision keys resolve to real suggestions ──────────────────

describe("invariant: every persisted decision key resolves to a session suggestion", () => {
	it("applyPersistedReviewState reflects each decision and leaves no orphan keys", async () => {
		const { service } = makeService();
		const a = suggestion("r1", "pending");
		const b = suggestion("r1", "pending");
		const s = session("n.md", [a, b]);

		await service.persistReviewDecision("n.md", a, "rewritten", { persist: false });
		await service.persistReviewDecision("n.md", b, "rejected", { persist: false });

		const applied = service.applyPersistedReviewState(s);
		expect(applied.suggestions.find((x) => x.id === a.id)?.status).toBe("rewritten");
		expect(applied.suggestions.find((x) => x.id === b.id)?.status).toBe("rejected");

		// One key per decided suggestion — no duplicate/orphan keys.
		const index = service.buildPluginData([]).reviewDecisionIndex;
		expect(Object.keys(index)).toHaveLength(2);

		// Undoing a change ends an acceptance and no other decision.
		await service.persistReviewDecision("n.md", a, "accepted", { persist: false });
		await service.clearPersistedReviewDecision("n.md", a, { persist: false });
		await service.clearPersistedReviewDecision("n.md", b, { persist: false });
		expect(Object.values(service.buildPluginData([]).reviewDecisionIndex).map((record) => record.status)).toEqual(["rejected"]);
	});

	it("re-persisting the same status is idempotent (no key growth)", async () => {
		const { service } = makeService();
		const a = suggestion("r1", "pending");
		await service.persistReviewDecision("n.md", a, "deferred", { persist: false });
		await service.persistReviewDecision("n.md", a, "deferred", { persist: false });
		await service.persistReviewDecision("n.md", a, "deferred", { persist: false });
		expect(Object.keys(service.buildPluginData([]).reviewDecisionIndex)).toHaveLength(1);
	});
});

// ── scene inventory: deterministic + idempotent ──────────────────────────

describe("invariant: scene-inventory rebuild is deterministic and idempotent", () => {
	const files: MockFile[] = [
		{ path: "BookA/s1.md", text: reviewNote("batch-1"), frontmatter: { id: "SCENE-1" } },
		{ path: "BookA/s2.md", text: reviewNote("batch-1"), frontmatter: { id: "SCENE-2" } },
	];
	const engineSessions = {
		"BookA/s1.md": [suggestion("r1", "accepted"), suggestion("r1", "pending")],
		"BookA/s2.md": [suggestion("r2", "rejected")],
	};

	it("does not let a slow RT lookup overwrite a newer target selection", async () => {
		const app = makeApp([]);
		Object.assign(app, { plugins: { plugins: { "radial-timeline": {} } } });
		let finishRead!: (value: string) => void;
		let didStart!: () => void;
		const started = new Promise<void>((resolve) => { didStart = resolve; });
		vi.spyOn(app.vault.adapter, "exists").mockResolvedValue(true);
		vi.spyOn(app.vault.adapter, "read").mockImplementation(() => {
			didStart();
			return new Promise<string>((resolve) => { finishRead = resolve; });
		});
		const { service } = makeService({ app });
		const oldLookup = service.refreshActiveBookScope();
		await started;
		service.setManuscriptTarget(createManuscriptTarget("none"));
		await service.refreshActiveBookScope();
		finishRead(JSON.stringify({ activeBookId: "old", books: [{ id: "old", sourceFolder: "Old" }] }));
		await oldLookup;
		expect(service.getActiveBookScopeInfo().target?.kind).toBe("none");
		expect(service.getActiveBookScopeInfo().sourceFolder).toBeNull();
	});

	it("refreshes book identity and inventory together after a Radial Timeline book switch", async () => {
		const bookFiles: MockFile[] = [
			{ path: "BookA/s1.md", text: reviewNote("batch-a"), frontmatter: { Class: "Scene" } },
			{ path: "BookB/s1.md", text: reviewNote("batch-b"), frontmatter: { Class: "Scene" } },
		];
		const app = makeApp(bookFiles);
		let activeBookId = "book-b";
		vi.spyOn(app.vault.adapter, "exists").mockResolvedValue(true);
		Object.assign(app, { plugins: { plugins: { "radial-timeline": {} } } });
		vi.spyOn(app.vault.adapter, "read").mockImplementation(async () => JSON.stringify({
			activeBookId,
			books: [
				{ id: "book-a", title: "The Lantern Test", sourceFolder: "BookA" },
				{ id: "book-b", title: "The Harbor Test", sourceFolder: "BookB" },
			],
		}));
		const { service } = makeService({ app, engine: makeEngine({
			"BookA/s1.md": [suggestion("r1", "pending")],
			"BookB/s1.md": [suggestion("r2", "pending")],
		}) });
		await service.refreshActiveBookScope();
		await service.syncSceneInventory();
		expect(service.getActiveBookScopeInfo().label).toBe("The Harbor Test");
		expect(service.getSceneReviewRecords({ activeBookOnly: true }).map((record) => record.notePath)).toEqual(["BookB/s1.md"]);

		activeBookId = "book-a";
		await service.syncSceneInventory();
		expect(service.getActiveBookScopeInfo()).toEqual({ label: "The Lantern Test", sourceFolder: "BookA", structured: true });
		expect(service.getSceneReviewRecords({ activeBookOnly: true }).map((record) => record.notePath)).toEqual(["BookA/s1.md"]);
		const ledger = structuredClone(service.buildPluginData([]).editLedger);
		vi.spyOn(app.vault, "cachedRead").mockImplementationOnce(async () => {
			activeBookId = "book-b";
			await service.refreshActiveBookScope();
			return "Book A scene";
		});
		await expect(service.collectEditMatrix([])).rejects.toThrow("active book changed");
		expect(service.buildPluginData([]).editLedger).toEqual(ledger);
		// Records outside the active book remain available to the all-books view.
		expect(service.getSceneReviewRecords().map((record) => record.notePath)).toEqual(["BookA/s1.md", "BookB/s1.md"]);
	});

	it("keeps blocking cleanup until an unchanged ledger is actually saved", async () => {
		const save = vi.fn().mockRejectedValueOnce(new Error("no space")).mockRejectedValueOnce(new Error("no space")).mockResolvedValue(undefined);
		const { service } = makeService({ save });
		await expect(service.collectEditMatrix([])).rejects.toThrow("no space");
		await expect(service.collectEditMatrix([])).rejects.toThrow("no space");
		await service.collectEditMatrix([]);
		await service.collectEditMatrix([]);
		expect(save).toHaveBeenCalledTimes(3);
	});

	it("two independent services over identical inputs produce identical inventory", async () => {
		const a = makeService({ app: makeApp(files), engine: makeEngine(engineSessions) });
		const b = makeService({ app: makeApp(files), engine: makeEngine(engineSessions) });
		await a.service.syncSceneInventory({ persist: false });
		await b.service.syncSceneInventory({ persist: false });
		expect(JSON.stringify(a.service.getSceneReviewRecords())).toBe(
			JSON.stringify(b.service.getSceneReviewRecords()),
		);
	});

	it("re-running over an unchanged manuscript writes nothing new", async () => {
		const { service, persistCalls } = makeService({
			app: makeApp(files),
			engine: makeEngine(engineSessions),
		});
		await service.syncSceneInventory();
		const callsAfterFirst = persistCalls();
		const snapshot = JSON.stringify(service.getSceneReviewRecords());

		await service.syncSceneInventory();
		await service.syncSceneInventory();

		expect(persistCalls()).toBe(callsAfterFirst);
		expect(JSON.stringify(service.getSceneReviewRecords())).toBe(snapshot);
	});

	it("idempotent even when a sweep registry entry exists and the clock advances", async () => {
		const app = makeApp(files);
		const { service, persistCalls } = makeService({
			app,
			engine: makeEngine(engineSessions),
		});
		await service.recordImportedBatch(
			{
				batchId: "batch-1",
				contentHash: "hash",
				createdAt: FIXED_NOW,
				rawText: "",
				results: [],
				groups: [
					{ filePath: "BookA/s1.md" } as never,
					{ filePath: "BookA/s2.md" } as never,
				],
				unroutedMemos: [],
				summary: { totalSuggestions: 3 } as never,
			},
			[{ filePath: "BookA/s1.md" } as never, { filePath: "BookA/s2.md" } as never],
			"in_progress",
		);
		const baseline = persistCalls();
		const snapshot = JSON.stringify(service.getSweepRegistryEntries());

		vi.setSystemTime(FIXED_NOW + 60_000);
		await service.syncSceneInventory();

		expect(JSON.stringify(service.getSweepRegistryEntries())).toBe(snapshot);
		expect(persistCalls()).toBe(baseline);
	});
});

// ── sweep registry stays attached to valid scenes ────────────────────────

describe("invariant: sweep registry entries stay attached to existing scenes", () => {
	it("imported paths remain resolvable; removing a block cleans the entry but preserves counts", async () => {
		const present: MockFile[] = [
			{ path: "BookA/s1.md", text: reviewNote("batch-1"), frontmatter: { id: "SCENE-1" } },
		];
		const app = makeApp(present);
		const { service } = makeService({
			app,
			engine: makeEngine({ "BookA/s1.md": [suggestion("r1", "accepted")] }),
		});
		await service.recordImportedBatch(
			{
				batchId: "batch-1",
				contentHash: "h",
				createdAt: FIXED_NOW,
				rawText: "",
				results: [],
				groups: [{ filePath: "BookA/s1.md" } as never],
				unroutedMemos: [],
				summary: { totalSuggestions: 1 } as never,
			},
			[{ filePath: "BookA/s1.md" } as never],
			"in_progress",
		);

		const entry = service.getSweepRegistryEntry("batch-1");
		expect(entry).not.toBeNull();
		for (const p of entry?.importedNotePaths ?? []) {
			expect(app.vault.getAbstractFileByPath(p)).not.toBeNull();
		}

		// Block removed from the only scene -> entry must transition to cleaned
		// but keep the historical accepted count, and not orphan a dangling path.
		const cleared = makeApp([{ path: "BookA/s1.md", text: "no review block here" }]);
		// Re-point the service's vault by rebuilding inventory through a fresh
		// service that shares persisted state.
		const data = service.buildPluginData([]);
		const next = makeService({
			app: cleared,
			engine: makeEngine({ "BookA/s1.md": [] }),
		});
		next.service.load(data);
		await next.service.syncSceneInventory({ persist: false });

		const cleanedEntry = next.service.getSweepRegistryEntry("batch-1");
		expect(cleanedEntry?.status).toBe("cleaned");
		expect(cleanedEntry?.acceptedCount).toBe(1);
		expect(cleanedEntry?.importedNotePaths ?? []).toHaveLength(0);
	});

	it("isSweepRegistryComplete tracks scene record completeness", async () => {
		const files: MockFile[] = [
			{ path: "BookA/s1.md", text: reviewNote("b2"), frontmatter: { id: "S1" } },
		];
		const { service } = makeService({
			app: makeApp(files),
			engine: makeEngine({ "BookA/s1.md": [suggestion("r1", "pending")] }),
		});
		await service.recordImportedBatch(
			{
				batchId: "b2",
				contentHash: "h",
				createdAt: FIXED_NOW,
				rawText: "",
				results: [],
				groups: [{ filePath: "BookA/s1.md" } as never],
				unroutedMemos: [],
				summary: { totalSuggestions: 1 } as never,
			},
			[{ filePath: "BookA/s1.md" } as never],
			"in_progress",
		);
		expect(service.isSweepRegistryComplete("b2")).toBe(false);

		const resolved = makeService({
			app: makeApp(files),
			engine: makeEngine({ "BookA/s1.md": [suggestion("r1", "accepted")] }),
		});
		resolved.service.load(service.buildPluginData([]));
		await resolved.service.syncSceneInventory({ persist: false });
		expect(resolved.service.isSweepRegistryComplete("b2")).toBe(true);
	});
});

// ── reset / cleanup removes stale data ───────────────────────────────────

describe("invariant: reset/cleanup paths remove stale registry data", () => {
	it("resetBatchHistory removes only the batch's decisions, signals and sweep", async () => {
		const { service } = makeService();
		const keep = suggestion("r1", "accepted");
		const drop = suggestion("r2", "rejected");
		await service.persistReviewDecision("k.md", keep, "rewritten", {
			persist: false,
			sessionId: "KEEP",
		});
		await service.persistReviewDecision("d.md", drop, "rejected", {
			persist: false,
			sessionId: "DROP",
		});
		await service.syncReviewerSignalsForSession(session("k.md", [keep]), {
			persist: false,
			sessionId: "KEEP",
		});
		await service.syncReviewerSignalsForSession(session("d.md", [drop]), {
			persist: false,
			sessionId: "DROP",
		});

		const result = await service.resetBatchHistory("DROP");
		expect(result.removedDecisions).toBe(1);
		expect(result.removedSignals).toBe(1);

		const data = service.buildPluginData([]);
		expect(Object.values(data.reviewDecisionIndex).every((r) => r.sessionId !== "DROP")).toBe(true);
		expect(Object.values(data.reviewerSignalIndex).every((r) => r.sessionId !== "DROP")).toBe(true);
		expect(Object.values(data.reviewDecisionIndex).some((r) => r.sessionId === "KEEP")).toBe(true);
	});

	it("resetAllRevisionHistory empties every index and zeroes reviewer stats", async () => {
		const { service, directory } = makeService();
		await service.persistReviewDecision("n.md", suggestion("r1", "pending"), "rewritten", {
			persist: false,
		});
		await service.syncReviewerSignalsForSession(
			session("n.md", [suggestion("r1", "accepted")]),
			{ persist: false },
		);

		const result = await service.resetAllRevisionHistory();
		expect(result.removedDecisions).toBeGreaterThan(0);

		const data = service.buildPluginData(directory.getProfiles());
		expect(Object.keys(data.reviewDecisionIndex)).toHaveLength(0);
		expect(Object.keys(data.reviewerSignalIndex)).toHaveLength(0);
		expect(Object.keys(data.sweepRegistry)).toHaveLength(0);
		for (const p of directory.getProfiles()) {
			expect(p.stats?.totalSuggestions).toBe(0);
		}
	});

	it("removeReviewerSignalsByReviewerId drops only that reviewer and rebuilds stats", async () => {
		const { service, directory } = makeService();
		await service.syncReviewerSignalsForSession(
			session("n.md", [suggestion("r1", "accepted"), suggestion("r2", "accepted")]),
			{ persist: false },
		);
		const removed = await service.removeReviewerSignalsByReviewerId("r1", { persist: false });
		expect(removed).toBe(1);
		const data = service.buildPluginData(directory.getProfiles());
		expect(Object.values(data.reviewerSignalIndex).every((r) => r.reviewerId !== "r1")).toBe(true);
		expect(directory.getProfileById("r1")?.stats?.totalSuggestions).toBe(0);
		expect(directory.getProfileById("r2")?.stats?.totalSuggestions).toBe(1);
	});
});

// ── malformed / legacy data normalizes safely ────────────────────────────

describe("invariant: malformed / legacy persisted data normalizes to valid enums", () => {
	it("legacy status aliases migrate and unknown shapes do not throw", () => {
		const { service } = makeService();
		service.load({
			reviewDecisionIndex: {
				k1: { status: "later", updatedAt: FIXED_NOW } as never,
				k2: { status: "weird-garbage" } as never,
			},
			sceneReviewIndex: {
				"p.md": { status: "not_started", notePath: "p.md" } as never,
			},
			sweepRegistry: {
				b1: { status: "cleaned_up", batchId: "b1" } as never,
				b2: { status: "imported", batchId: "b2" } as never,
			},
			reviewerSignalIndex: undefined,
		} as Partial<EditorialistPluginData>);

		const data = service.buildPluginData([]);
		expect(data.reviewDecisionIndex.k1?.status).toBe("deferred"); // "later" -> deferred
		expect(["accepted", "deferred", "rejected", "rewritten"]).toContain(
			data.reviewDecisionIndex.k2?.status,
		);
		expect(data.sceneReviewIndex["p.md"]?.status).toBe("in_progress"); // not_started -> in_progress
		expect(data.sweepRegistry.b1?.status).toBe("cleaned"); // cleaned_up -> cleaned
		expect(data.sweepRegistry.b2?.status).toBe("in_progress"); // imported -> in_progress
	});

	it("null / non-object persisted blobs load as empty indexes", () => {
		const { service } = makeService();
		service.load(null);
		const data = service.buildPluginData([]);
		expect(Object.keys(data.reviewDecisionIndex)).toHaveLength(0);
		expect(Object.keys(data.reviewerSignalIndex)).toHaveLength(0);
		expect(Object.keys(data.sceneReviewIndex)).toHaveLength(0);
		expect(Object.keys(data.sweepRegistry)).toHaveLength(0);
	});

	it("normalized data round-trips (load -> build -> load is stable)", () => {
		const { service } = makeService();
		service.load({
			reviewDecisionIndex: { k1: { status: "later" } as never },
			sweepRegistry: { b1: { status: "imported", batchId: "b1" } as never },
		} as Partial<EditorialistPluginData>);
		const first = service.buildPluginData([]);
		const reloaded = makeService();
		reloaded.service.load(first);
		expect(JSON.stringify(reloaded.service.buildPluginData([]))).toBe(JSON.stringify(first));
	});
});

describe("ReviewRegistryService.renameNotePath", () => {
	const OLD = "Book/42.2 Escaping Earth.md";
	const NEW = "Book/42 Escaping Earth.md";

	function loadTracked(service: ReviewRegistryService) {
		service.load({
			sceneReviewIndex: {
				[OLD]: {
					sceneId: "SCENE-42",
					notePath: OLD,
					noteTitle: "42.2 Escaping Earth",
					batchIds: ["b1"],
					batchCount: 1,
					pendingCount: 37,
					unresolvedCount: 0,
					deferredCount: 0,
					acceptedCount: 0,
					rejectedCount: 0,
					rewrittenCount: 0,
					status: "in_progress",
					lastUpdated: 1,
				},
			},
			sweepRegistry: {
				b1: {
					batchId: "b1",
					contentHash: "h",
					importedAt: 1,
					importedNotePaths: [OLD, "Book/other.md"],
					currentNotePath: OLD,
					sceneOrder: [OLD, "Book/other.md"],
					editorialRevisionUpdatedNotePaths: [OLD],
					status: "in_progress",
					totalSuggestions: 37,
					updatedAt: 1,
				},
			},
		} as Partial<EditorialistPluginData>);
	}

	it("moves the scene record and every sweep-registry path, persisting once", async () => {
		const { service, persistCalls } = makeService();
		loadTracked(service);

		expect(await service.renameNotePath(OLD, NEW)).toBe(true);
		expect(persistCalls()).toBe(1);

		const data = service.buildPluginData([]);
		expect(data.sceneReviewIndex[OLD]).toBeUndefined();
		expect(data.sceneReviewIndex[NEW]).toMatchObject({
			notePath: NEW,
			noteTitle: "42 Escaping Earth",
			pendingCount: 37,
			status: "in_progress",
		});
		expect(data.sweepRegistry.b1).toMatchObject({
			importedNotePaths: [NEW, "Book/other.md"],
			currentNotePath: NEW,
			sceneOrder: [NEW, "Book/other.md"],
			editorialRevisionUpdatedNotePaths: [NEW],
			updatedAt: 1,
		});
	});

	it("is a no-op for an untracked path", async () => {
		const { service, persistCalls } = makeService();
		loadTracked(service);
		expect(await service.renameNotePath("Book/untracked.md", "Book/renamed.md")).toBe(false);
		expect(persistCalls()).toBe(0);
	});

	it("lets a record already living at the new path win", async () => {
		const { service } = makeService();
		loadTracked(service);
		const data = service.buildPluginData([]);
		service.load({
			...data,
			sceneReviewIndex: {
				...data.sceneReviewIndex,
				[NEW]: { ...data.sceneReviewIndex[OLD]!, notePath: NEW, noteTitle: "42 Escaping Earth", pendingCount: 5 },
			},
		});
		expect(await service.renameNotePath(OLD, NEW)).toBe(true);
		const after = service.buildPluginData([]);
		expect(after.sceneReviewIndex[OLD]).toBeUndefined();
		expect(after.sceneReviewIndex[NEW]?.pendingCount).toBe(5);
	});
});

// ── manual removal: the author deletes blocks or notes by hand ───────────

describe("invariant: hand-removed blocks and deleted notes reconcile on the next scan", () => {
	// The shared makeApp freezes its file texts, so this harness keeps them in a
	// map the test can edit between scans — that is the whole point here.
	function mutableApp(texts: Map<string, string>) {
		const tfile = (path: string): TFile => {
			const tf = new TFile();
			tf.path = path;
			tf.basename = path.replace(/\.md$/, "");
			tf.extension = "md";
			tf.stat = { ctime: FIXED_NOW, mtime: FIXED_NOW, size: 1 };
			return tf;
		};
		return {
			vault: {
				configDir: ".obsidian",
				adapter: { exists: async () => false, read: async () => "" },
				getMarkdownFiles: () => [...texts.keys()].map(tfile),
				getAbstractFileByPath: (path: string) => (texts.has(path) ? tfile(path) : null),
				cachedRead: async (file: TFile) => texts.get(file.path) ?? "",
			},
			metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
			workspace: { getLeavesOfType: () => [] },
		} as unknown as ConstructorParameters<typeof ReviewRegistryService>[0];
	}
	const batch = (batchId: string, total: number): ReviewImportBatch =>
		({ batchId, contentHash: `hash-${batchId}`, createdAt: FIXED_NOW, summary: { totalSuggestions: total }, results: [] }) as unknown as ReviewImportBatch;
	const group = (filePath: string): ReviewImportNoteGroup => ({
		filePath, fileName: filePath, suggestions: [], memos: [],
		exactCount: 0, declaredCount: 0, inferredCount: 0, exactInferredCount: 0, advisoryCount: 0, unresolvedCount: 0, mismatchCount: 0, isReady: true,
	});

	it("reads the notes again when a newer scan overtakes the first", async () => {
		const texts = new Map([["1.md", `Prose.\n\n${reviewNote("a")}\n`]]);
		const items = [suggestion("r1", "accepted")];
		const app = mutableApp(texts);
		const { service } = makeService({ app, engine: makeEngine({ "1.md": items }) });
		await service.recordImportedBatch(batch("a", 1), [group("1.md")], "in_progress", "1.md");
		await service.syncSceneInventory();
		expect(service.getSweepRegistryEntry("a")?.status).toBe("completed");

		items[0]!.status = "pending";
		// The newer scan starts while the first reads the note, and is still reading when the first gives up.
		let finishNewer!: () => void;
		let newer: Promise<void> | undefined;
		let reads = 0;
		app.vault.cachedRead = async (file: TFile) => {
			reads += 1;
			if (reads === 1) newer = service.syncSceneInventory();
			else if (reads === 2) await new Promise<void>((resolve) => { finishNewer = resolve; });
			return texts.get(file.path)!;
		};
		await service.rereadSceneInventory();
		expect(service.getSweepRegistryEntry("a")?.status).toBe("in_progress");
		finishNewer();
		await newer;
	});

	it("shares one reading between two callers, and reads again for the one who joined partway", async () => {
		const texts = new Map([["1.md", `Prose.\n\n${reviewNote("a")}\n`]]);
		const items = [suggestion("r1", "accepted")];
		const app = mutableApp(texts);
		const { service } = makeService({ app, engine: makeEngine({ "1.md": items }) });
		await service.recordImportedBatch(batch("a", 1), [group("1.md")], "in_progress", "1.md");
		await service.syncSceneInventory();

		let second: Promise<void> | undefined;
		let reads = 0;
		app.vault.cachedRead = async (file: TFile) => {
			reads += 1;
			if (reads > 20) throw new Error("The two readings keep overtaking each other.");
			const text = texts.get(file.path)!;
			// The second caller asks after the first has already read the note.
			if (reads === 1) queueMicrotask(() => { items[0]!.status = "pending"; second = service.rereadSceneInventory(); });
			return text;
		};
		const first = service.rereadSceneInventory();
		await first;
		await second;
		expect(second).toBe(first);
		expect(reads).toBe(2);
		expect(service.getSweepRegistryEntry("a")?.status).toBe("in_progress");
	});

	it("finishes both of two readings started together, and can read again after them", async () => {
		const texts = new Map([["1.md", `Prose.\n\n${reviewNote("a")}\n`]]);
		const app = mutableApp(texts);
		const { service } = makeService({ app, engine: makeEngine({ "1.md": [suggestion("r1", "accepted")] }) });
		await service.recordImportedBatch(batch("a", 1), [group("1.md")], "in_progress", "1.md");
		let reads = 0;
		app.vault.cachedRead = async (file: TFile) => {
			reads += 1;
			if (reads > 20) throw new Error("The two readings keep overtaking each other.");
			return texts.get(file.path)!;
		};
		await Promise.all([service.rereadSceneInventory(), service.rereadSceneInventory()]);
		texts.set("1.md", "Prose.\n");
		await service.rereadSceneInventory();
		expect(service.getSweepRegistryEntry("a")?.status).toBe("cleaned");
	});

	it("reads a tracked scene outside the current target too", async () => {
		const texts = new Map([["1.md", `Prose.\n\n${reviewNote("a")}\n`], ["2.md", "Prose.\n"]]);
		const items = [suggestion("r1", "accepted")];
		const app = mutableApp(texts);
		const { service } = makeService({ app, engine: makeEngine({ "1.md": items }) });
		await service.recordImportedBatch(batch("a", 1), [group("1.md")], "in_progress", "1.md");
		await service.syncSceneInventory();
		const listed = app.vault.getMarkdownFiles.bind(app.vault);
		app.vault.getMarkdownFiles = () => listed().filter((file) => file.path !== "1.md");
		items[0]!.status = "pending";
		await service.rereadSceneInventory();
		expect(service.getSceneReviewRecords()).toMatchObject([{ notePath: "1.md", status: "in_progress" }]);
		expect(service.getSweepRegistryEntry("a")?.status).toBe("in_progress");
	});

	async function excluding(paths: string[], excludedFolders: string[]) {
		const texts = new Map(paths.map((path) => [path, `Prose.\n\n${reviewNote("a")}\n`]));
		const properties = new Map<string, Record<string, unknown>>();
		const app = mutableApp(texts);
		app.metadataCache.getFileCache = (file: TFile) => ({ frontmatter: properties.get(file.path) ?? {} });
		const { service } = makeService({ app, engine: makeEngine(Object.fromEntries(paths.map((path) => [path, [suggestion("r1", "pending")]]))) });
		service.setManuscriptTarget(createManuscriptTarget("vault"));
		await service.recordImportedBatch(batch("a", paths.length), paths.map(group), "in_progress", paths[0]!);
		await service.rereadSceneInventory();
		const exclude = async (folders: string[]) => {
			service.setManuscriptTarget({ ...createManuscriptTarget("vault"), excludedFolders: folders });
			await service.refreshActiveBookScope();
		};
		await exclude(excludedFolders);
		return { app, texts, properties, service, exclude };
	}

	it("never opens a tracked note the author has left out of the manuscript, and keeps its record", async () => {
		const { app, texts, service } = await excluding(["Book/1.md", "Private/2.md"], ["Private"]);
		texts.set("Private/2.md", "Something private.");
		const before = service.getSceneReviewRecords().find(({ notePath }) => notePath === "Private/2.md");
		const read = vi.spyOn(app.vault, "cachedRead");
		await service.rereadSceneInventory();
		expect(read.mock.calls.map(([file]) => file.path)).toEqual(["Book/1.md"]);
		expect(service.getSceneReviewRecords().find(({ notePath }) => notePath === "Private/2.md")).toEqual(before);
	});

	it("adds permanent IDs to tracked notes only: never to an excluded, cut or cleaned one", async () => {
		const { app, texts, properties, service, exclude } = await excluding(["Book/1.md", "Book/3.md", "Book/4.md", "Book/5.md", "Book/6.md", "Private/2.md", "Other/7.md"], ["Private"]);
		properties.set("Book/3.md", { Class: "Cut" });
		texts.set("Book/4.md", "Cleaned.");
		await service.syncSceneInventory();
		const written: string[] = [];
		app.fileManager = { processFrontMatter: async (file: TFile, change: (properties: Record<string, unknown>) => void) => {
			// Both arrive after the note was checked, just before the write.
			const now: Record<string, unknown> = file.path === "Book/5.md" ? { Class: "Cut" } : {};
			if (file.path === "Book/6.md") await exclude(["Private", "Book/6.md"]);
			change(now);
			if (now.editorial_id) written.push(file.path);
		} } as unknown as typeof app.fileManager;
		expect(service.getTrackingIdentitySummary().missingCount).toBe(4);
		expect(await service.injectStableNoteIds()).toBe(2);
		expect(written.sort()).toEqual(["Book/1.md", "Other/7.md"]);
	});

	describe("the revision count in a scene's properties", () => {
		const MINE = "Check the interview before publication", DATE = "2026-04-29T01:14:49.000Z";

		async function finish(properties: Record<string, unknown>, other: "stays" | "deleted" | "deleted before the pass was opened") {
			const written = vi.fn();
			const texts = new Map(["Book/1.md", "Book/2.md"].map((path) => [path, `Prose.\n\n${reviewNote("a")}\n`]));
			const app = mutableApp(texts);
			app.metadataCache = { getFileCache: () => ({ frontmatter: { Class: "Scene" } }) } as unknown as typeof app.metadataCache;
			app.fileManager = { processFrontMatter: async (_: TFile, change: (now: Record<string, unknown>) => void) => { written(); change(properties); } } as unknown as typeof app.fileManager;
			app.workspace = { getLeavesOfType: () => [] } as unknown as typeof app.workspace;
			const done = () => [suggestion("r1", "rejected", { source: { blockIndex: 0, entryIndex: 0, batchId: "a" } })];
			const { service } = makeService({ app, engine: makeEngine({ "Book/1.md": done(), "Book/2.md": done() }) });
			service.setBookFolderOverride("Book");
			await service.recordImportedBatch(batch("a", 2), [group("Book/1.md"), group("Book/2.md")], "in_progress", "Book/1.md");
			await service.syncSceneInventory();
			if (other !== "stays") texts.delete("Book/1.md");
			const store = new ReviewStore(), notify = vi.fn(), exists = (path: string) => texts.has(path);
			const workflow = new ReviewWorkflowService(store, service, {
				noteExists: exists, isReviewTargetPath: exists, notify, clearReviewSelection: async () => {}, enterCompletedSweepAudit: async () => {},
				openNoteForReview: async () => {}, recordCompletedSceneRevision: (path, id) => service.incrementSceneEditorialRevision(path, id),
			});
			if (other === "deleted before the pass was opened") await workflow.openExistingSweep(service.getSweepRegistryEntry("a")!);
			else store.setGuidedSweep({ batchId: "a", currentNoteIndex: 1, notePaths: ["Book/1.md", "Book/2.md"], startedAt: 1 });
			await workflow.finishGuidedSweep();
			return { properties, notify, written };
		}

		// Obsidian writes every property again, and drops comments the author typed there.
		it.each(["deleted", "deleted before the pass was opened"] as const)("writes no properties for a pass with a scene that was %s", async (other) => {
			const { properties, notify, written } = await finish({ editorial: MINE }, other);
			expect(notify.mock.calls).toEqual([["Pass complete."]]);
			expect(written).not.toHaveBeenCalled();
			expect(properties).toEqual({ editorial: MINE });
		});

		it.each([
			{ editorial: MINE }, { editorial: [MINE] }, { editorial: { note: MINE }, Editorialist: { revision: 2 } },
			{ editorial: { revision: 4, revision_updated: [MINE] } }, { editorial: { revision: 4, revision_updated: MINE } },
			{ editorial: { revision: MINE, revision_updated: DATE } }, { editorial: { revision: 4, note: MINE } },
		])("keeps the author's own editorial property: %j", async (own) => {
			const { properties } = await finish(structuredClone(own), "stays");
			expect(properties.editorial).toEqual(own.editorial);
			expect(properties.Editorialist).toMatchObject({ revision: "Editorialist" in own ? 3 : 1 });
		});

		it.each([
			MINE, [MINE], { revision: MINE }, { revision: [MINE], revision_updated: DATE }, { revision: 2, revision_updated: MINE },
			{ revision: 2, revision_updated: [MINE] }, { revision_updated: { note: MINE } }, { revision: 2.5 },
		])("changes nothing where the author typed in the place of the count: %j", async (own) => {
			const { properties, notify } = await finish({ Editorialist: structuredClone(own) }, "stays");
			expect(properties).toEqual({ Editorialist: own });
			expect(notify.mock.calls).toEqual([["Pass complete."]]);
		});

		it.each([
			[{ editorial: { revision: 4, revision_updated: DATE } }, { Editorialist: { revision: 5 } }],
			[{ editorial: { revision: 4, revision_updated: DATE, note: MINE } }, { Editorialist: { revision: 5, note: MINE } }],
			[{ editorial: { revision: 4, revision_updated: DATE }, Editorialist: { revision: 6, revision_updated: DATE, note: MINE } }, { Editorialist: { revision: 7, note: MINE } }],
			[{ Editorialist: { revision: null, note: MINE } }, { Editorialist: { revision: 1, note: MINE } }],
		])("raises the count, and moves that of an older version: %j", async (older, now) => {
			const { properties, notify } = await finish(structuredClone(older), "stays");
			expect(properties).toMatchObject(now);
			expect(properties).not.toHaveProperty("editorial");
			expect(notify).toHaveBeenCalledWith("Pass complete.");
		});
	});

	it("keeps a cleared pass's full counts when a scene it shares with an open pass is read again", async () => {
		const from = (batchId: string, blockIndex: number) => ({ source: { blockIndex, entryIndex: 0, batchId } });
		const shared = [suggestion("r1", "accepted", from("a", 0)), suggestion("r2", "pending", from("b", 1))];
		const other = [suggestion("r1", "rejected", from("a", 0))];
		const texts = new Map([
			["1.md", `Prose.\n\n${reviewNote("a")}\n\n${reviewNote("b")}\n`],
			["2.md", `Prose.\n\n${reviewNote("a")}\n`],
		]);
		const app = mutableApp(texts);
		const { service } = makeService({ app, engine: makeEngine({ "1.md": shared, "2.md": other }) });
		await service.recordImportedBatch(batch("a", 2), [group("1.md"), group("2.md")], "in_progress", "1.md");
		await service.recordImportedBatch(batch("b", 1), [group("1.md")], "in_progress", "1.md");
		await service.syncReviewerSignalsForSession(session("1.md", shared), { persist: false });
		await service.syncReviewerSignalsForSession(session("2.md", other), { persist: false });
		await service.syncSceneInventory();
		expect(service.getSweepRegistryEntry("a")?.status).toBe("completed");

		Object.assign(app.vault, {
			read: async (file: TFile) => texts.get(file.path)!,
			process: async (file: TFile, change: (text: string) => string) => { texts.set(file.path, change(texts.get(file.path)!)); },
		});
		await endReviewRound({
			app, getNoteContextByPath: () => null, getScopeFolder: () => null,
			getEntry: (id) => service.getSweepRegistryEntry(id),
			getDecisionStats: (id) => service.getBatchDecisionStats(id),
			updateEntry: (id, updates) => service.updateSweepRegistry(id, updates, { persist: false }),
			sync: () => service.syncSceneInventory(), clearNavigation: () => {},
		}, ["a"], null);
		expect(service.getSweepRegistryEntry("a")?.status).toBe("cleaned");

		await service.syncReviewerSignalsForSession(session("1.md", [shared[1]!]), { persist: false });
		expect(service.getBatchDecisionStats("a")).toEqual({ accepted: 1, rejected: 1, rewritten: 0, deferred: 0 });
	});

	it("keeps the full counts of a pass cleaned one scene at a time", async () => {
		const first = [suggestion("r1", "accepted")], second = [suggestion("r1", "rejected")];
		const texts = new Map([["1.md", `Prose.\n\n${reviewNote("a")}\n`], ["2.md", `Prose.\n\n${reviewNote("a")}\n`]]);
		const { service } = makeService({ app: mutableApp(texts), engine: makeEngine({ "1.md": first, "2.md": second }) });
		await service.recordImportedBatch(batch("a", 2), [group("1.md"), group("2.md")], "in_progress", "1.md");
		await service.syncReviewerSignalsForSession(session("1.md", first), { persist: false, sessionId: "a" });
		await service.syncReviewerSignalsForSession(session("2.md", second), { persist: false, sessionId: "a" });
		await service.syncSceneInventory();
		for (const path of ["1.md", "2.md"]) {
			texts.set(path, "Prose.\n");
			await service.syncSceneInventory();
		}
		expect(service.getSweepRegistryEntry("a")).toMatchObject({ status: "cleaned", acceptedCount: 1, rejectedCount: 1 });
		expect(service.getBatchDecisionStats("a")).toEqual({ accepted: 1, rejected: 1, rewritten: 0, deferred: 0 });
	});

	it("keeps a cleaned scene's counts when that scene is read again for another pass", async () => {
		const from = (batchId: string, blockIndex: number) => ({ source: { blockIndex, entryIndex: 0, batchId } });
		const shared = [suggestion("r1", "accepted", from("a", 0)), suggestion("r2", "pending", from("b", 1))];
		const other = [suggestion("r1", "rejected", from("a", 0))];
		const suggestions: Record<string, ReviewSuggestion[]> = { "1.md": shared, "2.md": other };
		const texts = new Map([
			["1.md", `Prose.\n\n${reviewNote("a")}\n\n${reviewNote("b")}\n`],
			["2.md", `Prose.\n\n${reviewNote("a")}\n`],
		]);
		const { service } = makeService({ app: mutableApp(texts), engine: makeEngine(suggestions) });
		await service.recordImportedBatch(batch("a", 2), [group("1.md"), group("2.md")], "in_progress", "1.md");
		await service.recordImportedBatch(batch("b", 1), [group("1.md")], "in_progress", "1.md");
		await service.syncReviewerSignalsForSession(session("1.md", shared), { persist: false });
		await service.syncReviewerSignalsForSession(session("2.md", other), { persist: false });
		await service.syncSceneInventory();

		// Pass a is cleaned from scene 1, and the open scene is read again with pass b only.
		texts.set("1.md", `Prose.\n\n${reviewNote("b")}\n`);
		suggestions["1.md"] = [shared[1]!];
		await service.syncReviewerSignalsForSession(session("1.md", [shared[1]!]), { persist: false });
		await service.syncSceneInventoryForSession(session("1.md", [shared[1]!]));
		const open = service.getSweepRegistryEntry("a")!;
		expect(open).toMatchObject({ status: "completed", importedNotePaths: ["2.md"], acceptedCount: 1, rejectedCount: 1 });
		expect(service.getBatchDecisionStats("a")).toEqual({ accepted: 1, rejected: 1, rewritten: 0, deferred: 0 });
		expect(isBatchReadyToClean(open, service.getBatchDecisionStats("a"))).toBe(true);

		texts.set("2.md", "Prose.\n");
		await service.syncReviewerSignalsForSession(session("2.md", []), { persist: false });
		await service.syncSceneInventory();
		expect(service.getSweepRegistryEntry("a")?.status).toBe("cleaned");
		expect(service.getBatchDecisionStats("a")).toEqual({ accepted: 1, rejected: 1, rewritten: 0, deferred: 0 });
	});

	it("keeps exact decisions when one scene's feedback moved while another was cleaned", async () => {
		const first = [suggestion("r1", "accepted")], second = [suggestion("r1", "rejected")];
		const texts = new Map([["1.md", `Prose.\n\n${reviewNote("a")}\n`], ["2.md", `Prose.\n\n${reviewNote("a")}\n`], ["3.md", "Prose.\n"]]);
		const { service } = makeService({ app: mutableApp(texts), engine: makeEngine({ "1.md": first, "2.md": second, "3.md": first }) });
		await service.recordImportedBatch(batch("a", 2), [group("1.md"), group("2.md")], "in_progress", "1.md");
		await service.syncReviewerSignalsForSession(session("1.md", first), { persist: false, sessionId: "a" });
		await service.syncReviewerSignalsForSession(session("2.md", second), { persist: false, sessionId: "a" });
		await service.syncSceneInventory();
		texts.set("3.md", texts.get("1.md")!);
		texts.set("1.md", "Prose.\n");
		texts.set("2.md", "Prose.\n");
		await service.syncSceneInventory();
		expect(service.getBatchDecisionStats("a")).toEqual({ accepted: 1, rejected: 1, rewritten: 0, deferred: 0 });
	});

	it("a block deleted by hand retires the scene, cleans the sweep with frozen counts, and hides Clean", async () => {
		const texts = new Map([["A.md", `Prose.\n\n${reviewNote("b1")}\n`]]);
		const { service, persistCalls } = makeService({
			app: mutableApp(texts),
			engine: makeEngine({ "A.md": [suggestion("r1", "accepted"), suggestion("r1", "pending")] }),
		});
		await service.recordImportedBatch(batch("b1", 2), [group("A.md")], "in_progress", "A.md");
		expect(service.getSweepRegistryEntry("b1")?.status).toBe("in_progress");
		expect(service.getSweepRegistryEntry("b1")?.acceptedCount).toBe(1);

		texts.set("A.md", "Prose.\n");
		const persistsBefore = persistCalls();
		await service.syncSceneInventory();

		const record = service.getSceneReviewRecords().find((entry) => entry.notePath === "A.md");
		expect(record?.status).toBe("cleaned");
		expect(record?.batchCount).toBe(0);
		expect(record?.pendingCount).toBe(0);
		const entry = service.getSweepRegistryEntry("b1");
		expect(entry?.status).toBe("cleaned");
		expect(entry?.importedNotePaths).toEqual([]);
		expect(entry?.sceneOrder).toEqual(["A.md"]);
		expect(entry?.acceptedCount).toBe(1);
		expect(entry?.cleanedAt).toBe(FIXED_NOW);
		expect(persistCalls()).toBeGreaterThan(persistsBefore);
		expect(isBatchReadyToClean(entry!, service.getBatchDecisionStats("b1"))).toBe(false);
		expect(service.isSweepRegistryComplete("b1")).toBe(true);
		expect(service.findDuplicateSweep(batch("b1", 2))?.status).toBe("cleaned");
		expect((await service.resetBatchHistory("b1")).removedSweep).toBe(true);
	});

	it.each(["one", "all"])("refuses a stale %s reset if the source changes during the read", async mode => {
		const app = mutableApp(new Map([["A.md", reviewNote("word")]]));
		const { service } = makeService({ app, engine: makeEngine({ "A.md": [suggestion("r1", "pending")] }) });
		await service.recordImportedBatch(batch("word", 1), [group("A.md")], "in_progress", "A.md");
		await service.updateSweepRegistry("word", { wordSource: { path: "Ed.docx", editor: "Ed" } });
		vi.spyOn(app.vault, "cachedRead").mockImplementationOnce(async () => {
			await service.updateSweepRegistry("word", { responseSavedAt: 99 }, { persist: false });
			return reviewNote("word");
		});
		await expect(mode === "one" ? service.resetBatchHistory("word") : service.resetAllRevisionHistory())
			.rejects.toThrow(/changed/);
		expect(service.getSweepRegistryEntry("word")?.responseSavedAt).toBe(99);
	});

	it.each(["word-comment::word::7", "comment::word::question", "A.md::reply::word::edit", ""])(
		"retains a live Word pass across resets but forgets cleaned passes (%s)", async key => {
		const texts = new Map([["A.md", reviewNote("word")]]);
		const { service } = makeService({
			app: mutableApp(texts),
			engine: makeEngine({ "A.md": [suggestion("r1", "pending")] }),
		});
		await service.recordImportedBatch(batch("word", 1), [group("A.md")], "in_progress", "A.md");
		const wordMemoLinks = [{ path: "A.md", ids: ["7"], fingerprints: ["1:55"] }];
		const wordSource = { path: "Ed.docx", editor: "Ed" };
		await service.updateSweepRegistry("word", { wordMemoLinks, wordSource, responseSavedAt: 5 });
		if (key) service.setEditorReply(key, "Keep this.");
		await service.resetBatchHistory("word");
		// A second reset can occur while another book is active.
		await service.updateSweepRegistry("word", { importedNotePaths: [], status: "cleaned" });
		await service.resetAllRevisionHistory();
		const entry = service.getSweepRegistryEntry("word");
		expect(entry).toMatchObject({ wordMemoLinks, wordSource });
		expect(entry?.responseSavedAt).toBeUndefined();
		if (key) expect(service.getEditorReplies()[key]).toBe("Keep this.");
		texts.set("A.md", "Only prose.");
		await service.resetBatchHistory("word");
		expect(service.getSweepRegistryEntry("word")).toBeNull();
	});

	it("a deleted note drops its record and cleans the sweep, but an empty listing never wipes the index", async () => {
		const texts = new Map([["B.md", `Prose.\n\n${reviewNote("b2")}\n`], ["Other.md", "Nothing here.\n"]]);
		const { service } = makeService({
			app: mutableApp(texts),
			engine: makeEngine({ "B.md": [suggestion("r1", "pending")] }),
		});
		await service.recordImportedBatch(batch("b2", 1), [group("B.md")], "in_progress", "B.md");

		texts.delete("B.md");
		await service.syncSceneInventory();
		expect(service.getSceneReviewRecords().map((entry) => entry.notePath)).toEqual([]);
		expect(service.getSweepRegistryEntry("b2")?.status).toBe("cleaned");
		expect(service.getSweepRegistryEntry("b2")?.sceneOrder).toEqual(["B.md"]);

		// Re-create it, then make the vault listing empty: the record must survive.
		texts.set("B.md", `Prose.\n\n${reviewNote("b2")}\n`);
		await service.syncSceneInventory();
		expect(service.getSceneReviewRecords().map((entry) => entry.notePath)).toEqual(["B.md"]);
		texts.clear();
		await service.syncSceneInventory();
		expect(service.getSceneReviewRecords().map((entry) => entry.notePath)).toEqual(["B.md"]);
	});
});


describe("mixed-batch inventory accounting", () => {
	const notePath = "BookA/shared.md";
	function mixedFixture() {
		const suggestions = [
			suggestion("r1", "accepted", { source: { blockIndex: 0, entryIndex: 0, batchId: "older" } }),
			suggestion("r1", "rejected", { source: { blockIndex: 0, entryIndex: 1, batchId: "older" } }),
			suggestion("r2", "pending", { source: { blockIndex: 1, entryIndex: 0, batchId: "newer" } }),
		];
		const options = {
			app: makeApp([{ path: notePath, text: `${reviewNote("older")}\n\n${reviewNote("newer")}` }]),
			engine: makeEngine({ [notePath]: suggestions }),
		};
		return { ...makeService(options), options, suggestions };
	}

	it("recovers only each batch's suggestions, decisions and completion state", async () => {
		const { service, persistCalls } = mixedFixture();
		await service.syncSceneInventory();
		expect(service.getSweepRegistryEntry("older")).toMatchObject({ totalSuggestions: 2, acceptedCount: 1, rejectedCount: 1, status: "completed" });
		expect(service.getSweepRegistryEntry("newer")).toMatchObject({ totalSuggestions: 1, acceptedCount: 0, rejectedCount: 0, status: "in_progress" });
		expect(service.isSweepRegistryComplete("older")).toBe(true);
		expect(service.isSweepRegistryComplete("newer")).toBe(false);
		expect(service.getSceneReviewRecords()[0]).toMatchObject({ pendingCount: 1, acceptedCount: 1, rejectedCount: 1, status: "in_progress" });
		expect(isBatchReadyToClean(service.getSweepRegistryEntry("older")!, service.getBatchDecisionStats("older"))).toBe(true);
		const calls = persistCalls();
		await service.syncSceneInventory();
		expect(persistCalls()).toBe(calls);
	});

	it("repairs previously inflated recovered totals and preserves exact completion after reload", async () => {
		const { service, options } = mixedFixture();
		await service.syncSceneInventory();
		const saved = service.buildPluginData([]);
		for (const entry of Object.values(saved.sweepRegistry)) {
			entry.totalSuggestions = 3;
			entry.acceptedCount = 1;
			entry.rejectedCount = 1;
			entry.status = "in_progress";
		}
		const reloaded = makeService(options).service;
		reloaded.load(saved);
		await reloaded.syncSceneInventory();
		expect(reloaded.getSweepRegistryEntry("older")).toMatchObject({ totalSuggestions: 2, status: "completed" });
		expect(reloaded.getSweepRegistryEntry("newer")).toMatchObject({ totalSuggestions: 1, acceptedCount: 0, rejectedCount: 0, status: "in_progress" });
		const loadedAgain = makeService(options).service;
		loadedAgain.load(JSON.parse(JSON.stringify(reloaded.buildPluginData([]))));
		expect(loadedAgain.isSweepRegistryComplete("older")).toBe(true);
		expect(loadedAgain.isSweepRegistryComplete("newer")).toBe(false);
	});

	it("session updates complete only their own batch and can reopen a finished batch", async () => {
		const { service, suggestions } = mixedFixture();
		await service.syncSceneInventory();
		suggestions[2]!.status = "accepted";
		await service.syncSceneInventoryForSession(session(notePath, suggestions));
		expect(service.getSweepRegistryEntry("older")).toMatchObject({ acceptedCount: 1, rejectedCount: 1, status: "completed" });
		expect(service.getSweepRegistryEntry("newer")).toMatchObject({ acceptedCount: 1, rejectedCount: 0, status: "completed" });
		suggestions[0]!.status = "deferred";
		await service.syncSceneInventoryForSession(session(notePath, suggestions));
		expect(service.getSweepRegistryEntry("older")).toMatchObject({ acceptedCount: 0, rejectedCount: 1, deferredCount: 1, status: "in_progress" });
		expect(service.getSweepRegistryEntry("newer")).toMatchObject({ acceptedCount: 1, deferredCount: 0, status: "completed" });
	});
});

describe("ended-round statistics", () => {
	it("keeps final counts while obsolete scene signals disappear and after reload", async () => {
		const { service } = makeService();
		await service.syncReviewerSignalsForSession(session("n.md", [suggestion("r1", "accepted")]), { persist: false, sessionId: "b1" });
		service.load({ ...service.buildPluginData([]), sweepRegistry: { b1: { status: "ended_early", endedAt: FIXED_NOW, acceptedCount: 4, rejectedCount: 1, rewrittenCount: 1, deferredCount: 2 } } });
		const expected = { accepted: 4, rejected: 1, rewritten: 1, deferred: 2 };
		expect(service.getBatchDecisionStats("b1")).toEqual(expected);
		await service.syncReviewerSignalsForSession(session("n.md", []), { persist: false });
		expect(service.getBatchDecisionStats("b1")).toEqual(expected);
		const reloaded = makeService();
		reloaded.service.load(service.buildPluginData([]));
		expect(reloaded.service.getBatchDecisionStats("b1")).toEqual(expected);
		expect(reloaded.service.getReviewActivitySummary()).toMatchObject({ inProgressSweeps: 0, completedSweeps: 0 });
	});
});

// Planning must survive unrelated review saves and never mutate source decisions.
describe("revision plan persistence", () => {
	it("preserves project sources across renames without rewriting historical evidence", async () => {
		const { service } = makeService(); let id = 0;
		const project = createEditorialProject("Test Editor", "2026-11-30", () => `project-${++id}`);
		project.materials.push({ id: "m", title: "Overview", kind: "document", required: false, source: "Workshop/Overview.md", exportPath: "", milestoneId: null, requirements: [], approvedDigest: null, check: null, uploads: [] });
		project.records.push({ id: "r", day: "2026-10-11", kind: "sent", description: "Sent", filenames: "Overview.md", referencePath: "Workshop/Overview.md", archive: { copy: "Editorialist/Engagement history/Overview.md", digest: "a".repeat(64) } });
		project.materials[0]!.frozenSources = [{ path: "Workshop/Overview.md", digest: "a".repeat(64), copy: "Editorialist/Submissions/Overview.md" }];
		await service.setRevisionPlan("book", { ...service.getRevisionPlan("book"), project });
		await service.renameNotePath("Workshop/Overview.md", "Workshop/Series.md");
		const material = service.getRevisionPlan("book").project!.materials[0]!;
		expect(material.source).toBe("Workshop/Series.md"); expect(service.getRevisionPlan("book").project!.records[0]!.referencePath).toBe("Workshop/Series.md"); expect(service.getRevisionPlan("book").project!.records[0]!.archive?.copy).toBe("Editorialist/Engagement history/Overview.md"); expect(material.frozenSources![0]!.path).toBe("Workshop/Overview.md");
		const restored = makeService().service; restored.load(service.buildPluginData([])); expect(restored.getRevisionPlan("book").project).toEqual(service.getRevisionPlan("book").project); expect(restored.getRevisionPlan("other-book").project).toBeUndefined();
	});
	it("rolls back engagement changes when persistence fails", async () => {
		const service = new ReviewRegistryService(makeApp([]), makeEngine({}), new ContributorDirectory(), async () => { throw new Error("disk full"); }, () => null);
		let id = 0; const project = createEditorialProject("Test Editor", "2026-11-30", () => `project-${++id}`);
		await expect(service.setRevisionPlan("book", { ...service.getRevisionPlan("book"), project })).rejects.toThrow("disk full"); expect(service.getRevisionPlan("book").project).toBeUndefined();
	});
	it("round-trips ordering, follows a note rename, and returns detached snapshots", async () => {
		const { service } = makeService();
		const plan = service.getRevisionPlan("book");
		plan.entries.push({ id: "stable", source: { kind: "pending", path: "Book/A.md", locator: "Rewrite ending" }, title: "Ending", lowMinutes: 30, highMinutes: 90, day: "2026-09-25", required: true, done: false, afterId: null });
		await service.setRevisionPlan("book", plan);
		plan.entries[0]!.day = null;
		expect(service.getRevisionPlan("book").entries[0]!.day).toBe("2026-09-25");
		await service.renameNotePath("Book/A.md", "Book/Renamed.md");
		const saved = service.buildPluginData([]);
		const restored = makeService().service;
		restored.load(saved);
		expect(restored.getRevisionPlan("book").entries[0]).toMatchObject({ id: "stable", day: "2026-09-25", source: { path: "Book/Renamed.md" } });
		expect(saved.reviewDecisionIndex).toEqual({});
	});
	it("rolls back a failed plan save instead of reporting unsaved changes as persisted", async () => {
		const service = new ReviewRegistryService(makeApp([]), makeEngine({}), new ContributorDirectory(), async () => { throw new Error("disk full"); }, () => null);
		const plan = service.getRevisionPlan("book");
		plan.deadline = "2026-09-25";
		await expect(service.setRevisionPlan("book", plan)).rejects.toThrow("disk full");
		expect(service.getRevisionPlan("book").deadline).toBe(null);
	});
});

describe("revision plan edits that share one write", () => {
	function sharedWrites() {
		const writes: { resolve: () => void; reject: (error: Error) => void }[] = [];
		const service: ReviewRegistryService = new ReviewRegistryService(makeApp([]), makeEngine({}), new ContributorDirectory(), () => service.write([], () => new Promise<void>((resolve, reject) => { writes.push({ resolve, reject }); })), () => null);
		const edit = (change: { deadline?: string; cushionDays?: number }) => service.setRevisionPlan("book", { ...service.getRevisionPlan("book"), ...change });
		return { service, writes, edit };
	}
	it("rolls all of them back when the write fails", async () => {
		const { service, writes, edit } = sharedWrites();
		const saved = edit({ deadline: "2026-09-25" });
		writes[0]!.resolve(); await saved;
		const edits = Promise.allSettled([edit({ deadline: "2026-10-01" }), edit({ cushionDays: 3 })]);
		for (const write of writes.slice(1)) write.reject(new Error("disk full"));
		expect((await edits).map((item) => item.status)).toEqual(["rejected", "rejected"]);
		expect(service.getRevisionPlan("book")).toMatchObject({ deadline: "2026-09-25", cushionDays: 14 });
	});
	it("keeps the edit that was saved when only the next write fails", async () => {
		const { service, writes, edit } = sharedWrites();
		const first = edit({ deadline: "2026-10-01" }), second = edit({ cushionDays: 3 });
		writes[0]!.resolve(); await first;
		writes[1]!.reject(new Error("disk full")); await expect(second).rejects.toThrow("disk full");
		expect(service.getRevisionPlan("book")).toMatchObject({ deadline: "2026-10-01", cushionDays: 14 });
	});
	it("keeps an edit that an earlier edit's write already saved", async () => {
		vi.useFakeTimers();
		try {
			const writes: { deadline: string | null; resolve: () => void; reject: (error: Error) => void }[] = [];
			const saver = new DebouncedSaver(() => service.write([], (data) => new Promise<void>((resolve, reject) => { writes.push({ deadline: data.revisionPlans?.books.book?.deadline ?? null, resolve, reject }); })), 300);
			const service: ReviewRegistryService = new ReviewRegistryService(makeApp([]), makeEngine({}), new ContributorDirectory(), () => saver.request(), () => null);
			const edit = (change: { deadline?: string; cushionDays?: number }) => service.setRevisionPlan("book", { ...service.getRevisionPlan("book"), ...change });
			const edits = [edit({ cushionDays: 3 })];
			await vi.advanceTimersByTimeAsync(300);
			edits.push(edit({ cushionDays: 4 }));
			await vi.advanceTimersByTimeAsync(300);
			edits.push(edit({ deadline: "2026-10-01" }));
			const settled = Promise.allSettled(edits);
			await vi.advanceTimersByTimeAsync(300);
			writes[0]!.resolve();
			await vi.advanceTimersByTimeAsync(0);
			// The second write waited for the first, so it holds the third edit too.
			expect(writes[1]!.deadline).toBe("2026-10-01");
			writes[1]!.resolve();
			await vi.advanceTimersByTimeAsync(0);
			writes[2]!.reject(new Error("disk full"));
			expect((await settled).map((item) => item.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
			expect(service.getRevisionPlan("book")).toMatchObject({ deadline: "2026-10-01", cushionDays: 4 });
		} finally { vi.useRealTimers(); }
	});
	it("never returns to plans that a restored backup replaced", async () => {
		const { service, writes, edit } = sharedWrites();
		const before = edit({ deadline: "2026-10-01" });
		service.load(null);
		writes[0]!.resolve(); await before;
		const after = edit({ cushionDays: 3 });
		writes[1]!.reject(new Error("disk full")); await expect(after).rejects.toThrow("disk full");
		expect(service.getRevisionPlan("book")).toMatchObject({ deadline: null, cushionDays: 14 });
	});
});

describe("Editorial delivery persistence", () => {
	const delivery = { id: "round", bookFolder: "Book", title: "Round one", reviewer: "Editor", role: "Copy editor", received: null, due: "2026-10-03", source: "Letter.md", files: ["Agenda.md"], batchIds: ["batch"] };
	it("persists dates and links across reload and tracks file renames", async () => {
		const { service } = makeService();
		await service.saveEditorialDelivery(delivery);
		await service.renameNotePath("Agenda.md", "Renamed.md");
		await service.renameNotePath("Letter.md", "Original letter.md");
		const restored = makeService().service;
		restored.load(service.buildPluginData([]));
		expect(restored.getEditorialDeliveries()).toEqual([{ ...delivery, files: ["Renamed.md"], source: "Original letter.md" }]);
	});
	it("rolls back failed persistence", async () => {
		const service = new ReviewRegistryService(makeApp([]), makeEngine({}), new ContributorDirectory(), async () => { throw new Error("disk full"); }, () => null);
		await expect(service.saveEditorialDelivery(delivery)).rejects.toThrow("disk full");
		expect(service.getEditorialDeliveries()).toEqual([]);
	});
});


it("keeps an untracked pinned note selected after its observed rename", async () => {
	const { service, persistCalls } = makeService();
	service.setManuscriptTarget(createManuscriptTarget("note", "Draft.md"));
	expect(await service.renameNotePath("Draft.md", "Renamed.md")).toBe(true);
	expect(service.getManuscriptTarget()?.path).toBe("Renamed.md");
	expect(persistCalls()).toBe(1);
});


it("discards an older inventory scan after a newer target scan completes", async () => {
	const app = makeApp([{ path: "Book/Scene.md", text: reviewNote("batch") }]);
	const { service } = makeService({ app, engine: makeEngine({ "Book/Scene.md": [suggestion("r1", "pending")] }) });
	service.setManuscriptTarget(createManuscriptTarget("vault"));
	const builder = Reflect.get(service, "inventoryBuilder") as { buildFullInventory(): Promise<import("./registry/SceneInventoryBuilder").FullInventoryResult> };
	const original = builder.buildFullInventory.bind(builder);
	let started!: () => void, release!: () => void;
	const startedRead = new Promise<void>((resolve) => { started = resolve; });
	const pendingRead = new Promise<void>((resolve) => { release = resolve; });
	vi.spyOn(builder, "buildFullInventory").mockImplementationOnce(async () => { const result = await original(); started(); await pendingRead; return result; });
	const oldScan = service.syncSceneInventory({ persist: false });
	await startedRead;
	service.setManuscriptTarget(createManuscriptTarget("none"));
	await service.syncSceneInventory({ persist: false });
	release(); await oldScan;
	expect(service.buildPluginData([]).sceneReviewIndex).toEqual({});
	expect(service.buildPluginData([]).sweepRegistry).toEqual({});
});


it("retains a batch's unscanned notes when the target narrows", async () => {
	const app = makeApp([{ path: "A.md", text: reviewNote("shared") }, { path: "B.md", text: reviewNote("shared") }]);
	const { service } = makeService({ app, engine: makeEngine({ "A.md": [suggestion("r1", "pending")], "B.md": [suggestion("r1", "pending")] }) });
	service.setManuscriptTarget(createManuscriptTarget("vault")); await service.syncSceneInventory({ persist: false });
	service.setManuscriptTarget(createManuscriptTarget("note", "A.md")); await service.syncSceneInventory({ persist: false });
	expect(service.getSweepRegistryEntry("shared")?.importedNotePaths).toEqual(["A.md", "B.md"]);
	service.setManuscriptTarget(createManuscriptTarget("none")); await service.syncSceneInventory({ persist: false });
	expect(service.getSweepRegistryEntry("shared")?.status).toBe("in_progress");
	expect(service.getSweepRegistryEntry("shared")?.importedNotePaths).toEqual(["A.md", "B.md"]);
});


describe("reviews kept beside the scenes", () => {
	const id = "batch-moved";
	function setup() {
		const engine = makeEngine({ "A.md": [suggestion("r1", "pending", { source: { blockIndex: 0, entryIndex: 0, batchId: id } })] });
		engine.externalBlocks = (path) => path === "A.md" ? [reviewNote(id)] : [];
		return makeService({ app: makeApp([{ path: "A.md", text: "Only prose." }]), engine });
	}

	it("finds the current pass: the guided one, then the scene's own, then the separate one", () => {
		const { service } = setup();
		expect(service.resolveCurrentBatchId("guided", "Only prose.", "A.md")).toBe("guided");
		expect(service.resolveCurrentBatchId(null, reviewNote("own"), "A.md")).toBe("own");
		expect(service.resolveCurrentBatchId(null, "Only prose.", "A.md")).toBe(id);
		expect(service.resolveCurrentBatchId(null, "Only prose.", "B.md")).toBeNull();
	});

	it.each(["one", "all"])("resets %s archived review history without reviving it or losing its origin", async mode => {
		const first = setup().service;
		first.isArchivedReview = () => false;
		await first.syncSceneInventory();
		const saved = JSON.parse(JSON.stringify(first.buildPluginData([]))) as EditorialistPluginData;
		Object.assign(saved.sweepRegistry[id]!, {
			acceptedCount: 2, rejectedCount: 1, rewrittenCount: 1, deferredCount: 1,
			responseSavedAt: 22, studioAcceptedIds: ["item"], contributorId: "person",
		});
		const { service } = makeService({ app: makeApp([{ path: "A.md", text: "Only prose." }]) });
		service.isArchivedReview = () => true;
		service.load(saved);
		if (mode === "one") await service.resetBatchHistory(id);
		else await service.resetAllRevisionHistory();
		const result = service.getSweepRegistryEntry(id);
		expect(result).toMatchObject({ status: "cleaned", separateReview: true, importedNotePaths: [] });
		expect(result?.studioAcceptedIds).toBeUndefined();
		expect(result?.responseSavedAt).toBeUndefined();
		expect(result?.contributorId).toBeUndefined();
		expect(result?.acceptedCount ?? 0).toBe(0);
	});

	it.each([true, false])("restores separate review identity after loading an old backup, archived %s", async archived => {
		const { service } = setup();
		service.isArchivedReview = () => false;
		await service.syncSceneInventory();
		const saved = structuredClone(service.buildPluginData([]));
		delete saved.sweepRegistry[id]!.separateReview;
		service.isArchivedReview = () => archived;
		service.load(saved);
		expect(service.isSeparateReviewPass(id)).toBe(true);
		await service.syncSceneInventory();
		expect(service.getSweepRegistryEntry(id)?.separateReview).toBe(true);
	});

	it.each(["one", "all"])("refuses to reset %s while a pass cannot be read, without changing any index", async mode => {
		const { service } = setup();
		service.isArchivedReview = () => false;
		await service.syncSceneInventory();
		service.isArchivedReview = () => undefined;
		const before = structuredClone(service.buildPluginData([]));
		await expect(mode === "one" ? service.resetBatchHistory(id) : service.resetAllRevisionHistory()).rejects.toThrow(/sync/);
		expect(service.buildPluginData([])).toEqual(before);
	});

	it("resets all history when a review's folder is gone, only after the author was told", async () => {
		const engine = makeEngine({ "A.md": [suggestion("r1", "pending", { source: { blockIndex: 0, entryIndex: 0, batchId: id } })] });
		engine.externalBlocks = (path) => path === "A.md" ? [reviewNote(id)] : [];
		const { service } = makeService({ app: makeApp([{ path: "A.md", text: "Only prose." }]), engine });
		service.isArchivedReview = () => false;
		await service.syncSceneInventory();
		service.isArchivedReview = () => undefined;
		engine.externalBlocks = () => [];
		let isMissing = true;
		service.isReviewFolderMissing = () => isMissing;
		const before = structuredClone(service.buildPluginData([]));
		expect(service.getMissingReviewIds()).toEqual([id]);
		await expect(service.resetAllRevisionHistory()).rejects.toThrow(/sync/);
		await expect(service.resetAllRevisionHistory(["another"])).rejects.toThrow(/sync/);
		// Its files arrived, damaged, while the question was open.
		isMissing = false;
		await expect(service.resetAllRevisionHistory([id])).rejects.toThrow(/sync/);
		expect(service.buildPluginData([])).toEqual(before);
		// Its files arrived whole. It is reset like the reviews that never were missing.
		service.isArchivedReview = () => false;
		await service.resetAllRevisionHistory([id]);
		expect(service.buildPluginData([]).sweepRegistry[id]).toMatchObject({ separateReview: true });
		service.isArchivedReview = () => undefined;
		isMissing = true;
		await service.resetAllRevisionHistory([id]);
		expect(service.buildPluginData([]).sweepRegistry).toEqual({});
		expect(service.getMissingReviewIds()).toEqual([]);
	});

	it("keeps the link to the editor's Word file when a review's folder is gone", async () => {
		const { service } = setup();
		service.isArchivedReview = () => false;
		await service.syncSceneInventory();
		const wordSource = { path: "Letters/Pass.docx", editor: "Dana" }, wordMemoLinks = [{ path: "A.md", ids: ["7"], fingerprints: ["f"] }];
		await service.updateSweepRegistry(id, { wordSource, wordMemoLinks, status: "completed", acceptedCount: 2, responseSavedAt: 22, contributorId: "person" });
		service.isArchivedReview = () => undefined;
		service.isReviewFolderMissing = () => true;
		await service.resetAllRevisionHistory([id]);
		const saved = service.buildPluginData([]);
		expect(saved.sweepRegistry[id]).toMatchObject({ batchId: id, separateReview: true, sceneOrder: ["A.md"], wordSource, wordMemoLinks, status: "in_progress" });
		// The response and the counts are history, and go like a readable review's.
		for (const field of ["acceptedCount", "responseSavedAt", "contributorId"] as const) expect(saved.sweepRegistry[id]?.[field]).toBeUndefined();
		expect(saved.reviewDecisionIndex).toEqual({});
	});

	it("retains migrated progress when the backup predates the move and files are damaged", async () => {
		const first = setup().service;
		await first.syncSceneInventory();
		const saved = structuredClone(first.buildPluginData([]));
		delete saved.sweepRegistry[id]!.separateReview;
		const { service } = makeService({ app: makeApp([{ path: "A.md", text: "Only prose." }]) });
		service.isArchivedReview = () => undefined;
		service.hasReviewFiles = key => key === id;
		service.load(saved);
		expect(service.isSeparateReviewPass(id)).toBe(true);
		await service.syncOperationalMetadata();
		expect(service.getSweepRegistryEntry(id)).toBeNull();
		expect(service.buildPluginData([]).sceneReviewIndex["A.md"]).toMatchObject({ batchIds: [id], pendingCount: 1 });
		expect(service.buildPluginData([]).sweepRegistry[id]).toMatchObject({ separateReview: true, status: "in_progress", importedNotePaths: ["A.md"] });
	});

	it("marks a recovered pass as separate, and a start before the files load loses nothing", async () => {
		const first = setup().service;
		first.isArchivedReview = () => false;
		await first.syncSceneInventory();
		expect(first.getSweepRegistryEntry(id)).toMatchObject({ separateReview: true, status: "in_progress" });

		const saved = JSON.parse(JSON.stringify(first.buildPluginData([]))) as EditorialistPluginData;
		const { service, persistCalls } = makeService({ app: makeApp([{ path: "A.md", text: "Only prose." }]) });
		service.isArchivedReview = () => undefined;
		service.load(saved);
		await service.syncOperationalMetadata();
		expect(service.buildPluginData([]).sceneReviewIndex["A.md"]).toMatchObject({ batchIds: [id], pendingCount: 1, status: "in_progress" });
		expect(service.getSweepRegistryEntry(id)).toBeNull();
		expect(service.isSeparateReviewPass(id)).toBe(true);
		expect(service.isSeparateReviewPass("unmigrated")).toBe(false);
		expect(service.buildPluginData([]).sweepRegistry[id]).toMatchObject({ separateReview: true, status: "in_progress", importedNotePaths: ["A.md"] });
		expect(persistCalls()).toBe(0);
	});
});

it("keeps path-keyed decisions and progress attached to a renamed plain note", async () => {
	const { service } = makeService();
	const item = suggestion("r1", "rejected");
	await service.persistReviewDecision("Old.md", item, "rejected");
	const data = service.buildPluginData([]);
	data.authorQueryDecisions["Old.md::question"] = { key: "Old.md::question", status: "resolved", updatedAt: 1 };
	const plan = service.getRevisionPlan("book");
	plan.progress = { since: "2026-10-19", open: [], done: [{ key: JSON.stringify(["batch", "Old.md", "batch"]), kind: "batch", day: "2026-10-19" }] };
	data.revisionPlans!.books.book = plan;
	service.load(data);
	await service.renameNotePath("Old.md", "New.md");
	expect(service.applyPersistedReviewState(session("New.md", [{ ...item, status: "pending" }])).suggestions[0]?.status).toBe("rejected");
	expect(service.buildPluginData([]).authorQueryDecisions["New.md::question"]?.status).toBe("resolved");
	expect(Object.keys(service.buildPluginData([]).reviewDecisionIndex).some((key) => key.startsWith("Old.md::"))).toBe(false);
	expect(service.getRevisionPlan("book").progress?.done[0]?.key).toBe(JSON.stringify(["batch", "New.md", "batch"]));
});

it("retains both histories and the previous target when note rename keys collide", async () => {
	const { service } = makeService();
	const item = suggestion("r1", "rejected");
	await service.persistReviewDecision("Old.md", item, "rejected");
	await service.persistReviewDecision("New.md", item, "deferred");
	service.setManuscriptTarget(createManuscriptTarget("note", "Old.md"));
	const before = service.buildPluginData([]);
	await expect(service.renameNotePath("Old.md", "New.md")).rejects.toThrow("Both sets were retained");
	expect(service.buildPluginData([])).toEqual(before);
});

describe("invariant: a moved pass follows its contributor", () => {
	function withMovedPasses() {
		const made = makeService();
		made.service.load({
			sweepRegistry: {
				b1: { status: "in_progress", batchId: "b1", contributorId: "r1" } as never,
				b2: { status: "in_progress", batchId: "b2", contributorId: "r1" } as never,
				b3: { status: "in_progress", batchId: "b3", contributorId: "r2" } as never,
				b4: { status: "in_progress", batchId: "b4" } as never,
			},
		} as Partial<EditorialistPluginData>);
		return made;
	}

	it("a merge repoints every pass, even with no signals to move", async () => {
		const { service, persistCalls } = withMovedPasses();
		await service.reassignReviewerSignals("r1", "r9");
		expect(service.getPassAssignments()).toEqual({ b1: "r9", b2: "r9", b3: "r2" });
		expect(persistCalls()).toBe(1);
	});

	it("a delete clears only that contributor's moves and saves them", async () => {
		const { service, persistCalls } = withMovedPasses();
		expect(service.getMovedPassCount("r1")).toBe(2);
		await service.removeReviewerSignalsByReviewerId("r1");
		expect(service.getPassAssignments()).toEqual({ b3: "r2" });
		expect(persistCalls()).toBe(1);
	});

	it("deleting everyone clears every move", async () => {
		const { service } = withMovedPasses();
		await service.clearAllReviewerSignals();
		expect(service.getPassAssignments()).toEqual({});
	});
});

describe("Studio decisions after direct application", () => {
	it("remembers an applied mark through cleanup and reload, excluding an undone application", async () => {
		const { service } = makeService();
		const batchId = "batch-1";
		service.load({ sweepRegistry: { [batchId]: { batchId, status: "in_progress" } } });
		const applied = (studioId: string) => suggestion("r1", "accepted", {
			source: { studioId, batchId, blockIndex: 0, entryIndex: 1 },
		});
		const first = applied("keep"), second = applied("undo");
		await service.syncReviewerSignalsForSession(session("n.md", [first, second]), { persist: false });
		expect(service.getStudioDecision("n.md", batchId, "undo")).toBe("accepted");
		second.status = "pending";
		await service.syncReviewerSignalsForSession(session("n.md", [first, second]), { persist: false });
		await service.updateSweepRegistry(batchId, { status: "cleaned" });
		await service.syncReviewerSignalsForSession(session("n.md", []), { persist: false });
		const next = makeService().service;
		next.load(service.buildPluginData([]));
		expect(next.getStudioDecision("n.md", batchId, "keep")).toBe("accepted");
		expect(next.getStudioDecision("n.md", batchId, "undo")).toBeUndefined();
	});
});
