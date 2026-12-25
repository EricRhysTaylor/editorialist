import type {
	CondenseSuggestion,
	CutSuggestion,
	EditSuggestion,
	ExpandSuggestion,
	InsertionRecord,
	MoveSuggestion,
	RelocationResolution,
	ReviewStatus,
	ReviewSuggestion,
	ReviewTargetRef,
} from "../models/ReviewSuggestion";
import { anchorEditBody, rewriteAnchorEdit } from "./AnchorDirective";
import { keepsPunctuationChange } from "./AcceptedChange";
import { FORMATTING_CONFLICT_REASON, FORMATTING_KEPT_REASON, planEmphasisReplacement } from "./EmphasisCarry";
import { createSuggestionApplyPlan, getSuggestionPrimaryTarget, getSuggestionSignatureParts } from "./OperationSupport";
import { findApproximateMatch, findExactMatches, findFuzzyMatches, normalizeMatchText } from "./TextMatching";

interface TextResolution {
	matchCount: number;
	target: ReviewTargetRef;
}

// Where the revised text sits in the note, under byte-exact or
// quote/dash/whitespace-tolerant matching; null when it is not there.
//
// For an open suggestion this decides "already reflected in the manuscript",
// which marks the suggestion accepted without the author acting on it. So the
// revised text must appear exactly once: a phrase that appears twice could be
// anywhere and says nothing about this suggestion, and the card stays open for
// the author to decide. A suggestion the author already accepted only needs a
// place to show, so it takes the first occurrence, as it always has.
function findAppliedRange(noteText: string, target: string, alreadyAccepted: boolean): { startOffset: number; endOffset: number } | null {
	const exact = findExactMatches(noteText, target);
	const fuzzy = findFuzzyMatches(noteText, target);
	if (!alreadyAccepted && (exact.length > 1 || fuzzy.length > 1)) {
		return null;
	}
	const start = exact[0];
	if (start !== undefined) {
		return { startOffset: start, endOffset: start + target.length };
	}
	const range = fuzzy[0];
	return range ? { startOffset: range.startOffset, endOffset: range.endOffset } : null;
}

function countMatches(noteText: string, text: string): number {
	return Math.max(findExactMatches(noteText, text).length, findFuzzyMatches(noteText, text).length);
}

type OperationMatcher = (noteText: string, suggestion: ReviewSuggestion) => ReviewSuggestion;

export class MatchEngine {
	private readonly operationMatchers: Record<ReviewSuggestion["operation"], OperationMatcher> = {
		edit: (noteText, suggestion) => this.resolveEditSuggestion(noteText, suggestion as EditSuggestion),
		move: (noteText, suggestion) => this.resolveMoveSuggestion(noteText, suggestion as MoveSuggestion),
		cut: (noteText, suggestion) => this.resolveCutSuggestion(noteText, suggestion as CutSuggestion),
		condense: (noteText, suggestion) => this.resolveCondenseSuggestion(noteText, suggestion as CondenseSuggestion),
		expand: (noteText, suggestion) => this.resolveExpandSuggestion(noteText, suggestion as ExpandSuggestion),
	};

	matchSuggestions(noteText: string, suggestions: ReviewSuggestion[]): ReviewSuggestion[] {
		return suggestions.map((suggestion) => this.matchSuggestion(noteText, suggestion));
	}

	matchSuggestion(noteText: string, suggestion: ReviewSuggestion): ReviewSuggestion {
		return this.operationMatchers[suggestion.operation](noteText, suggestion);
	}

