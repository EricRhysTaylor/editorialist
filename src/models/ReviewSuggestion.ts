import type { AppliedChange } from "../core/AppliedChange";
import type { SceneContextRef } from "../core/SceneContext";
import type {
	ContributorKind,
	ParsedContributorReference,
	ReviewerResolutionStatus,
	ReviewerType,
} from "./ContributorProfile";

export const SUPPORTED_REVIEW_OPERATIONS = ["edit", "move", "cut", "condense", "expand"] as const;

export type SupportedReviewOperationType = (typeof SUPPORTED_REVIEW_OPERATIONS)[number];

export const SUPPORTED_REVIEW_OPERATION_LABELS: Record<SupportedReviewOperationType, string> = {
	edit: "Edit",
	move: "Move",
	cut: "Cut",
	condense: "Condense",
	expand: "Expand",
};

export type ReviewStatus = "pending" | "accepted" | "rejected" | "deferred" | "unresolved" | "rewritten";

// Lifecycle for a query memo (kind:"query"). "open" is the implicit default
// (no persisted decision). "resolved" also strips the %%query:…%% marker from the
// scene note; "dismissed" leaves the note untouched. Persisted in data.json's
// authorQueryDecisions index, reconciled onto the parsed memo at session build.
export type AuthorQueryStatus = "open" | "resolved" | "dismissed";

// "approximate": the target text no longer exists verbatim, but a uniquely
// similar passage was located — almost always the author's own rewrite of the
// passage the suggestion pointed at. Approximate targets carry offsets (so the
// card can jump/reveal for side-by-side comparison) but never enable apply;
// the author decides via Mark as rewritten / Reject.
// "formatting": the passage was found, but writing the suggestion over it would
// split or drop the author's italics or bold. It carries offsets for jump and
// reveal, never enables apply, and the author makes the change by hand.
export type MatchType = "exact" | "multiple" | "none" | "already_applied" | "approximate" | "formatting";

export type ReviewPlacement = "before" | "after";

export type ReviewExecutionMode = "direct" | "advisory";

export interface ReviewContributor {
	id: string;
	displayName: string;
	kind: ContributorKind;
	reviewerType: ReviewerType;
	provider?: string;
	model?: string;
	reviewerId?: string;
	resolutionStatus: ReviewerResolutionStatus;
	suggestedReviewerIds: string[];
	raw: ParsedContributorReference;
}

export interface ReviewSourceRef {
	// Scoped to the Word document retained for this batch.
	wordCommentId?: string;
	studioId?: string;
	blockIndex: number;
	entryIndex: number;
	startOffset?: number;
	endOffset?: number;
	// The import batch this entry was parsed out of, stamped at parse time from
	// the enclosing review block's `BatchId:` metadata. A scene note may hold
	// blocks from several batches at once, so per-suggestion attribution is the
	// only correct source for "which sweep does this decision belong to" —
	// asking the note for a single current batch collapses every decision onto
	// one batch. Undefined for a raw (never-imported) block, which carries no
	// batch stamp at all.
	batchId?: string;
	// How many entries of the same import batch say exactly the same before this
	// one in the note. Undefined for the first, which is nearly every entry.
	twin?: number;
}

export interface ReviewTargetRef {
	text: string;
	startOffset?: number;
	endOffset?: number;
	matchType?: MatchType;
	reason?: string;
}

export interface RelocationResolution {
	targetResolved: boolean;
	anchorResolved: boolean;
	alreadyApplied?: boolean;
	targetStart?: number;
	targetEnd?: number;
	anchorStart?: number;
	anchorEnd?: number;
	placement?: ReviewPlacement;
	canApply: boolean;
	reason?: string;
}

export interface ReviewSuggestionLocation {
	primary?: ReviewTargetRef;
	target?: ReviewTargetRef;
	anchor?: ReviewTargetRef;
	relocation?: RelocationResolution;
}

export interface ReviewSuggestionRouting {
	sceneId?: string;
	note?: string;
	path?: string;
	scene?: string;
}

export interface ReviewSuggestionBase<T extends SupportedReviewOperationType, P> {
	id: string;
	operation: T;
	status: ReviewStatus;
	contributor: ReviewContributor;
	source: ReviewSourceRef;
	location: ReviewSuggestionLocation;
	routing?: ReviewSuggestionRouting;
	why?: string;
	// Passages in other scenes the reviewer says bear on this one, from the
	// entry's optional `Context:` field — verbatim fragments in the anchor
	// grammar. Shown beside the suggestion; never applied.
	context?: SceneContextRef[];
	executionMode: ReviewExecutionMode;
	// What the entry said, when matching replaced the payload with the passage it
	// found in the note. A saved acceptance is filed under these words: once the
	// edit is in, the same entry no longer finds that passage.
	parsedParts?: string[];
	// The change saved with this entry's acceptance, when it was read from the saved data.
	acceptedChange?: AppliedChange;
	payload: P;
}

