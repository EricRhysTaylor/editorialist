import { readMemoLinks } from "../../core/word/WordMemoLinks";
// Pure persisted-data normalization for the review registry. Extracted
// verbatim from ReviewRegistryService (the private normalize* methods +
// the inline reviewer-signal-index guard in load()). No instance state was
// referenced, so these are plain functions. Behavior — including the legacy
// enum coercion via ReviewStatusModel, the `Date.now()` fallbacks, the
// resolvedCount->acceptedCount migration, and the frozen sweep decision
// counts — is byte-identical. This is normalization ONLY; it never changes
// the persisted data shape and performs no migration write-back.
//
// The protecting tests are the Pass-2 invariants
// (ReviewRegistryService.invariants.test.ts: legacy aliases, null/garbage
// blobs, load->build->load round-trip) plus direct tests here.

import type {
	AuthorQueryDecisionRecord,
	EditorReplyRecord,
	PersistedReviewDecisionRecord,
	ReviewerSignalRecord,
	SceneReviewRecord,
} from "../../models/ContributorProfile";
import { readAppliedChange } from "../../core/AppliedChange";
import type { ReviewSweepRegistryEntry } from "../../models/ReviewImport";
import {
	normalizeReviewDecisionStatus,
	normalizeSceneStatus,
	normalizeSweepStatus,
} from "../../core/status/ReviewStatusModel";

export function normalizeReviewDecisionIndex(
	// `status` is widened to include the legacy "later" value this function
	// exists to coerce. It has to be Omit-ed out of the Partial first: in an
	// intersection a property must satisfy every member, so
	// `Partial<PersistedReviewDecisionRecord> & { status?: ... | "later" }`
	// silently forbids the very value the widening was added for.
	index:
		| Partial<
				Record<
					string,
					Omit<Partial<PersistedReviewDecisionRecord>, "status"> & {
						status?: PersistedReviewDecisionRecord["status"] | "later";
					}
				>
		  >
		| undefined,
): Record<string, PersistedReviewDecisionRecord> {
	if (!index || typeof index !== "object") {
		return {};
	}

	return Object.fromEntries(
		Object.entries(index).map(([key, record]) => {
			const applied = readAppliedChange(record?.applied);
			return [
				key,
				{
					key,
					status: normalizeReviewDecisionStatus(record?.status),
					updatedAt: record?.updatedAt ?? Date.now(),
					sessionId: record?.sessionId,
					sessionStartedAt: record?.sessionStartedAt,
					...(applied ? { applied } : {}),
				},
			];
		}),
	);
}

// Author-query decisions: only "resolved" / "dismissed" are ever stored, so any
// unrecognized status is dropped (the record is skipped → query stays open).
export function normalizeAuthorQueryDecisions(
	index: Partial<Record<string, Partial<AuthorQueryDecisionRecord>>> | undefined,
): Record<string, AuthorQueryDecisionRecord> {
	if (!index || typeof index !== "object") {
		return {};
	}

	const result: Record<string, AuthorQueryDecisionRecord> = {};
	for (const [key, record] of Object.entries(index)) {
		const status = record?.status;
		if (status !== "resolved" && status !== "dismissed") {
			continue;
		}
		result[key] = {
			key,
			status,
			updatedAt: record?.updatedAt ?? Date.now(),
		};
	}
	return result;
}

// Replies with no text are not stored, so an emptied reply reads as none.
export function normalizeEditorReplies(index: unknown): Record<string, EditorReplyRecord> {
	if (!index || typeof index !== "object") {
		return {};
	}
	const result: Record<string, EditorReplyRecord> = {};
	for (const [key, record] of Object.entries(index as Record<string, Partial<EditorReplyRecord> | undefined>)) {
		if (typeof record?.text !== "string" || !record.text.trim()) {
			continue;
		}
		result[key] = { key, text: record.text, updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : Date.now() };
	}
	return result;
}

// Reviewer signals carry no legacy enum; the original load() kept the saved
// object as-is (same reference, no clone) when it was an object, else {}.
export function normalizeReviewerSignalIndex(
	index: Record<string, ReviewerSignalRecord> | undefined,
): Record<string, ReviewerSignalRecord> {
	return index && typeof index === "object" ? index : {};
}