	/**
	 * Whether the passage a suggestion would change stands in the note as it did
	 * before the suggestion was applied. `parsed` is the suggestion before matching,
	 * `matched` after it. A passage found inside the new wording is part of the
	 * applied change, not the old text. An edit that adds text next to a paragraph
	 * leaves that paragraph as it was, so the added text decides instead;
	 * `insertion` is where it went in.
	 */
	hasOriginalText(noteText: string, parsed: ReviewSuggestion, matched: ReviewSuggestion, insertion?: InsertionRecord): boolean {
		if (matched.operation === "move") {
			return Boolean(matched.location.relocation?.canApply);
		}
		const body = parsed.operation === "edit" && (matched.parsedParts || insertion) ? anchorEditBody(parsed.payload.original, parsed.payload.revised) : null;
		if (body) {
			return !this.isInserted(noteText, body, insertion);
		}
		const target = getSuggestionPrimaryTarget(matched);
		const { startOffset, endOffset } = target ?? {};
		if ((target?.matchType !== "exact" && target?.matchType !== "formatting") || startOffset === undefined || endOffset === undefined) {
			return false;
		}
		const revised = matched.operation === "edit" ? matched.payload.revised : matched.operation === "cut" ? "" : matched.payload.suggestion;
		if (!revised) {
			return true;
		}
		// The words are the same before and after, so finding them decides nothing. A
		// payload that matching took from the note is not the old text to compare with.
		const kept = matched.parsedParts ? null : keepsPunctuationChange(noteText, startOffset, endOffset, target.text, revised);
		if (kept !== null) {
			return !kept;
		}
		return ![
			...findExactMatches(noteText, revised).map((start) => ({ startOffset: start, endOffset: start + revised.length })),
			...findFuzzyMatches(noteText, revised),
		].some((range) => range.startOffset <= startOffset && endOffset <= range.endOffset);
	}

	/** Whether text added next to a paragraph is still in the note, wherever the author has written since. */
	private isInserted(noteText: string, body: string, insertion?: InsertionRecord): boolean {
		const copies = countMatches(noteText, body);
		if (copies > (insertion?.copies ?? 0)) return true;
		if (!insertion) return false;
		if (countMatches(noteText, insertion.revised) > 0) return true;
		// The author may have changed a few words of it since, where it went in.
		const similar = findApproximateMatch(noteText, body);
		return similar !== null
			&& countMatches(noteText, insertion.revised.replace(body, () => noteText.slice(similar.startOffset, similar.endOffset))) > 0;
	}

	private resolveEditSuggestion(noteText: string, suggestion: EditSuggestion): EditSuggestion {
		const rewritten = this.rewriteForAnchorDirective(noteText, suggestion);
		const effective = rewritten ?? suggestion;

		if (effective.payload.original === effective.payload.revised) {
			return {
				...effective,
				status: this.preserveTerminalStatus(effective.status, "unresolved"),
				location: {
					primary: {
						text: effective.payload.original,
						matchType: "none",
						reason: "Original and revised text are identical. Check this suggestion.",
					},
				},
			};
		}

		const resolution = this.resolveTextTarget(
			noteText,
			effective.payload.original,
			effective.payload.revised,
			effective.status === "accepted",
		);

		const target = rewritten && resolution.target.matchType === "exact"
			? { ...resolution.target, reason: rewritten.directiveReason }
			: resolution.target;

		return {
			...effective,
			status: this.resolveSuggestionStatus(effective.status, resolution),
			location: {
				primary: this.guardFormatting(noteText, target, effective.payload.revised),
			},
		};
	}

	private rewriteForAnchorDirective(
		noteText: string,
		suggestion: EditSuggestion,
	): (EditSuggestion & { directiveReason: string }) | null {
		// Once it is in, the directive could point at a paragraph written since, or at none.
		const saved = suggestion.status === "accepted" ? suggestion.insertion : undefined;
		const rewrite = saved ?? rewriteAnchorEdit(noteText, suggestion.payload.original, suggestion.payload.revised);
		if (!rewrite) {
			return null;
		}
		const { original, revised } = rewrite;
		const body = anchorEditBody(suggestion.payload.original, suggestion.payload.revised) ?? "";

		return {
			...suggestion,
			parsedParts: suggestion.parsedParts ?? getSuggestionSignatureParts(suggestion),
			insertion: saved ?? { original, revised, copies: countMatches(noteText, body) },
			payload: { original, revised },
			directiveReason: "reason" in rewrite ? rewrite.reason : "",
		};
	}

