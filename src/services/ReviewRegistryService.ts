import { linkWordMemos } from "../core/word/WordMemoLinks";
import { findAppliedChange, isChangeUndone, keepCuts, recordAppliedChange, type AppliedChange, type NoteChange } from "../core/AppliedChange";
import { knownManuscriptFolders, moveFolderPath } from "../core/ManuscriptReassociation";
import { manuscriptScopeKey, resolveManuscriptTarget, type ManuscriptTarget } from "../core/ManuscriptTarget";
import { saveOpenEditors } from "./SaveOpenEditors";
import { normalizeEditorialDeliveries, updateDelivery, type EditorialDelivery } from "../core/EditorialDeliveries";
import { normalizeRevisionPlans, emptyRevisionPlan, type RevisionPlan, type RevisionPlanStore } from "../core/planning/RevisionPlan";
import { TFile, TFolder, type App } from "obsidian";
import { extractReviewBlocks, findImportedReviewBlocks, findSceneReviewBlocks } from "../core/ReviewBlockFormat";
import type { ReviewEngine } from "../core/ReviewEngine";
import { getSuggestionSignatureParts } from "../core/OperationSupport";
import {
	isSceneNoteForScope,
	getBookHintForPath,
	getSceneIdForFile,
	isPathInFolderScope,
	type ActiveBookScopeInfo,
	getFrontmatterStringValues,
} from "../core/VaultScope";
import {
	isExternalReviewPass,
	type ReviewImportBatch,
	type ReviewImportNoteGroup,
	type ReviewSweepRegistryEntry,
	type ReviewSweepStatus,
} from "../models/ReviewImport";
import type { AuthorQueryStatus, ReviewSession, ReviewSuggestion } from "../models/ReviewSuggestion";
import type {
	AuthorQueryDecisionRecord,
	EditorReplyRecord,
	EditorialistEffortSettings,
	EditorialistPluginData,
	EditorialistSettings,
	PersistedReviewDecisionRecord,
	ContributorProfile,
	ReviewerSignalRecord,
	SceneReviewRecord,
} from "../models/ContributorProfile";
import type { ContributorDirectory } from "../state/ContributorDirectory";
import { ReviewerStatsProjector } from "./registry/ReviewerStatsProjector";
import { ReviewDecisionIndex } from "./registry/ReviewDecisionIndex";
import {
	normalizeAuthorQueryDecisions,
	normalizeEditorReplies,
	normalizeReviewDecisionIndex,
	normalizeReviewerSignalIndex,
	normalizeSceneReviewIndex,
	normalizeSweepRegistry,
} from "./registry/ReviewRegistryNormalization";

// What load() actually receives: whatever was on disk, including the legacy and
// partial record shapes each normalizer is written to repair. Typing the
// parameter as Partial<EditorialistPluginData> demanded already-valid records
// and made that tolerance unreachable. Deriving the loose fields from the
// normalizers themselves keeps this in step with them.
export type PersistedEditorialistData = Omit<
	Partial<EditorialistPluginData>,
	"reviewDecisionIndex" | "sceneReviewIndex" | "sweepRegistry"
> & {
	reviewDecisionIndex?: Parameters<typeof normalizeReviewDecisionIndex>[0];
	sceneReviewIndex?: Parameters<typeof normalizeSceneReviewIndex>[0];
	sweepRegistry?: Parameters<typeof normalizeSweepRegistry>[0];
};
import { authorQueryKey } from "../core/AuthorQueryMarker";
import { normalizePendingMoves, normalizeSceneLinks, type SceneLink, type SceneLinks } from "../core/review/SceneLinks";
import type { SceneIdChange } from "./ExternalReviewStore";
import { SweepRegistryManager } from "./registry/SweepRegistryManager";
import { SceneInventoryBuilder } from "./registry/SceneInventoryBuilder";
import { getSceneBatchTally, tallyReviewStatuses } from "../core/review/SweepCompletion";
import { liveEdits, type EditMatrixScene, type LiveEdit } from "../core/review/EditMatrix";
import { ledgerScenes, normalizeEditLedger, recordLiveEdits, renameLedgerNote, startNewRound, type EditLedgerStore, type EditRound } from "../core/review/EditLedger";
import {
	EDITORIALIST_PLUGIN_DATA_VERSION,
	BATCH_ATTRIBUTION_VERSION,
	defaultEditorialistSettings,
	normalizeEditorialistSettings,
	normalizeBatchAttributionVersion,
	positiveNumber,
} from "./PluginDataMigration";

interface ReviewActivitySummary {
	accepted: number;
	cleanedSweeps: number;
	completedSweeps: number;
	deferred: number;
	inProgressSweeps: number;
	pending: number;
	processed: number;
	rejected: number;
	rewritten: number;
	totalSuggestions: number;
	totalSweeps: number;
	unresolved: number;
}

export interface BatchDecisionStats {
	accepted: number;
	deferred: number;
	rejected: number;
	rewritten: number;
}

interface TrackingIdentitySummary {
	editorialIdCount: number;
	genericFrontmatterIdCount: number;
	missingCount: number;
	mode: "editorial-note-ids" | "frontmatter-ids" | "path-fallback" | "radial-timeline";
	rtSceneIdCount: number;
	trackedCount: number;
}

/** `entry` is the entry's own words and which of the entries with those words it is. */
interface RawAcceptance { change: NoteChange; applied?: AppliedChange; entry: string }

function rawEntryOf({ operation, executionMode, contributor: { raw }, why, source, ...suggestion }: ReviewSuggestion): string {
	const parts = suggestion.parsedParts ?? getSuggestionSignatureParts({ operation, ...suggestion } as ReviewSuggestion);
	return JSON.stringify([operation, executionMode, raw.rawName, raw.rawType, raw.rawProvider, raw.rawModel, parts, why, source.twin ?? 0]);
}

export class ReviewRegistryService {
	hasReviewFiles?: (id: string) => boolean;
	isArchivedReview?: (id: string) => boolean | undefined;
	liveSceneCount?: (id: string) => number | undefined;
	private scopeResolution = 0;
	private inventoryResolution = 0;
	private reread: Promise<void> | null = null;
	private rereadAgain = false;
	private disconnectedManuscriptFolders: string[] = [];
	private activeBookScope: ActiveBookScopeInfo = {
		label: null,
		sourceFolder: null,
		structured: false,
	};
	private reviewDecisionIndex: Record<string, PersistedReviewDecisionRecord> = {};
	private authorQueryDecisions: Record<string, AuthorQueryDecisionRecord> = {};
	private editorReplies: Record<string, EditorReplyRecord> = {};
	private reviewerSignalIndex: Record<string, ReviewerSignalRecord> = {};
	private sceneReviewIndex: Record<string, SceneReviewRecord> = {};
	private sweepRegistry: Record<string, ReviewSweepRegistryEntry> = {};
	private sceneLinks: SceneLinks = {};
	private pendingSceneMoves: Record<string, string[]> = {};
	private batchAttributionVersion = 0;
	private editorialDeliveries = normalizeEditorialDeliveries(undefined);
	private revisionPlans: RevisionPlanStore = normalizeRevisionPlans(undefined);
	// The plans as last saved: what a failed save returns to.
	private savedRevisionPlans = this.revisionPlans;
	private loads = 0;
	private editLedger: EditLedgerStore = normalizeEditLedger(undefined);
	private settings: EditorialistSettings = defaultEditorialistSettings();
	private readonly statsProjector: ReviewerStatsProjector;
	private readonly sweepManager: SweepRegistryManager;
	private readonly inventoryBuilder: SceneInventoryBuilder;
	private readonly decisionIndex: ReviewDecisionIndex;
	// What was accepted in raw review blocks since the plugin started, by
	// `rawKeyOf`. It is only saved once the block is formalized and so belongs to a pass.
	private rawAcceptances = new Map<string, RawAcceptance>();
	// True from a write that failed until one succeeds. What the failed write
	// carried is already here in memory, so reading the notes again finds
	// nothing changed, and nothing else would write it.
	private writeOwed = false;

	constructor(
		private readonly app: App,
		private readonly reviewEngine: ReviewEngine,
		private readonly reviewerDirectory: ContributorDirectory,
		private readonly writeData: () => Promise<void>,
		// Returns the live editor buffer for `notePath` when that note is open
		// in a markdown leaf, or null when no such leaf exists. Injected so the
		// service does not reach `app.workspace` directly — main.ts owns the
		// workspace traversal, the service stays at the vault / persistence
		// layer.
		private readonly openNoteTextResolver: (notePath: string) => string | null,
	) {
		this.reviewEngine.savedAcceptance = (notePath, noteText, suggestion) => {
			const record = this.decisionIndex.getRecord(this.reviewDecisionIndex, notePath, suggestion);
			const raw = this.rawAcceptances.size > 0 ? this.rawAcceptances.get(this.findRawKey(notePath, noteText, suggestion)) : undefined;
			const accepted = raw ?? (record?.status === "accepted" ? record : null);
			return accepted && { status: accepted.applied && isChangeUndone(noteText, accepted.applied) ? "pending" : "accepted", change: accepted.applied };
		};
		this.statsProjector = new ReviewerStatsProjector(this.reviewerDirectory);
		this.sweepManager = new SweepRegistryManager({
			isArchivedReview: id => this.isArchivedReview?.(id),
			liveSceneCount: id => this.liveSceneCount?.(id),
			getSceneIdForNotePath: path => this.getSceneIdForNotePath(path),
			getSceneReviewIndex: () => this.sceneReviewIndex,
			getActiveBookScope: () => this.activeBookScope,
		});
		this.decisionIndex = new ReviewDecisionIndex({
			noteIdentitiesOf: (notePath) => this.getNoteIdentityKeys(notePath),
		});
		this.inventoryBuilder = new SceneInventoryBuilder({
			externalBlocks: path => this.reviewEngine.externalBlocks?.(path) ?? [],
			isUnavailablePass: id => this.isUnavailablePass(id),
			getMarkdownFiles: () => this.getScopedMarkdownFiles(),
			resolveNoteText: async (file) =>
				this.openNoteTextResolver(file.path) ?? (await this.app.vault.cachedRead(file)),
			buildEngineSession: (notePath, noteText) =>
				this.reviewEngine.buildSession(notePath, noteText, null),
			applyPersistedReviewState: (session) => this.applyPersistedReviewState(session),
			getPersistedDecisionRecord: (notePath, suggestion) =>
				this.decisionIndex.getRecord(this.reviewDecisionIndex, notePath, suggestion),
			getSceneId: (file) => getSceneIdForFile(this.app, file),
			getBookHint: (notePath) => getBookHintForPath(notePath, this.activeBookScope),
			getSceneReviewIndex: () => this.sceneReviewIndex,
			getFile: (notePath) => {
				const file = this.app.vault.getAbstractFileByPath(notePath);
				return file instanceof TFile ? file : null;
			},
			preserveMissingRecord: (notePath) => this.disconnectedManuscriptFolders.some((folder) => notePath.startsWith(`${folder}/`)),
		});
	}

