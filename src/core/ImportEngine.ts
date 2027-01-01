import type { ExternalReviewStore } from "../services/ExternalReviewStore";
import { passReviewerType } from "./ContributorIdentity";
import { ReviewMutationScope } from "./review/ReviewMutationScope";
import { manuscriptScopeKey, resolveManuscriptTarget } from "./ManuscriptTarget";
import { saveOpenEditors } from "../services/SaveOpenEditors";
import { normalizePath, TFile, type App } from "obsidian";
import {
	getSuggestionPrimaryTarget,
	isMoveSuggestion,
} from "./OperationSupport";
import {
	appendBlockToNote,
	createReviewBlock,
	normalizeImportedReviewText,
	stripAllReviewBlocks,
} from "./ReviewBlockFormat";
import {
	getActiveNoteScopeRoot,
	getSceneIdForFile,
	isPathInFolderScope,
	isSceneClassFile,
	matchesNoteName,
	matchesSceneId,
	isSceneNoteForScope,
	type ActiveBookScopeInfo,
} from "./VaultScope";
import { countNormalizedMatches, findExactMatches } from "./TextMatching";
import { formatAnchorBody } from "./EditorialismParser";
import type { MatchEngine } from "./MatchEngine";
import type { SuggestionParser } from "./SuggestionParser";
import {
	isExternalReviewPass,
	type ReviewImportBatch,
	type ReviewImportNoteGroup,
	type ReviewImportSuggestionResult,
	type ReviewImportSummary,
	type ReviewProposedCorrection,
	type ReviewRouteStrategy,
	type ReviewUnroutedMemo,
} from "../models/ReviewImport";
import type {
	CondenseTargetAnchorPair,
	ParsedReviewDocument,
	ReviewSuggestion,
	ReviewSuggestionRouting,
	SceneMemo,
	SupportedReviewOperationType,
} from "../models/ReviewSuggestion";

interface ResolvedFileMatch {
	file?: TFile;
	reason: string;
	status: "resolved" | "mismatch" | "unresolved";
	strategy: ReviewRouteStrategy;
}

interface ReviewMetadata {
	model?: string;
	provider?: string;
	reviewer: string;
	reviewerType: ReviewSuggestion["contributor"]["reviewerType"];
}

interface InspectBatchOptions {
	activeNotePath?: string;
	// suggestion.id → target note path. Author-confirmed re-targets for entries
	// whose declared SceneId pointed at the wrong scene. Suggestion ids are
	// deterministic for identical raw text, so the map survives a re-parse.
	correctedTargets?: ReadonlyMap<string, string>;
}

interface TextMatchCounts {
	exactCount: number;
	normalizedCount: number;
}

// How long an import waits for Obsidian to re-read a note it just wrote.
const FILE_CACHE_SETTLE_MS = 2000;
const FILE_CACHE_POLL_MS = 10;


// An import that stopped after writing and could not take every block out again.
export class IncompleteRollbackError extends Error {}

export class ImportEngine {
	externalReviews?: ExternalReviewStore;

