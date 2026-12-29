import { normalizePath, TFile, TFolder, type App, type TAbstractFile } from "obsidian";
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
} from "../core/review/ExternalReviewPackage";
import { noteWords, sceneLinkKey, wordsPrint, type SceneLink, type SceneLinks } from "../core/review/SceneLinks";
import { ensureVaultFolderPath } from "../core/VaultFolders";
import { getSceneIdForFile, getSceneIdsForFile, hasSceneId, isCutArchivePath, isCutClassFile, isPathInFolderScope, isPathInManuscriptScope, type ActiveBookScopeInfo } from "../core/VaultScope";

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

interface StoredReview {
	bookFolder: string;
	review: ExternalReviewPackage;
	events: ExternalReviewEvent[];
	archived: boolean;
	/** Current path per scene; null while devices disagree about a move. */
	paths: Array<string | null>;
	/** The same places in original book coordinates, which a renamed book does not change. */
	places: string[];
}

/** A note's id changed while its words stayed the same. */
export interface SceneIdChange {
	path: string;
	from: string;
	to: string;
}

/** Keeps the scene links in the plugin's own data. */
export interface SceneLinkStore {
	read(): Readonly<SceneLinks>;
	/** Null removes a link. */
	save(changes: Record<string, SceneLink | null>, idChange?: SceneIdChange): void;
}

/** A reviewed note as last read. */
interface SeenNote {
	id: string;
	ids: string[];
	words: string;
}

/** Keeps, in the plugin's own data, the moves being added to a review until all are. */
export interface PendingMoveStore {
	read(): Readonly<Record<string, string[]>>;
	/** Null when every move is in the review. */
	save(batchId: string, events: string[] | null): Promise<void>;
}

/** The notes behind a review as last read. Obsidian keeps one object per note through every rename. */
interface FollowedReview {
	record: StoredReview;
	root: TFolder | null;
	notes: Array<TFile | null>;
	/** The review can't be read now. */
	unreadable: boolean;
	/** Events this follower added itself. They are not another device's news. */
	own: Set<string>;
	/** Moves were added here, so a rename still waiting to be recorded can be an old one. */
	settled: boolean;
}

