import { parseAnchorBody } from "./EditorialismParser";
import type { SceneContextRef } from "./SceneContext";
import type {
	CondenseSuggestion,
	CondenseTargetAnchorPair,
	CutSuggestion,
	EditSuggestion,
	ExpandSuggestion,
	MoveSuggestion,
	ParsedReviewDocument,
	SupportedReviewOperationType,
	ReviewPlacement,
	ParsedReviewBlock,
	ReviewSuggestion,
	ReviewSourceRef,
	ReviewSuggestionRouting,
	SceneMemo,
} from "../models/ReviewSuggestion";
import type { ParsedContributorReference } from "../models/ContributorProfile";
import type { ContributorResolver } from "./ContributorIdentity";
import { extractReviewBlocks, getReviewBlockBatchId } from "./ReviewBlockFormat";
import {
	REVIEW_FIELD_PATTERN as FIELD_PATTERN,
	REVIEW_SECTION_HEADER_PATTERN as SECTION_HEADER_PATTERN,
	normalizeReviewFieldKey,
	type ReviewFields,
} from "./ReviewBlockGrammar";
import { getLinesWithOffsets, type LineWithOffsets } from "./TextOffsets";

type SectionKind = SupportedReviewOperationType | "memo" | "query";

interface SectionBuffer {
	entryIndex: number;
	endOffset: number;
	lines: LineWithOffsets[];
	kind: SectionKind;
	startOffset: number;
}

interface BlockMetadata {
	rawReviewer: ParsedContributorReference;
	// The enclosing block's import batch, or undefined for a raw block. Carried
	// onto every entry's ReviewSourceRef so downstream attribution (reviewer
	// signals, per-batch decision stats) is per-suggestion rather than per-note.
	batchId?: string;
}

type SectionParser = (
	fields: ReviewFields,
	suggestionId: string,
	source: ReviewSourceRef,
	metadata: BlockMetadata,
) => ReviewSuggestion | null;

