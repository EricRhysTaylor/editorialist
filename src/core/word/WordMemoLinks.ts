import type { ReviewImportNoteGroup, ReviewSweepRegistryEntry } from "../../models/ReviewImport";
import type { SceneMemo } from "../../models/ReviewSuggestion";

import { computeNoteTextFingerprint } from "../review/SessionAxis";

function fingerprint(memo: SceneMemo): string {
	return computeNoteTextFingerprint([memo.strengths, memo.issues, memo.body]
		.filter(part => part?.trim()).join("\n\n").trim().replace(/\r\n/g, "\n"));
}

type Links = ReviewSweepRegistryEntry["wordMemoLinks"];

// Keep the Word-specific mapping with the pass. Existing inline imports keep
// their ordinary, readable memo format. External files retain their own IDs.
export function wordMemoLinks(groups: ReviewImportNoteGroup[], destinationId?: (path: string) => string | undefined): Links {
	const links = groups.flatMap(group => {
		const ids = (group.memos ?? []).map(memo => memo.source.wordCommentId ?? "");
		return ids.some(Boolean) ? [{ path: group.filePath, sceneId: destinationId?.(group.filePath), ids, fingerprints: group.memos.map(fingerprint) }] : [];
	});
	return links.length ? links : undefined;
}

export function readMemoLinks(raw: unknown): Links {
	if (!Array.isArray(raw)) return;
	return raw.flatMap((row: NonNullable<Links>[number]) =>
		typeof row?.path === "string" && (!row.sceneId || typeof row.sceneId === "string") &&
		Array.isArray(row.ids) && row.ids.every(id => typeof id === "string" && /^[A-Za-z0-9_-]{0,64}$/.test(id))
			&& Array.isArray(row.fingerprints) && row.fingerprints.length === row.ids.length
		&& row.fingerprints.every(value => typeof value === "string" && /^\d+:\d+$/.test(value))
			? [{ path: row.path, sceneId: row.sceneId, ids: row.ids, fingerprints: row.fingerprints }] : []);
}

export function linkWordMemos(
	memos: SceneMemo[], path: string, sceneId: string | undefined,
	lookup: (batchId: string) => Links,
): SceneMemo[] {
	const byBatch = new Map<string, SceneMemo[]>();
	for (const memo of memos) {
		const batch = memo.source.batchId;
		if (!batch || memo.source.wordCommentId) continue;
		const entries = byBatch.get(batch) ?? [];
		entries.push(memo);
		byBatch.set(batch, entries);
	}
	const linked = new Map<SceneMemo, string>();
	for (const [batch, entries] of byBatch) {
		const rows = lookup(batch) ?? [];
		const atPath = rows.filter(row => row.path === path);
		const exact = atPath.filter(row => row.sceneId && row.sceneId === sceneId);
		const byId = rows.filter(row => sceneId && row.sceneId === sceneId);
		// Adding a primary ID can supersede editorial_id. The unchanged path,
		// batch and comment fingerprint still identify that note.
		const matches = exact.length ? exact : byId.length ? byId : atPath;
		const row = matches[0];
		if (!row || matches.length !== 1) continue;
		// Reordering or deleting a different comment must not shift reply IDs.
		// Repeated texts are distinguishable by occurrence only while all remain.
		const current = new Map<string, SceneMemo[]>();
		for (const memo of entries) {
			const key = fingerprint(memo);
			const group = current.get(key) ?? [];
			group.push(memo);
			current.set(key, group);
		}
		const original = new Map<string, string[]>();
		row.fingerprints.forEach((key, index) => {
			const group = original.get(key) ?? [];
			group.push(row.ids[index] ?? "");
			original.set(key, group);
		});
		for (const [key, group] of current) {
			const ids = original.get(key);
			if (ids?.length !== group.length) continue;
			group.forEach((memo, index) => {
				const id = ids[index];
				if (id) linked.set(memo, id);
			});
		}
	}
	return memos.map(memo => {
		const id = linked.get(memo);
		return id ? { ...memo, source: { ...memo.source, wordCommentId: id } } : memo;
	});
}