export interface EditSuggestionPayload {
	original: string;
	revised: string;
}

export interface MoveSuggestionPayload {
	target: string;
	anchor: string;
	placement: ReviewPlacement;
}

export interface CutSuggestionPayload {
	target: string;
}

export interface CondenseTargetAnchorPair {
	start: string;
	end: string;
}

export interface CondenseSuggestionPayload {
	target: string;
	suggestion?: string;
	// When set, the AI emitted anchor fragments instead of the full verbatim
	// passage. The matcher locates each anchor independently and resolves the
	// span [start anchor's startOffset, end anchor's endOffset], then writes
	// the verbatim slice back into `target` so downstream consumers stay
	// unchanged. Parser leaves `target` empty when anchors are present.
	targetAnchors?: CondenseTargetAnchorPair;
}

// EXPAND mirrors CONDENSE: a target passage and an optional replacement. Where
// CONDENSE tightens, EXPAND develops or slows a beat. Advisory mode (no
// `suggestion`) is the dominant case — most expand feedback is "develop this"
// rather than finished prose — so EXPAND deliberately omits CONDENSE's
// anchor-pair shape, which exists only to elide long middle prose.
export interface ExpandSuggestionPayload {
	target: string;
	suggestion?: string;
}

export type EditSuggestion = ReviewSuggestionBase<"edit", EditSuggestionPayload>;
export type MoveSuggestion = ReviewSuggestionBase<"move", MoveSuggestionPayload>;
export type CutSuggestion = ReviewSuggestionBase<"cut", CutSuggestionPayload>;
export type CondenseSuggestion = ReviewSuggestionBase<"condense", CondenseSuggestionPayload>;
export type ExpandSuggestion = ReviewSuggestionBase<"expand", ExpandSuggestionPayload>;

export type ReviewSuggestion = EditSuggestion | MoveSuggestion | CutSuggestion | CondenseSuggestion | ExpandSuggestion;

// A SceneMemo is advisory, non-mutating commentary rendered in the Comments
// card — it has no accept/apply lifecycle, unlike a ReviewSuggestion. `kind`
// discriminates passive editorial notes ("memo") from author queries
// ("query"): a hidden `%%query: …%%` marker the author left in the prose, stripped
// before review and answered by the model. Query memos carry question/answer/
// recommendation instead of strengths/issues/body, and pin to the top of the
// card. Routing (scene attachment) is shared by both kinds.
export interface SceneMemo {
	id: string;
	kind: "memo" | "query";
	contributor: ReviewContributor;
	source: ReviewSourceRef;
	routing?: ReviewSuggestionRouting;
	strengths?: string;
	issues?: string;
	body?: string;
	question?: string;
	answer?: string;
	recommendation?: string;
	// Query lifecycle (kind:"query" only); undefined on plain memos and treated
	// as "open". Reconciled from the persisted authorQueryDecisions index.
	status?: AuthorQueryStatus;
}

export interface ReviewSession {
	notePath: string;
	hasReviewBlock: boolean;
	parsedAt: number;
	suggestions: ReviewSuggestion[];
	memos: SceneMemo[];
}

export interface ParsedReviewBlock {
	startOffset: number;
	endOffset: number;
	source: "fenced" | "raw";
}

export interface ParsedReviewDocument {
	blockCount: number;
	blocks: ParsedReviewBlock[];
	suggestions: ReviewSuggestion[];
	memos: SceneMemo[];
}

export function isEditSuggestion(suggestion: ReviewSuggestion): suggestion is EditSuggestion {
	return suggestion.operation === "edit";
}

export function isMoveSuggestion(suggestion: ReviewSuggestion): suggestion is MoveSuggestion {
	return suggestion.operation === "move";
}

export function isCutSuggestion(suggestion: ReviewSuggestion): suggestion is CutSuggestion {
	return suggestion.operation === "cut";
}

export function isCondenseSuggestion(suggestion: ReviewSuggestion): suggestion is CondenseSuggestion {
	return suggestion.operation === "condense";
}

export function isExpandSuggestion(suggestion: ReviewSuggestion): suggestion is ExpandSuggestion {
	return suggestion.operation === "expand";
}
