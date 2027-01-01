import { wordMemoLinks } from "../../core/word/WordMemoLinks";
// Sweep-registry computation, extracted verbatim from ReviewRegistryService.
// Stateless: the service still OWNS the persisted `sweepRegistry` map and all
// persist/save orchestration — it passes the live registry into each method
// (in-place mutation is preserved exactly where the inlined code mutated).
// The data the computation reads but does not own (sceneReviewIndex,
// activeBookScope, the clock) is injected so vault/scene-inventory ownership
// stays in the service.
//
// An unchanged scan must not churn updatedAt. Counts and completion are
// batch-scoped even when several rounds share a scene.

import type { SceneReviewRecord } from "../../models/ContributorProfile";
import {
	isExternalReviewPass,
	type ClearedSceneTally,
	type ReviewImportBatch,
	type ReviewImportNoteGroup,
	type ReviewSweepRegistryEntry,
	type ReviewSweepStatus,
} from "../../models/ReviewImport";
import type { ActiveBookScopeInfo } from "../../core/VaultScope";
import { getSceneBatchTally, getSweepStatus, isSweepCompleteFromTally, tallyReviewStatuses, type ReviewStatusTally } from "../../core/review/SweepCompletion";

function sameJsonValue(left: unknown, right: unknown): boolean {
	return JSON.stringify(left) === JSON.stringify(right);
}

export interface SweepRegistryManagerDeps {
	getSceneReviewIndex: () => Record<string, SceneReviewRecord>;
	getActiveBookScope: () => ActiveBookScopeInfo;
	isArchivedReview?: (id: string) => boolean | undefined;
	/** Scenes of a separate review that still have a note. Undefined when its files can't be read. */
	liveSceneCount?: (id: string) => number | undefined;
	hasSceneLeft?: (id: string) => boolean;
	/** Whether the pass has suggestions that were never decided, those of deleted and cut scenes included. */
	isPartlyDecided?: (id: string) => boolean;
	/** A deleted or cut scene. Another book's keep their record until that book is open. */
	isSceneGone?: (path: string) => boolean;
	getSceneIdForNotePath?: (path: string) => string | undefined;
	now?: () => number;
}

type SweepRegistry = Record<string, ReviewSweepRegistryEntry>;

function sumBatchTallies(records: readonly SceneReviewRecord[], batchId: string): ReviewStatusTally | undefined {
	const total = tallyReviewStatuses([]);
	for (const record of records) {
		const tally = getSceneBatchTally(record, batchId);
		// An unscanned legacy mixed scene has no attributable counts yet. Keep
		// its round open until a scan supplies them; never borrow scene totals.
		if (!tally) return undefined;
		total.totalSuggestions += tally.totalSuggestions;
		total.accepted += tally.accepted;
		total.rejected += tally.rejected;
		total.rewritten += tally.rewritten;
		total.deferred += tally.deferred;
		total.pending += tally.pending;
		total.unresolved += tally.unresolved;
	}
	return total;
}

export class SweepRegistryManager {
	private readonly now: () => number;

	constructor(private readonly deps: SweepRegistryManagerDeps) {
		this.now = deps.now ?? (() => Date.now());
	}

	getEntries(registry: SweepRegistry): ReviewSweepRegistryEntry[] {
		return Object.values(registry).filter(entry => this.getEntry(registry, entry.batchId)).sort((left, right) => right.updatedAt - left.updatedAt);
	}

	getEntry(registry: SweepRegistry, batchId?: string): ReviewSweepRegistryEntry | null {
		if (!batchId) {
			return null;
		}

		// Builds without package support keep synced records intact but never
		// offer them as work or as duplicate inline imports.
		if (isExternalReviewPass(batchId, registry[batchId]) && this.deps.isArchivedReview?.(batchId) === undefined) return null;
		return registry[batchId] ?? null;
	}

