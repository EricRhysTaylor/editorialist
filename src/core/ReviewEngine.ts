import { noteContainsReviewBlock, reviewsOutsideNote } from "./ReviewBlockFormat";
import type { ReviewSession, ReviewSuggestion } from "../models/ReviewSuggestion";
import { findAppliedChange, sameStart, type AppliedChange } from "./AppliedChange";
import { getLegacyContributorSignatureKind } from "./ContributorIdentity";
import { getSuggestionSignatureParts } from "./OperationSupport";
import type { MatchEngine } from "./MatchEngine";
import { maskNonProse } from "./TextMatching";
import type { SuggestionParser } from "./SuggestionParser";

export class ReviewEngine {
	// Parse the package separately. Only the manuscript has editable offsets.
	externalBlocks?: (path: string) => string[];

	/**
	 * What the saved data says of a suggestion the author accepted: "accepted", or "pending" once the
	 * change was undone in the note, with the change itself. The registry, which owns that data, sets it.
	 */
	savedAcceptance: ((notePath: string, noteText: string, suggestion: ReviewSuggestion) => { status: "accepted" | "pending"; change?: AppliedChange } | null) | null = null;

	constructor(
		private readonly parser: SuggestionParser,
		private readonly matchEngine: MatchEngine,
	) {}

	/** Whether a scene has feedback to review, inside the note or kept beside it. */
	hasReviewBlock(notePath: string, noteText: string): boolean {
		return noteContainsReviewBlock(noteText) || reviewsOutsideNote(noteText, this.externalBlocks?.(notePath) ?? []).length > 0;
	}

	buildSession(notePath: string, noteText: string, previousSession?: ReviewSession | null): ReviewSession {
		const parsedDocument = this.parser.parse(noteText);
		for (const block of reviewsOutsideNote(noteText, this.externalBlocks?.(notePath) ?? [])) {
			const extra = this.parser.parse(block);
			const index = parsedDocument.blockCount++;
			for (const item of [...extra.suggestions, ...extra.memos]) {
				delete item.source.startOffset;
				delete item.source.endOffset;
				item.source.blockIndex = index;
				item.id = `external:${item.source.batchId}:${item.id}`;
			}
			parsedDocument.suggestions.push(...extra.suggestions);
			parsedDocument.memos.push(...extra.memos);
		}
		const reconciledSuggestions = this.reconcileSuggestions(parsedDocument.suggestions, previousSession);
		const resolvedSuggestions = this.match(
			noteText,
			parsedDocument.blocks,
			// Once a change is in the note, matching alone often can't tell it was made.
			reconciledSuggestions.map((suggestion) => {
				const saved = this.savedAcceptance?.(notePath, noteText, suggestion);
				return saved ? { ...suggestion, status: saved.status, acceptedChange: saved.change } : suggestion;
			}),
		);

		return {
			notePath,
			hasReviewBlock: parsedDocument.blockCount > 0,
			parsedAt: Date.now(),
			suggestions: this.finalizeStatuses(resolvedSuggestions),
			memos: parsedDocument.memos,
		};
	}

	refreshSuggestions(noteText: string, suggestions: ReviewSuggestion[]): ReviewSuggestion[] {
		const parsedDocument = this.parser.parse(noteText);
		return this.finalizeStatuses(this.match(noteText, parsedDocument.blocks, suggestions));
	}

	private match(
		noteText: string,
		blocks: Array<{ startOffset: number; endOffset: number }>,
		suggestions: ReviewSuggestion[],
	): ReviewSuggestion[] {
		// Keep structure for duplicate detection only. A heading or comment
		// inserted with a passage disappears from the editable prose mask.
		const scene = this.maskReviewBlocks(noteText, blocks);
		const prose = this.maskReviewBlocks(maskNonProse(noteText), blocks);
		return this.matchEngine.matchSuggestions(prose, suggestions, scene).map((suggestion) => {
			// Matching points at the first place that has the new wording. The saved
			// change says which one the author accepted.
			const { status, acceptedChange, location } = suggestion;
			const found = location.primary ?? location.target;
			if (status !== "accepted" || !acceptedChange || found?.matchType !== "already_applied" || found.startOffset === undefined || found.endOffset === undefined) return suggestion;
			const at = findAppliedChange(noteText, acceptedChange);
			if (at === -1) return suggestion;
			const wording = prose.slice(found.startOffset, found.endOffset);
			// A shortened sentence can end exactly at the edit. Insertions may
			// instead begin after a new blank line. Prefer the occurrence containing
			// the saved change over an earlier copy with the same wording.
			const shared = sameStart(found.text, wording);
			let startOffset = prose.lastIndexOf(wording, at - shared);
			if (startOffset < 0 || startOffset + wording.length < at) {
				const next = prose.indexOf(wording, Math.max(0, at - wording.length + 1));
				if (next >= 0 && (next <= at || !prose.slice(at, next).trim())) startOffset = next;
			}
			if (startOffset === -1) return suggestion;
			const target = { ...found, startOffset, endOffset: startOffset + wording.length };
			return { ...suggestion, location: location.primary ? { ...location, primary: target } : { ...location, target } };
		});
	}

