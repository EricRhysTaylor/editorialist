import { computeNoteTextFingerprint } from "./review/SessionAxis";

/** The whole note right before and after an accepted suggestion went in. */
export interface NoteChange {
	before: string;
	after: string;
}

/** A stretch of the note: its first characters, and the length and fingerprint of all of it. */
export interface NoteExcerpt {
	start: string;
	fingerprint: string;
}

/** The stretch of the note that an accepted suggestion changed, with a little text on each side, as it read before and after. */
export interface AppliedChange {
	before: NoteExcerpt;
	after: NoteExcerpt;
}

const AROUND = 40;
const LONGEST_START = 200;
// The note's two ends, so an excerpt that reaches one is only found there.
const withEnds = (text: string): string => `\u0002${text}\u0003`;

function excerptOf(text: string): NoteExcerpt {
	return { start: text.slice(0, LONGEST_START), fingerprint: computeNoteTextFingerprint(text) };
}

function placeOf(text: string, { start, fingerprint }: NoteExcerpt): number {
	const length = parseInt(fingerprint, 10);
	for (let at = text.indexOf(start); start && at !== -1; at = text.indexOf(start, at + 1)) {
		if (computeNoteTextFingerprint(text.slice(at, at + length)) === fingerprint) return at;
	}
	return -1;
}

const holds = (text: string, excerpt: NoteExcerpt): boolean => placeOf(text, excerpt) !== -1;

function sameStart(one: string, other: string): number {
	const shorter = Math.min(one.length, other.length);
	let same = 0;
	while (same < shorter && one[same] === other[same]) same++;
	return same;
}

/** What to save about an accepted change, or undefined when the note still holds the old stretch elsewhere, so finding it says nothing. */
export function recordAppliedChange(noteBefore: string, noteAfter: string): AppliedChange | undefined {
	const [before, after] = [withEnds(noteBefore), withEnds(noteAfter)];
	const shorter = Math.min(before.length, after.length);
	const same = sameStart(before, after);
	let sameEnd = 0;
	while (sameEnd < shorter - same && before[before.length - 1 - sameEnd] === after[after.length - 1 - sameEnd]) sameEnd++;
	const around = (text: string): NoteExcerpt => excerptOf(text.slice(Math.max(0, same - AROUND), text.length - Math.max(0, sameEnd - AROUND)));
	const change = { before: around(before), after: around(after) };
	return holds(after, change.before) ? undefined : change;
}

/** Whether the note reads as it did before the change: the old stretch is back, character for character, and the new one is gone. */
export function isChangeUndone(noteText: string, change: AppliedChange): boolean {
	const text = withEnds(noteText);
	return holds(text, change.before) && !holds(text, change.after);
}

/** Where the change stands in the note, or -1 when the text around it is no longer as it was. */
export function findAppliedChange(noteText: string, { before, after }: AppliedChange): number {
	const at = placeOf(withEnds(noteText), after);
	return at === -1 ? -1 : Math.max(0, at + sameStart(before.start, after.start) - 1);
}

export function isAppliedChange(value: unknown): value is AppliedChange {
	const isExcerpt = (excerpt: Partial<NoteExcerpt> | undefined): boolean =>
		typeof excerpt?.start === "string" && typeof excerpt.fingerprint === "string";
	const change = value as Partial<AppliedChange> | null | undefined;
	return isExcerpt(change?.before) && isExcerpt(change?.after);
}