	// Duplicate detection for the import/Begin flow: has this exact content been
	// imported before, whatever became of it?
	//
	// This deliberately matches every status. It once matched `in_progress` only,
	// because that is the only state a sweep can be resumed from — but that
	// conflated "can I reopen this?" with "have I already done this?", and left
	// re-importing a finished or cleaned batch completely unwarned. Whether to
	// offer resuming is the caller's decision, made from the returned status.
	//
	// An open sweep wins when several match, so the resumable one is offered
	// rather than an older finished pass over the same content.
	findDuplicate(registry: SweepRegistry, batch: ReviewImportBatch): ReviewSweepRegistryEntry | null {
		const matches = this.getEntries(registry).filter((entry) => entry.contentHash === batch.contentHash);
		if (matches.length === 0) {
			return null;
		}

		return (
			matches.find((entry) => entry.status === "in_progress") ??
			matches.sort((left, right) => right.updatedAt - left.updatedAt)[0] ??
			null
		);
	}

	private pathsComplete(sweepPaths: readonly string[], batchId: string): boolean {
		const sceneIndex = this.deps.getSceneReviewIndex();
		return sweepPaths.every((path) => {
			const record = sceneIndex[path];
			if (!record || !record.batchIds.includes(batchId)) {
				return true;
			}

			const tally = getSceneBatchTally(record, batchId);
			return tally !== undefined && isSweepCompleteFromTally(tally);
		});
	}

	// Registry-level completeness for a single sweep, used by the guided-sweep
	// finish guard. Mirrors reconcileStatus's path-completion check.
	isComplete(registry: SweepRegistry, batchId: string): boolean {
		const entry = registry[batchId];
		if (!entry) {
			return false;
		}

		// A scene that can't show its feedback now has no record to check below.
		// An archived review shows none by choice: only feedback written in a note counts.
		if (this.deps.liveSceneCount && isExternalReviewPass(batchId, entry) && !this.deps.isArchivedReview?.(batchId)) {
			const live = this.deps.liveSceneCount(batchId);
			const shown = Object.values(this.deps.getSceneReviewIndex()).filter((record) => record.batchIds.includes(batchId)).length;
			if (live === undefined || shown < live) return false;
		}

		const sweepPaths = entry.sceneOrder.length > 0 ? entry.sceneOrder : entry.importedNotePaths;
		return this.pathsComplete(sweepPaths, batchId);
	}

	reconcileStatus(registry: SweepRegistry, updatedRecord: SceneReviewRecord): void {
		const sceneIndex = { ...this.deps.getSceneReviewIndex(), [updatedRecord.notePath]: updatedRecord };
		const presence = new Map<string, Set<string>>();
		for (const record of Object.values(sceneIndex)) {
			for (const batchId of record.batchIds) {
				const paths = presence.get(batchId) ?? new Set<string>();
				paths.add(record.notePath);
				presence.set(batchId, paths);
			}
		}
		const refreshed = this.buildFromSceneInventory(registry, presence, sceneIndex, this.now());
		for (const entry of Object.values(refreshed)) {
			if (entry.sceneOrder.includes(updatedRecord.notePath)) registry[entry.batchId] = entry;
		}
	}

	// Writes the freshly-imported batch entry into the registry. The caller
	// (service) still triggers the scene-inventory sync afterwards.
	recordImportedBatch(
		registry: SweepRegistry,
		batch: ReviewImportBatch,
		importedGroups: ReviewImportNoteGroup[],
		status: ReviewSweepStatus,
		currentNotePath?: string,
	): void {
		const now = this.now();
		const activeBookScope = this.deps.getActiveBookScope();
		registry[batch.batchId] = {
			activeBookLabel: activeBookScope.label ?? undefined,
			activeBookSourceFolder: activeBookScope.sourceFolder ?? undefined,
			batchId: batch.batchId,
			contentHash: batch.contentHash,
			wordMemoLinks: wordMemoLinks(importedGroups, this.deps.getSceneIdForNotePath),
			importedAt: batch.createdAt,
			importedNotePaths: importedGroups.map((group) => group.filePath),
			currentNotePath: currentNotePath ?? importedGroups[0]?.filePath,
			sceneOrder: importedGroups.map((group) => group.filePath),
			status,
			totalSuggestions: batch.summary.totalSuggestions,
			updatedAt: now,
		};
	}

