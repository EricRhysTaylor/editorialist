import { findEmphasisMarkers, pairEmphasisMarkers } from "./Emphasis";
import { fold, tokenize } from "./EmphasisCarry";

interface Token {
	text: string;
	/** How deep in italics or bold it stands: 1 for italics, 2 for bold, 3 for both. */
	emphasis: number;
}

// The words, marks and spaces of a passage without its emphasis markers, each
// with the emphasis it stands in, which can start outside the passage.
function tokensOf(text: string, from = 0, to = text.length): Token[] {
	const markers = findEmphasisMarkers(text);
	const phrases = pairEmphasisMarkers(markers).flatMap(({ open, close }) => open && close ? [{ from: open.end, to: close.start, depth: open.mark.length }] : []);
	const at: number[] = [];
	for (let index = from; index < to; index++) {
		if (!markers.some((marker) => marker.start <= index && index < marker.end)) at.push(index);
	}
	const tokens: Token[] = [];
	let next = 0;
	for (const token of tokenize(at.map((index) => text[index]).join(""))) {
		const start = at[next]!;
		next += token.length;
		tokens.push({ text: token, emphasis: phrases.reduce((sum, phrase) => phrase.from <= start && start < phrase.to ? sum + phrase.depth : sum, 0) });
	}
	while (tokens[0] && !tokens[0].text.trim()) tokens.shift();
	while (tokens.at(-1) && !tokens.at(-1)!.text.trim()) tokens.pop();
	return tokens;
}

/**
 * Whether a change that leaves every word as it was, such as quotes, dashes, spacing or italics, still
 * stands in the note between `from` and `to`. Only what the change touched counts, so italics the author
 * added since, or had there before, don't matter. Null when the change touches words too.
 */
export function keepsPunctuationChange(noteText: string, from: number, to: number, original: string, revised: string): boolean | null {
	const before = tokensOf(original);
	const after = tokensOf(revised);
	const now = tokensOf(noteText, from, to);
	if (before.length !== after.length || before.some((token, index) => fold(token.text) !== fold(after[index]!.text))) return null;
	if (now.length !== after.length) return false;
	for (const part of ["text", "emphasis"] as const) {
		const changed = after.flatMap((token, index) => token[part] === before[index]![part] ? [] : [index]);
		if (changed.length) return changed.some((index) => now[index]![part] === after[index]![part]);
	}
	return null;
}