	// Every save goes through here, so a failed one is remembered.
	private async persistData(): Promise<void> {
		try {
			await this.writeData();
			this.writeOwed = false;
		} catch (error) {
			this.writeOwed = true;
			throw error;
		}
	}

	// The scene index and sweep registry are keyed by note path, so a vault
	// rename has to move the tracking with the file — otherwise the old path
	// lingers as a ghost record the panel keeps offering as "next in sweep".
	// When the new path already has a record (the inventory re-scanned the
	// renamed note before this ran) the live record wins and the old one goes.
	async renameNotePath(oldPath: string, newPath: string): Promise<boolean> {
		if (oldPath === newPath) {
			return false;
		}

		this.moveRawAcceptances(oldPath, newPath);
		let changed = false;
		const moveIndex = <T extends { key: string }>(index: Record<string, T>): Record<string, T> => {
			const next = { ...index };
			for (const [key, record] of Object.entries(index)) {
				if (!key.startsWith(`${oldPath}::`)) continue;
				const mapped = newPath + key.slice(oldPath.length);
				const moved = { ...record, key: mapped };
				if (next[mapped] && JSON.stringify(next[mapped]) !== JSON.stringify(moved)) throw new Error("Review history already exists at the renamed note. Both sets were retained; resolve the overlapping history before continuing.");
				delete next[key]; next[mapped] = moved; changed = true;
			}
			return next;
		};
		// Validate every index before moving any live state.
		const decisions = moveIndex(this.reviewDecisionIndex), signals = moveIndex(this.reviewerSignalIndex), queries = moveIndex(this.authorQueryDecisions), replies = moveIndex(this.editorReplies);
		this.reviewDecisionIndex = decisions; this.reviewerSignalIndex = signals; this.authorQueryDecisions = queries; this.editorReplies = replies;
		const target = this.settings.manuscriptTarget;
		if (target?.kind === "note" && target.path === oldPath) {
			this.setManuscriptTarget({ ...target, path: newPath });
			changed = true;
		}
		const existing = this.sceneReviewIndex[oldPath];
		if (existing) {
			const { [oldPath]: _moved, ...rest } = this.sceneReviewIndex;
			this.sceneReviewIndex = rest;
			if (!this.sceneReviewIndex[newPath]) {
				this.sceneReviewIndex[newPath] = {
					...existing,
					notePath: newPath,
					noteTitle: newPath.split("/").pop()?.replace(/\.md$/i, "") ?? existing.noteTitle,
					bookLabel: getBookHintForPath(newPath, this.activeBookScope),
				};
			}
			changed = true;
		}

		for (const delivery of this.editorialDeliveries.deliveries) {
			if (delivery.files.includes(oldPath)) { delivery.files = delivery.files.map((path) => path === oldPath ? newPath : path); changed = true; }
			if (delivery.source === oldPath) { delivery.source = newPath; changed = true; }
		}
		for (const plan of Object.values(this.revisionPlans.books)) {
			for (const work of [...plan.progress?.open ?? [], ...plan.progress?.done ?? []]) {
				try { const parts: unknown = JSON.parse(work.key); if (Array.isArray(parts) && parts[1] === oldPath) { parts[1] = newPath; work.key = JSON.stringify(parts); changed = true; } } catch { /* Preserve unknown historical key formats. */ }
			}
			for (const target of plan.targets ?? []) {
				if (target.file === oldPath) { target.file = newPath; changed = true; }
			}
			for (const entry of plan.entries) {
				if (entry.source.path === oldPath) {
					entry.source.path = newPath;
					changed = true;
				}
			}
		}

		if (this.sweepManager.renameNotePath(this.sweepRegistry, oldPath, newPath)) {
			changed = true;
		}
		if (this.renameEngagementPaths(oldPath, newPath)) {
			changed = true;
		}
		if (renameLedgerNote(this.editLedger, oldPath, newPath)) {
			changed = true;
		}

		if (changed) {
			this.rebuildReviewerStatsFromSignals();
			await this.persistData();
		}
		return changed;
	}

	getSceneLinks(): Readonly<SceneLinks> { return this.sceneLinks; }

	/**
	 * Saves what became of reviewed notes. When a note's id changed, what the
	 * author decided in it, for every review, is filed under the new id.
	 */
	async saveSceneLinks(changes: Record<string, SceneLink | null>, idChange?: SceneIdChange): Promise<void> {
		const next = { ...this.sceneLinks };
		for (const [key, link] of Object.entries(changes)) {
			if (link) next[key] = link; else delete next[key];
		}
		this.sceneLinks = next;
		if (idChange) this.followSceneId(idChange);
		await this.persistData();
	}

	getPendingSceneMoves(): Readonly<Record<string, string[]>> { return this.pendingSceneMoves; }

	async savePendingSceneMoves(batchId: string, events: string[] | null): Promise<void> {
		const before = this.pendingSceneMoves;
		const { [batchId]: _done, ...rest } = before;
		const next = this.pendingSceneMoves = events ? { ...rest, [batchId]: events } : rest;
		try { await this.persistData(); }
		catch (error) { if (this.pendingSceneMoves === next) this.pendingSceneMoves = before; throw error; }
	}

	private followSceneId({ path, from, to }: SceneIdChange): void {
		const oldHead = `scene:${from}::`, newHead = to ? `scene:${to}::` : `${path}::`;
		// Another note with the old id, such as a copy, still finds its decisions there.
		const shared = this.app.vault.getMarkdownFiles().some((file) => file.path !== path && getSceneIdForFile(this.app, file) === from);
		const follow = <T extends { key: string; updatedAt?: number }>(index: Record<string, T>): Record<string, T> => {
			const next = { ...index };
			for (const [key, record] of Object.entries(index)) {
				if (!key.startsWith(oldHead)) continue;
				const moved = newHead + key.slice(oldHead.length);
				const held = next[moved];
				if (!held || (held.updatedAt ?? 0) < (record.updatedAt ?? 0)) next[moved] = { ...record, key: moved };
				if (!shared) delete next[key];
			}
			return next;
		};
		this.reviewDecisionIndex = follow(this.reviewDecisionIndex);
		// Signals are counted, so a copy would count twice. The next reading of the note files its own.
		if (!shared) this.reviewerSignalIndex = follow(this.reviewerSignalIndex);
	}

	/** A renamed file that is not a note: only engagement records point at those. */
	async renameEngagementFile(oldPath: string, newPath: string): Promise<boolean> {
		const changed = this.renameEngagementPaths(oldPath, newPath);
		if (changed) await this.persistData();
		return changed;
	}

	// Engagement paths follow a renamed file of any type: a document's working
	// note and file reference, and a record's file and the copy kept of it.
	private renameEngagementPaths(oldPath: string, newPath: string): boolean {
		let changed = false;
		for (const plan of Object.values(this.revisionPlans.books)) {
			for (const record of plan.project?.records ?? []) {
				if (record.referencePath === oldPath) { record.referencePath = newPath; changed = true; }
				if (record.archive?.copy === oldPath) { record.archive.copy = newPath; changed = true; }
			}
			for (const material of plan.project?.materials ?? []) {
				if (material.source === oldPath) { material.source = newPath; changed = true; }
				if (material.exportPath === oldPath) { material.exportPath = newPath; changed = true; }
			}
		}
		return changed;
	}

	load(savedData: PersistedEditorialistData | null): void {
		this.loads++;
		this.scopeResolution++;
		this.inventoryResolution++;
		this.reviewDecisionIndex = normalizeReviewDecisionIndex(savedData?.reviewDecisionIndex);
		this.authorQueryDecisions = normalizeAuthorQueryDecisions(savedData?.authorQueryDecisions);
		this.editorReplies = normalizeEditorReplies(savedData?.editorReplies);
		this.reviewerSignalIndex = normalizeReviewerSignalIndex(savedData?.reviewerSignalIndex);
		this.sceneReviewIndex = normalizeSceneReviewIndex(savedData?.sceneReviewIndex);
		this.sweepRegistry = normalizeSweepRegistry(savedData?.sweepRegistry);
		// An older backup can predate the move of these passes into separate files.
		for (const [id, entry] of Object.entries(this.sweepRegistry)) {
			if (this.isSeparateReviewPass(id)) entry.separateReview = true;
		}
		this.batchAttributionVersion = normalizeBatchAttributionVersion(savedData?.batchAttributionVersion);
		this.settings = normalizeEditorialistSettings(savedData?.settings);
		this.revisionPlans = this.savedRevisionPlans = normalizeRevisionPlans(savedData?.revisionPlans);
		this.editorialDeliveries = normalizeEditorialDeliveries(savedData?.editorialDeliveries);
		this.editLedger = normalizeEditLedger(savedData?.editLedger);
		this.sceneLinks = normalizeSceneLinks(savedData?.sceneLinks);
		this.pendingSceneMoves = normalizePendingMoves(savedData?.pendingSceneMoves);
	}

