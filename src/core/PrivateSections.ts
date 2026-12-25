import {
	normalizeReviewFieldKey, REVIEW_METADATA_KEYS, REVIEW_OPERATION_KEYWORDS, REVIEW_SECTION_FIELDS, REVIEW_SECTION_HEADER_PATTERN,
} from "./ReviewBlockGrammar";

const REVIEW_FIELDS: ReadonlySet<string> = new Set([...REVIEW_SECTION_FIELDS, ...REVIEW_METADATA_KEYS]);
const REVIEW_TITLES: ReadonlySet<string> = new Set(REVIEW_OPERATION_KEYWORDS);

// Properties that Obsidian, Radial Timeline and Editorialist write, without case, spaces or marks. Gossamer's are numbered.
const PROPERTIES: ReadonlySet<string> = new Set(`aliases authorcustom beatmodel bodymode bookfolder cssclass cssclasses currentsceneanalysis displayname
	editorialid editorialist inthisbook narrativeframe nextsceneanalysis pendingedits placeafterscene pov previoussceneanalysis publishstage pulseupdate
	readeremotion reviewer reviewertype rtsamplevault scenecount sceneid schemaversion sketchorder sourcereference subplot subplots summaryupdate
	supportfiles synopsis textform textualstatus timereferences timezone totaltime usebookmeta`.split(/\s+/));
// The ones that a letter or a report in a scene can have too.
const EVERYDAY_PROPERTIES: ReadonlySet<string> = new Set(`act alias book books brief canto chapter character characters class created date due duration
	editorial end id image internal iteration narration place purpose questions range role runtime shift source status summary tag tags title type
	when words`.split(/\s+/));