export function normalizeSceneReviewIndex(
	index:
		| Partial<
				Record<
					string,
					Omit<Partial<SceneReviewRecord>, "status"> & {
						resolvedCount?: number;
						status?: SceneReviewRecord["status"] | "not_started";
					}
				>
		  >
		| undefined,
): Record<string, SceneReviewRecord> {
	if (!index || typeof index !== "object") {
		return {};
	}

	return Object.fromEntries(
		Object.entries(index).map(([notePath, record]) => {
			return [
				notePath,
				{
					sceneId: record?.sceneId,
					notePath: record?.notePath ?? notePath,
					noteTitle: record?.noteTitle ?? notePath,
					bookLabel: record?.bookLabel,
					batchIds: [...(record?.batchIds ?? [])],
					batchCount: record?.batchCount ?? (record?.batchIds?.length ?? 0),
					batchTallies: record?.batchTallies?.version === 1 ? structuredClone(record.batchTallies) : undefined,
					...(Array.isArray(record?.alsoInNote) ? { alsoInNote: [...record.alsoInNote] } : {}),
					pendingCount: record?.pendingCount ?? 0,
					unresolvedCount: record?.unresolvedCount ?? 0,
					deferredCount: record?.deferredCount ?? 0,
					acceptedCount: record?.acceptedCount ?? record?.resolvedCount ?? 0,
					rejectedCount: record?.rejectedCount ?? 0,
					rewrittenCount: record?.rewrittenCount ?? 0,
					status: normalizeSceneStatus(record?.status),
					lastUpdated: record?.lastUpdated ?? Date.now(),
					cleanedAt: record?.cleanedAt,
				},
			];
		}),
	);
}

export function normalizeSweepRegistry(
	registry:
		| Partial<
				Record<
					string,
					Omit<Partial<ReviewSweepRegistryEntry>, "status"> & {
						status?: ReviewSweepRegistryEntry["status"] | "cleaned_up" | "imported";
					}
				>
		  >
		| undefined,
): Record<string, ReviewSweepRegistryEntry> {
	if (!registry || typeof registry !== "object") {
		return {};
	}

	return Object.fromEntries(
		Object.entries(registry).map(([batchId, entry]) => {
			return [
				batchId,
				{
					batchId,
					contentHash: entry?.contentHash ?? "",
					wordMemoLinks: readMemoLinks(entry?.wordMemoLinks),
					...(entry?.separateReview === true ? { separateReview: true } : {}),
					activeBookLabel: entry?.activeBookLabel,
					activeBookSourceFolder: entry?.activeBookSourceFolder,
					cleanedAt: entry?.cleanedAt,
					endedAt: entry?.endedAt,
					editorialRevisionUpdatedNotePaths: [...(entry?.editorialRevisionUpdatedNotePaths ?? [])],
					importedAt: entry?.importedAt ?? Date.now(),
					importedNotePaths: [...(entry?.importedNotePaths ?? [])],
					currentNotePath: entry?.currentNotePath,
					sceneOrder: [...(entry?.sceneOrder ?? [])],
					status: normalizeSweepStatus(entry?.status),
					...(Array.isArray(entry?.studioAcceptedIds)
						? { studioAcceptedIds: entry.studioAcceptedIds.filter(id => typeof id === "string") } : {}),
					totalSuggestions: entry?.totalSuggestions ?? 0,
					updatedAt: entry?.updatedAt ?? Date.now(),
					// Frozen historical decision counts: preserve across reload.
					// Dropping these reset every cleaned sweep's Recent Reviews
					// stats to zero on each plugin restart.
					acceptedCount: entry?.acceptedCount,
					rejectedCount: entry?.rejectedCount,
					rewrittenCount: entry?.rewrittenCount,
					deferredCount: entry?.deferredCount,
					...(entry?.clearedTallies && typeof entry.clearedTallies === "object" ? { clearedTallies: structuredClone(entry.clearedTallies) } : {}),
					...(typeof entry?.wordSource?.path === "string" && typeof entry.wordSource.editor === "string"
						? { wordSource: { path: entry.wordSource.path, editor: entry.wordSource.editor, ...(typeof entry.wordSource.digest === "string" ? { digest: entry.wordSource.digest } : {}) } }
						: {}),
					...(typeof entry?.responseSavedAt === "number" ? { responseSavedAt: entry.responseSavedAt } : {}),
					...(typeof entry?.contributorId === "string" && entry.contributorId ? { contributorId: entry.contributorId } : {}),
				},
			];
		}),
	);
}
