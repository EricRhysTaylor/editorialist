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

/**
 * The stretch of the note that an accepted suggestion changed, as it read before and
 * after, and a little of the note on each side of it. The sides stop short of every
 * other accepted change: that one can be undone, or made again, without this one.
 */
export interface AppliedChange {
	left: string;
	right: string;
	/** For an insertion touching another edit, keep that seam both ways. */
	alternate?: { left: string; right: string };
	before: NoteExcerpt;
	after: NoteExcerpt;
}

const AROUND = 40;
const LONGEST_START = 200;
// The note's two ends, so a side that reaches one is only found there.
const withEnds = (text: string): string => `\u0002${text}\u0003`;

function excerptOf(text: string): NoteExcerpt {
	return { start: text.slice(0, LONGEST_START), fingerprint: computeNoteTextFingerprint(text) };
}

const lengthOf = ({ fingerprint }: NoteExcerpt): number => parseInt(fingerprint, 10);

/** Where `stretch` starts in the text, between the change's two sides, or -1. It is not looked for from `except` to `exceptEnd`. */
function placeOf(text: string, { left, right }: AppliedChange, stretch: NoteExcerpt, except = -1, exceptEnd = except): number {
	const lead = left + stretch.start;
	const length = lengthOf(stretch);
	// With no words and no sides there is nothing to find.
	let at = lead || right ? text.indexOf(lead) : -1;
	while (at !== -1) {
		const from = at + left.length;
		if ((from < except || from > exceptEnd) && text.startsWith(right, from + length) && computeNoteTextFingerprint(text.slice(from, from + length)) === stretch.fingerprint) return from;
		const next = text.indexOf(lead, at + 1);
		at = next > at ? next : -1;
	}
	return -1;
}

const holds = (text: string, change: AppliedChange, stretch: NoteExcerpt): boolean => placeOf(text, change, stretch) !== -1;

/** How many characters two texts open with alike. */
export function sameStart(one: string, other: string): number {
	const shorter = Math.min(one.length, other.length);
	let same = 0;
	while (same < shorter && one[same] === other[same]) same++;
	return same;
}

/** Cuts a side of the change back, unless its old stretch could then be found in the note as it reads now. */
function cutBack(change: AppliedChange, side: { left?: string; right?: string }, noteNow: string): void {
	const cut = { ...change, ...side };
	if (cut.left !== change.left || cut.right !== change.right) {
		if (!holds(noteNow, cut, cut.before)) Object.assign(change, side);
	}
}

/**
 * For a change recorded again from the note as it read when it was accepted. `earlier` is the
 * record kept since. Changes accepted beside it later cut its sides back, and they are not in
 * that old text. So the new record's sides are held to the lengths the earlier one has now.
 */
export function keepCuts(change: AppliedChange, earlier: AppliedChange, noteNow: string): void {
	if (earlier.alternate && !change.before.start) change.alternate = earlier.alternate;
	const left = change.left.slice(Math.max(0, change.left.length - earlier.left.length));
	cutBack(change, { left, right: change.right.slice(0, earlier.right.length) }, withEnds(noteNow));
}

/**
 * What to save about an accepted change, or undefined when the note still holds the old stretch elsewhere, so finding it says nothing.
 * `others` are the note's other accepted changes. Where this change is made in the text beside one of them, that side of the other is cut back to end at this change.
 */