	associationSnapshot(): EditorialistPluginData { return structuredClone(this.buildPluginData([])); }

	async applyAssociationSnapshot(expected: EditorialistPluginData, next: EditorialistPluginData): Promise<void> {
		if (JSON.stringify(this.associationSnapshot()) !== JSON.stringify(expected)) throw new Error("Saved manuscript work changed. Refresh the reconnect preview before applying.");
		this.load(next);
		const applied = JSON.stringify(this.associationSnapshot());
		try { await this.persistData(); }
		catch (error) {
			if (JSON.stringify(this.associationSnapshot()) !== applied) throw new Error("Reconnect could not be saved and other work changed during recovery. Inspect the saved manuscript associations before retrying.");
			this.load(expected);
			try { await this.persistData(); } catch { throw new Error("Reconnect could not be saved. Prior associations are retained in memory, but could not be written to disk. Retry before closing the vault."); }
			throw error;
		}
	}

	getEditorialDeliveries(): EditorialDelivery[] { return structuredClone(this.editorialDeliveries.deliveries); }
	async saveEditorialDelivery(delivery: EditorialDelivery): Promise<void> {
		const previous = this.editorialDeliveries;
		const next = updateDelivery(previous, delivery);
		this.editorialDeliveries = next;
		try { await this.persistData(); }
		catch (error) { if (this.editorialDeliveries === next) this.editorialDeliveries = previous; throw error; }
	}

	getRevisionPlan(book: string): RevisionPlan {
		return structuredClone(this.revisionPlans.books[book] ?? { ...emptyRevisionPlan(), capacity: this.revisionPlans.capacity });
	}

	getRevisionPlanKeys(): string[] { return Object.keys(this.revisionPlans.books); }

	async setRevisionPlan(book: string, plan: RevisionPlan): Promise<void> {
		const previous = this.revisionPlans;
		// The saved plan's hours are the newest; they are everyone's hours.
		const next = normalizeRevisionPlans({ version: 1, capacity: plan.capacity, books: { ...previous.books, [book]: plan } });
		this.revisionPlans = next;
		// Edits made close together share one write, so when it fails the newest one
		// returns to the plans last written, not to the edit before it.
		try { await this.persistData(); }
		catch (error) { if (this.revisionPlans === next) this.revisionPlans = this.savedRevisionPlans; throw error; }
	}

	getSettings(): EditorialistSettings {
		return { ...this.settings };
	}

	getCutFolderOverride(): string {
		return this.settings.cutFolderOverride;
	}

	// Stores the raw override string (trimmed). Persistence is the caller's
	// responsibility — main.ts awaits savePluginData() after mutating settings.
	setCutFolderOverride(value: string): void {
		this.settings = {
			...this.settings,
			cutFolderOverride: value.trim(),
		};
	}

	// The author's name on comments written into an editor's Word file; an
	// empty name clears it. Caller persists via savePluginData().
	setAuthorName(value: string): void {
		const { authorName: _previous, ...rest } = this.settings;
		this.settings = value.trim() ? { ...rest, authorName: value.trim() } : rest;
	}

	getDetectFileWrittenReviewBlocks(): boolean {
		return this.settings.detectFileWrittenReviewBlocks;
	}

	// Toggles whether the launcher offers to formalize a raw review block written
	// straight into a note. Caller persists via savePluginData().
	setDetectFileWrittenReviewBlocks(value: boolean): void {
		this.settings = {
			...this.settings,
			detectFileWrittenReviewBlocks: value,
		};
	}

	// Merge a partial effort-settings patch, clamping each field the same way
	// load-time normalization does — a 0/negative/NaN patch value would
	// otherwise stay live (Infinity/NaN estimates) until the next reload.
	// Invalid fields keep their current value. Caller persists via
	// savePluginData().
	setEffortSettings(patch: Partial<EditorialistEffortSettings>): void {
		const current = this.settings.effort;
		const merged = { ...current, ...patch };
		this.settings = {
			...this.settings,
			effort: {
				wordsPerNewScene: positiveNumber(merged.wordsPerNewScene, current.wordsPerNewScene),
				draftRateWordsPerHour: positiveNumber(merged.draftRateWordsPerHour, current.draftRateWordsPerHour),
				minutesPerDirective: positiveNumber(merged.minutesPerDirective, current.minutesPerDirective),
				dailyWritingHours: positiveNumber(merged.dailyWritingHours, current.dailyWritingHours),
			},
		};
	}

	getBookFolderOverride(): string {
		return this.settings.bookFolderOverride;
	}

	// Stores the raw override string (trimmed). The caller persists and then
	// calls refreshActiveBookScope() so the new scope takes effect. Has no
	// effect while Radial Timeline is supplying the active-book scope.
	setBookFolderOverride(value: string): void {
		this.settings = {
			...this.settings,
			bookFolderOverride: value.trim(),
		};
	}

	rebuildReviewerStatsFromSignals(): void {
		this.statsProjector.rebuildFromSignals(this.reviewerSignalIndex);
	}

	/** Writes everything with `save`. A write can hold newer edits than the one that asked for it, so what it saved is recorded here. */
	async write(reviewerProfiles: ContributorProfile[], save: (data: EditorialistPluginData) => Promise<void>): Promise<void> {
		const plans = this.revisionPlans;
		const loads = this.loads;
		await save(this.buildPluginData(reviewerProfiles));
		// Data loaded meanwhile, such as a restored backup, replaced these plans.
		if (loads === this.loads) this.savedRevisionPlans = plans;
	}

	buildPluginData(reviewerProfiles: ContributorProfile[]): EditorialistPluginData {
		return {
			version: EDITORIALIST_PLUGIN_DATA_VERSION,
			revisionPlans: structuredClone(this.revisionPlans),
			editorialDeliveries: structuredClone(this.editorialDeliveries),
			editLedger: structuredClone(this.editLedger),
			batchAttributionVersion: this.batchAttributionVersion,
			reviewerProfiles,
			reviewerSignalIndex: this.reviewerSignalIndex,
			reviewDecisionIndex: this.reviewDecisionIndex,
			authorQueryDecisions: this.authorQueryDecisions,
			editorReplies: this.editorReplies,
			sceneReviewIndex: this.sceneReviewIndex,
			sweepRegistry: this.sweepRegistry,
			...(Object.keys(this.sceneLinks).length > 0 ? { sceneLinks: this.sceneLinks } : {}),
			...(Object.keys(this.pendingSceneMoves).length > 0 ? { pendingSceneMoves: this.pendingSceneMoves } : {}),
			settings: { ...this.settings },
		};
	}

	getActiveBookScopeInfo(): ActiveBookScopeInfo {
		return structuredClone(this.activeBookScope);
	}

	usesSceneTerminology(notePath?: string): boolean {
		if (notePath) {
			return this.isSceneClassNote(notePath);
		}

		return Boolean(this.activeBookScope.sourceFolder);
	}

	isRadialTimelineScene(notePath: string): boolean {
		if (!this.activeBookScope.sourceFolder) {
			return false;
		}

		return this.isSceneClassNote(notePath) && isPathInFolderScope(notePath, this.activeBookScope.sourceFolder);
	}

	async registerReviewFiles(ids: string[]): Promise<void> {
		let dirty = false;
		for (const id of ids) {
			const entry = this.sweepRegistry[id];
			if (entry && !isExternalReviewPass(id, entry)) {
				entry.separateReview = true;
				dirty = true;
			}
		}
		if (dirty) await this.persistData();
	}

	// The visible list hides missing packages during sync. A restored scene may
	// still contain a full original block, which the migration verifies itself.
	migrationEntries(): ReviewSweepRegistryEntry[] {
		return Object.values(this.sweepRegistry);
	}

	getSweepRegistryEntries(): ReviewSweepRegistryEntry[] {
		return this.sweepManager.getEntries(this.sweepRegistry);
	}

	// The public list filters out passes still syncing. Author-file safeguards
	// must still recognize their original IDs after migration.
	isSeparateReviewPass(id: string): boolean {
		return this.hasReviewFiles?.(id) || this.isArchivedReview?.(id) !== undefined || isExternalReviewPass(id, this.sweepRegistry[id]);
	}

	private isUnavailablePass(id: string): boolean {
		return this.isSeparateReviewPass(id) && this.isArchivedReview?.(id) === undefined;
	}

	getSweepRegistryEntry(batchId?: string): ReviewSweepRegistryEntry | null {
		return this.sweepManager.getEntry(this.sweepRegistry, batchId);
	}

