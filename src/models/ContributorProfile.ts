import type { SceneLinks } from "../core/review/SceneLinks";
import type { ManuscriptTarget } from "../core/ManuscriptTarget";
import type { AppliedChange } from "../core/AppliedChange";
import type { EditLedgerStore } from "../core/review/EditLedger";
import type { EditorialDeliveryStore } from "../core/EditorialDeliveries";
import type { RevisionPlanStore } from "../core/planning/RevisionPlan";
import type { ReviewSweepRegistryEntry } from "./ReviewImport";
import type { SupportedReviewOperationType } from "./ReviewSuggestion";
import type { ReviewStatusTally } from "../core/review/SweepCompletion";

export type ReviewerResolutionStatus = "exact" | "alias" | "suggested" | "unresolved" | "new";
export type ContributorKind = "human" | "ai";
export type HumanReviewerType =
	| "author"
	| "beta-reader"
	| "editor"
	| "developmental-editor"
	| "line-editor"
	| "copy-editor"
	| "publisher-editor"
	| "agent"
	| "sensitivity-reader";
export type AiReviewerType =
	| "ai-editor"
	| "ai-developmental-editor"
	| "ai-line-editor"
	| "ai-copy-editor";
export type ReviewerType = HumanReviewerType | AiReviewerType;
export type ContributorStrength =
	| "clarity"
	| "tone"
	| "pacing"
	| "dialogue"
	| "structure"
	| "character"
	| "worldbuilding"
	| "tightening";

// Explicit avatar choice made in the Edit contributor modal. Absent means
// "auto": derive the avatar from kind + provider/model brand detection.
export type ContributorAvatarOverride =
	| "person"
	| "generic-ai"
	| "openai"
	| "anthropic"
	| "gemini"
	| "grok";

export interface ReviewerStats {
	totalSuggestions: number;
	accepted: number;
	pending?: number;
	deferred: number;
	rejected: number;
	rewritten: number;
	unresolved: number;
	acceptedEdits?: number;
	acceptedMoves?: number;
}

export interface ContributorProfile {
	id: string;
	displayName: string;
	kind: ContributorKind;
	// Single-role fallback for review passes and legacy readers. An absent list
	// means a legacy profile. An empty list is an explicit choice of no roles.
	roles?: ReviewerType[];
	reviewerType: ReviewerType;
	aliases: string[];
	strengths?: ContributorStrength[];
	provider?: string;
	model?: string;
	avatar?: ContributorAvatarOverride;
	isStarred?: boolean;
	stats?: ReviewerStats;
	createdAt: number;
	updatedAt: number;
}

export interface ParsedContributorReference {
	rawName?: string;
	rawType?: string;
	rawProvider?: string;
	rawModel?: string;
}


export interface ReviewerSignalRecord {
	key: string;
	reviewerId: string;
	status: "accepted" | "pending" | "deferred" | "rejected" | "rewritten" | "unresolved";
	operation: SupportedReviewOperationType;
	sessionId?: string;
	sessionStartedAt?: number;
}

export interface PersistedReviewDecisionRecord {
	key: string;
	status: "accepted" | "deferred" | "rejected" | "rewritten";
	updatedAt: number;
	sessionId?: string;
	sessionStartedAt?: number;
	/** For an accepted suggestion: what it changed in the note, to tell when that was undone. */
	applied?: AppliedChange;
}

export interface SceneReviewRecord {
	sceneId?: string;
	notePath: string;
	noteTitle: string;
	bookLabel?: string;
	batchIds: string[];
	batchCount: number;
	// Derived from each suggestion's import stamp; absent on older inventories.
	batchTallies?: { version: 1; byBatch: Record<string, ReviewStatusTally> };
	pendingCount: number;
	unresolvedCount: number;
	deferredCount: number;
	acceptedCount: number;
	rejectedCount: number;
	rewrittenCount: number;
	status: "completed" | "cleaned" | "in_progress";
	lastUpdated: number;
	cleanedAt?: number;
}