	private reconcileSuggestions(parsedSuggestions: ReviewSuggestion[], previousSession?: ReviewSession | null): ReviewSuggestion[] {
		if (!previousSession) {
			return parsedSuggestions;
		}

		const previousById = new Map(previousSession.suggestions.map((suggestion) => [suggestion.id, suggestion]));
		const previousBySignature = new Map(
			previousSession.suggestions.map((suggestion) => [this.getSuggestionSignature(suggestion), suggestion]),
		);

		return parsedSuggestions.map((suggestion) => {
			// Parser IDs are block positions. Removing an earlier batch reuses
			// those positions, so an ID alone cannot identify an author's decision.
			const signature = this.getSuggestionSignature(suggestion);
			const samePosition = previousById.get(suggestion.id);
			const previousSuggestion =
				samePosition && this.getSuggestionSignature(samePosition) === signature
					? samePosition
					: previousBySignature.get(signature);

			if (!previousSuggestion) {
				return suggestion;
			}

			return {
				...suggestion,
				status: previousSuggestion.status,
				contributor:
					suggestion.contributor.reviewerId === undefined && previousSuggestion.contributor.reviewerId !== undefined
						? previousSuggestion.contributor
						: suggestion.contributor,
			};
		});
	}

	private finalizeStatuses(suggestions: ReviewSuggestion[]): ReviewSuggestion[] {
		return suggestions.map((suggestion) => {
			if (suggestion.status === "accepted") {
				const targets = [suggestion.location.primary, suggestion.location.target, suggestion.location.anchor];
				const reason = targets.some((target) => target?.matchType === "already_applied") || suggestion.location.relocation?.alreadyApplied
					? "Already reflected in the manuscript."
					: "Accepted into the manuscript.";
				return this.annotateSuggestionReason(suggestion, reason);
			}

			if (suggestion.status === "rejected") {
				return this.markTerminalSuggestion(suggestion, "Rejected for this review session.");
			}

			if (suggestion.status === "rewritten") {
				return this.markTerminalSuggestion(suggestion, "Rewritten manually by the author.");
			}

			return suggestion;
		});
	}

	private markTerminalSuggestion(suggestion: ReviewSuggestion, reason: string): ReviewSuggestion {
		return {
			...suggestion,
			location: {
				primary: suggestion.location.primary
					? {
							...suggestion.location.primary,
							startOffset: undefined,
							endOffset: undefined,
							reason,
						}
					: undefined,
				target: suggestion.location.target
					? {
							...suggestion.location.target,
							startOffset: undefined,
							endOffset: undefined,
							reason,
						}
					: undefined,
				anchor: suggestion.location.anchor
					? {
							...suggestion.location.anchor,
							startOffset: undefined,
							endOffset: undefined,
							reason,
						}
					: undefined,
				relocation: suggestion.location.relocation
					? {
							...suggestion.location.relocation,
							targetStart: undefined,
							targetEnd: undefined,
							anchorStart: undefined,
							anchorEnd: undefined,
							reason,
						}
					: undefined,
			},
		};
	}

	private annotateSuggestionReason(suggestion: ReviewSuggestion, reason: string): ReviewSuggestion {
		return {
			...suggestion,
			location: {
				primary: suggestion.location.primary
					? {
							...suggestion.location.primary,
							reason,
						}
					: undefined,
				target: suggestion.location.target
					? {
							...suggestion.location.target,
							reason,
						}
					: undefined,
				anchor: suggestion.location.anchor
					? {
							...suggestion.location.anchor,
							reason,
						}
					: undefined,
				relocation: suggestion.location.relocation
					? {
							...suggestion.location.relocation,
							reason,
						}
					: undefined,
			},
		};
	}

	private getSuggestionSignature(suggestion: ReviewSuggestion): string {
		return [
			suggestion.source.batchId ?? "",
			suggestion.source.twin ?? 0,
			suggestion.operation,
			suggestion.executionMode,
			suggestion.contributor.displayName,
			getLegacyContributorSignatureKind(suggestion.contributor),
			// Matching can replace the payload, so the entry's own words identify it.
			...(suggestion.parsedParts ?? getSuggestionSignatureParts(suggestion)),
			suggestion.why ?? "",
		].join("\u0000");
	}

	// Only the prose is a match target: review blocks hold the suggestions
	// themselves, and the properties (frontmatter) often quote the prose. Both are
	// blanked with spaces so every offset still points into the real note.
	private maskReviewBlocks(noteText: string, blocks: Array<{ startOffset: number; endOffset: number }>): string {
		if (blocks.length === 0) {
			return noteText;
		}

		let maskedText = noteText;
		for (const block of [...blocks].sort((left, right) => right.startOffset - left.startOffset)) {
			const segment = maskedText.slice(block.startOffset, block.endOffset);
			const maskedSegment = segment.replace(/[^\r\n]/g, " ");
			maskedText =
				maskedText.slice(0, block.startOffset) +
				maskedSegment +
				maskedText.slice(block.endOffset);
		}

		return maskedText;
	}
}