	// Mutates the entry in place and returns whether a meaningful change was
	// applied (so the caller knows whether to persist). No persistence here.
	// Moves every reference to `oldPath` onto `newPath` across all entries.
	// Returns true when anything changed. Timestamps are left alone: a rename
	// is bookkeeping, not review activity.
	renameNotePath(registry: SweepRegistry, oldPath: string, newPath: string): boolean {
		if (oldPath === newPath) {
			return false;
		}
		const remap = (path: string): string => (path === oldPath ? newPath : path);
		const remapList = (paths: readonly string[]): string[] =>
			paths.map(remap).filter((path, index, list) => list.indexOf(path) === index);

		let changed = false;
		for (const [batchId, entry] of Object.entries(registry)) {
			const touches =
				entry.wordMemoLinks?.some(link => link.path === oldPath) ||
				entry.importedNotePaths.includes(oldPath) ||
				entry.sceneOrder.includes(oldPath) ||
				entry.currentNotePath === oldPath ||
				(entry.editorialRevisionUpdatedNotePaths ?? []).includes(oldPath) ||
				entry.clearedTallies?.[oldPath] !== undefined;
			if (!touches) {
				continue;
			}
			registry[batchId] = {
				...entry,
				wordMemoLinks: entry.wordMemoLinks?.map(link => ({ ...link, path: remap(link.path) })),
				importedNotePaths: remapList(entry.importedNotePaths),
				sceneOrder: remapList(entry.sceneOrder),
				currentNotePath: entry.currentNotePath === undefined ? undefined : remap(entry.currentNotePath),
				editorialRevisionUpdatedNotePaths: entry.editorialRevisionUpdatedNotePaths
					? remapList(entry.editorialRevisionUpdatedNotePaths)
					: undefined,
				...(entry.clearedTallies
					? { clearedTallies: Object.fromEntries(Object.entries(entry.clearedTallies).map(([path, tally]) => [remap(path), tally])) }
					: {}),
			};
			changed = true;
		}
		return changed;
	}

	updateEntry(
		registry: SweepRegistry,
		batchId: string,
		updates: Partial<ReviewSweepRegistryEntry>,
	): boolean {
		const existing = registry[batchId];
		if (!existing) {
			return false;
		}

		const hasMeaningfulChange = Object.entries(updates).some(
			([key, value]) => existing[key as keyof ReviewSweepRegistryEntry] !== value,
		);
		if (!hasMeaningfulChange) {
			return false;
		}

		registry[batchId] = {
			...existing,
			...updates,
			updatedAt: this.now(),
		};
		return true;
	}