	private resolveMoveSuggestion(noteText: string, suggestion: MoveSuggestion): MoveSuggestion {
		const targetResolution = this.resolveTextTarget(noteText, suggestion.payload.target);
		const anchorResolution = this.resolveTextTarget(noteText, suggestion.payload.anchor);
		const relocation = this.resolveRelocation(
			noteText,
			targetResolution.target,
			anchorResolution.target,
			suggestion.payload.placement,
		);

		const resolved: MoveSuggestion = {
			...suggestion,
			status: this.preserveTerminalStatus(
				suggestion.status,
				relocation.alreadyApplied ? "accepted" : relocation.canApply ? "pending" : "unresolved",
			),
			location: {
				target: targetResolution.target,
				anchor: anchorResolution.target,
				relocation,
			},
		};
		// A located move that would split the author's italics or bold stays
		// open for a hand edit instead of offering an apply that would break it.
		if (relocation.canApply && !createSuggestionApplyPlan(noteText, resolved)) {
			return {
				...resolved,
				location: { ...resolved.location, relocation: { ...relocation, canApply: false, reason: FORMATTING_CONFLICT_REASON } },
			};
		}
		return resolved;
	}

	private resolveCutSuggestion(noteText: string, suggestion: CutSuggestion): CutSuggestion {
		const resolution = this.resolveTextTarget(noteText, suggestion.payload.target);

		return {
			...suggestion,
			status: this.resolveSuggestionStatus(suggestion.status, resolution),
			location: {
				target: this.guardFormatting(noteText, resolution.target, ""),
			},
		};
	}

	private resolveCondenseSuggestion(noteText: string, suggestion: CondenseSuggestion): CondenseSuggestion {
		const anchors = suggestion.payload.targetAnchors;
		if (anchors) {
			return this.resolveCondenseAnchorPair(noteText, suggestion, anchors);
		}

		const resolution = this.resolveTextTarget(
			noteText,
			suggestion.payload.target,
			suggestion.payload.suggestion,
			suggestion.status === "accepted",
		);

		return {
			...suggestion,
			status: this.resolveSuggestionStatus(suggestion.status, resolution),
			location: {
				target: this.guardFormatting(noteText, resolution.target, suggestion.payload.suggestion),
			},
		};
	}

	// EXPAND resolves like a non-anchor CONDENSE: locate the verbatim target, and
	// pass the optional expanded `suggestion` as the alternate so an already-applied
	// expansion (target gone, longer version present) is detected.
	private resolveExpandSuggestion(noteText: string, suggestion: ExpandSuggestion): ExpandSuggestion {
		const resolution = this.resolveTextTarget(
			noteText,
			suggestion.payload.target,
			suggestion.payload.suggestion,
			suggestion.status === "accepted",
		);

		return {
			...suggestion,
			status: this.resolveSuggestionStatus(suggestion.status, resolution),
			location: {
				target: this.guardFormatting(noteText, resolution.target, suggestion.payload.suggestion),
			},
		};
	}

