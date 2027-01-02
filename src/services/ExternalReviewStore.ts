import { normalizePath, TFile, TFolder, type App } from "obsidian";
import {
	buildReview,
	currentEvents,
	eventBelongsTo,
	EXTERNAL_REVIEWS_FOLDER,
	ExternalReviewError,
	hasConflict,
	isSafeBatchId,
	isScenePath,
	isVaultPath,
	parseEvent,
	parseReview,
	serializeEvent,
	serializeReview,
	type ExternalReviewDecision,
	type ExternalReviewErrorCode,
	type ExternalReviewEvent,
	type ExternalReviewEventType,
	type ExternalReviewInput,
	type ExternalReviewPackage,
	type ExternalReviewScene,
} from "../core/review/ExternalReviewPackage";
import { ensureVaultFolderPath } from "../core/VaultFolders";
import { getSceneIdForFile, getSceneIdsForFile, hasSceneId, isCutArchivePath, isCutClassFile, isCutNote, isPathInFolderScope, isPathInManuscriptScope, isManuscriptNote, type ActiveBookScopeInfo } from "../core/VaultScope";

const REVIEW_FILE = "review.json";
const EVENTS_FOLDER = "events";

export interface ExternalReviewIssue {
	path: string;
	batchId?: string;
	code: ExternalReviewErrorCode | "unexpected";
	message: string;
}

/** Handed back by create(). Only the object create() returned can be rolled back. */
export interface ExternalReviewReceipt {
	readonly batchId: string;
	readonly checksum: string;
	/** False when the identical package was already there (a replayed import). */
	readonly created: boolean;
}

export type ExternalReviewRollback = "removed" | "missing" | "kept-changed" | "not-created";
export type ExternalReviewStatus = "ready" | "archived" | ExternalReviewIssue["code"];

export interface ExternalReviewItemDecision {
	itemKey: string;
	/** Null while devices disagree; `events` then holds each side. */
	decision: ExternalReviewDecision | null;
	events: ExternalReviewEvent[];
}

export interface ExternalReviewSnapshot {
	version: 1;
	reviews: Array<{ review: string; events: string[] }>;
}

export interface ExternalReviewRestoreResult {
	restored: string[];
	unchanged: string[];
	/** Batches whose files on disk differ from the snapshot. Never overwritten. */
	conflicts: string[];
}

/** A scene that has feedback nobody can see now, and why. */
export interface HiddenScene {
	/** The place its feedback was saved for. */
	path: string;
	sceneId?: string;
	/** The note there has another id or none, no note is there, several notes have the id, or another scene of the review is recorded there too. */
	reason: "id" | "missing" | "copies" | "place";
	/** The notes that have the id, for copies. For id, where the other reviewed scene whose id the note has was saved. */
	notes: string[];
}

type SceneStanding = "shown" | "deleted" | "unknown" | HiddenScene;

interface StoredReview {
	bookFolder: string;
	/** Where a scene was recorded: more than one place when devices disagree. */
	placesOf(index: number): string[];
	review: ExternalReviewPackage;
	events: ExternalReviewEvent[];
	archived: boolean;
	/** Current path per scene; null while devices disagree about a move and the vault doesn't settle it. */
	readonly paths: Array<string | null>;
}

const batchFolder = (batchId: string): string => `${EXTERNAL_REVIEWS_FOLDER}/${batchId}`;
const reviewPath = (batchId: string): string => `${batchFolder(batchId)}/${REVIEW_FILE}`;
const eventPath = (batchId: string, id: string): string => `${batchFolder(batchId)}/${EVENTS_FOLDER}/${id}.json`;
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
/** An event is named by its ID. Sync services keep that in the name of a copy. */
const isEventName = (path: string): boolean => /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}.*\.json$/i.test(nameOf(path));
const idKey = (sceneId: string | undefined): string => sceneId?.trim().toLowerCase() ?? "";

/** Settling a disputed move looks through every note, so one calculation asks for the paths once. */
const withPathsNow = (record: StoredReview): StoredReview => ({ ...record });

/**
 * Reviews kept beside the manuscript instead of inside it. Each pass is an
 * immutable `review.json`; decisions, moves and archiving are separate
 * create-only files under `events/`. Nothing here writes to a scene.
 *
 * Call load() after the workspace layout is ready, and again when files under
 * Editorialist/Reviews change from outside (sync, a restored vault).
 */
export class ExternalReviewStore {
	private records = new Map<string, StoredReview>();
	private problems: ExternalReviewIssue[] = [];
	private extras: string[] = [];
	private isLoaded = false;
	/** What reread() has read so far. */
	private textsRead: Map<string, string> | null = null;
	private tail: Promise<unknown> = Promise.resolve();
	private readonly createdTexts = new WeakMap<ExternalReviewReceipt, string>();

	constructor(private readonly app: App, private readonly cutFolder: () => string = () => "", private readonly bookScope?: () => ActiveBookScopeInfo) {}

	get loaded(): boolean {
		return this.isLoaded;
	}

	/** Files load() could not use. Their contents are left untouched. */
	get issues(): readonly ExternalReviewIssue[] {
		return this.problems;
	}

	/**
	 * Files in a review's folder that are not part of it, such as a sync
	 * service's conflict copy. They are never read into the review, merged or
	 * changed, and the review works without them.
	 */
	get extraFiles(): readonly string[] {
		return this.extras;
	}

	/** Whether every file in a review's folder was read as part of it. */
	isComplete(id: string): boolean {
		return !this.problems.some(({ batchId }) => batchId === id) && !this.extras.some((path) => path.startsWith(batchFolder(id) + "/"));
	}

	/** Identity survives a failed read. Never interpret a damaged pass as embedded. */
	hasReviewFiles(id: string): boolean {
		return this.records.has(id) || this.problems.some(issue => issue.batchId === id);
	}