export function recordAppliedChange(noteBefore: string, noteAfter: string, others: AppliedChange[] = []): AppliedChange | undefined {
	const [before, after] = [withEnds(noteBefore), withEnds(noteAfter)];
	const shorter = Math.min(before.length, after.length);
	const same = sameStart(before, after);
	let sameEnd = 0;
	while (sameEnd < shorter - same && before[before.length - 1 - sameEnd] === after[after.length - 1 - sameEnd]) sameEnd++;
	const end = before.length - sameEnd;
	let from = Math.max(0, same - AROUND);
	let to = Math.min(before.length, end + AROUND);
	let adjacent: { left: string; right: string } | undefined;
	for (const other of others) {
		const at = placeOf(before, other, other.after);
		if (at === -1) continue;
		const otherEnd = at + lengthOf(other.after);
		// A pure insertion has no old words. Cutting either side to zero
		// would make the remaining side alone look like an undo. Save the
		// two exact contexts instead, whether the neighbour came first or last.
		if (otherEnd === same || at === end) {
			if (!other.before.start) {
				const newAt = otherEnd === same ? at : after.length - sameEnd;
				const context = {
					left: after.slice(Math.max(0, newAt - AROUND), newAt),
					right: after.slice(newAt + lengthOf(other.after), newAt + lengthOf(other.after) + AROUND),
				};
				if (!holds(after, { ...other, ...context }, other.before)) other.alternate = context;
			}
			if (same === end && lengthOf(other.before) <= AROUND) {
				const restored = before.slice(0, at) + other.before.start + before.slice(otherEnd);
				const seam = otherEnd === same ? at + other.before.start.length : at;
				adjacent = { left: restored.slice(Math.max(0, seam - AROUND), seam), right: restored.slice(seam, seam + AROUND) };
			}
		}
		if (otherEnd <= same) {
			from = Math.max(from, otherEnd);
			cutBack(other, { right: other.right.slice(0, same - otherEnd) }, after);
		} else if (at >= end) {
			to = Math.min(to, at);
			cutBack(other, { left: other.left.slice(Math.max(0, other.left.length - (at - end))) }, after);
		}
	}
	const between = (start: number, stop: number): AppliedChange => ({
		left: before.slice(start, same),
		right: before.slice(end, stop),
		before: excerptOf(before.slice(same, end)),
		after: excerptOf(after.slice(same, after.length - sameEnd)),
	});
	const change = between(from, to);
	if (!holds(after, change, change.before)) return change;
	// Words added right against another accepted change have no old words and one
	// empty side, so the old stretch is found wherever the other side stands. With
	// the whole of both sides it is told apart, for as long as that other change stays.
	const whole = between(Math.max(0, same - AROUND), Math.min(before.length, end + AROUND));
	if (adjacent && !holds(after, { ...whole, ...adjacent }, whole.before)) whole.alternate = adjacent;
	return holds(after, whole, whole.before) ? undefined : whole;
}

/** Whether the note reads as it did before the change: the old stretch is back, character for character, and the new one is gone. */
export function isChangeUndone(noteText: string, change: AppliedChange): boolean {
	const text = withEnds(noteText);
	if (change.alternate && !change.before.start) {
		const other = { ...change, ...change.alternate };
		if (holds(text, change, change.after) || holds(text, other, change.after)) return false;
		return holds(text, change, change.before) || holds(text, other, change.before);
	}
	const back = placeOf(text, change, change.before);
	// A change that only took words away, with another accepted change right against
	// them, has an empty new stretch and one empty side. That reads as made wherever
	// the other side stands: right before the words that are back when the right side
	// is empty, right after them when the left side is. There the old stretch is what
	// the note says.
	return back !== -1 && placeOf(text, change, change.after, back, back + lengthOf(change.before)) === -1;
}

/** Where the change stands in the note, or -1 when the text around it is no longer as it was. */
export function findAppliedChange(noteText: string, change: AppliedChange): number {
	const text = withEnds(noteText);
	let at = placeOf(text, change, change.after);
	if (at === -1 && change.alternate) at = placeOf(text, { ...change, ...change.alternate }, change.after);
	// The two stretches of a change read from the earlier shape open with the same text before the change.
	return at === -1 ? -1 : Math.max(0, at + sameStart(change.before.start, change.after.start) - 1);
}

/**
 * A saved change, or undefined when the value is not one. Builds of main from before the
 * sides were kept apart saved no sides: each stretch had the text around it inside it.
 * Such a change is read with empty sides, so it is found, and found undone, as it was then.
 */
export function readAppliedChange(value: unknown): AppliedChange | undefined {
	const isExcerpt = (excerpt: Partial<NoteExcerpt> | undefined): excerpt is NoteExcerpt =>
		typeof excerpt?.start === "string" && typeof excerpt.fingerprint === "string";
	const { left = "", right = "", before, after, alternate } = (value ?? {}) as Partial<AppliedChange>;
	if (typeof left !== "string" || typeof right !== "string" || !isExcerpt(before) || !isExcerpt(after)) return undefined;
	const change: AppliedChange = { left, right, before, after };
	if (!before.start && typeof alternate?.left === "string" && typeof alternate.right === "string"
		&& alternate.left.length <= AROUND && alternate.right.length <= AROUND) {
		change.alternate = { left: alternate.left, right: alternate.right };
	}
	return change;
}
