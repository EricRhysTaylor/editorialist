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
// What can come before the first word of a line: a quote's or a list's marks, a task's box, a callout's type.
const LINE_START = /^[\s>]*(?:(?:[-+]|[([]?(?:\d{1,9}[a-z]?|[a-z]|[ivx]{1,5})[.)\]])\s+)*(?:\[(?:.|![^\]]*)\][-+]?\s+)?/i;

/** The names before a line's first colon, without the marks around them. A tab can be a space in a name or stand between two. */
function namesOf(line: string): string[] {
	const colon = line.indexOf(":");
	const label = colon === -1 ? "" : line.slice(0, colon).replace(/[*_~=\x60\\]/g, "");
	return [/\p{L}[\p{L}\s]*/gu, /\p{L}[\p{L} ]*/gu].flatMap((name) => label.match(name) ?? []).map(normalizeReviewFieldKey);
}

// Who a note is from, or what kind it is or what it is about: "Copyeditor, note:", "Editor notes:".
const EDITORIAL = /(?<!\p{L})(?:\p{L}*(?:editors?|editorial|reviewers?|proofreaders?)|(?:beta|critique|developmental|line|copy|margin|story|scene|chapter|page|paragraph|draft|revision|general|overall|private|personal)|authors?|writers?|readers?|agents?|publishers?|feedback|comments?|review|reviews)(?!\p{L})/iu;
// A small-letter name right after one of those, or after a person's name, is a label too.
const NOTE_LABEL = new RegExp(String.raw`(?:^|\s)(\p{L}+(?:(['’])s)?),?\s+${FIELD}$`, "iu");
// Whoever writes notes on a scene, and what those are called. With one before the colon, whatever words come
// between do not matter: "Editor notes on the ending:", "Notes for Jane:", "A note on the end:", "Editor on the end:".
const ROLE = String.raw`\p{L}*(?:editor|reviewer|proofreader|reader|author|writer|agent|publisher)s?`;
const NOTE = "(?:notes?|comments?|feedback|remarks?|quer(?:y|ies)|suggestions?|critiques?)";
const NOTES_ABOUT = [
	`^[^\\p{L}]*${NOTE}(?!\\p{L})`,
	`(?<!\\p{L})(?:${ROLE}|my|our|your|\\p{L}+['’]s)(?:['’]s?)?(?:[^\\p{L}]+\\p{L}+){0,2}[^\\p{L}]+${NOTE}(?!\\p{L})`,
	`${EDITORIAL.source}[^\\p{L}]+${NOTE}(?!\\p{L})`,
	`(?<!\\p{L})${NOTE}[^\\p{L}]+(?:on|about|re|regarding)(?!\\p{L})`,
	`^[^\\p{L}]*(?:the\\s+)?${ROLE}(?:['’]s?)?(?:\\s*[^\\p{L}\\s]|\\s*$|\\s+(?:on|about|re|regarding|for|to|at|in|from|says?|said)(?!\\p{L}))`,
].map((source) => new RegExp(source, "iu"));

const SAID = "(?:said|says|asked|asks|cried|called|whispered|replied|answered|shouted|murmured|muttered|repeated)";
const SPEAKER = String.raw`(?:he|she|they|I|we|(?:the|my|his|her|our|their)\s\p{Ll}+|\p{Lu}[\p{Ll}'’]+)`;
// "“Why?” he asked her: “now?”" Only more speech right after who said it makes it surely speech.
const SPEECH = new RegExp(String.raw`(?<!\S)["“‘'](?:after|before|notes?|scene|why|After|Before|Notes?|Scene|Why)[,.?!…]+["”’'](?=\s(?:${SPEAKER}\s${SAID}|${SAID}\s${SPEAKER})(?:\s\p{Ll}+){0,3}[:.,]\s["“‘'])`, "gu");

/**
 * The review field a line has before one of its colons, with marks around it, a label before it or a
 * remark after it: `**Original:**`, `Editor · Notes:`, `Revised, line 4:`, `Before (at 4:12):`.
 * Any field's name between two marks before the first colon counts, except one that is surely spoken.
 * Then numbers, and after them remarks in brackets, are read as one mark, so a colon in a time ends no
 * label. A name that a sentence often holds counts there at the start of the line, after a mark, in
 * quotes, with a capital right before the colon, or right after a word such as "editor".
 */
function fieldOf(raw: string): string {
	const colon = raw.indexOf(":");
	const line = EDITORIAL.test(raw.slice(0, colon)) ? raw : raw.replace(SPEECH, "“x”");
	const names = namesOf(line).filter((name) => REVIEW_FIELDS.has(name));
	const named = names.find((name) => !SENTENCE_FIELDS.has(name)) ?? names[0];
	if (named) return named;
	const bare = line.replace(/<\/?[a-z][^<>]*>|&[a-z]+;/gi, " ");
	const plain = bare.replace(/[*_~=\x60\\]/g, "").replace(LINE_START, "");
	const numbered = plain.replace(REFERENCE, "#");
	const marked = numbered.replace(BRACKETS, (all, inner: string) => REVIEW_FIELDS.has(normalizeReviewFieldKey(inner)) ? inner : "#");
	const field = [line, bare, marked].flatMap(namesOf).find((name) => REVIEW_FIELDS.has(name) && !SENTENCE_FIELDS.has(name));
	if (field) return field;
	for (const text of colon === -1 ? [] : [numbered, marked]) {
		for (const [index, label] of text.split(":").slice(0, -1).entries()) {
			const first = index === 0 ? FIRST_FIELD.exec(label) : null;
			const last = LAST_FIELD.exec(label);
			if (NOTES_ABOUT.some((about) => about.test(label))) return "note";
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

/** The first line of `text` that is a memo's heading. A memo is the one section that needs no fields, so nothing under it tells it from prose. */
export function findMemoHeading(text: string): string | undefined {
	return text.split("\n").find(isMemoTitle);
}

/**
 * The line that shows `text` holds a review section. A title alone can be prose. `===`
 * marks, a review's field on any line under it, or a reviewer's details above
 * it make it a review's.
 */
export function findReviewSection(text: string): string | undefined {
	let reviewer = false;
	let details = false;
	let section = false;
	return text.split("\n").find((line) => {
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