// User-tunable plugin settings persisted alongside the review indices. Kept as
// a discrete object (rather than loose top-level fields) so the Configuration
// tab can grow without churning the EditorialistPluginData surface.
// Author-tunable inputs to the revision-effort estimate (editorialism mode).
// Drafting rate is creative words/hour, NOT typing speed. The scope/tier
// weighting lives in code defaults; these are the knobs authors actually vary.
export interface EditorialistEffortSettings {
	wordsPerNewScene: number;
	draftRateWordsPerHour: number;
	minutesPerDirective: number;
	dailyWritingHours: number;
}

export interface EditorialistSettings {
	manuscriptNames?: { version: 1; folders: Record<string, string> };
	// Absent only for migrated installations retaining their prior selection.
	manuscriptTarget?: ManuscriptTarget;
	// Optional explicit cut-folder path. Empty string means "unset" — cut-file
	// resolution then falls back to the active book's source folder, or the
	// scene's own folder. Stored verbatim; normalized at use time.
	cutFolderOverride: string;
	// Optional explicit manuscript/book folder. Empty string means "unset".
	// When Radial Timeline is not driving the active-book scope, this folder
	// becomes the scope root: the scene inventory and import routing are
	// confined to notes inside it, so non-RT authors (who have no Class: Scene
	// frontmatter) can still keep review tracking bounded to their manuscript.
	// Ignored while Radial Timeline supplies a scope. Normalized at use time.
	bookFolderOverride: string;
	// When true, the import flow also treats an Editorialist review block that an
	// AI wrote directly into a scene note (no clipboard round-trip) as an
	// importable batch: opening the launcher on such a note offers to formalize
	// the block in place — stamp it, register the sweep, and start review — using
	// the identical workflow the clipboard path uses. Default false so the
	// clipboard import remains the only ingestion path unless the author opts in.
	detectFileWrittenReviewBlocks: boolean;
	// Inputs to the editorialism revision-effort estimate.
	effort: EditorialistEffortSettings;
	// The author's name on the comments Editorialist writes into an editor's
	// Word file. Absent until the author first gives it.
	authorName?: string;
}

// A resolved/dismissed decision on a query memo (kind:"query"). Keyed by
// note path + question (see authorQueryKey). "open" is never stored — absence
// of a record means open. Separate from reviewDecisionIndex because queries
// have no operation/contributor signature to key on, and the suggestion index
// is guarded by invariants that require every key to resolve to a suggestion.
export interface AuthorQueryDecisionRecord {
	key: string;
	status: "resolved" | "dismissed";
	updatedAt: number;
}

// The author's reply to one item of an editor's pass: the answer to a query,
// or the reason for keeping a passage as written. Keyed by editorReplyKey.
export interface EditorReplyRecord {
	key: string;
	text: string;
	updatedAt: number;
}

export interface EditorialistPluginData {
	revisionPlans?: RevisionPlanStore;
	editorialDeliveries?: EditorialDeliveryStore;
	// The edit grid's record of each round, per book; see EditLedger.
	editLedger?: EditLedgerStore;
	version: number;
	// Schema marker for per-batch attribution in the reviewer-signal index AND
	// the review-decision index. 0 (or absent) means those indexes predate
	// per-suggestion batch ids: their records are stamped with a single
	// note-level sessionId (and signals are keyed without a batch segment).
	// Bumped to BATCH_ATTRIBUTION_VERSION once the one-time repair pass has run.
	// Kept separate from `version` because `version` is stamped by every save,
	// whereas this must only advance when the repair has actually completed.
	batchAttributionVersion: number;
	reviewerProfiles: ContributorProfile[];
	reviewerSignalIndex: Record<string, ReviewerSignalRecord>;
	reviewDecisionIndex: Record<string, PersistedReviewDecisionRecord>;
	authorQueryDecisions: Record<string, AuthorQueryDecisionRecord>;
	// Absent in data saved before replies existed.
	editorReplies?: Record<string, EditorReplyRecord>;
	sceneReviewIndex: Record<string, SceneReviewRecord>;
	sweepRegistry: Record<string, ReviewSweepRegistryEntry>;
	// Absent until a reviewed note's id changes or the note is deleted.
	sceneLinks?: SceneLinks;
	// By review: moves being added to its files. Absent once all are there.
	pendingSceneMoves?: Record<string, string[]>;
	settings: EditorialistSettings;
}
