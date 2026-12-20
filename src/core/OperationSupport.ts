import {
	isCondenseSuggestion,
	isCutSuggestion,
	isEditSuggestion,
	isExpandSuggestion,
	isMoveSuggestion,
	type CondenseSuggestion,
	type CutSuggestion,
	type EditSuggestion,
	type ExpandSuggestion,
	type MoveSuggestion,
	type ReviewSuggestion,
	type ReviewTargetRef,
} from "../models/ReviewSuggestion";
import { countEmphasisDefects, widenToWrappingEmphasis } from "./Emphasis";
import { planEmphasisReplacement } from "./EmphasisCarry";
import { normalizeMatchText } from "./TextMatching";
import { isOpenStatus, isTerminalStatus } from "./status/ReviewStatusModel";

export interface ReviewCopyBlock {
	body: string;
	label: string;
}

export interface ReviewApplyPlan {
	from: number;
	focusEnd?: number;
	focusStart?: number;
	text: string;
	to: number;
}

export type ReviewSuggestionPresentationTone = "active" | "muted";

interface OperationSupport<T extends ReviewSuggestion> {
	canApply: (suggestion: T) => boolean;
	createApplyPlan: (noteText: string, suggestion: T) => ReviewApplyPlan | null;
	getCopyBlocks: (suggestion: T) => ReviewCopyBlock[];
	getPrimaryTarget: (suggestion: T) => ReviewTargetRef | undefined;
	getReason: (suggestion: T) => string;
	getSignatureParts: (suggestion: T) => string[];
}

// CONDENSE and EXPAND carry an optional `suggestion` payload; without it the
// parser marks them advisory (SuggestionParser.parse{Condense,Expand}Suggestion)
// and canApply is false *permanently* — there is no replacement prose for the
// plugin to write, however well the target resolves. The old wording ("not
// directly applicable yet") implied a resolution worth waiting for and left
// authors hunting for an Apply that never arrives, so the reason names the two
// terminal exits instead: rewrite it yourself, or reject it.
function advisoryReason(targetReason: string | undefined, guidance: string): string {
	return targetReason ? `${targetReason} ${guidance}` : guidance;
}