	buildFromSceneInventory(
		registry: SweepRegistry,
		batchPresence: Map<string, Set<string>>,
		sceneIndex: Record<string, SceneReviewRecord>,
		now: number,
	): SweepRegistry {
		const previousSceneIndex = this.deps.getSceneReviewIndex();
		const activeBookScope = this.deps.getActiveBookScope();
		const nextRegistry: SweepRegistry = {};
		for (const entry of Object.values(registry)) {
			const currentPaths = [...(batchPresence.get(entry.batchId) ?? new Set<string>())].sort();
			// A package can arrive after the manuscript on a second device.
			// Keep absent packages until an explicit archive. For a partial
			// scan, update the remaining scenes without marking the pass done.
			const archived = this.deps.isArchivedReview?.(entry.batchId);
			const separate = archived !== undefined || isExternalReviewPass(entry.batchId, entry);
			if (separate && (archived === undefined || (!archived && currentPaths.length === 0))) {
				const kept = archived !== undefined && !entry.separateReview ? { ...entry, separateReview: true } : entry;
				// It was completed without a scene that was gone. That scene is back, and has no record.
				const isReopened = archived === false && entry.status === "completed" && this.deps.isPartlyDecided?.(entry.batchId) && this.deps.hasSceneLeft?.(entry.batchId);
				nextRegistry[entry.batchId] = isReopened ? { ...kept, status: "in_progress" } : kept;
				continue;
			}
			const resolveCurrentPath = (previousPath: string | undefined): string | undefined => {
				if (!previousPath) {
					return undefined;
				}
				if (currentPaths.includes(previousPath)) {
					return previousPath;
				}

				const previousSceneId = previousSceneIndex[previousPath]?.sceneId?.trim();
				if (!previousSceneId) {
					return undefined;
				}

				return currentPaths.find((path) => sceneIndex[path]?.sceneId?.trim() === previousSceneId);
			};

			// Resolve renames where possible (scene moved to a new path) but keep
			// historical paths whose blocks have been removed — `sceneOrder` is
			// the display-side "scenes this batch touched" list and must survive
			// cleanup so Recent Reviews can still show scene titles. Live
			// presence is tracked separately via `importedNotePaths`.
			const nextSceneOrder = entry.sceneOrder
				.map((path) => resolveCurrentPath(path) ?? path)
				.filter((path, index, paths) => paths.indexOf(path) === index);
			for (const path of currentPaths) {
				if (!nextSceneOrder.includes(path)) {
					nextSceneOrder.push(path);
				}
			}

			const currentNotePath = resolveCurrentPath(entry.currentNotePath) ?? nextSceneOrder[0];
			const editorialRevisionUpdatedNotePaths = [...new Set(
				(entry.editorialRevisionUpdatedNotePaths ?? [])
					.map((path) => resolveCurrentPath(path))
					.filter((path): path is string => Boolean(path)),
			)];

			// Recompute decision counts from the scenes currently carrying this
			// batch's review block, plus those it was already cleaned from. Once the
			// batch has no scenes left (cleaned / replaced), preserve the previously
			// recorded counts so Recent Reviews keeps the historical stats instead
			// of showing zeros.
			let acceptedCount = entry.acceptedCount;
			let rejectedCount = entry.rejectedCount;
			let rewrittenCount = entry.rewrittenCount;
			let deferredCount = entry.deferredCount;
			let totalSuggestions = entry.totalSuggestions;
			let clearedTallies = entry.clearedTallies;
			// Status is re-derived from live scene counts when scenes still carry the
			// block. Preserving entry.status would pin a stale "cleaned" forever: a
			// block that reappears (re-import, or a detection bug that hid it) must
			// resurrect to completed/in_progress, or cleanup — which bails on
			// "cleaned" — could never act on it again.
			let nextStatus: ReviewSweepStatus = currentPaths.length === 0 ? (entry.status === "ended_early" ? "ended_early" : "cleaned") : entry.status;
			// A separate review is never cleaned out of scenes, so it has none of these.
			if (!separate) {
				// Scenes that gave up the pass earlier, then those that did since the last
				// scan. One that carries it again is counted from its note.
				const isGone = (path: string): boolean => resolveCurrentPath(path) === undefined;
				const earlier = Object.entries(entry.clearedTallies ?? {}).filter(([path]) => isGone(path));
				const latest = entry.importedNotePaths.filter(isGone).flatMap((path): [string, ClearedSceneTally][] => {
					const before = previousSceneIndex[path];
					const tally = before && getSceneBatchTally(before, entry.batchId);
					if (!tally) return [];
					const { totalSuggestions: total, accepted, rejected, rewritten } = tally;
					return [[path, { totalSuggestions: total, accepted, rejected, rewritten }]];
				});
				// More suggestions than the pass came with means that feedback moved to
				// another scene, where it is counted. The counts can't say which scene's,
				// so that whole group is dropped rather than guessed.
				const live = sumBatchTallies(currentPaths.flatMap((path) => sceneIndex[path] ?? []), entry.batchId);
				let room = entry.totalSuggestions - (live?.totalSuggestions ?? 0);
				const kept = [earlier, latest].flatMap((group) => {
					const size = group.reduce((sum, [, tally]) => sum + tally.totalSuggestions, 0);
					if (size > room) return [];
					room -= size;
					return group;
				});
				clearedTallies = kept.length > 0 ? Object.fromEntries(kept) : undefined;
			}
			if (currentPaths.length > 0) {
				const records = currentPaths.map((path) => sceneIndex[path]).filter((record): record is SceneReviewRecord => Boolean(record));
				const tally = sumBatchTallies(records, entry.batchId);
				if (tally) {
					const cleared = Object.values(clearedTallies ?? {});
					acceptedCount = cleared.reduce((sum, scene) => sum + scene.accepted, tally.accepted);
					rejectedCount = cleared.reduce((sum, scene) => sum + scene.rejected, tally.rejected);
					rewrittenCount = cleared.reduce((sum, scene) => sum + scene.rewritten, tally.rewritten);
					// Only scenes that still carry the pass: a deferred suggestion keeps
					// Clean away, and one in a cleaned scene can't be answered any more.
					deferredCount = tally.deferred;
					// Repair inflated recovery totals only while every historical scene
					// still carries the batch. Partial cleanup retains its original total.
					if (currentPaths.length === nextSceneOrder.length) totalSuggestions = tally.totalSuggestions;
					nextStatus = getSweepStatus({ pendingCount: tally.pending, unresolvedCount: tally.unresolved, deferredCount: tally.deferred });
				} else {
					nextStatus = "in_progress";
				}
			}

			// A scene that exists but can't show its feedback keeps the pass open. A deleted one does not.
			const live = this.deps.liveSceneCount?.(entry.batchId) ?? nextSceneOrder.length;
			const shown = this.deps.isPartlyDecided?.(entry.batchId) ? currentPaths.filter((path) => !this.deps.isSceneGone?.(path)) : currentPaths;
			if (separate && currentPaths.length > 0 && shown.length < live) {
				nextStatus = "in_progress";
			}
			const candidate: ReviewSweepRegistryEntry = {
				...entry,
				...(archived === undefined ? {} : { separateReview: true }),
				activeBookLabel: entry.activeBookLabel ?? activeBookScope.label ?? undefined,
				activeBookSourceFolder: entry.activeBookSourceFolder ?? activeBookScope.sourceFolder ?? undefined,
				cleanedAt: currentPaths.length === 0 ? entry.cleanedAt ?? now : undefined,
				editorialRevisionUpdatedNotePaths,
				importedNotePaths: currentPaths,
				currentNotePath,
				sceneOrder: nextSceneOrder,
				status: nextStatus,
				updatedAt: entry.updatedAt,
				acceptedCount,
				rejectedCount,
				rewrittenCount,
				deferredCount,
				totalSuggestions,
				clearedTallies,
			};

			// Only stamp a fresh updatedAt when something material actually
			// changed. Bumping it unconditionally made every syncSceneInventory
			// rewrite + re-persist every entry and reorder Recent Reviews (which
			// sorts by updatedAt) with no underlying activity.
			const materiallyChanged =
				!sameJsonValue({ ...entry, updatedAt: 0 }, { ...candidate, updatedAt: 0 });
			candidate.updatedAt = materiallyChanged ? now : entry.updatedAt;
			nextRegistry[entry.batchId] = candidate;
		}

		// Blocks on disk whose batch has no entry. That happens when the author
		// deletes the plugin's data file to start over but leaves the imported
		// blocks in the manuscript: the scenes are inventoried again, yet without
		// an entry the batch is invisible to Recent Reviews and to the batch
		// Clean button while the per-scene cleanup still sees it. Recover a
		// minimal entry from what the scan knows. The import date is the best
		// available proxy (the records' own timestamps), and the content hash is
		// unknowable here, so duplicate detection is not restored for it.
		for (const [batchId, paths] of batchPresence) {
			if (nextRegistry[batchId]) {
				continue;
			}
			const sortedPaths = [...paths].sort();
			const records = sortedPaths
				.map((path) => sceneIndex[path])
				.filter((record): record is SceneReviewRecord => Boolean(record));
			const tally = sumBatchTallies(records, batchId);
			if (!tally) continue;
			nextRegistry[batchId] = {
				batchId,
				contentHash: "",
				activeBookLabel: activeBookScope.label ?? undefined,
				activeBookSourceFolder: activeBookScope.sourceFolder ?? undefined,
				// Every field the ordinary path writes must be present here, or the
				// next scan sees a "material change" on an unchanged manuscript and
				// churns updatedAt (and a persist) forever.
				editorialRevisionUpdatedNotePaths: [],
				importedAt: records.length > 0 ? Math.min(...records.map((record) => record.lastUpdated)) : now,
				importedNotePaths: sortedPaths,
				currentNotePath: sortedPaths[0],
				sceneOrder: sortedPaths,
				status: getSweepStatus({ pendingCount: tally.pending, unresolvedCount: tally.unresolved, deferredCount: tally.deferred }),
				totalSuggestions: tally.totalSuggestions,
				updatedAt: now,
				acceptedCount: tally.accepted,
				rejectedCount: tally.rejected,
				rewrittenCount: tally.rewritten,
				deferredCount: tally.deferred,
				// A saved package answers with its archive state; anything else is a scene's own block.
				...(this.deps.isArchivedReview?.(batchId) === undefined ? {} : { separateReview: true }),
			};
		}

		return nextRegistry;
	}
}
