import { createManuscriptTarget, normalizeManuscriptTarget } from "../core/ManuscriptTarget";
import { normalizePendingMoves, normalizeSceneLinks } from "../core/review/SceneLinks";
import { normalizeEditLedger } from "../core/review/EditLedger";
import { normalizeEditorialDeliveries } from "../core/EditorialDeliveries";
import { normalizeRevisionPlans } from "../core/planning/RevisionPlan";
// Versioning + migration shim for Editorialist persisted plugin data.
//
// Version 2 adds per-book revision plans. Legacy review shapes continue to use
// their existing normalizers. Unknown plan versions stop loading rather than
// silently discard scheduling data.

import type {
	AuthorQueryDecisionRecord,
	ContributorProfile,
	EditorialistPluginData,
	EditorialistSettings,
	PersistedReviewDecisionRecord,
	ReviewerSignalRecord,
	SceneReviewRecord,
} from "../models/ContributorProfile";
import type { ReviewSweepRegistryEntry } from "../models/ReviewImport";
import {
	normalizeAuthorQueryDecisions,
	normalizeEditorReplies,
	normalizeReviewDecisionIndex,
	normalizeReviewerSignalIndex,
	normalizeSceneReviewIndex,
	normalizeSweepRegistry,
} from "./registry/ReviewRegistryNormalization";

export const EDITORIALIST_PLUGIN_DATA_VERSION = 2 as const;

// Current shape of per-batch attribution across BOTH persisted indexes.
// Version 1 is the first shape where a record — reviewer signal or review
// decision — carries the batch of the review block its suggestion was parsed
// from, rather than one note-level batch for every record in the note, and
// where the signal key carries that batch. Persisted data below this version
// gets the one-time repair pass in
// ReviewRegistryService.migrateBatchAttribution().
export const BATCH_ATTRIBUTION_VERSION = 1 as const;

// Absent / garbage reads as 0 — "never migrated" — which is exactly right for
// every data.json written before the attribution fix. A fresh install starts at
// the current version (see emptyPluginData) so it never runs the repair.
export function normalizeBatchAttributionVersion(value: unknown): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

export interface MigrationLogger {
	warn(message: string): void;
}

const defaultLogger: MigrationLogger = {
	// Intentional: this is the migrator's diagnostic surface for unknown
	// future schema versions. Loud, not silent.
	warn: (message) => console.warn(message),
};

export function defaultEditorialistSettings(): EditorialistSettings {
	return {
		cutFolderOverride: "",
		bookFolderOverride: "",
		detectFileWrittenReviewBlocks: false,
		effort: {
			wordsPerNewScene: 1500,
			draftRateWordsPerHour: 750,
			minutesPerDirective: 12,
			dailyWritingHours: 2,
		},
	};
}

// Clamp a persisted numeric setting to a positive value, falling back to the
// default when missing or garbage. Also used by setEffortSettings so a bad
// value from the settings UI can't go live for the session.
export function positiveNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

// Tolerant settings normalizer: a non-string or garbage field collapses to the
// empty-string "unset" default so a malformed data.json never throws
// downstream.
export function normalizeEditorialistSettings(raw: unknown): EditorialistSettings {
	const defaults = defaultEditorialistSettings();
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return defaults;
	}

	const candidate = raw as Record<string, unknown>;
	const cutFolderOverride =
		typeof candidate.cutFolderOverride === "string" ? candidate.cutFolderOverride : defaults.cutFolderOverride;
	const bookFolderOverride =
		typeof candidate.bookFolderOverride === "string" ? candidate.bookFolderOverride : defaults.bookFolderOverride;
	const detectFileWrittenReviewBlocks =
		typeof candidate.detectFileWrittenReviewBlocks === "boolean"
			? candidate.detectFileWrittenReviewBlocks
			: defaults.detectFileWrittenReviewBlocks;

	const rawEffort =
		typeof candidate.effort === "object" && candidate.effort !== null
			? (candidate.effort as Record<string, unknown>)
			: {};
	const effort = {
		wordsPerNewScene: positiveNumber(rawEffort.wordsPerNewScene, defaults.effort.wordsPerNewScene),
		draftRateWordsPerHour: positiveNumber(rawEffort.draftRateWordsPerHour, defaults.effort.draftRateWordsPerHour),
		minutesPerDirective: positiveNumber(rawEffort.minutesPerDirective, defaults.effort.minutesPerDirective),
		dailyWritingHours: positiveNumber(rawEffort.dailyWritingHours, defaults.effort.dailyWritingHours),
	};

	return {
		cutFolderOverride,
		bookFolderOverride,
		...(typeof candidate.manuscriptNames === "object" && candidate.manuscriptNames !== null && "version" in candidate.manuscriptNames && candidate.manuscriptNames.version === 1 && "folders" in candidate.manuscriptNames && typeof candidate.manuscriptNames.folders === "object" && candidate.manuscriptNames.folders !== null ? { manuscriptNames: { version: 1 as const, folders: Object.fromEntries(Object.entries(candidate.manuscriptNames.folders).filter(([path, name]) => Boolean(path) && typeof name === "string" && Boolean(name.trim()))) } } : {}),
		...(candidate.manuscriptTarget !== undefined ? { manuscriptTarget: normalizeManuscriptTarget(candidate.manuscriptTarget) } : {}),
		detectFileWrittenReviewBlocks,
		effort,
		...(typeof candidate.authorName === "string" && candidate.authorName.trim() ? { authorName: candidate.authorName.trim() } : {}),
	};
}