	// The active book's record of edits for the current round: whatever is in
	// the review blocks now, the agendas' directives the caller gathered, and
	// the last known state of edits whose scene has since been cleaned.
	// Reading it brings the record up to date.
	async collectEditMatrix(directives: readonly LiveEdit[], expected = manuscriptScopeKey(this.activeBookScope)): Promise<{ scenes: EditMatrixScene[]; startedAt: number; rounds: EditRound[] }> {
		const assertBook = () => {
			if (expected !== manuscriptScopeKey(this.activeBookScope)) throw new Error("The active book changed. Refresh the panel and try again.");
		};
		assertBook();
		const book = this.editLedgerBookKey();
		// Keep the old ledger even if the files arrive partway through this scan.
		const unavailable = new Set(Object.keys(this.sweepRegistry).filter(id => this.isUnavailablePass(id)));
		const live: LiveEdit[] = [...directives];
		const pass = (batchId: string | undefined) => {
			const entry = batchId ? this.sweepManager.getEntry(this.sweepRegistry, batchId) : undefined;
			return { fromWord: Boolean(entry?.wordSource), importedAt: entry?.importedAt ?? null };
		};
		for (const record of this.getSceneReviewRecords({ activeBookOnly: true })) {
			if (record.batchCount === 0) continue;
			const file = this.app.vault.getAbstractFileByPath(record.notePath);
			if (!(file instanceof TFile)) continue;
			const noteText = this.openNoteTextResolver(record.notePath) ?? (await this.app.vault.cachedRead(file));
			assertBook();
			const session = this.applyPersistedReviewState(this.reviewEngine.buildSession(record.notePath, noteText, null));
			live.push(...liveEdits(record.notePath, record.noteTitle, session.suggestions, pass));
		}
		assertBook();
		const { book: next, changed } = recordLiveEdits(this.editLedger.books[book], live, Date.now(),
			id => unavailable.has(id) || this.isUnavailablePass(id));
		if (changed) {
			this.editLedger = { ...this.editLedger, books: { ...this.editLedger.books, [book]: next } };
		}
		// An unchanged retry can still represent decisions held only in memory.
		if (changed || this.writeOwed) {
			await this.persistData();
			assertBook();
		}
		return { scenes: ledgerScenes(next), startedAt: next.startedAt, rounds: structuredClone(next.rounds) };
	}

	// Clears the handled edits from the active book's record so the grid starts
	// the next round empty; with `archive`, the finished round's totals are kept.
	async startNewEditRound(archive: boolean): Promise<void> {
		const book = this.editLedgerBookKey();
		const current = this.editLedger.books[book];
		if (!current) return;
		const previous = this.editLedger;
		const next = { ...previous, books: { ...previous.books, [book]: startNewRound(current, Date.now(), archive) } };
		this.editLedger = next;
		try { await this.persistData(); }
		catch (error) { if (this.editLedger === next) this.editLedger = previous; throw error; }
	}

	private editLedgerBookKey(): string {
		return this.activeBookScope.sourceFolder ?? "";
	}

	getSceneReviewRecords(options?: { activeBookOnly?: boolean }): SceneReviewRecord[] {
		const records = Object.values(this.sceneReviewIndex).sort((left, right) => {
			if (left.status !== right.status) {
				return this.getSceneReviewStatusRank(left.status) - this.getSceneReviewStatusRank(right.status);
			}

			return right.lastUpdated - left.lastUpdated;
		});

		if (options?.activeBookOnly && (this.activeBookScope.sourceFolder || this.activeBookScope.target)) {
			return records.filter((record) => {
				const file = this.app.vault.getAbstractFileByPath(record.notePath);
				return file instanceof TFile && isSceneNoteForScope(this.app, file, this.activeBookScope, this.settings.cutFolderOverride);
			});
		}

		return records;
	}

	getTrackingIdentitySummary(options?: { activeBookOnly?: boolean }): TrackingIdentitySummary {
		const records = this.getSceneReviewRecords(options).filter((record) => record.status !== "cleaned");
		let editorialIdCount = 0;
		let genericFrontmatterIdCount = 0;
		let rtSceneIdCount = 0;
		let missingCount = 0;

		for (const record of records) {
			const file = this.app.vault.getAbstractFileByPath(record.notePath);
			if (!(file instanceof TFile)) {
				missingCount += 1;
				continue;
			}

			const frontmatter =
				this.app.metadataCache.getFileCache(file)?.frontmatter;
			const editorialIds = getFrontmatterStringValues(frontmatter, [
				"editorial_id",
				"editorialId",
				"EditorialId",
			]);
			const rtIds = getFrontmatterStringValues(frontmatter, [
				"id",
				"Id",
				"ID",
				"sceneid",
				"sceneId",
				"SceneId",
				"scene_id",
				"Scene_ID",
			]);

			if (editorialIds.length > 0) {
				editorialIdCount += 1;
				continue;
			}

			if (rtIds.length > 0) {
				if (this.isRadialTimelineScene(record.notePath)) {
					rtSceneIdCount += 1;
				} else {
					genericFrontmatterIdCount += 1;
				}
				continue;
			}

			missingCount += 1;
		}

		if (rtSceneIdCount > 0 && missingCount === 0 && genericFrontmatterIdCount === 0 && editorialIdCount === 0) {
			return {
				trackedCount: records.length,
				rtSceneIdCount,
				editorialIdCount,
				genericFrontmatterIdCount,
				missingCount,
				mode: "radial-timeline",
			};
		}

		if (editorialIdCount > 0 && missingCount === 0 && genericFrontmatterIdCount === 0 && rtSceneIdCount === 0) {
			return {
				trackedCount: records.length,
				rtSceneIdCount,
				editorialIdCount,
				genericFrontmatterIdCount,
				missingCount,
				mode: "editorial-note-ids",
			};
		}

		if (genericFrontmatterIdCount > 0 && missingCount === 0 && editorialIdCount === 0 && rtSceneIdCount === 0) {
			return {
				trackedCount: records.length,
				rtSceneIdCount,
				editorialIdCount,
				genericFrontmatterIdCount,
				missingCount,
				mode: "frontmatter-ids",
			};
		}

		return {
			trackedCount: records.length,
			rtSceneIdCount,
			editorialIdCount,
			genericFrontmatterIdCount,
			missingCount,
			mode: "path-fallback",
		};
	}

	getReviewActivitySummary(): ReviewActivitySummary {
		const signalTotals = tallyReviewStatuses(
			Object.values(this.reviewerSignalIndex).map((profile) => profile.status),
		);
		const entries = this.getSweepRegistryEntries();

		return {
			...signalTotals,
			processed: signalTotals.accepted + signalTotals.rejected + signalTotals.rewritten,
			totalSweeps: entries.length,
			inProgressSweeps: entries.filter((entry) => entry.status === "in_progress").length,
			completedSweeps: entries.filter((entry) => entry.status === "completed").length,
			cleanedSweeps: entries.filter((entry) => entry.status === "cleaned").length,
		};
	}

	// Recent Reviews should read decisions from the same durable source as the
	// Settings activity summary. Modern signal records carry sessionId ===
	// batchId, which is exact; legacy records can still be approximated by
	// joining the sweep's historical note identities.
	//
	// Once a batch has any exact record, its note's legacy records are NOT
	// added in. An unstamped record on a shared note may belong to a different
	// batch — the attribution repair leaves a record unstamped precisely when
	// its batch could not be determined — so counting it here would be a
	// guess. The cost is that a batch whose repair was partial under-reports
	// its unstamped remainder; that is the conservative side, and the mixed
	// case is pinned by test so the choice cannot drift silently.
	getStudioDecision(notePath: string, batchId: string, studioId: string) {
		for (const key of this.decisionIndex.studioKeys(notePath, batchId, studioId)) {
			const record = this.reviewDecisionIndex[key];
			if (record?.sessionId === batchId) return record.status;
		}
		return this.sweepRegistry[batchId]?.studioAcceptedIds?.includes(studioId) ? "accepted" : undefined;
	}

	getBatchDecisionStats(batchId: string): BatchDecisionStats {
		const entry = this.getSweepRegistryEntry(batchId);
		const exactStatuses = Object.values(this.reviewerSignalIndex)
			.filter((record) => record.sessionId === batchId)
			.map((record) => record.status);
		const signalTotals = tallyReviewStatuses(
			exactStatuses.length > 0 ? exactStatuses : this.getLegacyBatchSignalStatuses(batchId),
		);

		// A cleared pass keeps its final counts even while stale per-note signals
		// are pruned. A pass cleaned one scene at a time saved only its last scenes'
		// counts, so there the signals stand while they know of more decisions.
		const savedCount = (entry?.acceptedCount ?? 0) + (entry?.rejectedCount ?? 0) + (entry?.rewrittenCount ?? 0) + (entry?.deferredCount ?? 0);
		const signalCount = signalTotals.accepted + signalTotals.rejected + signalTotals.rewritten + signalTotals.deferred;
		const useSavedCounts = entry?.status === "ended_early" || (entry?.status === "cleaned" && savedCount >= signalCount);
		if (signalTotals.totalSuggestions > 0 && !useSavedCounts) {
			return {
				accepted: signalTotals.accepted,
				deferred: signalTotals.deferred,
				rejected: signalTotals.rejected,
				rewritten: signalTotals.rewritten,
			};
		}

		if (entry) {
			return {
				accepted: entry.acceptedCount ?? 0,
				deferred: entry.deferredCount ?? 0,
				rejected: entry.rejectedCount ?? 0,
				rewritten: entry.rewrittenCount ?? 0,
			};
		}

		let accepted = 0;
		let deferred = 0;
		let rejected = 0;
		let rewritten = 0;
		for (const record of this.getSceneReviewRecords()) {
			const tally = getSceneBatchTally(record, batchId);
			if (!tally) continue;
			accepted += tally.accepted;
			deferred += tally.deferred;
			rejected += tally.rejected;
			rewritten += tally.rewritten;
		}
		return { accepted, deferred, rejected, rewritten };
	}

	// Resume detection for the import/Begin flow. Only an `in_progress` sweep is
	// genuinely resumable; a `completed` sweep is finished work (offering to
	// "open" it made completed work look resumable) and a `cleaned` sweep no
	// longer has blocks. Re-importing identical content whose sweep is already
	// completed therefore starts a fresh pass instead of reopening the old one.
	findDuplicateSweep(batch: ReviewImportBatch): ReviewSweepRegistryEntry | null {
		return this.sweepManager.findDuplicate(this.sweepRegistry, batch);
	}