	/**
	 * True when a review has no folder in this vault: deleted by hand, or not
	 * synced yet. A damaged or half-arrived review is not missing.
	 */
	isFolderMissing(id: string): boolean {
		if (!this.isLoaded || this.records.has(id) || this.problems.some(({ batchId, path }) => batchId === id || path === EXTERNAL_REVIEWS_FOLDER)) return false;
		return !this.app.vault.getAbstractFileByPath(batchFolder(id));
	}

	knownBatchIds(): string[] {
		const ids = new Set(this.records.keys());
		for (const issue of this.problems) if (issue.batchId) ids.add(issue.batchId);
		return [...ids];
	}

	/** Rebuilds the cache from the vault. One damaged package never hides the rest. */
	load(): Promise<void> {
		return this.run(() => this.loadNow());
	}

	/** Loads again. False when a file came, went or changed meanwhile, so what was read may already be old. */
	reread(): Promise<boolean> {
		return this.run(async () => {
			const { vault } = this.app;
			let changes = 0;
			const count = (...paths: string[]): void => { if (paths.some((path) => isPathInFolderScope(path, EXTERNAL_REVIEWS_FOLDER) || isPathInFolderScope(EXTERNAL_REVIEWS_FOLDER, path))) changes++; };
			const listeners = [
				vault.on("create", ({ path }) => count(path)), vault.on("modify", ({ path }) => count(path)),
				vault.on("delete", ({ path }) => count(path)), vault.on("rename", ({ path }, from) => count(path, from)),
			];
			const texts = this.textsRead = new Map<string, string>();
			try {
				await this.loadNow();
				this.textsRead = null;
				// Obsidian reports nothing when a change keeps a file's size and time, so the texts are compared too.
				const isSame = await Promise.all([...texts].map(async ([path, text]) => await this.readText(path).catch(() => null) === text));
				return isSame.every(Boolean) && changes === 0;
			} finally {
				this.textsRead = null;
				for (const listener of listeners) vault.offref(listener);
			}
		});
	}

	/** Writes a new package, or recognises the identical one. Never overwrites. */
	async create(input: ExternalReviewInput): Promise<ExternalReviewReceipt> {
		const review = await buildReview(input);
		return this.run(async () => {
			await this.ensureLoaded();
			const text = serializeReview(review);
			const created = await this.putReview(review, text);
			await this.refresh(review.batchId);
			if (!this.records.has(review.batchId)) throw new ExternalReviewError("unavailable", "The review was saved but could not be read back.");
			const receipt: ExternalReviewReceipt = Object.freeze({ batchId: review.batchId, checksum: review.checksum, created });
			if (created) this.createdTexts.set(receipt, text);
			return receipt;
		});
	}

	/**
	 * Undoes a create() whose import failed. The file goes to the author's
	 * chosen trash, and only when it is byte for byte what create() wrote and
	 * nothing else, a decision included, has been added beside it.
	 */
	rollback(receipt: ExternalReviewReceipt): Promise<ExternalReviewRollback> {
		return this.run(async () => {
			const text = this.createdTexts.get(receipt);
			if (text === undefined) return "not-created";
			const { batchId } = receipt;
			const file = this.app.vault.getAbstractFileByPath(reviewPath(batchId));
			if (!(file instanceof TFile)) {
				this.createdTexts.delete(receipt);
				await this.refresh(batchId);
				return "missing";
			}
			const current = await this.app.vault.read(file);
			// Checked after the read, so nothing can be added between the two.
			if (current !== text || this.childPaths(batchFolder(batchId)).some((path) => path !== file.path)) return "kept-changed";
			await this.app.fileManager.trashFile(file);
			this.createdTexts.delete(receipt);
			this.forget(batchId);
			const folder = this.app.vault.getAbstractFileByPath(batchFolder(batchId));
			if (folder instanceof TFolder && folder.children.length === 0) {
				try {
					await this.app.fileManager.trashFile(folder);
				} catch (error) {
					// The review is gone; an empty folder left behind is harmless.
					console.warn("Editorialist could not remove an empty review folder.", error);
				}
			}
			return "removed";
		});
	}

	/**
	 * The fenced blocks for one scene, oldest import first, from the cache.
	 * Returns nothing when it cannot tell which note a block belongs to.
	 * `sceneId` is the note's own frontmatter id (getSceneIdForFile).
	 */
	blocksFor(path: string, sceneId?: string): string[] {
		const notePath = normalizePath(path);
		if (this.isCutDestination(notePath)) return [];
		return this.sorted().flatMap((record) => this.blockIn(record, notePath, idKey(sceneId)) ?? []);
	}

	/** Whether this review has feedback for the note now. */
	hasBlockFor(batchId: string, path: string, sceneId?: string): boolean {
		const record = this.records.get(batchId), notePath = normalizePath(path);
		return record !== undefined && !this.isCutDestination(notePath) && this.blockIn(record, notePath, idKey(sceneId)) !== undefined;
	}

	private blockIn(record: StoredReview, notePath: string, noteId: string): string | undefined {
		const { review, archived, paths, bookFolder } = record;
		// A pass is one unit for both inventory and editing. Never expose
		// a subset under an unavailable pass identity.
		if (archived || paths.includes(null) || (bookFolder && !isPathInFolderScope(notePath, bookFolder))) return undefined;
		// A scene saved here without an id, and another one's id on the note: either can be the note.
		if (this.otherClaim(record, notePath, noteId) !== undefined) return undefined;
		const matches = review.scenes.filter((scene, index) => this.belongsTo(scene, paths[index] ?? null, notePath, noteId, bookFolder)
			&& (normalizePath(paths[index] ?? "") === notePath || this.canHaveMovedTo(notePath, scene.sceneId, bookFolder)));
		// Conflicting move events or two source scenes targeting one note
		// cannot safely share a session or item IDs.
		return matches.length === 1 ? matches[0]?.block : undefined;
	}