const operationSupport: {
	[K in ReviewSuggestion["operation"]]: OperationSupport<Extract<ReviewSuggestion, { operation: K }>>;
} = {
	edit: {
		canApply: (suggestion: EditSuggestion) =>
			suggestion.executionMode === "direct" &&
			Boolean(
				suggestion.location.primary &&
					suggestion.location.primary.matchType === "exact" &&
					suggestion.location.primary.startOffset !== undefined &&
					suggestion.location.primary.endOffset !== undefined &&
					suggestion.payload.revised,
			),
		createApplyPlan: (noteText: string, suggestion: EditSuggestion) => {
			const match = suggestion.location.primary;
			if (
				!match ||
				match.startOffset === undefined ||
				match.endOffset === undefined ||
				match.matchType !== "exact"
			) {
				return null;
			}

			// The span pointed at must be the original — either byte-identical OR
			// fuzzy-equivalent (quotes/dashes/whitespace normalized). The match
			// engine may have located this via fuzzy matching when the AI emitted
			// curly punctuation that differs from the manuscript's; we trust that
			// resolution rather than rejecting the apply over a punctuation drift.
			const existingText = noteText.slice(match.startOffset, match.endOffset);
			if (
				existingText !== suggestion.payload.original
				&& normalizeMatchText(existingText) !== normalizeMatchText(suggestion.payload.original)
			) {
				return null;
			}

			return planEmphasisReplacement(noteText, match.startOffset, match.endOffset, suggestion.payload.revised);
		},
		getCopyBlocks: (suggestion: EditSuggestion) => [
			{ label: "Original", body: suggestion.payload.original },
			{ label: "Revised", body: suggestion.payload.revised },
		],
		getPrimaryTarget: (suggestion: EditSuggestion) => suggestion.location.primary,
		getReason: (suggestion: EditSuggestion) => suggestion.location.primary?.reason ?? "Awaiting edit resolution.",
		getSignatureParts: (suggestion: EditSuggestion) => [
			suggestion.payload.original,
			suggestion.payload.revised,
		],
	},
	move: {
		canApply: (suggestion: MoveSuggestion) =>
			suggestion.executionMode === "direct" && Boolean(suggestion.location.relocation?.canApply),
		createApplyPlan: (noteText: string, suggestion: MoveSuggestion) => {
			const relocation = suggestion.location.relocation;
			if (!relocation?.canApply) {
				return null;
			}

			const { anchorStart, anchorEnd } = relocation;
			if (
				relocation.targetStart === undefined ||
				relocation.targetEnd === undefined ||
				anchorStart === undefined ||
				anchorEnd === undefined
			) {
				return null;
			}
			// A whole italic or bold phrase travels with its own markers.
			const { from: targetStart, to: targetEnd } = widenToWrappingEmphasis(noteText, relocation.targetStart, relocation.targetEnd);

			const targetText = noteText.slice(targetStart, targetEnd);
			if (
				targetText !== suggestion.payload.target
				&& normalizeMatchText(targetText) !== normalizeMatchText(suggestion.payload.target)
			) {
				return null;
			}

			// Verify the DESTINATION too, not just the source. A move rewrites the
			// whole document, so a stale anchor silently drops the passage beside
			// whatever text now occupies those offsets — the one way an apply could
			// land somewhere the reviewer never pointed at. Tolerate the same
			// quote/dash/whitespace drift the other operations do: the match engine
			// may itself have resolved this anchor fuzzily, and a strict compare
			// would reject every such move.
			const anchorText = noteText.slice(anchorStart, anchorEnd);
			if (
				anchorText !== suggestion.payload.anchor
				&& normalizeMatchText(anchorText) !== normalizeMatchText(suggestion.payload.anchor)
			) {
				return null;
			}

			const removedLength = targetEnd - targetStart;
			const withoutTarget = noteText.slice(0, targetStart) + noteText.slice(targetEnd);
			let adjustedAnchorStart = anchorStart;
			let adjustedAnchorEnd = anchorEnd;

			if (targetStart < anchorStart) {
				adjustedAnchorStart -= removedLength;
				adjustedAnchorEnd -= removedLength;
			}

			const insertOffset =
				suggestion.payload.placement === "before" ? adjustedAnchorStart : adjustedAnchorEnd;
			const normalizedTargetText = targetText.replace(/^\n+|\n+$/g, "");
			const beforeContext = withoutTarget.slice(0, insertOffset);
			const afterContext = withoutTarget.slice(insertOffset);
			const prefix =
				beforeContext.length === 0
					? ""
					: beforeContext.endsWith("\n\n")
						? ""
						: beforeContext.endsWith("\n")
							? "\n"
							: "\n\n";
			const suffix =
				afterContext.length === 0
					? ""
					: afterContext.startsWith("\n\n")
						? ""
						: afterContext.startsWith("\n")
							? "\n"
							: "\n\n";
			const insertedText = `${prefix}${normalizedTargetText}${suffix}`;
			const focusStart = insertOffset + prefix.length;
			const focusEnd = focusStart + normalizedTargetText.length;

			const text = withoutTarget.slice(0, insertOffset) + insertedText + withoutTarget.slice(insertOffset);
			// The moved passage keeps its own formatting; a move that takes only
			// one side of an italic or bold phrase would split it.
			if (countEmphasisDefects(text) > countEmphasisDefects(noteText)) {
				return null;
			}
			return {
				from: 0,
				to: noteText.length,
				text,
				focusStart,
				focusEnd,
			};
		},
		getCopyBlocks: (suggestion: MoveSuggestion) => [
			{ label: "Move this text", body: suggestion.payload.target },
			{
				label:
					suggestion.payload.placement === "after"
						? "Place it after this"
						: "Place it before this",
				body: suggestion.payload.anchor,
			},
		],
		getPrimaryTarget: (suggestion: MoveSuggestion) =>
			suggestion.location.target ?? suggestion.location.anchor,
		getReason: (suggestion: MoveSuggestion) =>
			suggestion.location.relocation?.reason ??
			suggestion.location.target?.reason ??
			suggestion.location.anchor?.reason ??
			"Awaiting move resolution.",
		getSignatureParts: (suggestion: MoveSuggestion) => [
			suggestion.payload.target,
			suggestion.payload.anchor,
			suggestion.payload.placement,
		],
	},
	cut: {
		canApply: (suggestion: CutSuggestion) =>
			suggestion.executionMode === "direct" &&
			Boolean(
				suggestion.location.target &&
					suggestion.location.target.matchType === "exact" &&
					suggestion.location.target.startOffset !== undefined &&
					suggestion.location.target.endOffset !== undefined,
			),
		createApplyPlan: (noteText: string, suggestion: CutSuggestion) => {
			const target = suggestion.location.target;
			if (
				!target ||
				target.startOffset === undefined ||
				target.endOffset === undefined ||
				target.matchType !== "exact"
			) {
				return null;
			}

			const existingText = noteText.slice(target.startOffset, target.endOffset);
			if (
				existingText !== suggestion.payload.target
				&& normalizeMatchText(existingText) !== normalizeMatchText(suggestion.payload.target)
			) {
				return null;
			}

			return planEmphasisReplacement(noteText, target.startOffset, target.endOffset, "");
		},
		getCopyBlocks: (suggestion: CutSuggestion) => [{ label: "Target", body: suggestion.payload.target }],
		getPrimaryTarget: (suggestion: CutSuggestion) => suggestion.location.target,
		getReason: (suggestion: CutSuggestion) => suggestion.location.target?.reason ?? "Awaiting cut resolution.",
		getSignatureParts: (suggestion: CutSuggestion) => [suggestion.payload.target],
	},
	condense: {
		canApply: (suggestion: CondenseSuggestion) =>
			suggestion.executionMode === "direct" &&
			Boolean(
				suggestion.payload.suggestion &&
					suggestion.location.target &&
					suggestion.location.target.matchType === "exact" &&
					suggestion.location.target.startOffset !== undefined &&
					suggestion.location.target.endOffset !== undefined,
			),
		createApplyPlan: (noteText: string, suggestion: CondenseSuggestion) => {
			if (!suggestion.payload.suggestion) {
				return null;
			}

			const target = suggestion.location.target;
			if (
				!target ||
				target.startOffset === undefined ||
				target.endOffset === undefined ||
				target.matchType !== "exact"
			) {
				return null;
			}

			const existingText = noteText.slice(target.startOffset, target.endOffset);
			if (
				existingText !== suggestion.payload.target
				&& normalizeMatchText(existingText) !== normalizeMatchText(suggestion.payload.target)
			) {
				return null;
			}

			return planEmphasisReplacement(noteText, target.startOffset, target.endOffset, suggestion.payload.suggestion);
		},
		getCopyBlocks: (suggestion: CondenseSuggestion) => [
			{ label: "Condense this", body: suggestion.payload.target },
			...(suggestion.payload.suggestion
				? [{ label: "Suggested version", body: suggestion.payload.suggestion }]
				: []),
		],
		getPrimaryTarget: (suggestion: CondenseSuggestion) => suggestion.location.target,
		getReason: (suggestion: CondenseSuggestion) => {
			if (suggestion.executionMode === "advisory") {
				return advisoryReason(
					suggestion.location.target?.reason,
					"No tightened prose to apply — condense the passage yourself and mark it rewritten, or reject it.",
				);
			}

			return suggestion.location.target?.reason ?? "Awaiting condense resolution.";
		},
		getSignatureParts: (suggestion: CondenseSuggestion) => [
			suggestion.payload.target,
			suggestion.payload.suggestion ?? "",
		],
	},
	expand: {
		canApply: (suggestion: ExpandSuggestion) =>
			suggestion.executionMode === "direct" &&
			Boolean(
				suggestion.payload.suggestion &&
					suggestion.location.target &&
					suggestion.location.target.matchType === "exact" &&
					suggestion.location.target.startOffset !== undefined &&
					suggestion.location.target.endOffset !== undefined,
			),
		createApplyPlan: (noteText: string, suggestion: ExpandSuggestion) => {
			if (!suggestion.payload.suggestion) {
				return null;
			}

			const target = suggestion.location.target;
			if (
				!target ||
				target.startOffset === undefined ||
				target.endOffset === undefined ||
				target.matchType !== "exact"
			) {
				return null;
			}

			const existingText = noteText.slice(target.startOffset, target.endOffset);
			if (
				existingText !== suggestion.payload.target
				&& normalizeMatchText(existingText) !== normalizeMatchText(suggestion.payload.target)
			) {
				return null;
			}

			return planEmphasisReplacement(noteText, target.startOffset, target.endOffset, suggestion.payload.suggestion);
		},
		getCopyBlocks: (suggestion: ExpandSuggestion) => [
			{ label: "Expand this", body: suggestion.payload.target },
			...(suggestion.payload.suggestion
				? [{ label: "Suggested version", body: suggestion.payload.suggestion }]
				: []),
		],
		getPrimaryTarget: (suggestion: ExpandSuggestion) => suggestion.location.target,
		getReason: (suggestion: ExpandSuggestion) => {
			if (suggestion.executionMode === "advisory") {
				return advisoryReason(
					suggestion.location.target?.reason,
					"No expanded prose to apply — develop the beat yourself and mark it rewritten, or reject it.",
				);
			}

			return suggestion.location.target?.reason ?? "Awaiting expand resolution.";
		},
		getSignatureParts: (suggestion: ExpandSuggestion) => [
			suggestion.payload.target,
			suggestion.payload.suggestion ?? "",
		],
	},
};

