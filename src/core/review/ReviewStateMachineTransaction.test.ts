// Partial-failure / transaction-safety tests for ReviewStateMachine.
//
// These do NOT use RecordingReviewStateMachineHost (that harness records op
// ORDER and is governed by the frozen golden traces). Instead a small
// STATEFUL host models the two authoritative sources of truth — the
// registry decision index and the UI store status — plus the derived
// projections (reviewer signals, scene inventory). It can throw on the
// first occurrence of a chosen host op. The assertions check that after a
// mid-sequence failure the store status and the persisted decision index
// agree with each other and with the pre-decision state (no SILENT
// divergence), and that the user was notified.

import { describe, it, expect } from "vitest";
import { ReviewStateMachine } from "./ReviewStateMachine";
import { MatchEngine } from "../MatchEngine";
import type {
	AppliedReviewChangeLike,
	GuidedSweepState,
	ReviewNoteContextLike,
	ReviewSession,
	ReviewStateMachineHost,
} from "./ReviewStateMachineHost";
import type { ReviewSuggestion } from "../../models/ReviewSuggestion";

type FailOp =
	| "store.updateSuggestionStatus"
	| "registry.persistReviewDecision"
	| "registry.syncReviewerSignalsForSession"
	| "registry.syncSceneInventoryForSession"
	| "refreshSessionAfterAcceptedEdit";

const contributor = {
	id: "c1",
	displayName: "R",
	kind: "ai" as const,
	reviewerType: "ai-editor" as const,
	resolutionStatus: "exact" as const,
	suggestedReviewerIds: [],
	raw: {},
};

function editOpen(id: string): ReviewSuggestion {
	return {
		id,
		operation: "edit",
		status: "pending",
		contributor,
		source: { blockIndex: 0, entryIndex: 0 },
		location: { primary: { text: "hello", startOffset: 0, endOffset: 5, matchType: "exact" } },
		executionMode: "direct",
		payload: { original: "hello", revised: "HELLO" },
	} as ReviewSuggestion;
}

interface StatefulHostConfig {
	failOnceAt?: FailOp;
	// Make the named compensation (an inverse registered during the decision)
	// throw once when the rollback replays it.
	failCompensationAt?: "registry.clearPersistedReviewDecision";
}

// Host with real in-memory authoritative + derived state.
class StatefulHost implements ReviewStateMachineHost {
	notices: string[] = [];
	persistedDecisions = new Map<string, string>(); // registry decision index
	storeStatuses = new Map<string, ReviewSuggestion["status"]>(); // UI store
	signalsReflect: Record<string, string> | null = null; // last synced snapshot
	inventoryReflect: Record<string, string> | null = null;
	private failed = new Set<FailOp>();
	private compensationFailed = false;
	private readonly suggestion: ReviewSuggestion;
	_lastAppliedChange: AppliedReviewChangeLike | null = null;

	constructor(private readonly config: StatefulHostConfig = {}) {
		this.suggestion = editOpen("s1");
		this.storeStatuses.set("s1", "pending");
	}

	private maybeFail(op: FailOp): void {
		if (this.config.failOnceAt === op && !this.failed.has(op)) {
			this.failed.add(op);
			throw new Error(`injected failure at ${op}`);
		}
	}

	private snapshot(): Record<string, string> {
		return Object.fromEntries(this.storeStatuses.entries());
	}

	private currentSession(): ReviewSession {
		return {
			notePath: "n.md",
			suggestions: [{ ...this.suggestion, status: this.storeStatuses.get("s1") ?? "pending" }],
		};
	}

	store = {
		getSession: (): ReviewSession | null => this.currentSession(),
		getCompletedSweep: () => null,
		selectSuggestion: (): void => {},
		updateSuggestionStatus: (id: string, status: ReviewSuggestion["status"]): void => {
			this.maybeFail("store.updateSuggestionStatus");
			this.storeStatuses.set(id, status);
		},
		setCompletedSweep: (): void => {},
		setGuidedSweep: (): void => {},
	};

