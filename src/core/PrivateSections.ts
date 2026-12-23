import {
	normalizeReviewFieldKey, REVIEW_METADATA_KEYS, REVIEW_OPERATION_KEYWORDS, REVIEW_SECTION_FIELDS,
} from "./ReviewBlockGrammar";

const REVIEW_FIELDS: ReadonlySet<string> = new Set([...REVIEW_SECTION_FIELDS, ...REVIEW_METADATA_KEYS]);
const REVIEW_TITLES: ReadonlySet<string> = new Set(REVIEW_OPERATION_KEYWORDS);

// Properties that Obsidian, Radial Timeline and Editorialist write, without case, spaces or marks. Gossamer's are numbered.
const PROPERTIES: ReadonlySet<string> = new Set(`act aliases alias authorcustom beatmodel bodymode book bookfolder books brief canto chapter character
	characters class created cssclass cssclasses currentsceneanalysis date displayname due duration editorial editorialid editorialist end id image
	inthisbook internal iteration narration narrativeframe nextsceneanalysis pendingedits place placeafterscene pov previoussceneanalysis
	publishstage pulseupdate purpose questions range readeremotion reviewer reviewertype role rtsamplevault runtime scenecount sceneid
	schemaversion shift sketchorder source sourcereference status subplot subplots summary summaryupdate supportfiles synopsis tag tags textform
	textualstatus timereferences timezone title totaltime type usebookmeta when words`.split(/\s+/));

/** The name before a line's first colon, such as `Original` in `- **Original:** text`, whatever marks a quote, a list, emphasis or a tag puts before it. */
function nameOf(line: string): string {
	const colon = line.indexOf(":");
	return colon === -1 ? "" : /[\p{L}\p{N}][\p{L}\p{N} -]*$/u.exec(line.slice(0, colon).replace(/[*_~=\x60\\]/g, "").trimEnd())?.[0] ?? "";
}

function fieldOf(line: string): string {
	return normalizeReviewFieldKey(nameOf(line));
}

/** Whether a line is a review section's header, such as `=== MEMO ===`, or reads like one, such as `# Memo` or `*Move*`. */
function isReviewTitle(line: string): boolean {
	return /[#*_=[]|--/.test(line) && REVIEW_TITLES.has(line.replace(/[^\p{L}]/gu, "").toUpperCase());
}

/**
 * Whether `text` holds a review section. A title alone can be prose. `===`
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
		details = Boolean(field) && (details || REVIEW_METADATA_KEYS.has(field));
		return field === "batchid" || (section && REVIEW_FIELDS.has(field));
	});
}

/** Whether `text`, a note without its properties, holds properties between two `---` lines anyway. */
export function holdsProperties(text: string): boolean {
	let block: string[] | null = null;
	let first = !text.startsWith("---");
	for (const line of text.split("\n")) {
		const end = /^[\s>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*(?:---|\.\.\.)[ \t]*$/.test(line);
		if (!end) {
			block?.push(line);
			// Only blank lines can come before a block that is still the note's first.
			if (!block && line.trim()) first = false;
			continue;
		}
		if (block?.some((inner) => isProperty(inner))) return true;
		if (first && block?.some((inner) => /^[\w"'][^:]*:(?:[ \t]|$)/.test(inner))
			&& block.every((inner) => /^(?:[\w"'][^:]*:(?:[ \t].*)?|[ \t].*|-[ \t].*|#.*|)$/.test(inner))) return true;
		if (block) first = false;
		// One line can end a block and start the next.
		block = [];
	}
	return false;
}

function isProperty(line: string): boolean {
	const key = nameOf(line).replace(/[ -]/g, "").toLowerCase();
	return PROPERTIES.has(key) || /^gossamer/.test(key);
}
