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
const QUOTED_FIELD = new RegExp(String.raw`["“‘']\s*${FIELD}\s*["”’'][^\p{L}]*$`, "iu");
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

// Where a sentence can hold one of its names before the line's first colon. Nothing but words, commas and the
// marks of speech stand there: a number, a bracket, a link or bold can belong to a label.
const PROSE = String.raw`[\p{L}\s,.?!…'’"“”‘]`;
// "Before 10:30 the street was empty.", "She stopped. “Why?” It was 10:30."
const TIME_IN_PROSE = new RegExp(String.raw`^${PROSE}*?(?<=[\s,])\d{1,2}(?::\d{2})+(?=[,.?!’”"']|\s+\p{Ll})`, "u");
// The names a sentence holds there: a question, or the word right before the time.
const SAID_BEFORE_TIME = /(?<!\p{L})why\?|(?<!\p{L})(?:after|before|why)\s+(?=\d)/giu;
// Who a note is from, or what kind it is or what it is about: "Copyeditor, note:", "Editor notes:".
const EDITORIAL = /(?<!\p{L})(?:\p{L}*(?:editors?|editorial|reviewers?|proofreaders?)|(?:beta|critique|developmental|line|copy|margin|story|scene|chapter|page|paragraph|draft|revision|general|overall|private|personal)|authors?|writers?|readers?|agents?|publishers?|feedback|comments?|review|reviews)(?!\p{L})/iu;
// A small-letter name right after one of those, or after a person's name, is a label too, with or without a
// reference, a bracket or another remark after it: "Editor notes (line 4):".
const NOTE_LABEL = new RegExp(String.raw`(?:^|\s)(\p{L}+(?:(['’])s)?),?\s+${FIELD}(?=[^\p{L}]*$|\s*[\p{Pd}([{/|;#]|(?<=notes?),)`, "iu");
// "Tom, note: it is late." One name, and a sentence that goes on.
const TOLD_TO_NOTE = /^\p{Lu}[\p{Ll}'’]+, note:\s+\p{Ll}/u;
// "“Why?” he asked her: “now?”"
const SPOKEN = /^["“‘'](?:after|before|notes?|scene|why)[,.?!…]+["”’'] \p{Ll}+ \p{Ll}[\p{Ll} ]*:/iu;

/**
 * Where in a line the first colon that can end a label may stand: 0, unless the words before the line's
 * first colon are surely a sentence's. Then it is after them.
 */
function proseEnd(line: string): number {
	const start = LINE_START.exec(line)![0].length;
	const text = line.slice(start);
	if (EDITORIAL.test(text.slice(0, text.indexOf(":")))) return 0;
	const time = TIME_IN_PROSE.exec(text)?.[0];
	if (time && !namesOf(time.replace(SAID_BEFORE_TIME, "")).some((name) => REVIEW_FIELDS.has(name))) return start + time.length;
	return TOLD_TO_NOTE.test(text) || SPOKEN.test(text) ? line.indexOf(":") + 1 : 0;
}

/**
 * The review field a line has before one of its colons, with marks around it, a label before it or a
 * remark after it: `**Original:**`, `Editor · Notes:`, `Revised, line 4:`, `Before (at 4:12):`.
 * Any field's name between two marks before the first colon counts, except in what is surely a sentence.
 * Then numbers, and after them remarks in brackets, are read as one mark, so a colon in a time ends no
 * label. A name that a sentence often holds counts there at the start of the line, after a mark, in
 * quotes, with a capital right before the colon, or right after a word such as "editor".
 */
function fieldOf(line: string): string {
	const names = namesOf(line.slice(proseEnd(line))).filter((name) => REVIEW_FIELDS.has(name));
	const named = names.find((name) => !SENTENCE_FIELDS.has(name)) ?? names[0];
	if (named) return named;
	const bare = line.replace(/<\/?[a-z][^<>]*>|&[a-z]+;/gi, " ");
	const plain = bare.replace(/[*_~=\x60\\]/g, "").replace(LINE_START, "");
	const numbered = plain.replace(REFERENCE, "#");
	const marked = numbered.replace(BRACKETS, (all, inner: string) => REVIEW_FIELDS.has(normalizeReviewFieldKey(inner)) ? inner : "#");
	const field = [line, bare, marked].flatMap(namesOf).find((name) => REVIEW_FIELDS.has(name) && !SENTENCE_FIELDS.has(name));
	if (field) return field;
	for (const text of [numbered, marked]) {
		for (const [index, label] of text.split(":").slice(0, -1).entries()) {
			const first = index === 0 && !TIMED_SENTENCE.test(plain) ? FIRST_FIELD.exec(label) : null;
			const last = LAST_FIELD.exec(label);
			const note = index === 0 ? NOTE_LABEL.exec(label.trim()) : null;
			if (note && (EDITORIAL.test(note[1]!) || /^(?:my|our|your)$/i.test(note[1]!) || (note[2] && note.index === 0 && /^note/i.test(note[3]!)))) return normalizeReviewFieldKey(note[3]!);
			const labelled = last && (!SENTENCE_MARK.test(label.slice(0, last.index).trimEnd()) || /^\p{Lu}/u.test(last[1]!));
			const found = first ?? SET_OFF_FIELD.exec(label) ?? QUOTED_FIELD.exec(label) ?? (labelled ? last : null);
			if (found) return normalizeReviewFieldKey(found[1]!);
		}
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
