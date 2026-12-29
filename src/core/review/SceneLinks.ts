/**
 * What Editorialist has seen happen to the note behind a reviewed scene, kept
 * in its own data. A review file names a scene by the id and place it had at
 * import. These say when that note was given another id, or was deleted.
 * Nothing is guessed: a link is saved only for a change seen as it happened.
 */
export interface SceneLink {
	/** The id the note has now. Empty when its id was removed. */
	id?: string;
	/** When the note file was created. A note without an id is known by it. */
	created?: number;
	/** The note at this place was deleted or cut. A note there since is another one. */
	gone?: { place: string; text: string };
}

export type SceneLinks = Record<string, SceneLink>;

/** A review never changes, so its checksum and a scene's position name that scene for good. */
export const sceneLinkKey = (reviewChecksum: string, index: number): string => `${reviewChecksum}#${index}`;

/** A note's words without its properties. */
export function noteWords(text: string): string {
	return text.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, "").trim();
}

/** Names a note's words without keeping them. Empty for a note without words: nothing tells those apart. */
export function wordsPrint(words: string): string {
	if (!words) return "";
	let one = 2166136261, two = 5381;
	for (let index = 0; index < words.length; index += 1) {
		const code = words.charCodeAt(index);
		one = Math.imul(one ^ code, 16777619);
		two = (Math.imul(two, 33) + code) | 0;
	}
	return [words.length, one >>> 0, two >>> 0].map((part) => part.toString(36)).join("-");
}

export function normalizePendingMoves(raw: unknown): Record<string, string[]> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((entry): entry is [string, string[]] =>
		Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every((text) => typeof text === "string")));
}

export function normalizeSceneLinks(raw: unknown): SceneLinks {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const links: SceneLinks = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== "object") continue;
		const { id, created, gone } = value as { id?: unknown; created?: unknown; gone?: { place?: unknown; text?: unknown } };
		const link: SceneLink = {
			...(typeof id === "string" ? { id } : {}),
			...(typeof created === "number" ? { created } : {}),
			...(gone && typeof gone.place === "string" && typeof gone.text === "string" ? { gone: { place: gone.place, text: gone.text } } : {}),
		};
		if (link.id !== undefined || link.gone) links[key] = link;
	}
	return links;
}
