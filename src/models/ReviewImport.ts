import type { ReviewSuggestion, ReviewSuggestionRouting, SceneMemo } from "./ReviewSuggestion";

export type ReviewRouteStatus = "resolved" | "mismatch" | "unresolved";
export type ReviewRouteStrategy =
	| "declared_scene_id"
	| "declared_path"
	| "declared_note"
	| "declared_scene"
	| "inferred_exact"
	| "inferred_normalized"
	| "fallback_active_note"
	| "corrected_target"
	| "unresolved";

// Set when an entry declared a real SceneId that resolved to one scene, but the
// quoted Original/Target text was not found there AND was found verbatim in
// exactly one other scene — the classic "AI reused a stale scene id from the
// chat thread" failure. Surfaced for explicit author confirmation; never
// auto-applied.
export interface ReviewProposedCorrection {
	declaredSceneId?: string;
	declaredPath: string;
	declaredNoteTitle: string;
	targetPath: string;
	targetNoteTitle: string;
	targetSceneId?: string;
	reason: string;
}

export type ReviewVerificationStatus =
	| "exact"
	| "multiple"
	| "none"
	| "advisory"
	| "note_unresolved";

export type ReviewSweepStatus = "in_progress" | "completed" | "cleaned" | "ended_early";

// A sweep the author has finished but not yet acknowledged or cleaned. Held
// by the review store and read by core (the session axis), the orchestrators,
// and the panel, so the shape lives here rather than in the store.
export interface CompletedSweepState {
	batchId: string;
	completedAt: number;
	currentNoteIndex: number;
	notePaths: string[];
	startedAt: number;
	// Whether `startedAt` is a genuine sweep start. A guided sweep records one;
	// the per-session completion fallback does not — it only knows when the note
	// was parsed. Consumers must not report a duration when this is false.
	hasSweepStart: boolean;
	totalSuggestions: number;
}

export interface ReviewImportSuggestionResult {
	suggestion: ReviewSuggestion;
	resolvedPath?: string;
	resolvedNoteTitle?: string;
	routeStatus: ReviewRouteStatus;
	routeStrategy: ReviewRouteStrategy;
	routeReason: string;
	verificationStatus: ReviewVerificationStatus;
	verificationReason: string;
	proposedCorrection?: ReviewProposedCorrection;
}

export interface ReviewImportNoteGroup {
	filePath: string;
	fileName: string;
	sceneId?: string;
	suggestions: ReviewImportSuggestionResult[];
	memos: SceneMemo[];
	exactCount: number;
	declaredCount: number;
	inferredCount: number;
	exactInferredCount: number;
	advisoryCount: number;
	unresolvedCount: number;
	mismatchCount: number;
	isReady: boolean;
}

// A memo the importer could not place anywhere. A routed memo (SceneId / Note /
// Path) whose hint resolves to nothing, or an unrouted memo in a batch with no
// destination at all. Surfaced in the launcher so an editorial letter never
// vanishes silently; never written to a note.
export interface ReviewUnroutedMemo {
	memo: SceneMemo;
	reason: string;
}

export interface ReviewImportSummary {
	totalSuggestions: number;
	// Memos parsed from the batch, and how many of them landed in a group. A
	// batch can be memo-only (an editorial letter with no line edits), so the
	// import gates must count routed memos, not just suggestions — see
	// hasImportableEntries.
	totalMemos: number;
	totalRoutedMemos: number;
	totalMatchedScenes: number;
	totalResolvedScenes: number;
	totalUnresolvedScenes: number;
	totalMismatches: number;
	totalExactMatches: number;
	totalDeclaredRoutes: number;
	totalInferredRoutes: number;
	totalAdvisoryOnly: number;
	totalUnresolvedMatches: number;
}

export interface ReviewImportBatch {
	targetSnapshot?: { key: string; label: string | null; paths: string[]; unavailableReason?: string };
	batchId: string;
	contentHash: string;
	createdAt: number;
	rawText: string;
	results: ReviewImportSuggestionResult[];
	groups: ReviewImportNoteGroup[];
	unroutedMemos: ReviewUnroutedMemo[];
	summary: ReviewImportSummary;
}

// The single rule for "is there anything here to import". A suggestion counts
// whether or not it routed (the launcher explains unmatched ones); a memo
// counts only once it has a destination, because an unplaced memo has no note
// to be written into.
export function hasImportableEntries(summary: ReviewImportSummary): boolean {
	return summary.totalSuggestions > 0 || summary.totalRoutedMemos > 0;
}

// True when nothing in the batch names a destination, so the whole paste
// belongs to the note the author is looking at. Memos count as well as
// suggestions: a memo-only batch whose memos carry SceneIds has already been
// routed scene by scene, and collapsing it onto the current note would file
// every memo in the wrong place.
export function isLocalNoteBatch(batch: ReviewImportBatch): boolean {
	const hasRouting = (routing: ReviewSuggestionRouting | undefined): boolean =>
		Boolean(routing?.sceneId || routing?.note || routing?.path || routing?.scene);
	if (batch.results.some((result) => hasRouting(result.suggestion.routing))) {
		return false;
	}
	const memos = [...batch.groups.flatMap((group) => group.memos), ...batch.unroutedMemos.map((entry) => entry.memo)];
	return !memos.some((memo) => hasRouting(memo.routing));
}

export interface ClearedSceneTally {
	totalSuggestions: number;
	accepted: number;
	rejected: number;
	rewritten: number;
}

export interface ReviewSweepRegistryEntry {
	separateReview?: boolean;
	batchId: string;
	contentHash: string;
	activeBookLabel?: string;
	activeBookSourceFolder?: string;
	cleanedAt?: number;
	endedAt?: number;
	editorialRevisionUpdatedNotePaths?: string[];
	importedAt: number;
	importedNotePaths: string[];
	currentNotePath?: string;
	sceneOrder: string[];
	status: ReviewSweepStatus;
	totalSuggestions: number;
	updatedAt: number;
	// Direct applications are inferred from prose while the block exists. Keep
	// only their Studio IDs so the author can refresh even after cleanup.
	studioAcceptedIds?: string[];
	// Frozen decision counts. Live-updated while the batch's review blocks are
	// still present in the manuscript; preserved at their last known value once
	// the batch is cleaned (block removed or replaced) so Recent Reviews keeps
	// historical stats instead of resetting to zero.
	acceptedCount?: number;
	rejectedCount?: number;
	rewrittenCount?: number;
	deferredCount?: number;
	// Decisions of scenes this pass was cleaned from while others still carry it,
	// by note path. The counts above are the scenes' own plus these.
	clearedTallies?: Record<string, ClearedSceneTally>;
	// The editor's Word file this pass was imported from, kept in the vault so
	// the author's replies can be written into a copy of it. `editor` is the
	// name Word gives their changes.
	wordMemoLinks?: { path: string; sceneId?: string; ids: string[]; fingerprints: string[] }[];
	wordSource?: { path: string; editor: string; digest?: string };
	// When the author last saved a response to this pass, letter or Word file.
	responseSavedAt?: number;
	// The contributor the author moved this pass to, when its notes name
	// someone else. Applied whenever the pass's notes are read.
	contributorId?: string;
}

// Reserve only the generated pilot ID format. Legacy imports may have
// arbitrary names starting with "external-".
export function isExternalReviewPass(batchId?: string, entry?: { separateReview?: boolean } | null): boolean {
	if (entry?.separateReview) return true;
	return !!batchId && /^external-batch-[0-9a-z]+-[0-9a-f]{8}$/.test(batchId);
}