	applyPersistedReviewState(session: ReviewSession): ReviewSession {
		const hydrated = this.decisionIndex.applyTo(this.reviewDecisionIndex, session);
		// Reconcile query-memo lifecycle from the separate authorQueryDecisions
		// index. Plain memos are untouched; queries default to "open" when there
		// is no stored decision. Every session-build path calls this method, so
		// query status survives reload everywhere for free.
		const linked = hydrated.memos.length ? linkWordMemos(hydrated.memos, session.notePath,
			this.getSceneIdForNotePath(session.notePath), id => this.sweepRegistry[id]?.wordMemoLinks) : hydrated.memos;
		const memos = linked.map((memo) => {
			if (memo.kind !== "query" || !memo.question) {
				return memo;
			}
			const record = this.authorQueryDecisions[authorQueryKey(hydrated.notePath, memo.question)];
			const status: AuthorQueryStatus = record?.status ?? "open";
			return { ...memo, status };
		});
		return { ...hydrated, memos };
	}

	// Persists a resolve/dismiss decision for a query memo. "open" is never
	// stored — callers don't reopen in the current UI, but if they did, clearing
	// the key would suffice. Idempotent: re-persisting the same status is a no-op.
	async persistAuthorQueryDecision(
		notePath: string,
		question: string,
		status: Exclude<AuthorQueryStatus, "open">,
		options?: { persist?: boolean },
	): Promise<void> {
		const key = authorQueryKey(notePath, question);
		if (this.authorQueryDecisions[key]?.status === status) {
			return;
		}
		this.authorQueryDecisions[key] = { key, status, updatedAt: Date.now() };
		if (options?.persist !== false) {
			await this.persistData();
		}
	}

	getEditorReplies(): Readonly<Record<string, string>> {
		return Object.fromEntries(Object.values(this.editorReplies).map((record) => [record.key, record.text]));
	}

	// Saves the author's reply to one item of an editor's pass; an empty reply
	// removes it. The caller decides when to write data.json, so a reply typed
	// in a text box is saved once the author pauses rather than on every key.
	setEditorReply(key: string, text: string): void {
		if (text.trim()) {
			this.editorReplies[key] = { key, text, updatedAt: Date.now() };
		} else {
			delete this.editorReplies[key];
		}
	}

	captureReviewDecisionRollback(notePath: string, suggestion: ReviewSuggestion): () => void {
		return this.decisionIndex.captureRollback(this.reviewDecisionIndex, notePath, suggestion);
	}

	async persistReviewDecision(
		notePath: string,
		suggestion: ReviewSuggestion,
		status: PersistedReviewDecisionRecord["status"],
		options?: { persist?: boolean; sessionId?: string; sessionStartedAt?: number; change?: NoteChange },
	): Promise<void> {
		const { change } = options ?? {};
		const applied = change && recordAppliedChange(change.before, change.after, this.acceptedChangesIn(notePath));
		const noteText = change?.before ?? this.openNoteTextResolver(notePath);
		this.rawAcceptances.delete(this.findRawKey(notePath, noteText, suggestion));
		const rawKey = this.rawKeyOf(notePath, noteText, suggestion);
		if (status === "accepted" && change && rawKey) this.rawAcceptances.set(rawKey, { change, applied, entry: rawEntryOf(suggestion) });
		const changed = this.decisionIndex.persist(this.reviewDecisionIndex, notePath, suggestion, status, {
			sessionId: options?.sessionId,
			sessionStartedAt: options?.sessionStartedAt,
			applied,
		});
		if (changed && options?.persist !== false) {
			await this.persistData();
		}
	}

	// What is saved of every accepted change in the note. A change accepted beside
	// one of them cuts back what that one says of the text around it.
	private acceptedChangesIn(notePath: string): AppliedChange[] {
		const heads = this.getNoteIdentityKeys(notePath).map((identity) => `${identity}::`);
		const saved = Object.values(this.reviewDecisionIndex).filter(({ key, status }) => status === "accepted" && heads.some((head) => key.startsWith(head)));
		const raw = [...this.rawAcceptances].filter(([key]) => (JSON.parse(key) as [string])[0] === notePath).map(([, accepted]) => accepted);
		return [...saved, ...raw].flatMap(({ applied }) => applied ? [applied] : []);
	}

	// Names an entry of a raw block by its note, the block's text and its place
	// in the block. Empty for any other entry, and when two blocks in the note
	// read the same: those can't be told apart later.
	private rawKeyOf(notePath: string, noteText: string | null, { source }: ReviewSuggestion): string {
		if (source.batchId || noteText === null) return "";
		const blocks = extractReviewBlocks(noteText, { stopAtFence: false }).map((each) => noteText.slice(each.startOffset, each.endOffset));
		const block = blocks[source.blockIndex];
		return block && blocks.indexOf(block) === blocks.lastIndexOf(block) ? JSON.stringify([notePath, block, source.entryIndex]) : "";
	}

	// The key in `rawAcceptances` for an entry of a raw block, or empty. When the
	// block's text has changed since, the same entry of the same note keeps its
	// acceptance, as long as the note still shows the change made or undone.
	private findRawKey(notePath: string, noteText: string | null, suggestion: ReviewSuggestion, exact = this.rawKeyOf(notePath, noteText, suggestion)): string {
		if (this.rawAcceptances.has(exact)) return exact;
		if (suggestion.source.batchId || noteText === null) return "";
		for (const [key, { applied, entry }] of this.rawAcceptances) {
			const [acceptedPath, block] = JSON.parse(key) as [string, string, number];
			// A block that is still there keeps its own acceptances.
			if (acceptedPath !== notePath || noteText.includes(block) || !applied || entry !== rawEntryOf(suggestion)) continue;
			if (findAppliedChange(noteText, applied) !== -1 || isChangeUndone(noteText, applied)) return key;
		}
		return "";
	}

	/** What was accepted in raw blocks follows a renamed note, or every note of a renamed folder. */
	moveRawAcceptances(oldPath: string, newPath: string): void {
		this.rawAcceptances = new Map([...this.rawAcceptances].map(([key, accepted]) => {
			const [notePath, ...entry] = JSON.parse(key) as [string, string, number];
			return [JSON.stringify([moveFolderPath(notePath, oldPath, newPath), ...entry]), accepted];
		}));
	}

	// The raw block `rawBlock` of the open note becomes `stampedBlock`, which has
	// a batch. What the author accepted in it since the plugin started is saved
	// under that batch. Call it before the open note changes: the next session is built from the note. When the block
	// loses its batch again because saving failed, `undo` takes all of it back.
	saveRawAcceptances(notePath: string, rawBlock: string, stampedBlock: string, noteText: string, batchId: string): { saved: Promise<void>; undo: () => void } {
		const stamp = (text: string, block: string): string => text.replace(block, () => stampedBlock);
		const entries = this.reviewEngine.buildSession(notePath, noteText, null).suggestions;
		const noteNow = stamp(noteText, rawBlock);
		const { suggestions } = this.reviewEngine.buildSession(notePath, noteNow, null);
		const moved: Array<{ rawKey: string; accepted: RawAcceptance; key: string }> = [];
		const accepting = [...this.rawAcceptances.keys()];
		const found: Array<{ suggestion: ReviewSuggestion; rawKey: string; accepted: RawAcceptance }> = [];
		for (const suggestion of suggestions.filter(({ source }) => source.batchId === batchId)) {
			const { blockIndex, entryIndex } = suggestion.source;
			const entry = entries.find(({ source }) => source.blockIndex === blockIndex && source.entryIndex === entryIndex);
			const rawKey = entry ? this.findRawKey(notePath, noteText, entry, JSON.stringify([notePath, rawBlock, entryIndex])) : "";
			const accepted = this.rawAcceptances.get(rawKey);
			if (!accepted) continue;
			// Taken here, so the next entry with the same words finds its own.
			this.rawAcceptances.delete(rawKey);
			// Undone in the note since, before anything read the note again: the acceptance ends here.
			if (accepted.applied && isChangeUndone(noteText, accepted.applied)) continue;
			found.push({ suggestion, rawKey, accepted });
		}
		// Saved in the order they were accepted: each is recorded beside the earlier ones, as the note read then.
		for (const { suggestion, rawKey, accepted } of found.sort((one, other) => accepting.indexOf(one.rawKey) - accepting.indexOf(other.rawKey))) {
			const { before, after } = accepted.change;
			// The note as it read then has the block as it read then.
			const [, block] = JSON.parse(rawKey) as [string, string, number];
			const applied = recordAppliedChange(stamp(before, block), stamp(after, block), this.acceptedChangesIn(notePath));
			// An edit of another pass, accepted beside this one since, is not in the note as it read then.
			if (applied && accepted.applied) keepCuts(applied, accepted.applied, noteNow);
			const key = this.decisionIndex.saveAcceptance(this.reviewDecisionIndex, notePath, suggestion, batchId, applied);
			if (key) moved.push({ rawKey, accepted, key });
			else this.rawAcceptances.set(rawKey, accepted);
		}
		return {
			saved: moved.length > 0 ? this.persistData() : Promise.resolve(),
			undo: () => {
				for (const { rawKey, accepted, key } of moved) {
					// Undone or decided otherwise since.
					if (this.reviewDecisionIndex[key]?.status !== "accepted") continue;
					delete this.reviewDecisionIndex[key];
					this.rawAcceptances.set(rawKey, accepted);
				}
				delete this.sweepRegistry[batchId];
			},
		};
	}