	private async importExternal(batch: ReviewImportBatch): Promise<ReviewImportNoteGroup[]> {
		if (!this.externalReviews) throw new Error("Review storage is unavailable.");
		const scope = await this.resolveBookScope();
		const groups = batch.groups.filter(group => group.isReady);
		if (!groups.length) return [];
		const ids = new Map<string, number>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (!isSceneNoteForScope(this.app, file, scope, this.getCutFolderOverride())) continue;
			const key = getSceneIdForFile(this.app, file)?.trim().toLowerCase();
			if (key) ids.set(key, (ids.get(key) ?? 0) + 1);
		}
		const scenes = groups.map(group => {
			const file = this.app.vault.getAbstractFileByPath(group.filePath);
			if (!(file instanceof TFile)) throw new Error("A scene is missing. Preview the review again.");
			const sceneId = getSceneIdForFile(this.app, file)?.trim();
			if (!isSceneNoteForScope(this.app, file, scope, this.getCutFolderOverride()) || (sceneId && ids.get(sceneId.toLowerCase()) !== 1)) {
				throw new Error("Check the scene folder and any duplicate IDs in " + file.path + ". No scenes were changed.");
			}
			return { path: file.path, sceneId, block: this.serializeGroup(batch.batchId, batch.createdAt, group, true) };
		});
		await this.validateImportTarget(batch);
		const receipt = await this.externalReviews.create({
			batchId: batch.batchId, importedAt: batch.createdAt, bookFolder: scope.sourceFolder?.trim() ? normalizePath(scope.sourceFolder.trim()).replace(/\/+$/, "") : "", scenes,
		});
		try {
			await this.validateImportTarget(batch);
		} catch (error) {
			const outcome = await this.externalReviews.rollback(receipt).catch((failure: unknown) => {
				console.error("Editorialist: the review file of a stopped import could not be removed", failure);
				return "kept-changed" as const;
			});
			if (outcome === "kept-changed" || outcome === "not-created") {
				throw new IncompleteRollbackError("The book changed. A review file remains in Editorialist/Reviews. Check it before importing again.");
			}
			throw error;
		}
		return groups;
	}

	constructor(
		private readonly app: App,
		private readonly parser: SuggestionParser,
		private readonly matchEngine: MatchEngine,
		// The configured manuscript/book folder ("" when unset). Used as the
		// scope root when Radial Timeline is not driving the active book, so
		// non-RT authors get the same book-bounded routing. Defaults to unset so
		// existing call sites and tests need no change.
		private readonly getConfiguredBookFolder: () => string = () => "",
		private readonly getSelectedScope?: () => Promise<ActiveBookScopeInfo>,
		private readonly getCutFolderOverride: () => string = () => "",
	) {}

	parseBatch(rawText: string): ParsedReviewDocument {
		const normalizedText = normalizeImportedReviewText(rawText);
		return this.parser.parse(normalizedText ?? rawText);
	}

	async inspectBatch(rawText: string, options?: InspectBatchOptions): Promise<ReviewImportBatch> {
		const normalizedBatchText = normalizeImportedReviewText(rawText) ?? rawText.trim();
		// Recognize passes imported before Word supplied comment IDs.
		const contentHash = this.createContentHash(normalizedBatchText.replace(/^(=== MEMO ===\r?\n)WordCommentId: [A-Za-z0-9_-]+\r?\n/gm, "$1"));
		const createdAt = Date.now();
		const parsedDocument = this.parseBatch(rawText);
		const results: ReviewImportSuggestionResult[] = [];
		const bookScope = await this.resolveBookScope();
		const markdownFiles = this.app.vault.getMarkdownFiles().filter((file) => isSceneNoteForScope(this.app, file, bookScope, this.getCutFolderOverride()));
		const scopeFiles = this.getActiveBookScopeFiles(options?.activeNotePath, markdownFiles, bookScope);
		const noteTextCache = new Map<string, string>();

		const activeNotePath = options?.activeNotePath;
		const correctedTargets = options?.correctedTargets;
		for (const suggestion of parsedDocument.suggestions) {
			results.push(
				await this.inspectSuggestion(
					suggestion,
					markdownFiles,
					scopeFiles,
					noteTextCache,
					bookScope.sourceFolder,
					activeNotePath,
					correctedTargets,
				),
			);
		}

		const groups = this.buildGroups(results);
		const unroutedMemos = this.routeMemosToGroups(
			parsedDocument.memos,
			groups,
			markdownFiles,
			scopeFiles,
			bookScope.sourceFolder,
			activeNotePath,
		);
		const summary = this.buildSummary(results, groups, parsedDocument.memos.length, unroutedMemos.length);

		return {
			targetSnapshot: { key: manuscriptScopeKey(bookScope), label: bookScope.label, paths: markdownFiles.map((file) => file.path).sort(), unavailableReason: bookScope.unavailableReason },
			batchId: `${this.externalReviews ? "external-" : ""}batch-${createdAt.toString(36)}-${contentHash.slice(0, 8)}`,
			contentHash,
			createdAt,
			rawText,
			results,
			groups,
			unroutedMemos,
			summary,
		};
	}

	/**
	 * Writes the batch's review blocks. A throw leaves the scenes as they were,
	 * except an IncompleteRollbackError, which means some blocks stayed.
	 */
	async importBatch(batch: ReviewImportBatch): Promise<ReviewImportNoteGroup[]> {
		await this.validateImportTarget(batch);
		if (this.externalReviews || isExternalReviewPass(batch.batchId)) {
			if (!isExternalReviewPass(batch.batchId)) throw new Error("Preview the review again before importing it.");
			return this.importExternal(batch);
		}
		const importedGroups: ReviewImportNoteGroup[] = [];
		const transaction = new ReviewMutationScope();
		try {
			for (const group of batch.groups) {
				if (!group.isReady) continue;
				const file = this.app.vault.getAbstractFileByPath(group.filePath);
				if (!(file instanceof TFile)) throw new Error("An import destination is unavailable. Preview the import again.");
				const block = this.serializeGroup(batch.batchId, batch.createdAt, group);
				await saveOpenEditors(this.app, file.path);
				await this.validateImportTarget(batch);
				let before = "", after = "";
				await this.app.vault.process(file, (currentText) => {
					before = currentText;
					after = appendBlockToNote(currentText, block);
					return after;
				});
				transaction.onRollback(async () => {
					await saveOpenEditors(this.app, file.path);
					await this.app.vault.process(file, (currentText) => {
						if (currentText !== after) throw new Error("The note changed during import.");
						return before;
					});
				});
				importedGroups.push(group);
			}
			await this.validateImportTarget(batch);
		} catch (error) {
			if (!await transaction.rollback()) throw new IncompleteRollbackError("Import stopped and some review blocks could not be rolled back because their notes changed. Inspect the import destinations before retrying.");
			throw error;
		}
		return importedGroups;
	}

	private async inspectSuggestion(
		suggestion: ReviewSuggestion,
		markdownFiles: TFile[],
		scopeFiles: TFile[],
		noteTextCache: Map<string, string>,
		declaredScopeFolder: string | null,
		activeNotePath?: string,
		correctedTargets?: ReadonlyMap<string, string>,
	): Promise<ReviewImportSuggestionResult> {
		const resolvedFileMatch = await this.resolveFileForSuggestion(
			suggestion,
			markdownFiles,
			scopeFiles,
			noteTextCache,
			declaredScopeFolder,
			activeNotePath,
			correctedTargets,
		);

		if (!resolvedFileMatch.file) {
			return {
				suggestion,
				routeStatus: resolvedFileMatch.status,
				routeStrategy: resolvedFileMatch.strategy,
				routeReason: resolvedFileMatch.reason,
				verificationStatus: "note_unresolved",
				verificationReason: "Target note is unresolved.",
			};
		}

		const resolvedFile = resolvedFileMatch.file;
		const noteText = await this.readNoteText(resolvedFile, noteTextCache);
		const matchedSuggestion = this.matchEngine.matchSuggestion(noteText, suggestion);
		const verification = this.classifyVerification(matchedSuggestion);

		const proposedCorrection =
			resolvedFileMatch.strategy === "declared_scene_id" && verification.status === "none"
				? await this.detectProposedCorrection(suggestion, resolvedFile, scopeFiles, noteTextCache)
				: undefined;

		return {
			suggestion: matchedSuggestion,
			resolvedPath: resolvedFile.path,
			resolvedNoteTitle: resolvedFile.basename,
			routeStatus: resolvedFileMatch.status,
			routeStrategy: resolvedFileMatch.strategy,
			routeReason: resolvedFileMatch.reason,
			verificationStatus: verification.status,
			verificationReason: verification.reason,
			proposedCorrection,
		};
	}

	// The declared SceneId resolved to exactly one scene, but the quoted text
	// is not there. If that same verbatim text lives in exactly one OTHER scene
	// in the active book, the AI almost certainly stamped a stale/wrong id.
	// Reuse the existing exact+unique inference gate so a near-duplicate passage
	// across scenes never produces a false correction.
	private async detectProposedCorrection(
		suggestion: ReviewSuggestion,
		declaredFile: TFile,
		scopeFiles: TFile[],
		noteTextCache: Map<string, string>,
	): Promise<ReviewProposedCorrection | undefined> {
		const inferred = await this.inferFileForSuggestion(suggestion, scopeFiles, noteTextCache);
		if (
			!inferred?.file ||
			inferred.strategy !== "inferred_exact" ||
			inferred.file.path === declaredFile.path
		) {
			return undefined;
		}

		const declaredSceneId = suggestion.routing?.sceneId?.trim() || undefined;
		return {
			declaredSceneId,
			declaredPath: declaredFile.path,
			declaredNoteTitle: declaredFile.basename,
			targetPath: inferred.file.path,
			targetNoteTitle: inferred.file.basename,
			targetSceneId: getSceneIdForFile(this.app, inferred.file),
			reason: `Declared ${
				declaredSceneId ? `SceneId ${declaredSceneId}` : "scene"
			} resolves to ${declaredFile.basename}, but the quoted text was not found there. It matches exactly and uniquely in ${inferred.file.basename}.`,
		};
	}

	private async resolveFileForSuggestion(
		suggestion: ReviewSuggestion,
		markdownFiles: TFile[],
		scopeFiles: TFile[],
		noteTextCache: Map<string, string>,
		declaredScopeFolder: string | null,
		activeNotePath?: string,
		correctedTargets?: ReadonlyMap<string, string>,
	): Promise<ResolvedFileMatch> {
		const correctedPath = correctedTargets?.get(suggestion.id);
		if (correctedPath && !markdownFiles.some((file) => file.path === correctedPath)) {
			return { status: "unresolved", strategy: "unresolved", reason: "The corrected destination is outside the manuscript target." };
		}
		if (correctedPath) {
			const correctedFile = this.app.vault.getAbstractFileByPath(correctedPath);
			if (correctedFile instanceof TFile && markdownFiles.some((file) => file.path === correctedFile.path)) {
				return {
					file: correctedFile,
					status: "resolved",
					strategy: "corrected_target",
					reason: `Re-targeted by author to ${correctedFile.basename}.`,
				};
			}
		}

		const declared = this.resolveDeclaredRoute(suggestion.routing, markdownFiles, declaredScopeFolder);
		if (declared.match) {
			return declared.match;
		}
		const sceneIdFailureReason = declared.sceneIdFailureReason;

		const inferredMatch = await this.inferFileForSuggestion(suggestion, scopeFiles, noteTextCache);
		if (inferredMatch) {
			return {
				...inferredMatch,
				reason: this.combineRoutingReasons(sceneIdFailureReason, inferredMatch.reason),
			};
		}

		// Fallback: use the active note when nothing else routes the suggestion.
		// Common case: AI emits descriptive Targets for CONDENSE/CUT/MOVE that don't anchor in scene text,
		// or hallucinated SceneIds. The user is reviewing the active scene — route the suggestion there
		// so it surfaces in the embed and side panel as advisory rather than getting silently dropped.
		const activeFallback = this.resolveActiveNoteFallback(activeNotePath, scopeFiles);
		if (activeFallback) {
			return {
				file: activeFallback,
				status: "resolved",
				strategy: "fallback_active_note",
				reason: this.combineRoutingReasons(
					sceneIdFailureReason,
					`Routed to the active note (${activeFallback.basename}) as a fallback; verify the suggestion manually.`,
				),
			};
		}

		if (sceneIdFailureReason) {
			return {
				status: "unresolved",
				strategy: "declared_scene_id",
				reason: this.combineRoutingReasons(
					sceneIdFailureReason,
					scopeFiles.length > 0
						? "No Path, Note, or safe inferred scene match could be resolved."
						: "No Path or Note hint could be resolved, and no active-book scene scope was available for inferred matching.",
				),
			};
		}

		return {
			status: "unresolved",
			strategy: "unresolved",
			reason:
				scopeFiles.length > 0
					? "No SceneId, Path, Note, or safe inferred scene match could be resolved."
					: "No SceneId, Path, or Note hint could be resolved, and no active-book scene scope was available for inferred matching.",
		};
	}

	// The declared-routing half of resolution, shared by suggestions and memos:
	// SceneId first, then Path / Note / Scene name hints. Returns the match when
	// one hint lands, or the SceneId failure to fold into whatever the caller
	// tries next (inference and the active-note fallback for a suggestion;
	// nothing for a memo, which has no prose to infer from).
	private resolveDeclaredRoute(
		routing: ReviewSuggestionRouting | undefined,
		markdownFiles: TFile[],
		declaredScopeFolder: string | null,
	): { match: ResolvedFileMatch | null; sceneIdFailureReason: string | null } {
		const sceneId = routing?.sceneId?.trim();
		let sceneIdFailureReason: string | null = null;

		if (sceneId) {
			// Draft copies retain scene IDs. Resolve identity inside the selected
			// book, never by whichever sibling the vault happens to enumerate first.
			const sceneMatches = markdownFiles.filter((file) =>
				this.isWithinDeclaredScope(file, declaredScopeFolder) && this.matchesSceneId(file, sceneId),
			);
			if (sceneMatches.length > 1) {
				return {
					match: {
						status: "unresolved",
						strategy: "unresolved",
						reason: `Multiple notes match SceneId ${sceneId} within the current scope.`,
					},
					sceneIdFailureReason: null,
				};
			} else if (sceneMatches.length === 0) {
				sceneIdFailureReason = `No note matches SceneId ${sceneId}.`;
			}

			const resolvedFile = sceneMatches[0];
			if (resolvedFile) {
				const mismatchReason = this.getRoutingMismatchReason(resolvedFile, routing);
				if (!mismatchReason) {
					return {
						match: {
							file: resolvedFile,
							status: "resolved",
							strategy: "declared_scene_id",
							reason: `Resolved via SceneId ${sceneId}.`,
						},
						sceneIdFailureReason: null,
					};
				}

				sceneIdFailureReason = mismatchReason;
			}
		}

		// Path / Note / Scene name hints resolve against the whole vault, so they
		// are the one route that can land a suggestion on a note outside the book
		// (a content log, a brief, scratch). When a book scope is declared (Radial
		// Timeline OR the configured manuscript folder), confine these hints to
		// that folder; an out-of-book hit is rejected so the suggestion falls
		// through to inference / the active-note fallback instead of writing a
		// review block into an unrelated note. With no declared scope, behavior is
		// unchanged (vault-wide).
		const pathMatch = this.resolvePathHint(routing?.path);
		if (pathMatch && markdownFiles.some((file) => file.path === pathMatch.path) && this.isWithinDeclaredScope(pathMatch, declaredScopeFolder)) {
			return {
				match: {
					file: pathMatch,
					status: "resolved",
					strategy: "declared_path",
					reason: this.combineRoutingReasons(sceneIdFailureReason, "Resolved via Path hint."),
				},
				sceneIdFailureReason,
			};
		}

		const noteMatch = this.resolveUniqueFileByName(routing?.note, markdownFiles);
		if (noteMatch && this.isWithinDeclaredScope(noteMatch, declaredScopeFolder)) {
			return {
				match: {
					file: noteMatch,
					status: "resolved",
					strategy: "declared_note",
					reason: this.combineRoutingReasons(sceneIdFailureReason, "Resolved via Note hint."),
				},
				sceneIdFailureReason,
			};
		}

		const sceneMatch = this.resolveUniqueFileByName(routing?.scene, markdownFiles);
		if (sceneMatch && this.isWithinDeclaredScope(sceneMatch, declaredScopeFolder)) {
			return {
				match: {
					file: sceneMatch,
					status: "resolved",
					strategy: "declared_scene",
					reason: this.combineRoutingReasons(sceneIdFailureReason, "Resolved via Scene hint."),
				},
				sceneIdFailureReason,
			};
		}

		return { match: null, sceneIdFailureReason };
	}

	private resolveActiveNoteFallback(activeNotePath: string | undefined, scopeFiles: TFile[]): TFile | null {
		if (!activeNotePath) {
			return null;
		}
		const file = this.app.vault.getAbstractFileByPath(activeNotePath);
		if (!(file instanceof TFile)) {
			return null;
		}
		// Restrict to scene-class files inside the active book scope when scope is known.
		if (scopeFiles.length > 0 && !scopeFiles.some((scope) => scope.path === file.path)) {
			return null;
		}
		if (scopeFiles.length === 0) {
			return null;
		}
		return file;
	}

	private combineRoutingReasons(primary: string | null | undefined, fallback: string): string {
		if (!primary?.trim()) {
			return fallback;
		}

		return `${primary} ${fallback}`;
	}

	// The same resolved selection used by tracking, anchors and the panel.
	// Standalone callers without a scope provider retain legacy settings.
	private async resolveBookScope(): Promise<ActiveBookScopeInfo> {
		return this.getSelectedScope ? this.getSelectedScope() : resolveManuscriptTarget(this.app, undefined, this.getConfiguredBookFolder());
	}

	async validateImportTarget(batch: ReviewImportBatch, destinationPath?: string): Promise<void> {
		if (!batch.targetSnapshot) return; // Legacy saved/test batches predate target snapshots.
		const scope = await this.resolveBookScope();
		const eligiblePaths = () => new Set(this.app.vault.getMarkdownFiles()
			.filter((file) => isSceneNoteForScope(this.app, file, scope, this.getCutFolderOverride()))
			.map((file) => file.path));
		let paths = eligiblePaths();
		if (scope.unavailableReason || manuscriptScopeKey(scope) !== batch.targetSnapshot.key) {
			throw new Error("The manuscript target changed. Preview the import again before importing.");
		}
		// Only the notes this import writes must match the preview: other notes,
		// such as the Editorialism saved from the same paste, may appear meanwhile.
		const previewed = new Set(batch.targetSnapshot.paths);
		const destinations = batch.groups.filter((group) => group.isReady).map((group) => group.filePath);
		if (destinationPath) destinations.push(destinationPath);
		// Obsidian re-reads a note after each write, and for a few milliseconds its
		// metadata cache has nothing for it, so a scene this import just wrote can
		// look classless. Wait for those reads to finish before judging the notes.
		if (await this.settleFileCaches(destinations.filter((path) => !paths.has(path)))) {
			paths = eligiblePaths();
		}
		for (const path of destinations) {
			if (!previewed.has(path)) throw new Error("An import destination is outside the manuscript target. Preview the import again.");
			if (!paths.has(path)) throw new Error("An import destination left the manuscript target. Preview the import again before importing.");
		}
	}

	// Waits (up to a couple of seconds) until Obsidian has a metadata cache entry
	// for each of these notes again. True when it had to wait for any of them.
	private async settleFileCaches(notePaths: string[]): Promise<boolean> {
		const unread = () => notePaths.filter((path) => {
			const file = this.app.vault.getAbstractFileByPath(path);
			return file instanceof TFile && !this.app.metadataCache.getFileCache(file);
		});
		if (unread().length === 0) return false;
		for (let waited = 0; unread().length > 0 && waited < FILE_CACHE_SETTLE_MS; waited += FILE_CACHE_POLL_MS) {
			await new Promise((resolve) => window.setTimeout(resolve, FILE_CACHE_POLL_MS));
		}
		return true;
	}

	private getActiveBookScopeFiles(activeNotePath: string | undefined, markdownFiles: TFile[], scope: ActiveBookScopeInfo): TFile[] {
		if (scope.target || scope.sourceFolder) return markdownFiles;
		// Preserve the old active-folder inference for migrated installations
		// until an explicit target is selected.
		const root = getActiveNoteScopeRoot(activeNotePath);
		return root ? markdownFiles.filter((file) => isPathInFolderScope(file.path, root) && isSceneClassFile(this.app, file)) : [];
	}

	private isWithinDeclaredScope(file: TFile, declaredScopeFolder: string | null): boolean {
		if (!declaredScopeFolder) {
			return true;
		}
		return isPathInFolderScope(file.path, declaredScopeFolder);
	}

	private matchesSceneId(file: TFile, sceneId: string): boolean {
		return matchesSceneId(this.app, file, sceneId);
	}

	private getRoutingMismatchReason(file: TFile, routing: ReviewSuggestionRouting | undefined): string | null {
		const pathHint = routing?.path?.trim();
		if (pathHint) {
			const normalizedHint = normalizePath(pathHint);
			if (normalizePath(file.path) !== normalizedHint) {
				return `SceneId resolves to ${file.basename}, but Path points to ${normalizedHint}.`;
			}
		}

		const noteHint = routing?.note?.trim();
		if (noteHint && file.basename !== noteHint) {
			return `SceneId resolves to ${file.basename}, but Note says ${noteHint}.`;
		}

		const sceneHint = routing?.scene?.trim();
		if (sceneHint && file.basename !== sceneHint) {
			return `SceneId resolves to ${file.basename}, but Scene says ${sceneHint}.`;
		}

		return null;
	}

	private resolvePathHint(pathHint?: string): TFile | null {
		if (!pathHint?.trim()) {
			return null;
		}

		const abstractFile = this.app.vault.getAbstractFileByPath(normalizePath(pathHint.trim()));
		return abstractFile instanceof TFile ? abstractFile : null;
	}

	private resolveUniqueFileByName(name: string | undefined, files: TFile[]): TFile | null {
		if (!name?.trim()) {
			return null;
		}

		const matches = files.filter((file) => matchesNoteName(file, name));

		return matches.length === 1 ? (matches[0] ?? null) : null;
	}

	private async inferFileForSuggestion(
		suggestion: ReviewSuggestion,
		scopeFiles: TFile[],
		noteTextCache: Map<string, string>,
	): Promise<ResolvedFileMatch | null> {
		if (scopeFiles.length === 0) {
			return null;
		}

		const inferredText = this.getInferredRoutingText(suggestion);
		if (!inferredText?.trim()) {
			return {
				status: "unresolved",
				strategy: "unresolved",
				reason:
					suggestion.operation === "move"
						? "Move suggestion could not be inferred safely from target and anchor text."
						: "No routing hint or inferable source text was available.",
			};
		}

		const exactMatches = await this.findExactInferenceMatches(suggestion, scopeFiles, noteTextCache);
		if (exactMatches.length === 1) {
			const resolvedFile = exactMatches[0];
			if (!resolvedFile) {
				return null;
			}
			return {
				file: resolvedFile,
				status: "resolved",
				strategy: "inferred_exact",
				reason: `Resolved via exact inferred text match in ${resolvedFile.basename}.`,
			};
		}

		if (exactMatches.length > 1) {
			return {
				status: "unresolved",
				strategy: "inferred_exact",
				reason: `${exactMatches.length} scene notes in the active book contain the exact ${this.getInferredTargetLabel(suggestion.operation)} text.`,
			};
		}

		const normalizedMatches = await this.findNormalizedInferenceMatches(suggestion, scopeFiles, noteTextCache);
		if (normalizedMatches.length === 1) {
			const normalizedFile = normalizedMatches[0];
			if (!normalizedFile) {
				return null;
			}
			return {
				status: "unresolved",
				strategy: "inferred_normalized",
				reason: `Normalized text suggests ${normalizedFile.basename}, but the exact text was not found safely.`,
			};
		}

		if (normalizedMatches.length > 1) {
			return {
				status: "unresolved",
				strategy: "inferred_normalized",
				reason: `Normalized text matches ${normalizedMatches.length} scene notes in the active book.`,
			};
		}

		return null;
	}

	private getInferredRoutingText(suggestion: ReviewSuggestion): string | null {
		switch (suggestion.operation) {
			case "edit":
				return suggestion.payload.original;
			case "cut":
				return suggestion.payload.target;
			case "condense":
				return suggestion.payload.target;
			case "expand":
				return suggestion.payload.target;
			case "move":
				return suggestion.payload.target;
			default:
				return null;
		}
	}

	private getInferredTargetLabel(operation: SupportedReviewOperationType): string {
		switch (operation) {
			case "edit":
				return "original";
			case "cut":
			case "condense":
			case "expand":
				return "target";
			case "move":
				return "target and anchor";
		}
	}

	private async findExactInferenceMatches(
		suggestion: ReviewSuggestion,
		scopeFiles: TFile[],
		noteTextCache: Map<string, string>,
	): Promise<TFile[]> {
		const matches: TFile[] = [];

		for (const file of scopeFiles) {
			const noteText = await this.readNoteText(file, noteTextCache);
			const counts = this.getSuggestionMatchCounts(noteText, suggestion);
			if (this.isSafeExactInferenceMatch(suggestion, counts)) {
				matches.push(file);
			}
		}

		return matches;
	}

	private async findNormalizedInferenceMatches(
		suggestion: ReviewSuggestion,
		scopeFiles: TFile[],
		noteTextCache: Map<string, string>,
	): Promise<TFile[]> {
		const matches: TFile[] = [];

		for (const file of scopeFiles) {
			const noteText = await this.readNoteText(file, noteTextCache);
			if (this.hasNormalizedInferenceMatch(noteText, suggestion)) {
				matches.push(file);
			}
		}

		return matches;
	}

	private getSuggestionMatchCounts(noteText: string, suggestion: ReviewSuggestion): TextMatchCounts {
		switch (suggestion.operation) {
			case "edit":
				return {
						exactCount: this.findAllExactMatches(noteText, suggestion.payload.original).length,
						normalizedCount: this.findAllNormalizedMatches(noteText, suggestion.payload.original),
				};
			case "cut":
				return {
					exactCount: this.findAllExactMatches(noteText, suggestion.payload.target).length,
					normalizedCount: this.findAllNormalizedMatches(noteText, suggestion.payload.target),
				};
			case "condense":
				// An anchor-pair target names two fragments to find; the raw
				// `"opening" → "closing"` expression never appears in a note.
				if (suggestion.payload.targetAnchors) {
					return this.getAnchorPairMatchCounts(noteText, suggestion.payload.targetAnchors);
				}
				return {
					exactCount: this.findAllExactMatches(noteText, suggestion.payload.target).length,
					normalizedCount: this.findAllNormalizedMatches(noteText, suggestion.payload.target),
				};
			case "expand":
				return {
					exactCount: this.findAllExactMatches(noteText, suggestion.payload.target).length,
					normalizedCount: this.findAllNormalizedMatches(noteText, suggestion.payload.target),
				};
			case "move": {
				const targetExactCount = this.findAllExactMatches(noteText, suggestion.payload.target).length;
				const anchorExactCount = this.findAllExactMatches(noteText, suggestion.payload.anchor).length;
				const targetNormalizedCount = this.findAllNormalizedMatches(noteText, suggestion.payload.target);
				const anchorNormalizedCount = this.findAllNormalizedMatches(noteText, suggestion.payload.anchor);
				return {
					exactCount: targetExactCount === 1 && anchorExactCount === 1 ? 1 : 0,
					normalizedCount: targetNormalizedCount === 1 && anchorNormalizedCount === 1 ? 1 : 0,
				};
			}
		}
	}

	// A note holds an anchor-pair passage when each anchor occurs there once and
	// the opening starts before the closing ends, as the matcher requires once
	// the suggestion is routed.
	private getAnchorPairMatchCounts(noteText: string, anchors: CondenseTargetAnchorPair): TextMatchCounts {
		const [start, ...otherStarts] = this.findAllExactMatches(noteText, anchors.start);
		const [end, ...otherEnds] = this.findAllExactMatches(noteText, anchors.end);
		const inOrder = start !== undefined && end !== undefined && otherStarts.length === 0 && otherEnds.length === 0
			&& start < end + anchors.end.length;
		return {
			exactCount: inOrder ? 1 : 0,
			normalizedCount:
				this.findAllNormalizedMatches(noteText, anchors.start) === 1 && this.findAllNormalizedMatches(noteText, anchors.end) === 1 ? 1 : 0,
		};
	}

	private isSafeExactInferenceMatch(
		suggestion: ReviewSuggestion,
		matchCounts: TextMatchCounts,
	): boolean {
		if (suggestion.operation === "move") {
			return matchCounts.exactCount === 1;
		}

		return matchCounts.exactCount === 1;
	}

	private hasNormalizedInferenceMatch(noteText: string, suggestion: ReviewSuggestion): boolean {
		const counts = this.getSuggestionMatchCounts(noteText, suggestion);
		return counts.exactCount === 0 && counts.normalizedCount === 1;
	}

	private async readNoteText(file: TFile, noteTextCache: Map<string, string>): Promise<string> {
		const cached = noteTextCache.get(file.path);
		if (cached !== undefined) {
			return cached;
		}

		const noteText = await this.app.vault.cachedRead(file);
		const matchableText = stripAllReviewBlocks(noteText).text;
		noteTextCache.set(file.path, matchableText);
		return matchableText;
	}

	private classifyVerification(suggestion: ReviewSuggestion): { reason: string; status: ReviewImportSuggestionResult["verificationStatus"] } {
		// Execution mode only controls whether a change can be applied.
		// A quoted target still has to be verified, even without a replacement.
		if (suggestion.executionMode === "advisory" && !getSuggestionPrimaryTarget(suggestion)) {
			return {
				status: "advisory",
				reason: "Advisory-only suggestion.",
			};
		}

		if (isMoveSuggestion(suggestion)) {
			const target = suggestion.location.target;
			const anchor = suggestion.location.anchor;
			if (suggestion.location.relocation?.canApply) {
				return {
					status: "exact",
					reason: "Target and anchor both resolved exactly.",
				};
			}

			if (target?.matchType === "multiple" || anchor?.matchType === "multiple") {
				return {
					status: "multiple",
					reason: suggestion.location.relocation?.reason ?? "Move resolution is ambiguous.",
				};
			}

			return {
				status: "none",
				reason: suggestion.location.relocation?.reason ?? "Move resolution failed.",
			};
		}

		const primary = getSuggestionPrimaryTarget(suggestion);
		// A formatting conflict is a located passage; only applying it is left to the author.
		if (primary?.matchType === "exact" || primary?.matchType === "formatting") {
			return {
				status: "exact",
				reason: primary.reason ?? "Exact match found.",
			};
		}

		if (primary?.matchType === "multiple") {
			return {
				status: "multiple",
				reason: primary.reason ?? "Multiple matches found.",
			};
		}

		return {
			status: "none",
			reason: primary?.reason ?? "No exact match found.",
		};
	}

	private buildGroups(results: ReviewImportSuggestionResult[]): ReviewImportNoteGroup[] {
		const groupsByPath = new Map<string, ReviewImportSuggestionResult[]>();

		for (const result of results) {
			if (!result.resolvedPath) {
				continue;
			}

			const existing = groupsByPath.get(result.resolvedPath) ?? [];
			existing.push(result);
			groupsByPath.set(result.resolvedPath, existing);
		}

		return [...groupsByPath.entries()]
			.map(([filePath, suggestionResults]) => {
				const first = suggestionResults[0];
				const exactCount = suggestionResults.filter((result) => result.verificationStatus === "exact").length;
				const declaredCount = suggestionResults.filter((result) => result.routeStrategy.startsWith("declared_")).length;
				const inferredCount = suggestionResults.filter((result) => result.routeStrategy === "inferred_exact").length;
				const exactInferredCount = suggestionResults.filter(
					(result) => result.routeStrategy === "inferred_exact" && result.verificationStatus === "exact",
				).length;
				const advisoryCount = suggestionResults.filter((result) => result.verificationStatus === "advisory").length;
				const unresolvedCount = suggestionResults.filter(
					(result) =>
						result.verificationStatus === "multiple" ||
						result.verificationStatus === "none" ||
						result.verificationStatus === "note_unresolved",
				).length;
				const mismatchCount = suggestionResults.filter((result) => result.routeStatus === "mismatch").length;

				return {
					filePath,
					fileName: first?.resolvedNoteTitle ?? filePath,
					sceneId: first?.suggestion.routing?.sceneId,
					suggestions: suggestionResults,
					memos: [],
					exactCount,
					declaredCount,
					inferredCount,
					exactInferredCount,
					advisoryCount,
					unresolvedCount,
					mismatchCount,
					isReady: suggestionResults.every((result) => result.routeStatus === "resolved"),
				};
			});
	}

	// Memos attach to groups after suggestions have been routed. A memo with a
	// SceneId / Note / Path hint goes to that note, opening a memo-only group
	// when the note received no line edits — a reviewer who scoped a note to a
	// scene meant that scene, edits or not. An unrouted memo is manuscript-wide:
	// it is duplicated into every group in the batch, and when the batch has no
	// groups at all (an editorial letter with no line edits) it lands on the
	// active scene, the same fallback a suggestion with no anchor text uses.
	// Anything that still has no destination is returned rather than dropped,
	// so the launcher can say so.
	private routeMemosToGroups(
		memos: SceneMemo[],
		groups: ReviewImportNoteGroup[],
		markdownFiles: TFile[],
		scopeFiles: TFile[],
		declaredScopeFolder: string | null,
		activeNotePath: string | undefined,
	): ReviewUnroutedMemo[] {
		const unrouted: ReviewUnroutedMemo[] = [];
		const hasRouting = (memo: SceneMemo): boolean =>
			Boolean(memo.routing?.sceneId?.trim() || memo.routing?.note?.trim() || memo.routing?.path?.trim() || memo.routing?.scene?.trim());

		// Routed memos first, so a scene-scoped memo can open the group that a
		// manuscript-wide memo is then duplicated into as well.
		for (const memo of memos.filter(hasRouting)) {
			// A group that declared the same SceneId / Note / Path wins even when
			// its file was found by text inference (the declared id matched no
			// note): the memo follows the edits it was written alongside.
			const declaredGroup = this.findGroupByDeclaredRouting(groups, memo.routing);
			if (declaredGroup) {
				declaredGroup.memos.push(memo);
				continue;
			}
			const declared = this.resolveDeclaredRoute(memo.routing, markdownFiles, declaredScopeFolder);
			const file = declared.match?.file;
			if (!file) {
				unrouted.push({
					memo,
					reason:
						declared.match?.reason ??
						this.combineRoutingReasons(
							declared.sceneIdFailureReason,
							"No Note or Path hint resolved to a note in the current scope.",
						),
				});
				continue;
			}
			this.ensureGroupForFile(groups, file, memo.routing?.sceneId?.trim()).memos.push(memo);
		}

		for (const memo of memos.filter((candidate) => !hasRouting(candidate))) {
			if (groups.length > 0) {
				for (const group of groups) {
					group.memos.push(memo);
				}
				continue;
			}

			const fallback = this.resolveActiveNoteFallback(activeNotePath, scopeFiles);
			if (fallback) {
				this.ensureGroupForFile(groups, fallback).memos.push(memo);
				continue;
			}

			unrouted.push({
				memo,
				reason: "No SceneId, and no scene in the active book is open to receive it.",
			});
		}

		return unrouted;
	}

	private findGroupByDeclaredRouting(
		groups: ReviewImportNoteGroup[],
		routing: ReviewSuggestionRouting | undefined,
	): ReviewImportNoteGroup | undefined {
		const sceneId = routing?.sceneId?.trim();
		const note = routing?.note?.trim();
		const path = routing?.path?.trim();
		return groups.find((group) => {
			if (sceneId && group.sceneId === sceneId) {
				return true;
			}
			if (path && normalizePath(group.filePath) === normalizePath(path)) {
				return true;
			}
			return Boolean(note && group.fileName === note);
		});
	}

	private ensureGroupForFile(groups: ReviewImportNoteGroup[], file: TFile, declaredSceneId?: string): ReviewImportNoteGroup {
		const existing = groups.find((group) => group.filePath === file.path);
		if (existing) {
			return existing;
		}
		const group: ReviewImportNoteGroup = {
			filePath: file.path,
			fileName: file.basename,
			sceneId: declaredSceneId || getSceneIdForFile(this.app, file),
			suggestions: [],
			memos: [],
			exactCount: 0,
			declaredCount: 0,
			inferredCount: 0,
			exactInferredCount: 0,
			advisoryCount: 0,
			unresolvedCount: 0,
			mismatchCount: 0,
			// Nothing to verify: a memo carries no target text, so a memo-only
			// group is always writable.
			isReady: true,
		};
		groups.push(group);
		return group;
	}

	private buildSummary(
		results: ReviewImportSuggestionResult[],
		groups: ReviewImportNoteGroup[],
		totalMemos: number,
		unroutedMemoCount: number,
	): ReviewImportSummary {
		return {
			totalSuggestions: results.length,
			totalMemos,
			totalRoutedMemos: totalMemos - unroutedMemoCount,
			totalMatchedScenes: groups.length,
			totalResolvedScenes: groups.filter((group) => group.isReady).length,
			totalUnresolvedScenes: new Set(
				results
					.filter((result) => result.routeStatus !== "resolved")
					.map((result) => result.suggestion.routing?.sceneId ?? result.suggestion.id),
			).size,
			totalMismatches: results.filter((result) => result.routeStatus === "mismatch").length,
			totalExactMatches: results.filter((result) => result.verificationStatus === "exact").length,
			totalDeclaredRoutes: results.filter((result) => result.routeStrategy.startsWith("declared_")).length,
			totalInferredRoutes: results.filter((result) => result.routeStrategy === "inferred_exact").length,
			totalAdvisoryOnly: results.filter((result) => result.verificationStatus === "advisory").length,
			totalUnresolvedMatches: results.filter(
				(result) =>
					result.verificationStatus === "multiple" ||
					result.verificationStatus === "none" ||
					result.verificationStatus === "note_unresolved",
			).length,
		};
	}

	private serializeGroup(batchId: string, createdAt: number, group: ReviewImportNoteGroup, external = false): string {
		const metadata = this.extractMetadata(group);
		// Body only — createReviewBlock adds the fence, sizing it past any backtick
		// run a payload happens to carry. Assembling the fence here would reopen the
		// truncation this centralizing fixed.
		const lines: string[] = [];

		lines.push(`BatchId: ${batchId}`);
		lines.push("ImportedBy: Editorialist");
		// Human-readable import time so successive batches in a scene can be told
		// apart at a glance. ISO (UTC, seconds) sorts lexicographically = newest
		// last. Readers ignore unknown header keys, so this is back-compatible.
		lines.push(`ImportedAt: ${new Date(createdAt).toISOString().replace(/\.\d{3}Z$/, "Z")}`);
		lines.push(`Reviewer: ${metadata.reviewer}`);
		lines.push(`ReviewerType: ${metadata.reviewerType}`);

		if (metadata.provider) {
			lines.push(`Provider: ${metadata.provider}`);
		}

		if (metadata.model) {
			lines.push(`Model: ${metadata.model}`);
		}

		for (const memo of group.memos) {
			lines.push("");
			if (memo.kind === "query") {
				// Round-trip an author query as === QUERY === so re-parsing the
				// scene note reconstructs it (a plain === MEMO === with no
				// strengths/issues/body would serialize an empty memo). SceneId
				// keeps the query self-routing.
				lines.push("=== QUERY ===");
				if (memo.routing?.sceneId) {
					lines.push(`SceneId: ${memo.routing.sceneId}`);
				}
				if (memo.question) {
					lines.push(`Question: ${memo.question}`);
				}
				if (memo.answer) {
					lines.push(`Answer: ${memo.answer}`);
				}
				if (memo.recommendation) {
					lines.push(`Recommendation: ${memo.recommendation}`);
				}
				continue;
			}
			lines.push("=== MEMO ===");
			if (external && memo.source.wordCommentId && memo.body && !memo.strengths && !memo.issues) {
				lines.push(`WordCommentId: ${memo.source.wordCommentId}`, `Body: ${memo.body}`);
				continue;
			}
			if (memo.strengths) {
				lines.push(`Strengths: ${memo.strengths}`);
			}
			if (memo.issues) {
				lines.push(`Issues: ${memo.issues}`);
			}
			if (memo.body && !memo.strengths && !memo.issues) {
				// Literal Word prose may start with a recognized field label.
				lines.push(memo.source.wordCommentId && /^[\w -]+:/u.test(memo.body)
					? `Body: ${memo.body}` : memo.body);
			} else if (memo.body) {
				lines.push(`Notes: ${memo.body}`);
			}
		}

		for (const result of group.suggestions) {
			lines.push("");
			lines.push(`=== ${result.suggestion.operation.toUpperCase()} ===`);

			const routing = result.suggestion.routing;
			if (routing?.sceneId) {
				lines.push(`SceneId: ${routing.sceneId}`);
			}

			if (routing?.note) {
				lines.push(`Note: ${routing.note}`);
			}

			if (routing?.path) {
				lines.push(`Path: ${routing.path}`);
			}

			// Preserve literal dialogue and field-like paragraph starts when the note is reopened.
			const { studioId } = result.suggestion.source;
			if (studioId) lines.push(`StudioId: ${studioId}`);
			const prose = (value: string) => studioId ? JSON.stringify(value) : value;
			switch (result.suggestion.operation) {
				case "edit":
					lines.push(`Original: ${prose(result.suggestion.payload.original)}`);
					lines.push(`Revised: ${prose(result.suggestion.payload.revised)}`);
					break;
				case "cut":
					lines.push(`Target: ${prose(result.suggestion.payload.target)}`);
					break;
				case "condense":
					lines.push(`Target: ${prose(result.suggestion.payload.target)}`);
					if (result.suggestion.payload.suggestion) {
						lines.push(`Suggestion: ${result.suggestion.payload.suggestion}`);
					}
					break;
				case "expand":
					lines.push(`Target: ${prose(result.suggestion.payload.target)}`);
					if (result.suggestion.payload.suggestion) {
						lines.push(`Suggestion: ${result.suggestion.payload.suggestion}`);
					}
					break;
				case "move":
					lines.push(`Target: ${prose(result.suggestion.payload.target)}`);
					lines.push(
						`${result.suggestion.payload.placement === "after" ? "After" : "Before"}: ${result.suggestion.payload.anchor}`,
					);
					break;
			}

			if (result.suggestion.why) {
				lines.push(`Why: ${result.suggestion.why}`);
			}

			// The written block is all the panel ever re-reads, so a reference
			// left out here never reaches Across scenes. First reference on the
			// field line, the rest as `- ` continuation lines — the form
			// parseContextRefs reads back.
			const contextRefs = result.suggestion.context ?? [];
			contextRefs.forEach((ref, index) => {
				const body = formatAnchorBody(ref.scene, { opening: ref.opening, closing: ref.closing }, ref.note);
				lines.push(index === 0 ? `Context: ${body}` : `- ${body}`);
			});
		}

		return createReviewBlock(lines.join("\n"));
	}

	private extractMetadata(group: ReviewImportNoteGroup): ReviewMetadata {
		// A memo-only group has no suggestion to read the reviewer from; the
		// memos carry the same parsed contributor.
		const contributor = group.suggestions[0]?.suggestion.contributor ?? group.memos[0]?.contributor;
		const raw = contributor?.raw;

		return {
			reviewer: contributor?.displayName || raw?.rawName?.trim() || "Unknown contributor",
			// The pass's own role: the profile keeps the role they first came in with.
			reviewerType: contributor ? passReviewerType(contributor) : "author",
			provider: contributor?.provider ?? raw?.rawProvider?.trim(),
			model: contributor?.model ?? raw?.rawModel?.trim(),
		};
	}


	private createContentHash(value: string): string {
		let hash = 2166136261;
		for (let index = 0; index < value.length; index += 1) {
			hash ^= value.charCodeAt(index);
			hash = Math.imul(hash, 16777619);
		}

		return (hash >>> 0).toString(16).padStart(8, "0");
	}

	private findAllExactMatches(noteText: string, text: string): number[] {
		return findExactMatches(noteText, text);
	}

	private findAllNormalizedMatches(noteText: string, text: string): number {
		return countNormalizedMatches(noteText, text);
	}
}