	// Anchor-pair condense: the AI emitted "<start>" → "<end>" instead of the
	// full verbatim passage. We resolve each anchor independently. If both land
	// unambiguously and the start precedes the end, the resolved span runs from
	// the start anchor's startOffset to the end anchor's endOffset, and we
	// rewrite payload.target to that slice so the apply path matches against
	// the actual manuscript text rather than the anchor expression.
	private resolveCondenseAnchorPair(
		noteText: string,
		suggestion: CondenseSuggestion,
		anchors: { start: string; end: string },
	): CondenseSuggestion {
		const startResolution = this.resolveTextTarget(noteText, anchors.start);
		const endResolution = this.resolveTextTarget(noteText, anchors.end);

		const failureTarget = this.buildAnchorFailureTarget(
			suggestion.payload.target,
			startResolution.target,
			endResolution.target,
		);
		if (failureTarget) {
			return {
				...suggestion,
				status: this.preserveTerminalStatus(suggestion.status, "unresolved"),
				location: { target: failureTarget },
			};
		}

		const startOffset = startResolution.target.startOffset;
		const endOffset = endResolution.target.endOffset;
		if (startOffset === undefined || endOffset === undefined || startOffset >= endOffset) {
			return {
				...suggestion,
				status: this.preserveTerminalStatus(suggestion.status, "unresolved"),
				location: {
					target: {
						text: suggestion.payload.target,
						matchType: "none",
						reason: "Closing anchor does not follow opening anchor in the manuscript.",
					},
				},
			};
		}

		const resolvedText = noteText.slice(startOffset, endOffset);

		return {
			...suggestion,
			status: this.preserveTerminalStatus(suggestion.status, "pending"),
			parsedParts: suggestion.parsedParts ?? getSuggestionSignatureParts(suggestion),
			payload: {
				...suggestion.payload,
				target: resolvedText,
			},
			location: {
				target: this.guardFormatting(noteText, {
					text: resolvedText,
					startOffset,
					endOffset,
					matchType: "exact",
					reason: "Resolved from opening and closing anchors.",
				}, suggestion.payload.suggestion),
			},
		};
	}

	private buildAnchorFailureTarget(
		rawTarget: string,
		startTarget: ReviewTargetRef,
		endTarget: ReviewTargetRef,
	): ReviewTargetRef | null {
		const startBad = startTarget.matchType !== "exact" || startTarget.startOffset === undefined;
		const endBad = endTarget.matchType !== "exact" || endTarget.endOffset === undefined;
		if (!startBad && !endBad) {
			return null;
		}

		const reasons: string[] = [];
		if (startBad) {
			reasons.push(`Opening anchor: ${startTarget.reason ?? "not found"}`);
		}
		if (endBad) {
			reasons.push(`Closing anchor: ${endTarget.reason ?? "not found"}`);
		}

		return {
			text: rawTarget,
			matchType: "none",
			reason: reasons.join(" "),
		};
	}

	private resolveRelocation(
		noteText: string,
		target: ReviewTargetRef,
		anchor: ReviewTargetRef,
		placement?: "before" | "after",
	): RelocationResolution {
		const targetResolved =
			target.matchType === "exact" && target.startOffset !== undefined && target.endOffset !== undefined;
		const anchorResolved =
			anchor.matchType === "exact" && anchor.startOffset !== undefined && anchor.endOffset !== undefined;

		if (!targetResolved) {
			return {
				targetResolved: false,
				anchorResolved,
				anchorStart: anchor.startOffset,
				anchorEnd: anchor.endOffset,
				placement,
				canApply: false,
				reason: this.describeMoveSideFailure("source", target),
			};
		}

		if (!anchorResolved) {
			return {
				targetResolved: true,
				anchorResolved: false,
				targetStart: target.startOffset,
				targetEnd: target.endOffset,
				placement,
				canApply: false,
				reason: this.describeMoveSideFailure("destination", anchor),
			};
		}

		if (
			target.startOffset === undefined ||
			target.endOffset === undefined ||
			anchor.startOffset === undefined ||
			anchor.endOffset === undefined
		) {
			return {
				targetResolved,
				anchorResolved,
				placement,
				canApply: false,
				reason: "Move resolution is incomplete.",
			};
		}

		const overlaps = !(target.endOffset <= anchor.startOffset || anchor.endOffset <= target.startOffset);
		if (overlaps) {
			return {
				targetResolved: true,
				anchorResolved: true,
				targetStart: target.startOffset,
				targetEnd: target.endOffset,
				anchorStart: anchor.startOffset,
				anchorEnd: anchor.endOffset,
				placement,
				canApply: false,
				reason: "Target and anchor overlap in the manuscript.",
			};
		}

		const alreadyApplied = this.isRelocationAlreadyApplied(
			noteText,
			target.startOffset,
			target.endOffset,
			anchor.startOffset,
			anchor.endOffset,
			placement,
		);
		if (alreadyApplied) {
			return {
				targetResolved: true,
				anchorResolved: true,
				alreadyApplied: true,
				targetStart: target.startOffset,
				targetEnd: target.endOffset,
				anchorStart: anchor.startOffset,
				anchorEnd: anchor.endOffset,
				placement,
				canApply: false,
				reason: placement ? `Move already reflected ${placement} anchor.` : "Move already reflected in the manuscript.",
			};
		}

		return {
			targetResolved: true,
			anchorResolved: true,
			targetStart: target.startOffset,
			targetEnd: target.endOffset,
			anchorStart: anchor.startOffset,
			anchorEnd: anchor.endOffset,
			placement,
			canApply: true,
			reason: placement ? `Ready to move target ${placement} anchor.` : "Ready to move target.",
		};
	}