	/** Where another scene of the review was saved, when the note has its id and is the place of a scene saved without one. */
	private otherClaim({ review, paths, bookFolder }: StoredReview, notePath: string, noteId: string): string | undefined {
		const isHere = (index: number): boolean => normalizePath(paths[index] ?? "") === notePath;
		if (!review.scenes.some((scene, index) => isHere(index) && !idKey(scene.sceneId))) return undefined;
		const other = review.scenes.findIndex((scene, index) => !isHere(index) && this.belongsTo(scene, paths[index] ?? null, notePath, noteId, bookFolder));
		return other < 0 ? undefined : normalizePath(paths[other] ?? "");
	}

	/** Whether the renamed note is another scene of the review, by its id, back at its own place. A scene saved without an id at the old place didn't move. */
	private isReturnOfAnotherScene({ review, paths }: StoredReview, index: number, destination: string): boolean {
		const file = this.app.vault.getAbstractFileByPath(destination);
		return !idKey(review.scenes[index]?.sceneId) && file instanceof TFile && review.scenes.some((scene, other) => other !== index
			&& normalizePath(paths[other] ?? "") === destination && idKey(scene.sceneId) !== "" && hasSceneId(this.app, file, scene.sceneId ?? ""));
	}

	/**
	 * Scenes of open reviews whose note can't be told for certain. Their
	 * feedback is kept and shown to no note, so the author has to hear why.
	 * Worked out from the vault each time: nothing about it is saved.
	 */
	hiddenScenes(): HiddenScene[] {
		const notes = this.notesById();
		return this.sorted().filter(({ archived }) => !archived).map(withPathsNow).flatMap((record) => record.paths.includes(null) ? []
			: record.review.scenes.flatMap((_, index) => {
				const standing = this.standingOf(record, index, notes);
				return typeof standing === "object" ? [standing] : [];
			}));
	}

	/**
	 * Scenes of a review that still have a note. Undefined when that can't be told now.
	 * One with no note at its place can't be decided, so it doesn't keep the review open.
	 */
	liveSceneCount(batchId: string): number | undefined {
		const saved = this.records.get(batchId), record = saved && withPathsNow(saved);
		if (!record || record.paths.includes(null)) return undefined;
		const notes = this.notesById();
		return record.review.scenes.filter((_, index) => {
			const standing = this.standingOf(record, index, notes);
			return standing !== "deleted" && (typeof standing === "string" || standing.reason !== "missing");
		}).length;
	}

	/** Whether a scene of an open review surely has a note, also one that can't show its feedback now. */
	hasSceneLeft(batchId: string): boolean {
		const saved = this.records.get(batchId), record = saved && withPathsNow(saved);
		if (!record || record.archived || record.paths.includes(null)) return false;
		const notes = this.notesById();
		return record.review.scenes.some((_, index) => {
			const standing = this.standingOf(record, index, notes);
			return standing === "shown" || (typeof standing === "object" && standing.reason !== "missing");
		});
	}

	/** Whether an open review has feedback saved for this place. */
	isReviewedPlace(path: string): boolean {
		return this.sorted().some(({ archived, paths }) => !archived && paths.includes(path));
	}

	/** Tells a missing package from an archived, damaged or unreadable one. */
	status(batchId: string): ExternalReviewStatus {
		const record = this.records.get(batchId);
		if (record?.archived) return "archived";
		// A disputed move hides at least one scene. Preserve the whole pass
		// in inventory until the devices agree on where that scene belongs.
		if (record) return record.paths.includes(null) ? "conflict" : "ready";
		if (!this.isLoaded) return "unavailable";
		return this.problems.find((issue) => issue.batchId === batchId)?.code ?? "missing";
	}

	private bookRoots(record: StoredReview): string[] {
		const roots = currentEvents(record.events, "folder", "").map(event => event.value);
		return roots.length ? roots : [record.review.bookFolder];
	}

	/** Archive is a whole-pass action. Use known paths only to locate the
	 * pass in the chooser, never to attach feedback to disputed scenes. */
	inScope(id: string, scope: Pick<ActiveBookScopeInfo, "sourceFolder" | "target" | "unavailableReason">): boolean {
		const record = this.records.get(id);
		if (!record) return false;
		const roots = this.bookRoots(record);
		const originalRoot = record.review.bookFolder;
		// Even a pass whose last scene moved away belongs to its original
		// book ledger. Keep archive and restore reachable from that book.
		if (roots.includes(scope.sourceFolder ?? "") && isWholeBook(scope)) return true;
		const eligible = (path: string) => isPathInManuscriptScope(path, scope);
		return record.paths.some((path, index) => {
			if (path !== null) return eligible(path);
			const scene = record.review.scenes[index];
			if (!scene) return false;
			const candidates = [scene.path, ...currentEvents(record.events, "move", String(index)).map(event => event.value)];
			return roots.some(root => candidates.some(candidate => eligible(this.projectPath(candidate, originalRoot, root))));
		});
	}

	/** The chooser may show reviews across books. Recording decisions before
	 * archive needs the complete pass and its own edit ledger. */
	canArchiveInScope(id: string, scope: Pick<ActiveBookScopeInfo, "sourceFolder" | "target" | "unavailableReason">): boolean {
		const record = this.records.get(id);
		if (!record || record.archived || scope.unavailableReason || scope.target?.kind === "none") return false;
		const root = scope.sourceFolder ?? "";
		if (record.paths.includes(null)) {
			// The whole pass is held, so no decisions can be harvested. Allow
			// an explicit archive from either whole book without picking a move.
			return isWholeBook(scope) && this.bookRoots(record).includes(root);
		}
		// blocksFor never projects scenes moved out of this book. Require
		// complete coverage only for the paths still served by this ledger.
		return record.bookFolder === root && record.paths.every(path => path !== null &&
			((!!root && !isPathInFolderScope(path, root)) || isPathInManuscriptScope(path, scope)));
	}

