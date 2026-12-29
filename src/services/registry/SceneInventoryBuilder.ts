// Scene-inventory construction, extracted verbatim from
// ReviewRegistryService. Computes the per-note SceneReviewRecord set; the
// service still OWNS sceneReviewIndex / sweepRegistry / the decision index,
// performs the sameJsonValue change detection, the SweepRegistryManager
// reconciliation, field assignment, and all persistence + control flow
// (the `if (!session)` / `instanceof TFile` guards and the
// no-imported-blocks fallback to a full sync).
//
// Vault / engine / decision-index access is injected. Per-batch counts use
// the same effective-status tally as the combined scene inventory.

import type { TFile } from "obsidian";
import { findSceneReviewBlocks } from "../../core/ReviewBlockFormat";
import { getSceneBatchTally, getSweepStatus, tallySuggestionStatuses, type ReviewStatusTally } from "../../core/review/SweepCompletion";
import type { ReviewSession, ReviewSuggestion } from "../../models/ReviewSuggestion";
import type {
	PersistedReviewDecisionRecord,
	SceneReviewRecord,
} from "../../models/ContributorProfile";

export interface SceneInventoryBuilderDeps {
	externalBlocks?(path: string): string[];
	/** A separate review whose files are not loaded, so its absence from a scene says nothing. */
	isUnavailablePass?(batchId: string): boolean;
	getMarkdownFiles(): TFile[];
	resolveNoteText(file: TFile): Promise<string>;
	buildEngineSession(notePath: string, noteText: string): ReviewSession;
	applyPersistedReviewState(session: ReviewSession): ReviewSession;
	getPersistedDecisionRecord(
		notePath: string,
		suggestion: ReviewSuggestion,
	): PersistedReviewDecisionRecord | undefined;
	getSceneId(file: TFile): string | undefined;
	getBookHint(notePath: string): string | undefined;
	getSceneReviewIndex(): Record<string, SceneReviewRecord>;
	getFile(notePath: string): TFile | null;
	/** A cut scene has no feedback in any review kept beside the scenes. */
	isCutScene?(file: TFile): boolean;
	isSeparatePass?(batchId: string): boolean;
	/** A note the author left out of the manuscript, or a cut one. It is never opened outside the target. */
	isLeftOut?(file: TFile): boolean;
	preserveMissingRecord?(notePath: string): boolean;
	now?: () => number;
}

export interface FullInventoryResult {
	nextIndex: Record<string, SceneReviewRecord>;
	batchPresence: Map<string, Set<string>>;
	now: number;
}

export class SceneInventoryBuilder {
	private readonly now: () => number;

	constructor(private readonly deps: SceneInventoryBuilderDeps) {
		this.now = deps.now ?? (() => Date.now());
	}

	// Shared record construction — identical shape used by both the full
	// inventory loop and the single-session record path.
	private composeRecord(
		file: TFile,
		notePath: string,
		suggestions: readonly ReviewSuggestion[],
		batchIds: string[],
		noteText: string,
	): SceneReviewRecord {
		const alsoInNote = batchIds.filter((id) => this.deps.isSeparatePass?.(id) && findSceneReviewBlocks(noteText, []).some((block) => block.batchId === id));
		let lastDecisionAt = 0;
		for (const suggestion of suggestions) {
			const record = this.deps.getPersistedDecisionRecord(notePath, suggestion);
			if (record?.updatedAt) {
				lastDecisionAt = Math.max(lastDecisionAt, record.updatedAt);
			}
		}
		const tally = tallySuggestionStatuses(suggestions);
		const byBatch = Object.fromEntries(batchIds.map((batchId) => [
			batchId, tallySuggestionStatuses(suggestions.filter((suggestion) => suggestion.source.batchId === batchId)),
		]));

		return {
			sceneId: this.deps.getSceneId(file),
			notePath: file.path,
			noteTitle: file.basename,
			bookLabel: this.deps.getBookHint(file.path),
			batchIds,
			batchCount: batchIds.length,
			batchTallies: { version: 1, byBatch },
			...(alsoInNote.length > 0 ? { alsoInNote } : {}),
			pendingCount: tally.pending,
			unresolvedCount: tally.unresolved,
			deferredCount: tally.deferred,
			acceptedCount: tally.accepted,
			rejectedCount: tally.rejected,
			rewrittenCount: tally.rewritten,
			status: getSweepStatus({
				pendingCount: tally.pending,
				unresolvedCount: tally.unresolved,
				deferredCount: tally.deferred,
			}),
			lastUpdated: Math.max(file.stat.mtime, lastDecisionAt),
		};
	}

