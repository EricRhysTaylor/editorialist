// Host contract for the extracted review state machine.
//
// The state machine (ReviewStateMachine) is side-effectful: it mutates the
// editor, fires Notice, calls app.commands, writes decorations, and persists
// store + registry changes. Rather than reach for those collaborators
// directly, it depends only on this host interface, which main.ts adapts to
// the live plugin. The same interface is what RecordingReviewStateMachineHost
// implements when replaying golden traces.
//
// This module is production code and ships in the bundle. The trace
// vocabulary (HOST_OPS) the recording host types its log against is test-only
// and lives in tests/scaffolds/ReviewStateMachineHostOps.ts.
// The test-only characterization data (golden traces, ordering invariants,
// extraction checklist) used to live alongside this contract in a
// "ReviewStateMachineScaffold" file; it now lives in
// tests/scaffolds/ReviewStateMachineScaffold.ts.

import type { AppliedChange } from "../AppliedChange";
import type { ReviewSuggestion } from "../../models/ReviewSuggestion";

// ── Host contract ────────────────────────────────────────────────────────
export interface ReviewStateMachineHost {
	// — store (mutable review state) —
	store: {
		getSession(): ReviewSession | null;
		getCompletedSweep(): CompletedSweepState | null;
		selectSuggestion(id: string | null): void;
		updateSuggestionStatus(id: string, status: ReviewSuggestion["status"]): void;
		// Within the extracted state machine this is only ever called with null
		// (undo clears the completed sweep); narrowed to keep the main.ts
		// adapter type-safe without exposing the full CompletedSweepState shape.
		setCompletedSweep(value: null): void;
		setGuidedSweep(value: GuidedSweepState | null): void;
	};

	// — focused store reads the traversal/handoff logic depends on —
	// (kept as focused host methods rather than exposing store.getState()) —
	getSelectedSuggestionId(): string | null; // = this.store.getState().selectedSuggestionId
	getGuidedSweep(): GuidedSweepState | null; // = this.store.getGuidedSweep()

	// — registry (persisted indexes; injected, never modified here) —
	registry: {
		captureReviewDecisionRollback(notePath: string, suggestion: ReviewSuggestion): () => void | Promise<void>;
		persistReviewDecision(
			notePath: string,
			suggestion: ReviewSuggestion,
			status: "accepted" | "rejected" | "rewritten" | "deferred",
			options: { persist: false; sessionId?: string; sessionStartedAt?: number; applied?: AppliedChange },
		): Promise<void>;
		clearPersistedReviewDecision(
			notePath: string,
			suggestion: ReviewSuggestion,
			options: { persist: false },
		): Promise<void>;
		syncReviewerSignalsForSession(
			session: ReviewSession | null,
			options: { persist: false; sessionId?: string; sessionStartedAt?: number },
		): Promise<void>;
		syncSceneInventoryForSession(session: ReviewSession | null): Promise<void>;
	};

	// — editor / Obsidian —
	getReviewNoteContext(): ReviewNoteContextLike | null;
	getActiveEditorView(): unknown;
	focusReviewLeaf(view: unknown): Promise<void>;
	executeEditorUndo(): boolean; // drives the active MarkdownView editor's undo(); returns whether the document changed
	notify(message: string): void; // wraps new Notice(...)

	// — guards / resolvers (atomic adapter methods) —
	canAcceptSuggestion(id: string): boolean;
	canRejectSuggestion(id: string): boolean;
	canMarkSuggestionRewritten(id: string): boolean;
	hasActiveReviewSession(): boolean;
	hasReviewSessionContext(): boolean;
	getReviewSession(): ReviewSession | null;
	getSuggestionById(id: string): ReviewSuggestion | null;
	getCurrentSessionTrackingContext(): { sessionId?: string; sessionStartedAt?: number };
	getPanelOnlyReviewStateForSession(session: ReviewSession | null): unknown;

	// — UI / reveal / decorations —
	revealSelectedSuggestion(): Promise<void>;
	revealSuggestionContext(id: string): Promise<void>;
	enterGuidedSweepHandoff(): Promise<void>;
	refreshSessionAfterAcceptedEdit(session: ReviewSession, suggestionId: string): void | Promise<void>;
	syncActiveEditorDecorations(): void;
	resyncSessionForActiveNote(): void;
	focusResolvedTarget(target: unknown): Promise<void>;

	// — mutable plugin fields (read AND write) —
	// Accessor functions, not a get/set property pair: a getter written on the
	// host object literal reads `this` as the literal itself, so
	// `return this.lastAppliedChange` recursed until the stack overflowed and
	// every Apply threw after its edit landed (shipped 1.0.3–1.3.5).
	getLastAppliedChange(): AppliedReviewChangeLike | null;
	setLastAppliedChange(value: AppliedReviewChangeLike | null): void;
	setActiveHighlight(range: { start: number; end: number } | null, tone: "muted" | null): void;
}

// Structural placeholders — real types live in models/state.
export interface ReviewSession {
	notePath: string;
	suggestions: ReviewSuggestion[];
}
export interface CompletedSweepState {
	batchId: string;
	currentNoteIndex: number;
	notePaths: string[];
	startedAt: number;
}
export interface GuidedSweepState {
	batchId: string;
	currentNoteIndex: number;
	notePaths: string[];
	startedAt: number;
}
export interface ReviewNoteContextLike {
	filePath: string;
	text: string;
	view: unknown;
}
export interface AppliedReviewChangeLike {
	start: number;
	end: number;
	notePath: string;
	suggestionId: string;
	textFingerprint: string;
}