	// Ends the acceptance of a suggestion whose change was undone.
	async clearPersistedReviewDecision(
		notePath: string,
		suggestion: ReviewSuggestion,
		options?: { persist?: boolean },
	): Promise<void> {
		this.rawAcceptances.delete(this.findRawKey(notePath, this.openNoteTextResolver(notePath), suggestion));
		const removed = this.decisionIndex.clearAcceptance(this.reviewDecisionIndex, notePath, suggestion);
		if (removed && options?.persist !== false) {
			await this.persistData();
		}
	}

	async syncReviewerSignalsForSession(
		session: ReviewSession | null,
		options?: { persist?: boolean; sessionId?: string; sessionStartedAt?: number },
	): Promise<void> {
		if (!session) {
			return;
		}

		const { nextIndex, didChange } = this.statsProjector.reconcileSession(
			this.reviewerSignalIndex,
			session,
			(notePath) => this.getNoteIdentityKeys(notePath),
			{ sessionId: options?.sessionId, sessionStartedAt: options?.sessionStartedAt, preserveBatch: id => this.isUnavailablePass(id) },
		);

		// An accepted suggestion whose old text was put back in the note is open
		// again. Its acceptance ends there, so a later rewrite by hand does not
		// bring it back.
		let acceptanceEnded = false;
		const undone = session.suggestions.filter((suggestion) => suggestion.status === "pending" || suggestion.status === "unresolved")
			.map((suggestion) => ({ suggestion, record: this.decisionIndex.getRecord(this.reviewDecisionIndex, session.notePath, suggestion) }))
			.filter(({ suggestion, record }) => (record?.status === "accepted" && record.applied) || (!suggestion.source.batchId && this.rawAcceptances.size > 0));
		if (undone.length > 0) {
			const file = this.app.vault.getAbstractFileByPath(session.notePath);
			const noteText = this.openNoteTextResolver(session.notePath) ?? (file instanceof TFile ? await this.app.vault.cachedRead(file) : null);
			for (const { suggestion, record } of undone) {
				if (noteText === null) break;
				const rawKey = this.findRawKey(session.notePath, noteText, suggestion);
				const raw = this.rawAcceptances.get(rawKey)?.applied;
				if (raw && isChangeUndone(noteText, raw)) this.rawAcceptances.delete(rawKey);
				if (!record?.applied || !isChangeUndone(noteText, record.applied)) continue;
				acceptanceEnded = this.decisionIndex.clearAcceptance(this.reviewDecisionIndex, session.notePath, suggestion) || acceptanceEnded;
			}
		}

		let studioChanged = false;
		for (const suggestion of session.suggestions) {
			const { batchId, studioId } = suggestion.source;
			if (!batchId || !studioId) continue;
			const entry = this.sweepRegistry[batchId];
			if (!entry || entry.status === "cleaned") continue;
			const ids = entry.studioAcceptedIds ?? [];
			const accepted = suggestion.status === "accepted";
			if (ids.includes(studioId) === accepted) continue;
			entry.studioAcceptedIds = accepted ? [...ids, studioId] : ids.filter(id => id !== studioId);
			studioChanged = true;
		}
		if (didChange || studioChanged || acceptanceEnded) {
			this.reviewerSignalIndex = nextIndex;
			if (options?.persist !== false) {
				await this.persistData();
			}
		}
	}

	// One-time repair of per-batch attribution for data written before
	// suggestions carried their own batch id. Repairs BOTH indexes in a single
	// pass over the tracked notes — reviewer signals (per-batch stats) and
	// review decisions (the author's accept/reject/rewrite/defer, which
	// resetBatchHistory deletes by batch). One pass, because both repairs need
	// exactly the same expensive input: the note re-read, re-parsed, and
	// hydrated. Splitting them would read every tracked note twice at startup
	// and give the two indexes two chances to disagree about a batch.
	//
	// What it recovers: every note that is still tracked AND still holds its
	// imported review blocks. For those, the note is re-parsed (so each
	// suggestion carries the batch of the block it actually came from) and
	// hydrated from reviewDecisionIndex — the durable record of what the author
	// decided — and each existing record is moved onto its own batch.
	//
	// What it cannot recover, by design:
	//   - batches whose review blocks have been cleaned out of the note. The
	//     block structure that tied an entry to a batch is gone; guessing would
	//     be worse than leaving the old stamp, so those records are untouched.
	//   - notes that were deleted or renamed since the records were written.
	//   - notes that were never tracked (no scene record, no sweep entry).
	//
	// Nothing is invented and nothing is deleted: no record is created, no
	// status is rewritten, and no decision key changes, so contributor directory
	// totals are identical before and after — the closing authoritative rebuild
	// asserts that in practice. A decision that carried no batch at all keeps
	// carrying none, so a repair can never make a previously undeletable record
	// deletable. Guarded by batchAttributionVersion so it runs at most once, and
	// idempotent even if it runs again.
	async migrateBatchAttribution(
		options?: { persist?: boolean },
	): Promise<{ migrated: boolean; repairedNotes: number }> {
		if (this.batchAttributionVersion >= BATCH_ATTRIBUTION_VERSION) {
			return { migrated: false, repairedNotes: 0 };
		}

		let index = this.reviewerSignalIndex;
		let repairedNotes = 0;

		for (const notePath of this.getTrackedNotePaths()) {
			const file = this.app.vault.getAbstractFileByPath(notePath);
			if (!(file instanceof TFile)) {
				continue;
			}

			const noteText = this.openNoteTextResolver(notePath) ?? (await this.app.vault.cachedRead(file));
			if (findImportedReviewBlocks(noteText).length === 0) {
				continue;
			}

			const session = this.applyPersistedReviewState(
				this.reviewEngine.buildSession(notePath, noteText, null),
			);
			const { nextIndex, didChange } = this.statsProjector.migrateSessionSignalAttribution(
				index,
				session,
				(path) => [
					...new Set([...this.getNoteIdentityKeys(path), ...this.getHistoricalNoteIdentityKeys(path)]),
				],
				{ sessionId: this.resolveCurrentBatchId(null, noteText, notePath) ?? undefined },
			);
			const restampedDecisions = this.decisionIndex.restampSessionBatchAttribution(
				this.reviewDecisionIndex,
				session,
			);
			if (didChange) {
				index = nextIndex;
			}
			if (didChange || restampedDecisions > 0) {
				repairedNotes += 1;
			}
		}

		this.reviewerSignalIndex = index;
		this.batchAttributionVersion = BATCH_ATTRIBUTION_VERSION;
		this.rebuildReviewerStatsFromSignals();
		if (options?.persist !== false) {
			await this.persistData();
		}

		return { migrated: true, repairedNotes };
	}

	// Passes moved to another contributor, by batch id.
	getPassAssignments(): Record<string, string> {
		return Object.fromEntries(Object.values(this.sweepRegistry).flatMap((entry) => entry.contributorId ? [[entry.batchId, entry.contributorId]] : []));
	}

	// How many passes were moved to this contributor.
	getMovedPassCount(reviewerId: string): number {
		return Object.values(this.getPassAssignments()).filter((id) => id === reviewerId).length;
	}

	// Rewrites the contributor a moved pass points at; null clears the move.
	// The caller persists.
	private repointMovedPasses(reviewerId: string | null, targetReviewerId: string | null): boolean {
		let didChange = false;
		for (const entry of Object.values(this.sweepRegistry)) {
			if (!entry.contributorId || (reviewerId !== null && entry.contributorId !== reviewerId)) continue;
			if (targetReviewerId) entry.contributorId = targetReviewerId;
			else delete entry.contributorId;
			didChange = true;
		}
		return didChange;
	}

	// The passes a contributor's recorded signals come from.
	getReviewerBatchIds(reviewerId: string): string[] {
		const batchIds = new Set<string>();
		for (const record of Object.values(this.reviewerSignalIndex)) {
			if (record.reviewerId !== reviewerId) continue;
			const batchId = record.key.match(/::batch:([^:]+)::/)?.[1];
			if (batchId) batchIds.add(batchId);
		}
		return [...batchIds];
	}

	// Moves one pass's signals to another contributor. The caller rebuilds
	// stats and persists.
	reassignReviewerSignalsForPass(batchId: string, targetReviewerId: string): void {
		for (const record of Object.values(this.reviewerSignalIndex)) {
			if (record.key.includes(`::batch:${batchId}::`)) record.reviewerId = targetReviewerId;
		}
	}

	async reassignReviewerSignals(
		sourceReviewerId: string,
		targetReviewerId: string,
		options?: { persist?: boolean },
	): Promise<void> {
		if (!sourceReviewerId || !targetReviewerId || sourceReviewerId === targetReviewerId) {
			return;
		}

		let didChange = this.repointMovedPasses(sourceReviewerId, targetReviewerId);
		for (const record of Object.values(this.reviewerSignalIndex)) {
			if (record.reviewerId !== sourceReviewerId) {
				continue;
			}

			record.reviewerId = targetReviewerId;
			didChange = true;
		}

		if (!didChange) {
			return;
		}

		if (options?.persist !== false) {
			await this.persistData();
		}
	}

	getManuscriptTarget(): ManuscriptTarget | undefined {
		return this.settings.manuscriptTarget ? structuredClone(this.settings.manuscriptTarget) : undefined;
	}

	restoreManuscriptTarget(target: ManuscriptTarget | undefined): void {
		this.scopeResolution++;
		this.inventoryResolution++;
		this.settings = { ...this.settings, manuscriptTarget: target };
	}

	setManuscriptTarget(target: ManuscriptTarget): void {
		this.scopeResolution++;
		this.inventoryResolution++;
		this.settings = { ...this.settings, manuscriptTarget: structuredClone(target) };
	}