export function emptyPluginData(): EditorialistPluginData {
	return {
		version: EDITORIALIST_PLUGIN_DATA_VERSION,
		revisionPlans: normalizeRevisionPlans(undefined),
	editorialDeliveries: normalizeEditorialDeliveries(undefined),
		editLedger: normalizeEditLedger(undefined),
		batchAttributionVersion: BATCH_ATTRIBUTION_VERSION,
		reviewerProfiles: [],
		reviewerSignalIndex: {},
		reviewDecisionIndex: {},
		authorQueryDecisions: {},
		editorReplies: {},
		sceneReviewIndex: {},
		sweepRegistry: {},
		settings: { ...defaultEditorialistSettings(), manuscriptTarget: createManuscriptTarget("none") },
	};
}

export function migratePluginData(
	raw: unknown,
	logger: MigrationLogger = defaultLogger,
): EditorialistPluginData {
	if (!isPlainObject(raw)) {
		return emptyPluginData();
	}

	const detectedVersion = readSchemaVersion(raw.version);

	// Explicit handling for unknown future versions: best-effort normalize so
	// a forward-then-back downgrade does not destroy data on disk, but warn
	// loudly so a developer or user notices the mismatch. The next save will
	// stamp the current version label.
	if (detectedVersion !== null && detectedVersion > EDITORIALIST_PLUGIN_DATA_VERSION) {
		logger.warn(
			`Editorialist persisted data version ${detectedVersion} is newer than the supported version ${EDITORIALIST_PLUGIN_DATA_VERSION}. ` +
				`Loading with best-effort normalization; the next save will rewrite the on-disk version to ${EDITORIALIST_PLUGIN_DATA_VERSION}.`,
		);
	}

	// v2 adds versioned revision plans. Older data starts with an empty plan store.

	return normalizeIntoCurrent(raw);
}

function normalizeIntoCurrent(raw: Record<string, unknown>): EditorialistPluginData {
	const reviewerProfiles = Array.isArray(raw.reviewerProfiles)
		? (raw.reviewerProfiles as ContributorProfile[])
		: [];

	return {
		version: EDITORIALIST_PLUGIN_DATA_VERSION,
		revisionPlans: normalizeRevisionPlans(raw.revisionPlans),
	editorialDeliveries: normalizeEditorialDeliveries(raw.editorialDeliveries),
		editLedger: normalizeEditLedger(raw.editLedger),
		batchAttributionVersion: normalizeBatchAttributionVersion(raw.batchAttributionVersion),
		reviewerProfiles,
		reviewerSignalIndex: normalizeReviewerSignalIndex(
			pickObject(raw.reviewerSignalIndex) as Record<string, ReviewerSignalRecord> | undefined,
		),
		reviewDecisionIndex: normalizeReviewDecisionIndex(
			pickObject(raw.reviewDecisionIndex) as
				| Partial<Record<string, Partial<PersistedReviewDecisionRecord> & { status?: PersistedReviewDecisionRecord["status"] | "later" }>>
				| undefined,
		),
		authorQueryDecisions: normalizeAuthorQueryDecisions(
			pickObject(raw.authorQueryDecisions) as
				| Partial<Record<string, Partial<AuthorQueryDecisionRecord>>>
				| undefined,
		),
		editorReplies: normalizeEditorReplies(pickObject(raw.editorReplies)),
		sceneReviewIndex: normalizeSceneReviewIndex(
			pickObject(raw.sceneReviewIndex) as
				| Partial<Record<string, Partial<SceneReviewRecord> & { resolvedCount?: number; status?: SceneReviewRecord["status"] | "not_started" }>>
				| undefined,
		),
		sweepRegistry: normalizeSweepRegistry(
			pickObject(raw.sweepRegistry) as
				| Partial<Record<string, Partial<ReviewSweepRegistryEntry> & { status?: ReviewSweepRegistryEntry["status"] | "cleaned_up" | "imported" }>>
				| undefined,
		),
		...(raw.sceneLinks === undefined ? {} : { sceneLinks: normalizeSceneLinks(raw.sceneLinks) }),
		...(raw.pendingSceneMoves === undefined ? {} : { pendingSceneMoves: normalizePendingMoves(raw.pendingSceneMoves) }),
		settings: normalizeEditorialistSettings(raw.settings),
	};
}

function readSchemaVersion(value: unknown): number | null {
	if (typeof value !== "number") {
		return null;
	}
	if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
		return null;
	}
	return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickObject(value: unknown): Record<string, unknown> | undefined {
	return isPlainObject(value) ? value : undefined;
}
