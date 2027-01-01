import { ManuscriptReconnectModal } from "./ui/ManuscriptReconnectModal";
import { ManuscriptReassociationService } from "./services/ManuscriptReassociationService";
import { folderPlanKey } from "./core/ManuscriptReassociation";
import { BackupOrchestrator } from "./orchestrators/BackupOrchestrator";
import { folderRenameNotice, ManuscriptReconnectionOrchestrator } from "./orchestrators/ManuscriptReconnectionOrchestrator";
import { radialBookChoices, type RadialBookChoice } from "./core/RadialBookChoices";
import { hiddenFeedbackReporter, withoutToldCopies } from "./core/review/HiddenFeedbackNotices";
import { manuscriptScopeKey, createManuscriptTarget, normalizeManuscriptTarget, type ManuscriptTarget } from "./core/ManuscriptTarget";
import { ManuscriptTargetModal } from "./ui/ManuscriptTargetModal";
import { t } from "./i18n";
import { editorMenuEntries, type EditorMenuEntry } from "./core/EditorMenuEntries";
import { ensureVaultFolderPath } from "./core/VaultFolders";
import { saveOpenEditors } from "./services/SaveOpenEditors";
import { AutoScheduleModal } from "./ui/AutoScheduleModal";
import { FillDaysModal } from "./ui/FillDaysModal";
import type { VaultDraftPlan } from "./core/planning/VaultSchedule";
import { EditorialDeliveriesModal } from "./ui/EditorialDeliveriesModal";
import { deliveryCaption, planDeliveryLink, type EditorialDelivery } from "./core/EditorialDeliveries";
import { batchResponder, formatReviewerTypeLabel, isOutsideReview, passReviewerType } from "./core/ContributorIdentity";
import { RevisionPlanPanel, REVISION_PLAN_VIEW_TYPE, AUTHOR_PLAN_VIEW_TYPE } from "./ui/RevisionPlanPanel";
import { TodayPanel, TODAY_SHOWN_KEY, TODAY_VIEW_TYPE } from "./ui/TodayPanel";
import { RadialBookGoals, type RTDateEdit } from "./services/RadialBookGoals";
import { FolderWordCounter } from "./services/FolderWordCounter";
import { AUTHOR_PLAN_SCOPE, authorWork, carryRecordedWords, recordWordDay, withoutRecordedWords } from "./core/planning/AuthorPlan";
import { localDate, sourceKey, type RevisionPlan, type WorkCandidate } from "./core/planning/RevisionPlan";
import { advancePlanProgress } from "./core/planning/PlanProgress";
import { planDayLabel } from "./core/planning/WorkPresentation";
import { batchWork, directiveWork, pendingWork } from "./core/planning/RevisionWork";
import { isEngagementDelivery, preparationWork, projectEditor, recordProjectEvent, type EditorialProject } from "./core/planning/EditorialProject";
import { countProseWords } from "./core/WordCount";
import { collectPendingEdits, describeCollectFailure, type RadialTimelineBookLike } from "./core/PendingEditsCollector";
import { readVaultPlans, scheduledBookFolders, type VaultPlans } from "./core/planning/TodayAgenda";
import { endReviewRound, getEndableRoundBatches } from "./orchestrators/EndReviewRound";
import type { EditorView } from "@codemirror/view";
import { MarkdownView, Menu, normalizePath, Notice, Plugin, TFile, TFolder, type App, type WorkspaceLeaf } from "obsidian";
import { registerCommands } from "./commands/Commands";
import { SceneContextResolver } from "./orchestrators/SceneContextResolver";
import { EditorialismAnchorNavigator } from "./orchestrators/EditorialismAnchorNavigator";
import { CutFileController } from "./orchestrators/CutFileController";
import { ContributorManagementOrchestrator } from "./orchestrators/ContributorManagementOrchestrator";
import { ImportEngine } from "./core/ImportEngine";
import { MatchEngine } from "./core/MatchEngine";
import {
	canApplySuggestionDirectly,
	getEffectiveSuggestionStatus as getEffectiveSuggestionStatusShared,
	getSuggestionAnchorTarget,
	getSuggestionPresentationTone,
	getSuggestionPrimaryTarget,
	isSuggestionOpen as isSuggestionOpenShared,
} from "./core/OperationSupport";
import { isTerminalStatus } from "./core/status/ReviewStatusModel";
import { countPassScenes, isBatchFinished, isBatchReadyToClean, isSweepComplete as isSweepCompleteShared,
	buildCompletedSweepNextSteps,
} from "./core/review/SweepCompletion";
import {
	canRevealSuggestionInManuscript as canRevealSuggestionInManuscriptShared,
	getAdjacentRevealableSuggestionId as getAdjacentRevealableSuggestionIdShared,
	hasLiveActionableSuggestions as hasLiveActionableSuggestionsShared,
} from "./core/review/SuggestionTraversal";
import { directiveEdits, directiveItem, directiveLine, type DotSource, type EditMatrixScene, type LiveEdit } from "./core/review/EditMatrix";
import { SceneSpotlight } from "./ui/SceneSpotlight";
import { closeDotPopover } from "./ui/primitives/DotPopover";
import { listenForHoverHelp, startHoverHelp, stopHoverHelp } from "./ui/primitives/HoverHelp";
import type { EditRound } from "./core/review/EditLedger";
import { ReviewStateMachine } from "./core/review/ReviewStateMachine";
import { runEditorUndo } from "./core/review/EditorUndo";
import type { ReviewStateMachineHost } from "./core/review/ReviewStateMachineHost";
import {
	removableReviewBlockTexts,
	removeImportedReviewBlocks,
} from "./core/ReviewBlockFormat";
import { writeOpenNote } from "./core/OpenNoteText";
import { ReviewEngine } from "./core/ReviewEngine";
import { disposeReviewAttachments, removeAbandonedReviewAttachments } from "./ui/primitives/ReviewAttachment";
import type { ReviewSource } from "./core/ReviewFile";
import { buildReviewTemplate, type ReviewTemplateContext } from "./core/ReviewTemplate";
import {
	getFrontmatterStringValues,
	getSceneIdForFile,
	isCutNote,
	isSceneNoteForScope,
	noteRouteName,
	type ActiveBookScopeInfo,
} from "./core/VaultScope";
import { buildSceneTokens, sceneNumberFromName, type SceneRelevanceContext } from "./core/SceneRelevance";
import { SuggestionParser } from "./core/SuggestionParser";
import {
	isExternalReviewPass,
	type CompletedSweepState,
	type ReviewImportNoteGroup,
	type ReviewSweepRegistryEntry,
} from "./models/ReviewImport";
import type { ReviewContributor, ReviewSession, ReviewSourceRef, ReviewSuggestion, ReviewTargetRef } from "./models/ReviewSuggestion";
import type {
	ContributorProfile,
	EditorialistEffortSettings,
	SceneReviewRecord,
} from "./models/ContributorProfile";
import { ReviewStore, type GuidedSweepState } from "./state/ReviewStore";
import { DebouncedSaver } from "./state/DebouncedSaver";
import { TrailingDebouncer } from "./state/TrailingDebouncer";
import { ContributorDirectory } from "./state/ContributorDirectory";
import { createStudioBridge } from "./orchestrators/StudioBridge";
import { EditorialismService, RESPONSES_FOLDER, WORD_FILES_FOLDER } from "./services/EditorialismService";
import { extractEditorialismFileFromText } from "./core/EditorialismImport";
import { migratePluginData } from "./services/PluginDataMigration";
import { ReviewRegistryService } from "./services/ReviewRegistryService";
import { ReviewWorkflowService } from "./services/ReviewWorkflowService";
import { EditorialistModal } from "./ui/EditorialistModal";
import { copyablePassage } from "./ui/ReviewFileStep";
import { formatRelativeTime } from "./core/RelativeTime";
import { openEditorialistChoiceModal } from "./ui/EditorialistChoiceModal";
import { openContributorReassignmentModal } from "./ui/ContributorReassignmentModal";
import { openContributorStrengthsModal } from "./ui/ContributorStrengthsModal";
import { EDITORIALISM_PANEL_VIEW_TYPE, EditorialismPanel } from "./ui/EditorialismPanel";
import { PENDING_EDITS_PANEL_VIEW_TYPE, PendingEditsPanel } from "./ui/PendingEditsPanel";
import { AuthorQueryModal } from "./ui/modals/AuthorQueryModal";
import { studioThreads, wordFolder, wordTurns } from "./core/StudioThreads";
import { EditorResponseModal } from "./ui/modals/EditorResponseModal";
import { composeEditorResponse, editorResponseParagraphs, wordAnswers, type EditorResponse, type EditorResponseSceneInput } from "./core/review/EditorResponse";
import { writeDocx } from "./core/word/DocxWriter";
import { initialsOf, wordDigest, writeWordReplies } from "./core/word/WordReplies";
import {
	formatAuthorQueryMarker,
	stripAuthorQueryMarkerFromText,
	type AuthorQueryStripOutcome,
} from "./core/AuthorQueryMarker";
import {
	effortParamsFromSettings,
	estimateEditorialismEffort,
	type EffortEstimate,
} from "./core/EffortEstimate";
import { isAnchorRetired, isEditorialismActive, type Editorialism, type EditorialismItem } from "./models/Editorialism";
import { displayDirectiveText, handoffItems, needsDecision } from "./core/DirectiveText";
import { buildDirectiveFixPrompt, type DirectiveFixPassage } from "./core/DirectiveFixPrompt";
import { isLocated, locateAnchor, paragraphAround } from "./core/EditorialismAnchorLocator";
import { DECISION_COPY, DirectiveTextModal, QUESTION_COPY } from "./ui/modals/DirectiveTextModal";
import { selectCompletedSweepDurationLabel } from "./core/review/CompletedSweepDuration";
import { collectSceneDirectives, type SceneDirective } from "./core/SceneDirectives";
import { openAnchorTargetModal } from "./ui/modals/AnchorTargetModal";
import { lineEditOperationLabel, REVIEW_PANEL_VIEW_TYPE, ReviewPanel } from "./ui/ReviewPanel";
import { compareSceneTitles } from "./ui/panels/ReviewPanelIdleSections";
import { EDITORIALIST_ICON_ID, registerEditorialistIcon } from "./ui/EditorialistLogoIcon";
import { registerRadialTimelineIcon } from "./ui/RadialTimelineLogoIcon";
import { EditorialistSettingTab, type SettingsTabId } from "./ui/EditorialistSettingTab";
import { createReviewDecorationsExtension, syncReviewDecorations } from "./ui/Decorations";
import { createReviewToolbarElement, type ToolbarState } from "./ui/Toolbar";
import { ToolbarKeyTracker } from "./ui/toolbar/ToolbarKeyTracker";
import { ToolbarOverlayController } from "./orchestrators/ToolbarOverlayController";
import { ReviewBatchProcessor,
	describeStoppedCleanup,
	describeUnremovedBlocksSuffix,
	type CleanupOutcome,
} from "./orchestrators/ReviewBatchProcessor";
import { MarkerTasks } from "./services/MarkerTasks";
import { PendingEditsCoordinator, type PendingEditsSummary } from "./orchestrators/PendingEditsCoordinator";
import { buildToolbarState } from "./ui/viewmodels/ToolbarViewModel";
import type { ReviewBranchInputs, ToolbarStateInputs } from "./ui/viewmodels/ToolbarStateInputs";
import {
	SessionOrchestrator,
	type ActiveNoteContext,
	type BulkApplyConfirmState,
	type LastAppliedChange,
} from "./orchestrators/SessionOrchestrator";
import { ReviewActionsOrchestrator } from "./orchestrators/ReviewActionsOrchestrator";

// Obsidian's settings modal is not in the public API typings.
type AppWithSettings = App & {
	setting?: {
		open: () => void;
		openTabById?: (id: string) => void;
		close?: () => void;
	};
};

interface OffsetRange {
	end: number;
	start: number;
}

type HighlightTone = "active" | "muted" | "anchor";

interface GuidedSweepHandoffState {
	currentPath: string;
	isFinal: boolean;
	nextLabel?: string;
	nextPath?: string;
	primaryActionLabel: string;
	progressLabel: string;
	panelProgressLabel: string;
	secondaryActionLabel?: string;
	summary: string;
	title: string;
	unitLabel: "note" | "scene";
}

interface EditorialistLaunchState {
	currentNoteHasReviewBlock: boolean;
	currentNoteStatus?: "ready" | "completed";
	nextNoteLabel?: string;
	nextNotePath?: string;
	noteUnitLabel: "note" | "scene";
}

interface PanelOnlyReviewState {
	contextLabel?: string;
	description: string;
	progressLabel?: string;
	remainingCount: number;
	title: string;
	unitLabel: "note" | "scene";
}

interface AcceptedReviewPreviewState {
	currentIndexLabel: string;
	title: string;
}

interface CompletedReviewPreviewState {
	currentIndexLabel?: string;
	title: string;
}

interface CompletedSweepPanelState {
	// Identifies which sweep this card is for, so the panel can tell a fresh
	// completion from a re-render of one the author has already looked at.
	batchId: string;
	closeLabel: string;
	description: string;
	editsReviewedLabel: string;
	durationLabel?: string;
	nextSteps: Array<{
		action?: "clean" | "import" | "respond" | "start";
		label: string;
	}>;
	title: string;
	// False while other scenes in the same import batch still hold undecided
	// suggestions: the card is then a scene checkpoint, not a completion.
	batchFinished: boolean;
	// Scenes outside this batch that still hold pending review work, so the
	// panel can send the author on to them instead of dead-ending here.
	otherPendingNotePaths: string[];
}

interface PostCompletionIdleState {
	description: string;
	title: string;
}

export interface ReviewStateIndexEntry {
	notePath: string;
	noteTitle: string;
	sceneId?: string;
	pendingCount: number;
	// Open items the matcher could not locate in the scene at last sync —
	// usually passages the author rewrote. Kept separate from pendingCount so
	// the panel can name the stuck state and offer bulk reconciliation.
	unresolvedCount: number;
	deferredCount: number;
	processedCount: number;
	lastUpdated: number;
	// Review blocks already removed from the note. The decisions are kept in
	// history, but there is nothing left in the scene to step through.
	cleaned: boolean;
}

export interface ReviewStateOverview {
	pending: ReviewStateIndexEntry[];
	// Every scene whose review work is finished, cleaned or not — the list the
	// author walks back through, mirroring `pending` going forward.
	reviewed: ReviewStateIndexEntry[];
}

interface ReviewLaunchTarget {
	intent: "active" | "next";
	label: string;
	notePath: string;
	unitLabel: "note" | "scene";
}

export type { PendingEditsSummary };

function firstNamedReviewer(groups: ReviewImportNoteGroup[]): ReviewContributor | null {
	for (const group of groups) {
		for (const item of [...group.suggestions.map(result => result.suggestion), ...group.memos]) {
			if (item.contributor.raw.rawName?.trim() && isOutsideReview(item)) return item.contributor;
		}
	}
	return null;
}

import { migrationNotice, ReviewMigration, ReviewMigrationError } from "./services/ReviewMigration";
import { reviewFileNotices } from "./core/review/ReviewFileNotices";
import { ExternalReviewStore } from "./services/ExternalReviewStore";
import { EXTERNAL_REVIEWS_FOLDER } from "./core/review/ExternalReviewPackage";

const passCount = (n: number) => n + (n === 1 ? " pass" : " passes");
const sceneCount = (n: number) => n + (n === 1 ? " scene" : " scenes");

/** What the author agreed to clear, carried to each write. */
interface ConfirmedSceneCleanup {
	scopeKey: string;
	/** Clears only scenes whose feedback is still finished at the write. */
	finishedOnly: boolean;
	notes: readonly { path: string; blocks: readonly string[] }[];
}

export default class EditorialistPlugin extends Plugin {
	readonly markerTasksV1 = new MarkerTasks(this.app, () => this.getActiveBookScopeInfo(), () => this.registry.getCutFolderOverride());
	moveReviewsOutOfScenes?: () => Promise<void>;
	manageSeparateReviews?: () => Promise<void>;

	canCleanScene(path: string): boolean {
		const record = this.getSceneReviewRecords().find(item => item.notePath === path);
		return record?.batchIds.some(id => !this.registry.isSeparateReviewPass(id)) ?? false;
	}

	private readonly store = new ReviewStore();
	private reviewFilesRead!: Promise<void>;
	private movingReviews = false;
	private backgroundScan?: Promise<void>;

	private readonly reviewerDirectory = new ContributorDirectory();
	private readonly parser = new SuggestionParser(this.reviewerDirectory);
	private readonly matchEngine = new MatchEngine();
	private readonly reviewEngine = new ReviewEngine(this.parser, this.matchEngine);
	private readonly registry = new ReviewRegistryService(
		this.app,
		this.reviewEngine,
		this.reviewerDirectory,
		() => this.savePluginData(),
		(notePath) => this.resolveOpenNoteText(notePath),
	);
	private readonly editorialismService = new EditorialismService(this.app);
	// Reconnecting saved work to a manuscript's folder, and the refresh of
	// every open view once saved data changed. The reconnect modal calls it directly.
	readonly reconnection = new ManuscriptReconnectionOrchestrator({
		associations: new ManuscriptReassociationService(this.app, this.registry, this.editorialismService),
		moveReviews: async (from, to) => {
			const store = this.importEngine.externalReviews;
			if (!store) return;
			await store.recordRename(from, to, true);
		},
		clearReviewState: () => this.clearReviewState(),
		syncOperationalMetadata: () => this.registry.syncOperationalMetadata(),
		resyncSessionForActiveNote: () => this.resyncSessionForActiveNote(),
		refreshReviewPanel: () => this.refreshReviewPanel(),
		refreshEditorialismPanel: () => this.refreshEditorialismPanel(),
		refreshPlanViews: () => this.refreshPlanViews(),
	});
	// Backups of the saved data in Editorialist/Backups. The settings tab calls it directly.
	readonly backups = new BackupOrchestrator({
		app: this.app,
		registry: this.registry,
		reviewerDirectory: this.reviewerDirectory,
		syncOperationalMetadata: () => this.syncOperationalMetadata(),
		ensureVaultFolder: (folder) => this.ensureVaultFolder(folder),
		flush: () => this.flushPluginDataSave(),
		save: () => this.savePluginData(),
		resetAfterDataRestore: () => this.reviewActions.resetAfterDataRestore(),
		clearReviewState: () => this.clearReviewState(),
		refreshViews: () => this.reconnection.refreshViews(),
	});
	private manuscriptRenameQueue: Promise<void> = Promise.resolve();
	private readonly workflow = new ReviewWorkflowService(this.store, this.registry, {
		noteExists: (path) => {
			const file = this.app.vault.getAbstractFileByPath(path);
			return file instanceof TFile && !isCutNote(this.app, file, this.getCutFolderOverride());
		},
		isReviewTargetPath: (path) => this.isManuscriptTargetPath(path),
		clearReviewSelection: async () => {
			this.store.selectSuggestion(null);
			await this.revealSelectedSuggestion();
		},
		enterCompletedSweepAudit: async () => {
			await this.enterCompletedSweepAudit();
		},
		notify: (message) => {
			new Notice(message);
		},
		openNoteForReview: async (filePath) => {
			await this.startOrResumeReviewForNote(filePath);
			this.syncActiveEditorDecorations();
		},
		recordCompletedSceneRevision: async (notePath, batchId) => {
			return this.recordCompletedSceneRevision(notePath, batchId);
		},
	});
	private importEngine!: ImportEngine;

	private activeHighlightRange: OffsetRange | null = null;
	private activeHighlightTone: HighlightTone = "active";
	private activeAnchorHighlightRange: OffsetRange | null = null;
	private bulkApplyConfirmState: BulkApplyConfirmState | null = null;
	private lastAppliedChange: LastAppliedChange | null = null;
	private readonly toolbarKeyTracker = new ToolbarKeyTracker();
	getToolbarKeyTracker(): ToolbarKeyTracker {
		return this.toolbarKeyTracker;
	}
	private readonly toolbarOverlay = new ToolbarOverlayController({
		getActiveHighlightRange: () => this.activeHighlightRange,
		getSelectedSuggestionId: () => this.store.getState().selectedSuggestionId ?? null,
		createToolbarElement: (state, doc) => createReviewToolbarElement(this, state, doc),
	});
	private readonly batchProcessor = new ReviewBatchProcessor({
		app: this.app,
		getImportEngine: () => this.importEngine,
		isReviewTargetPath: (path) => this.isManuscriptTargetPath(path),
		getReviewTargetKey: () => manuscriptScopeKey(this.getActiveBookScopeInfo()),
		getActiveNoteContext: () => this.getActiveNoteContext(),
		getReviewNoteContext: () => this.getReviewNoteContext(),
		getNoteContextByPath: (filePath) => this.getNoteContextByPath(filePath),
		getResolvedCompletedSweepState: () => this.getResolvedCompletedSweepState(),
		getGuidedSweep: () => this.getGuidedSweep(),
		setGuidedSweep: (value) => this.store.setGuidedSweep(value),
		persistContributorProfilesIfNeeded: () => this.persistContributorProfilesIfNeeded(),
		savePluginData: () => this.savePluginData(),
		resyncSessionForActiveNote: () => this.resyncSessionForActiveNote(),
		refreshReviewPanel: () => this.refreshReviewPanel(),
		findDuplicateSweep: (batch) => this.registry.findDuplicateSweep(batch),
		recordImportedBatch: async (batch, groups, status, currentNotePath) => {
			await this.registry.recordImportedBatch(batch, groups, status, currentNotePath);
			const contributor = firstNamedReviewer(groups);
			if (contributor) await this.linkBatchToDelivery(batch.batchId, contributor.displayName, formatReviewerTypeLabel(passReviewerType(contributor)), contributor.kind === "ai");
		},
		getSweepRegistryEntry: (batchId) => this.getSweepRegistryEntry(batchId),
		isSeparateReviewPass: id => this.registry.isSeparateReviewPass(id),
		updateSweepRegistry: (batchId, updates, options) =>
			this.registry.updateSweepRegistry(batchId, updates, options),
		syncSceneInventory: () => this.registry.syncSceneInventory(),
		formatRelativeTime: (timestamp: number) => formatRelativeTime(timestamp),
		getBatchDecisionStats: (batchId) => this.registry.getBatchDecisionStats(batchId),
		openChoiceModal: (options) => openEditorialistChoiceModal(this.app, options),
		confirmPassCleanup: (...args) => this.confirmPassCleanup(...args),
		resetBatchHistoryInRegistry: (batchId) => this.registry.resetBatchHistory(batchId),
		openExistingSweep: (entry) => this.workflow.openExistingSweep(entry),
		startGuidedSweep: (batchId, importedAt, notePaths) =>
			this.workflow.startGuidedSweep(batchId, importedAt, notePaths),
	});
	readonly pendingEdits = new PendingEditsCoordinator({
		app: this.app,
		refreshReviewPanel: () => this.refreshReviewPanel(),
		syncActiveEditorDecorations: () => this.syncActiveEditorDecorations(),
		ensureEditorialistPanelOpen: () => this.ensureEditorialistPanelOpen(),
		closeSettingsModal: () => this.closeSettingsModal(),
	});

	private readonly sessionOrchestrator = new SessionOrchestrator({
		store: this.store,
		reviewEngine: this.reviewEngine,
		registry: this.registry,
		workflow: this.workflow,
		getActiveNoteContext: () => this.getActiveNoteContext(),
		getReviewNoteContext: () => this.getReviewNoteContext(),
		getReviewSession: () => this.getReviewSession(),
		getLastAppliedChange: () => this.lastAppliedChange,
		setLastAppliedChange: (value) => {
			this.lastAppliedChange = value;
		},
		getBulkApplyConfirmState: () => this.bulkApplyConfirmState,
		setBulkApplyConfirmState: (value) => {
			this.bulkApplyConfirmState = value;
		},
		clearActiveHighlights: () => this.clearActiveHighlights(),
		setDefaultHighlightForSelection: () => this.setDefaultHighlightForSelection(),
		getResolvedCompletedSweepState: () => this.getResolvedCompletedSweepState(),
		isCompletedReviewSuggestion: (suggestion) => this.isCompletedReviewSuggestion(suggestion),
		getSceneReviewRecordByPath: (notePath) => this.getSceneReviewRecordByPath(notePath),
		shouldShowGuidedSweepHandoff: (session) => this.shouldShowGuidedSweepHandoff(session),
		getCurrentSessionTrackingContext: () => this.getCurrentSessionTrackingContext(),
		openReviewPanel: () => this.openReviewPanel(),
		revealSelectedSuggestion: () => this.revealSelectedSuggestion(),
		startOrResumeReviewForNote: (notePath) => this.startOrResumeReviewForNote(notePath),
		persistContributorProfilesIfNeeded: () => this.persistContributorProfilesIfNeeded(),
	});