	private projectPath(path: string, originalRoot: string, root: string): string {
		if (path.startsWith("/")) return path.slice(1);
		return originalRoot && path.startsWith(originalRoot + "/") ? root + path.slice(originalRoot.length) : path;
	}

	list(): Array<{ batchId: string; importedAt: number; bookFolder: string; archived: boolean; scenePaths: Array<string | null> }> {
		return this.sorted().map(({ review, archived, paths, bookFolder }) => ({
			batchId: review.batchId, importedAt: review.importedAt, bookFolder, archived, scenePaths: [...paths],
		}));
	}

	/**
	 * Records a decision without any prose. `itemKey` must be unique and stable
	 * within the package; SuggestionParser ids are neither, because they count
	 * blocks per note. Repeating the current decision writes nothing. Items the
	 * devices disagree about need `resolveConflict`.
	 */
	recordDecision(input: { batchId: string; itemKey: string; decision: ExternalReviewDecision; at?: number; resolveConflict?: boolean }): Promise<ExternalReviewEvent> {
		return this.run(async () => {
			await this.ensureLoaded();
			return this.append(input.batchId, "decision", input.itemKey, input.decision, input.at, input.resolveConflict);
		});
	}

	decisionsFor(batchId: string): ExternalReviewItemDecision[] {
		const events = this.records.get(batchId)?.events ?? [];
		const keys = new Set(events.filter((event) => event.type === "decision").map((event) => event.subject));
		return [...keys].sort().map((itemKey) => {
			const current = currentEvents(events, "decision", itemKey);
			const decision = hasConflict(current) ? null : (current[0]?.value ?? null) as ExternalReviewDecision | null;
			return { itemKey, decision, events: current };
		});
	}

	/** Hides a finished pass from blocksFor, or brings it back. Keeps every file. */
	setArchived(batchId: string, archived: boolean): Promise<void> {
		return this.run(async () => {
			await this.ensureLoaded();
			const events = this.records.get(batchId)?.events;
			if (events && !archived && currentEvents(events, "archive", "").length === 0) return;
			await this.append(batchId, "archive", "", archived ? "archived" : "active", undefined, true);
		});
	}

	/**
	 * Call from the vault's rename event. Returns how many scenes moved. A move
	 * to a place that can't hold scenes records nothing. A pass that can't take
	 * the move does not stop the others: they are recorded first, then this throws.
	 */
	recordRename(oldPath: string, newPath: string, folder = false): Promise<number> {
		return this.run(async () => {
			await this.ensureLoaded();
			const from = normalizePath(oldPath), to = normalizePath(newPath);
			const canHoldScenes = folder ? isVaultPath(to) && !isPathInFolderScope(to, EXTERNAL_REVIEWS_FOLDER) : isScenePath(to);
			if (from === to || !canHoldScenes) return 0;
			// Folder checks need only the path. Never infer a folder's class from a child.
			if (folder ? isCutArchivePath(to + "/scene.md", this.cutFolder()) : this.isCutDestination(to)) return 0;
			let moved = 0;
			const failures: Error[] = [];
			const recordMove = async (batchId: string, type: "folder" | "move", subject: string, value: string, scenes: number, resolveConflict = false): Promise<void> => {
				try {
					await this.append(batchId, type, subject, value, undefined, resolveConflict);
					moved += scenes;
				} catch (error) {
					failures.push(error instanceof Error ? error : new Error(String(error)));
				}
			};
			for (const record of this.sorted()) {
				const root = record.bookFolder;
				// A conflict can have several current roots. A rename of any
				// one must report the conflict before choosing a destination.
				const matchingRoot = folder && this.bookRoots(record).find(candidate =>
					candidate === from || candidate.startsWith(from + "/"));
				if (matchingRoot) {
					const rebased = record.paths.filter(path => path && isPathInFolderScope(path, matchingRoot)).length;
					await recordMove(record.review.batchId, "folder", "", to + matchingRoot.slice(from.length), rebased);
					// A sibling outside the book has an absolute path. Its move
					// must be recorded separately when a common ancestor moves.
					if (matchingRoot === from) continue;
				}
				const movedDestination = (candidate: string) => {
					// The folder event rebases every book-relative candidate, even
					// when two devices disagree on the scene's last filename.
					if (matchingRoot && isPathInFolderScope(candidate, matchingRoot)) return null;
					if (folder ? !candidate.startsWith(from + "/") : candidate !== from) return null;
					const destination = to + candidate.slice(from.length);
					return isScenePath(destination) && !this.isCutDestination(destination) ? destination : null;
				};
				// Store a scene move in original book coordinates. One folder event
				// can then rebase the whole pass, including any earlier moves.
				// A leading slash tags a vault-relative move outside the book. It
				// cannot collide with a valid scene path, even if the old root is reused.
				const savedPlace = (destination: string) => matchingRoot ? "/" + destination : !root ? destination : destination.startsWith(root + "/")
					? record.review.bookFolder + destination.slice(root.length) : "/" + destination;
				for (const [index, path] of [...record.paths].entries()) {
					if (path === null) {
						const place = record.placesOf(index).find((candidate) => movedDestination(candidate) !== null);
						const destination = place && movedDestination(place);
						if (!destination) continue;
						// Never guess which device won. The author renamed one of the places
						// here, so that settles it when no other note can be the scene.
						const [note, ...others] = this.disputedNotes(record, index);
						const sceneId = record.review.scenes[index]?.sceneId;
						const isSettled = this.bookRoots(record).length === 1 && note?.path === destination && others.length === 0
							&& ![place, destination].some((path) => this.isPlaceOfAnotherScene(path, sceneId, destination));
						if (isSettled) await recordMove(record.review.batchId, "move", String(index), savedPlace(destination), 1, true);
						else failures.push(new ExternalReviewError("conflict", "The review has conflicting moves for this scene."));
						continue;
					}
					const destination = movedDestination(path);
					if (!destination || this.isReturnOfAnotherScene(record, index, destination)) continue;
					await recordMove(record.review.batchId, "move", String(index), savedPlace(destination), 1);
				}
			}
			const [failure] = failures;
			if (failure) throw failure;
			return moved;
		});
	}

