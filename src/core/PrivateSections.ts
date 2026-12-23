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

// The fields whose names a sentence often holds. One counts only at the start of its line, or after a label such as "Line 4 —".
const SENTENCE_FIELDS: ReadonlySet<string> = new Set(["after", "before", "note", "notes", "scene", "why"]);
// What can come before the first word of a line: a quote's or a list's marks, a task's box, a callout's type.
const LINE_START = /^[\s>]*(?:(?:[-+]|[([]?(?:\d{1,9}[a-z]?|[a-z]|[ivx]{1,5})[.)\]])\s+)*(?:\[(?:.|![^\]]*)\][-+]?\s+)?/i;

/** The names before a line's first colon, without the marks around them. */
function namesOf(line: string): string[] {
	const colon = line.indexOf(":");
	const names = colon === -1 ? null : line.slice(0, colon).replace(/[*_~=\x60\\]/g, "").match(/\p{L}[\p{L}\s]*/gu);
	return (names ?? []).map(normalizeReviewFieldKey);
}

/**
 * The review field a line has before its colon. Marks can stand around it, and a remark after it:
 * `**Original:**`, `<b>Why</b>:`, `Original (line 4):`, `Revised, line 4:`.
 */
function fieldOf(line: string): string {
	const bare = line.replace(/<\/?[a-z][^<>]*>|&[a-z]+;/gi, " ");
	const field = [...namesOf(line), ...namesOf(bare)].find((name) => REVIEW_FIELDS.has(name) && !SENTENCE_FIELDS.has(name));
	if (field) return field;
	const start = bare.replace(/[*_~=\x60\\]/g, "").replace(LINE_START, "");
	const label = start.slice(0, Math.max(0, start.indexOf(":")));
	const [first = "", ...others] = namesOf(start);
	if (!SENTENCE_FIELDS.has(first)) {
		const later = Array.from(label.matchAll(/\p{L}[\p{L}\s]*/gu)).find((name) => SENTENCE_FIELDS.has(normalizeReviewFieldKey(name[0])));
		return later && /[\p{N}\p{Pd}()[\]|/]/u.test(label.slice(0, later.index)) ? normalizeReviewFieldKey(later[0]) : "";
	}
	if (!/^\d/.test(start.slice(label.length + 1)) || !/\d$/.test(label)) return first;
	// "Before 10:30" starts with a time, not a field, unless a colon still follows it.
	const timeless = namesOf(start.replace(/\d{1,2}(?::\d{1,2})+/g, ""));
	return timeless.length && [...timeless, ...others].every((name) => REVIEW_FIELDS.has(name)) ? first : "";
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