	readonly reviewActions = new ReviewActionsOrchestrator({
		store: this.store,
		registry: this.registry,
		workflow: this.workflow,
		getReviewStateMachine: () => this.getReviewStateMachine(),
		getReviewSession: () => this.getReviewSession(),
		getReviewNoteContext: () => this.getReviewNoteContext(),
		hasActiveReviewSession: () => this.hasActiveReviewSession(),
		hasReviewSessionContext: () => this.hasReviewSessionContext(),
		getBatchSuggestionScenes: async (batchId) => (await this.collectBatchScenes(batchId, (file) => this.registry.isInManuscript(file)))?.scenes ?? [],
		getSuggestionById: (id) => this.getSuggestionById(id),
		canApplyAndReviewSceneSuggestions: () => this.canApplyAndReviewSceneSuggestions(),
		canApplySuggestionInReviewAllMode: (s) => this.canApplySuggestionInReviewAllMode(s),
		isSweepComplete: (suggestions) => this.isSweepComplete(suggestions),
		getAdjacentRevealableSuggestionId: (dir) => this.getAdjacentRevealableSuggestionId(dir),
		getAdjacentAcceptedSuggestionId: (dir) => this.getAdjacentAcceptedSuggestionId(dir),
		getAdjacentCompletedReviewSuggestionId: (dir) => this.getAdjacentCompletedReviewSuggestionId(dir),
		getResolvedCompletedSweepState: () => this.getResolvedCompletedSweepState(),
		enterCompletedSweepAudit: () => this.enterCompletedSweepAudit(),
		getBulkApplyConfirmState: () => this.bulkApplyConfirmState,
		setBulkApplyConfirmState: (value) => {
			this.bulkApplyConfirmState = value;
		},
		setLastAppliedChange: (value) => {
			this.lastAppliedChange = value;
		},
		clearActiveHighlights: () => this.clearActiveHighlights(),
		setDefaultHighlightForSelection: () => this.setDefaultHighlightForSelection(),
		syncActiveEditorDecorations: () => this.syncActiveEditorDecorations(),
		refreshReviewPanel: () => this.refreshReviewPanel(),
		revealSelectedSuggestion: () => this.revealSelectedSuggestion(),
		revealSuggestionContext: (id) => this.revealSuggestionContext(id),
		focusResolvedTarget: (target) => this.focusResolvedTarget(target),
		focusEditorRange: (start, end) => this.focusEditorRange(start, end),
		closeReviewPanelLeaf: () => {
			this.app.workspace.detachLeavesOfType(REVIEW_PANEL_VIEW_TYPE);
		},
		dismissToolbar: () => this.toolbarOverlay.dismiss(),
		clearToolbarDismissedSignature: () => this.toolbarOverlay.clearDismissedSignature(),
	});
	// Editorialism anchor navigation — subject, walk position, unlocated
	// reasons, and the anchor highlights for the open note. The panel and the
	// command palette call it directly.
	readonly anchors = new EditorialismAnchorNavigator({
		app: this.app,
		editorialismService: this.editorialismService,
		getActiveBookScopeInfo: () => this.registry.getActiveBookScopeInfo(),
		getCutFolderOverride: () => this.registry.getCutFolderOverride(),
		getNoteContextByPath: (filePath) => this.getNoteContextByPath(filePath),
		focusReviewLeaf: (view) => this.focusReviewLeaf(view),
		ensureToolbarViewportClearance: (start) => this.ensureToolbarViewportClearance(start),
		syncActiveEditorDecorations: () => this.syncActiveEditorDecorations(),
		refreshEditorialismPanel: () => this.refreshEditorialismPanel(),
		chooseAnchorTarget: (choices) => openAnchorTargetModal(this.app, choices),
	});
	// Context across scenes: related passages beside a suggestion, and the
	// side pane they open into.
	readonly sceneContext = new SceneContextResolver({
		app: this.app,
		resolveSceneFileByNumber: (sceneNumber) => this.anchors.resolveSceneFileByNumber(sceneNumber),
		resolveOpenNoteText: (path) => this.resolveOpenNoteText(path),
	});
	// Cut-file subsystem — backup to the scene cut file, the lower cut pane,
	// and the scene the cut controls stay anchored to. The toolbar, the review
	// panel, and the command palette call it directly.
	readonly cutFiles = new CutFileController({
		app: this.app,
		getCutFolderOverride: () => this.registry.getCutFolderOverride(),
		getActiveBookScopeInfo: () => this.registry.getActiveBookScopeInfo(),
		getReviewSession: () => this.getReviewSession(),
		getSelectedSuggestionId: () => this.store.getState().selectedSuggestionId,
		getSuggestionById: (id) => this.getSuggestionById(id),
		getNoteContextByPath: (filePath) => this.getNoteContextByPath(filePath),
		// The sidebar panel only: a Line edits tab the author put in the main
		// area or a pop-out is theirs, and a cut file must not split it.
		getReviewPanelLeaf: () => this.app.workspace.getLeavesOfType(REVIEW_PANEL_VIEW_TYPE).find((leaf) => this.isDockedLeaf(leaf)),
		refreshReviewPanel: () => this.refreshReviewPanel(),
	});
	private settingTab: EditorialistSettingTab | null = null;

	// Contributor management — star, edit, move a pass, merge, delete, and the
	// suggestion-to-reviewer resolutions, with the session rewrites each
	// implies. The settings tab and the review panel call it directly.
	readonly contributors = new ContributorManagementOrchestrator({
		store: this.store,
		registry: this.registry,
		reviewerDirectory: this.reviewerDirectory,
		getSuggestionById: (id) => this.getSuggestionById(id),
		getCurrentSessionTrackingContext: () => this.getCurrentSessionTrackingContext(),
		savePluginData: () => this.savePluginData(),
		refreshReviewPanel: () => {
			this.refreshReviewPanel();
			for (const leaf of this.app.workspace.getLeavesOfType(REVISION_PLAN_VIEW_TYPE)) if (leaf.view instanceof RevisionPlanPanel) leaf.view.refreshContributorIdentity();
		},
		resyncSessionForActiveNote: () => this.resyncSessionForActiveNote(),
		openChoiceModal: (options) => openEditorialistChoiceModal(this.app, options),
		openStrengthsModal: (profile) => openContributorStrengthsModal(this.app, { profile }),
		openReassignmentModal: (options) => openContributorReassignmentModal(this.app, options),
		listContributorPasses: (reviewerId) => this.listContributorPasses(reviewerId),
		movePassToContributor: (batchId, reviewerId) => this.movePassToContributor(batchId, reviewerId),
	});

	private readonly reviewLifetime = new AbortController();

	private closeReviewFiles(): Promise<void> {
		this.reviewLifetime.abort();
		return disposeReviewAttachments();
	}