export function getSuggestionPrimaryTarget(suggestion: ReviewSuggestion): ReviewTargetRef | undefined {
	return operationSupport[suggestion.operation].getPrimaryTarget(suggestion as never);
}

export function getSuggestionAnchorTarget(suggestion: ReviewSuggestion): ReviewTargetRef | undefined {
	return isMoveSuggestion(suggestion) ? suggestion.location.anchor : undefined;
}

export function getSuggestionReason(suggestion: ReviewSuggestion): string {
	if (suggestion.status === "accepted") {
		if (suggestion.location.relocation?.alreadyApplied) {
			return "Already moved into place.";
		}

		const targets = [suggestion.location.primary, suggestion.location.target, suggestion.location.anchor];
		if (targets.some((target) => target?.matchType === "already_applied")) {
			return "Already reflected in the manuscript.";
		}

		return "Accepted into the manuscript.";
	}

	if (isImplicitlyAcceptedSuggestion(suggestion)) {
		return "Already removed from the scene.";
	}

	if (suggestion.status === "rejected") {
		return "Rejected for this review session.";
	}

	if (suggestion.status === "rewritten") {
		return "Rewritten by the author.";
	}

	if (suggestion.status === "deferred") {
		return "Deferred in this review pass.";
	}

	return operationSupport[suggestion.operation].getReason(suggestion as never);
}