const batchFolder = (batchId: string): string => `${EXTERNAL_REVIEWS_FOLDER}/${batchId}`;
const reviewPath = (batchId: string): string => `${batchFolder(batchId)}/${REVIEW_FILE}`;
const eventPath = (batchId: string, id: string): string => `${batchFolder(batchId)}/${EVENTS_FOLDER}/${id}.json`;
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const idKey = (sceneId: string | undefined): string => sceneId?.trim().toLowerCase() ?? "";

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
	private isLoaded = false;
	private tail: Promise<unknown> = Promise.resolve();
	private readonly createdTexts = new WeakMap<ExternalReviewReceipt, string>();
	private readonly seen = new WeakMap<TFile, SeenNote>();
	/** Without it, a scene whose id changes is not followed. */
	links?: SceneLinkStore;
	private readonly followed = new Map<string, FollowedReview>();
	/** Without it, a rename made while a review can't be read is not added to the review. */
	moves?: PendingMoveStore;

	constructor(private readonly app: App, private readonly cutFolder: () => string = () => "") {}

	get loaded(): boolean {
		return this.isLoaded;
	}

	/** Files load() could not use. Their contents are left untouched. */
	get issues(): readonly ExternalReviewIssue[] {
		return this.problems;
	}

	/** Identity survives a failed read. Never interpret a damaged pass as embedded. */
	hasReviewFiles(id: string): boolean {
		return this.records.has(id) || this.problems.some(issue => issue.batchId === id);
	}

	knownBatchIds(): string[] {
		const ids = new Set(this.records.keys());
		for (const issue of this.problems) if (issue.batchId) ids.add(issue.batchId);
		return [...ids];
	}

	/** Rebuilds the cache from the vault. One damaged package never hides the rest. */
	load(): Promise<void> {
		return this.run(async () => {
			await this.loadNow();
			await this.readNotes();
		});
	}

	/** Writes a new package, or recognises the identical one. Never overwrites. */
	async create(input: ExternalReviewInput): Promise<ExternalReviewReceipt> {
		const review = await buildReview(input);
		return this.run(async () => {
			await this.ensureLoaded();
			const text = serializeReview(review);
			const created = await this.putReview(review, text);
			// A review imported again starts from where its scenes are now.
			if (created) this.followed.delete(review.batchId);
			if (created && this.moves?.read()[review.batchId]) await this.moves.save(review.batchId, null);
			await this.refresh(review.batchId);
			if (!this.records.has(review.batchId)) throw new ExternalReviewError("unavailable", "The review was saved but could not be read back.");
			const receipt: ExternalReviewReceipt = Object.freeze({ batchId: review.batchId, checksum: review.checksum, created });
			if (created) this.createdTexts.set(receipt, text);
			await this.readNotes();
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
		const blocks: string[] = [];
		for (const record of this.sorted()) {
			const { review, archived, paths, bookFolder } = record;
			// A pass is one unit for both inventory and editing. Never expose
			// a subset under an unavailable pass identity.
			if (archived || paths.includes(null) || (bookFolder && !isPathInFolderScope(notePath, bookFolder))) continue;
			const matches = review.scenes.flatMap((scene, index) =>
				this.belongsTo(record, index, notePath, idKey(sceneId)) ? [{ scene, index }] : []);
			// A note seen to take over another scene's id is still the scene it was.
			const followed = matches.length > 1 ? matches.filter(({ index }) =>
				this.linkOf(record, index)?.id !== undefined && normalizePath(paths[index] ?? "") === notePath) : matches;
			// Conflicting move events or two source scenes targeting one note
			// cannot safely share a session or item IDs.
			if (followed.length === 1 && followed[0]) blocks.push(followed[0].scene.block);
		}
		return blocks;
	}

	/**
	 * How many of a pass's scenes still exist, whether or not their feedback can
	 * be shown: hidden feedback must not let the pass finish. A scene that was
	 * deleted or cut does not count. Undefined when the pass can't be read.
	 */
	liveSceneCount(batchId: string): number | undefined {
		const record = this.records.get(batchId);
		if (!record || record.paths.includes(null)) return undefined;
		const { review, paths, places, bookFolder } = record;
		const ids = new Set<string>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			// A copy of the book elsewhere shares its ids.
			if (!this.isInBook(file, bookFolder) || this.isCutFile(file)) continue;
			for (const id of getSceneIdsForFile(this.app, file)) ids.add(idKey(id));
		}
		return review.scenes.filter((scene, index) => {
			const link = this.linkOf(record, index), sceneId = idKey(scene.sceneId);
			if (sceneId && (ids.has(sceneId) || (link?.id && ids.has(link.id)))) return true;
			if (link?.gone && link.gone.place === places[index]) return false;
			const file = this.app.vault.getAbstractFileByPath(normalizePath(paths[index] ?? ""));
			if (!(file instanceof TFile) || this.isCutFile(file)) return false;
			// Another scene of the same review may have been given this place.
			return !sceneId || !review.scenes.some((other) => other !== scene && other.sceneId && hasSceneId(this.app, file, other.sceneId));
		}).length;
	}

	/**
	 * Call from the metadata cache's change event, with the note's text. When a
	 * reviewed note is given another id and its words are the same, it is still
	 * the same note, and its feedback follows it.
	 */
	noteChanged(file: TFile, text: string): void {
		if (!this.links) return;
		const before = this.seen.get(file);
		const now = this.look(file, text);
		if (!now) return;
		const same = before !== undefined && now.words !== "" && before.words === now.words;
		const changes: Record<string, SceneLink | null> = {};
		for (const { record, index } of this.scenesAt(file.path)) {
			const key = sceneLinkKey(record.review.checksum, index), sceneId = idKey(record.review.scenes[index]?.sceneId);
			const saved = this.linkOf(record, index);
			let link = saved;
			const known = link?.id ?? sceneId;
			// A deleted note that came back, from the trash or through sync.
			const cameBack = (known && now.ids.includes(known)) || (now.words && link?.gone?.text === wordsPrint(now.words));
			if (link?.gone?.place === record.places[index] && cameBack) link = { ...link, gone: undefined };
			if (sceneId && same && link?.gone?.place !== record.places[index]) {
				if (now.ids.includes(sceneId)) link = { ...link, id: undefined, created: undefined };
				else if (!(known && now.ids.includes(known)) && (known ? before.ids.includes(known) : before.ids.length === 0)) {
					link = { ...link, id: idKey(now.id), created: file.stat.ctime };
				}
			}
			if (JSON.stringify(link ?? {}) !== JSON.stringify(saved ?? {})) changes[key] = link?.id === undefined && !link?.gone ? null : link;
		}
		const idChange = same && before.id && before.id !== now.id ? { path: file.path, from: before.id, to: now.id } : undefined;
		if (idChange || Object.keys(changes).length > 0) this.links.save(changes, idChange);
	}

	/** Call from the vault's delete event. A note written there later is a different one. */
	noteDeleted(path: string, node?: TAbstractFile): void {
		if (!this.links) return;
		const words = node instanceof TFile ? this.seen.get(node)?.words ?? "" : "";
		const changes: Record<string, SceneLink | null> = {};
		for (const { record, index } of this.scenesAt(path, true)) {
			const saved = this.linkOf(record, index), place = record.places[index];
			// A deleted folder can be reported after each note in it.
			if (place === undefined || (saved?.gone?.place === place && !words)) continue;
			changes[sceneLinkKey(record.review.checksum, index)] = { ...saved, gone: { place, text: wordsPrint(words) } };
		}
		if (Object.keys(changes).length > 0) this.links.save(changes);
	}

	private linkOf(record: StoredReview, index: number): SceneLink | undefined {
		return this.links?.read()[sceneLinkKey(record.review.checksum, index)];
	}

	/** The reviewed scenes last known at a path, or anywhere in it. */
	private scenesAt(path: string, inside = false): Array<{ record: StoredReview; index: number }> {
		const at = normalizePath(path);
		const unreadable = [...this.followed.values()].filter((each) => each.unreadable)
			.map(({ record, notes }) => ({ record, paths: notes.map((note) => note?.path ?? null) }));
		return [...[...this.records.values()].map((record) => ({ record, paths: record.paths })), ...unreadable].flatMap(({ record, paths }) => paths.flatMap((scenePath, index) =>
			scenePath !== null && (normalizePath(scenePath) === at || (inside && normalizePath(scenePath).startsWith(at + "/"))) ? [{ record, index }] : []));
	}

	private look(file: TFile, text: string): SeenNote | null {
		if (this.isCutFile(file) || this.scenesAt(file.path).length === 0) return null;
		const note: SeenNote = {
			id: getSceneIdForFile(this.app, file) ?? "", ids: getSceneIdsForFile(this.app, file).map(idKey).filter(Boolean), words: noteWords(text),
		};
		this.seen.set(file, note);
		return note;
	}

	/** Reads each reviewed note once, so a later change can be compared with it. */
	private async readNotes(): Promise<void> {
		if (!this.links) return;
		for (const path of new Set([...this.records.values()].flatMap((record) => record.paths))) {
			const file = path === null ? null : this.app.vault.getAbstractFileByPath(normalizePath(path));
			if (!(file instanceof TFile) || this.seen.has(file)) continue;
			await this.readNote(file);
		}
	}

	private async readNote(file: TFile): Promise<void> {
		if (!this.links) return;
		try {
			this.noteChanged(file, await this.app.vault.cachedRead(file));
		} catch (error) {
			console.warn("Editorialist could not read a reviewed scene.", error);
		}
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
			if (folder ? isCutArchivePath(to + "/scene.md", this.cutFolder()) : this.isCutDestination(to)) {
				const cut = this.app.vault.getAbstractFileByPath(to);
				if (cut && !this.app.vault.getAbstractFileByPath(from)) this.noteDeleted(from, cut);
				return 0;
			}
			let moved = 0;
			const failures: Error[] = [];
			const recordMove = async (batchId: string, type: "folder" | "move", subject: string, value: string, scenes: number): Promise<void> => {
				try {
					await this.append(batchId, type, subject, value);
					moved += scenes;
				} catch (error) {
					failures.push(error instanceof Error ? error : new Error(String(error)));
				}
			};
			for (const record of this.sorted()) {
				const root = record.bookFolder;
				// Moves added after the review could be read again are the newest.
				// An older rename still in the queue must not be applied on top.
				const followed = this.followed.get(record.review.batchId);
				const isCurrent = (node: TAbstractFile | null | undefined, path: string): boolean =>
					followed?.settled === true && this.isInVault(node) && node.path === normalizePath(path);
				// A conflict can have several current roots. A rename of any
				// one must report the conflict before choosing a destination.
				const matchingRoot = folder && !isCurrent(followed?.root, root) && this.bookRoots(record).find(candidate =>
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
				for (const [index, path] of [...record.paths].entries()) {
					if (path === null) {
						// Never guess which device won. Report a rename of any current
						// candidate, including a subfolder on either side of a split.
						const scene = record.review.scenes[index];
						if (!scene) continue;
						const moves = currentEvents(record.events, "move", String(index));
						const candidates = moves.length ? moves.map(event => event.value) : [scene.path];
						if (this.bookRoots(record).some(book => candidates.some(candidate =>
							movedDestination(this.projectPath(candidate, record.review.bookFolder, book)) !== null))) {
							failures.push(new ExternalReviewError("conflict", "The review has conflicting moves for this scene."));
						}
						continue;
					}
					const destination = movedDestination(path);
					if (!destination || this.isGone(record, index) || isCurrent(followed?.notes[index], path)) continue;
					// Store a scene move in original book coordinates. One folder event
					// can then rebase the whole pass, including any earlier moves.
					// A leading slash tags a vault-relative move outside the book. It
					// cannot collide with a valid scene path, even if the old root is reused.
					const saved = matchingRoot ? "/" + destination : !root ? destination : destination.startsWith(root + "/")
						? record.review.bookFolder + destination.slice(root.length) : "/" + destination;
					await recordMove(record.review.batchId, "move", String(index), saved, 1);
				}
			}
			const [failure] = failures;
			if (failure) throw failure;
			// A cut scene can be back in its place, and an id can have changed
			// before the rename was recorded here.
			const node = this.app.vault.getAbstractFileByPath(to);
			if (node instanceof TFile && this.scenesAt(to).length > 0) await this.readNote(node);
			await this.readNotes();
			return moved;
		});
	}

	private isInVault<T extends TAbstractFile>(node: T | null | undefined): node is T {
		return node !== null && node !== undefined && this.app.vault.getAbstractFileByPath(node.path) === node;
	}

	/** Remembers the notes behind a review that was just read. */
	private follow(record: StoredReview): void {
		const { review: { batchId, checksum }, bookFolder, paths } = record;
		const last = this.followed.get(batchId);
		const before = last?.record.review.checksum === checksum ? last : undefined;
		// A rename can be waiting to be recorded, with another note already at the
		// old path. The note known until now is the scene while its place is the same.
		const keep = <T extends TAbstractFile>(node: T | null | undefined, was: string | null | undefined, path: string | null): T | null =>
			this.isInVault(node) && path !== null && (was === path || node.path === normalizePath(path)) ? node : null;
		const at = (path: string | null): TAbstractFile | null => path ? this.app.vault.getAbstractFileByPath(normalizePath(path)) : null;
		const folder = at(bookFolder);
		this.followed.set(batchId, {
			record,
			root: keep(before?.root, before?.record.bookFolder, bookFolder) ?? (folder instanceof TFolder ? folder : null),
			notes: paths.map((path, index) => {
				const node = at(path);
				return keep(before?.notes[index], before?.record.paths[index], path) ?? (node instanceof TFile ? node : null);
			}),
			unreadable: false, own: before?.own ?? new Set(), settled: before?.settled ?? false,
		});
	}

	/**
	 * After each read of a review. One that can't be read now keeps the notes it
	 * had. Once it can, the places its notes were moved to meanwhile are added to
	 * it. Until they all are, it stays unavailable: a part of them could show one
	 * scene's feedback on another.
	 */
	private async settle(batchId: string): Promise<void> {
		if (!this.moves) return;
		const followed = this.followed.get(batchId);
		const read = this.records.get(batchId);
		if (!read) {
			if (!this.problems.some((issue) => issue.batchId === batchId)) this.followed.delete(batchId);
			else if (followed) followed.unreadable = true;
			return;
		}
		try {
			const pending = this.moves.read()[batchId] ?? [];
			const left = await Promise.all(pending.map((text) => parseEvent(text).catch(() => null)));
			await this.addMoves(batchId, left.filter((event): event is ExternalReviewEvent => event !== null && eventBelongsTo(event, read.review)), pending.length > 0);
			if (followed?.unreadable) {
				const events = this.missedMoves(followed, this.records.get(batchId) ?? read);
				if (events.length > 0) {
					for (const event of events) followed.own.add(event.id);
					await this.moves.save(batchId, await Promise.all(events.map((event) => serializeEvent(event))));
					await this.addMoves(batchId, events, true);
					followed.settled = true;
				}
			}
			this.follow(this.records.get(batchId) ?? read);
		} catch (error) {
			console.warn("Editorialist: a renamed scene could not be added to its review.", error);
			this.forget(batchId);
			this.problems.push({ path: batchFolder(batchId), batchId, code: "unavailable", message: "A renamed scene could not be saved." });
			if (followed) followed.unreadable = true;
		}
	}

	private async addMoves(batchId: string, events: ExternalReviewEvent[], pending: boolean): Promise<void> {
		const record = this.records.get(batchId);
		if (!record || !pending) return;
		const added = events.filter((event) => !record.events.some(({ id }) => id === event.id));
		for (const event of added) await this.putEvent(event);
		if (added.length > 0) this.records.set(batchId, this.project(record.review, [...record.events, ...added]));
		// Adding them again changes nothing, so a list that could not be cleared does no harm.
		await this.moves?.save(batchId, null).catch((error: unknown) => console.warn("Editorialist: finished moves are still listed.", error));
	}

	/**
	 * The moves a review missed while it could not be read. Only for a note that
	 * is certainly the same one, and only where the review has no other news.
	 */
	private missedMoves(followed: FollowedReview, record: StoredReview): ExternalReviewEvent[] {
		const { review, events, bookFolder, places } = record;
		if (followed.record.review.checksum !== review.checksum) return [];
		const known = new Set([...followed.record.events.map(({ id }) => id), ...followed.own]);
		const noNews = (type: "folder" | "move", subject: string): boolean => {
			const current = currentEvents(events, type, subject);
			return !hasConflict(current) && current.every(({ id }) => known.has(id));
		};
		const root = !bookFolder ? "" : this.isInVault(followed.root) ? followed.root.path : null;
		if (root === null || (root !== bookFolder && !noNews("folder", ""))) return [];
		if (root && (!isVaultPath(root) || isPathInFolderScope(root, EXTERNAL_REVIEWS_FOLDER) || isCutArchivePath(root + "/scene.md", this.cutFolder()))) return [];

		const missed: ExternalReviewEvent[] = [];
		const add = (type: "folder" | "move", subject: string, value: string): void => void missed.push({
			id: crypto.randomUUID(), batchId: review.batchId, review: review.checksum, at: Date.now(), type, subject, value,
			replaces: currentEvents(events, type, subject).map(({ id }) => id),
		});
		const left: Record<string, SceneLink | null> = {};
		for (const [index, scene] of review.scenes.entries()) {
			const note = followed.notes[index], place = places[index];
			if (place === undefined || record.paths[index] === null || this.isGone(record, index)) continue;
			const carried = this.projectPath(place, review.bookFolder, root);
			const isMovable = this.isInVault(note) && isScenePath(note.path) && !this.isCutDestination(note.path);
			if (isMovable && note.path === normalizePath(carried)) continue;
			if (noNews("move", String(index)) && isMovable) {
				// The same coordinates recordRename() saves.
				add("move", String(index), !root ? note.path : note.path.startsWith(root + "/") ? review.bookFolder + note.path.slice(root.length) : "/" + note.path);
			} else if (!scene.sceneId && this.app.vault.getAbstractFileByPath(carried)) {
				// Without an id, a moved book would carry this feedback to a note
				// that may be another scene.
				if (root !== bookFolder) return [];
				if (this.isInVault(note) && noNews("move", String(index))) {
					left[sceneLinkKey(review.checksum, index)] = { ...this.linkOf(record, index), gone: { place, text: wordsPrint(this.seen.get(note)?.words ?? "") } };
				}
			}
		}
		if (Object.keys(left).length > 0) this.links?.save(left);
		if (root !== bookFolder) add("folder", "", root);
		return missed;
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
		const records = new Map<string, StoredReview>(), problems: ExternalReviewIssue[] = [];
		const root = this.app.vault.getAbstractFileByPath(EXTERNAL_REVIEWS_FOLDER);
		if (root && !(root instanceof TFolder)) {
			problems.push({ path: EXTERNAL_REVIEWS_FOLDER, code: "unavailable", message: "A file is in the place of the reviews folder." });
		}
		for (const path of this.childPaths(EXTERNAL_REVIEWS_FOLDER)) {
			const record = await this.readRecord(path, problems);
			if (record) records.set(record.review.batchId, record);
		}
		this.records = records;
		this.problems = problems;
		this.isLoaded = true;
		for (const batchId of new Set([...records.keys(), ...this.followed.keys()])) await this.settle(batchId);
	}

	private async refresh(batchId: string): Promise<void> {
		const problems: ExternalReviewIssue[] = [];
		const record = await this.readRecord(batchFolder(batchId), problems);
		this.forget(batchId);
		this.problems.push(...problems);
		if (record) this.records.set(batchId, record);
		await this.settle(batchId);
	}

	private forget(batchId: string): void {
		this.records.delete(batchId);
		this.problems = this.problems.filter((issue) => issue.batchId !== batchId);
	}

	private async readRecord(folderPath: string, problems: ExternalReviewIssue[]): Promise<StoredReview | null> {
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
			// A sync service's conflict copy, for example. Reported, never merged.
			if (path !== reviewPath(batchId) && path !== eventsFolder) problems.push({ path, batchId, code: "unexpected", message: "This file is not part of the review." });
		}
		const events: ExternalReviewEvent[] = [];
		for (const path of this.childPaths(eventsFolder)) {
			try {
				const event = await parseEvent(await this.readText(path));
				if (eventPath(batchId, event.id) !== path || !eventBelongsTo(event, review)) throw new ExternalReviewError("corrupt", "The event does not belong to this review.");
				events.push(event);
			} catch (error) {
				report(path, error);
			}
		}
		// A partial event history can hide an archive or a move. Keep the pass
		// unavailable until the complete history can be read.
		return problems.length === beforeEvents ? this.project(review, events) : null;
	}

	private project(review: ExternalReviewPackage, unsorted: ExternalReviewEvent[]): StoredReview {
		const events = [...unsorted].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
		const archive = currentEvents(events, "archive", "");
		const folders = currentEvents(events, "folder", "");
		const bookFolder = folders[0]?.value ?? review.bookFolder;
		const places = review.scenes.map((scene, index) => currentEvents(events, "move", String(index))[0]?.value ?? scene.path);
		return {
			bookFolder,
			review,
			events,
			// When devices disagree the pass stays visible, so no work is hidden.
			archived: archive.length > 0 && archive.every((event) => event.value === "archived"),
			paths: review.scenes.map((scene, index) => {
				const moves = currentEvents(events, "move", String(index));
				if (hasConflict(moves) || hasConflict(folders)) return null;
				return this.projectPath(places[index] ?? scene.path, review.bookFolder, bookFolder);
			}),
			places,
		};
	}

	private isGone(record: StoredReview, index: number): boolean {
		const gone = this.linkOf(record, index)?.gone;
		return gone !== undefined && gone.place === record.places[index];
	}

	private isInBook(file: TFile, bookFolder: string): boolean {
		return !bookFolder || isPathInFolderScope(file.path, bookFolder);
	}

	private belongsTo(record: StoredReview, index: number, notePath: string, noteId: string): boolean {
		const { bookFolder } = record, recordedPath = record.paths[index] ?? null;
		if (recordedPath === null) return false;
		const samePath = normalizePath(recordedPath) === notePath;
		const savedId = idKey(record.review.scenes[index]?.sceneId);
		if (!savedId) return samePath && !this.isGone(record, index);
		const link = this.linkOf(record, index);
		if (link?.id === "" && samePath && !noteId) {
			const file = this.app.vault.getAbstractFileByPath(notePath);
			return file instanceof TFile && !this.isGone(record, index) && file.stat.ctime === link.created;
		}
		// The id the note was seen to get, for as long as a note has it.
		const newId = link?.id ?? "";
		const sceneId = newId && this.app.vault.getMarkdownFiles().some((file) =>
			this.isInBook(file, bookFolder) && hasSceneId(this.app, file, newId) && !this.isCutFile(file)) ? newId : savedId;
		if (noteId !== sceneId) {
			const file = this.app.vault.getAbstractFileByPath(notePath);
			if (!samePath || !noteId || !(file instanceof TFile) || idKey(getSceneIdForFile(this.app, file)) !== noteId || !hasSceneId(this.app, file, sceneId)) return false;
		}
		if (samePath) return true;
		// A cut file keeps its scene's id but is never the scene: it neither
		// takes a moved scene's blocks nor competes for them.
		// An unrecorded move is safe only if no other note claims this ID.
		const claimedElsewhere = this.app.vault.getMarkdownFiles()
			.some((file) => this.isInBook(file, bookFolder) && normalizePath(file.path) !== notePath
				&& hasSceneId(this.app, file, sceneId) && !this.isCutFile(file));
		if (claimedElsewhere) return false;
		// The original note still being there, its id not read yet, makes this a copy.
		const original = this.app.vault.getAbstractFileByPath(recordedPath);
		return !(original instanceof TFile) || idKey(getSceneIdForFile(this.app, original)) !== "";
	}

	private isCutDestination(path: string): boolean {
		if (isCutArchivePath(path, this.cutFolder())) return true;
		const target = this.app.vault.getAbstractFileByPath(path);
		return target instanceof TFile && isCutClassFile(this.app, target);
	}

	private isCutFile(file: TFile): boolean {
		return isCutArchivePath(file.path, this.cutFolder()) || isCutClassFile(this.app, file);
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
		const next = this.project(record.review, [...record.events, event]);
		this.records.set(batchId, next);
		if (this.moves) this.follow(next);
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
			return await this.app.vault.read(file);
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