	async onload(): Promise<void> {
		this.registerEvent(this.app.workspace.on("quit", tasks => tasks.add(() => this.closeReviewFiles())));
		this.registerDomEvent(window, "pagehide", () => { void this.closeReviewFiles(); });
		void removeAbandonedReviewAttachments(window).catch((error: unknown) => console.warn("Editorialist: old review attachments could not be removed", error));
		// First, before any panel draws: hover help starts in a window when a
		// label is written there, and only once this has been called.
		startHoverHelp();
		await this.loadPluginData();
		await this.persistContributorProfilesIfNeeded();
		await this.registry.refreshActiveBookScope();
		this.importEngine = new ImportEngine(
			this.app,
			this.parser,
			this.matchEngine,
			() => this.registry.getBookFolderOverride(),
			async () => { await this.registry.refreshActiveBookScope(); return this.registry.getActiveBookScopeInfo(); },
			() => this.getCutFolderOverride(),
		);
		{
			const packages = new ExternalReviewStore(this.app, () => this.getCutFolderOverride(), () => this.getActiveBookScopeInfo());
			this.importEngine.externalReviews = packages;
			this.registry.hasReviewFiles = id => packages.hasReviewFiles(id);
			this.registry.isReviewFolderMissing = id => packages.isFolderMissing(id);
			this.registry.liveSceneCount = id => packages.liveSceneCount(id);
			this.registry.hasSceneLeft = id => packages.hasSceneLeft(id);
			this.registry.readReviewFiles = () => packages.reread();
			this.registry.isArchivedReview = id => packages.status(id) === "ready" ? false : packages.status(id) === "archived" ? true : undefined;
			this.reviewEngine.externalBlocks = path => packages.blocksFor(path, this.registry.getSceneIdForNotePath(path));
			let disputes: string[][] = [];
			this.reportHiddenFeedback = hiddenFeedbackReporter(() => packages.loaded ? withoutToldCopies(packages.hiddenScenes(), disputes) : null, (notice) => new Notice(notice, 12000));
			this.registerEvent(this.app.metadataCache.on("changed", (file) => this.handleNotePropertiesChanged(file.path)));
			const startReviewFiles = async () => {
				let timer: number | undefined;
				let shownNotices = new Set<string>();
				const readFiles = async () => {
					await packages.load();
					await this.registry.registerReviewFiles(packages.knownBatchIds());
					disputes = packages.disputes();
					const notices = reviewFileNotices({
						disputes, extraFiles: packages.extraFiles, hasUnreadableFiles: packages.issues.length > 0,
					});
					// Every saved decision reads the files again. Say a thing once, until it changes.
					for (const notice of notices) if (!shownNotices.has(notice)) new Notice(notice);
					shownNotices = new Set(notices);
					this.reportHiddenFeedback();
					await this.registry.syncSceneInventory();
					this.store.clearUnavailableSweeps(id => this.registry.isSeparateReviewPass(id) && packages.status(id) !== "ready");
					this.resyncSessionForActiveNote();
					this.refreshReviewPanel();
				};
				const reload = async () => {
					await readFiles();
					await this.refreshPlanViews();
				};
				// Keep tentative packages private until the move has committed or rolled back.
				const migration = new ReviewMigration(this.app, new ExternalReviewStore(this.app, () => this.getCutFolderOverride()), () => this.getCutFolderOverride());
				const currentReviewScope = async () => {
					await this.registry.refreshActiveBookScope();
					const scope = this.getActiveBookScopeInfo();
					if (scope.unavailableReason || scope.target?.kind === "none" || (!scope.sourceFolder && !scope.target)) {
						new Notice(scope.unavailableReason || "Choose a manuscript first.");
						return null;
					}
					return scope;
				};
				const stillCurrent = async (key: string) => {
					const scope = await currentReviewScope();
					if (scope && manuscriptScopeKey(scope) === key) return true;
					if (scope) new Notice("The manuscript changed. Open the command again.");
					return false;
				};
				let busy = false, dirty = false;
				let pending = Promise.resolve();
				const schedule = (path: string) => {
					// A move or archive can finish after the plugin was turned off.
					if (this.reviewLifetime.signal.aborted) return;
					if (!path.startsWith(EXTERNAL_REVIEWS_FOLDER + "/") && path !== EXTERNAL_REVIEWS_FOLDER) return;
					dirty = true;
					if (busy) return;
					window.clearTimeout(timer);
					timer = window.setTimeout(() => {
						if (busy) return;
						dirty = false;
						pending = pending.then(reload).catch(() => { new Notice("Review files unavailable. Check sync."); });
					}, 500);
				};
				this.register(() => window.clearTimeout(timer));
				const exclusive = (run: () => Promise<void>) => async () => {
					await this.reviewFilesRead;
					if (busy) return;
					busy = true;
					window.clearTimeout(timer);
					try {
						await pending;
						await run();
					} finally {
						busy = false;
						if (dirty) schedule(EXTERNAL_REVIEWS_FOLDER);
					}
				};
				this.moveReviewsOutOfScenes = exclusive(async () => {
					try {
						const scope = await currentReviewScope();
						if (!scope) return;
						const folder = scope.sourceFolder, key = manuscriptScopeKey(scope);
						const plan = await migration.preview(scope, this.registry.migrationEntries());
						if (!plan.sceneCount) {
							new Notice("No imported reviews to move in this book.");
							return;
						}
						const choice = await openEditorialistChoiceModal(this.app, {
							title: "Move reviews out of scenes?",
							description: `${folder} · ${passCount(plan.batchCount)} in ${sceneCount(plan.sceneCount)}. A full copy of each scene will stay in Editorialist/Review migration backups in this vault and may sync to other devices. Only verified review blocks move to Editorialist/Reviews. Update Editorialist on all devices first.`,
							choices: [{value: "cancel", label: "Cancel"}, {value: "move", label: "Back up and move reviews"}],
						});
						if (choice !== "move" || !await stillCurrent(key)) return;
						this.movingReviews = true;
						this.inventoryRescanDebouncer.cancel();
						this.editorChangeResyncDebouncer.cancel();
						await this.backgroundScan;
						if (!await stillCurrent(key)) return;
						const result = await migration.run(plan);
						await reload();
						new Notice(migrationNotice(result));
					} catch (error) {
						await reload().catch(() => new Notice("Review files unavailable. Check sync before trying again."));
						new Notice(error instanceof ReviewMigrationError ? error.problems.slice(0, 3).join("\n") : "Check the Reviews folder and the migration backups before trying again.");
					} finally {
						if (this.movingReviews) {
							this.movingReviews = false;
							this.inventoryRescanDebouncer.schedule();
							this.editorChangeResyncDebouncer.schedule();
						}
					}
				});
				this.manageSeparateReviews = exclusive(async () => {
					try {
						await packages.load();
						const scope = await currentReviewScope();
						if (!scope) return;
						const key = manuscriptScopeKey(scope);
						const passes = packages.list().filter(pass => packages.inScope(pass.batchId, scope));
						if (!passes.length) {
							new Notice("No separate reviews for this book.");
							return;
						}
						const id = await openEditorialistChoiceModal(this.app, {
							title: "Separate reviews",
							description: "Archive hides a whole review. Include all its scenes to archive it. Restore shows it again. Both keep your scenes unchanged.",
							choices: passes.map(pass => ({
								value: pass.batchId,
								label: (pass.archived ? "Restore " : "Archive ") + new Date(pass.importedAt).toLocaleString(),
								detail: this.registry.getSweepRegistryEntry(pass.batchId)?.wordSource?.editor ?? pass.batchId,
							})),
						});
						const pass = passes.find(item => item.batchId === id);
						if (!pass || !await stillCurrent(key)) return;
						const confirmPass = async () => {
							await packages.load();
							const current = packages.list().find(item => item.batchId === id);
							if (!current || JSON.stringify(current) !== JSON.stringify(pass) || !await stillCurrent(key)) {
								new Notice("The review changed. Open the command again.");
								return false;
							}
							if (!pass.archived && !packages.canArchiveInScope(pass.batchId, scope)) {
								const selection = pass.bookFolder ? pass.bookFolder + " or its current book folder" : "Entire vault";
								new Notice("Archive affects the whole review. Select " + selection + " with all scenes included.");
								return false;
							}
							return true;
						};
						if (!await confirmPass()) return;
						if (!pass.archived && packages.status(pass.batchId) !== "conflict") {
							// A book switch or synced restore may precede the scheduled
							// scan. Gather decisions from this book before hiding the pass.
							await this.registry.registerReviewFiles(packages.knownBatchIds());
							await this.registry.rereadSceneInventory();
							if (!await confirmPass()) return;
							await this.recordEditDecisions();
							if (!await confirmPass()) return;
						}
						await packages.setArchived(pass.batchId, !pass.archived);
						await reload();
					} catch (error) {
						console.error("Editorialist: could not archive or restore a separate review", error);
						new Notice("Check the Reviews folder and sync before trying again.");
					}
				});
				this.registerEvent(this.app.vault.on("create", file => schedule(file.path)));
				this.registerEvent(this.app.vault.on("modify", file => schedule(file.path)));
				this.registerEvent(this.app.vault.on("delete", file => schedule(file.path)));
				this.registerEvent(this.app.vault.on("rename", (file, from) => {
					schedule(from);
					schedule(file.path);
				}));
				await readFiles();
			};
			// Install the barrier before registering views. Restored leaves can open
			// before layout-ready, so finish the read before asking them to refresh.
			this.reviewFilesRead = new Promise<void>(resolve => {
				this.app.workspace.onLayoutReady(() => {
					void startReviewFiles().catch(() => { new Notice("Review files unavailable. Check sync."); }).finally(resolve);
				});
			});
			void this.reviewFilesRead.then(() => this.refreshPlanViews())
				.catch((error: unknown) => console.error("Editorialist: initial plan refresh failed", error));
		}
		this.pendingEdits.initialize();
		this.registerEditorExtension(createReviewDecorationsExtension());
		// Register the brand icons before any view can render so a restored review
		// panel finds "editorialist-logo" (and the RT mark) already available.
		registerEditorialistIcon();
		registerRadialTimelineIcon();
		this.registerView(TODAY_VIEW_TYPE, (leaf) => new TodayPanel(leaf, this));
		this.registerView(REVISION_PLAN_VIEW_TYPE, (leaf) => new RevisionPlanPanel(leaf, this));
		this.registerView(AUTHOR_PLAN_VIEW_TYPE, (leaf) => new RevisionPlanPanel(leaf, this, true));
		this.registerView(REVIEW_PANEL_VIEW_TYPE, (leaf) => new ReviewPanel(leaf, this));
		this.registerView(EDITORIALISM_PANEL_VIEW_TYPE, (leaf) => new EditorialismPanel(leaf, this));
		this.registerView(PENDING_EDITS_PANEL_VIEW_TYPE, (leaf) => new PendingEditsPanel(leaf, this));
		this.settingTab = new EditorialistSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		// One ribbon for the single Ed panel. Editorialism mode is reached by the
		// in-panel swatch toggle or the "Toggle editorialism mode" command — no
		// second icon, no second tab.
		this.addRibbonIcon(EDITORIALIST_ICON_ID, t("ribbon.openPanel"), () => {
			void this.openTodayPanel();
		});
		registerCommands(this);
		this.registerDomEvent(window, "resize", () => {
			this.toolbarOverlay.handleResize();
		});

		const unsubscribe = this.store.subscribe(() => {
			this.refreshReviewPanel();
			this.syncActiveEditorDecorations();
		});
		this.register(unsubscribe);

		this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => this.handleActiveLeafChange(leaf)));
		// A panel moved to its own window keeps its controls, so no label is
		// written again there; start hover help in the new window here.
		this.registerEvent(this.app.workspace.on("window-open", (win) => listenForHoverHelp(win.doc)));

		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				if (this.workflow.isTransitioning()) {
					return;
				}
				this.cutFiles.rememberActiveScene();
				this.resyncSessionForActiveNote();
				this.syncActiveEditorDecorations();
				void this.pendingEdits.refreshPendingEditsSummary();
				// Keep the header cut-file button in step with the scene now in
				// focus: its active/muted state is per-scene, and navigating between
				// scenes need not change the review session (which is what otherwise
				// drives a panel re-render via the store subscription).
				this.refreshReviewPanel();
			}),
		);

		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor, info) => {
				// Every item acts on the editor that was right-clicked — passed in
				// here — never on "the active editor", which can be a different
				// pane (the scene under review while the author is in the cut
				// file, or an unfocused side pane). "Ed —" text prefix: macOS
				// native menus drop Obsidian's item icons, so the brand mark lives
				// in the title itself.
				const view = info instanceof MarkdownView ? info : null;
				const file = view?.file ?? null;
				// Which items appear where is decided in editorMenuEntries.
				const inScene = view !== null && file !== null && isSceneNoteForScope(
					this.app,
					file,
					this.registry.getActiveBookScopeInfo(),
					this.registry.getCutFolderOverride(),
				);

				const selection = editor.getSelection();
				const items: Record<EditorMenuEntry, { title: string; icon: string; run: () => void }> = {
					"author-query": { title: t("editorMenu.authorQuery"), icon: "message-square-plus", run: () => { void this.insertAuthorQuery(view ?? undefined); } },
					"backup-selection": { title: t("editorMenu.backupSelection"), icon: "archive", run: () => { void this.cutFiles.backupSelectionToCutFile({ view: view ?? undefined }); } },
					"anchor-selection": { title: t("editorMenu.anchorSelection"), icon: "corner-down-right", run: () => { void this.anchors.anchorSelectionToEditorialismItem(view ?? undefined); } },
				};
				for (const entry of editorMenuEntries({ inScene, hasSelection: selection.trim().length > 0 })) {
					const spec = items[entry];
					menu.addItem((item) => item.setTitle(spec.title).setIcon(spec.icon).onClick(spec.run));
				}
			}),
		);

		this.registerEvent(
			this.app.workspace.on("editor-change", () => {
				// Trailing-debounce because editor-change fires per-keystroke on
				// large manuscripts; the resync is idempotent so coalescing
				// bursts into a single trailing call preserves correctness while
				// removing the per-key cost. active-leaf-change and file-open
				// stay immediate — those are user-driven and rare.
				this.editorChangeResyncDebouncer.schedule();
			}),
		);

		// The header's cut button reports whether the active scene's cut file
		// exists on disk. That answer changes when the file is created, deleted, or
		// renamed — none of which touch the review store or the active file, so
		// neither the store subscription nor `file-open` would repaint the button
		// and it would stay muted until the user reopened the scene. Watch the
		// vault instead, and repaint only when the affected path is the very cut
		// file the button points at. Deferred to layout-ready because `create`
		// fires once per file while the vault index is warming up.
		this.app.workspace.onLayoutReady(() => {
			void this.reviewFilesRead.then(() => this.showTodayOnNewDay());
			// A word goal's day starts from the folder's first total that day, so
			// it is taken whether or not the planner is open.
			const recordWordGoals = (): void => {
				void this.recordAuthorWordGoals().then(async (result) => {
					if (result.saved) for (const leaf of this.app.workspace.getLeavesOfType(AUTHOR_PLAN_VIEW_TYPE)) if (leaf.view instanceof RevisionPlanPanel) await leaf.view.refresh();
				}).catch((error: unknown) => console.error("Editorialist: word goal count failed", error));
			};
			recordWordGoals();
			this.registerInterval(window.setInterval(recordWordGoals, 5 * 60 * 1000));
			// Folder/note membership cannot be validated before the vault index
			// is ready. Resolve the persisted target again at the actual boundary,
			// after the review files, so a scene's separate passes are seen too.
			void this.reviewFilesRead.then(() => this.registry.syncOperationalMetadata()).then(() => {
				this.refreshReviewPanel();
				this.refreshEditorialismPanel();
			}).catch((error: unknown) => console.error("Editorialist: manuscript target refresh failed", error));
			this.watchRadialBook();
			// One-time repair of per-batch attribution — reviewer signals and
			// review decisions alike — for vaults whose data.json predates
			// per-suggestion batch ids. Deferred to layout-ready because it reads
			// tracked notes, and fire-and-forget because nothing in startup
			// depends on it: a failure leaves the old attribution in place and
			// the pass simply runs again next load. It never deletes a record, so
			// an interrupted run cannot lose a decision.
			void this.registry.migrateBatchAttribution().catch((err: unknown) => {
				console.error("Editorialist: batch attribution migration failed", err);
			});
			this.registerEvent(
				this.app.vault.on("create", (file) => {
					this.cutFiles.refreshReviewPanelIfActiveSceneCutFile(file.path);
					if (!(file instanceof TFile) || file.extension === "md") this.inventoryRescanDebouncer.schedule();
				}),
			);
			this.registerEvent(
				this.app.vault.on("delete", (file) => {
					this.cutFiles.refreshReviewPanelIfActiveSceneCutFile(file.path);
					// A deleted note may have carried a tracked review block; a deleted
					// folder may have carried several. Either way the registry must
					// stop offering them — see inventoryRescanDebouncer.
					if (!(file instanceof TFile) || file.extension === "md") {
						this.inventoryRescanDebouncer.schedule();
					}
				}),
			);
			this.registerEvent(
				this.app.vault.on("rename", (file, oldPath) => {
					// Either end of the rename can be the cut file: renaming one in
					// creates the button's target, renaming it away removes it.
					this.cutFiles.refreshReviewPanelIfActiveSceneCutFile(file.path);
					this.cutFiles.refreshReviewPanelIfActiveSceneCutFile(oldPath);
					if (file instanceof TFolder) {
						const newPath = file.path;
						this.manuscriptRenameQueue = this.manuscriptRenameQueue.then(() => this.reconnection.followFolderRename(oldPath, newPath)).catch((error: unknown) => {
							new Notice(folderRenameNotice(error), 12000);
							this.inventoryRescanDebouncer.schedule();
						});
					} else if (file instanceof TFile && file.extension === "md") {
						const newPath = file.path;
						this.manuscriptRenameQueue = this.manuscriptRenameQueue.then(async () => {
							// An open review must follow the move before session reconciliation.
							try {
								await this.importEngine.externalReviews?.recordRename(oldPath, newPath);
							} finally {
								// A conflicted pass cannot block the note's other saved work.
								await this.handleNoteRenamed(oldPath, newPath);
							}
						}).catch((error: unknown) => {
							console.error("Editorialist: note rename tracking failed", error);
							new Notice(error instanceof Error ? `Note moved. ${error.message}` : "Note moved, but its saved review references could not be updated. Check the manuscript target before continuing.", 12000);
						});
					} else {
						if (file instanceof TFile) {
							// A sent Word file or PDF, or a kept copy, keeps its link when renamed.
							const newPath = file.path;
							this.manuscriptRenameQueue = this.manuscriptRenameQueue.then(async () => {
								if (await this.registry.renameEngagementFile(oldPath, newPath)) await this.refreshPlanViews();
							}).catch((error: unknown) => console.error("Editorialist: engagement file rename tracking failed", error));
						}
						this.inventoryRescanDebouncer.schedule();
					}
				}),
			);
		});

		this.syncActiveEditorDecorations();
		void this.pendingEdits.refreshPendingEditsSummary({ force: true });
	}

	onunload(): void {
		void this.closeReviewFiles();
		// Obsidian submission guideline: do NOT detach leaves of your own view type here —
		// Obsidian restores workspace state on reload, and registerView() already handles cleanup.
		this.toolbarOverlay.destroy();
		this.toolbarKeyTracker.dispose();
		// Invalidate any in-flight spotlight so its await cannot light rows after unload.
		this.spotlightRun++;
		this.sceneSpotlight?.clear();
		closeDotPopover();
		stopHoverHelp();
		this.editorChangeResyncDebouncer.cancel();
		this.inventoryRescanDebouncer.cancel();
		this.pendingEdits.clearInquiryMaps();
		// Flush any debounced plugin-data save so pending changes (e.g. a star
		// toggle right before the user disables the plugin) are not lost.
		// Obsidian does not await onunload, so the flush is fire-and-forget;
		// console.error is the only diagnostic surface during unload — a Notice
		// would not be seen because the plugin is shutting down.
		this.flushPluginDataSave().catch((err: unknown) => {
			console.error("Editorialist: failed to flush plugin data on unload", err);
		});
	}

	async parseCurrentNote(options?: { suppressNotice?: boolean }): Promise<void> {
		await this.sessionOrchestrator.parseCurrentNote(options);
	}

	async openEditorialistModal(wordFile?: File): Promise<void> {
		const context = this.getActiveNoteContext();
		const selectedText = this.getActiveEditorSelection();
		const launchState = this.getEditorialistLaunchState(context);
		const scope = this.getActiveBookScopeInfo();
		const key = manuscriptScopeKey(scope);
		const files = scope.sourceFolder || scope.target ? this.getManuscriptFiles(scope) : [];
		// Compare only namesakes when resolving duplicate note names in large vaults.
		const names = new Map<string, TFile[]>();
		for (const file of files) {
			const name = file.basename.toLowerCase();
			const group = names.get(name) ?? [];
			group.push(file);
			names.set(name, group);
		}
		const sources: ReviewSource[] = files.map(file => ({
			path: file.path, title: file.basename, sceneId: getSceneIdForFile(this.app, file),
			note: noteRouteName(file, names.get(file.basename.toLowerCase()) ?? []),
		})).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
		new EditorialistModal(this.app, {
			wordFile,
			activeBookLabel: this.registry.getActiveBookScopeInfo().label,
			activeNoteLabel: context?.view.file?.basename,
			currentNoteHasReviewBlock: launchState.currentNoteHasReviewBlock,
			currentNoteStatus: launchState.currentNoteStatus,
			isReviewPanelOpen: this.isReviewPanelOpen(),
			nextNoteLabel: launchState.nextNoteLabel,
			noteUnitLabel: launchState.noteUnitLabel,
			reviewSources: {
				sources, selectedText, currentPath: context?.filePath, signal: this.reviewLifetime.signal,
				scope: scope.sourceFolder ? (scope.structured ? "book" : "folder") : "individual",
				read: async source => {
					const file = this.app.vault.getFileByPath(source.path);
					if (!file || manuscriptScopeKey(this.getActiveBookScopeInfo()) !== key
						|| !this.isManuscriptTargetPath(source.path) || getSceneIdForFile(this.app, file) !== source.sceneId) {
						throw new Error("The manuscript changed. Reopen Revision notes to check the scenes.");
					}
					return this.resolveOpenNoteText(source.path) ?? await this.app.vault.read(file);
				},
			},
			onCopyTemplate: async (routes, passage) => {
				// Without scenes to choose from, the passage comes from the open note.
				const copied = routes ? passage : await copyablePassage(context?.view.file?.basename ?? "", async () => context?.text ?? "", selectedText);
				await this.copyReviewTemplateToClipboard(copied, routes);
			},
			detectEditorialism: (rawText) => this.detectEditorialismInText(rawText),
			onSaveEditorialism: async (rawText) => this.saveEditorialismFromText(rawText),
			isBatchImported: (batch) => this.registry.findDuplicateSweep(batch) !== null,
			isEditorialismSaved: async (rawText) => this.isEditorialismSavedFromText(rawText),
			onReadClipboardText: async () => this.batchProcessor.readClipboardText(),
			onImportBatch: (batch, startReview, afterImport) => this.batchProcessor.importReviewBatch(batch, startReview, afterImport),
			onLinkWordThreads: async (batchId, conversion) => {
				const threads = studioThreads(this.app);
				if (!threads) return;
				await this.refreshActiveBookScope();
				const saved = await this.collectBatchScenes(batchId);
				const folder = saved && this.studioWordFolder(batchId, saved);
				if (!folder || !saved) throw new Error("Check the book for this Word pass.");
				const rows = wordTurns(batchId, conversion.placements, saved.scenes);
				const count = rows.length ? await threads.receive(folder, rows) : 0;
				const total = conversion.placements.filter(p => p.studioReply).length;
				new Notice(count === total ? `Linked ${count} ${count === 1 ? "reply" : "replies"} in Writing Studio.` :
					`Linked ${count} of ${total} ${total === 1 ? "reply" : "replies"}. Check unmatched passages in the Editorialist review panel.`);
			},
			onKeepWordFile: (batchId, fileName, editor, bytes) => this.keepWordFile(batchId, fileName, editor, bytes),
			onImportRawToActiveNote: async (rawText, startReview) => {
				return this.batchProcessor.importReviewBatchToActiveNote(rawText, startReview);
			},
			onInspectBatch: async (rawText, correctedTargets) =>
				this.batchProcessor.inspectReviewBatch(rawText, {
					activeNotePath: context?.filePath,
					correctedTargets,
				}),
			onLoadClipboardBatch: async () => this.batchProcessor.loadClipboardReviewBatch(),
			onOpenReviewPanel: async () => {
				await this.openReviewPanel();
			},
			onStartReviewInCurrentNote: async () => {
				await this.parseCurrentNote({ suppressNotice: true });
			},
			onStartReviewInNextNote: async () => {
				await this.openNextSweepNoteFromLaunch();
			},
		}).open();
	}

	// The Ed panel is a single sidebar leaf that holds one Editorialist view at
	// a time. Open/reveal reuses an existing Ed leaf in either sidebar and
	// detaches extra copies in the sidebars, so opening or toggling never spawns
	// a second sidebar tab. A tab the author placed in the main area or a pop-out
	// window is theirs and is left alone (Eric, 2026-12-24). Returns the leaf, or
	// null when no sidebar slot is available.
	private async openEditorialistPanel(viewType: string): Promise<WorkspaceLeaf | null> {
		const existing = [
			...this.app.workspace.getLeavesOfType(TODAY_VIEW_TYPE),
			...this.app.workspace.getLeavesOfType(REVIEW_PANEL_VIEW_TYPE),
			...this.app.workspace.getLeavesOfType(EDITORIALISM_PANEL_VIEW_TYPE),
			...this.app.workspace.getLeavesOfType(PENDING_EDITS_PANEL_VIEW_TYPE),
			...this.app.workspace.getLeavesOfType(REVISION_PLAN_VIEW_TYPE),
			...this.app.workspace.getLeavesOfType(AUTHOR_PLAN_VIEW_TYPE),
		];
		// Prefer the existing dock even when an older workspace restored a tab.
		const { rightSplit } = this.app.workspace;
		const docked = existing.filter((leaf) => this.isDockedLeaf(leaf));
		const primary = docked.find((leaf) => leaf.getRoot() === rightSplit) ?? docked[0];
		const duplicates = docked.filter((leaf) => leaf !== primary);
		const leaf = primary ?? this.app.workspace.getRightLeaf(false);
		if (!leaf) {
			return null;
		}
		if (leaf.view.getViewType() !== viewType) {
			await leaf.setViewState({ type: viewType, active: false });
		}
		await this.app.workspace.revealLeaf(leaf);
		for (const duplicate of duplicates) duplicate.detach();
		return leaf;
	}

	// In the left or right sidebar, where the Ed panel lives; not a tab in the
	// main area or a pop-out window, which belongs to the author.
	private isDockedLeaf(leaf: WorkspaceLeaf): boolean {
		const root = leaf.getRoot();
		return root === this.app.workspace.rightSplit || root === this.app.workspace.leftSplit;
	}

	async openReviewPanel(): Promise<void> {
		const leaf = await this.openEditorialistPanel(REVIEW_PANEL_VIEW_TYPE);
		if (!leaf) {
			return;
		}
		this.refreshReviewPanel();
		void this.pendingEdits.refreshPendingEditsSummary({ force: true });
		// Reconcile the sweep registry against the review blocks actually on disk
		// before the user reaches for the clean button. This heals stale/orphaned
		// tracking — e.g. a batch whose scenes fell out of scope during a book
		// switch, which retires the registry record while the block stays in the
		// note — so a physically-present block becomes cleanable again.
		void this.registry.syncSceneInventory().then(() => this.refreshReviewPanel());
	}

	// Manual recovery lever: re-derive cleanup state from the review blocks on
	// disk. Surfaces batches whose blocks are present but whose registry tracking
	// went stale (so the clean button can act on them) and reports the result.
	async rescanReviewBlocks(): Promise<void> {
		await this.registry.syncSceneInventory();
		this.refreshReviewPanel();
		const count = this.getCleanableBatchIds().length;
		new Notice(
			count > 0
				? `Rescanned review blocks — ${count} ${count === 1 ? "pass" : "passes"} ready to clean.`
				: "Rescanned review blocks — nothing ready to clean.",
		);
	}

	isReviewPanelOpen(): boolean {
		return this.app.workspace.getLeavesOfType(REVIEW_PANEL_VIEW_TYPE).length > 0;
	}

	async openEditorialismPanel(): Promise<void> {
		await this.openEditorialistPanel(EDITORIALISM_PANEL_VIEW_TYPE);
	}

	getEditorialismFolder(): string {
		return this.editorialismService.getRootFolderName();
	}

	// Context for highlighting editorialism items that relate to the scene the
	// author is working on now: the scene number (from the file name) plus
	// character/subplot/action-description tokens (for subplot matching). Falls back
	// to the last scene the author had open when focus is on a side panel. Null
	// when no scene is in view.
	getSceneRelevanceContext(): SceneRelevanceContext | null {
		const active = this.app.workspace.getActiveFile();
		let file = active instanceof TFile && active.extension === "md" ? active : null;
		if (!file) {
			file = this.cutFiles.getRememberedSceneFile();
		}
		if (!file) {
			return null;
		}

		// Only an actual scene of the active book can carry scene relevance.
		// Without this, any note whose name starts with digits impersonated a
		// scene (`29.01 Crossing the Threshold`, Class: Beat, read as scene 29),
		// and the token-only path below let an unnumbered note with Character /
		// Subplot frontmatter match subplot-scoped directives from anywhere in
		// the vault. Shares one predicate with resolveAnchorSceneFile so the two
		// cannot drift apart again.
		if (
			!isSceneNoteForScope(
				this.app,
				file,
				this.registry.getActiveBookScopeInfo(),
				this.registry.getCutFolderOverride(),
			)
		) {
			return null;
		}

		const sceneNumber = sceneNumberFromName(file.basename);
		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const characters = getFrontmatterStringValues(frontmatter, ["Character", "Characters", "character", "characters"]);
		const subplots = getFrontmatterStringValues(frontmatter, ["Subplot", "Subplots", "subplot", "subplots"]);
		const actions = getFrontmatterStringValues(frontmatter, [
			"Action",
			"Actions",
			"action",
			"actions",
			"Description",
			"Descriptions",
			"description",
			"descriptions",
			"Action Description",
			"Action Descriptions",
			"action description",
			"action descriptions",
			"ActionDescription",
			"ActionDescriptions",
			"actionDescription",
			"actionDescriptions",
		]);
		const tokens = buildSceneTokens([...characters, ...subplots, ...actions]);
		if (sceneNumber === null && tokens.size === 0) {
			return null;
		}
		return { sceneNumber, tokens };
	}

	// Estimate the authoring effort for one editorialism's open directives, using
	// the author's configured effort settings.
	estimateEditorialism(editorialism: Editorialism): EffortEstimate {
		return estimateEditorialismEffort(
			editorialism,
			effortParamsFromSettings(this.registry.getSettings().effort),
		);
	}

	getEffortDailyWritingHours(): number {
		return this.registry.getSettings().effort.dailyWritingHours;
	}

	getEffortSettings(): EditorialistEffortSettings {
		return this.registry.getSettings().effort;
	}

	async setEffortSettings(patch: Partial<EditorialistEffortSettings>): Promise<void> {
		this.registry.setEffortSettings(patch);
		await this.savePluginData();
	}

	// The first time Obsidian starts on a new day, the Ed panel shows Today
	// instead of whatever view it was left on. Later the same day the restored
	// view stays. Today records the day when it opens; see TodayPanel.
	private showTodayOnNewDay(): void {
		if (this.app.loadLocalStorage(TODAY_SHOWN_KEY) === localDate(new Date())) return;
		// Only the sidebar Ed panel switches; a tab the author placed in the main
		// area or a pop-out keeps its view.
		const leaf = [REVIEW_PANEL_VIEW_TYPE, EDITORIALISM_PANEL_VIEW_TYPE, PENDING_EDITS_PANEL_VIEW_TYPE, REVISION_PLAN_VIEW_TYPE, AUTHOR_PLAN_VIEW_TYPE]
			.flatMap((type) => this.app.workspace.getLeavesOfType(type))
			.find((candidate) => this.isDockedLeaf(candidate));
		if (leaf) void leaf.setViewState({ type: TODAY_VIEW_TYPE, active: false });
	}
	async openTodayPanel(): Promise<void> {
		await this.openEditorialistPanel(TODAY_VIEW_TYPE);
	}
	async openRevisionPlanPanel(): Promise<void> {
		await this.openEditorialistPanel(REVISION_PLAN_VIEW_TYPE);
	}
	async openEditorialProjectWorkspace(): Promise<void> {
		// Preserve existing command IDs and user hotkeys.
		await this.openRevisionPlanPanel();
	}

	async openAuthorPlanner(): Promise<void> { await this.openEditorialistPanel(AUTHOR_PLAN_VIEW_TYPE); }
	/** Opens the book's engagement or schedule, or a writing goal's editor, from Today. */
	async openPlanSection(author: boolean, section: "overview" | "schedule", goalId: string | null = null, day: string | null = null): Promise<void> {
		const leaf = await this.openEditorialistPanel(author ? AUTHOR_PLAN_VIEW_TYPE : REVISION_PLAN_VIEW_TYPE);
		if (leaf?.view instanceof RevisionPlanPanel) leaf.view.focusSection(section, goalId, day);
	}
	openAuthorScheduler(): void { new FillDaysModal(this).open(); }
	/**
	 * Saves the plans a vault schedule changes, or none of them: each must
	 * still be as the draft read it, since the draft placed every plan's
	 * sessions around the others'.
	 */
	async applyVaultSchedule(changes: readonly VaultDraftPlan[]): Promise<void> {
		const current = (scope: string): RevisionPlan => scope === AUTHOR_PLAN_SCOPE ? this.getAuthorPlanningPlan() : this.getRevisionPlan(scope);
		if (changes.some((change) => JSON.stringify(current(change.scope)) !== JSON.stringify(change.original))) throw new Error("A plan changed while this one was open. Open Fill my days again for a fresh plan.");
		for (const change of changes) await this.saveRevisionPlan(change.scope, change.next);
		await this.refreshPlanViews();
	}
	readonly radialBookGoals = new RadialBookGoals(() => {
		// SAFE: Obsidian's loaded-plugin map is not in the public App typings.
		const app = this.app as typeof this.app & { plugins?: { plugins?: Record<string, unknown> } };
		return app.plugins?.plugins?.["radial-timeline"];
	});
	getAuthorPlanningPlan(): RevisionPlan { return this.radialBookGoals.resolve(this.getRevisionPlan(AUTHOR_PLAN_SCOPE)).plan; }
	collectAuthorWork(): { candidates: WorkCandidate[]; warnings: string[] } {
		const resolved = this.radialBookGoals.resolve(this.getRevisionPlan(AUTHOR_PLAN_SCOPE));
		return { candidates: authorWork(resolved.plan).map((item) => resolved.unavailable.has(item.locator) ? { ...item, inactive: true, due: null, targetDate: undefined } : item), warnings: resolved.warnings };
	}
	readonly folderWords = new FolderWordCounter(this.app, (path) => this.resolveOpenNoteText(path));
	/**
	 * Current folder totals of open word goals by goal id, null when a folder is
	 * missing. Records each goal's starting count and the day's first total.
	 */
	async recordAuthorWordGoals(): Promise<{ counts: Record<string, number | null>; saved: boolean }> {
		const raw = this.getRevisionPlan(AUTHOR_PLAN_SCOPE), plan = this.radialBookGoals.resolve(raw).plan, today = localDate(new Date());
		const counts: Record<string, number | null> = {}, folders = new Map<string, number | null>();
		let changed = false;
		for (const target of plan.targets ?? []) {
			if (!target.words || target.done) continue;
			if (!folders.has(target.words.folder)) folders.set(target.words.folder, await this.folderWords.count(target.words.folder));
			const count = folders.get(target.words.folder) ?? null;
			counts[target.id] = count;
			const next = count === null ? null : recordWordDay(target.words, target.start, target.due, count, today);
			if (next) { target.words = next; changed = true; }
		}
		// A goal edit or RT sync during the count wins; the next count records the day.
		const saved = changed && !this.authorGoalSaving && JSON.stringify(this.getRevisionPlan(AUTHOR_PLAN_SCOPE)) === JSON.stringify(raw);
		if (saved) await this.saveRevisionPlan(AUTHOR_PLAN_SCOPE, plan);
		return { counts, saved };
	}
	private authorGoalSaving = false;
	async synchronizeAuthorTargets(): Promise<void> {
		if (this.authorGoalSaving) return;
		const raw = this.getRevisionPlan(AUTHOR_PLAN_SCOPE), resolved = this.radialBookGoals.resolve(raw).plan;
		if (JSON.stringify(raw) !== JSON.stringify(resolved)) await this.saveRevisionPlan(AUTHOR_PLAN_SCOPE, resolved);
	}
	async saveAuthorGoalPlan(expected: RevisionPlan, next: RevisionPlan, edit?: RTDateEdit): Promise<void> {
		if (this.authorGoalSaving) throw new Error("A goal save is already in progress. Try again after it finishes.");
		this.authorGoalSaving = true;
		try {
			const raw = this.getRevisionPlan(AUTHOR_PLAN_SCOPE), current = this.radialBookGoals.resolve(raw).plan;
			// The daily word count may have run since the dialog opened; that is no conflict.
			if (JSON.stringify(withoutRecordedWords(current)) !== JSON.stringify(withoutRecordedWords(expected))) throw new Error("The goal or RT target changed. Reopen goal details before saving.");
			const receipt = edit ? await this.radialBookGoals.update(edit) : null;
			try {
				if (JSON.stringify(this.getRevisionPlan(AUTHOR_PLAN_SCOPE)) !== JSON.stringify(raw)) throw new Error("The author plan changed during the save. Reopen goal details.");
				await this.saveRevisionPlan(AUTHOR_PLAN_SCOPE, this.radialBookGoals.resolve(carryRecordedWords(next, expected, current)).plan);
			} catch (error) {
				if (receipt) { try { await this.radialBookGoals.rollback(receipt); } catch (rollbackError) { throw new Error(`Goal save failed; ${rollbackError instanceof Error ? rollbackError.message : "check the RT target before retrying"}`); } }
				throw error;
			}
		} finally { this.authorGoalSaving = false; }
		for (const leaf of this.app.workspace.getLeavesOfType(AUTHOR_PLAN_VIEW_TYPE)) if (leaf.view instanceof RevisionPlanPanel) await leaf.view.refresh();
	}
	getRevisionPlan(book: string): RevisionPlan { return this.registry.getRevisionPlan(book); }
	async saveRevisionPlan(book: string, plan: RevisionPlan): Promise<void> {
		await this.registry.setRevisionPlan(book, plan);
		// Every plan save funnels through here, so Today follows any planner edit.
		for (const leaf of this.app.workspace.getLeavesOfType(TODAY_VIEW_TYPE)) if (leaf.view instanceof TodayPanel) leaf.view.scheduleRefresh();
	}
	async refreshPlanViews(): Promise<void> {
		for (const type of [REVISION_PLAN_VIEW_TYPE, AUTHOR_PLAN_VIEW_TYPE]) for (const leaf of this.app.workspace.getLeavesOfType(type)) if (leaf.view instanceof RevisionPlanPanel) await leaf.view.refresh();
		for (const leaf of this.app.workspace.getLeavesOfType(TODAY_VIEW_TYPE)) if (leaf.view instanceof TodayPanel) leaf.view.scheduleRefresh();
	}

	getEditorialDeliveries(folder = this.getActiveBookScopeInfo().sourceFolder?.replace(/\/$/, "")): EditorialDelivery[] {
		return this.registry.getEditorialDeliveries().filter((delivery) => delivery.bookFolder === folder);
	}
	openEditorialDeliveries(): void { new EditorialDeliveriesModal(this).open(); }
	// Only a review batch can automatically link an editor’s returned work.
	// Editorialism files are linked explicitly in Editorial deliveries.
	private async linkBatchToDelivery(batchId: string, reviewer: string | null | undefined, role: string, isAi: boolean): Promise<void> {
		const bookFolder = this.getActiveBookScopeInfo().sourceFolder?.replace(/\/$/, "");
		if (!bookFolder || !reviewer) return;
		const plan = planDeliveryLink({ version: 1, deliveries: this.registry.getEditorialDeliveries() }, {
			bookFolder, reviewer, role, isAi, batchId, today: localDate(new Date()), newId: crypto.randomUUID(),
		});
		if (!plan) return;
		try {
			await this.registry.saveEditorialDelivery(plan.delivery);
		} catch (error) {
			console.error("[Editorialist] Could not link the import to a delivery", error);
			return;
		}
		const delivery = await this.linkEngagementToDelivery(bookFolder, plan.delivery);
		const fragment = createFragment();
		fragment.createSpan({
			text: plan.created
				? `Started delivery “${delivery.title}” for ${delivery.reviewer}. Add its return deadline in `
				: `Added to ${delivery.reviewer}'s delivery “${delivery.title}”${delivery.due ? `, due ${planDayLabel(delivery.due)}` : ""}. `,
		});
		const open = fragment.createEl("a", { text: plan.created ? "Editorial deliveries" : "Open deliveries", href: "#" });
		if (plan.created) fragment.createSpan({ text: "." });
		const notice = new Notice(fragment, 8000);
		open.onClickEvent((event) => {
			event.preventDefault();
			notice.hide();
			this.openEditorialDeliveries();
		});
	}
	openDeliveryScheduler(delivery: EditorialDelivery | null, adjusting = false): void { new AutoScheduleModal(this, delivery, adjusting).open(); }
	async applyScheduledPlan(book: string, expected: RevisionPlan, next: RevisionPlan): Promise<void> {
		if (book !== AUTHOR_PLAN_SCOPE) await this.refreshActiveBookScope();
		const active = book === AUTHOR_PLAN_SCOPE ? AUTHOR_PLAN_SCOPE : JSON.stringify(["folder", this.getActiveBookScopeInfo().sourceFolder?.replace(/\/$/, "")]);
		if (book !== active || JSON.stringify(book === AUTHOR_PLAN_SCOPE ? this.getAuthorPlanningPlan() : this.getRevisionPlan(book)) !== JSON.stringify(expected)) throw new Error("The book or plan changed. Reopen the planner before applying.");
		await this.saveRevisionPlan(book, next);
		await this.refreshPlanViews();
	}
	// Feedback from the book's engagement editor links that engagement to its
	// delivery, the one record of when feedback came back. A return date the
	// author recorded on the engagement before then moves to the delivery.
	// Returns the delivery as saved.
	private async linkEngagementToDelivery(bookFolder: string, delivery: EditorialDelivery): Promise<EditorialDelivery> {
		const book = JSON.stringify(["folder", bookFolder]);
		const plan = this.getRevisionPlan(book);
		const project = plan.project;
		if (!project || project.deliveryId || !isEngagementDelivery(project, delivery, this.getReviewerProfiles())) return delivery;
		let linked = delivery;
		if (project.actualReturn && project.actualReturn !== delivery.received) {
			linked = { ...delivery, received: project.actualReturn };
			await this.registry.saveEditorialDelivery(linked);
		}
		project.deliveryId = linked.id;
		project.actualReturn = null;
		recordProjectEvent(project, `Feedback linked: ${linked.title}`);
		await this.saveRevisionPlan(book, plan);
		return linked;
	}

	async saveEditorialDelivery(delivery: EditorialDelivery): Promise<void> {
		if (delivery.bookFolder !== this.getActiveBookScopeInfo().sourceFolder?.replace(/\/$/, "")) throw new Error("The active book changed. Reopen deliveries before saving.");
		await this.registry.saveEditorialDelivery(delivery);
		this.refreshEditorialismPanel();
		for (const leaf of this.app.workspace.getLeavesOfType(REVISION_PLAN_VIEW_TYPE)) {
			if (leaf.view instanceof RevisionPlanPanel) await leaf.view.refresh();
		}
	}

	async collectRevisionWork(): Promise<RevisionWorkRead> {
		await this.refreshActiveBookScope();
		return this.collectBookWork(this.getActiveBookScopeInfo());
	}

	/**
	 * The revision work of the active book and of every other book with a session
	 * on the calendar, active book first. A book whose folder is gone cannot be
	 * read, so its sessions stay out rather than showing as work to do.
	 */
	async collectBooksWork(): Promise<BookWorkRead[]> {
		await this.refreshActiveBookScope();
		const active = this.getActiveBookScopeInfo();
		const activeFolder = active.sourceFolder?.replace(/\/$/, "");
		const books: BookWorkRead[] = activeFolder ? [{ folder: activeFolder, label: active.label ?? activeFolder, active: true, work: await this.collectBookWork(active) }] : [];
		// A radial target's exclusions apply to every book it can follow.
		const target = active.target?.kind === "radial" ? active.target : undefined;
		const radial = this.radialBookGoals.books(), saved = this.getManuscriptAssociations();
		for (const folder of scheduledBookFolders(this.registry.getRevisionPlanKeys(), (key) => this.getRevisionPlan(key))) {
			if (folder === activeFolder) continue;
			const book = radial.find((item) => item.folder === folder);
			const label = book?.title ?? saved.find((item) => item.path === folder)?.name ?? folder;
			const work: RevisionWorkRead = this.app.vault.getAbstractFileByPath(folder) instanceof TFolder
				? await this.collectBookWork({ label, sourceFolder: folder, structured: Boolean(book), target }, book ? { id: book.id, title: book.title, sourceFolder: folder } : null)
				: { candidates: [], warnings: [`${label}: its folder is missing, so its sessions are hidden here. Reconnect it from the manuscript target.`], held: [{ kind: "all" }] };
			books.push({ folder, label, active: false, work });
		}
		return books;
	}

	/** The plans Today and the author planner both read; see readVaultPlans. */
	collectVaultPlans(): Promise<VaultPlans> { return readVaultPlans(this); }

	/** Moves the manuscript target to a book, through Radial Timeline when it tracks that book. */
	async openBook(folder: string): Promise<void> {
		const target = this.getManuscriptTarget();
		const book = this.radialBookGoals.books().find((item) => item.folder === folder);
		if (target?.kind === "folder" || !book) { await this.setManuscriptTarget(createManuscriptTarget("folder", folder)); return; }
		await this.radialBookGoals.select(book.id);
		await this.setManuscriptTarget(target?.kind === "radial" ? target : createManuscriptTarget("radial"));
	}

	// One book's revision work, with a warning for each source that could not be
	// read and `held` naming that work, so progress does not count its absence as
	// finished. `radialBook` names the book's Radial Timeline profile: left out,
	// it is RT's active book; null, RT does not track the book, so its pending
	// edits cannot be read and are held.
	private async collectBookWork(scope: ActiveBookScopeInfo, radialBook?: RadialTimelineBookLike | null): Promise<RevisionWorkRead> {
		const candidates: WorkCandidate[] = [];
		const warnings: string[] = [];
		const held: HeldSource[] = [];
		const folder = scope.sourceFolder?.replace(/\/$/, "");
		if (!folder) return { candidates, warnings: ["Select an active book with a source folder to plan revisions."], held: [{ kind: "all" }] };
		const project = this.getRevisionPlan(JSON.stringify(["folder", folder])).project;
		if (project) candidates.push(...preparationWork(project));
		const eligible = this.manuscriptPathSet(scope);
		try {
			const pending = radialBook === null ? null : await collectPendingEdits(this.app, radialBook);
			if (!pending) held.push({ kind: "pending" });
			else if (pending.ok && pending.session.sourceFolder.replace(/\/$/, "") === folder) {
				candidates.push(...pendingWork(pending.session).filter((item) => eligible.has(item.path)));
			}
			else if (pending.ok) { warnings.push("Pending edits belong to a different active book. Refresh after selecting the intended book."); held.push({ kind: "pending" }); }
			else if (pending.reason !== "no_scenes_with_pending_edits" && !(project && pending.reason === "radial_timeline_missing")) { warnings.push(describeCollectFailure(pending.reason)); held.push({ kind: "pending" }); }
		} catch { warnings.push("Pending edits could not be loaded. Their absence is not a completed backlog."); held.push({ kind: "pending" }); }
		try {
			for (const summary of await this.listEditorialismsForActiveBook(scope.label)) {
				const document = await this.loadEditorialism(summary.filePath);
				if (document) {
					if (!document.book) { warnings.push(`“${document.title}” has no book attribution. Assign its book before adding it to a plan.`); held.push({ kind: "directive", path: summary.filePath }); continue; }
					candidates.push(...directiveWork(document, effortParamsFromSettings(this.getEffortSettings())));
				}
			}
		} catch { warnings.push("Some Editorialism files could not be loaded. Refresh before relying on the backlog."); held.push({ kind: "directive" }); }
		await this.reviewFilesRead;
		const packages = this.importEngine.externalReviews;
		// A synced pass can arrive before the matching registry entry.
		const moveConflict = packages?.list().some(pass => !pass.archived && pass.scenePaths.includes(null));
		if (packages && (!packages.loaded || packages.issues.length || moveConflict || this.registry.migrationEntries().some(({ batchId }) => {
			if (!this.registry.isSeparateReviewPass(batchId)) return false;
			const status = packages.status(batchId);
			return status !== "ready" && status !== "archived";
		}))) {
			held.push({ kind: "batch" }, { kind: "response" });
			warnings.push("Some reviews are unavailable. Their progress stays open until the files finish syncing.");
		}
		const activeBatches = this.getSweepRegistryEntries().filter((batch) => batch.status !== "cleaned" && batch.status !== "ended_early");
		const paths = new Set(activeBatches.flatMap((batch) => batch.importedNotePaths).filter((path) => eligible.has(path)));
		// Who sent each batch, to give a person's pass a response task.
		const senders = new Map<string, ReviewContributor>();
		for (const path of paths) {
			try {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) continue;
				const text = this.resolveOpenNoteText(path) ?? await this.app.vault.cachedRead(file);
				const session = this.registry.applyPersistedReviewState(this.reviewEngine.buildSession(path, text, null));
				for (const item of [...session.suggestions, ...session.memos]) {
					if (item.source.batchId && !senders.has(item.source.batchId) && isOutsideReview(item)) senders.set(item.source.batchId, item.contributor);
				}
				candidates.push(...batchWork(session).filter((item) => activeBatches.some((batch) => batch.batchId === item.locator)).map((item) => {
					const importedAt = activeBatches.find((batch) => batch.batchId === item.locator)?.importedAt;
					return { ...item, detail: `${item.detail}${importedAt ? ` · ${new Date(importedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}` };
				}));
			} catch { warnings.push(`Could not load review work in ${path}.`); held.push({ kind: "batch", path }); }
		}
		for (const batch of activeBatches) {
			const sender = senders.get(batch.batchId);
			if (sender?.kind !== "human") continue;
			candidates.push({
				kind: "response",
				path: RESPONSES_FOLDER,
				locator: batch.batchId,
				title: `Write your response to ${sender.displayName}`,
				detail: `Replies to their comments and reasons for changes you kept · ${new Date(batch.importedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })} pass`,
				complete: Boolean(batch.responseSavedAt),
				deferred: false,
				suggestedMinutes: 30,
			});
		}
		const deliveries = this.getEditorialDeliveries(folder);
		for (const candidate of candidates) {
			const delivery = deliveries.find((item) => candidate.kind === "directive" ? item.files.includes(candidate.path) : (candidate.kind === "batch" || candidate.kind === "response") && item.batchIds.includes(candidate.locator));
			if (!delivery) continue;
			candidate.deliveryId = delivery.id;
			candidate.due = delivery.due;
			// An Editorialism's detail already names its reviewer; show each part once.
			const parts = candidate.detail.split(" · ");
			const caption = candidate.kind === "directive" ? "Linked delivery · " + delivery.title : deliveryCaption(delivery);
			const added = [...caption.split(" · "), delivery.due ? `Due ${planDayLabel(delivery.due)}` : ""].filter((part) => part && !parts.includes(part));
			candidate.detail = [...parts, ...added].join(" · ");
		}
		return { candidates, warnings, held };
	}

	// Records the book's progress from a fresh read of its work: whatever was
	// open last time and is now finished or gone is done today. Work whose
	// source could not be read is held open. Both the planner and Today call
	// this, so progress moves whichever one the author opens.
	async recordRevisionProgress(book: string, work: RevisionWorkRead): Promise<void> {
		if (work.held.some((source) => source.kind === "all")) return;
		const plan = this.getRevisionPlan(book);
		const inputs = work.candidates.map((candidate) => ({
			key: sourceKey(candidate),
			kind: candidate.kind,
			state: candidate.inactive ? "inactive" as const : candidate.complete ? "complete" as const : "open" as const,
		}));
		const present = new Set(inputs.map((item) => item.key));
		const previouslyOpen = new Set(plan.progress?.open.map((item) => item.key));
		// A response is finished only once it is saved, so an unsaved one stays
		// open while its pass is still active, even after the pass leaves
		// Available work. A pass that was closed, or is gone from the registry,
		// can no longer take a response: its open response is set aside,
		// neither done nor remaining.
		const holdResponses = work.held.some(source => source.kind === "response");
		const registered = new Set<string>();
		for (const batch of this.getSweepRegistryEntries()) {
			const key = sourceKey({ kind: "response", path: RESPONSES_FOLDER, locator: batch.batchId });
			registered.add(key);
			if (!previouslyOpen.has(key) || present.has(key)) continue;
			if (batch.responseSavedAt) inputs.push({ key, kind: "response", state: "complete" });
			else if (batch.status === "cleaned" || batch.status === "ended_early") inputs.push({ key, kind: "response", state: "inactive" });
		}
		for (const item of plan.progress?.open ?? []) {
			if (!holdResponses && item.kind === "response" && !present.has(item.key) && !registered.has(item.key)) inputs.push({ key: item.key, kind: "response", state: "inactive" });
		}
		const progress = advancePlanProgress(plan.progress, inputs, localDate(new Date()), (item) => item.kind === "response" ? holdResponses || registered.has(item.key) : work.held.some((source) => {
			if (source.kind !== item.kind) return false;
			if (!("path" in source) || source.path === undefined) return true;
			const [, path] = JSON.parse(item.key) as [string, string];
			return path === source.path;
		}));
		if (JSON.stringify(progress) === JSON.stringify(plan.progress)) return;
		plan.progress = progress;
		await this.saveRevisionPlan(book, plan);
	}

	/** Current prose words of each engagement document that has a word limit. */
	async materialWordCounts(project: EditorialProject | undefined): Promise<Record<string, number>> {
		const counts: Record<string, number> = {};
		for (const material of project?.materials ?? []) {
			if (!material.wordLimit || !material.source) continue;
			const file = this.app.vault.getAbstractFileByPath(material.source);
			if (!(file instanceof TFile)) continue;
			counts[material.id] = countProseWords(this.resolveOpenNoteText(file.path) ?? await this.app.vault.cachedRead(file));
		}
		return counts;
	}

	async openRevisionWork(candidate: WorkCandidate): Promise<void> {
		if (candidate.kind === "response") {
			await this.openEditorResponse(candidate.locator);
			return;
		}
		if (candidate.kind === "batch") {
			await this.startOrResumeReviewForNote(candidate.path);
			const suggestion = this.store.getSession()?.suggestions.find((item) => item.source.batchId === candidate.locator && !["accepted", "rejected", "rewritten"].includes(item.status));
			if (suggestion) this.store.selectSuggestion(suggestion.id);
			return;
		}
		// Open the exact instruction in its source. Pending sessions can contain
		// several lines, so starting their aggregate sweep would broaden this task.
		const file = this.app.vault.getAbstractFileByPath(candidate.path);
		if (!(file instanceof TFile)) { new Notice("This source is no longer available. Refresh and relink the task."); return; }
		await this.app.workspace.openLinkText(file.path, "", false, candidate.line === undefined ? undefined : { eState: { line: candidate.line } });
	}

	async openPendingEditsPanel(): Promise<void> {
		await this.openEditorialistPanel(PENDING_EDITS_PANEL_VIEW_TYPE);
	}

	// Make an Ed panel visible WITHOUT changing its current mode. Launching a
	// pending-edits sweep uses this so it doesn't yank the Pending (or
	// Editorialism) panel back to Review — the toolbar drives the sweep, so the
	// side-panel mode is the author's to keep.
	async ensureEditorialistPanelOpen(): Promise<void> {
		const existing = [REVIEW_PANEL_VIEW_TYPE, PENDING_EDITS_PANEL_VIEW_TYPE, EDITORIALISM_PANEL_VIEW_TYPE, REVISION_PLAN_VIEW_TYPE, AUTHOR_PLAN_VIEW_TYPE]
			.flatMap((type) => this.app.workspace.getLeavesOfType(type))
			.find((leaf) => this.isDockedLeaf(leaf));
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		await this.openReviewPanel();
	}

	// The swatch mode switcher: a small menu of the panel modes, the
	// current one checked. Direct selection (no blind cycling) and it swaps the
	// single Ed leaf in place. In a main-area tab or a pop-out window it changes
	// that tab and leaves the sidebar alone. Each mode also has its own command.
	showPanelModeMenu(event: MouseEvent, currentViewType: string): void {
		const button = event.currentTarget as Node | null;
		const ownTab = this.app.workspace.getLeavesOfType(currentViewType)
			.find((leaf) => leaf.view.containerEl.contains(button) && !this.isDockedLeaf(leaf));
		// Daily, then the working views a session opens into, then planning.
		const groups: Array<Array<{ type: string; label: string }>> = [
			[{ type: TODAY_VIEW_TYPE, label: t("panel.today") }],
			[
				{ type: REVIEW_PANEL_VIEW_TYPE, label: t("panel.review") },
				{ type: PENDING_EDITS_PANEL_VIEW_TYPE, label: t("panel.pendingEdits") },
				{ type: EDITORIALISM_PANEL_VIEW_TYPE, label: t("panel.editorialisms") },
			],
			[
				{ type: REVISION_PLAN_VIEW_TYPE, label: t("panel.editorEngagement") },
				{ type: AUTHOR_PLAN_VIEW_TYPE, label: t("panel.authorPlanner") },
			],
		];
		const menu = new Menu();
		for (const [index, modes] of groups.entries()) {
			if (index > 0) menu.addSeparator();
			for (const mode of modes) menu.addItem((item) => {
				item
					.setTitle(mode.label)
					.setIcon(EDITORIALIST_ICON_ID)
					.setChecked(mode.type === currentViewType)
					.onClick(() => {
						if (mode.type === currentViewType) return;
						if (ownTab) void ownTab.setViewState({ type: mode.type, active: true });
						else void this.openEditorialistPanel(mode.type);
					});
			});
		}
		menu.showAtMouseEvent(event);
	}

	// True when pasted launcher text carries a Format B editorialism file, so the
	// modal can offer the "Save editorialism file" action.
	detectEditorialismInText(rawText: string): boolean {
		return extractEditorialismFileFromText(rawText) !== null;
	}

	/** Local, versioned handoff. Writing Studio remains usable without this plugin. */
	// A note the pass no longer has anything in doesn't stop the rest from reaching Writing Studio.
	studioWordFolder(batchId: string, { scenes, emptyNotes }: { scenes: readonly { notePath: string; title: string }[]; emptyNotes?: readonly string[] }): string | undefined {
		const entry = this.getSweepRegistryEntry(batchId);
		if (!entry || entry.status === "cleaned") return;
		return wordFolder(this.getActiveBookScopeInfo().sourceFolder, entry.importedNotePaths.filter((path) => !emptyNotes?.includes(path)), scenes,
			path => this.isManuscriptTargetPath(path));
	}

	readonly writingStudioV1 = {
		replyToWord: async (folder: string, batch: string, key: string) => {
			await this.refreshActiveBookScope();
			const active = () => folder && this.getActiveBookScopeInfo().sourceFolder?.replace(/\/$/, "") === folder.replace(/\/$/, "");
			const response = active() ? await this.collectEditorResponse(batch) : null;
			const items = response?.scenes.flatMap(scene => scene.items).filter(item => item.key === key && item.kind === "comment");
			if (!active() || !response || items?.length !== 1 || !this.studioWordFolder(batch, response)) throw new Error("Choose the matching book and check the original Word review in Editorialist.");
			new EditorResponseModal(this.app, this, batch, response, key).open();
		},
		...createStudioBridge({
			previewWord: file => this.openEditorialistModal(file),
			refresh: () => this.refreshActiveBookScope(),
			scope: () => this.getActiveBookScopeInfo(),
			paths: () => new Set(this.getManuscriptFiles().map(file => file.path)),
			sceneId: path => this.registry.getSceneIdForNotePath(path),
			// The import saves the directory; a send that stops before it discards
			// the contributors this inspection added.
			// Each undo is saved at once: an earlier save may have written the
			// tentative contributor, and a restart would otherwise bring it back.
			inspect: async raw => {
				try {
					const { value: batch, discard, keep } = await this.reviewerDirectory.tentatively(() => this.importEngine.inspectBatch(raw));
					return { batch, keep, discard: async () => { discard(); await this.persistContributorProfilesIfNeeded(); } };
				} catch (error) {
					// tentatively() has already undone the inspection's changes.
					await this.persistContributorProfilesIfNeeded();
					throw error;
				}
			},
			importBatch: (batch, onWritten) => this.batchProcessor.importReviewBatch(batch, false, undefined, onWritten),
			save: agenda => this.editorialismService.saveEditorialismFile(agenda, async () => false),
			attribute: async (author, role) => {
				this.reviewerDirectory.resolveContributor({ rawName: author, rawType: role ?? "author" });
				await this.persistContributorProfilesIfNeeded();
			},
			redraw: () => this.refreshReviewPanel(),
			load: path => this.loadEditorialism(path),
			candidates: () => this.app.vault.getMarkdownFiles().filter(file =>
				file.path.startsWith("Editorialist/") || this.app.metadataCache.getFileCache(file)?.frontmatter?.type === "editorialism"
			).map(file => file.path),
			decision: (path, batch, id) => this.registry.getStudioDecision(path, batch, id),
			batchStatus: batch => this.getSweepRegistryEntry(batch)?.status,
			suggestions: async path => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) return [];
				const text = this.resolveOpenNoteText(path) ?? await this.app.vault.cachedRead(file);
				return this.registry.applyPersistedReviewState(this.reviewEngine.buildSession(path, text, null)).suggestions;
			},
			openDirective: (path, line) => this.openEditorialismItem(path, String(line)),
			openEdit: async (path, id) => {
				if (!this.isManuscriptTargetPath(path)) throw new Error("Select the matching book in Editorialist.");
				await this.openReviewSuggestion(path, id, "studio");
			},
		}),
	};

	// True when the editorialism in pasted text is already saved and unchanged,
	// so the launcher can show that part of a two-part paste as done.
	async isEditorialismSavedFromText(rawText: string): Promise<boolean> {
		const extracted = extractEditorialismFileFromText(rawText);
		return extracted ? this.editorialismService.isEditorialismFileSaved(extracted) : false;
	}

	// Extract the Format B editorialism file from pasted text, write it to
	// Editorialist/<Book>/<Title>.md, open the Editorialisms panel, and reveal
	// the new file. Returns true when a file was saved.
	async saveEditorialismFromText(rawText: string): Promise<boolean> {
		const extracted = extractEditorialismFileFromText(rawText);
		if (!extracted) {
			new Notice("No editorialism file found in the pasted text.");
			return false;
		}
		const result = await this.editorialismService.saveEditorialismFile(extracted, async (details) => {
			const choice = await openEditorialistChoiceModal(this.app, {
				title: "Update existing editorialism?",
				description: "This Editorialism file already exists. Review the changes before updating. Unchanged items keep their progress and anchors.",
				details,
				choices: [{ label: "Cancel", value: "cancel" }, { label: "Update file", value: "update", cta: true }],
			});
			return choice === "update";
		});
		if (result.cancelled) return false;
		if (result.keptApart) {
			new Notice(`A different reviewer's “${extracted.title}” already exists — saved this one beside it.`);
		}
		// The agenda's reviewer joins the contributor directory like a batch
		// reviewer would, so a developmental editor whose work arrives as a
		// checklist still has a profile. Directives carry no accept/reject, so
		// nothing here touches stats — identity only.
		if (extracted.reviewer) {
			this.reviewerDirectory.resolveContributor({
				rawName: extracted.reviewer,
				rawType: extracted.reviewerType ?? undefined,
			});
			await this.persistContributorProfilesIfNeeded();
		}
		new Notice(
			`${result.unchanged ? "Already imported" : result.created ? "Saved" : "Updated"} editorialism “${extracted.title}” at ${result.filePath}.`,
		);
		await this.openEditorialismPanel();
		const file = this.app.vault.getAbstractFileByPath(result.filePath);
		if (file instanceof TFile) {
			this.refreshReviewPanel();
		}
		return true;
	}

	async listEditorialismsForActiveBook(bookLabel: string | null): Promise<
		Awaited<ReturnType<EditorialismService["listForBook"]>>
	> {
		return this.editorialismService.listForBook(bookLabel, effortParamsFromSettings(this.getEffortSettings()));
	}

	async loadEditorialism(filePath: string): Promise<
		Awaited<ReturnType<EditorialismService["load"]>>
	> {
		return this.editorialismService.load(filePath);
	}

	async setEditorialismActive(filePath: string, active: boolean): Promise<void> {
		await this.editorialismService.setActive(filePath, active);
	}

	async setEditorialismItemStatus(
		filePath: string,
		lineIndex: number,
		nextStatus: Parameters<EditorialismService["setItemStatus"]>[2],
	): Promise<void> {
		await this.editorialismService.setItemStatus(filePath, lineIndex, nextStatus);
	}

	// Asks for (or edits) the author's answer to a decision directive and writes
	// it to the editorialism file. Cancel leaves the file untouched; an empty
	// answer clears a recorded decision.
	async promptEditorialismItemDecision(filePath: string, item: EditorialismItem): Promise<boolean> {
		const answer = await new DirectiveTextModal(this.app, displayDirectiveText(item.text), item.decision ?? "", DECISION_COPY).present();
		if (answer === null) {
			return false;
		}
		await this.editorialismService.setItemDecision(filePath, item.lineIndex, answer.trim() || null);
		this.refreshEditorialismPanel();
		return true;
	}

	// Asks for (or edits) the author's question about a directive. Saving marks
	// the directive a Question; cancel leaves the file untouched.
	async promptEditorialismItemQuestion(filePath: string, item: EditorialismItem): Promise<boolean> {
		const question = await new DirectiveTextModal(this.app, displayDirectiveText(item.text), item.question ?? "", QUESTION_COPY).present();
		if (question === null) {
			return false;
		}
		await this.editorialismService.setItemQuestion(filePath, item.lineIndex, question.trim() || null);
		this.refreshEditorialismPanel();
		return true;
	}

	// Directives from the active book's editorialisms that bear on a scene, for
	// the review panel's in-sweep card.
	//
	// The CALLER supplies the scene context rather than this method reading the
	// active note itself. The panel caches the result against the context it
	// asked for, and if this method resolved its own context the two could
	// disagree — load scene 26's directives, file them under scene 29 — which is
	// exactly how the card went stale when the author moved between scenes.
	async collectSceneDirectivesForContext(context: SceneRelevanceContext): Promise<SceneDirective[]> {
		const summaries = await this.editorialismService.listForBook(
			this.registry.getActiveBookScopeInfo().label,
		);
		const loaded: Editorialism[] = [];
		for (const summary of summaries) {
			const editorialism = await this.editorialismService.load(summary.filePath);
			if (editorialism && isEditorialismActive(editorialism)) {
				loaded.push(editorialism);
			}
		}
		return collectSceneDirectives(loaded, context);
	}

	refreshEditorialismPanel(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(EDITORIALISM_PANEL_VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof EditorialismPanel) {
				void view.refresh();
			}
		}
	}

	// Opens Editorialist's settings, on the given tab when one is named.
	openSettings(tab?: SettingsTabId): void {
		if (tab) this.settingTab?.selectTab(tab);
		const appWithSettings = this.app as AppWithSettings;

		appWithSettings.setting?.open();
		appWithSettings.setting?.openTabById?.(this.manifest.id);
	}

	private closeSettingsModal(): void {
		const appWithSettings = this.app as AppWithSettings;
		appWithSettings.setting?.close?.();
	}

	// Bridges the guided-sweep workflow to the per-scene polish counter
	// (Editorialist.revision in scene frontmatter — see
	// incrementSceneEditorialRevision for the full intent and gates).
	async recordCompletedSceneRevision(
		notePath: string,
		batchId: string,
	): Promise<{ from: number; to: number } | null> {
		if (this.registry.isSeparateReviewPass(batchId)) return null;
		// Gate 3: only bump when the user has actually closed all suggestions
		// for this scene. Abandoning mid-review must not advance the counter.
		const session = this.getReviewSession();
		if (session?.notePath === notePath && !this.isSweepComplete(session.suggestions)) {
			return null;
		}

		return this.registry.incrementSceneEditorialRevision(notePath, batchId);
	}

	getCutFolderOverride(): string {
		return this.registry.getCutFolderOverride();
	}

	async setCutFolderOverride(value: string): Promise<void> {
		this.registry.setCutFolderOverride(value);
		await this.savePluginData();
	}

	private manuscriptPathSet(scope = this.getActiveBookScopeInfo()): Set<string> {
		return new Set(this.getManuscriptFiles(scope).map((file) => file.path));
	}

	getManuscriptFiles(scope = this.getActiveBookScopeInfo()): TFile[] {
		const cutFolder = this.getCutFolderOverride();
		return this.app.vault.getMarkdownFiles().filter((file) => isSceneNoteForScope(this.app, file, scope, cutFolder));
	}

	isManuscriptTargetPath(path: string): boolean {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile && isSceneNoteForScope(this.app, file, this.getActiveBookScopeInfo(), this.getCutFolderOverride());
	}

	getManuscriptAssociations(): { path: string; name: string; missing: boolean }[] { return this.reconnection.folders(); }
	getRadialBookChoices(): RadialBookChoice[] {
		const profiles = this.getReviewerProfiles();
		return radialBookChoices(this.radialBookGoals.books(), this.radialBookGoals.activeBookId(), (folder) => {
			const project = this.getRevisionPlan(folderPlanKey(folder)).project;
			return project ? { title: project.title, editor: projectEditor(project, profiles).name } : null;
		});
	}
	openManuscriptReconnection(onSaved?: () => void): void { new ManuscriptReconnectModal(this, onSaved).open(); }
	// The review state tied to the saved data: cleared when that data is replaced or moved.
	private clearReviewState(): void {
		this.store.clearSession();
		this.store.setAppliedReview(null);
		this.store.setGuidedSweep(null);
		this.store.setCompletedSweep(null);
		this.clearActiveHighlights();
	}

	getManuscriptTarget(): ManuscriptTarget | undefined { return this.registry.getManuscriptTarget(); }

	openManuscriptTargetSelector(onSaved?: () => void): void { new ManuscriptTargetModal(this, onSaved).open(); }

	async setManuscriptTarget(target: ManuscriptTarget): Promise<void> {
		const previous = this.registry.getManuscriptTarget();
		const normalized = normalizeManuscriptTarget(target);
		this.registry.setManuscriptTarget(normalized);
		try { await this.savePluginData(); }
		catch (error) { this.registry.restoreManuscriptTarget(previous); throw error; }
		await this.followManuscriptScope();
	}

	// Radial Timeline's book as Editorialist last followed it; see watchRadialBook.
	private radialBookFollowed: string | null = null;

	// Radial Timeline announces no book change, so a book picked on its timeline
	// left every panel on the old one until a pane change made Today look again,
	// and Today showed the other book's edits. A cheap check of its active book
	// follows the change wherever it was made.
	private watchRadialBook(): void {
		this.radialBookFollowed = this.radialBookGoals.activeBookId();
		this.registerInterval(window.setInterval(() => {
			const id = this.radialBookGoals.activeBookId();
			if (id === this.radialBookFollowed) return;
			this.radialBookFollowed = id;
			if (this.getManuscriptTarget()?.kind !== "radial") {
				// Pending edits follows the active book even when the manuscript stays pinned.
				this.refreshPendingEditsPanels();
				return;
			}
			void this.followManuscriptScope().catch((error: unknown) => console.error("Editorialist: could not follow the Radial Timeline book", error));
		}, 1500));
	}

	/** The book in scope changed: read it again and bring every panel to it. */
	private async followManuscriptScope(): Promise<void> {
		this.radialBookFollowed = this.radialBookGoals.activeBookId();
		await this.registry.syncOperationalMetadata();
		void this.pendingEdits.refreshPendingEditsSummary({ force: true });
		const eligible = this.manuscriptPathSet();
		if (this.store.getSession() && !eligible.has(this.store.getSession()!.notePath)) {
			this.store.clearSession();
			this.store.setAppliedReview(null);
			this.clearActiveHighlights();
		}
		if (this.getGuidedSweep()?.notePaths.some((path) => !eligible.has(path))) this.store.setGuidedSweep(null);
		if (this.store.getCompletedSweep()?.notePaths.some((path) => !eligible.has(path))) this.store.setCompletedSweep(null);
		this.syncActiveEditorDecorations();
		this.refreshReviewPanel();
		this.refreshEditorialismPanel();
		this.refreshPendingEditsPanels();
		await this.refreshPlanViews();
	}

	private refreshPendingEditsPanels(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(PENDING_EDITS_PANEL_VIEW_TYPE)) {
			if (leaf.view instanceof PendingEditsPanel) void leaf.view.refresh();
		}
	}

	getBookFolderOverride(): string {
		return this.registry.getBookFolderOverride();
	}

	// Persist the new manuscript-folder override, then re-resolve the active-book
	// scope and rebuild the inventory so the change to what counts as "in the
	// book" takes effect immediately (registry, panel, and import routing).
	async setBookFolderOverride(value: string): Promise<void> {
		this.registry.setBookFolderOverride(value);
		await this.setManuscriptTarget(createManuscriptTarget(value.trim() ? "folder" : "none", value));
	}

	// Shared author-query insertion flow behind all three entry points (command,
	// editor right-click, panel button). Prompts for the question, then writes a
	// `%%query: …%%` marker into the scene editor at the cursor — or after the
	// selection, never replacing it — so the next review picks it up. Falls back
	// to the clipboard when no scene editor is in view (e.g. the panel is focused
	// with no manuscript open).
	async insertAuthorQuery(target?: MarkdownView): Promise<void> {
		// The right-click menu passes the editor that was clicked. From the
		// command palette, resolve the target editor BEFORE the modal opens —
		// once it is open the modal leaf is active, so getSceneEditorView would
		// no longer see the scene. getSceneEditorView still recovers the review
		// session's note when focus is on the panel.
		const view = target ?? this.cutFiles.getSceneEditorView();
		const question = await new AuthorQueryModal(this.app).present();
		if (!question) {
			return;
		}

		const marker = formatAuthorQueryMarker(question);
		const editor = view?.editor;
		if (editor) {
			// Insert at the cursor, or immediately after the selection — never
			// replace selected prose, which would delete the passage the author is
			// asking about.
			editor.replaceRange(marker, editor.getCursor("to"));
			editor.focus();
			return;
		}

		await this.copyTextToClipboard(
			marker,
			"Author query copied — paste it into the scene.",
			"Could not copy the author query.",
		);
	}

	// Mark an answered query resolved: persist the decision and strip the
	// matching %%query:…%% (or legacy %%ai:…%%) marker from the scene note so it
	// is not re-asked on the next export/review.
	async resolveAuthorQuery(id: string): Promise<void> {
		await this.applyAuthorQueryDecision(id, "resolved");
	}

	// The editor's pass the author is answering: the batch under review, or
	// else the most recent pass from a person whose review blocks are still in
	// the scenes. An AI's pass gets no response; nobody reads it.
	async findRespondableBatchId(): Promise<string | null> {
		const current = this.getGuidedSweep()?.batchId ?? this.getCurrentBatchId();
		const candidates = this.getSweepRegistryEntries()
			.filter((entry) => entry.status !== "cleaned")
			.sort((a, b) => (b.batchId === current ? 1 : 0) - (a.batchId === current ? 1 : 0) || b.importedAt - a.importedAt);
		for (const entry of candidates) {
			const response = await this.collectEditorResponse(entry.batchId);
			if (response) return entry.batchId;
		}
		return null;
	}

	// Who to answer for a batch, read from the review session on screen. Null
	// for the author's own pass and when the session holds nothing from it.
	private getBatchResponder(batchId: string): ReviewContributor | null {
		const session = this.store.getSession();
		return batchResponder([...(session?.suggestions ?? []), ...(session?.memos ?? [])], batchId);
	}

	// One batch's scenes as they are now, with who made the batch. Null when
	// the batch is gone from the scenes. Notes `canOpen` refuses are skipped. A
	// response needs them all: Word's changes are matched in order, so without a
	// scene, "Stet." can land on the same change in another one.
	private async collectBatchScenes(batchId: string, canOpen: (file: TFile) => boolean = () => true): Promise<{ entry: ReviewSweepRegistryEntry; scenes: EditorResponseSceneInput[]; reviewer: ReviewContributor | null } | null> {
		const entry = this.getSweepRegistryEntry(batchId);
		if (!entry || entry.status === "cleaned") return null;
		const paths = [...entry.sceneOrder.filter((path) => entry.importedNotePaths.includes(path)), ...entry.importedNotePaths.filter((path) => !entry.sceneOrder.includes(path))];
		const scenes: EditorResponseSceneInput[] = [];
		let reviewer: ReviewContributor | null = null;
		for (const path of paths) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile) || !canOpen(file)) continue;
			const text = this.resolveOpenNoteText(path) ?? await this.app.vault.cachedRead(file);
			const session = this.registry.applyPersistedReviewState(this.reviewEngine.buildSession(path, text, null));
			reviewer ??= [...session.suggestions, ...session.memos].find((item) => item.source.batchId === batchId)?.contributor ?? null;
			scenes.push({ notePath: path, sceneId: this.registry.getSceneIdForNotePath(path) ?? undefined, title: this.getNoteDisplayLabel(path), suggestions: session.suggestions, memos: session.memos });
		}
		// The pass records scenes in the order the import grouped them, which
		// puts a scene holding only a comment after the rest. The response is
		// read like the book, so it follows the story order the panel lists.
		scenes.sort((left, right) => compareSceneTitles(left.title, right.title));
		return { entry, scenes, reviewer };
	}

	// The response to one batch, read from its scenes as they are now and the
	// replies saved so far. Null when the batch is gone from the scenes or was
	// made by an AI.
	async collectEditorResponse(batchId: string): Promise<EditorResponse | null> {
		const batch = await this.collectBatchScenes(batchId);
		if (!batch?.reviewer || batch.reviewer.kind !== "human") return null;
		const replies = this.registry.getEditorReplies();
		const response = composeEditorResponse({
			batchId,
			reviewer: batch.reviewer.displayName,
			bookLabel: batch.entry.activeBookLabel,
			date: new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
			scenes: batch.scenes,
			replies,
		});
		const { unlinked } = wordAnswers({ batchId, scenes: batch.scenes, replies });
		if (unlinked) response.unlinkedReplies = unlinked;
		response.emptyNotes = batch.scenes
			.filter(({ suggestions, memos }) => ![...suggestions, ...memos].some((item) => item.source.batchId === batchId))
			.map((scene) => scene.notePath);
		return response;
	}

	async openEditorResponse(batchId?: string, focusKey?: string): Promise<void> {
		const id = batchId ?? await this.findRespondableBatchId();
		const response = id ? await this.collectEditorResponse(id) : null;
		if (!id || !response) {
			new Notice("There is no editor's pass to respond to. A response is made from an editor's changes while they are still in your scenes.");
			return;
		}
		if (response.unlinkedReplies) {
			new Notice("Some saved replies have no matching comment here. They remain saved and will be omitted from both exports.");
		}
		new EditorResponseModal(this.app, this, id, response, focusKey).open();
	}

	saveEditorReply(key: string, text: string): void {
		this.registry.setEditorReply(key, text);
		void this.savePluginData();
	}

	getEditorReply(key: string): string {
		return this.registry.getEditorReplies()[key] ?? "";
	}

	getAuthorName(): string {
		return this.registry.getSettings().authorName ?? "";
	}

	async setAuthorName(name: string): Promise<void> {
		this.registry.setAuthorName(name);
		await this.savePluginData();
	}

	// The editor's Word file a batch came from, when it was kept at import.
	getBatchWordSource(batchId: string): { path: string; editor: string; digest?: string } | null {
		return this.getSweepRegistryEntry(batchId)?.wordSource ?? null;
	}

	// Keeps a copy of the editor's Word file in Editorialist/Word files and
	// records it on the batch. A different file of the same name gets a number.
	async keepWordFile(batchId: string, fileName: string, editor: string, bytes: Uint8Array): Promise<void> {
		const folder = WORD_FILES_FOLDER;
		if (!(await this.ensureVaultFolder(folder))) throw new Error(`A file is in the way of the ${folder} folder; move or rename it.`);
		const dot = fileName.toLowerCase().endsWith(".docx") ? fileName.length - 5 : fileName.length;
		const stem = fileName.slice(0, dot).replace(/[\\/:*?"<>|#^[\]]/g, "-").trim() || "Editor's file";
		let path = normalizePath(`${folder}/${stem}.docx`);
		for (let copy = 2; ; copy++) {
			const existing = this.app.vault.getAbstractFileByPath(path);
			if (!existing) {
				await this.app.vault.createBinary(path, new Uint8Array(bytes).buffer);
				break;
			}
			if (existing instanceof TFile && sameBytes(new Uint8Array(await this.app.vault.readBinary(existing)), bytes)) break;
			path = normalizePath(`${folder}/${stem} ${copy}.docx`);
		}
		await this.registry.updateSweepRegistry(batchId, { wordSource: { path, editor, digest: await wordDigest(bytes) } });
	}

	private async ensureVaultFolder(folder: string): Promise<boolean> {
		const blocked = await ensureVaultFolderPath(this.app, folder, { stopAtFile: true });
		if (blocked !== null) {
			new Notice(`A file named “${blocked}” is in the way of the ${folder} folder.`);
			return false;
		}
		return true;
	}

	// Writes a new file and returns its path. A file already of that name, which
	// the author may have edited since, is never replaced: the new one is
	// numbered instead ("… 2.docx").
	private async writeNewVaultBinary(folder: string, name: string, bytes: Uint8Array): Promise<string> {
		const stem = name.replace(/[\\/:*?"<>|#^[\]]/g, "-");
		let path = normalizePath(`${folder}/${stem}.docx`);
		for (let copy = 2; this.app.vault.getAbstractFileByPath(path); copy++) path = normalizePath(`${folder}/${stem} ${copy}.docx`);
		// A copy, so the vault gets a plain ArrayBuffer of exactly these bytes.
		await this.app.vault.createBinary(path, new Uint8Array(bytes).buffer);
		return path;
	}

	// A saved response finishes the pass's response task in planning; Today and
	// the planner follow.
	private async recordResponseSaved(batchId: string): Promise<void> {
		await this.registry.updateSweepRegistry(batchId, { responseSavedAt: Date.now() });
		await this.refreshPlanViews();
	}

	// Writes the response as a Word file in Editorialist/Responses and returns
	// its path.
	async saveEditorResponseFile(batchId: string): Promise<string | null> {
		const response = await this.collectEditorResponse(batchId);
		if (!response) {
			new Notice("This editor's changes are no longer in your scenes, so the response cannot be made.");
			return null;
		}
		if (!(await this.ensureVaultFolder(RESPONSES_FOLDER))) return null;
		const path = await this.writeNewVaultBinary(RESPONSES_FOLDER, `Response to ${response.reviewer} ${localDate(new Date())}`, writeDocx(editorResponseParagraphs(response)));
		await this.recordResponseSaved(batchId);
		return path;
	}

	// Writes the author's replies into a copy of the editor's own Word file, in
	// Editorialist/Responses. Returns the copy's path and how many answers
	// found their place in it, or null with a notice when it cannot be made.
	async saveRepliesInWordFile(batchId: string): Promise<{ path: string; placed: number; expected: number } | null> {
		const source = this.getBatchWordSource(batchId);
		const batch = await this.collectBatchScenes(batchId);
		const authorName = this.getAuthorName();
		if (!source || !batch) {
			new Notice("This editor's changes are no longer in your scenes, so the reply cannot be made.");
			return null;
		}
		const file = this.app.vault.getAbstractFileByPath(source.path);
		if (!(file instanceof TFile)) {
			new Notice(`The editor's Word file is no longer at ${source.path}, so the reply cannot be written into it.`);
			return null;
		}
		if (!authorName) {
			new Notice("Add your name first. Word shows it on each of your comments.");
			return null;
		}
		// A scene that was cut has no feedback here, but Word still has its changes.
		// Naming it keeps another scene's answers off them.
		const { importedNotePaths, sceneOrder } = batch.entry;
		const withoutFeedback = sceneOrder
			.filter((path) => !importedNotePaths.includes(path) && this.app.vault.getAbstractFileByPath(path) instanceof TFile)
			.map((path): EditorResponseSceneInput => ({ notePath: path, sceneId: this.registry.getSceneIdForNotePath(path) ?? undefined, title: "", suggestions: [], memos: [] }));
		const answers = wordAnswers({
			batchId, scenes: [...batch.scenes, ...withoutFeedback], replies: this.registry.getEditorReplies(),
		});
		if (answers.expected === 0) {
			new Notice("Nothing to write yet. Reply to a comment, or reject a change, first.");
			return null;
		}
		let result: Awaited<ReturnType<typeof writeWordReplies>>;
		try {
			result = await writeWordReplies(new Uint8Array(await this.app.vault.readBinary(file)), {
				editor: source.editor, expectedDigest: source.digest,
				author: { name: authorName, initials: initialsOf(authorName) },
				date: new Date(),
				replyFor: answers.answerFor,
			});
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Could not write into the editor's Word file.");
			return null;
		}
		if (result.placed === 0 || result.placed > answers.expected) {
			new Notice("No replies could be placed safely. Check the original comments and the saved Word file.");
			return null;
		}
		if (!(await this.ensureVaultFolder(RESPONSES_FOLDER))) return null;
		const path = await this.writeNewVaultBinary(RESPONSES_FOLDER, `${file.basename} with replies ${localDate(new Date())}`, result.bytes);
		await this.recordResponseSaved(batchId);
		return { path, placed: result.placed, expected: answers.expected };
	}

	// Dismiss a query: persist the decision but leave the note untouched — the
	// author chose not to act, and the marker stays for a later pass.
	async dismissAuthorQuery(id: string): Promise<void> {
		await this.applyAuthorQueryDecision(id, "dismissed");
	}

	private async applyAuthorQueryDecision(id: string, status: "resolved" | "dismissed"): Promise<void> {
		const session = this.getReviewSession();
		const memo = session?.memos.find((entry) => entry.id === id && entry.kind === "query");
		if (!session || !memo || !memo.question) {
			return;
		}
		const isServing = () => this.isReviewServing(memo.source, session.notePath);
		if (!isServing() || (status === "resolved" && !(await this.stripAuthorQueryMarker(session.notePath, memo.question, isServing)))) {
			new Notice("This question can't be resolved or dismissed now, because the scene's feedback is hidden.");
			return;
		}

		await this.registry.persistAuthorQueryDecision(session.notePath, memo.question, status);
		this.store.updateMemoStatus(id, status);
	}

	/** False when the question stopped belonging to the note before the write. Nothing is written then. */
	private async stripAuthorQueryMarker(notePath: string, question: string, isServing: () => boolean): Promise<boolean> {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		if (!(file instanceof TFile)) {
			return true;
		}
		// Warn only when the scene actually holds a marker we failed to match — a
		// reviewer can raise a QUERY the author never asked for, and there is
		// nothing to strip for one of those. Warning on that case told authors to
		// go delete a marker that had never existed, which read as the resolve
		// having failed when it had not.
		const outcome = await this.applyAuthorQueryMarkerStrip(file, question, isServing);
		if (outcome === "unmatched") {
			new Notice(
				"Query resolved, but its `%%query:…%%` marker was not found in the scene (the review may have reworded the question). Remove the marker manually so it is not re-asked.",
			);
		}
		return outcome !== "not_serving";
	}

	// Split out so the outcome crosses an annotated boundary: TypeScript narrows a
	// local to its initializer because it cannot see the vault.process callback
	// assign to it, which makes the comparison above look impossible.
	private async applyAuthorQueryMarkerStrip(
		file: TFile,
		question: string,
		isServing: () => boolean,
	): Promise<AuthorQueryStripOutcome | "not_serving"> {
		let outcome: AuthorQueryStripOutcome | "not_serving" = "no_marker_present";
		await saveOpenEditors(this.app, file.path);
		await this.app.vault.process(file, (text) => {
			if (!isServing()) {
				outcome = "not_serving";
				return text;
			}
			const result = stripAuthorQueryMarkerFromText(text, question);
			outcome = result.outcome;
			return result.text;
		});
		return outcome;
	}

	private reviewStateMachineInstance: ReviewStateMachine | null = null;

	private getReviewStateMachine(): ReviewStateMachine {
		if (!this.reviewStateMachineInstance) {
			this.reviewStateMachineInstance = new ReviewStateMachine(this.createReviewStateMachineHost());
		}
		return this.reviewStateMachineInstance;
	}

	private createReviewStateMachineHost(): ReviewStateMachineHost {
		return {
			store: {
				getSession: () => this.store.getSession(),
				getCompletedSweep: () => this.store.getCompletedSweep(),
				selectSuggestion: (suggestionId) => this.store.selectSuggestion(suggestionId),
				updateSuggestionStatus: (suggestionId, status) =>
					this.store.updateSuggestionStatus(suggestionId, status),
				setCompletedSweep: (value) => this.store.setCompletedSweep(value),
				setGuidedSweep: (value) => this.store.setGuidedSweep(value),
			},
			getSelectedSuggestionId: () => this.store.getState().selectedSuggestionId,
			getGuidedSweep: () => this.getGuidedSweep(),
			registry: {
				captureReviewDecisionRollback: (notePath, suggestion) =>
					this.registry.captureReviewDecisionRollback(notePath, suggestion),
				persistReviewDecision: (notePath, suggestion, status, options) =>
					this.registry.persistReviewDecision(notePath, suggestion, status, options),
				clearPersistedReviewDecision: (notePath, suggestion, options) =>
					this.registry.clearPersistedReviewDecision(notePath, suggestion, options),
				syncReviewerSignalsForSession: (session, options) =>
					this.registry.syncReviewerSignalsForSession(session as ReviewSession | null, options),
				syncSceneInventoryForSession: (session) =>
					this.registry.syncSceneInventoryForSession(session as ReviewSession | null),
			},
			getReviewNoteContext: () => this.getReviewNoteContext(),
			getActiveEditorView: () => this.getActiveEditorView(),
			focusReviewLeaf: (view) => this.focusReviewLeaf(view as MarkdownView),
			executeEditorUndo: () => runEditorUndo(this.app.workspace.getActiveViewOfType(MarkdownView)),
			notify: (message) => {
				new Notice(message);
			},
			canAcceptSuggestion: (suggestionId) => this.canAcceptSuggestion(suggestionId),
			canRejectSuggestion: (suggestionId) => this.canRejectSuggestion(suggestionId),
			canDeferSuggestion: (suggestionId) => this.canDeferSuggestion(suggestionId),
			canMarkSuggestionRewritten: (suggestionId) => this.canMarkSuggestionRewritten(suggestionId),
			hasReviewSessionContext: () => this.hasReviewSessionContext(),
			getReviewSession: () => this.getReviewSession(),
			getSuggestionById: (suggestionId) => this.getSuggestionById(suggestionId),
			getCurrentSessionTrackingContext: () => this.getCurrentSessionTrackingContext(),
			getPanelOnlyReviewStateForSession: (session) =>
				this.getPanelOnlyReviewStateForSession(session as ReviewSession | null),
			revealSelectedSuggestion: () => this.revealSelectedSuggestion(),
			revealSuggestionContext: (suggestionId) => this.revealSuggestionContext(suggestionId),
			enterGuidedSweepHandoff: () => this.enterGuidedSweepHandoff(),
			refreshSessionAfterAcceptedEdit: (session, suggestionId) =>
				this.refreshSessionAfterAcceptedEdit(session as ReviewSession, suggestionId),
			syncActiveEditorDecorations: () => this.syncActiveEditorDecorations(),
			resyncSessionForActiveNote: () => this.resyncSessionForActiveNote(),
			focusResolvedTarget: async (target) => {
				await this.focusResolvedTarget(target as ReviewTargetRef | undefined);
			},
			getLastAppliedChange: () => this.lastAppliedChange,
			setLastAppliedChange: (value) => {
				this.lastAppliedChange = value;
			},
			setActiveHighlight: (range, tone) => {
				this.activeHighlightRange = range;
				this.activeHighlightTone = tone ?? "active";
			},
		};
	}

	// One-click reconciliation from the workspace view: open (or resume) the
	// scene's review session, then mark its unmatched leftovers as rewritten.
	// The resolve step recomputes unmatched-ness from the live session after
	// matching runs, so a stale registry count can never over-resolve.
	async resolveUnmatchedSuggestionsForNote(notePath: string): Promise<void> {
		await this.startOrResumeReviewForNote(notePath);
		const session = this.getCurrentReviewSession();
		if (session?.notePath !== notePath) {
			return;
		}
		await this.reviewActions.resolveUnmatchedSuggestions();
	}

	getReviewerProfiles(): ContributorProfile[] {
		return this.reviewerDirectory.getProfiles();
	}

	getSortedReviewerProfiles(): ContributorProfile[] {
		return this.reviewerDirectory.getSortedProfiles();
	}

	getReviewerProfile(reviewerId?: string): ContributorProfile | null {
		return reviewerId ? this.reviewerDirectory.getProfileById(reviewerId) : null;
	}

	getSweepRegistryEntries(): ReviewSweepRegistryEntry[] {
		return this.registry.getSweepRegistryEntries();
	}

	private endingReviewRound = false;

	getEndableRoundBatches(): ReviewSweepRegistryEntry[] {
		const eligible = this.manuscriptPathSet();
		return getEndableRoundBatches(
			this.getSweepRegistryEntries(), this.getActiveBookScopeInfo().sourceFolder,
			(this.getGuidedSweep()?.batchId ?? this.getCurrentBatchId()),
		).filter((entry) => entry.importedNotePaths.every((path) => eligible.has(path)));
	}

	async endCurrentReviewRound(): Promise<void> {
		if (this.endingReviewRound) return;
		this.endingReviewRound = true;
		try {
			await this.registry.syncSceneInventory();
			const scope = this.getActiveBookScopeInfo();
			const entries = this.getEndableRoundBatches().map((entry) => structuredClone(entry));
			if (entries.length === 0) {
				new Notice("No feedback to clear in the current book. Open a scene with feedback or select your manuscript folder.");
				return;
			}
			let selected = entries;
			if (entries.length > 1) {
				const currentId = (this.getGuidedSweep()?.batchId ?? this.getCurrentBatchId());
				const current = entries.find((entry) => entry.batchId === currentId);
				const choice = await openEditorialistChoiceModal(this.app, {
					title: "Clear feedback from scenes",
					description: `Choose the feedback to remove from ${scope.label ?? "the current scene"}. Your manuscript edits will be kept.`,
					details: entries.map((entry) => `${entry.batchId} · ${entry.importedNotePaths.length} ${entry.importedNotePaths.length === 1 ? "scene" : "scenes"}`),
					choices: [
						...(current ? [{ label: "Current pass only", value: "current" }] : []),
						{ label: "All remaining passes in this book", value: "all" },
						{ label: "Cancel", value: "cancel" },
					],
				});
				if (!choice || choice === "cancel") return;
				if (choice === "current" && current) selected = [current];
			}
			const paths = [...new Set(selected.flatMap((entry) => entry.importedNotePaths))];
			const choice = await openEditorialistChoiceModal(this.app, {
				title: "Clear this feedback?",
				description: `Remove ${selected.length} ${selected.length === 1 ? "pass" : "passes"} from ${paths.length} scene${paths.length === 1 ? "" : "s"}? Your manuscript edits and decision counts will be retained. Unfinished suggestions will be removed without counting as rejected.`,
				details: [...selected.map((entry) => `Pass: ${entry.batchId}`), ...paths],
				choices: [
					{ label: "Clear feedback", value: "end" },
					{ label: "Cancel", value: "cancel" },
				],
			});
			if (choice !== "end" || !(await this.confirmClearingAnsweredPass(selected.map((entry) => entry.batchId)))) return;
			await this.recordEditDecisions();
			if (selected.some((entry) => JSON.stringify(entry.importedNotePaths) !== JSON.stringify(this.getSweepRegistryEntry(entry.batchId)?.importedNotePaths))) {
				throw new Error("The selected scenes changed. Choose Clear feedback from scenes again.");
			}
			if (manuscriptScopeKey(scope) !== manuscriptScopeKey(this.getActiveBookScopeInfo())) throw new Error("The manuscript target changed. Choose Clear feedback from scenes again.");
			await endReviewRound({
				app: this.app,
				getNoteContextByPath: (path) => this.getNoteContextByPath(path),
				getScopeFolder: () => this.getActiveBookScopeInfo().sourceFolder,
				getScopeKey: () => manuscriptScopeKey(this.getActiveBookScopeInfo()),
				getEntry: (id) => this.getSweepRegistryEntry(id),
				getDecisionStats: (id) => this.getBatchDecisionStats(id),
				updateEntry: (id, updates) => this.registry.updateSweepRegistry(id, updates, { persist: false }),
				sync: async () => { await this.registry.syncSceneInventory(); await this.savePluginData(); },
				clearNavigation: (ids) => {
					if (ids.includes(this.getGuidedSweep()?.batchId ?? "")) this.store.setGuidedSweep(null);
					if (ids.includes(this.store.getCompletedSweep()?.batchId ?? "")) this.store.setCompletedSweep(null);
					this.store.setAppliedReview(null);
					this.resyncSessionForActiveNote();
					this.refreshReviewPanel();
				},
			}, selected.map((entry) => entry.batchId), scope.sourceFolder);
			new Notice("Feedback cleared from your scenes. Your edits and decision counts were kept. You can import the revised feedback now.");
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Could not clear the feedback.", 10000);
		} finally {
			this.endingReviewRound = false;
		}
	}

	// The response to an editor is composed from the review blocks alone, and the
	// author's replies are saved under the pass's own ID, so importing the
	// feedback again would not bring them back. Asked only for a finished pass
	// from a person (Eric, 2026-12-24). Every action that clears
	// feedback asks here, once. With `notePaths`, only the feedback in those notes goes.
	private async confirmClearingAnsweredPass(batchIds: readonly string[], notePaths?: readonly string[]): Promise<boolean> {
		for (const batchId of batchIds) {
			if (this.getSweepRegistryEntry(batchId)?.status !== "completed") continue;
			// A note left out of the manuscript is never opened to ask.
			const canOpen = (file: TFile): boolean => (!notePaths || notePaths.includes(file.path))
				&& this.registry.isInManuscript(file);
			const scenes = (await this.collectBatchScenes(batchId, canOpen))?.scenes ?? [];
			if (!batchResponder(scenes.flatMap((scene) => [...scene.suggestions, ...scene.memos]), batchId)) continue;
			return await openEditorialistChoiceModal(this.app, {
				title: "Clear feedback from scenes?",
				description: "Your response to your editor is built from this feedback. Once it's cleared, you can't build that response from these scenes.",
				choices: [
					{ label: "Cancel", value: "cancel" },
					{ label: "Clear anyway", value: "clear" },
				],
			}) === "clear";
		}
		return true;
	}

	private confirmClearingNotes(notePaths: readonly string[]): Promise<boolean> {
		const batchIds = this.registry.getSweepRegistryEntries()
			.filter((entry) => !this.registry.isSeparateReviewPass(entry.batchId) && entry.importedNotePaths.some((path) => notePaths.includes(path)))
			.map((entry) => entry.batchId);
		return this.confirmClearingAnsweredPass(batchIds, notePaths);
	}

	// Sweep batches in the active book that are fully decided and still carry a
	// review block — i.e. cleanable right now. Powers the panel header's Clean
	// action so the user never has to hunt for per-card clean links.
	getCleanableBatchIds(): string[] {
		const eligible = this.manuscriptPathSet();
		const inActiveBook = (entry: ReviewSweepRegistryEntry): boolean => {
			const paths = entry.importedNotePaths;
			return paths.length > 0 && paths.every((path) => eligible.has(path));
		};
		return this.registry
			.getSweepRegistryEntries()
			.filter((entry) => inActiveBook(entry) && isBatchReadyToClean(entry, this.getBatchDecisionStats(entry.batchId)))
			.map((entry) => entry.batchId);
	}

	// The book's record of edits learns each edit's decision when its grid is
	// gathered, and no grid is on screen during a review. So every action that
	// takes feedback out of a scene gathers first; without that, an edit decided
	// in the review just open would stay "to do" once its block is gone.
	private async recordEditDecisions(): Promise<void> {
		await this.collectEditMatrix();
	}

	// Every clean-up confirms here. The notes are read before the question and
	// again right after the last answer. If what would be cleaned has changed, it
	// asks again. Null when the author chose to keep the feedback.
	private async confirmUnchanged<T>(
		read: () => readonly T[] | Promise<readonly T[]>,
		describe: (item: T) => string,
		ask: (items: readonly T[]) => Promise<boolean>,
	): Promise<{ items: readonly T[]; scopeKey: string } | null> {
		const readPlan = async () => {
			await this.registry.rereadSceneInventory();
			const scopeKey = manuscriptScopeKey(this.getActiveBookScopeInfo());
			const items = await read();
			// The question names the book, so another book is another question.
			return { items, scopeKey, key: JSON.stringify([scopeKey, ...items.map(describe).sort()]) };
		};
		let plan = await readPlan();
		for (;;) {
			if (!(await ask(plan.items))) return null;
			try {
				await this.recordEditDecisions();
			} catch {
				new Notice("Nothing was cleared. Check the active book and that Obsidian can save your decisions, then try again.");
				return null;
			}
			const current = await readPlan();
			if (current.key === plan.key) return current;
			plan = current;
		}
	}

	// Asks before cleaning finished passes, and returns the passes to clean, or none.
	private async confirmPassCleanup(
		candidates: () => readonly string[],
		ask: (passes: readonly ReviewSweepRegistryEntry[]) => Promise<boolean>,
		nothingReady: () => string = () => "No resolved passes are ready to clean.",
	): Promise<string[]> {
		const passes = (await this.confirmUnchanged(
			() => {
				const ids = new Set(candidates());
				return this.getSweepRegistryEntries().filter((entry) =>
					ids.has(entry.batchId) && isBatchReadyToClean(entry, this.getBatchDecisionStats(entry.batchId)));
			},
			(entry) => [entry.batchId, ...[...entry.importedNotePaths].sort()].join("\n"),
			async (ready) => {
				if (ready.length === 0) {
					this.refreshReviewPanel();
					new Notice(nothingReady());
					return false;
				}
				return (await ask(ready)) && (await this.confirmClearingAnsweredPass(ready.map((entry) => entry.batchId)));
			},
		))?.items;
		if (!passes || !this.cleanupInActiveBook(passes.flatMap(entry => entry.importedNotePaths))) return [];
		return passes.map(entry => entry.batchId);
	}

	// The same for clean-ups that work scene by scene. A pass that finishes or
	// reopens counts as a change, because the warning about an editor's pass depends on it.
	// What was confirmed goes on to the write: the manuscript, the notes and their blocks.
	private async confirmSceneCleanup(
		candidates: () => readonly SceneReviewRecord[],
		ask: (scenes: readonly SceneReviewRecord[]) => Promise<boolean>,
		finishedOnly: boolean,
	): Promise<ConfirmedSceneCleanup | null> {
		const confirmed = await this.confirmUnchanged(
			async () => {
				const active = this.activeBookNotePaths();
				return Promise.all(candidates().map(async (record) => ({ record, blocks: active.has(record.notePath) ? await this.readRemovableBlocks(record.notePath) : [] })));
			},
			({ record, blocks }) => [
				record.notePath,
				...record.batchIds.filter(id => !this.registry.isSeparateReviewPass(id)).map((id) => `${id} ${this.getSweepRegistryEntry(id)?.status === "completed"}`).sort(),
				...blocks,
			].join("\n"),
			async (scenes) => {
				const records = scenes.map(({ record }) => record);
				return (await ask(records)) && (await this.confirmClearingNotes(records.map((record) => record.notePath)));
			},
		);
		if (!confirmed) return null;
		const notes = confirmed.items.map(({ record, blocks }) => ({ path: record.notePath, blocks }));
		return this.cleanupInActiveBook(notes.map(({ path }) => path)) ? { scopeKey: confirmed.scopeKey, finishedOnly, notes } : null;
	}

	private async readRemovableBlocks(notePath: string): Promise<string[]> {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		const text = this.getNoteContextByPath(notePath)?.view.editor.getValue() ?? (file instanceof TFile ? await this.app.vault.read(file) : "");
		return removableReviewBlockTexts(text, id => this.registry.isSeparateReviewPass(id));
	}

	// Removes what the author confirmed and nothing else. The checks are made
	// before a note is opened and again at its write: another manuscript stops the
	// clean-up. A scene that left the manuscript, moved, reopened or holds other
	// feedback than was confirmed is left alone. Says so itself; null when there
	// is nothing true left for the caller to report.
	private async clearConfirmedScenes({ scopeKey, finishedOnly, notes }: ConfirmedSceneCleanup): Promise<CleanupOutcome | null> {
		const isSeparate = (id: string) => this.registry.isSeparateReviewPass(id);
		let removedCount = 0;
		let skippedUnfencedCount = 0;
		let isStopped = false;
		const messages: string[] = [];
		for (const { path, blocks } of notes) {
			const file = this.app.vault.getAbstractFileByPath(path);
			const canClear = (): boolean => {
				isStopped = manuscriptScopeKey(this.getActiveBookScopeInfo()) !== scopeKey;
				return !isStopped && this.app.vault.getAbstractFileByPath(path) === file && this.isManuscriptTargetPath(path);
			};
			let removed: ReturnType<typeof removeImportedReviewBlocks> | null = null;
			let message = `Scene changed during cleanup: ${path}`;
			const clear = (text: string): string => {
				removed = null;
				if (!canClear() || (finishedOnly && !this.isFeedbackFinished(path, text))) return text;
				const current = removableReviewBlockTexts(text, isSeparate);
				if (JSON.stringify(current) !== JSON.stringify(blocks)) {
					if (current.length > 0) message = `This scene changed during the cleanup, so its feedback was left in place: ${this.getNoteDisplayLabel(path)}. Clean again to clear it.`;
					return text;
				}
				removed = removeImportedReviewBlocks(text, undefined, isSeparate);
				return removed.text;
			};
			if (canClear() && file instanceof TFile) {
				const context = this.getNoteContextByPath(path);
				if (context) {
					const text = context.view.editor.getValue(), cleared = clear(text);
					if (cleared !== text) writeOpenNote(context.view.editor, cleared);
				} else {
					await this.app.vault.process(file, clear);
				}
			}
			if (isStopped) break;
			// SAFE: `clear` sets it, which the compiler can't follow into the callback.
			const result = removed as ReturnType<typeof removeImportedReviewBlocks> | null;
			if (result) {
				removedCount += result.removedCount;
				skippedUnfencedCount += result.skippedUnfencedCount;
			} else messages.push(message);
		}

		await this.syncSceneReviewIndex();
		this.resyncSessionForActiveNote();
		for (const message of messages) new Notice(message);
		if (isStopped) new Notice(describeStoppedCleanup(removedCount));
		return isStopped || (messages.length > 0 && removedCount === 0) ? null : { removedCount, skippedUnfencedCount };
	}

	// Read from the text, because the author can reopen a suggestion by editing
	// the prose while its feedback stays the same.
	private isFeedbackFinished(path: string, text: string): boolean {
		return isSweepCompleteShared(this.registry.applyPersistedReviewState(this.reviewEngine.buildSession(path, text, null)).suggestions);
	}

	private activeBookNotePaths(): Set<string> {
		return new Set(this.getSceneReviewRecords({ activeBookOnly: true }).map(record => record.notePath));
	}

	private cleanupInActiveBook(notePaths: readonly string[]): boolean {
		// The edit grid was gathered for the active manuscript only. Never
		// strip another book's evidence before its decisions are recorded.
		const active = this.activeBookNotePaths();
		if (notePaths.some(path => !active.has(path))) {
			new Notice("Nothing was cleared. Choose the active book in Settings and clean one book at a time.");
			return false;
		}
		return true;
	}

	// Remove the review blocks of every cleanable batch in one pass — one sync,
	// one summary notice, one panel refresh. Returns the batch count cleaned.
	async cleanReadyBatches(): Promise<number> {
		const batchIds = await this.confirmPassCleanup(
			() => this.getCleanableBatchIds(),
			({ length }) => this.confirmReviewBlockRemoval(`This removes the imported review blocks of ${length} resolved ${length === 1 ? "pass" : "passes"} from their scenes.`),
		);
		if (batchIds.length === 0) {
			return 0;
		}
		let blocksRemoved = 0;
		let cleaned = 0;
		let skippedUnfencedCount = 0;
		for (const batchId of batchIds) {
			const outcome = await this.batchProcessor.cleanupReviewBatch(batchId, { notify: false });
			blocksRemoved += outcome.removedCount;
			if (!outcome.skipped) cleaned++;
			skippedUnfencedCount += outcome.skippedUnfencedCount;
		}
		this.refreshReviewPanel();
		new Notice(
			`Cleaned ${cleaned} ${cleaned === 1 ? "pass" : "passes"} (${blocksRemoved} review block${blocksRemoved === 1 ? "" : "s"}) from their scenes.` +
				(cleaned < batchIds.length ? ` ${batchIds.length - cleaned} ${batchIds.length - cleaned === 1 ? "pass was" : "passes were"} left uncleaned because the manuscript target or saved registry changed.` : "") +
				describeUnremovedBlocksSuffix(skippedUnfencedCount),
		);
		return cleaned;
	}

	// Aggregates per-suggestion decisions across scenes that participated in a
	// given sweep batch. Exact when each touched scene has only seen this one
	// batch (the common case); approximate when scenes are shared across
	// batches — in that case counts are the union, which is acceptable for the
	// at-a-glance Recent Reviews display.
	getBatchDecisionStats(batchId: string): {
		accepted: number;
		rejected: number;
		rewritten: number;
		deferred: number;
	} {
		return this.registry.getBatchDecisionStats(batchId);
	}

	// The round's edits: review edits from the scenes, plus each directive of
	// the active book's Editorialism agendas that are still in use.
	async collectEditMatrix(): Promise<{ scenes: EditMatrixScene[]; startedAt: number; rounds: EditRound[] }> {
		await this.reviewFilesRead;
		const scope = this.getActiveBookScopeInfo();
		const expected = manuscriptScopeKey(scope);
		const directives: LiveEdit[] = [];
		for (const summary of await this.listEditorialismsForActiveBook(scope.label)) {
			if (!isEditorialismActive(summary)) continue;
			const editorialism = await this.loadEditorialism(summary.filePath);
			const file = this.app.vault.getAbstractFileByPath(summary.filePath);
			if (editorialism && file instanceof TFile) directives.push(...directiveEdits(editorialism, file.stat.ctime));
		}
		return this.registry.collectEditMatrix(directives, expected);
	}

	// Opens an Editorialism agenda in its panel with one directive in view.
	async openEditorialismItem(filePath: string, id: string): Promise<void> {
		const leaf = await this.openEditorialistPanel(EDITORIALISM_PANEL_VIEW_TYPE);
		if (!(leaf?.view instanceof EditorialismPanel)) {
			new Notice("Could not open the Editorialism panel.");
			return;
		}
		// The directive's line is found now, since lines move as the agenda changes.
		const editorialism = await this.loadEditorialism(filePath);
		await leaf.view.showItem(filePath, editorialism ? directiveLine(editorialism, id) ?? -1 : -1);
	}

	private sceneSpotlight: SceneSpotlight | null = null;
	private spotlightRun = 0;

	/**
	 * Lights an edit's scene up wherever it is shown; null puts it out. A
	 * directive's scene is its first anchored scene, else the scene or the
	 * first scene of the range it is scoped to. A directive with none of those
	 * lights nothing, rather than a guess.
	 */
	async spotlightEdit(edit: { notePath: string; source: DotSource; id: string } | null): Promise<void> {
		const run = ++this.spotlightRun;
		this.sceneSpotlight ??= new SceneSpotlight(this.app);
		if (!edit) {
			this.sceneSpotlight.show(null);
			return;
		}
		let path: string | null = edit.notePath;
		if (edit.source === "editorialism") {
			const editorialism = await this.loadEditorialism(edit.notePath);
			if (run !== this.spotlightRun) return;
			const item = editorialism ? directiveItem(editorialism, edit.id) : null;
			path = item ? this.directiveScenePath(item) : null;
		}
		this.sceneSpotlight.show(path);
	}

	private directiveScenePath(item: EditorialismItem): string | null {
		for (const anchor of item.anchors) {
			const file = this.anchors.resolveAnchorSceneFile(anchor, item);
			if (file) return file.path;
		}
		const scene = item.scope?.kind === "scene" ? item.scope.scene : item.scope?.kind === "range" ? item.scope.start : undefined;
		const number = scene ? Number.parseInt(scene, 10) : Number.NaN;
		return Number.isFinite(number) ? this.anchors.resolveSceneFileByNumber(number)?.path ?? null : null;
	}

	async startNewEditRound(archive: boolean): Promise<void> {
		await this.registry.startNewEditRound(archive);
		this.refreshReviewPanel();
		for (const leaf of this.app.workspace.getLeavesOfType(TODAY_VIEW_TYPE)) if (leaf.view instanceof TodayPanel) leaf.view.reloadEdits();
	}

	getSceneReviewRecords(options?: { activeBookOnly?: boolean }): SceneReviewRecord[] {
		return this.registry.getSceneReviewRecords(options);
	}

	getTrackingIdentitySummary(options?: { activeBookOnly?: boolean }): {
		editorialIdCount: number;
		genericFrontmatterIdCount: number;
		missingCount: number;
		mode: "editorial-note-ids" | "frontmatter-ids" | "path-fallback" | "radial-timeline";
		rtSceneIdCount: number;
		trackedCount: number;
	} {
		return this.registry.getTrackingIdentitySummary(options);
	}

	getActiveBookScopeInfo(): ActiveBookScopeInfo {
		return this.registry.getActiveBookScopeInfo();
	}

	async refreshActiveBookScope(): Promise<void> {
		await this.registry.refreshActiveBookScope();
	}

	async syncOperationalMetadata(): Promise<void> {
		await this.registry.syncOperationalMetadata();
	}

	async injectStableNoteIdsIntoTrackedNotes(activeBookOnly = false): Promise<number> {
		const injectedCount = await this.registry.injectStableNoteIds({ activeBookOnly });
		this.resyncSessionForActiveNote();
		this.refreshReviewPanel();
		return injectedCount;
	}

	async resetBatchHistory(batchId: string): Promise<{ removedDecisions: number; removedSignals: number; removedSweep: boolean }> {
		return this.batchProcessor.resetBatchHistory(batchId);
	}

	async getMissingReviewIds(): Promise<string[]> {
		await this.reviewFilesRead;
		await this.registry.readReviewFiles?.();
		return this.registry.getMissingReviewIds();
	}

	async resetAllRevisionHistory(missing: readonly string[]): Promise<{ removedDecisions: number; removedSignals: number; removedSweeps: number }> {
		const result = await this.registry.resetAllRevisionHistory(missing);
		await this.reviewActions.closeActiveReviewContext();
		this.store.batch(() => {
			this.store.setGuidedSweep(null);
			this.store.acknowledgeCompletedSweep(null);
		});
		await this.savePluginData();
		this.resyncSessionForActiveNote();
		this.refreshReviewPanel();
		return result;
	}

	getReviewActivitySummary(): {
		accepted: number;
		cleanedSweeps: number;
		completedSweeps: number;
		deferred: number;
		processed: number;
		inProgressSweeps: number;
		pending: number;
		rejected: number;
		rewritten: number;
		totalSuggestions: number;
		totalSweeps: number;
		unresolved: number;
	} {
		return this.registry.getReviewActivitySummary();
	}

	getReviewPanelHeaderDetails(): {
		summary: string;
	} {
		const session = this.store.getSession();
		if (!session) {
			return {
				summary: "",
			};
		}

		const parts = [`${session.suggestions.length} ${session.suggestions.length === 1 ? "suggestion" : "suggestions"}`];
		const guidedSweep = this.getGuidedSweep();
		if (guidedSweep?.notePaths.length) {
			parts.push(`${guidedSweep.notePaths.length} ${this.getSweepUnitLabel(guidedSweep.notePaths.length, session.notePath)}`);
			if (guidedSweep.notePaths.length > 1) {
				parts.push(`${guidedSweep.currentNoteIndex + 1}/${guidedSweep.notePaths.length}`);
			}
		} else {
			const batchId = this.getCurrentBatchId();
			const entry = this.getSweepRegistryEntry(batchId ?? undefined);
			if (entry?.importedNotePaths.length) {
				parts.push(`${entry.importedNotePaths.length} ${this.getSweepUnitLabel(entry.importedNotePaths.length, session.notePath)}`);
			}
		}

		return {
			summary: parts.join(" • "),
		};
	}

	usesSceneTerminology(notePath?: string): boolean {
		return this.registry.usesSceneTerminology(notePath);
	}

	getGuidedSweepHandoffState(): GuidedSweepHandoffState | null {
		const guidedSweep = this.getGuidedSweep();
		const session = this.getReviewSession() ?? this.store.getSession();
		if (!guidedSweep || !session || !this.shouldShowGuidedSweepHandoff(session)) {
			return null;
		}

		const currentPath = guidedSweep.notePaths[guidedSweep.currentNoteIndex] ?? session.notePath;
		const nextPath = guidedSweep.notePaths[this.workflow.nextNoteIndex(guidedSweep.notePaths, guidedSweep.currentNoteIndex)];
		const isFinal = !nextPath;
		const unitLabel = this.registry.usesSceneTerminology(currentPath) ? "scene" : "note";
		const unitTitle = this.toTitleCase(unitLabel);

		return {
			currentPath,
			isFinal,
			nextLabel: nextPath ? this.getNoteDisplayLabel(nextPath) : undefined,
			nextPath,
			primaryActionLabel: isFinal ? "Finish pass" : `Next ${unitLabel}`,
			progressLabel: isFinal
				? "You're done with this pass."
				: `${guidedSweep.currentNoteIndex + 1} of ${guidedSweep.notePaths.length}`,
			panelProgressLabel: `${unitTitle} ${guidedSweep.currentNoteIndex + 1} of ${guidedSweep.notePaths.length}`,
			secondaryActionLabel: isFinal ? undefined : "Finish pass",
			summary: isFinal
				? "You're done with this pass."
				: `All revision notes in this ${unitLabel} are resolved.`,
			title: isFinal ? "All revision notes are resolved" : `${unitTitle} complete`,
			unitLabel,
		};
	}

	getPanelOnlyReviewState(): PanelOnlyReviewState | null {
		return this.getPanelOnlyReviewStateForSession();
	}

	getNextLogicalReviewLaunchTarget(): ReviewLaunchTarget | null {
		if (this.getPostCompletionIdleState()) {
			return null;
		}

		const context = this.getActiveNoteContext();
		const launchState = this.getEditorialistLaunchState(context);
		if (context && launchState.currentNoteHasReviewBlock && launchState.currentNoteStatus !== "completed") {
			return {
				intent: "active",
				label: this.getNoteDisplayLabel(context.filePath),
				notePath: context.filePath,
				unitLabel: launchState.noteUnitLabel,
			};
		}

		if (launchState.nextNotePath && launchState.nextNoteLabel) {
			return {
				intent: "next",
				label: launchState.nextNoteLabel,
				notePath: launchState.nextNotePath,
				unitLabel: launchState.noteUnitLabel,
			};
		}

		const guidedSweep = this.getGuidedSweep();
		if (guidedSweep?.notePaths.length) {
			const candidatePath = guidedSweep.notePaths
				.slice(guidedSweep.currentNoteIndex)
				.find((notePath) => this.isSweepableSceneRecord(this.getSceneReviewRecordByPath(notePath)));
			if (candidatePath) {
				return {
					intent: context?.filePath === candidatePath ? "active" : "next",
					label: this.getNoteDisplayLabel(candidatePath),
					notePath: candidatePath,
					unitLabel: this.registry.usesSceneTerminology(candidatePath) ? "scene" : "note",
				};
			}
		}

		const activeBookCandidate = this.getSceneReviewRecords({ activeBookOnly: true }).find((record) =>
			this.isSweepableSceneRecord(record),
		);
		if (!activeBookCandidate) {
			return null;
		}

		return {
			intent: context?.filePath === activeBookCandidate.notePath ? "active" : "next",
			label: activeBookCandidate.noteTitle,
			notePath: activeBookCandidate.notePath,
			unitLabel: this.registry.usesSceneTerminology(activeBookCandidate.notePath) ? "scene" : "note",
		};
	}

	getCompletedSweepPanelState(): CompletedSweepPanelState | null {
		const completedSweep = this.getResolvedCompletedSweepState();
		if (!completedSweep) {
			return null;
		}
		if (this.store.getAcknowledgedCompletedSweepBatchId() === completedSweep.batchId) {
			return null;
		}

		const { entry, unitLabel, isCleaned, batchFinished, pending, otherPendingNotePaths, title } =
			this.resolveCompletedSweepOutcome(completedSweep);
		const unfinishedScenes = batchFinished || !entry
			? 0
			: pending.filter(
				(item) => entry.importedNotePaths.includes(item.notePath) && !completedSweep.notePaths.includes(item.notePath),
			).length;
		// Order (and therefore emphasis — the card marks its first step primary)
		// is decided in SweepCompletion alongside the rest of the sweep-state
		// rules, so it stays testable and cannot drift from isBatchReadyToClean.
		const nextSteps: CompletedSweepPanelState["nextSteps"] = batchFinished
			? buildCompletedSweepNextSteps({
				separateReview: isExternalReviewPass(entry?.batchId, entry),
				isCleaned,
				hasImportedNotes: (entry?.importedNotePaths.length ?? 0) > 0,
				respondTo: this.getBatchResponder(completedSweep.batchId)?.displayName,
			})
			: [{ action: "start", label: "Review changes" }];

		if (!batchFinished) {
			return {
				batchId: completedSweep.batchId,
				batchFinished,
				closeLabel: "Close review",
				title,
				otherPendingNotePaths,
				editsReviewedLabel: `${completedSweep.totalSuggestions} edit${completedSweep.totalSuggestions === 1 ? "" : "s"} reviewed`,
				description: unfinishedScenes > 0
					? `${unfinishedScenes} more ${unfinishedScenes === 1 ? "scene" : "scenes"} in this pass still ${unfinishedScenes === 1 ? "has" : "have"} suggestions to review.`
					: "Other scenes in this pass still have suggestions to review.",
				nextSteps,
			};
		}

		return {
			batchId: completedSweep.batchId,
			batchFinished,
			closeLabel: "Close review",
			title,
			otherPendingNotePaths,
			editsReviewedLabel: `${completedSweep.totalSuggestions} edit${completedSweep.totalSuggestions === 1 ? "" : "s"} reviewed across ${completedSweep.notePaths.length} ${unitLabel}`,
			description: isCleaned
				? "Review blocks have been removed from your notes. Import a new revision pass when you're ready."
				: "You've finished this revision pass.",
			durationLabel: this.getCompletedSweepDurationLabel(completedSweep),
			nextSteps,
		};
	}

	// What finishing this sweep amounts to, shared by the panel's completion card
	// and the editor toolbar so the two never disagree about it.
	//
	// Finishing the last suggestion in one scene is not finishing its batch: an
	// import round routinely spans dozens of scenes. Until every scene in the
	// batch is decided it is a scene-level checkpoint — no celebration and,
	// above all, no batch-wide Clean, which would strip the review blocks from
	// scenes the author has not reviewed yet. And finishing one batch is not
	// finishing the book: when other scenes still hold pending batches, nothing
	// may claim every revision is done.
	private resolveCompletedSweepOutcome(completedSweep: CompletedSweepState) {
		const entry = this.getSweepRegistryEntry(completedSweep.batchId);
		const unitLabel = this.getSweepUnitLabel(completedSweep.notePaths.length, completedSweep.notePaths[0]);
		const isCleaned = entry?.status === "cleaned";
		const batchFinished = !entry || isCleaned || isBatchFinished(entry, this.getBatchDecisionStats(entry.batchId));
		const pending = this.getReviewStateOverview()?.pending ?? [];
		const otherPendingNotePaths = pending
			.map((item) => item.notePath)
			.filter((notePath) => !completedSweep.notePaths.includes(notePath));
		const title = !batchFinished
			? `${this.toTitleCase(unitLabel)} complete`
			: otherPendingNotePaths.length > 0
				? "Pass complete"
				: "All revisions complete";
		return { entry, unitLabel, isCleaned, batchFinished, pending, otherPendingNotePaths, title };
	}

	getReviewStateOverview(): ReviewStateOverview | null {
		// Cleaning a scene zeroes its record's batch counts, so a cleaned scene
		// is kept by status: it was reviewed, even though no block remains.
		const records = this.getSceneReviewRecords({ activeBookOnly: true }).filter(
			(record) => record.batchCount > 0 || record.status === "cleaned",
		);
		if (records.length === 0) {
			return null;
		}

		const pending: ReviewStateIndexEntry[] = [];
		const reviewed: ReviewStateIndexEntry[] = [];

		for (const record of records) {
			const entry: ReviewStateIndexEntry = {
				notePath: record.notePath,
				noteTitle: record.noteTitle,
				sceneId: record.sceneId,
				pendingCount: record.pendingCount,
				unresolvedCount: record.unresolvedCount,
				deferredCount: record.deferredCount,
				processedCount: record.acceptedCount + record.rejectedCount + record.rewrittenCount,
				lastUpdated: record.lastUpdated,
				cleaned: record.status === "cleaned",
			};

			if (
				!entry.cleaned &&
				(record.status === "in_progress" || entry.pendingCount > 0 || entry.unresolvedCount > 0 || entry.deferredCount > 0)
			) {
				pending.push(entry);
			} else {
				reviewed.push(entry);
			}
		}

		return { pending, reviewed };
	}

	getPostCompletionIdleState(): PostCompletionIdleState | null {
		const activeSceneRecords = this.getSceneReviewRecords().filter((record) => record.batchCount > 0);
		if (activeSceneRecords.length === 0) {
			return {
				title: "Editorialist review",
				description:
					"Editorialist reviews two kinds of revision work: imported review notes and PENDING EDITS notes across the active book.",
			};
		}

		const remainingCount = activeSceneRecords.reduce(
			(total, record) => total + record.pendingCount + record.unresolvedCount + record.deferredCount,
			0,
		);
		const inProgressSweeps = this.registry
			.getSweepRegistryEntries()
			.filter((entry) => entry.status === "in_progress").length;
		if (remainingCount > 0 || inProgressSweeps > 0) {
			return null;
		}

		return {
			title: "Editorialist review",
			description:
				"Editorialist reviews two kinds of revision work: imported review notes and PENDING EDITS notes across the active book.",
		};
	}

	/**
	 * The suggestion, when a decision about it can be recorded now. The open
	 * session was built earlier: its review can have been held, or have lost
	 * this note, since. Every decision asks here first.
	 */
	private getOpenSuggestion(id: string): ReviewSuggestion | null {
		const suggestion = this.hasReviewSessionContext() ? this.getSuggestionById(id) : null;
		if (!suggestion || suggestion.status === "accepted" || suggestion.status === "rejected" || suggestion.status === "rewritten") return null;
		const path = this.store.getSession()?.notePath;
		return path && !this.isReviewServing(suggestion.source, path) ? null : suggestion;
	}

	/**
	 * Whether a suggestion or question read earlier still belongs to the note. One written in the note
	 * itself always does, also when its pass has a review file as well. Only those have an offset.
	 */
	private isReviewServing({ batchId, startOffset }: ReviewSourceRef, path: string): boolean {
		return startOffset !== undefined || !batchId || !this.registry.isSeparateReviewPass(batchId)
			|| (this.importEngine.externalReviews?.hasBlockFor(batchId, path, this.registry.getSceneIdForNotePath(path)) ?? false);
	}

	canAcceptSuggestion(id: string): boolean {
		const suggestion = this.getOpenSuggestion(id);
		return suggestion?.status === "pending" && canApplySuggestionDirectly(suggestion);
	}

	canAcceptSelectedSuggestion(): boolean {
		const selected = this.store.getSelectedSuggestion();
		return selected ? this.canAcceptSuggestion(selected.id) : false;
	}

	canRejectSuggestion(id: string): boolean {
		return this.getOpenSuggestion(id) !== null;
	}

	canRejectSelectedSuggestion(): boolean {
		const selected = this.store.getSelectedSuggestion();
		return selected ? this.canRejectSuggestion(selected.id) : false;
	}

	canDeferSuggestion(id: string): boolean {
		return this.getOpenSuggestion(id) !== null;
	}

	canMarkSuggestionRewritten(id: string): boolean {
		return this.getOpenSuggestion(id) !== null;
	}

	canRewriteSelectedSuggestion(): boolean {
		const selected = this.store.getSelectedSuggestion();
		return selected ? this.canMarkSuggestionRewritten(selected.id) : false;
	}

	canDeferSelectedSuggestion(): boolean {
		const selected = this.store.getSelectedSuggestion();
		return selected ? this.canDeferSuggestion(selected.id) : false;
	}

	canUndoLastAppliedSuggestion(): boolean {
		const context = this.getReviewNoteContext();
		return this.sessionOrchestrator.hasCurrentLastAppliedChangeForContext(context);
	}

	canApplyAndReviewSceneSuggestions(): boolean {
		const session = this.getReviewSession();
		return Boolean(session?.suggestions.some((suggestion) => this.canApplySuggestionInReviewAllMode(suggestion)));
	}

	private shouldShowUndoForSelectedSuggestion(selectedId: string): boolean {
		const context = this.getReviewNoteContext();
		const change = this.lastAppliedChange;
		return Boolean(
			change &&
			this.sessionOrchestrator.hasCurrentLastAppliedChangeForContext(context) &&
			change.suggestionId === selectedId,
		);
	}

	getSuggestionPresentationTone(suggestion: ReviewSuggestion): "active" | "muted" {
		return getSuggestionPresentationTone(suggestion);
	}

	// Public read-through facades for the panel UI. The store itself is private
	// to the plugin — external callers go through these getters so that store
	// mutations remain owned by the plugin/state-machine path.
	getCurrentReviewSession(): ReviewSession | null {
		return this.store.getSession();
	}

	getSelectedSuggestionId(): string | null {
		return this.store.getState().selectedSuggestionId;
	}

	canJumpToSuggestionTarget(id: string): boolean {
		if (!this.hasReviewSessionContext()) {
			return false;
		}

		const suggestion = this.getSuggestionById(id);
		if (!suggestion) {
			return false;
		}

		return this.hasResolvedRange(getSuggestionPrimaryTarget(suggestion));
	}

	canJumpToSuggestionAnchor(id: string): boolean {
		if (!this.hasReviewSessionContext()) {
			return false;
		}

		const suggestion = this.getSuggestionById(id);
		return this.hasResolvedRange(suggestion ? getSuggestionAnchorTarget(suggestion) : undefined);
	}

	canJumpToSuggestionSource(id: string): boolean {
		if (!this.hasReviewSessionContext()) {
			return false;
		}

		const source = this.getSuggestionById(id)?.source;
		return Boolean(source && source.startOffset !== undefined && source.endOffset !== undefined);
	}

	refreshReviewPanel(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_PANEL_VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof ReviewPanel) {
				view.render();
			}
		}
	}

	private getActiveNoteContext(): ActiveNoteContext | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file;
		if (!view || !file) {
			const activeFile = this.app.workspace.getActiveFile();
			if (!activeFile) {
				return null;
			}

			return this.getNoteContextByPath(activeFile.path);
		}

		return {
			filePath: file.path,
			text: view.editor.getValue(),
			view,
		};
	}

	private getNoteContextByPath(filePath: string): ActiveNoteContext | null {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || view.file?.path !== filePath) {
				continue;
			}

			return {
				filePath: view.file.path,
				text: view.editor.getValue(),
				view,
			};
		}

		return null;
	}

	// Workspace-aware open-note text resolver injected into
	// ReviewRegistryService so the service stays at the vault/persistence
	// layer and never reaches `app.workspace` directly. Mirrors the original
	// private helper that lived inside the service; the search is unchanged.
	resolveOpenNoteText(notePath: string): string | null {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view as { file?: { path?: string }; editor?: { getValue: () => string } };
			if (view.file?.path !== notePath || !view.editor) {
				continue;
			}

			return view.editor.getValue();
		}

		return null;
	}

	// The review note's path and live text, for panel features that need to
	// place something against the prose the sweep is walking.
	getReviewNoteText(): { filePath: string; text: string } | null {
		const context = this.getReviewNoteContext();
		return context ? { filePath: context.filePath, text: context.text } : null;
	}

	private getReviewNoteContext(): ActiveNoteContext | null {
		const session = this.store.getSession();
		if (!session || !this.isManuscriptTargetPath(session.notePath)) {
			return null;
		}

		const activeContext = this.getActiveNoteContext();
		if (activeContext?.filePath === session.notePath) {
			return activeContext;
		}

		return this.getNoteContextByPath(session.notePath);
	}

	private getActiveEditorSelection(): string | undefined {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const selectedText = view?.editor.getSelection();
		return selectedText?.trim() ? selectedText : undefined;
	}

	private getActiveEditorView(): EditorView | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) {
			return null;
		}

		// @ts-expect-error Obsidian exposes the CM6 instance at runtime but does not type it.
		return view.editor.cm as EditorView;
	}

	private getEditorialistLaunchState(context: ActiveNoteContext | null): EditorialistLaunchState {
		const noteUnitLabel = context && this.registry.usesSceneTerminology(context.filePath) ? "scene" : "note";
		if (!context || !this.isManuscriptTargetPath(context.filePath)) {
			return {
				currentNoteHasReviewBlock: false,
				noteUnitLabel,
			};
		}

		const previousSession = this.store.getSession();
		const session = this.registry.applyPersistedReviewState(
			this.reviewEngine.buildSession(
				context.filePath,
				context.text,
				previousSession?.notePath === context.filePath ? previousSession : null,
			),
		);
		if (!session.hasReviewBlock) {
			return {
				currentNoteHasReviewBlock: false,
				noteUnitLabel,
			};
		}

		const hasActiveTrackedBatches = this.getSceneReviewRecords().some((record) => record.batchCount > 0);

		const batchId = this.registry.resolveCurrentBatchId(this.store.getGuidedSweep()?.batchId ?? null, context.text, context.filePath);
		const entry = this.registry.getSweepRegistryEntry(batchId ?? undefined);
		const notePaths = entry ? (entry.sceneOrder.length > 0 ? entry.sceneOrder : entry.importedNotePaths) : [];
		const currentIndex = notePaths.findIndex((path) => path === context.filePath);
		const nextNotePath =
			hasActiveTrackedBatches && currentIndex !== -1 ? notePaths[this.workflow.nextNoteIndex(notePaths, currentIndex)] : undefined;

		return {
			currentNoteHasReviewBlock: true,
			currentNoteStatus: this.hasLiveActionableSuggestions(session.suggestions) ? "ready" : "completed",
			nextNoteLabel: nextNotePath ? this.getNoteDisplayLabel(nextNotePath) : undefined,
			nextNotePath,
			noteUnitLabel,
		};
	}

	private getToolbarState(hasReviewBlock: boolean): ToolbarState | null {
		const session = this.getReviewSession();
		const selected = this.store.getSelectedSuggestion();

		let review: ReviewBranchInputs | null = null;
		if (session && selected) {
			const suggestions = session.suggestions;
			const guidedSweep = this.getGuidedSweep();
			const unitLabel = this.getSweepUnitLabel(guidedSweep?.notePaths.length ?? 0, session.notePath);
			const sceneProgressLabel =
				guidedSweep && guidedSweep.notePaths.length > 1
					? `${this.toTitleCase(unitLabel.slice(0, -1))} ${guidedSweep.currentNoteIndex + 1}/${guidedSweep.notePaths.length}`
					: undefined;
			review = {
				selectedIndex: suggestions.findIndex((suggestion) => suggestion.id === selected.id),
				suggestionsLength: suggestions.length,
				effectiveStatuses: suggestions.map((suggestion) => this.getEffectiveSuggestionStatus(suggestion)),
				anchorDirection: this.getActiveMoveAnchorDirection(selected),
				sweepComplete: this.isSweepComplete(suggestions),
				sceneProgressLabel,
				canApply: this.canAcceptSelectedSuggestion(),
				canDefer: this.canDeferSelectedSuggestion(),
				canRewrite: this.canRewriteSelectedSuggestion(),
				canReject: this.canRejectSelectedSuggestion(),
				canNext: this.getAdjacentRevealableSuggestionId("next") !== null,
				canPrevious: this.getAdjacentRevealableSuggestionId("previous") !== null,
				canUndoLastAccept: this.shouldShowUndoForSelectedSuggestion(selected.id),
				operation: selected.operation,
				operationLabel: lineEditOperationLabel(selected).toUpperCase(),
			};
		}

		const appliedReview = this.store.getAppliedReview();
		const inputs: ToolbarStateInputs = {
			pendingEditsToolbarState: this.pendingEdits.getPendingEditsToolbarState(),
			hasReviewBlock,
			hasSession: session !== null,
			sessionNotePath: session?.notePath ?? null,
			appliedReview: appliedReview
				? { currentIndex: appliedReview.currentIndex, entryCount: appliedReview.entries.length }
				: null,
			completedReviewPreview: this.getCompletedReviewPreviewState(session),
			completedReviewCanNext: this.getAdjacentCompletedReviewSuggestionId("next") !== null,
			completedReviewCanPrevious: this.getAdjacentCompletedReviewSuggestionId("previous") !== null,
			hasLastAppliedChange: Boolean(this.lastAppliedChange),
			canUndoLastAppliedSuggestion: this.canUndoLastAppliedSuggestion(),
			acceptedReviewPreview: this.getAcceptedReviewPreviewState(session),
			acceptedReviewCanNext: this.getAdjacentAcceptedSuggestionId("next") !== null,
			acceptedReviewCanPrevious: this.getAdjacentAcceptedSuggestionId("previous") !== null,
			sessionHasNoOpenWork: session ? !this.hasLiveActionableSuggestions(session.suggestions) : false,
			guidedSweepHandoff: this.getGuidedSweepHandoffState(),
			panelOnly: this.getPanelOnlyReviewStateForSession(session),
			hasSelectedSuggestion: selected !== null,
			bulkApplyConfirmNotePath: this.bulkApplyConfirmState?.notePath ?? null,
			canApplyAndReviewSceneSuggestions: this.canApplyAndReviewSceneSuggestions(),
			bulkApplicableCount: session
				? session.suggestions.filter((suggestion) => this.canApplySuggestionInReviewAllMode(suggestion)).length
				: 0,
			review,
		};

		return buildToolbarState(inputs);
	}

	private async openNextSweepNoteFromLaunch(): Promise<void> {
		const context = this.getActiveNoteContext();
		if (!context) {
			new Notice("No active Markdown note to continue from.");
			return;
		}

		const launchState = this.getEditorialistLaunchState(context);
		const unitLabel = launchState.noteUnitLabel;
		if (!launchState.nextNotePath) {
			new Notice(`No next ${unitLabel} is available.`);
			return;
		}

		const batchId = this.registry.resolveCurrentBatchId(this.store.getGuidedSweep()?.batchId ?? null, context.text, context.filePath);
		const entry = this.registry.getSweepRegistryEntry(batchId ?? undefined);
		if (!entry) {
			await this.startOrResumeReviewForNote(launchState.nextNotePath);
			return;
		}

		const notePaths = entry.sceneOrder.length > 0 ? entry.sceneOrder : entry.importedNotePaths;
		const currentNoteIndex = notePaths.findIndex((path) => path === context.filePath);
		if (currentNoteIndex === -1) {
			await this.startOrResumeReviewForNote(launchState.nextNotePath);
			return;
		}

		this.store.setGuidedSweep({
			batchId: entry.batchId,
			currentNoteIndex,
			notePaths,
			startedAt: entry.importedAt,
		});
		await this.registry.updateSweepRegistry(entry.batchId, {
			currentNotePath: context.filePath,
			sceneOrder: notePaths,
			status: "in_progress",
		});
		await this.workflow.advanceGuidedSweep();
	}

	private syncActiveEditorDecorations(): void {
		const editorView = this.getActiveEditorView();
		const context = this.getActiveNoteContext();
		if (!editorView || !context) {
			this.toolbarOverlay.destroy();
			return;
		}

		const hasReviewBlock = this.reviewEngine.hasReviewBlock(context.filePath, context.text);
		const highlight = this.hasReviewSessionContext() ? this.activeHighlightRange : null;
		const toolbarState = this.getToolbarState(hasReviewBlock);

		// Anchor decorations belong to one note and win while they are up: they
		// are set by an explicit jump and cleared by any review focus.
		const anchorSnapshot = this.anchors.getDecorationSnapshot(context.filePath);
		syncReviewDecorations(editorView, anchorSnapshot ?? this.getReviewDecorationSnapshot(highlight));
		this.toolbarOverlay.sync(editorView, toolbarState, highlight);
	}

	// Obsidian makes the review panel the active leaf on the mousedown that
	// focuses it, before mouseup. Focusing the panel cannot change the note
	// under review, so the session is not resynced then: the resync re-selects
	// the current suggestion, which repaints the panel, and a repaint between
	// mousedown and mouseup replaced the pressed tick box or button so that
	// first click never arrived.
	private handleActiveLeafChange(leaf: WorkspaceLeaf | null): void {
		if (this.workflow.isTransitioning()) {
			return;
		}
		this.cutFiles.rememberActiveScene();
		if (!(leaf?.view instanceof ReviewPanel)) {
			this.resyncSessionForActiveNote();
		}
		this.syncActiveEditorDecorations();
	}

	private resyncSessionForActiveNote(): void {
		if (this.movingReviews) return; // The migration refreshes the final state once.
		this.sessionOrchestrator.resyncSessionForActiveNote();
	}

	private refreshSessionAfterAcceptedEdit(session: ReviewSession, acceptedSuggestionId: string): void {
		this.sessionOrchestrator.refreshSessionAfterAcceptedEdit(session, acceptedSuggestionId);
	}

	private getSuggestionById(id: string): ReviewSuggestion | null {
		const session = this.store.getSession();
		return session?.suggestions.find((suggestion) => suggestion.id === id) ?? null;
	}

	private getReviewSession(): ReviewSession | null {
		const context = this.getReviewNoteContext();
		const session = this.store.getSession();
		if (!context || !session || session.notePath !== context.filePath) {
			return null;
		}

		return session;
	}

	private getGuidedSweep(): GuidedSweepState | null {
		return this.store.getGuidedSweep();
	}

	private getSweepRegistryEntry(batchId?: string): ReviewSweepRegistryEntry | null {
		return this.registry.getSweepRegistryEntry(batchId);
	}

	private getCurrentBatchId(): string | null {
		const context = this.getReviewNoteContext() ?? this.getActiveNoteContext();
		if (!context) {
			return null;
		}

		return this.workflow.getCurrentBatchId(context.text, context.filePath);
	}

	private getCurrentSessionTrackingContext(): {
		sessionId?: string;
		sessionStartedAt?: number;
	} {
		const sessionId = this.getCurrentBatchId() ?? undefined;
		return {
			sessionId,
			sessionStartedAt: sessionId ? this.getSweepRegistryEntry(sessionId)?.importedAt : undefined,
		};
	}

	private hasReviewSessionContext(): boolean {
		return Boolean(this.getReviewSession());
	}

	private hasActiveReviewSession(): boolean {
		return Boolean(this.getReviewSession()?.suggestions.length);
	}

	private async revealSelectedSuggestion(): Promise<void> {
		const selectedSuggestion = this.store.getSelectedSuggestion();
		if (!selectedSuggestion) {
			this.clearActiveHighlights();
			this.syncActiveEditorDecorations();
			return;
		}

		await this.revealSuggestionContext(selectedSuggestion.id);
	}

	private async revealSuggestionContext(id: string): Promise<void> {
		const suggestion = this.getSuggestionById(id);
		if (!suggestion) {
			this.clearActiveHighlights();
			this.syncActiveEditorDecorations();
			return;
		}

		if (suggestion.operation === "move") {
			const sourceRange = this.getResolvedOffsetRange(getSuggestionPrimaryTarget(suggestion));
			const anchorRange = this.getResolvedOffsetRange(getSuggestionAnchorTarget(suggestion));
			if (sourceRange) {
				this.activeAnchorHighlightRange = anchorRange;
				await this.focusEditorRange(
					sourceRange.start,
					sourceRange.end,
					this.getSuggestionHighlightTone(suggestion),
				);
				return;
			}

			this.activeAnchorHighlightRange = null;
			if (await this.focusResolvedTarget(getSuggestionAnchorTarget(suggestion), "anchor")) {
				return;
			}
		} else if (await this.focusResolvedTarget(getSuggestionPrimaryTarget(suggestion), this.getSuggestionHighlightTone(suggestion))) {
			this.activeAnchorHighlightRange = null;
			return;
		}
		this.clearActiveHighlights();
		this.syncActiveEditorDecorations();
	}

	private async focusResolvedTarget(
		target?: ReviewTargetRef,
		tone: HighlightTone = "active",
	): Promise<boolean> {
		if (!target || !this.hasResolvedRange(target)) {
			return false;
		}

		const start = target.startOffset;
		const end = target.endOffset;
		if (start === undefined || end === undefined) {
			return false;
		}

		await this.focusEditorRange(start, end, tone);
		return true;
	}

	private hasResolvedRange(target?: ReviewTargetRef): boolean {
		return Boolean(target && target.startOffset !== undefined && target.endOffset !== undefined);
	}

	private canRevealSuggestionInManuscript(suggestion: ReviewSuggestion): boolean {
		return canRevealSuggestionInManuscriptShared(suggestion);
	}

	private getAdjacentRevealableSuggestionId(
		direction: "next" | "previous",
		fromId?: string,
		treatCurrentAsDeferred = false,
	): string | null {
		const session = this.getReviewSession();
		if (!session || session.suggestions.length === 0) {
			return null;
		}

		return getAdjacentRevealableSuggestionIdShared(
			session.suggestions,
			this.store.getState().selectedSuggestionId,
			direction,
			{ fromId, treatCurrentAsDeferred },
		);
	}

	private shouldShowGuidedSweepHandoff(session?: ReviewSession | null): boolean {
		const targetSession = session ?? this.getReviewSession();
		return Boolean(this.getGuidedSweep() && targetSession && !this.hasLiveActionableSuggestions(targetSession.suggestions));
	}

	private hasLiveActionableSuggestions(suggestions: ReviewSuggestion[]): boolean {
		return hasLiveActionableSuggestionsShared(suggestions);
	}

	canApplySuggestionInReviewAllMode(suggestion: ReviewSuggestion): boolean {
		return suggestion.status !== "unresolved" && suggestion.operation !== "move" && this.canAcceptSuggestion(suggestion.id);
	}

	private getAcceptedReviewPreviewState(session?: ReviewSession | null): AcceptedReviewPreviewState | null {
		const targetSession = session ?? this.getReviewSession();
		const selectedSuggestion = this.store.getSelectedSuggestion();
		if (
			!targetSession ||
			this.hasLiveActionableSuggestions(targetSession.suggestions) ||
			!selectedSuggestion ||
			!this.isAcceptedReviewSuggestion(selectedSuggestion) ||
			!this.shouldShowUndoForSelectedSuggestion(selectedSuggestion.id)
		) {
			return null;
		}

		const acceptedSuggestions = targetSession.suggestions.filter((suggestion) => this.isAcceptedReviewSuggestion(suggestion));
		const currentIndex = acceptedSuggestions.findIndex((suggestion) => suggestion.id === selectedSuggestion.id);
		if (currentIndex === -1) {
			return null;
		}

		return {
			currentIndexLabel: `${currentIndex + 1} of ${acceptedSuggestions.length}`,
			title: "Review accepted changes",
		};
	}

	private getCompletedReviewPreviewState(session?: ReviewSession | null): CompletedReviewPreviewState | null {
		const completedSweep = this.getResolvedCompletedSweepState();
		const targetSession = session ?? this.getReviewSession();
		if (!completedSweep || !targetSession) {
			return null;
		}

		const { title } = this.resolveCompletedSweepOutcome(completedSweep);
		const reviewableSuggestions = targetSession.suggestions.filter((suggestion) =>
			this.isCompletedReviewSuggestion(suggestion),
		);
		if (reviewableSuggestions.length === 0) {
			return { title };
		}

		const selectedSuggestion = this.store.getSelectedSuggestion();
		const currentIndex = selectedSuggestion
			? reviewableSuggestions.findIndex((suggestion) => suggestion.id === selectedSuggestion.id)
			: -1;

		return {
			currentIndexLabel:
				currentIndex === -1 ? undefined : `${currentIndex + 1} of ${reviewableSuggestions.length}`,
			title,
		};
	}

	private getAdjacentAcceptedSuggestionId(
		direction: "next" | "previous",
		fromId?: string,
	): string | null {
		const session = this.getReviewSession();
		if (!session) {
			return null;
		}

		const acceptedSuggestions = session.suggestions.filter((suggestion) => this.isAcceptedReviewSuggestion(suggestion));
		if (acceptedSuggestions.length === 0) {
			return null;
		}

		const currentId = fromId ?? this.store.getState().selectedSuggestionId;
		const currentIndex = currentId
			? acceptedSuggestions.findIndex((suggestion) => suggestion.id === currentId)
			: -1;
		if (currentIndex === -1) {
			return acceptedSuggestions[0]?.id ?? null;
		}

		const nextIndex =
			direction === "next"
				? (currentIndex + 1) % acceptedSuggestions.length
				: (currentIndex - 1 + acceptedSuggestions.length) % acceptedSuggestions.length;
		return acceptedSuggestions[nextIndex]?.id ?? null;
	}

	private getAdjacentCompletedReviewSuggestionId(
		direction: "next" | "previous",
		fromId?: string,
	): string | null {
		const session = this.getReviewSession();
		if (!session) {
			return null;
		}

		const reviewableSuggestions = session.suggestions.filter((suggestion) =>
			this.isCompletedReviewSuggestion(suggestion),
		);
		if (reviewableSuggestions.length === 0) {
			return null;
		}

		const currentId = fromId ?? this.store.getState().selectedSuggestionId;
		const currentIndex = currentId
			? reviewableSuggestions.findIndex((suggestion) => suggestion.id === currentId)
			: -1;
		if (currentIndex === -1) {
			return reviewableSuggestions[0]?.id ?? null;
		}

		const nextIndex =
			direction === "next"
				? (currentIndex + 1) % reviewableSuggestions.length
				: (currentIndex - 1 + reviewableSuggestions.length) % reviewableSuggestions.length;
		return reviewableSuggestions[nextIndex]?.id ?? null;
	}

	private getPanelOnlyReviewStateForSession(session?: ReviewSession | null): PanelOnlyReviewState | null {
		const targetSession = session ?? this.getReviewSession();
		if (!targetSession) {
			return null;
		}

		const openSuggestions = targetSession.suggestions.filter((suggestion) => this.isSuggestionOpen(suggestion));
		if (openSuggestions.length === 0) {
			return null;
		}

		if (openSuggestions.some((suggestion) => this.canRevealSuggestionInManuscript(suggestion))) {
			return null;
		}

		const guidedSweep = this.getGuidedSweep();
		const unitLabel = this.registry.usesSceneTerminology(targetSession.notePath) ? "scene" : "note";
		const unitTitle = this.toTitleCase(unitLabel);
		const contextLabel = unitLabel === "scene"
			? this.formatSceneContextLabel(targetSession.notePath)
			: undefined;
		const progressLabel =
			guidedSweep && guidedSweep.notePaths.length > 1
				? `${unitTitle} ${guidedSweep.currentNoteIndex + 1} of ${guidedSweep.notePaths.length}`
				: undefined;

		return {
			contextLabel,
			description: `More notes further down ${unitLabel === "scene" ? "this scene" : "this note"}.`,
			progressLabel,
			remainingCount: openSuggestions.length,
			title: contextLabel ? `Continue review in ${contextLabel}` : `Continue review in this ${unitLabel}`,
			unitLabel,
		};
	}

	private getSceneReviewRecordByPath(notePath: string): SceneReviewRecord | null {
		return this.getSceneReviewRecords().find((record) => record.notePath === notePath) ?? null;
	}

	private isSweepableSceneRecord(record: SceneReviewRecord | null): boolean {
		if (!record || record.batchCount === 0 || record.status === "cleaned") {
			return false;
		}

		return record.pendingCount > 0 || record.unresolvedCount > 0 || record.deferredCount > 0;
	}

	private isSweepComplete(suggestions: ReviewSuggestion[]): boolean {
		return isSweepCompleteShared(suggestions);
	}

	private isSuggestionOpen(suggestion: ReviewSuggestion): boolean {
		return isSuggestionOpenShared(suggestion);
	}

	private getEffectiveSuggestionStatus(suggestion: ReviewSuggestion): ReviewSuggestion["status"] {
		return getEffectiveSuggestionStatusShared(suggestion);
	}

	private isAcceptedReviewSuggestion(suggestion: ReviewSuggestion): boolean {
		return suggestion.status === "accepted" && this.hasRevealableAcceptedRange(suggestion);
	}

	private isCompletedReviewSuggestion(suggestion: ReviewSuggestion): boolean {
		return isTerminalStatus(this.getEffectiveSuggestionStatus(suggestion));
	}

	private hasRevealableAcceptedRange(suggestion: ReviewSuggestion): boolean {
		if (this.hasResolvedRange(getSuggestionPrimaryTarget(suggestion))) {
			return true;
		}

		return this.hasResolvedRange(getSuggestionAnchorTarget(suggestion));
	}

	private getSuggestionHighlightTone(suggestion: ReviewSuggestion): "active" | "muted" {
		return suggestion.status === "accepted" ? "muted" : "active";
	}

	private clearActiveHighlights(): void {
		this.activeHighlightRange = null;
		this.activeAnchorHighlightRange = null;
		this.activeHighlightTone = "active";
	}

	private getResolvedOffsetRange(target?: ReviewTargetRef): OffsetRange | null {
		if (!target || !this.hasResolvedRange(target)) {
			return null;
		}

		return {
			start: target.startOffset as number,
			end: target.endOffset as number,
		};
	}

	private getActiveMoveAnchorDirection(suggestion: ReviewSuggestion | null): "above" | "below" | undefined {
		if (!suggestion || suggestion.operation !== "move") {
			return undefined;
		}

		const source = this.getResolvedOffsetRange(getSuggestionPrimaryTarget(suggestion));
		const anchor = this.getResolvedOffsetRange(getSuggestionAnchorTarget(suggestion));
		if (!source || !anchor) {
			return undefined;
		}

		return anchor.start < source.start ? "above" : "below";
	}

	private setDefaultHighlightForSelection(): void {
		if (this.store.getAppliedReview()) {
			return;
		}

		const selectedSuggestion = this.store.getSelectedSuggestion();
		if (!selectedSuggestion) {
			this.clearActiveHighlights();
			return;
		}

		if (selectedSuggestion.operation === "move") {
			const sourceRange = this.getResolvedOffsetRange(getSuggestionPrimaryTarget(selectedSuggestion));
			const anchorRange = this.getResolvedOffsetRange(getSuggestionAnchorTarget(selectedSuggestion));
			this.activeHighlightRange = sourceRange ?? anchorRange;
			this.activeAnchorHighlightRange = sourceRange && anchorRange ? anchorRange : null;
			this.activeHighlightTone = sourceRange ? this.getSuggestionHighlightTone(selectedSuggestion) : "anchor";
			return;
		}

		const target = this.getResolvedOffsetRange(getSuggestionPrimaryTarget(selectedSuggestion))
			? getSuggestionPrimaryTarget(selectedSuggestion)
			: getSuggestionAnchorTarget(selectedSuggestion);

		this.activeHighlightRange = this.getResolvedOffsetRange(target);
		this.activeAnchorHighlightRange = null;
		this.activeHighlightTone = this.getSuggestionHighlightTone(selectedSuggestion);
	}

	private async enterGuidedSweepHandoff(): Promise<void> {
		this.store.batch(() => {
			this.store.setAppliedReview(null);
			this.store.selectSuggestion(null);
		});
		this.clearActiveHighlights();
		this.syncActiveEditorDecorations();
	}

	private async enterCompletedSweepAudit(): Promise<void> {
		const completedSweep = this.getResolvedCompletedSweepState();
		if (completedSweep && !this.store.getCompletedSweep()) {
			this.store.setCompletedSweep(completedSweep);
		}

		await this.sessionOrchestrator.ensureCompletedSweepAuditSession();
		this.store.setAppliedReview(null);
		const suggestionId = this.getAdjacentCompletedReviewSuggestionId("next");
		this.store.selectSuggestion(suggestionId);
		await this.revealSelectedSuggestion();
	}

	private getResolvedCompletedSweepState(): CompletedSweepState | null {
		const completedSweep = this.store.getCompletedSweep();
		if (completedSweep) {
			return completedSweep;
		}

		if (this.store.getGuidedSweep()) {
			return null;
		}

		// Per-session completion is independent of other scenes' state: when the
		// user closes out every suggestion in the active session, advance to the
		// completion card immediately even if unrelated batches in other scenes
		// still have pending work. Without this, single-scene reviews never wrap.
		const currentSession = this.getReviewSession();
		if (currentSession && !this.hasLiveActionableSuggestions(currentSession.suggestions)) {
			return {
				batchId: this.getCurrentBatchId() ?? `session-complete:${currentSession.notePath}`,
				completedAt: Date.now(),
				currentNoteIndex: 0,
				notePaths: [currentSession.notePath],
				startedAt: currentSession.parsedAt,
				// `parsedAt` is when the note was parsed, not when the author
				// started revising, so this path has no duration to report.
				hasSweepStart: false,
				totalSuggestions: currentSession.suggestions.length,
			};
		}

		const remainingCount = this.getSceneReviewRecords()
			.filter((record) => record.batchCount > 0)
			.reduce((total, record) => total + record.pendingCount + record.unresolvedCount + record.deferredCount, 0);
		if (remainingCount > 0) {
			return null;
		}

		const latestCompletedSweep = this.registry
			.getSweepRegistryEntries()
			.find((entry) => entry.status === "completed");
		if (!latestCompletedSweep) {
			return null;
		}

		const notePaths =
			latestCompletedSweep.sceneOrder.length > 0
				? [...latestCompletedSweep.sceneOrder]
				: [...latestCompletedSweep.importedNotePaths];
		if (notePaths.length === 0) {
			return null;
		}

		const currentNoteIndex = Math.max(
			0,
			notePaths.findIndex((path) => path === latestCompletedSweep.currentNotePath),
		);

		return {
			batchId: latestCompletedSweep.batchId,
			completedAt: latestCompletedSweep.updatedAt,
			currentNoteIndex,
			notePaths,
			startedAt: latestCompletedSweep.importedAt,
			// importedAt is the canonical sweep start — openExistingSweep seeds a
			// guided sweep's startedAt from this same field.
			hasSweepStart: true,
			totalSuggestions: latestCompletedSweep.totalSuggestions,
		};
	}

	private getCompletedSweepDurationLabel(completedSweep: CompletedSweepState): string | undefined {
		return selectCompletedSweepDurationLabel(completedSweep);
	}


	private getReviewDecorationSnapshot(highlight: OffsetRange | null): Parameters<typeof syncReviewDecorations>[1] {
		const appliedReview = this.store.getAppliedReview();
		if (appliedReview && appliedReview.entries.length > 0) {
			return {
				highlights: appliedReview.entries.map((entry, index) => ({
					start: entry.start,
					end: entry.end,
					tone: index === appliedReview.currentIndex ? "applied-active" : "applied",
				})),
			};
		}

		return {
			highlights: [
				...(highlight
					? [
							{
								start: highlight.start,
								end: highlight.end,
								tone: this.activeHighlightTone,
							},
						]
					: []),
				...(this.activeAnchorHighlightRange
					? [
							{
								start: this.activeAnchorHighlightRange.start,
								end: this.activeAnchorHighlightRange.end,
								tone: "anchor" as const,
							},
						]
					: []),
			],
		};
	}

	private getSweepUnitLabel(count: number, notePath?: string): string {
		const singular = this.registry.usesSceneTerminology(notePath) ? "scene" : "note";
		return count === 1 ? singular : `${singular}s`;
	}

	private getNoteDisplayLabel(notePath: string): string {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		return file instanceof TFile ? file.basename : notePath.split("/").pop() ?? notePath;
	}

	private formatSceneContextLabel(notePath: string): string {
		return `Scene ${this.getNoteDisplayLabel(notePath).replace(/^[Ss]cene\s+/u, "")}`;
	}

	private toTitleCase(value: string): string {
		return value.charAt(0).toUpperCase() + value.slice(1);
	}

	private async focusEditorRange(
		start: number,
		end: number,
		tone: HighlightTone = "active",
	): Promise<void> {
		const context = this.getReviewNoteContext();
		if (!context) {
			return;
		}

		this.anchors.clearHighlights();
		await this.focusReviewLeaf(context.view);
		this.activeHighlightRange = { start, end };
		this.activeHighlightTone = tone;
		const from = context.view.editor.offsetToPos(start);
		const to = context.view.editor.offsetToPos(end);
		context.view.editor.setSelection(from, to);
		context.view.editor.scrollIntoView({ from, to }, true);
		context.view.editor.focus();
		this.ensureToolbarViewportClearance(start);
		this.syncActiveEditorDecorations();
	}

	private ensureToolbarViewportClearance(start: number): void {
		const editorView = this.getActiveEditorView();
		if (!editorView) {
			return;
		}

		const coords = editorView.coordsAtPos(start);
		const scrollRect = editorView.scrollDOM.getBoundingClientRect();
		if (!coords) {
			return;
		}

		const topPadding = 110;
		const topOffset = coords.top - scrollRect.top;
		if (topOffset < topPadding) {
			editorView.scrollDOM.scrollTop -= topPadding - topOffset;
		}
		this.toolbarOverlay.scheduleReposition();
	}

	private async focusReviewLeaf(view: MarkdownView): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType("markdown").find((candidate) => candidate.view === view);
		if (!leaf) {
			return;
		}

		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	private async loadPluginData(): Promise<void> {
		const rawSavedData = (await this.loadData()) as unknown;
		const savedData = migratePluginData(rawSavedData);
		this.registry.load(savedData);
		this.reviewerDirectory.setProfiles(savedData.reviewerProfiles);
		this.reviewerDirectory.setPassAssignments(this.registry.getPassAssignments());
		this.registry.rebuildReviewerStatsFromSignals();
	}

	// Trailing-debounce around saveData() so bursty workflows (batch import,
	// bulk reviewer reassignment, rapid star toggles) coalesce into a single
	// JSON write. Callers still await savePluginData() and get a promise that
	// resolves only after the write that covers their request completes.
	private readonly pluginDataSaver = new DebouncedSaver(
		() => this.registry.write(this.reviewerDirectory.getProfiles(), (data) => this.saveData(data)),
		300,
	);

	// Coalesces per-keystroke editor-change events into a single trailing
	// resync. 120ms keeps the response feeling immediate while folding even
	// fast typing into one batch. Cancelled in onunload — running a resync
	// against torn-down state is pointless and risks stale references.
	private readonly editorChangeResyncDebouncer = new TrailingDebouncer(
		() => this.resyncSessionForActiveNote(),
		120,
	);

	// An author who does not trust Clean removes review blocks by deleting them,
	// or deletes the note. The inventory is only ever rebuilt from the notes on
	// disk, so nothing is lost, but until a full scan runs the registry still
	// shows the batch as resumable and the panel can offer a scene with nothing
	// left to review. Rescanning on delete closes that window; deletes are rare
	// and a folder delete coalesces into one scan.
	private reportHiddenFeedback: () => boolean = () => false;

	private readonly inventoryRescanDebouncer = new TrailingDebouncer(
		() => {
			if (this.movingReviews) return;
			if (this.reconnection.busy || this.backgroundScan) { this.inventoryRescanDebouncer.schedule(); return; }
			this.backgroundScan = this.registry.syncSceneInventory().then(() => { this.reportHiddenFeedback(); this.refreshReviewPanel(); })
				.catch(() => { new Notice("Could not refresh review inventory. Check sync."); })
				.finally(() => { this.backgroundScan = undefined; });
		},
		500,
	);

	private async savePluginData(): Promise<void> {
		await this.pluginDataSaver.request();
	}

	async flushPluginDataSave(): Promise<void> {
		await this.pluginDataSaver.flush();
	}

	private async syncSceneReviewIndex(): Promise<void> {
		await this.registry.syncSceneInventory();
	}

	// Review tracking is keyed by note path. Move it with the file so a
	// retitled scene keeps its counts and the panel never points at a path
	// that no longer exists.
	/** A scene can gain or lose its feedback by its ID or class. Looks at saved places only: this runs at every save. */
	private handleNotePropertiesChanged(path: string): void {
		const reviews = this.importEngine.externalReviews;
		if (!reviews?.isReviewedPlace(path)) return;
		const isServed = reviews.blocksFor(path, this.registry.getSceneIdForNotePath(path)).length > 0;
		const record = this.getSceneReviewRecordByPath(path);
		const tracked = record?.batchIds.filter((id) => this.registry.isSeparateReviewPass(id)) ?? [];
		// Feedback written in the note itself stays tracked without being served.
		const isStale = tracked.length > 0 ? !isServed && tracked.some((id) => !record?.alsoInNote?.includes(id)) : isServed && this.isManuscriptTargetPath(path);
		if (!this.reportHiddenFeedback() && !isStale) return;
		this.resyncSessionForActiveNote();
		this.inventoryRescanDebouncer.schedule();
	}

	private async handleNoteRenamed(oldPath: string, newPath: string): Promise<void> {
		// A scene moved into or out of Cut loses or regains its feedback.
		this.inventoryRescanDebouncer.schedule();
		const changed = await this.registry.renameNotePath(oldPath, newPath);
		this.store.renameNotePath(oldPath, newPath);
		if (!changed) {
			return;
		}
		await this.registry.refreshActiveBookScope();
		this.resyncSessionForActiveNote();
		this.refreshReviewPanel();
		this.refreshEditorialismPanel();
	}

	async openSceneNote(notePath: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		if (!(file instanceof TFile)) {
			new Notice("Scene note not found.");
			return;
		}

		await this.app.workspace.openLinkText(notePath, "", false);
	}

	async startOrResumeReviewForNote(notePath: string, origin?: "studio"): Promise<void> {
		// Word's guided review starts through the ordinary sweep, without the bridge's origin.
		if (origin === "studio" || this.app.workspace.getMostRecentLeaf()?.view.getViewType() === "radial-timeline-writing-studio") {
			// Preserve the Studio tab. A deferred Markdown leaf also has a file in its saved state.
			const workspace = this.app.workspace;
			const existing = workspace.getLeavesOfType("markdown").find(leaf => leaf.getViewState().state?.file === notePath);
			if (existing) {
				await workspace.revealLeaf(existing);
				workspace.setActiveLeaf(existing, { focus: true });
			} else {
				await workspace.openLinkText(notePath, "", true);
			}
		} else {
			await this.openSceneNote(notePath);
		}
		const context =
			this.getNoteContextByPath(notePath) ??
			(this.getActiveNoteContext()?.filePath === notePath ? this.getActiveNoteContext() : null);
		if (!context) {
			new Notice("Could not open the next note for review.");
			return;
		}

		await this.sessionOrchestrator.parseReviewContext(context, true);
	}

	// Opens a scene's review and selects one edit in it. Ids are fixed by the
	// edit's place in the review block, so they survive the session rebuild.
	async openReviewSuggestion(notePath: string, suggestionId: string, origin?: "studio"): Promise<void> {
		await this.startOrResumeReviewForNote(notePath, origin);
		const session = this.getCurrentReviewSession();
		if (session?.notePath !== notePath || !session.suggestions.some((suggestion) => suggestion.id === suggestionId)) {
			new Notice("That edit is no longer in this scene's review.");
			return;
		}
		await this.reviewActions.selectSuggestion(suggestionId);
	}

	// Every Clean entry point routes through here. There are four — the panel's
	// per-scene Clean, the Recent Reviews per-batch Clean, the header's clean-all,
	// and the settings bulk actions — and settings was the only one that asked
	// before writing to a manuscript.
	private async confirmReviewBlockRemoval(description: string): Promise<boolean> {
		const choice = await openEditorialistChoiceModal(this.app, {
			title: "Clean review blocks?",
			description: `${description} Accepted edits and saved history stay in place.`,
			choices: [
				{ label: "Clean review blocks", value: "confirm" },
				{ label: "Cancel", value: "cancel" },
			],
		});
		return choice === "confirm";
	}

	async cleanSceneReviewNote(notePath: string): Promise<void> {
		// The panel's per-scene Clean writes to a manuscript note, so it confirms
		// like every other cleanup does. Settings' bulk cleanups already gate on
		// confirmDestructiveAction; this single-scene path was the one destructive
		// action in the product that fired straight off the click.
		// Offered on a finished scene only, so it cleans only while the scene is finished.
		const sceneName = notePath.split("/").pop()?.replace(/\.md$/i, "")?.trim() || notePath;
		const confirmed = await this.confirmSceneCleanup(
			() => this.getSceneReviewRecords().filter((record) => record.notePath === notePath && record.status === "completed" && this.canCleanScene(notePath)),
			async (scenes) => {
				if (scenes.length === 0) {
					this.refreshReviewPanel();
					new Notice(`No completed ${this.getSweepUnitLabel(2, notePath)} were ready for cleanup.`);
					return false;
				}
				return this.confirmReviewBlockRemoval(`This removes the imported review blocks from “${sceneName}”.`);
			},
			true,
		);
		if (!confirmed) {
			return;
		}

		const outcome = await this.clearConfirmedScenes(confirmed);
		if (!outcome) return;
		const { removedCount, skippedUnfencedCount } = outcome;
		// An unfenced stamped block is reported, never quietly tolerated: the note
		// still holds a review block the user believes was just cleaned.
		const skippedSuffix = describeUnremovedBlocksSuffix(skippedUnfencedCount);
		new Notice(
			(removedCount > 0
				? `Cleaned ${removedCount} imported review block${removedCount === 1 ? "" : "s"} from this note.`
				: "No imported review blocks were found in this note.") + skippedSuffix,
		);
	}

	// `confirm` asks Settings' own question, and only when there is feedback to
	// clear. Null when the author chose to keep it, or was already told the result.
	private async cleanupSceneReviewNotes(candidates: () => readonly SceneReviewRecord[], confirm: () => Promise<boolean>, finishedOnly: boolean): Promise<CleanupOutcome | null> {
		const confirmed = await this.confirmSceneCleanup(() => candidates().filter(record => this.canCleanScene(record.notePath)), async (scenes) => {
			return scenes.length === 0 || confirm();
		}, finishedOnly);
		return confirmed && this.clearConfirmedScenes(confirmed);
	}

	// Settings' two clean-ups work on the active book, whichever books its Core tab
	// lists: only that book's decisions can be recorded before feedback goes.
	async cleanupCompletedSceneReviewNotes(confirm: () => Promise<boolean>): Promise<CleanupOutcome | null> {
		return this.cleanupSceneReviewNotes(() => this.getSceneReviewRecords({ activeBookOnly: true }).filter((record) => record.status === "completed"), confirm, true);
	}

	// Clears every tracked scene, finished or not, as its question says.
	async cleanupAllSceneReviewNotes(confirm: () => Promise<boolean>): Promise<CleanupOutcome | null> {
		return this.cleanupSceneReviewNotes(() => this.getSceneReviewRecords({ activeBookOnly: true }).filter((record) => record.batchCount > 0), confirm, false);
	}

	// A contributor's imported passes, newest first, labelled for choosing one.
	listContributorPasses(reviewerId: string): Array<{ batchId: string; label: string }> {
		const batchIds = new Set(this.registry.getReviewerBatchIds(reviewerId));
		return this.getSweepRegistryEntries()
			.filter((entry) => batchIds.has(entry.batchId))
			.sort((a, b) => b.importedAt - a.importedAt)
			.map((entry) => {
				const scenes = entry.sceneOrder.length;
				const date = new Date(entry.importedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
				return { batchId: entry.batchId, label: `Imported ${date} · ${scenes} ${scenes === 1 ? "scene" : "scenes"}${entry.activeBookLabel ? ` · ${entry.activeBookLabel}` : ""}` };
			});
	}

	// Credits one imported pass to another contributor. The review blocks in
	// the scenes are left as they are, so every decision saved on them stays;
	// the pass's entry records who it is from, the notes read that way from
	// now on, and the pass's stats move with it.
	async movePassToContributor(batchId: string, reviewerId: string): Promise<void> {
		await this.registry.updateSweepRegistry(batchId, { contributorId: reviewerId }, { persist: false });
		this.reviewerDirectory.setPassAssignments(this.registry.getPassAssignments());
		this.registry.reassignReviewerSignalsForPass(batchId, reviewerId);
		this.registry.rebuildReviewerStatsFromSignals();
		await this.savePluginData();
		this.resyncSessionForActiveNote();
		await this.refreshPlanViews();
	}

	// Copies a prompt asking an AI to turn directives into a review batch of
	// concrete edits; the reply comes back through the normal import. Every
	// open passage is quoted with the paragraph around it from the current
	// text, so the AI can write verbatim Originals.
	// Hands a whole editorialism to the AI in one prompt: every unfinished
	// directive carrying a decision or a question from the author. The
	// one-directive "Draft fixes" is the same prompt with one item.
	async copyEditorialismHandoff(editorialism: Editorialism): Promise<void> {
		const items = handoffItems(editorialism);
		if (items.length === 0) {
			new Notice("Record a decision or ask a question on a directive first — the hand-off sends those.");
			return;
		}
		await this.copyDirectiveFixPrompt(items);
	}

	async copyDirectiveFixPrompt(items: readonly EditorialismItem[]): Promise<void> {
		const directives = [];
		const manuscriptFiles = this.getManuscriptFiles();
		for (const item of items) {
			const passages: DirectiveFixPassage[] = [];
			for (const anchor of item.anchors.filter((candidate) => !isAnchorRetired(candidate.status))) {
				const file = this.anchors.resolveAnchorSceneFile(anchor, item);
				const text = file ? this.resolveOpenNoteText(file.path) ?? await this.app.vault.cachedRead(file) : null;
				const location = text === null ? null : locateAnchor(text, anchor);
				const paragraph = text !== null && location && isLocated(location) ? paragraphAround(text, location) : null;
				const sceneId = file ? getSceneIdForFile(this.app, file) ?? null : null;
				passages.push({
					sceneLabel: file?.basename ?? (anchor.scene ? `Scene ${anchor.scene}` : "Unknown scene"),
					sceneId,
					noteName: file && !sceneId ? noteRouteName(file, manuscriptFiles) : null,
					fragment: anchor.closing ? `${anchor.opening}" → "${anchor.closing}` : anchor.opening,
					paragraph: text !== null && paragraph ? text.slice(paragraph.start, paragraph.end).trim() : null,
				});
			}
			directives.push({
				text: displayDirectiveText(item.text),
				scope: item.scope?.raw ?? null,
				decision: item.decision ?? null,
				question: item.question ?? null,
				needsDecision: needsDecision(item),
				passages,
			});
		}
		const prompt = buildDirectiveFixPrompt(directives, this.gatherReviewTemplateContext());
		await this.copyTextToClipboard(
			prompt,
			"Prompt copied. Paste it to your AI, then import its reply as feedback.",
			"Could not copy the prompt.",
		);
	}

	private async copyReviewTemplateToClipboard(selectedText?: string, routes?: ReviewTemplateContext): Promise<void> {
		const context = routes ?? this.gatherReviewTemplateContext();
		const template = buildReviewTemplate(selectedText, context);
		await this.copyTextToClipboard(template, "Review template copied", "Could not copy the review template.");
	}

	// Collects the active book label, the active note's scene id (if any), the
	// full list of scene ids in the active book, and the names of manuscript
	// notes that have no id — so the copied prompt gives the AI a concrete set
	// of valid SceneIds and Notes. Without this, AIs invent plausible-looking
	// ids (e.g. `scn_eb08b7ef`) that fail to route, and a book of plain chapter
	// notes gets no way to place a memo at all.
	private gatherReviewTemplateContext(): ReviewTemplateContext {
		const scope = this.registry.getActiveBookScopeInfo();
		const activeFile = this.app.workspace.getActiveFile();
		const sceneIds: { id: string; title: string }[] = [];
		const noteNames: string[] = [];
		let activeSceneId: string | null = null;
		let activeNoteName: string | null = null;

		// Legacy installations with no target and no book folder would otherwise
		// list every note in the vault.
		const manuscriptFiles = scope.sourceFolder || scope.target ? this.getManuscriptFiles() : [];
		const seenIds = new Set<string>();
		for (const file of manuscriptFiles) {
			const sceneId = getSceneIdForFile(this.app, file);
			if (!sceneId) {
				noteNames.push(noteRouteName(file, manuscriptFiles));
				continue;
			}
			if (seenIds.has(sceneId)) {
				continue;
			}
			seenIds.add(sceneId);
			sceneIds.push({ id: sceneId, title: file.basename });
		}
		sceneIds.sort((left, right) => left.title.localeCompare(right.title, undefined, { numeric: true }));
		noteNames.sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));

		if (activeFile && isSceneNoteForScope(this.app, activeFile, scope, this.getCutFolderOverride())) {
			activeSceneId = getSceneIdForFile(this.app, activeFile) ?? null;
			if (!activeSceneId && manuscriptFiles.some((file) => file.path === activeFile.path)) {
				activeNoteName = noteRouteName(activeFile, manuscriptFiles);
			}
		}

		return {
			bookLabel: scope.label,
			activeSceneId,
			activeNoteName,
			sceneIds,
			noteNames,
		};
	}

	async copyTextToClipboard(
		text: string,
		successMessage = "Copied to clipboard",
		errorMessage = "Could not copy to the clipboard.",
	): Promise<boolean> {
		if (!navigator.clipboard?.writeText) {
			new Notice("Clipboard access is not available in this environment.");
			return false;
		}

		try {
			await navigator.clipboard.writeText(text);
			new Notice(successMessage);
			return true;
		} catch {
			new Notice(errorMessage);
			return false;
		}
	}

	private async persistContributorProfilesIfNeeded(): Promise<void> {
		if (!this.reviewerDirectory.consumeDidChange()) {
			return;
		}

		await this.savePluginData();
	}

	// Recent Reviews' per-row Clean lands here. A row collapses every import
	// pass against one scene, so it can carry more than one uncleaned batch —
	// they are confirmed together, as the single gesture the user made, rather
	// than prompting once per batch.
	async cleanupReviewBatchesById(batchIds: readonly string[]): Promise<void> {
		if (batchIds.length === 0) {
			return;
		}
		const confirmed = await this.confirmPassCleanup(() => batchIds, (passes) => {
			const sceneCount = countPassScenes(passes);
			const scenes = `${sceneCount} ${sceneCount === 1 ? "scene" : "scenes"}`;
			return this.confirmReviewBlockRemoval(passes.length === 1
				? `This removes this pass's imported review blocks from ${scenes}.`
				: `This removes the imported review blocks of ${passes.length} passes from ${scenes}.`);
		});
		if (confirmed.length === 0) {
			return;
		}
		for (const batchId of confirmed) {
			await this.batchProcessor.cleanupReviewBatchById(batchId);
		}
		// Refresh so the Recent Reviews row that triggered this (and its Clean
		// action) reflects the now-cleaned batches immediately.
		this.refreshReviewPanel();
	}

	async cleanupCompletedSweepReviewBlocks(): Promise<void> {
		await this.batchProcessor.cleanupCompletedSweepReviewBlocks();
	}

	async removeImportedReviewBlocksInCurrentNote(): Promise<void> {
		await this.batchProcessor.removeImportedReviewBlocksInCurrentNote();
	}
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

// A source whose work could not be read: every source ("all"), every source of
// one kind, or one note or editorialism.
type HeldSource = { kind: "all" } | { kind: WorkCandidate["kind"]; path?: string };

export interface RevisionWorkRead {
	candidates: WorkCandidate[];
	warnings: string[];
	held: HeldSource[];
}

export interface BookWorkRead {
	folder: string;
	label: string;
	active: boolean;
	work: RevisionWorkRead;
}