	getSelectedSuggestionId(): string | null {
		return null;
	}
	getGuidedSweep(): GuidedSweepState | null {
		return null;
	}

	registry = {
		captureReviewDecisionRollback: (notePath: string, suggestion: ReviewSuggestion) => {
			const previous = this.persistedDecisions.get(suggestion.id);
			return async () => {
				await this.registry.clearPersistedReviewDecision(notePath, suggestion);
				if (previous !== undefined) this.persistedDecisions.set(suggestion.id, previous);
			};
		},
		persistReviewDecision: async (
			_notePath: string,
			suggestion: ReviewSuggestion,
			status: "accepted" | "rejected" | "rewritten" | "deferred",
		): Promise<void> => {
			this.maybeFail("registry.persistReviewDecision");
			this.persistedDecisions.set(suggestion.id, status);
		},
		clearPersistedReviewDecision: async (
			_notePath: string,
			suggestion: ReviewSuggestion,
		): Promise<void> => {
			if (this.config.failCompensationAt === "registry.clearPersistedReviewDecision" && !this.compensationFailed) {
				this.compensationFailed = true;
				throw new Error("injected failure in compensation registry.clearPersistedReviewDecision");
			}
			this.persistedDecisions.delete(suggestion.id);
		},
		syncReviewerSignalsForSession: async (): Promise<void> => {
			this.maybeFail("registry.syncReviewerSignalsForSession");
			this.signalsReflect = this.snapshot();
		},
		syncSceneInventoryForSession: async (): Promise<void> => {
			this.maybeFail("registry.syncSceneInventoryForSession");
			this.inventoryReflect = this.snapshot();
		},
	};

	getReviewNoteContext(): ReviewNoteContextLike | null {
		return {
			filePath: "n.md",
			text: "hello world",
			view: {
				editor: {
					offsetToPos: (offset: number) => ({ offset }),
					replaceRange: (): void => {},
					setSelection: (): void => {},
					scrollIntoView: (): void => {},
					focus: (): void => {},
					getValue: () => "HELLO world",
				},
			},
		};
	}
	getActiveEditorView(): unknown | null {
		return {};
	}
	async focusReviewLeaf(): Promise<void> {}
	executeEditorUndo(): boolean {
		return true;
	}
	notify(message: string): void {
		this.notices.push(message);
	}
	canAcceptSuggestion(): boolean {
		return true;
	}
	canRejectSuggestion(): boolean {
		return true;
	}
	canDefer = true;
	canDeferSuggestion(): boolean {
		return this.canDefer;
	}
	canMarkSuggestionRewritten(): boolean {
		return true;
	}
	hasReviewSessionContext(): boolean {
		return true;
	}
	getReviewSession(): ReviewSession | null {
		return this.currentSession();
	}
	getSuggestionById(id: string): ReviewSuggestion | null {
		return id === "s1"
			? { ...this.suggestion, status: this.storeStatuses.get("s1") ?? "pending" }
			: null;
	}
	getCurrentSessionTrackingContext(): { sessionId?: string; sessionStartedAt?: number } {
		return { sessionId: "sess", sessionStartedAt: 1 };
	}
	getPanelOnlyReviewStateForSession(): unknown | null {
		return null;
	}
	async revealSelectedSuggestion(): Promise<void> {}
	async revealSuggestionContext(): Promise<void> {}
	async enterGuidedSweepHandoff(): Promise<void> {}
	refreshSessionAfterAcceptedEdit(): void {
		this.maybeFail("refreshSessionAfterAcceptedEdit");
	}
	syncActiveEditorDecorations(): void {}
	resyncSessionForActiveNote(): void {}
	async focusResolvedTarget(): Promise<void> {}
	getLastAppliedChange(): AppliedReviewChangeLike | null {
		return this._lastAppliedChange;
	}
	setLastAppliedChange(value: AppliedReviewChangeLike | null): void {
		this._lastAppliedChange = value;
	}
	setActiveHighlight(): void {}
}

