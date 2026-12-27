import { isExternalReviewPass } from "../../models/ReviewImport";
// The ONLY place that decides whether a review sweep is complete.
//
// Completion rule (centralized here, must not be duplicated elsewhere):
//   A sweep is complete when, and only when,
//     pendingCount === 0 && unresolvedCount === 0 && deferredCount === 0.
//
// Accepted / rejected / rewritten (and implicitly-accepted suggestions, via
// getEffectiveSuggestionStatus) are terminal and do not block completion.
// This is mathematically identical to the prior "no suggestion is open"
// check, so wiring existing call sites through here preserves behavior.

import type { ReviewSuggestion } from "../../models/ReviewSuggestion";
import { getEffectiveSuggestionStatus } from "../OperationSupport";
import type { ReviewStatus, ReviewSweepStatus } from "../status/ReviewStatusModel";
import type { SceneReviewRecord } from "../../models/ContributorProfile";

export interface ReviewStatusTally {
	totalSuggestions: number;
	accepted: number;
	pending: number;
	deferred: number;
	rejected: number;
	rewritten: number;
	unresolved: number;
}

/** Minimal shape carrying the three completion-blocking counts. */
export interface SweepBlockingCounts {
	pendingCount: number;
	unresolvedCount: number;
	deferredCount: number;
}

function emptyTally(): ReviewStatusTally {
	return {
		totalSuggestions: 0,
		accepted: 0,
		pending: 0,
		deferred: 0,
		rejected: 0,
		rewritten: 0,
		unresolved: 0,
	};
}

/** Tally a flat list of review statuses (e.g. reviewer-signal records). */
export function tallyReviewStatuses(statuses: readonly ReviewStatus[]): ReviewStatusTally {
	const tally = emptyTally();
	for (const status of statuses) {
		tally.totalSuggestions += 1;
		tally[status] += 1;
	}
	return tally;
}

/**
 * Tally suggestions by their *effective* status (so implicitly-accepted
 * suggestions count as accepted), replacing the switch previously duplicated
 * in ReviewRegistryService's inventory loops.
 */
export function tallySuggestionStatuses(
	suggestions: readonly ReviewSuggestion[],
): ReviewStatusTally {
	return tallyReviewStatuses(
		suggestions.map((suggestion) => getEffectiveSuggestionStatus(suggestion)),
	);
}

/** Legacy scene totals are attributable only when the scene has one batch. */
export function getSceneBatchTally(record: SceneReviewRecord, batchId: string): ReviewStatusTally | undefined {
	if (!record.batchIds.includes(batchId)) return undefined;
	if (record.batchTallies?.version === 1) {
		return Object.prototype.hasOwnProperty.call(record.batchTallies.byBatch, batchId)
			? record.batchTallies.byBatch[batchId] : undefined;
	}
	if (record.batchIds.length !== 1) return undefined;
	const { acceptedCount: accepted, rejectedCount: rejected, rewrittenCount: rewritten,
		pendingCount: pending, deferredCount: deferred, unresolvedCount: unresolved } = record;
	return { totalSuggestions: accepted + rejected + rewritten + pending + deferred + unresolved,
		accepted, rejected, rewritten, pending, deferred, unresolved };
}

export function isSweepCompleteFromCounts(counts: SweepBlockingCounts): boolean {
	return (
		counts.pendingCount === 0 &&
		counts.unresolvedCount === 0 &&
		counts.deferredCount === 0
	);
}

export function isSweepCompleteFromTally(tally: ReviewStatusTally): boolean {
	return isSweepCompleteFromCounts({
		pendingCount: tally.pending,
		unresolvedCount: tally.unresolved,
		deferredCount: tally.deferred,
	});
}

// Whether a single sweep-registry batch can have its review block removed now.
//
// The one rule for offering Clean and for cleaning. The latest reading of the
// scenes must call the pass completed: the decision counts are kept as history,
// so on their own they can still look complete after a suggestion reopens. Then
// the batch's own decisions must cover its suggestion count.
export function isBatchReadyToClean(
	entry: { batchId?: string; separateReview?: boolean; status: string; totalSuggestions: number },
	stats: { accepted: number; rejected: number; rewritten: number; deferred: number },
): boolean {
	return !isExternalReviewPass(entry.batchId, entry) && isBatchFinished(entry, stats);
}