	/** Every loaded package and its history, for a backup. Check `issues` first. */
	snapshot(): Promise<ExternalReviewSnapshot> {
		return this.run(async () => {
			await this.ensureLoaded();
			return {
				version: 1,
				reviews: await Promise.all(this.sorted().map(async ({ review, events }) => ({
					review: serializeReview(review), events: await Promise.all(events.map((event) => serializeEvent(event))),
				}))),
			};
		});
	}

	/**
	 * Puts back missing packages and events. The whole snapshot is checked
	 * before anything is written, and a file already there is never replaced.
	 */
	restore(snapshot: unknown): Promise<ExternalReviewRestoreResult> {
		return this.run(async () => {
			const incoming = await this.parseSnapshot(snapshot);
			await this.loadNow();
			const result: ExternalReviewRestoreResult = { restored: [], unchanged: [], conflicts: [] };
			for (const { review, events } of incoming) {
				try {
					let changed = await this.putReview(review, serializeReview(review));
					for (const event of events) changed = await this.putEvent(event) || changed;
					(changed ? result.restored : result.unchanged).push(review.batchId);
				} catch (error) {
					if (!(error instanceof ExternalReviewError) || error.code !== "collision") throw error;
					result.conflicts.push(review.batchId);
				} finally {
					await this.refresh(review.batchId);
				}
			}
			return result;
		});
	}

	// Writes and reloads take turns, so none of them sees another half done.
	private run<T>(task: () => Promise<T>): Promise<T> {
		const result = this.tail.then(task);
		this.tail = result.catch(() => undefined);
		return result;
	}

	private async ensureLoaded(): Promise<void> {
		if (!this.isLoaded) await this.loadNow();
	}

	private async loadNow(): Promise<void> {
		// Before the layout is ready the vault index is incomplete, and every
		// package would look missing.
		if (this.app.workspace.layoutReady === false) throw new ExternalReviewError("unavailable", "The vault is still loading.");
		const records = new Map<string, StoredReview>(), problems: ExternalReviewIssue[] = [], extras: string[] = [];
		const root = this.app.vault.getAbstractFileByPath(EXTERNAL_REVIEWS_FOLDER);
		if (root && !(root instanceof TFolder)) {
			problems.push({ path: EXTERNAL_REVIEWS_FOLDER, code: "unavailable", message: "A file is in the place of the reviews folder." });
		}
		for (const path of this.childPaths(EXTERNAL_REVIEWS_FOLDER)) {
			const record = await this.readRecord(path, problems, extras);
			if (record) records.set(record.review.batchId, record);
		}
		this.records = records;
		this.problems = problems;
		this.extras = extras;
		this.isLoaded = true;
	}

	private async refresh(batchId: string): Promise<void> {
		const problems: ExternalReviewIssue[] = [], extras: string[] = [];
		const record = await this.readRecord(batchFolder(batchId), problems, extras);
		this.forget(batchId);
		this.problems.push(...problems);
		this.extras.push(...extras);
		if (record) this.records.set(batchId, record);
	}

	private forget(batchId: string): void {
		this.records.delete(batchId);
		this.problems = this.problems.filter((issue) => issue.batchId !== batchId);
		this.extras = this.extras.filter((path) => !path.startsWith(batchFolder(batchId) + "/"));
	}

	private async readRecord(folderPath: string, problems: ExternalReviewIssue[], extras: string[]): Promise<StoredReview | null> {
		const batchId = nameOf(folderPath);
		const folder = this.app.vault.getAbstractFileByPath(folderPath);
		if (!folder) return null;
		if (!(folder instanceof TFolder) || !isSafeBatchId(batchId)) {
			problems.push({ path: folderPath, code: "unexpected", message: "This is not a review folder." });
			return null;
		}
		const report = (path: string, error: unknown): void => void problems.push({
			path, batchId,
			code: error instanceof ExternalReviewError ? error.code : "unavailable",
			message: error instanceof Error ? error.message : "The file could not be read.",
		});

		const children = this.childPaths(folderPath);
		if (children.length === 0) return null;
		let review: ExternalReviewPackage;
		try {
			review = await parseReview(await this.readText(reviewPath(batchId)));
			if (review.batchId !== batchId) throw new ExternalReviewError("corrupt", "The review belongs to a different folder.");
		} catch (error) {
			report(reviewPath(batchId), error);
			return null;
		}
		const beforeEvents = problems.length;
		const eventsFolder = `${folderPath}/${EVENTS_FOLDER}`;
		const eventsNode = this.app.vault.getAbstractFileByPath(eventsFolder);
		if (eventsNode && !(eventsNode instanceof TFolder)) {
			problems.push({ path: eventsFolder, batchId, code: "unexpected", message: "The review history needs a folder." });
			return null;
		}
		for (const path of children) {
			if (path === reviewPath(batchId) || path === eventsFolder) continue;
			// It can be the author's own note, so it is never opened. Anything but a
			// copy of review.json can hold events that are missing here.
			if (this.isReviewCopy(path, reviewPath(batchId))) extras.push(path);
			else problems.push({ path, batchId, code: "unexpected", message: "This file is not part of the review." });
		}
		const events: ExternalReviewEvent[] = [];
		const copies: Array<{ path: string; event: ExternalReviewEvent }> = [];
		for (const path of this.childPaths(eventsFolder)) {
			// Anything else holds the review unread, as beside review.json. It can be an event under another name.
			if (!isEventName(path)) {
				problems.push({ path, batchId, code: "unexpected", message: "This file is not part of the review." });
				continue;
			}
			try {
				const event = await parseEvent(await this.readText(path));
				if (!eventBelongsTo(event, review)) throw new ExternalReviewError("corrupt", "The event does not belong to this review.");
				if (eventPath(batchId, event.id) === path) events.push(event);
				else copies.push({ path, event });
			} catch (error) {
				report(path, error);
			}
		}
		for (const { path, event } of copies) {
			// A copy is only extra when the event it repeats is here, word for word.
			const original = events.find(({ id }) => id === event.id);
			if (original && await serializeEvent(original) === await serializeEvent(event)) extras.push(path);
			else report(path, new ExternalReviewError("corrupt", "The event does not belong to this review."));
		}
		// A partial event history can hide an archive or a move. Keep the pass
		// unavailable until the complete history can be read.
		return problems.length === beforeEvents ? this.project(review, events) : null;
	}