// After a failed decision the two authoritative sources of truth must agree
// AND match the pre-decision "pending" state, and the user must have been
// told.
function expectRolledBackToPending(host: StatefulHost): void {
	expect(host.storeStatuses.get("s1")).toBe("pending");
	expect(host.persistedDecisions.has("s1")).toBe(false);
	// A clean rollback is reported as one; the softened wording is reserved
	// for the case where an inverse itself failed (tested separately).
	expect(host.notices.at(-1)).toContain("your changes were rolled back");
}

describe("ReviewStateMachine — transaction safety on partial failure", () => {
	it("registry persist OK then store update fails -> decision rolled back, no divergence", async () => {
		const host = new StatefulHost({ failOnceAt: "store.updateSuggestionStatus" });
		const sm = new ReviewStateMachine(host);
		await sm.rejectSuggestion("s1");
		// persist had committed "rejected"; the failed store update must not
		// leave the decision index ahead of the store.
		expectRolledBackToPending(host);
	});

	it("a compensation that throws is not reported as a rollback", async () => {
		const host = new StatefulHost({
			failOnceAt: "store.updateSuggestionStatus",
			failCompensationAt: "registry.clearPersistedReviewDecision",
		});
		const sm = new ReviewStateMachine(host);
		await sm.rejectSuggestion("s1");
		// The inverse of the persisted decision threw, so the decision index
		// still says "rejected" while the store never left "pending". The
		// notice must say so instead of claiming a clean revert.
		expect(host.storeStatuses.get("s1")).toBe("pending");
		expect(host.persistedDecisions.get("s1")).toBe("rejected");
		expect(host.notices.at(-1)).toContain("not every change could be rolled back");
		expect(host.notices.at(-1)).not.toContain("your changes were rolled back");
	});

	it("store update OK then reviewer-signal sync fails -> store + decision reverted, signals reconciled", async () => {
		const host = new StatefulHost({ failOnceAt: "registry.syncReviewerSignalsForSession" });
		const sm = new ReviewStateMachine(host);
		await sm.rejectSuggestion("s1");
		expectRolledBackToPending(host);
		// reconcile re-ran signals against the reverted state.
		expect(host.signalsReflect).toEqual({ s1: "pending" });
	});

	it("reviewer-signal sync OK then scene-inventory sync fails -> reverted + projections reconciled", async () => {
		const host = new StatefulHost({ failOnceAt: "registry.syncSceneInventoryForSession" });
		const sm = new ReviewStateMachine(host);
		await sm.rejectSuggestion("s1");
		expectRolledBackToPending(host);
		expect(host.signalsReflect).toEqual({ s1: "pending" });
		expect(host.inventoryReflect).toEqual({ s1: "pending" });
	});

	it("defer: partial failure rolls back the same way", async () => {
		const host = new StatefulHost({ failOnceAt: "registry.syncSceneInventoryForSession" });
		const sm = new ReviewStateMachine(host);
		await sm.deferSuggestion("s1");
		expectRolledBackToPending(host);
	});

	it("defers nothing when the suggestion can't be decided now", async () => {
		const host = new StatefulHost({});
		host.canDefer = false;
		await new ReviewStateMachine(host).deferSuggestion("s1");
		expect(host.persistedDecisions.size).toBe(0);
		expect(host.storeStatuses.get("s1")).toBe("pending");
	});

	it("rewrite: partial failure rolls back the same way", async () => {
		const host = new StatefulHost({ failOnceAt: "store.updateSuggestionStatus" });
		const sm = new ReviewStateMachine(host);
		await sm.markSuggestionRewritten("s1");
		expectRolledBackToPending(host);
	});

	it("accepted-edit refresh failure -> edit stays undoable, acceptance recorded, user notified", async () => {
		const host = new StatefulHost({ failOnceAt: "refreshSessionAfterAcceptedEdit" });
		const sm = new ReviewStateMachine(host);
		const result = await sm.applySuggestionById("s1", { highlightMode: "muted" });
		// The committed editor edit is reported and remains undoable.
		expect(result).toEqual({ start: 0, end: 5, suggestionId: "s1" });
		expect(host.getLastAppliedChange()?.suggestionId).toBe("s1");
		expect(host.getLastAppliedChange()?.notePath).toBe("n.md");
		// The edit is in the note, so its record must say accepted, not an earlier decision.
		expect(host.persistedDecisions.get("s1")).toBe("accepted");
		expect(host.notices.length).toBeGreaterThan(0);
	});

	it("happy path is unaffected: reject with no injected failure commits cleanly", async () => {
		const host = new StatefulHost();
		const sm = new ReviewStateMachine(host);
		await sm.rejectSuggestion("s1");
		expect(host.storeStatuses.get("s1")).toBe("rejected");
		expect(host.persistedDecisions.get("s1")).toBe("rejected");
		expect(host.signalsReflect).toEqual({ s1: "rejected" });
		expect(host.inventoryReflect).toEqual({ s1: "rejected" });
		expect(host.notices).toEqual([]);
	});
});