	// A move has two distinct sides — the "source" (text to move) and the
	// "destination" (the anchor it lands next to). When one fails to resolve the
	// reviewer needs to know WHICH side is the problem; the bare per-target reason
	// ("Text not found in the manuscript.") is identical for both and hid that.
	private describeMoveSideFailure(side: "source" | "destination", ref: ReviewTargetRef): string {
		const what = side === "source" ? "the text to move" : "the destination text";
		if (ref.matchType === "multiple") {
			return `Found ${what} more than once in the manuscript, so it can't be located unambiguously.`;
		}
		return `Couldn't find ${what} in the manuscript.`;
	}

	private isRelocationAlreadyApplied(
		noteText: string,
		targetStart: number,
		targetEnd: number,
		anchorStart: number,
		anchorEnd: number,
		placement?: "before" | "after",
	): boolean {
		if (placement === "after") {
			if (anchorEnd > targetStart) {
				return false;
			}

			return /^\s*$/.test(noteText.slice(anchorEnd, targetStart));
		}

		if (targetEnd > anchorStart) {
			return false;
		}

		return /^\s*$/.test(noteText.slice(targetEnd, anchorStart));
	}

	// `alreadyAccepted`: the author has accepted this suggestion, so finding its
	// revised text only places the card; it decides nothing (see findAppliedRange).
	private resolveTextTarget(noteText: string, text: string, alternateText?: string, alreadyAccepted = false): TextResolution {
		// Add-only-edit short-circuit. When the revised text is a strict superset
		// of the original (revised contains original as substring + extra content)
		// AND the revised text already appears in the manuscript, the edit has
		// already been applied. Without this check the original would still match
		// as a substring of the revised text — exact would win and re-applying
		// would duplicate the added content. Detection uses fuzzy matching so
		// punctuation/whitespace drift between AI output and manuscript doesn't
		// hide a legitimate "already applied" state. For an open suggestion the
		// original must also not stand on its own anywhere else in the note: a
		// bare original there may be the passage this suggestion meant.
		if (
			alternateText
			&& alternateText.length > text.length
			&& alternateText.includes(text)
		) {
			const range = findAppliedRange(noteText, alternateText, alreadyAccepted);
			const originalElsewhere = !alreadyAccepted
				&& findFuzzyMatches(noteText, text).length > findFuzzyMatches(alternateText, text).length;
			if (range && !originalElsewhere) {
				return {
					matchCount: 0,
					target: {
						text,
						startOffset: range.startOffset,
						endOffset: range.endOffset,
						matchType: "already_applied",
						reason: "Suggestion appears to already be applied.",
					},
				};
			}
		}

		const matches = findExactMatches(noteText, text);

		if (matches.length === 1) {
			const startOffset = matches[0];
			if (startOffset !== undefined) {
				return {
					matchCount: 1,
					target: {
						text,
						startOffset,
						endOffset: startOffset + text.length,
						matchType: "exact",
						reason: "Exact match found in the manuscript.",
					},
				};
			}
		}

		if (matches.length > 1) {
			return {
				matchCount: matches.length,
				target: {
					text,
					matchType: "multiple",
					reason: "Multiple exact matches found.",
				},
			};
		}

		// Byte-exact match failed. Try a quote/dash/whitespace-tolerant pass
		// before giving up — AIs frequently emit curly quotes, em-dashes, or
		// collapsed whitespace that wouldn't match a manuscript with straight
		// punctuation.
		const fuzzyRanges = findFuzzyMatches(noteText, text);
		if (fuzzyRanges.length === 1) {
			const range = fuzzyRanges[0];
			if (range) {
				return {
					matchCount: 1,
					target: {
						text,
						startOffset: range.startOffset,
						endOffset: range.endOffset,
						matchType: "exact",
						reason: "Match found once differences in quotes, dashes, spacing or italics were set aside.",
					},
				};
			}
		}
		if (fuzzyRanges.length > 1) {
			return {
				matchCount: fuzzyRanges.length,
				target: {
					text,
					matchType: "multiple",
					reason: "Multiple matches found once differences in quotes, dashes, spacing or italics were set aside.",
				},
			};
		}

		// Already-applied detection: when the AI's revised text appears in the
		// manuscript (byte-exact or under fuzzy normalization), the edit/condense/expand
		// is in place. Particularly important for condense, where AFTER text is
		// a multi-line paraphrase — byte-exact matching is fragile to any drift.
		if (alternateText) {
			const range = findAppliedRange(noteText, alternateText, alreadyAccepted);
			if (range) {
				return {
					matchCount: 0,
					target: {
						text,
						startOffset: range.startOffset,
						endOffset: range.endOffset,
						matchType: "already_applied",
						reason: "Suggestion may already be applied.",
					},
				};
			}
		}

		// Similarity fallback: the target is gone verbatim, but a uniquely
		// similar passage exists — almost always the author's own rewrite of
		// the passage this suggestion pointed at. Surface it as an
		// "approximate" target WITH offsets so the card can jump/reveal for a
		// side-by-side read, but never as an applicable match (apply paths all
		// require matchType "exact"); the author decides via Mark as
		// rewritten / Reject.
		const approximate = findApproximateMatch(noteText, text);
		if (approximate) {
			return {
				matchCount: 1,
				target: {
					text,
					startOffset: approximate.startOffset,
					endOffset: approximate.endOffset,
					matchType: "approximate",
					reason: `Passage appears rewritten — showing the closest match (${Math.round(approximate.similarity * 100)}% similar). Compare, then mark as rewritten or reject.`,
				},
			};
		}

		return {
			matchCount: 0,
			target: {
				text,
				matchType: "none",
				reason: "Text not found in the manuscript.",
			},
		};
	}