const PROPERTY_LINE = /^(?:[\w"'][^:]*:(?:[ \t].*)?| .*|-[ \t].*|#.*|)$/;

/** The name before a line's first colon, such as `Original` in `- **Original:** text`, whatever marks a quote, a list, emphasis or a tag puts before it. */
function nameOf(line: string): string {
	const colon = line.indexOf(":");
	return colon === -1 ? "" : /[\p{L}\p{N}][\p{L}\p{N} -]*$/u.exec(line.slice(0, colon).replace(/[*_~=\x60\\]/g, "").trimEnd())?.[0] ?? "";
}

// The fields whose names a sentence often holds. One counts only where a label could stand: see fieldOf.
const SENTENCE_FIELDS: ReadonlySet<string> = new Set(["after", "before", "note", "notes", "scene", "why"]);
// Any field's name, the longest first. "SceneId" can be two words.
const FIELD = "(" + [...REVIEW_FIELDS].sort((a, b) => b.length - a.length).map((name) => [...name].join(" ?")).join("|") + ")";
// The name ends there: no other word follows it before a mark or a number.
const NAME_END = String.raw`(?=\s*(?:[^\p{L}\s]|$))`;
const FIRST_FIELD = new RegExp(`^${FIELD}${NAME_END}`, "iu");
// After a mark that a sentence does not put before a word like "why".
const SET_OFF_FIELD = new RegExp(String.raw`[^\p{L}\s,.!?'"‘’“”]\s*${FIELD}${NAME_END}`, "iu");
const LAST_FIELD = new RegExp(String.raw`(?<!\p{L})${FIELD}[^\p{L}]*$`, "iu");
const SENTENCE_MARK = /[\p{L},'"‘’“”]$/u;
// A number, a time or a range, with the words that lead to it: "at 4:12", "line 4", "4:12-4:20".
const REFERENCE = /(?:\b(?:at|from|in|on|to|lines?|pages?|pp?|para(?:graph)?|ch(?:apter)?)\b\.?\s*)*\d+(?:[:.\p{Pd}]\d+)*/giu;
const BRACKETS = /[([{]([^()[\]{}]*)[)\]}]/g;
// "Before 10:30 she knew one thing: he was gone."
const TIMED_SENTENCE = /^(?:after|before)\s+\d{1,2}(?::\d{2})+,?\s+(?:[\p{L}'’]+\s+){2,}\p{L}/iu;
// What can come before the first word of a line: a quote's or a list's marks, a task's box, a callout's type.
const LINE_START = /^[\s>]*(?:(?:[-+]|[([]?(?:\d{1,9}[a-z]?|[a-z]|[ivx]{1,5})[.)\]])\s+)*(?:\[(?:.|![^\]]*)\][-+]?\s+)?/i;

/** The names before a line's first colon, without the marks around them. */
function namesOf(line: string): string[] {
	const colon = line.indexOf(":");
	const names = colon === -1 ? null : line.slice(0, colon).replace(/[*_~=\x60\\]/g, "").match(/\p{L}[\p{L}\s]*/gu);
	return (names ?? []).map(normalizeReviewFieldKey);
}

/**
 * The review field a line has before one of its colons, with marks around it, a label before it or a
 * remark after it: `**Original:**`, `Editor · Notes:`, `Revised, line 4:`, `Before (at 4:12):`.
 * Numbers and remarks in brackets are read as one mark first, so a colon in a time ends no label.
 * A name that a sentence often holds counts at the start of the line, after a mark, or with a
 * capital right before the colon. After a comma or a space in small letters it is prose.
 */
function fieldOf(line: string): string {
	const bare = line.replace(/<\/?[a-z][^<>]*>|&[a-z]+;/gi, " ");
	const plain = bare.replace(/[*_~=\x60\\]/g, "").replace(LINE_START, "");
	const marked = plain.replace(REFERENCE, "#").replace(BRACKETS, (all, inner: string) => REVIEW_FIELDS.has(normalizeReviewFieldKey(inner)) ? inner : "#");
	const field = [line, bare, marked].flatMap(namesOf).find((name) => REVIEW_FIELDS.has(name) && !SENTENCE_FIELDS.has(name));
	if (field) return field;
	for (const [index, label] of marked.split(":").slice(0, -1).entries()) {
		const first = index === 0 && !TIMED_SENTENCE.test(plain) ? FIRST_FIELD.exec(label) : null;
		const last = LAST_FIELD.exec(label);
		const labelled = last && (!SENTENCE_MARK.test(label.slice(0, last.index).trimEnd()) || /^\p{Lu}/u.test(last[1]!));
		const found = first ?? SET_OFF_FIELD.exec(label) ?? (labelled ? last : null);
		if (found) return normalizeReviewFieldKey(found[1]!);
	}
	return "";
}

/** Whether a line is a review section's header, such as `=== MEMO ===`, or reads like one, such as `# Memo` or `*Move*`. */
function isReviewTitle(line: string): boolean {
	return /[#*_=[]|--/.test(line) && REVIEW_TITLES.has(lettersOf(line));
}

function lettersOf(line: string): string {
	return line.replace(/[^\p{L}]/gu, "").toUpperCase();
}

/** Whether the parser reads a line as a memo's title once the marks of a quote and a list are off, or it reads like one with a colon or more marks. */
function isMemoTitle(line: string): boolean {
	const bare = line.replace(/^[\s>]*(?:(?:[-+*]|\d{1,9}[.)])\s+)*/, "").replace(/:(?=[\s*#]*$)/, "");
	// "* Memo" is a list item, but "* Memo *" is a title.
	const titled = /[^\p{L}\s]\s*$/u.test(line) ? line.replace(/^[\s>]+/, "") : bare;
	return [bare, titled].some((each) => REVIEW_SECTION_HEADER_PATTERN.exec(each)?.[1]?.toUpperCase() === "MEMO")
		|| (/(?:#|--|(?<!\[)\[)[\s#*_-]*memo/i.test(bare) && lettersOf(bare) === "MEMO");
}

/** Whether `text` has a memo's heading. A memo is the one section that needs no fields, so nothing under it tells it from prose. */
export function holdsMemoHeading(text: string): boolean {
	return text.split("\n").some(isMemoTitle);
}

/**
 * Whether `text` holds a review section with something to tell it by. A title alone can be prose. `===`
 * marks, a review's field on any line under it, or a reviewer's details above
 * it make it a review's.
 */
export function holdsReviewSection(text: string): boolean {
	let reviewer = false;
	let details = false;
	let section = false;
	return text.split("\n").some((line) => {
		if (!/[\p{L}\p{N}]/u.test(line)) return false;
		if (isReviewTitle(line)) {
			section = true;
			return reviewer || details || line.includes("==");
		}
		const field = fieldOf(line);
		reviewer ||= field === "reviewer" || field === "reviewertype" || field === "importedby";
		details = line.includes(":") && (details || REVIEW_METADATA_KEYS.has(field));
		return field === "batchid" || (section && field !== "");
	});
}

/**
 * Whether `text`, a note without its properties, holds properties between two `---` lines anyway.
 * After a properties header was removed, no later block can be the note's first.
 */
export function holdsProperties(text: string, afterHeader = false): boolean {
	let block: string[] | null = null;
	let first = !afterHeader && !text.startsWith("---");
	for (const line of text.split("\n")) {
		const end = /^[\s>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*(?:---|\.\.\.)[ \t]*$/.test(line);
		if (!end) {
			block?.push(line);
			// Only blank lines can come before a block that is still the note's first.
			if (!block && line.trim()) first = false;
			continue;
		}
		const inner = block?.map((each) => each.replace(/^[ \t]*(?:>[ \t]?)+/, "")) ?? [];
		const shaped = inner.every((each) => PROPERTY_LINE.test(each));
		if (inner.some((each) => isProperty(each, shaped))) return true;
		if (first && shaped && inner.some((each) => /^[\w"'][^:]*:(?:[ \t]|$)/.test(each))) return true;
		if (block) first = false;
		// One line can end a block and start the next.
		block = [];
	}
	return false;
}

function isProperty(line: string, shaped: boolean): boolean {
	const key = nameOf(line).replace(/[ -]/g, "").toLowerCase();
	return PROPERTIES.has(key) || (shaped && EVERYDAY_PROPERTIES.has(key)) || /^gossamer/.test(key);
}