	async refreshActiveBookScope(): Promise<void> {
		const run = ++this.scopeResolution;
		const scope = await resolveManuscriptTarget(this.app, this.settings.manuscriptTarget, this.settings.bookFolderOverride);
		const names = this.settings.manuscriptNames?.folders;
		if (!scope.structured && scope.sourceFolder && names && Object.prototype.hasOwnProperty.call(names, scope.sourceFolder)) scope.label = names[scope.sourceFolder] ?? scope.label;
		if (run === this.scopeResolution) this.activeBookScope = scope;
	}

	async syncOperationalMetadata(): Promise<void> {
		await this.syncSceneInventory();
	}

	// Reads every tracked note, for a caller that is about to write what the
	// reading says. A scan that a newer one overtakes changes nothing, so it scans
	// again until one takes effect. Callers at the same time share one reading:
	// with their own, each would overtake the other. Someone who joins partway
	// gets a scan that started after they asked.
	rereadSceneInventory(): Promise<void> {
		this.rereadAgain = true;
		this.reread ??= this.runReread();
		return this.reread;
	}

	private async runReread(): Promise<void> {
		try {
			let applied: boolean;
			do {
				this.rereadAgain = false;
				applied = await this.scanSceneInventory({ includeTracked: true });
			} while (!applied || this.rereadAgain);
		} finally {
			this.reread = null;
		}
	}

	async syncSceneInventory(options?: { persist?: boolean }): Promise<void> {
		await this.scanSceneInventory(options);
	}

	// False when a newer scan or a new target overtook this one, so nothing changed.
	private async scanSceneInventory(options?: { persist?: boolean; includeTracked?: boolean }): Promise<boolean> {
		const run = ++this.inventoryResolution;
		// RT can switch books while this plugin stays loaded. Resolve the scope
		// before scanning so inventory and book-dependent UI share one identity.
		await this.refreshActiveBookScope();
		const scope = JSON.stringify(this.activeBookScope);
		this.disconnectedManuscriptFolders = knownManuscriptFolders(this.buildPluginData([])).filter((folder) => !(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder));
		const { nextIndex, batchPresence, now } = await this.inventoryBuilder.buildFullInventory(options);
		if (run !== this.inventoryResolution || scope !== JSON.stringify(this.activeBookScope)) return false;

		const nextRegistry = this.sweepManager.buildFromSceneInventory(this.sweepRegistry, batchPresence, nextIndex, now);
		const inventoryChanged = !this.sameJsonValue(this.sceneReviewIndex, nextIndex);
		const registryChanged = !this.sameJsonValue(this.sweepRegistry, nextRegistry);
		if (!inventoryChanged && !registryChanged) {
			return true;
		}

		this.sceneReviewIndex = nextIndex;
		this.sweepRegistry = nextRegistry;
		if (options?.persist !== false) {
			await this.persistData();
		}
		return true;
	}

	async syncSceneInventoryForSession(
		session: ReviewSession | null,
		options?: { persist?: boolean },
	): Promise<void> {
		if (!session) {
			return;
		}

		const file = this.app.vault.getAbstractFileByPath(session.notePath);
		if (!(file instanceof TFile)) {
			return;
		}

		const nextRecord = await this.inventoryBuilder.buildSessionRecord(file, session);
		if (nextRecord === null) {
			await this.syncSceneInventory(options);
			return;
		}

		if (this.sameJsonValue(this.sceneReviewIndex[session.notePath], nextRecord)) {
			// An accepted edit is in the note by now. When the write that carried
			// it failed, this is where it is written again.
			if (this.writeOwed && options?.persist !== false) await this.persistData();
			return;
		}

		this.sceneReviewIndex = {
			...this.sceneReviewIndex,
			[session.notePath]: nextRecord,
		};

		this.sweepManager.reconcileStatus(this.sweepRegistry, nextRecord);

		if (options?.persist !== false) {
			await this.persistData();
		}
	}

	// Registry-level completeness for a single sweep, used by the guided-sweep
	// finish guard.
	isSweepRegistryComplete(batchId: string): boolean {
		return this.sweepManager.isComplete(this.sweepRegistry, batchId);
	}

	async recordImportedBatch(
		batch: ReviewImportBatch,
		importedGroups: ReviewImportNoteGroup[],
		status: ReviewSweepStatus,
		currentNotePath?: string,
	): Promise<void> {
		this.sweepManager.recordImportedBatch(this.sweepRegistry, batch, importedGroups, status, currentNotePath);
		await this.syncSceneInventory();
	}

	async updateSweepRegistry(
		batchId: string,
		updates: Partial<ReviewSweepRegistryEntry>,
		options?: { persist?: boolean },
	): Promise<void> {
		const changed = this.sweepManager.updateEntry(this.sweepRegistry, batchId, updates);
		if (!changed) {
			return;
		}

		if (options?.persist !== false) {
			await this.persistData();
		}
	}