	// Before the review files load, or when they can't be read, a scene looks as
	// if its separate passes were gone. Their last known counts stay on the
	// scene's record until the files can be read. `record` is what this scan
	// found, null when it found no blocks; the result is null when nothing is kept.
	private keepUnavailablePasses(record: SceneReviewRecord | null, notePath: string): SceneReviewRecord | null {
		const existing = this.deps.getSceneReviewIndex()[notePath];
		const kept = existing?.batchIds.filter((id) => !record?.batchIds.includes(id) && this.deps.isUnavailablePass?.(id)) ?? [];
		if (!existing || kept.length === 0) return record;
		if (!record && kept.length === existing.batchIds.length) return existing;

		const byBatch: Record<string, ReviewStatusTally> = { ...record?.batchTallies?.byBatch };
		const counts = {
			pendingCount: record?.pendingCount ?? 0,
			unresolvedCount: record?.unresolvedCount ?? 0,
			deferredCount: record?.deferredCount ?? 0,
			acceptedCount: record?.acceptedCount ?? 0,
			rejectedCount: record?.rejectedCount ?? 0,
			rewrittenCount: record?.rewrittenCount ?? 0,
		};
		for (const id of kept) {
			const tally = getSceneBatchTally(existing, id);
			if (!tally) continue;
			byBatch[id] = tally;
			counts.pendingCount += tally.pending;
			counts.unresolvedCount += tally.unresolved;
			counts.deferredCount += tally.deferred;
			counts.acceptedCount += tally.accepted;
			counts.rejectedCount += tally.rejected;
			counts.rewrittenCount += tally.rewritten;
		}
		const batchIds = [...(record?.batchIds ?? []), ...kept];
		return {
			...(record ?? existing),
			batchIds,
			batchCount: batchIds.length,
			batchTallies: { version: 1, byBatch },
			...counts,
			status: getSweepStatus(counts),
		};
	}

	/** Whether all this record knows of the pass is in its review file. A cut scene has none of that. */
	private isOnlyInReviewFile(record: SceneReviewRecord, id: string): boolean {
		return Boolean(this.deps.isSeparatePass?.(id)) && !record.alsoInNote?.includes(id);
	}

	// The record of a cut scene keeps only the passes written in its note. Null
	// when the note is not cut, or when old counts can't be told apart by pass.
	private withoutSeparatePasses(record: SceneReviewRecord): SceneReviewRecord | null {
		const file = this.deps.getFile(record.notePath);
		if (!file || !this.deps.isCutScene?.(file)) return null;
		const batchIds = record.batchIds.filter((id) => !this.isOnlyInReviewFile(record, id) || this.deps.isUnavailablePass?.(id));
		const byBatch: Record<string, ReviewStatusTally> = {};
		const total: ReviewStatusTally = { totalSuggestions: 0, accepted: 0, rejected: 0, rewritten: 0, pending: 0, deferred: 0, unresolved: 0 };
		for (const id of batchIds) {
			const tally = getSceneBatchTally(record, id);
			if (!tally) return null;
			byBatch[id] = tally;
			for (const key of Object.keys(total) as (keyof ReviewStatusTally)[]) total[key] += tally[key];
		}
		const counts = { pendingCount: total.pending, unresolvedCount: total.unresolved, deferredCount: total.deferred };
		return {
			...record,
			batchIds,
			batchCount: batchIds.length,
			batchTallies: { version: 1, byBatch },
			...counts,
			acceptedCount: total.accepted,
			rejectedCount: total.rejected,
			rewrittenCount: total.rewritten,
			status: getSweepStatus(counts),
		};
	}