	/** Judged by name and size alone. Sync services keep the start of the name; an event is named by its ID. */
	private isReviewCopy(path: string, original: string): boolean {
		const sizeOf = (each: string): number | null => {
			const file = this.app.vault.getAbstractFileByPath(each);
			return file instanceof TFile ? file.stat.size : null;
		};
		return /^review\b.*\.json$/i.test(nameOf(path)) && sizeOf(path) !== null && sizeOf(path) === sizeOf(original);
	}

	private project(review: ExternalReviewPackage, unsorted: ExternalReviewEvent[]): StoredReview {
		const events = [...unsorted].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
		const archive = currentEvents(events, "archive", "");
		const folders = currentEvents(events, "folder", "");
		const bookFolder = folders[0]?.value ?? review.bookFolder;
		const disputed = review.scenes.map((_, index) => hasConflict(currentEvents(events, "move", String(index))));
		const paths = review.scenes.map((scene, index) => disputed[index] || hasConflict(folders) ? null
			: this.projectPath(currentEvents(events, "move", String(index))[0]?.value ?? scene.path, review.bookFolder, bookFolder));
		const roots = folders.length ? folders.map(({ value }) => value) : [review.bookFolder];
		const placesOf = (index: number): string[] => {
			const moves = currentEvents(events, "move", String(index));
			const values = moves.length ? moves.map(({ value }) => value) : [review.scenes[index]?.path ?? ""];
			return roots.flatMap((root) => values.map((value) => normalizePath(this.projectPath(value, review.bookFolder, root))));
		};
		// The one note with the scene's id, when a device recorded it there. Any other note can have been given the id.
		const settledPath = (index: number): string | null => {
			const [note, ...others] = this.disputedNotes({ review, bookFolder, placesOf }, index);
			return note && others.length === 0 && placesOf(index).includes(note.path)
				&& !this.isPlaceOfAnotherScene(note.path, review.scenes[index]?.sceneId, note.path) ? note.path : null;
		};
		const settles = !hasConflict(folders) && review.scenes.some(({ sceneId }, index) => sceneId && disputed[index]);
		return {
			bookFolder,
			review,
			events,
			placesOf,
			// When devices disagree the pass stays visible, so no work is hidden.
			archived: archive.length > 0 && archive.every((event) => event.value === "archived"),
			// Asked each time, so deleting the extra note unlocks the pass at once.
			get paths() {
				if (!settles) return paths;
				return paths.map((path, index) => path ?? settledPath(index));
			},
		};
	}

	/**
	 * The notes that can be a scene devices renamed differently: those of the
	 * manuscript with its id, and any at a place it was given that has its id or
	 * has not been read yet.
	 */
	private disputedNotes({ review, bookFolder, placesOf }: Pick<StoredReview, "review" | "bookFolder" | "placesOf">, index: number): TFile[] {
		const sceneId = idKey(review.scenes[index]?.sceneId);
		if (!sceneId) return [];
		const places = placesOf(index);
		const files = this.app.vault.getMarkdownFiles().filter((file) => !this.isCutFile(file));
		const notes = files.filter((file) => hasSceneId(this.app, file, sceneId) && (places.includes(file.path) || this.isManuscriptNote(file, bookFolder)));
		if (notes.length === 0) return [];
		return [...notes, ...files.filter((file) => places.includes(file.path) && !notes.includes(file) && !this.app.metadataCache.getFileCache(file))];
	}

	/** For each scene that locks its pass: the notes that have its id, or none when the notes can't settle it. */
	disputes(): string[][] {
		return this.sorted().flatMap((record) => record.archived ? [] : record.paths.flatMap((path, index) => {
			if (path !== null) return [];
			const notes = this.disputedNotes(record, index);
			return [notes.length > 1 ? notes.map((file) => file.path).sort() : []];
		}));
	}

	private belongsTo(scene: ExternalReviewScene, recordedPath: string | null, notePath: string, noteId: string, bookFolder: string): boolean {
		if (recordedPath === null) return false;
		const samePath = normalizePath(recordedPath) === notePath;
		const sceneId = idKey(scene.sceneId);
		if (!sceneId) return samePath;
		if (noteId !== sceneId) {
			const file = this.app.vault.getAbstractFileByPath(notePath);
			if (!samePath || !noteId || !(file instanceof TFile) || idKey(getSceneIdForFile(this.app, file)) !== noteId || !hasSceneId(this.app, file, sceneId)) return false;
		}
		if (samePath) return true;
		// An unrecorded move is safe only if no other note claims this ID.
		if (this.hasNoteWithId(sceneId, bookFolder, notePath)) return false;
		// The original note still being there makes this a copy, even when its folder
		// is left out of the manuscript or its id has not been read yet.
		const original = this.app.vault.getAbstractFileByPath(recordedPath);
		if (!(original instanceof TFile)) return true;
		const isStillScene = hasSceneId(this.app, original, sceneId) && !this.isCutFile(original) && (!bookFolder || isPathInFolderScope(original.path, bookFolder));
		return !isStillScene && idKey(getSceneIdForFile(this.app, original)) !== "";
	}