	// Stamps an active-book scene's frontmatter with a "sweep close" marker:
	//   Editorialist:
	//     revision: <N>           — incremented each completed sweep pass
	//     revision_updated: <ISO> — millisecond-precision timestamp
	//
	// Counts distinct sweep passes that *closed* on a scene with all suggestions
	// resolved — not visits, not edits, not interactions. The four gates below
	// (RT scene, sweep-complete, inside guided sweep, not already bumped this
	// batch) all enforce that strict semantic.
	//
	// Currently the only consumer is the "Sweeps" column in the Settings scene
	// inventory. The shape was scaffolded for richer workflows that haven't
	// shipped: "edited since last sweep" detection (compare revision_updated
	// against file mtime), default-skip already-polished scenes in the next
	// sweep, per-revision archive/diff, and a Radial Timeline polish-state
	// overlay. The data shape supports those as-is.
	async incrementSceneEditorialRevision(
		notePath: string,
		batchId?: string,
	): Promise<{ from: number; to: number } | null> {
		// Gate 1: must be a scene-class note inside the active book scope.
		if (!this.isRadialTimelineScene(notePath)) {
			return null;
		}

		const file = this.app.vault.getAbstractFileByPath(notePath);
		if (!(file instanceof TFile)) {
			return null;
		}

		// Gate 2: dedupe within a batch. Re-entering the same scene during the
		// same sweep should not double-bump the counter.
		const entry = batchId ? this.getSweepRegistryEntry(batchId) : null;
		if (batchId && entry?.editorialRevisionUpdatedNotePaths?.includes(notePath)) {
			return null;
		}

		const fileManager = this.app.fileManager as App["fileManager"] & {
			processFrontMatter?: (
				file: TFile,
				fn: (frontmatter: Record<string, unknown>) => void,
			) => Promise<void>;
		};
		if (!fileManager.processFrontMatter) {
			return null;
		}

		let from = 0;
		let to = 0;
		await saveOpenEditors(this.app, file.path);
		await fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const readBlock = (key: string): Record<string, unknown> | null => {
				const value = frontmatter[key];
				return value && typeof value === "object" && !Array.isArray(value)
					? (value as Record<string, unknown>)
					: null;
			};
			// Read from the canonical key first; fall back to the legacy lower-case
			// `editorial:` key so vaults predating the rename keep their counter.
			const existing = readBlock("Editorialist") ?? readBlock("editorial") ?? {};
			const currentRevision = Number(existing.revision);
			from = Number.isFinite(currentRevision) ? currentRevision : 0;
			to = from + 1;
			frontmatter.Editorialist = {
				...existing,
				revision: to,
				revision_updated: new Date().toISOString(),
			};
			if ("editorial" in frontmatter) {
				delete frontmatter.editorial;
			}
		});

		if (batchId) {
			const updatedNotePaths = [...new Set([...(entry?.editorialRevisionUpdatedNotePaths ?? []), notePath])];
			await this.updateSweepRegistry(batchId, {
				editorialRevisionUpdatedNotePaths: updatedNotePaths,
			});
		}

		return { from, to };
	}

	async injectStableNoteIds(notePaths: string[]): Promise<number> {
		const fileManager = this.app.fileManager as App["fileManager"] & {
			processFrontMatter?: (
				file: TFile,
				fn: (frontmatter: Record<string, unknown>) => void,
			) => Promise<void>;
		};
		if (!fileManager.processFrontMatter) {
			return 0;
		}

		let injectedCount = 0;
		for (const notePath of new Set(notePaths)) {
			const file = this.app.vault.getAbstractFileByPath(notePath);
			if (!(file instanceof TFile)) {
				continue;
			}

			if (getSceneIdForFile(this.app, file)) {
				continue;
			}

			await saveOpenEditors(this.app, file.path);
			await fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				const existingId = getFrontmatterStringValues(frontmatter, [
					"id",
					"Id",
					"ID",
					"editorial_id",
					"editorialId",
					"EditorialId",
					"sceneid",
					"sceneId",
					"SceneId",
					"scene_id",
					"Scene_ID",
				])[0];
				if (existingId?.trim()) {
					return;
				}

				frontmatter.editorial_id = this.createEditorialNoteId();
				injectedCount += 1;
			});
		}

		if (injectedCount > 0) {
			await this.syncOperationalMetadata();
		}

		return injectedCount;
	}

	// A scan of the active book cannot tell whether another book still
	// contains the pass. Check the tracked notes before discarding its source.
	private async hasLiveWordPass(entry?: ReviewSweepRegistryEntry): Promise<boolean> {
		// Separate passes never have scene blocks. Their source survives
		// resets, including on devices that cannot display the pilot.
		if (entry && this.isSeparateReviewPass(entry.batchId)) return true;
		if (!entry || (!entry.wordMemoLinks?.length && !entry.wordSource)) return false;
		const paths = new Set([...entry.importedNotePaths, ...entry.sceneOrder,
			...(entry.wordMemoLinks ?? []).map(link => link.path)]);
		for (const path of paths) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) continue;
			const text = this.openNoteTextResolver(path) ?? await this.app.vault.cachedRead(file);
			if (findImportedReviewBlocks(text).some(block => block.batchId === entry.batchId)) return true;
		}
		return false;
	}

	private resetSweepHistory(batchId: string, live: boolean): void {
		const entry = this.sweepRegistry[batchId];
		if (!entry || !live) {
			delete this.sweepRegistry[batchId];
			return;
		}
		const archived = this.isSeparateReviewPass(batchId) ? this.isArchivedReview?.(batchId) : false;
		if (archived === undefined) return;
		const { contentHash, importedAt, importedNotePaths, sceneOrder, activeBookLabel,
			activeBookSourceFolder, wordMemoLinks, wordSource, totalSuggestions } = entry;
		this.sweepRegistry[batchId] = {
			batchId, contentHash, importedAt, importedNotePaths: archived ? [] : importedNotePaths, sceneOrder, activeBookLabel,
			activeBookSourceFolder, separateReview: entry.separateReview, wordMemoLinks, wordSource, totalSuggestions,
			status: archived ? "cleaned" : "in_progress", updatedAt: Date.now(),
		};
	}

	// Erases one batch's saved history. Both indexes delete by `sessionId`, which
	// is now the batch of the suggestion's OWN review block (see
	// resolveSuggestionBatchId in core/review/BatchAttribution) — so a
	// note holding blocks from several imports loses exactly the chosen batch's
	// records and keeps every other batch's. While attribution was note-level
	// this deleted the decisions of every OTHER batch in the note and spared the
	// erased batch's own.
	//
	// An unattributed record — one whose suggestion belongs to no batch and that
	// was decided outside any sweep — is deliberately immune: no batch erase
	// claims it. "Reset all revision history" is the only thing that clears it.
	async resetBatchHistory(batchId: string): Promise<{ removedDecisions: number; removedSignals: number; removedSweep: boolean }> {
		const prior = this.sweepRegistry[batchId];
		const live = await this.hasLiveWordPass(prior);
		if (prior !== this.sweepRegistry[batchId]) throw new Error("Review changed. Try resetting this pass again.");
		if (this.isUnavailablePass(batchId)) throw new Error("Review unavailable. Check sync before resetting its history.");
		let removedDecisions = 0;
		let removedSignals = 0;

		for (const [key, record] of Object.entries(this.reviewDecisionIndex)) {
			if (!record.sessionId || record.sessionId !== batchId) {
				continue;
			}

			delete this.reviewDecisionIndex[key];
			removedDecisions += 1;
		}

		for (const [key, record] of Object.entries(this.reviewerSignalIndex)) {
			if (record.sessionId !== batchId) {
				continue;
			}

			delete this.reviewerSignalIndex[key];
			removedSignals += 1;
		}

		const removedSweep = Boolean(this.sweepRegistry[batchId]);
		this.resetSweepHistory(batchId, live);
		this.rebuildReviewerStatsFromSignals();
		await this.syncSceneInventory();

		return {
			removedDecisions,
			removedSignals,
			removedSweep,
		};
	}

	async resetAllRevisionHistory(): Promise<{ removedDecisions: number; removedSignals: number; removedSweeps: number }> {
		const previous = Object.entries(this.sweepRegistry);
		const live = new Set<string>();
		for (const [id, entry] of previous) {
			if (await this.hasLiveWordPass(entry)) live.add(id);
		}
		if (previous.length !== Object.keys(this.sweepRegistry).length || previous.some(([id, entry]) => this.sweepRegistry[id] !== entry)) {
			throw new Error("Reviews changed. Try resetting history again.");
		}
		// Check after the asynchronous Word lookups, before mutating any index.
		const ids = new Set(previous.map(([id]) => id));
		for (const record of Object.values(this.sceneReviewIndex)) for (const id of record.batchIds) ids.add(id);
		for (const record of [...Object.values(this.reviewDecisionIndex), ...Object.values(this.reviewerSignalIndex)]) {
			if (record.sessionId) ids.add(record.sessionId);
		}
		if ([...ids].some(id => this.isUnavailablePass(id))) throw new Error("Some reviews are unavailable. Check sync before resetting history.");
		const removedDecisions = Object.keys(this.reviewDecisionIndex).length;
		const removedSignals = Object.keys(this.reviewerSignalIndex).length;
		const removedSweeps = Object.keys(this.sweepRegistry).length;

		this.reviewDecisionIndex = {};
		this.reviewerSignalIndex = {};
		this.sceneReviewIndex = {};
		for (const id of Object.keys(this.sweepRegistry)) this.resetSweepHistory(id, live.has(id));
		this.rawAcceptances.clear();
		this.rebuildReviewerStatsFromSignals();
		await this.syncSceneInventory();

		return {
			removedDecisions,
			removedSignals,
			removedSweeps,
		};
	}

	async removeReviewerSignalsByReviewerId(reviewerId: string, options?: { persist?: boolean }): Promise<number> {
		const clearedPasses = this.repointMovedPasses(reviewerId, null);
		let removedCount = 0;
		for (const [key, record] of Object.entries(this.reviewerSignalIndex)) {
			if (record.reviewerId !== reviewerId) {
				continue;
			}

			delete this.reviewerSignalIndex[key];
			removedCount += 1;
		}

		if (removedCount > 0) {
			this.rebuildReviewerStatsFromSignals();
		}
		if ((removedCount > 0 || clearedPasses) && options?.persist !== false) {
			await this.persistData();
		}

		return removedCount;
	}

	async clearAllReviewerSignals(options?: { persist?: boolean }): Promise<number> {
		const clearedPasses = this.repointMovedPasses(null, null);
		const removedCount = Object.keys(this.reviewerSignalIndex).length;
		if (removedCount === 0 && !clearedPasses) {
			return 0;
		}

		this.reviewerSignalIndex = {};
		this.rebuildReviewerStatsFromSignals();
		if (options?.persist !== false) {
			await this.persistData();
		}

		return removedCount;
	}

	resolveCurrentBatchId(guidedSweepBatchId: string | null, noteText: string, notePath: string): string | null {
		if (guidedSweepBatchId) {
			return guidedSweepBatchId;
		}

		return findSceneReviewBlocks(noteText, this.reviewEngine.externalBlocks?.(notePath) ?? [])[0]?.batchId ?? null;
	}

	private getSceneReviewStatusRank(status: SceneReviewRecord["status"]): number {
		switch (status) {
			case "in_progress":
				return 0;
			case "completed":
				return 1;
			case "cleaned":
				return 2;
		}
	}

	private getNoteIdentityKeys(notePath: string): string[] {
		const sceneId = this.getSceneIdForNotePath(notePath);
		if (!sceneId) {
			return [notePath];
		}

		return [`scene:${sceneId}`, notePath];
	}

	// Every note the registry has ever tracked: the scene inventory covers notes
	// that carry (or carried) imported blocks, and the sweep registry adds the
	// paths a batch was imported into even when the inventory has since retired
	// them. Signals only ever exist for notes in this set, so it bounds the
	// attribution repair to what it can actually fix — no full-vault scan.
	private getTrackedNotePaths(): string[] {
		const paths = new Set<string>(Object.keys(this.sceneReviewIndex));
		for (const record of Object.values(this.sceneReviewIndex)) {
			paths.add(record.notePath);
		}
		for (const entry of Object.values(this.sweepRegistry)) {
			for (const path of entry.importedNotePaths) {
				paths.add(path);
			}
			for (const path of entry.sceneOrder) {
				paths.add(path);
			}
			if (entry.currentNotePath) {
				paths.add(entry.currentNotePath);
			}
		}
		return [...paths];
	}

	private getHistoricalNoteIdentityKeys(notePath: string): string[] {
		const keys = new Set<string>([notePath]);
		const sceneId = this.getSceneIdForNotePath(notePath) ?? this.sceneReviewIndex[notePath]?.sceneId;
		if (sceneId?.trim()) {
			keys.add(`scene:${sceneId.trim()}`);
		}
		return [...keys];
	}

	private getLegacyBatchSignalStatuses(batchId: string): ReviewerSignalRecord["status"][] {
		const entry = this.getSweepRegistryEntry(batchId);
		if (!entry) {
			return [];
		}

		const notePaths = new Set([
			...entry.importedNotePaths,
			...entry.sceneOrder,
			...(entry.currentNotePath ? [entry.currentNotePath] : []),
		]);
		if (notePaths.size === 0) {
			return [];
		}

		const keyPrefixes = [...notePaths].flatMap((path) =>
			this.getHistoricalNoteIdentityKeys(path).map((identity) => `${identity}::`),
		);

		return Object.values(this.reviewerSignalIndex)
			.filter((record) => !record.sessionId && keyPrefixes.some((prefix) => record.key.startsWith(prefix)))
			.map((record) => record.status);
	}

	getSceneIdForNotePath(notePath: string): string | undefined {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		if (!(file instanceof TFile)) {
			return undefined;
		}

		return getSceneIdForFile(this.app, file)?.trim() || undefined;
	}

	// Tracking uses the same target, exclusions and cut-archive rules as import.
	private getScopedMarkdownFiles(): TFile[] {
		return this.app.vault.getMarkdownFiles().filter((file) =>
			isSceneNoteForScope(this.app, file, this.activeBookScope, this.settings.cutFolderOverride),
		);
	}

	private isSceneClassNote(notePath: string): boolean {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		if (!(file instanceof TFile)) {
			return false;
		}

		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const classValues = getFrontmatterStringValues(frontmatter, ["class", "Class", "classes", "Classes"]);

		return classValues.some((value) => value.trim().toLowerCase() === "scene");
	}

	private sameJsonValue(left: unknown, right: unknown): boolean {
		return JSON.stringify(left) === JSON.stringify(right);
	}

	private createEditorialNoteId(): string {
		return `edt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
	}
}