	// Full vault rebuild. Returns the computed index + batch presence + the
	// single `now` the caller must thread into SweepRegistryManager so the
	// retire-stale records and the sweep build agree on the same clock.
	// `includeTracked` also reads tracked notes outside the current target, but
	// never one the author left out of the manuscript: its record stays as it is. A
	// tracked scene that was cut is always retired: a review kept beside the scenes
	// has no feedback for it any more, and its old counts would stay forever. Its
	// text is not read, because it says nothing about that.
	async buildFullInventory(options?: { includeTracked?: boolean }): Promise<FullInventoryResult> {
		const nextIndex: Record<string, SceneReviewRecord> = {};
		const batchPresence = new Map<string, Set<string>>();
		const now = this.now();
		// Every path actually visited this round (the scan is scope-limited). A
		// record is only retired when its scene was scanned and found block-free —
		// not when the scene simply fell outside the current scope. Retiring
		// out-of-scope scenes wiped tracking on book switches and orphaned live
		// review blocks (present in the note, invisible to cleanup).
		const scannedPaths = new Set<string>();

		const scoped = this.deps.getMarkdownFiles();
		const scopedPaths = new Set(scoped.map((file) => file.path));
		const readsOutside = (file: TFile): boolean => Boolean(options?.includeTracked) && !this.deps.isLeftOut?.(file);
		const outside = Object.values(this.deps.getSceneReviewIndex())
			.filter((record) => record.batchCount > 0 && !scopedPaths.has(record.notePath))
			.flatMap((record) => {
				const file = this.deps.getFile(record.notePath);
				return file && (readsOutside(file) || (this.deps.isCutScene?.(file) && record.batchIds.every((id) => this.isOnlyInReviewFile(record, id)))) ? [file] : [];
			});

		for (const file of [...scoped, ...outside]) {
			scannedPaths.add(file.path);
			const noteText = scopedPaths.has(file.path) || readsOutside(file) ? await this.deps.resolveNoteText(file) : "";
			const importedBlocks = findSceneReviewBlocks(noteText, this.deps.externalBlocks?.(file.path) ?? []);
			if (importedBlocks.length === 0) {
				const kept = this.keepUnavailablePasses(null, file.path);
				if (kept) nextIndex[file.path] = kept;
				continue;
			}

			const batchIds = [
				...new Set(importedBlocks.map((block) => block.batchId).filter((value): value is string => Boolean(value))),
			];
			for (const batchId of batchIds) {
				const paths = batchPresence.get(batchId) ?? new Set<string>();
				paths.add(file.path);
				batchPresence.set(batchId, paths);
			}

			const session = this.deps.applyPersistedReviewState(
				this.deps.buildEngineSession(file.path, noteText),
			);
			const record = this.composeRecord(file, file.path, session.suggestions, batchIds, noteText);
			// The book hint describes the current target, so a note outside it keeps its own.
			if (!scopedPaths.has(file.path)) record.bookLabel = this.deps.getSceneReviewIndex()[file.path]?.bookLabel;
			nextIndex[file.path] = this.keepUnavailablePasses(record, file.path) ?? record;
		}

		for (const existing of Object.values(this.deps.getSceneReviewIndex())) {
			// Retire any prior record whose note no longer carries the batch. A note that
			// still holds blocks already has a fresh record in nextIndex. Do NOT keep a
			// stale record alive just because its sceneId now appears in another note —
			// that happens when a batch is moved between scenes (e.g. routed to the wrong
			// scene, then yanked into the right one) and would leave the review panel
			// permanently stuck on the abandoned scene.
			if (nextIndex[existing.notePath]) {
				continue;
			}

			// A record whose file no longer exists is a ghost: nothing can open,
			// clean, or resume it, and the out-of-scope preservation below would
			// otherwise keep it — frozen counts and all — forever. That is what
			// a rename without a matching index move left behind. Only drop when
			// the scan actually saw files, so an empty vault listing can never
			// wipe the index wholesale.
			if (scannedPaths.size > 0 && !this.deps.getFile(existing.notePath) && !this.deps.preserveMissingRecord?.(existing.notePath)) {
				continue;
			}

			// Scene outside this scan's scope — preserve its record untouched. Its
			// block may still be on disk; we just didn't look at it this round.
			if (!scannedPaths.has(existing.notePath)) {
				const record = this.withoutSeparatePasses(existing) ?? existing;
				nextIndex[existing.notePath] = record;
				// Unscanned sources retain their last known batch membership too.
				// Otherwise narrowing a target falsely cleans the rest of a round.
				for (const batchId of record.batchIds) {
					const paths = batchPresence.get(batchId) ?? new Set<string>();
					paths.add(existing.notePath);
					batchPresence.set(batchId, paths);
				}
				continue;
			}

			nextIndex[existing.notePath] = {
				...existing,
				batchIds: [],
				batchCount: 0,
				batchTallies: { version: 1, byBatch: {} },
				pendingCount: 0,
				unresolvedCount: 0,
				deferredCount: 0,
				acceptedCount: 0,
				rejectedCount: 0,
				rewrittenCount: 0,
				status: "cleaned",
				cleanedAt: existing.cleanedAt ?? now,
				lastUpdated: existing.cleanedAt ?? now,
			};
		}

		return { nextIndex, batchPresence, now };
	}

	// Single-note record for an active session. Returns null when the note no
	// longer carries imported blocks — the caller falls back to a full sync
	// (preserving the prior control flow exactly).
	async buildSessionRecord(
		file: TFile,
		session: ReviewSession,
	): Promise<SceneReviewRecord | null> {
		const noteText = await this.deps.resolveNoteText(file);
		const importedBlocks = findSceneReviewBlocks(noteText, this.deps.externalBlocks?.(file.path) ?? []);
		if (importedBlocks.length === 0) {
			return null;
		}

		const batchIds = [
			...new Set(importedBlocks.map((block) => block.batchId).filter((value): value is string => Boolean(value))),
		];
		return this.keepUnavailablePasses(this.composeRecord(file, session.notePath, session.suggestions, batchIds, noteText), file.path);
	}
}