	/** Every note except cut files, by each id it has. Reads no note's text. */
	private notesById(): Map<string, TFile[]> {
		const notes = new Map<string, TFile[]>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (this.isCutFile(file)) continue;
			for (const id of new Set(getSceneIdsForFile(this.app, file).map(idKey))) {
				if (id) notes.set(id, [...notes.get(id) ?? [], file]);
			}
		}
		return notes;
	}

	/**
	 * Whether a scene can be at this note although no move there was recorded.
	 * The note has to be one of the manuscript's, and not the place of another
	 * scene of any review, archived ones included: a reviewed note that was given
	 * a second scene's id is still itself. Only when its own scene is seen at
	 * another note did the two scenes really move.
	 */
	private canHaveMovedTo(notePath: string, sceneId: string | undefined, bookFolder: string): boolean {
		const note = this.app.vault.getAbstractFileByPath(notePath);
		return note instanceof TFile && this.isManuscriptNote(note, bookFolder) && !this.isPlaceOfAnotherScene(notePath, sceneId, notePath);
	}

	/** Whether another scene of any review is recorded here, and its id is on no note but the one at `notePath`. */
	private isPlaceOfAnotherScene(place: string, sceneId: string | undefined, notePath: string): boolean {
		const id = idKey(sceneId);
		return [...this.records.values()].some((record) => record.review.scenes.some((scene, index) => {
			const other = idKey(scene.sceneId);
			return other !== id && record.placesOf(index).includes(place) && !(other && this.hasNoteWithId(other, record.bookFolder, notePath));
		}));
	}

	private isPlaceOfSceneWithoutId(place: string): boolean {
		return this.sorted().some((record) => !record.archived && record.review.scenes.some(({ sceneId }, index) => !idKey(sceneId) && record.placesOf(index).includes(place)));
	}

	/** Whether another note of the manuscript has this scene's id. */
	private hasNoteWithId(id: string, bookFolder: string, exceptPath: string): boolean {
		return this.app.vault.getMarkdownFiles().some((file) => normalizePath(file.path) !== exceptPath
			&& hasSceneId(this.app, file, id) && this.isManuscriptNote(file, bookFolder));
	}

	private isManuscriptNote(file: TFile, bookFolder: string): boolean {
		return isManuscriptNote(this.app, file, bookFolder, this.bookScope?.(), this.cutFolder());
	}

	private standingOf(record: StoredReview, index: number, notes: ReadonlyMap<string, TFile[]>): SceneStanding {
		const { review, bookFolder } = record, path = normalizePath(record.paths[index] ?? ""), sceneId = review.scenes[index]?.sceneId;
		const isInBook = (file: { path: string }): boolean => !bookFolder || isPathInFolderScope(file.path, bookFolder);
		// The author moved it out of the book. It can't be decided there, so it holds nothing open.
		if (!isInBook({ path })) return "deleted";
		const hidden = (reason: HiddenScene["reason"], among: readonly string[] = []): HiddenScene => ({ path, sceneId, reason, notes: [...among].sort() });
		const node = this.app.vault.getAbstractFileByPath(path);
		const id = idKey(sceneId);
		if (node instanceof TFile && !this.isCutFile(node)) {
			// blockIn serves no block to a note that is the recorded place of two of the review's scenes.
			const noteId = idKey(getSceneIdForFile(this.app, node));
			const isHere = (scene: ExternalReviewScene, at: number): boolean => normalizePath(record.paths[at] ?? "") === path && this.belongsTo(scene, path, path, noteId, bookFolder);
			if (isHere(review.scenes[index]!, index) && review.scenes.filter(isHere).length > 1) return hidden("place");
			const other = id ? undefined : this.otherClaim(record, path, noteId);
			if (other !== undefined) return hidden("id", [other]);
		}
		if (!id) return !(node instanceof TFile) ? hidden("missing") : this.isCutFile(node) ? "deleted" : "shown";
		const withId = notes.get(id) ?? [];
		if (node instanceof TFile && withId.includes(node)) return "shown";
		// A note whose id Obsidian has not read yet can be the scene. An empty one is never read.
		if (this.app.vault.getMarkdownFiles().some((file) => file.stat.size > 0 && isInBook(file) && !this.isCutFile(file) && !this.app.metadataCache.getFileCache(file))) return "unknown";
		const occupant = node instanceof TFile && !this.isCutFile(node) ? node : null;
		const elsewhere = withId.filter((file) => this.canHaveMovedTo(file.path, sceneId, bookFolder));
		const [only] = elsewhere;
		if (elsewhere.length > 1) return hidden("copies", elsewhere.map((file) => file.path));
		if (only && this.belongsTo(review.scenes[index]!, path, only.path, idKey(getSceneIdForFile(this.app, only)), bookFolder)) return "shown";
		// A reviewed scene renamed onto a deleted one's place is still itself.
		const isOtherScene = occupant && review.scenes.some((scene, other) => other !== index && idKey(scene.sceneId) !== ""
			&& normalizePath(record.paths[other] ?? "") === path && hasSceneId(this.app, occupant, idKey(scene.sceneId)));
		// Given another reviewed scene's id, or that scene renamed onto this place: the author knows which.
		if (occupant && !isOtherScene) return hidden("id", review.scenes.flatMap((scene, other) => other !== index && idKey(scene.sceneId) !== ""
			&& hasSceneId(this.app, occupant, idKey(scene.sceneId)) ? [normalizePath(record.paths[other] ?? "")] : []).slice(0, 1));
		// The note with this id is at the place of another review's scene, so blockIn keeps this feedback from it.
		const isPlaceHere = (place: string): boolean => record.paths.some((each) => normalizePath(each ?? "") === place);
		if (withId.some((file) => !isPlaceHere(file.path) && this.isPlaceOfAnotherScene(file.path, sceneId, file.path))) return hidden("missing");
		// A copy outside the manuscript can also be the scene, moved while its review could not be read.
		// So can one at the place of a scene saved without an id. That scene's feedback shows there, so nothing else would tell the author.
		return withId.some((file) => !this.isManuscriptNote(file, bookFolder) || elsewhere.includes(file) || (!occupant && this.isPlaceOfSceneWithoutId(file.path)))
			? hidden("missing") : "deleted";
	}

	private isCutDestination(path: string): boolean {
		if (isCutArchivePath(path, this.cutFolder())) return true;
		const target = this.app.vault.getAbstractFileByPath(path);
		return target instanceof TFile && isCutClassFile(this.app, target);
	}

	private isCutFile(file: TFile): boolean {
		return isCutNote(this.app, file, this.cutFolder());
	}

	private async append(batchId: string, type: ExternalReviewEventType, subject: string, value: string, at = Date.now(), resolveConflict = false): Promise<ExternalReviewEvent> {
		const record = this.records.get(batchId);
		if (!record || !(this.app.vault.getAbstractFileByPath(reviewPath(batchId)) instanceof TFile)) {
			throw new ExternalReviewError("missing", "This review is not available.");
		}
		const current = currentEvents(record.events, type, subject);
		const conflict = hasConflict(current);
		if (conflict && !resolveConflict) throw new ExternalReviewError("conflict", "This item has two different decisions. Choose one first.");
		if (!conflict && current[0]?.value === value) return current[0];
		const event: ExternalReviewEvent = {
			id: crypto.randomUUID(), batchId, review: record.review.checksum, at, type, subject, value, replaces: current.map((item) => item.id),
		};
		await this.putEvent(event);
		this.records.set(batchId, this.project(record.review, [...record.events, event]));
		return event;
	}

	/** True when written, false when the identical package was already there. */
	private async putReview(review: ExternalReviewPackage, text: string): Promise<boolean> {
		const { batchId } = review;
		// macOS and Windows treat these as one folder.
		const twin = this.childPaths(EXTERNAL_REVIEWS_FOLDER).map(nameOf).some((name) => name !== batchId && name.toLowerCase() === batchId.toLowerCase());
		if (twin) throw new ExternalReviewError("collision", "Another review already uses this batch id.");
		return this.putFile(reviewPath(batchId), text, async (existing) => (await parseReview(existing)).checksum === review.checksum);
	}

	private async putEvent(event: ExternalReviewEvent): Promise<boolean> {
		const text = await serializeEvent(event);
		return this.putFile(eventPath(event.batchId, event.id), text, async (existing) => await serializeEvent(await parseEvent(existing)) === text);
	}

	private async putFile(path: string, text: string, isSame: (existing: string) => Promise<boolean>): Promise<boolean> {
		if (this.app.vault.getAbstractFileByPath(path)) {
			const existing = await this.readText(path);
			if (await isSame(existing).catch(() => false)) return false;
			throw new ExternalReviewError("collision", "A different file is already saved for this review.");
		}
		const blocked = await ensureVaultFolderPath(this.app, path.slice(0, path.lastIndexOf("/")), { stopAtFile: true });
		if (blocked) throw new ExternalReviewError("unavailable", `A file is in the place of the folder ${blocked}.`);
		try {
			// create() refuses an existing file, including one not indexed yet.
			await this.app.vault.create(path, text);
		} catch (cause) {
			throw new ExternalReviewError("unavailable", "The review could not be saved.", { cause });
		}
		if (await this.readText(path) !== text) throw new ExternalReviewError("unavailable", "The review was not saved completely.");
		return true;
	}

	private async readText(path: string): Promise<string> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new ExternalReviewError("missing", "The review file is missing.");
		try {
			const text = await this.app.vault.read(file);
			this.textsRead?.set(path, text);
			return text;
		} catch (cause) {
			throw new ExternalReviewError("unavailable", "The review file could not be read.", { cause });
		}
	}

	private async parseSnapshot(snapshot: unknown): Promise<Array<{ review: ExternalReviewPackage; events: ExternalReviewEvent[] }>> {
		const raw = snapshot as Partial<ExternalReviewSnapshot> | null;
		if (!raw || typeof raw !== "object" || raw.version !== 1 || !Array.isArray(raw.reviews)) throw new ExternalReviewError("unsupported", "This is not a review backup this version can read.");
		const seen = new Set<string>();
		const parsed: Array<{ review: ExternalReviewPackage; events: ExternalReviewEvent[] }> = [];
		for (const entry of raw.reviews as unknown[]) {
			const { review: text, events: texts } = (entry ?? {}) as { review?: unknown; events?: unknown };
			if (typeof text !== "string" || !Array.isArray(texts) || !texts.every((item): item is string => typeof item === "string")) throw new ExternalReviewError("corrupt", "The review backup is damaged.");
			const review = await parseReview(text);
			const events = await Promise.all(texts.map((item) => parseEvent(item)));
			if (seen.has(review.batchId.toLowerCase()) || !events.every((event) => eventBelongsTo(event, review))) throw new ExternalReviewError("corrupt", "The review backup is damaged.");
			seen.add(review.batchId.toLowerCase());
			parsed.push({ review, events });
		}
		return parsed;
	}

	private childPaths(folderPath: string): string[] {
		const folder = this.app.vault.getAbstractFileByPath(folderPath);
		return folder instanceof TFolder ? folder.children.map((child) => child.path).sort() : [];
	}

	private sorted(): StoredReview[] {
		return [...this.records.values()].sort((a, b) => a.review.importedAt - b.review.importedAt || (a.review.batchId < b.review.batchId ? -1 : 1));
	}
}

function isWholeBook(scope: Pick<ActiveBookScopeInfo, "sourceFolder" | "target" | "unavailableReason">): boolean {
	const { target } = scope;
	return !scope.unavailableReason && (!target || (!target.excludedFolders.length &&
		(target.kind === "radial" || target.kind === "vault" || (target.kind === "folder" && target.includeSubfolders))));
}