export function getSuggestionCopyBlocks(suggestion: ReviewSuggestion): ReviewCopyBlock[] {
	return operationSupport[suggestion.operation].getCopyBlocks(suggestion as never);
}

export function getEffectiveSuggestionStatus(suggestion: ReviewSuggestion): ReviewSuggestion["status"] {
	if (isImplicitlyAcceptedSuggestion(suggestion)) {
		return "accepted";
	}

	return suggestion.status;
}

// A suggestion is "implicitly accepted" when its open status (pending /
// unresolved) coincides with the original target being absent from the
// manuscript: the user has either applied the suggestion verbatim, manually
// revised that passage past recognition, or the AI's original text was never
// there to begin with. In any case the work for this suggestion is done — the
// sweep should treat it as resolved so completion can fire.
//
// Originally cut-only. Extended to all operations because users hit the same
// "everything is done but the sweep won't wrap" problem with edits/condenses/
// moves whose originals were already revised away.
export function isImplicitlyAcceptedSuggestion(suggestion: ReviewSuggestion): boolean {
	if (suggestion.status !== "pending" && suggestion.status !== "unresolved") {
		return false;
	}

	const target = getSuggestionPrimaryTarget(suggestion);
	if (target?.matchType === "already_applied") {
		return true;
	}

	// For cut operations, "text not found" legitimately means the cut already
	// happened — the target is gone from the manuscript, so the work is done.
	// For edit/condense/expand/move, "not found" instead means the AI's Original/Target
	// snippet didn't match (punctuation drift, paraphrase, quote wrapping, etc.).
	// Treating those as accepted silently completes the sweep and hides edits
	// the user never acted on.
	// Every "not found" target the matcher produces is typed matchType "none",
	// so decide on the type, never on the wording of the reason.
	if (suggestion.operation === "cut") {
		return target?.matchType === "none";
	}

	return false;
}

export function isSuggestionOpen(suggestion: ReviewSuggestion): boolean {
	return isOpenStatus(getEffectiveSuggestionStatus(suggestion));
}

export function getSuggestionPresentationTone(suggestion: ReviewSuggestion): ReviewSuggestionPresentationTone {
	return isTerminalStatus(getEffectiveSuggestionStatus(suggestion)) ? "muted" : "active";
}


export function canApplySuggestionDirectly(suggestion: ReviewSuggestion): boolean {
	return operationSupport[suggestion.operation].canApply(suggestion as never);
}

export function createSuggestionApplyPlan(noteText: string, suggestion: ReviewSuggestion): ReviewApplyPlan | null {
	return operationSupport[suggestion.operation].createApplyPlan(noteText, suggestion as never);
}

export function getSuggestionSignatureParts(suggestion: ReviewSuggestion): string[] {
	return operationSupport[suggestion.operation].getSignatureParts(suggestion as never);
}

export { isCondenseSuggestion, isCutSuggestion, isEditSuggestion, isExpandSuggestion, isMoveSuggestion };