// CONDENSE `Target:` accepts an anchor-pair shape — two quoted verbatim
// fragments separated by an arrow — so the matcher can locate the passage even
// when the model elides the middle prose. Examples we accept:
//   "She wonders, briefly" → "isn't reaching her."
//   "She wonders, briefly" -> "isn't reaching her."
//   'She wonders, briefly' → 'isn't reaching her.'
// Unicode → (U+2192) and ASCII -> are both treated as the arrow. Surrounding
// quotes are required so we don't false-match descriptive prose that happens
// to contain "->".
const CONDENSE_ANCHOR_PATTERN = /^\s*(["'])([\s\S]+?)\1\s*(?:→|->)\s*(["'])([\s\S]+?)\3\s*$/;

export function parseCondenseTargetAnchors(rawTarget: string): CondenseTargetAnchorPair | undefined {
	const match = rawTarget.match(CONDENSE_ANCHOR_PATTERN);
	if (!match) {
		return undefined;
	}
	const start = match[2]?.trim();
	const end = match[4]?.trim();
	if (!start || !end) {
		return undefined;
	}
	return { start, end };
}

const OPERATION_HEADERS: Record<string, SupportedReviewOperationType> = {
	EDIT: "edit",
	MOVE: "move",
	CUT: "cut",
	CONDENSE: "condense",
	EXPAND: "expand",
};

const SECTION_KINDS: Record<string, SectionKind> = {
	...OPERATION_HEADERS,
	MEMO: "memo",
	QUERY: "query",
};

export class SuggestionParser {
	private readonly sectionParsers: Record<SupportedReviewOperationType, SectionParser> = {
		edit: (fields, suggestionId, source, metadata) => this.parseEditSuggestion(fields, suggestionId, source, metadata),
		move: (fields, suggestionId, source, metadata) => this.parseMoveSuggestion(fields, suggestionId, source, metadata),
		cut: (fields, suggestionId, source, metadata) => this.parseCutSuggestion(fields, suggestionId, source, metadata),
		condense: (fields, suggestionId, source, metadata) =>
			this.parseCondenseSuggestion(fields, suggestionId, source, metadata),
		expand: (fields, suggestionId, source, metadata) =>
			this.parseExpandSuggestion(fields, suggestionId, source, metadata),
	};

	constructor(private readonly reviewerDirectory: ContributorResolver) {}

	parse(noteText: string): ParsedReviewDocument {
		const suggestions: ReviewSuggestion[] = [];
		const memos: SceneMemo[] = [];
		// Input semantics: raw reviewer text is allowed to be unfenced and may quote
		// a code fence inside a memo, which must not truncate the suggestions after
		// it. Parsing is read-only — nothing here decides what gets deleted.
		const blocks = extractReviewBlocks(noteText, { stopAtFence: false });

		blocks.forEach((block, blockIndex) => {
			const rawBody = block.bodyText;
			const bodyStart = block.startOffset;
			const blockEnd = block.endOffset;
			const lines = getLinesWithOffsets(rawBody, bodyStart);
			const metadata = {
				...this.parseBlockMetadata(lines),
				batchId: getReviewBlockBatchId(rawBody),
			};
			const sections = this.extractSections(lines, blockEnd);

			sections.forEach((section) => {
				if (section.kind === "memo") {
					const memo = this.parseMemoSection(section, blockIndex, metadata);
					if (memo) {
						memos.push(memo);
					}
					return;
				}

				if (section.kind === "query") {
					const query = this.parseQuerySection(section, blockIndex, metadata);
					if (query) {
						memos.push(query);
					}
					return;
				}

				const suggestion = this.parseSection(section, blockIndex, metadata);
				if (suggestion) {
					suggestions.push(suggestion);
				}
			});
		});

		const seen = new Map<string, number>();
		for (const { operation, contributor: { raw }, payload, why, source } of suggestions) {
			const words = JSON.stringify([source.batchId, operation, raw.rawName, raw.rawType, raw.rawProvider, raw.rawModel, payload, why]);
			const twin = seen.get(words) ?? 0;
			if (twin) source.twin = twin;
			seen.set(words, twin + 1);
		}

		return {
			blockCount: blocks.length,
			blocks: blocks.map((block): ParsedReviewBlock => ({
				startOffset: block.startOffset,
				endOffset: block.endOffset,
				source: block.source,
			})),
			suggestions,
			memos,
		};
	}

	private parseBlockMetadata(lines: LineWithOffsets[]): BlockMetadata {
		let reviewer: string | undefined;
		let reviewerType: string | undefined;
		let provider: string | undefined;
		let model: string | undefined;

		for (const line of lines) {
			if (SECTION_HEADER_PATTERN.test(line.text.trim())) {
				break;
			}

			const fieldMatch = line.text.trim().match(FIELD_PATTERN);
			if (!fieldMatch) {
				continue;
			}

			const rawKey = fieldMatch[1];
			if (!rawKey) {
				continue;
			}

			const key = normalizeReviewFieldKey(rawKey);
			const value = fieldMatch[2]?.trim();
			if (!value) {
				continue;
			}

			if (key === "reviewer") {
				reviewer = value;
			} else if (key === "reviewertype") {
				reviewerType = value;
			} else if (key === "provider") {
				provider = value;
			} else if (key === "model") {
				model = value;
			}
		}

		return {
			rawReviewer: {
				rawName: reviewer,
				rawType: reviewerType,
				rawProvider: provider,
				rawModel: model,
			},
		};
	}

	private extractSections(lines: LineWithOffsets[], blockEnd: number): SectionBuffer[] {
		const sections: SectionBuffer[] = [];
		let currentSection: SectionBuffer | null = null;
		let entryIndex = 0;

		for (const line of lines) {
			const headerMatch = line.text.trim().match(SECTION_HEADER_PATTERN);
			if (headerMatch) {
				if (currentSection) {
					currentSection.endOffset = line.startOffset;
					sections.push(currentSection);
				}

				entryIndex += 1;
				const headerKey = headerMatch[1]?.toUpperCase();
				const kind = headerKey ? SECTION_KINDS[headerKey] : undefined;
				if (!kind) {
					currentSection = null;
					continue;
				}

				currentSection = {
					entryIndex,
					endOffset: blockEnd,
					lines: [],
					kind,
					startOffset: line.startOffset,
				};
				continue;
			}

			currentSection?.lines.push(line);
		}

		if (currentSection) {
			sections.push(currentSection);
		}

		return sections;
	}

	// Single construction point for a section's ReviewSourceRef so every entry
	// kind (suggestion, memo, query) is stamped with the same block coordinates
	// AND the same batch attribution. `batchId` is omitted entirely when the
	// block carries no import stamp, keeping the persisted shape unchanged for
	// raw blocks.
	private sourceRefFor(section: SectionBuffer, blockIndex: number, metadata: BlockMetadata): ReviewSourceRef {
		return {
			blockIndex,
			entryIndex: section.entryIndex - 1,
			startOffset: section.startOffset,
			endOffset: section.endOffset,
			...(metadata.batchId ? { batchId: metadata.batchId } : {}),
		};
	}

	private parseSection(section: SectionBuffer, blockIndex: number, metadata: BlockMetadata): ReviewSuggestion | null {
		if (section.kind === "memo" || section.kind === "query") {
			return null;
		}
		const fields = this.collectFields(section.lines);
		const source: ReviewSourceRef = this.sourceRefFor(section, blockIndex, metadata);
		const studioId = fields.get("studioid")?.[0]?.trim();
		if (studioId && /^[a-f0-9-]{36}$/.test(studioId)) source.studioId = studioId;
		const suggestionId = `review-${blockIndex + 1}-${section.entryIndex}`;
		const suggestion = this.sectionParsers[section.kind](fields, suggestionId, source, metadata);
		const context = parseContextRefs(fields.get("context"));
		return suggestion && context.length > 0 ? { ...suggestion, context } : suggestion;
	}

	private parseMemoSection(section: SectionBuffer, blockIndex: number, metadata: BlockMetadata): SceneMemo | null {
		const fields = this.collectFields(section.lines);
		const source = this.sourceRefFor(section, blockIndex, metadata);
		const wordId = fields.get("wordcommentid")?.[0]?.trim();
		if (wordId && /^[A-Za-z0-9_-]{1,64}$/.test(wordId)) source.wordCommentId = wordId;
		const strengths = this.cleanField(fields.get("strengths"));
		const issues = this.cleanField(fields.get("issues"));
		const body = source.wordCommentId
			? fields.get("body")?.join("\n").trim()
			: this.cleanField(fields.get("body")) ?? this.cleanField(fields.get("notes"));
		const routing = this.parseRouting(fields);

		if (!strengths && !issues && !body) {
			// Fall back: treat all non-field lines as body so plain prose memos still surface.
			const inlineBody = section.lines
				.map((line) => line.text)
				.join("\n")
				.trim();
			if (!inlineBody) {
				return null;
			}
			return {
				id: `memo-${blockIndex + 1}-${section.entryIndex}`,
				kind: "memo",
				contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
				source,
				routing,
				body: inlineBody,
			};
		}

		return {
			id: `memo-${blockIndex + 1}-${section.entryIndex}`,
			kind: "memo",
			contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
			source,
			routing,
			strengths,
			issues,
			body,
		};
	}

	// An === QUERY === block is the model's answer to an author's `%%query: …%%`
	// question. It routes by SceneId like any memo (the contract embeds SceneId
	// in the query so routing survives the copy-out/paste-back gap — there is no
	// in-memory map to rely on). The Id field (Q1, Q2…) only disambiguates the
	// model's own output; routing is SceneId-based, so it is not parsed here.
	private parseQuerySection(section: SectionBuffer, blockIndex: number, metadata: BlockMetadata): SceneMemo | null {
		const fields = this.collectFields(section.lines);
		const question = this.cleanField(fields.get("question"));
		const answer = this.cleanField(fields.get("answer"));
		const recommendation = this.cleanField(fields.get("recommendation"));
		// The answer is the whole point of a query — a QUERY block the model left
		// unanswered is dropped rather than rendered as a dead card. Id is never
		// required (routing is SceneId-based); a missing/unknown SceneId yields no
		// routing and falls back to the same unrouted path as a plain memo.
		if (!answer) {
			return null;
		}

		return {
			id: `query-${blockIndex + 1}-${section.entryIndex}`,
			kind: "query",
			contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
			source: this.sourceRefFor(section, blockIndex, metadata),
			routing: this.parseRouting(fields),
			question,
			answer,
			recommendation,
		};
	}

	private parseEditSuggestion(
		fields: ReviewFields,
		suggestionId: string,
		source: ReviewSourceRef,
		metadata: BlockMetadata,
	): EditSuggestion | null {
		const original = this.proseField(fields.get("original"), source);
		const revised = this.proseField(fields.get("revised"), source);
		if (!original || !revised) {
			return null;
		}

		return {
			id: suggestionId,
			operation: "edit",
			status: "pending",
			contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
			source,
			location: {},
			routing: this.parseRouting(fields),
			why: this.cleanField(fields.get("why")),
			executionMode: "direct",
			payload: {
				original,
				revised,
			},
		};
	}

	private parseMoveSuggestion(
		fields: ReviewFields,
		suggestionId: string,
		source: ReviewSourceRef,
		metadata: BlockMetadata,
	): MoveSuggestion | null {
		const target = this.proseField(fields.get("target"), source);
		const before = this.cleanField(fields.get("before"));
		const after = this.cleanField(fields.get("after"));
		if (!target || (!before && !after) || (before && after)) {
			return null;
		}

		const placement: ReviewPlacement = before ? "before" : "after";
		const anchor = before ?? after;
		if (!anchor) {
			return null;
		}

		return {
			id: suggestionId,
			operation: "move",
			status: "pending",
			contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
			source,
			location: {},
			routing: this.parseRouting(fields),
			why: this.cleanField(fields.get("why")),
			executionMode: "direct",
			payload: {
				target,
				anchor,
				placement,
			},
		};
	}

	private parseCutSuggestion(
		fields: ReviewFields,
		suggestionId: string,
		source: ReviewSourceRef,
		metadata: BlockMetadata,
	): CutSuggestion | null {
		const target = this.proseField(fields.get("target"), source) ?? this.proseField(fields.get("original"), source);
		if (!target) {
			return null;
		}

		return {
			id: suggestionId,
			operation: "cut",
			status: "pending",
			contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
			source,
			location: {},
			routing: this.parseRouting(fields),
			why: this.cleanField(fields.get("why")),
			executionMode: "direct",
			payload: {
				target,
			},
		};
	}

	private parseCondenseSuggestion(
		fields: ReviewFields,
		suggestionId: string,
		source: ReviewSourceRef,
		metadata: BlockMetadata,
	): CondenseSuggestion | null {
		const rawTarget = this.proseField(fields.get("target"), source) ?? this.proseField(fields.get("original"), source);
		const suggestion = this.cleanField(fields.get("suggestion")) ?? this.proseField(fields.get("revised"), source);
		if (!rawTarget) {
			return null;
		}

		const anchors = parseCondenseTargetAnchors(rawTarget);

		return {
			id: suggestionId,
			operation: "condense",
			status: "pending",
			contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
			source,
			location: {},
			routing: this.parseRouting(fields),
			why: this.cleanField(fields.get("why")),
			executionMode: suggestion ? "direct" : "advisory",
			payload: {
				// Raw `Target:` text. When `targetAnchors` is also set, the matcher
				// rewrites this to the resolved verbatim slice between the anchors
				// so downstream apply/copy paths see a normal verbatim passage.
				// On match failure the raw anchor expression remains here as a
				// fallback so the author can still read what the AI pointed at.
				target: rawTarget,
				suggestion,
				...(anchors ? { targetAnchors: anchors } : {}),
			},
		};
	}

	// Mirrors parseCondenseSuggestion minus the anchor-pair shape: EXPAND targets
	// are short beats, not long elided passages. `Suggestion:` (or `Revised:`)
	// makes it a direct expand the author can apply; its absence keeps it advisory
	// ("develop this beat"), which is the dominant case.
	private parseExpandSuggestion(
		fields: ReviewFields,
		suggestionId: string,
		source: ReviewSourceRef,
		metadata: BlockMetadata,
	): ExpandSuggestion | null {
		const target = this.proseField(fields.get("target"), source) ?? this.proseField(fields.get("original"), source);
		const suggestion = this.cleanField(fields.get("suggestion")) ?? this.proseField(fields.get("revised"), source);
		if (!target) {
			return null;
		}

		return {
			id: suggestionId,
			operation: "expand",
			status: "pending",
			contributor: this.reviewerDirectory.resolveContributor(metadata.rawReviewer, metadata.batchId),
			source,
			location: {},
			routing: this.parseRouting(fields),
			why: this.cleanField(fields.get("why")),
			executionMode: suggestion ? "direct" : "advisory",
			payload: {
				target,
				suggestion,
			},
		};
	}

	private collectFields(lines: LineWithOffsets[]): ReviewFields {
		const fields = new Map<string, string[]>();
		let currentField: string | null = null;

		for (const line of lines) {
			const fieldMatch = line.text.match(FIELD_PATTERN);
			if (fieldMatch) {
				const rawKey = fieldMatch[1];
				if (!rawKey) {
					continue;
				}

				currentField = normalizeReviewFieldKey(rawKey);
				fields.set(currentField, [fieldMatch[2] ?? ""]);
				continue;
			}

			if (currentField) {
				fields.get(currentField)?.push(line.text);
			}
		}

		return fields;
	}

	// Only Studio writes JSON string literals. Keep AI quote unwrapping for ordinary imports.
	private proseField(lines: string[] | undefined, source: ReviewSourceRef): string | undefined {
		if (!source.studioId) return this.cleanField(lines);
		if (!lines) return undefined;
		try {
			const value: unknown = JSON.parse(lines.join("\n"));
			return typeof value === "string" ? value : undefined;
		} catch { return undefined; }
	}

	private cleanField(lines?: string[]): string | undefined {
		if (!lines || lines.length === 0) {
			return undefined;
		}

		const joined = lines.join("\n").trim();
		if (joined.length === 0) {
			return undefined;
		}

		return this.unwrapWrappedQuotes(joined);
	}

	// Some AIs emit field values wrapped in literal quote characters
	// (e.g. `Original: "She walked away."`) and escape inner quotes (`\"`) when
	// the wrapped value contains dialog. The matcher searches for the manuscript
	// text byte-for-byte, so those outer quotes prevent any match and the whole
	// batch shows as "not found." Strip the outer pair only when we're confident
	// it's a wrapper: same quote at both ends, with no UNESCAPED occurrences of
	// that same quote inside. If the inner text has bare quote chars, treat the
	// outer pair as literal content and leave the value alone.
	private unwrapWrappedQuotes(value: string): string {
		if (value.length < 2) {
			return value;
		}

		const first = value[0];
		const last = value[value.length - 1];
		const isStraightDouble = first === '"' && last === '"';
		const isStraightSingle = first === "'" && last === "'";
		if (!isStraightDouble && !isStraightSingle) {
			return value;
		}

		const inner = value.slice(1, -1);
		const escapeSequence = isStraightDouble ? /\\"/g : /\\'/g;
		const innerWithoutEscapes = inner.replace(escapeSequence, "");
		if (innerWithoutEscapes.includes(first)) {
			return value;
		}

		return inner.replace(escapeSequence, first);
	}


	private parseRouting(fields: ReviewFields): ReviewSuggestionRouting | undefined {
		const routing: ReviewSuggestionRouting = {
			sceneId: this.cleanField(fields.get("sceneid")),
			note: this.cleanField(fields.get("note")),
			path: this.cleanField(fields.get("path")),
			scene: this.cleanField(fields.get("scene")),
		};

		return routing.sceneId || routing.note || routing.path || routing.scene ? routing : undefined;
	}
}

// `Context:` lines, one reference per line in the anchor grammar:
//   Context: 65 "the reunion at Terminus"
//   - 64 "Wala3 arranges the handover" → "through an XO."
// A line that does not parse as a reference is dropped rather than guessed at.
function parseContextRefs(lines: string[] | undefined): SceneContextRef[] {
	return (lines ?? [])
		.map((line) => line.trim().replace(/^[-*]\s+/, ""))
		.filter((line) => line.length > 0)
		.map((line) => parseAnchorBody(line))
		.filter((ref): ref is SceneContextRef => ref !== null);
}