export function isBatchFinished(
	entry: { batchId?: string; separateReview?: boolean; status: string; totalSuggestions: number },
	stats: { accepted: number; rejected: number; rewritten: number; deferred: number },
): boolean {
	if (entry.status !== "completed") {
		return false;
	}
	if (entry.totalSuggestions <= 0) return false;
	// A separate review's status is read from the scenes that still exist. Its
	// total and decisions also remember deleted scenes, so they can't be compared.
	if (isExternalReviewPass(entry.batchId, entry)) return true;
	if (stats.deferred > 0) return false;
	const decidedCount = stats.accepted + stats.rejected + stats.rewritten;
	return decidedCount >= entry.totalSuggestions;
}

/** The scenes that still carry feedback from any of these passes, each counted once. */
export function countPassScenes(passes: readonly { importedNotePaths: readonly string[] }[]): number {
	return new Set(passes.flatMap((pass) => pass.importedNotePaths)).size;
}

/** Suggestion-list entrypoint (used by the toolbar/panel + main.ts). */
export function isSweepComplete(suggestions: readonly ReviewSuggestion[]): boolean {
	return isSweepCompleteFromTally(tallySuggestionStatuses(suggestions));
}

/**
 * Derive the sweep status from blocking counts. `cleaned` short-circuits
 * (a batch with no scenes left is cleaned regardless of counts); otherwise
 * complete → `completed`, else `in_progress`.
 */
export function getSweepStatus(
	counts: SweepBlockingCounts,
	options?: { cleaned?: boolean },
): Exclude<ReviewSweepStatus, "ended_early"> {
	if (options?.cleaned) {
		return "cleaned";
	}
	return isSweepCompleteFromCounts(counts) ? "completed" : "in_progress";
}

export interface SweepSummary {
	tally: ReviewStatusTally;
	complete: boolean;
	status: ReviewSweepStatus;
}

/** One-shot summary for a suggestion list: tally + completeness + status. */
export function deriveSweepSummary(
	suggestions: readonly ReviewSuggestion[],
): SweepSummary {
	const tally = tallySuggestionStatuses(suggestions);
	const counts: SweepBlockingCounts = {
		pendingCount: tally.pending,
		unresolvedCount: tally.unresolved,
		deferredCount: tally.deferred,
	};
	return {
		tally,
		complete: isSweepCompleteFromCounts(counts),
		status: getSweepStatus(counts),
	};
}

export type CompletedSweepStepAction = "clean" | "import" | "respond" | "start";

export interface CompletedSweepNextStep {
	action: CompletedSweepStepAction;
	label: string;
}

// The actions offered on the "All revisions complete" card, in the order they
// are shown. The card marks its FIRST entry primary, so this order IS the
// emphasis — there is no separate weighting to set.
//
// Cleaning leads. Finishing a pass means the review blocks come out of the
// scenes, and the previous order buried that under "Import new revision notes",
// which invited starting a second batch on top of the first one's blocks and
// left two sweeps of review syntax in the same notes.
//
// "Review changes" stays directly beneath it rather than being dropped: it is
// the audit walk-through, it only works while the blocks are still there, and
// cleaning destroys it. The clean confirmation says exactly that before
// anything is removed.
//
// A pass from a person (an editor, not an AI) is answered before it is
// cleaned: the response is built from the review blocks, so writing it leads
// and cleaning follows it.
export function buildCompletedSweepNextSteps(input: {
	separateReview?: boolean;
	isCleaned: boolean;
	hasImportedNotes: boolean;
	// The person to send a response to, when the pass came from one.
	respondTo?: string;
}): CompletedSweepNextStep[] {
	// Once cleaned there is nothing left to remove and no block data for the
	// audit to render, so only the forward-looking action remains.
	if (input.isCleaned) {
		return [{ action: "import", label: "Import new revision notes" }];
	}

	const steps: CompletedSweepNextStep[] = [];
	if (input.respondTo && input.hasImportedNotes) {
		steps.push({ action: "respond", label: `Write your response to ${input.respondTo}` });
	}
	if (input.hasImportedNotes && !input.separateReview) {
		steps.push({ action: "clean", label: "Clean review blocks" });
	}
	steps.push({ action: "start", label: "Review changes" });
	steps.push({ action: "import", label: "Import new revision notes" });
	return steps;
}