describe("native Undo regression — completion follows the restored manuscript", () => {
	it("reopens the accepted suggestion before matching the restored original", async () => {
		const host = new StatefulHost();
		host.storeStatuses.set("s1", "accepted");
		host.persistedDecisions.set("s1", "accepted");
		host._lastAppliedChange = { notePath: "n.md", suggestionId: "s1", start: 0, end: 5, textFingerprint: "fp" };
		// The real matcher preserves terminal decisions. A status left accepted
		// here keeps the panel complete even after the editor restores "hello".
		host.resyncSessionForActiveNote = () => {
			const refreshed = new MatchEngine().matchSuggestions("hello world", host.store.getSession()!.suggestions);
			host.storeStatuses.set("s1", refreshed[0]!.status);
		};
		await new ReviewStateMachine(host).undoLastAppliedSuggestion();
		expect(host.storeStatuses.get("s1")).toBe("pending");
		expect(host.inventoryReflect).toEqual({ s1: "pending" });
		expect(host.persistedDecisions.has("s1")).toBe(false);
		expect(host.getLastAppliedChange()).toBeNull();
		expect(host.notices).toEqual(["Applied change undone."]);
	});

	it("keeps the accepted decision when the editor cannot undo", async () => {
		const host = new StatefulHost();
		host.storeStatuses.set("s1", "accepted");
		host.persistedDecisions.set("s1", "accepted");
		host._lastAppliedChange = { notePath: "n.md", suggestionId: "s1", start: 0, end: 5, textFingerprint: "fp" };
		host.executeEditorUndo = () => false;
		await new ReviewStateMachine(host).undoLastAppliedSuggestion();
		expect(host.storeStatuses.get("s1")).toBe("accepted");
		expect(host.persistedDecisions.get("s1")).toBe("accepted");
		expect(host.getLastAppliedChange()).not.toBeNull();
	});
});


describe("failed decisions preserve earlier deferrals", () => {
	it.each(["rejectSuggestion", "markSuggestionRewritten", "deferSuggestion", "markSuggestionsRewritten"] as const)(
		"%s restores the stored deferral after inventory failure",
		async (action) => {
			const host = new StatefulHost({ failOnceAt: "registry.syncSceneInventoryForSession" });
			host.storeStatuses.set("s1", "deferred");
			host.persistedDecisions.set("s1", "deferred");
			const machine = new ReviewStateMachine(host);
			if (action === "markSuggestionsRewritten") await machine[action](["s1"]);
			else await machine[action]("s1");
			expect(host.storeStatuses.get("s1")).toBe("deferred");
			expect(host.persistedDecisions.get("s1")).toBe("deferred");
			expect(host.signalsReflect).toEqual({ s1: "deferred" });
			expect(host.inventoryReflect).toEqual({ s1: "deferred" });
			expect(host.notices.at(-1)).toContain("your changes were rolled back");
		},
	);
});