	// A located passage whose replacement would split or drop the author's
	// italics or bold stays visible but cannot be applied: the author makes that
	// change by hand. When the formatting carries over, the card says so.
	private guardFormatting(noteText: string, target: ReviewTargetRef, replacement: string | undefined): ReviewTargetRef {
		if (replacement === undefined || target.matchType !== "exact" || target.startOffset === undefined || target.endOffset === undefined) {
			return target;
		}
		const planned = planEmphasisReplacement(noteText, target.startOffset, target.endOffset, replacement);
		if (planned === null) {
			return { ...target, matchType: "formatting", reason: FORMATTING_CONFLICT_REASON };
		}
		return planned.text === replacement ? target : { ...target, reason: [target.reason, FORMATTING_KEPT_REASON].filter(Boolean).join(" ") };
	}

	private preserveTerminalStatus(currentStatus: ReviewStatus, nextStatus: ReviewStatus): ReviewStatus {
		return currentStatus === "accepted" || currentStatus === "rejected" || currentStatus === "deferred" || currentStatus === "rewritten"
			? currentStatus
			: nextStatus;
	}

	private resolveSuggestionStatus(currentStatus: ReviewStatus, resolution: TextResolution): ReviewStatus {
		if (resolution.target.matchType === "already_applied") {
			return this.preserveTerminalStatus(currentStatus, "accepted");
		}

		return this.preserveTerminalStatus(currentStatus, resolution.matchCount === 1 ? "pending" : "unresolved");
	}

	normalizeText(value: string): string {
		return normalizeMatchText(value);
	}
}
