import type { ReviewImportNoteGroup, ReviewSweepRegistryEntry } from "../../models/ReviewImport";
import type { SceneMemo } from "../../models/ReviewSuggestion";

type Links = ReviewSweepRegistryEntry["wordMemoLinks"];

// Keep the Word-specific mapping with the pass. Existing inline imports keep
// their ordinary, readable memo format. External files retain their own IDs.
export function wordMemoLinks(groups: ReviewImportNoteGroup[]): Links {
	const links = groups.flatMap(group => {
		const ids = (group.memos ?? []).map(memo => memo.source.wordCommentId ?? "");
		return ids.some(Boolean) ? [{ path: group.filePath, sceneId: group.sceneId, ids }] : [];
	});
	return links.length ? links : undefined;
}

export function readMemoLinks(raw: unknown): Links {
	if (!Array.isArray(raw)) return;
	return raw.flatMap((row: NonNullable<Links>[number]) =>
		typeof row?.path === "string" && (!row.sceneId || typeof row.sceneId === "string") &&
		Array.isArray(row.ids) && row.ids.every(id => typeof id === "string" && /^[A-Za-z0-9_-]{0,64}$/.test(id))
			? [{ path: row.path, sceneId: row.sceneId, ids: row.ids }] : []);
}

export function linkWordMemos(
	memos: SceneMemo[], path: string, sceneId: string | undefined,
	lookup: (batchId: string) => Links,
): SceneMemo[] {
	const byBatch = new Map<string, SceneMemo[]>();
	for (const memo of memos) {
		const batch = memo.source.batchId;
		if (!batch || batch.startsWith("external-")) continue;
		const entries = byBatch.get(batch) ?? [];
		entries.push(memo);
		byBatch.set(batch, entries);
	}
	const linked = new Map<SceneMemo, string>();
	for (const [batch, entries] of byBatch) {
		const matches = lookup(batch)?.filter(row => row.sceneId ? row.sceneId === sceneId : row.path === path);
		if (matches?.length !== 1 || matches[0]?.ids.length !== entries.length) continue;
		const ids = matches[0].ids;
		entries.forEach((memo, i) => {
			const id = ids[i];
			if (id) linked.set(memo, id);
		});
	}
	return memos.map(memo => {
		const id = linked.get(memo);
		return id ? { ...memo, source: { ...memo.source, wordCommentId: id } } : memo;
	});
}
