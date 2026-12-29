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
	isCutFile?(file: TFile): boolean;
	/** Notes of a partly tracked separate review that the inventory has no record of. */
	getUntrackedReviewNotes?(): string[];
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
	): SceneReviewRecord {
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

	// Full vault rebuild. Returns the computed index + batch presence + the
	// single `now` the caller must thread into SweepRegistryManager so the
	// retire-stale records and the sweep build agree on the same clock.
	// `includeTracked` also reads tracked notes outside the current target. A
	// tracked scene that was cut is always read: a review kept beside the scenes
	// has no feedback for it any more, and its old counts would stay forever.
	// So is a scene that came back to a review of another manuscript: without its
	// record, a finished review would look unfinished until that one is opened.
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
		const outside = Object.values(this.deps.getSceneReviewIndex())
			.filter((record) => record.batchCount > 0 && !scopedPaths.has(record.notePath))
			.map((record) => this.deps.getFile(record.notePath))
			.filter((file): file is TFile => file !== null && (options?.includeTracked === true || this.deps.isCutFile?.(file) === true));
		const returned = (this.deps.getUntrackedReviewNotes?.() ?? [])
			.filter((path) => !scopedPaths.has(path) && (this.deps.externalBlocks?.(path).length ?? 0) > 0)
			.map((path) => this.deps.getFile(path))
			.filter((file): file is TFile => file !== null);

		for (const file of new Set([...scoped, ...outside, ...returned])) {
			scannedPaths.add(file.path);
			const noteText = await this.deps.resolveNoteText(file);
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
			const record = this.composeRecord(file, file.path, session.suggestions, batchIds);
			// The book hint describes the current target, so a note outside it keeps its own.
			// One without a record takes it from another scene of its review.
			if (!scopedPaths.has(file.path)) {
				const index = this.deps.getSceneReviewIndex();
				record.bookLabel = (index[file.path] ?? Object.values(index).find((other) => other.batchIds.some((id) => batchIds.includes(id))))?.bookLabel;
			}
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
				nextIndex[existing.notePath] = existing;
				// Unscanned sources retain their last known batch membership too.
				// Otherwise narrowing a target falsely cleans the rest of a round.
				for (const batchId of existing.batchIds) {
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
		return this.keepUnavailablePasses(this.composeRecord(file, session.notePath, session.suggestions, batchIds), file.path);
	}
}
