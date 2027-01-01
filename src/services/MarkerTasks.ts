import { normalizePath, TFile, type App } from "obsidian";
import { sceneNumberFromName } from "../core/SceneRelevance";
import { ensureVaultFolderPath } from "../core/VaultFolders";
import {
	getSceneIdForFile,
	isManuscriptNote,
	isPathInFolderScope,
	isSceneClassFile,
	noteRouteName,
	type ActiveBookScopeInfo,
} from "../core/VaultScope";

export const PRIVATE_TASKS_FOLDER = "Editorialist/Private tasks";
export const MARKER_TASK_SOURCE_LABEL = "My marker · Private";

const RADIAL_TIMELINE_PLUGIN_ID = "radial-timeline";
const STORE_SCHEMA_VERSION = 1;
const MAX_TASK_TEXT_LENGTH = 1000;
const VALID_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export type MarkerTaskStatus = "open" | "completed";

export interface MarkerTaskCreateInput {
	bookFolder: string;
	sceneId: string;
	markerId: string;
	text: string;
}

export interface MarkerTaskLookupInput {
	bookFolder: string;
	markerId: string;
}

export interface MarkerTaskRecord {
	id: string;
	bookFolder: string;
	sceneId: string;
	markerId: string;
	text: string;
	sourceLabel: typeof MARKER_TASK_SOURCE_LABEL;
	status: MarkerTaskStatus;
	createdAt: number;
	completedAt: number | null;
}

export interface ResolvedMarkerTask extends MarkerTaskRecord {
	sceneTitle: string;
	sceneValid: boolean;
}

interface StoredMarkerTask {
	id: string;
	bookFolder: string;
	sceneId: string;
	markerId: string;
	text: string;
	status: MarkerTaskStatus;
	createdAt: number;
	completedAt: number | null;
}

interface StoredMarkerTaskFile {
	bookId: string;
	version: 1;
	bookFolder: string;
	tasks: StoredMarkerTask[];
}

interface ActiveBookInfo {
	id: string;
	sourceFolder: string;
	title: string | null;
}

interface RadialTimelineBookLike {
	id?: unknown;
	title?: unknown;
	name?: unknown;
	sourceFolder?: unknown;
}

interface RadialTimelinePluginLike {
	getActiveBook?: () => RadialTimelineBookLike | null | undefined;
	settings?: {
		activeBookId?: unknown;
		books?: unknown;
	};
}

interface AppWithPlugins extends App {
	plugins?: {
		getPlugin?: (id: string) => unknown;
		plugins?: Record<string, unknown>;
	};
}

function hasControlChars(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) {
			return true;
		}
	}
	return false;
}

function hasDisallowedTextControlChars(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
			return true;
		}
	}
	return false;
}

export function normalizeBookFolder(bookFolder: string): string {
	if (typeof bookFolder !== "string") {
		throw new Error("A book folder is required.");
	}
	const trimmed = bookFolder.trim();
	if (!trimmed || hasControlChars(trimmed) || /^[A-Za-z]:/.test(trimmed)) {
		throw new Error("Book folder is invalid.");
	}
	const normalized = normalizePath(trimmed).replace(/^\/+|\/+$/g, "");
	if (!normalized || normalized === "." || normalized.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
		throw new Error("Book folder is invalid.");
	}
	return normalized;
}

function normalizeIdentifier(raw: string, label: string, rejectMarkdownExtension = false): string {
	if (typeof raw !== "string") {
		throw new Error(`A valid ${label} is required.`);
	}
	const trimmed = raw.trim();
	if (
		!trimmed ||
		!VALID_ID_PATTERN.test(trimmed) ||
		trimmed.includes("..") ||
		(rejectMarkdownExtension && /\.md$/i.test(trimmed))
	) {
		throw new Error(`Invalid ${label}.`);
	}
	return trimmed;
}

function normalizeTaskText(raw: string): string {
	if (typeof raw !== "string" || hasDisallowedTextControlChars(raw)) {
		throw new Error("Enter task wording before creating a private task.");
	}
	const collapsed = raw.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
	if (!collapsed) {
		throw new Error("Enter task wording before creating a private task.");
	}
	if (collapsed.length > MAX_TASK_TEXT_LENGTH) {
		throw new Error(`Task wording must be ${MAX_TASK_TEXT_LENGTH} characters or fewer.`);
	}
	return collapsed;
}

// Deterministic 64-bit FNV-1a hex digest so each book's private task file gets
// a stable, filesystem-safe filename without exposing folder paths in filenames.
function hashBookFolder(bookFolder: string): string {
	let high = 0x811c9dc5;
	let low = 0x9e3779b9;
	for (let index = 0; index < bookFolder.length; index++) {
		const code = bookFolder.charCodeAt(index);
		high = Math.imul(high ^ code, 0x01000193);
		low = Math.imul(low ^ (code + index), 0x85ebca6b);
	}
	return `${(high >>> 0).toString(16).padStart(8, "0")}${(low >>> 0).toString(16).padStart(8, "0")}`;
}

export function markerTaskStorePath(bookId: string): string {
	const normalized = bookId.trim();
	return normalizePath(`${PRIVATE_TASKS_FOLDER}/book-${hashBookFolder(normalized)}.json`);
}

export function isPrivateMarkerTaskPath(path: string): boolean {
	return isPathInFolderScope(path, PRIVATE_TASKS_FOLDER);
}

function taskIdForMarker(markerId: string): string {
	return `marker:${markerId}`;
}

function toRecord(stored: StoredMarkerTask): MarkerTaskRecord {
	return {
		id: stored.id,
		bookFolder: stored.bookFolder,
		sceneId: stored.sceneId,
		markerId: stored.markerId,
		text: stored.text,
		sourceLabel: MARKER_TASK_SOURCE_LABEL,
		status: stored.status,
		createdAt: stored.createdAt,
		completedAt: stored.completedAt,
	};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeStoredTask(raw: unknown, expectedBookFolder: string): StoredMarkerTask | null {
	if (!isPlainObject(raw)) {
		return null;
	}
	if (
		typeof raw.bookFolder !== "string" ||
		typeof raw.sceneId !== "string" ||
		typeof raw.markerId !== "string" ||
		typeof raw.text !== "string"
	) {
		return null;
	}
	let bookFolder: string;
	let sceneId: string;
	let markerId: string;
	let text: string;
	try {
		bookFolder = normalizeBookFolder(raw.bookFolder);
		if (bookFolder !== expectedBookFolder) {
			return null;
		}
		sceneId = normalizeIdentifier(raw.sceneId, "scene identity", true);
		markerId = normalizeIdentifier(raw.markerId, "marker identity");
		text = normalizeTaskText(raw.text);
	} catch {
		return null;
	}

	const status: MarkerTaskStatus | null = raw.status === "open" || raw.status === "completed" ? raw.status : null;
	if (!status) {
		return null;
	}
	const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : 0;
	const completedAt =
		status === "completed" && typeof raw.completedAt === "number" && Number.isFinite(raw.completedAt)
			? raw.completedAt
			: null;
	const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : taskIdForMarker(markerId);

	return {
		id,
		bookFolder,
		sceneId,
		markerId,
		text,
		status,
		createdAt,
		completedAt,
	};
}

function parseStoreContent(raw: string, expectedBookFolder: string, bookId: string, strict: boolean): StoredMarkerTaskFile {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw) as unknown;
	} catch {
		if (strict) {
			throw new Error("Private tasks storage could not be read.");
		}
		return { version: STORE_SCHEMA_VERSION, bookId, bookFolder: expectedBookFolder, tasks: [] };
	}

	if (!isPlainObject(parsed) || parsed.version !== STORE_SCHEMA_VERSION || !Array.isArray(parsed.tasks)) {
		if (strict) {
			throw new Error("Private tasks storage format is invalid.");
		}
		return { version: STORE_SCHEMA_VERSION, bookId, bookFolder: expectedBookFolder, tasks: [] };
	}

	let storedBookFolder: string | null = null;
	if (typeof parsed.bookFolder === "string") {
		try {
			storedBookFolder = normalizeBookFolder(parsed.bookFolder);
		} catch {
			storedBookFolder = null;
		}
	}
	if (!storedBookFolder || parsed.bookId !== bookId) {
		if (strict) {
			throw new Error("Private tasks storage belongs to a different book.");
		}
		return { version: STORE_SCHEMA_VERSION, bookId, bookFolder: expectedBookFolder, tasks: [] };
	}

	const seenMarkers = new Set<string>();
	const tasks: StoredMarkerTask[] = [];
	for (const entry of parsed.tasks) {
		const valid = sanitizeStoredTask(entry, storedBookFolder);
		if (!valid || seenMarkers.has(valid.markerId)) {
			if (strict) throw new Error("Private tasks contain conflicting or damaged records. Check the file before making changes.");
			continue;
		}
		seenMarkers.add(valid.markerId);
		tasks.push({ ...valid, bookFolder: expectedBookFolder });
	}

	return {
		version: STORE_SCHEMA_VERSION, bookId,
		bookFolder: expectedBookFolder,
		tasks,
	};
}

function serializeStore(store: StoredMarkerTaskFile): string {
	return `${JSON.stringify(store, null, "\t")}\n`;
}

function compareSceneTitles(left: string, right: string): number {
	const leftNumber = sceneNumberFromName(left);
	const rightNumber = sceneNumberFromName(right);
	if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) {
		return leftNumber - rightNumber;
	}
	if (leftNumber !== null && rightNumber === null) {
		return -1;
	}
	if (leftNumber === null && rightNumber !== null) {
		return 1;
	}
	return left.localeCompare(right, undefined, { numeric: true });
}

function resolveLiveRadialTimelinePlugin(app: App): RadialTimelinePluginLike | null {
	const plugins = (app as AppWithPlugins).plugins;
	const candidate = plugins?.getPlugin?.(RADIAL_TIMELINE_PLUGIN_ID) ?? plugins?.plugins?.[RADIAL_TIMELINE_PLUGIN_ID];
	if (!isPlainObject(candidate)) {
		return null;
	}
	return candidate as RadialTimelinePluginLike;
}

function extractLiveActiveBook(app: App): ActiveBookInfo | null {
	const rt = resolveLiveRadialTimelinePlugin(app);
	if (!rt) {
		return null;
	}

	let rawBook: RadialTimelineBookLike | null | undefined;
	if (typeof rt.getActiveBook === "function") {
		rawBook = rt.getActiveBook();
	} else if (Array.isArray(rt.settings?.books) && typeof rt.settings?.activeBookId === "string") {
		const activeId = rt.settings.activeBookId;
		rawBook = (rt.settings.books as unknown[]).find(
			(candidate): candidate is RadialTimelineBookLike => isPlainObject(candidate) && candidate.id === activeId,
		);
	}

	if (!rawBook || typeof rawBook.sourceFolder !== "string") {
		return null;
	}
	try {
		const sourceFolder = normalizeBookFolder(rawBook.sourceFolder);
		const title =
			typeof rawBook.title === "string" && rawBook.title.trim()
				? rawBook.title.trim()
				: typeof rawBook.name === "string" && rawBook.name.trim()
					? rawBook.name.trim()
					: null;
		if (typeof rawBook.id !== "string" || !rawBook.id.trim()) return null;
		return { id: rawBook.id.trim(), sourceFolder, title };
	} catch {
		return null;
	}
}

/**
 * Opt-in private revision tasks created from Radial Timeline markers.
 *
 * Stored separately under `Editorialist/Private tasks` using Obsidian's Vault
 * APIs. Never writes to scene notes, markers, frontmatter `Pending Edits`, or
 * any outbound AI, Word, Studio, or sharing surface.
 */
export class MarkerTasks {
	private writeQueue: Promise<void> = Promise.resolve();
	private readonly listeners = new Set<() => void>();

	constructor(
		private readonly app: App,
		private readonly bookScope?: () => ActiveBookScopeInfo,
		private readonly cutFolder: () => string = () => "",
	) {}

	/**
	 * Creates a private revision task scoped to the active book and validated
	 * scene identity. Idempotent by `(bookFolder, markerId)` and stores only
	 * the author's manually entered task wording.
	 */
	public async create(input: MarkerTaskCreateInput): Promise<void> {
		const bookFolder = normalizeBookFolder(input.bookFolder);
		const sceneId = normalizeIdentifier(input.sceneId, "scene identity", true);
		const markerId = normalizeIdentifier(input.markerId, "marker identity");
		const text = normalizeTaskText(input.text);

		await this.enqueueWrite(async () => {
			await this.assertActiveBookMatches(bookFolder);
			this.assertUniqueSceneInBook(bookFolder, sceneId);

			const blockedPath = await ensureVaultFolderPath(this.app, PRIVATE_TASKS_FOLDER, { stopAtFile: true });
			if (blockedPath) {
				throw new Error("Could not prepare the private tasks folder.");
			}

			const bookId = await this.assertActiveBookMatches(bookFolder);
			const filePath = markerTaskStorePath(bookId);
			const existing = this.app.vault.getAbstractFileByPath(filePath);
			if (existing && !(existing instanceof TFile)) {
				throw new Error("Private tasks storage location is unavailable.");
			}

			let created = false;
			if (!existing) {
				const store: StoredMarkerTaskFile = {
					version: STORE_SCHEMA_VERSION, bookId,
					bookFolder,
					tasks: [
						{
							id: taskIdForMarker(markerId),
							bookFolder,
							sceneId,
							markerId,
							text,
							status: "open",
							createdAt: Date.now(),
							completedAt: null,
						},
					],
				};
				await this.app.vault.create(filePath, serializeStore(store));
				created = true;
			} else {
				await this.app.vault.process(existing, (currentContent) => {
					const store = parseStoreContent(currentContent, bookFolder, bookId, true);
					const existingTask = store.tasks.find(task => task.markerId === markerId);
					if (existingTask) {
						if (existingTask.sceneId !== sceneId) throw new Error("This task belongs to a different scene. Check Pending edits.");

						return currentContent;
					}
					store.tasks.push({
						id: taskIdForMarker(markerId),
						bookFolder,
						sceneId,
						markerId,
						text,
						status: "open",
						createdAt: Date.now(),
						completedAt: null,
					});
					created = true;
					return serializeStore(store);
				});
			}

			if (created) {
				this.notifyListeners();
			}
		});
	}

	/** Looks up a single private task by `(bookFolder, markerId)`. */
	public async lookup(input: MarkerTaskLookupInput): Promise<MarkerTaskRecord | null> {
		const bookFolder = normalizeBookFolder(input.bookFolder);
		const markerId = normalizeIdentifier(input.markerId, "marker identity");
		await this.assertActiveBookMatches(bookFolder);
		const store = await this.readBookStore(bookFolder);
		await this.assertActiveBookMatches(bookFolder);
		const match = store.tasks.find((task) => task.markerId === markerId);
		return match ? toRecord(match) : null;
	}

	/** Lists private tasks stored for a specific book folder. */
	public async listForBook(
		bookFolder: string,
		options?: { includeCompleted?: boolean },
	): Promise<MarkerTaskRecord[]> {
		const normalized = normalizeBookFolder(bookFolder);
		const includeCompleted = options?.includeCompleted ?? false;
		const store = await this.readBookStore(normalized);
		return store.tasks
			.filter((task) => includeCompleted || task.status === "open")
			.map(toRecord);
	}

	/**
	 * Lists private tasks for the active book whose scenes still uniquely
	 * validate inside that book.
	 */
	public async listForActiveBook(
		options?: { includeCompleted?: boolean },
	): Promise<ResolvedMarkerTask[]> {
		const activeBook = await this.resolveActiveBook();
		if (!activeBook) {
			return [];
		}
		const includeCompleted = options?.includeCompleted ?? false;
		const store = await this.readBookStore(activeBook.sourceFolder);
		if (!store.tasks.length || (await this.resolveActiveBook())?.sourceFolder !== activeBook.sourceFolder) return [];
		const sceneIndex = this.indexBookScenes(activeBook.sourceFolder);
		const resolved: ResolvedMarkerTask[] = [];
		for (const task of store.tasks) {
			if (!includeCompleted && task.status !== "open") {
				continue;
			}
			const matches = sceneIndex.get(task.sceneId);
			if (!matches || matches.length !== 1) {
				resolved.push({ ...toRecord(task), sceneTitle: "Scene unavailable", sceneValid: false });
				continue;
			}
			const sceneFile = matches[0];
			if (!sceneFile) {
				continue;
			}
			resolved.push({
				...toRecord(task),
				sceneTitle: sceneFile.basename,
				sceneValid: true,
			});
		}

		return resolved.sort((left, right) => {
			const titleOrder = compareSceneTitles(left.sceneTitle, right.sceneTitle);
			if (titleOrder !== 0) {
				return titleOrder;
			}
			return left.createdAt - right.createdAt;
		});
	}

	public async relinkChoices(task: ResolvedMarkerTask): Promise<{ id: string; title: string }[]> {
		const active = await this.resolveActiveBook();
		if (!active || active.sourceFolder !== task.bookFolder || task.sceneValid) return [];
		const scenes = [...this.indexBookScenes(task.bookFolder)].flatMap(([id, files]) =>
			files.length === 1 && files[0] ? [{ id, file: files[0] }] : []);
		const files = scenes.map(({ file }) => file);
		// Scenes that share a name are told apart by their folders.
		return scenes.map(({ id, file }) => ({ id, title: noteRouteName(file, files) }));
	}

	// Explicitly repair a broken private reference without changing a Marker.
	public async relink(task: ResolvedMarkerTask, targetId: string): Promise<void> {
		const folder = normalizeBookFolder(task.bookFolder);
		const next = normalizeIdentifier(targetId, "scene identity", true);
		await this.enqueueWrite(async () => {
			const bookId = await this.assertActiveBookMatches(folder);
			const file = this.app.vault.getAbstractFileByPath(markerTaskStorePath(bookId));
			if (!(file instanceof TFile)) throw new Error("Task file unavailable.");
			await this.app.vault.process(file, raw => {
				const store = parseStoreContent(raw, folder, bookId, true);
				const current = store.tasks.find(item => item.markerId === task.markerId);
				const active = extractLiveActiveBook(this.app);
				if (active?.id !== bookId || active.sourceFolder !== folder || !current || current.status !== "open" ||
					current.createdAt !== task.createdAt || current.sceneId !== task.sceneId || current.text !== task.text ||
					this.indexBookScenes(folder).get(current.sceneId)?.length === 1) throw new Error("Task changed.");
				this.assertUniqueSceneInBook(folder, next);
				current.sceneId = next;
				return serializeStore(store);
			});
			this.notifyListeners();
		});
	}

	/** Independently marks a private task completed without touching scenes or markers. */
	public async complete(input: MarkerTaskLookupInput): Promise<boolean> {
		return this.setCompleted(input, true);
	}

	/** Independently completes or reopens a private task without touching scenes or markers. */
	public async setCompleted(input: MarkerTaskLookupInput, completed: boolean): Promise<boolean> {
		const bookFolder = normalizeBookFolder(input.bookFolder);
		const markerId = normalizeIdentifier(input.markerId, "marker identity");

		let found = false;
		let changed = false;

		await this.enqueueWrite(async () => {
			const bookId = await this.assertActiveBookMatches(bookFolder);
			const filePath = markerTaskStorePath(bookId);
			const file = this.app.vault.getAbstractFileByPath(filePath);
			if (!(file instanceof TFile)) {
				return;
			}

			await this.app.vault.process(file, (currentContent) => {
				const store = parseStoreContent(currentContent, bookFolder, bookId, true);
				const target = store.tasks.find((task) => task.markerId === markerId);
				if (!target) {
					return currentContent;
				}
				found = true;
				const nextStatus: MarkerTaskStatus = completed ? "completed" : "open";
				if (target.status === nextStatus) {
					return currentContent;
				}
				target.status = nextStatus;
				target.completedAt = completed ? Date.now() : null;
				changed = true;
				return serializeStore(store);
			});

			if (changed) {
				this.notifyListeners();
			}
		});

		return found;
	}

	/** Opens the validated scene note in the active book without exposing vault paths. */
	public async openScene(bookFolder: string, sceneId: string): Promise<boolean> {
		let normalizedBook: string;
		let normalizedSceneId: string;
		try {
			normalizedBook = normalizeBookFolder(bookFolder);
			normalizedSceneId = normalizeIdentifier(sceneId, "scene identity", true);
		} catch {
			return false;
		}

		const activeBook = await this.resolveActiveBook();
		if (!activeBook || activeBook.sourceFolder !== normalizedBook) {
			return false;
		}
		const matches = this.indexBookScenes(normalizedBook).get(normalizedSceneId);
		const sceneFile = matches?.length === 1 ? matches[0] : null;
		if (!sceneFile) {
			return false;
		}

		await this.app.workspace.getLeaf(false).openFile(sceneFile); // SAFE: already resolved the unique file. Link parsing would split a folder name containing #.
		return true;
	}

	public getActiveBookId(): string | null {
		return extractLiveActiveBook(this.app)?.id ?? null;
	}

	public async resolveActiveBookTitle(): Promise<string | null> {
		return (await this.resolveActiveBook())?.title ?? null;
	}

	public isPrivateTaskPath(path: string): boolean {
		return isPrivateMarkerTaskPath(path);
	}

	public onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private notifyListeners(): void {
		for (const listener of this.listeners) {
			try {
				listener();
			} catch (error) {
				console.error("Editorialist: private marker task listener failed", error);
			}
		}
	}

	private async enqueueWrite(operation: () => Promise<void>): Promise<void> {
		const next = this.writeQueue.then(operation, operation);
		this.writeQueue = next.then(
			() => undefined,
			() => undefined,
		);
		await next;
	}

	private async readBookStore(bookFolder: string): Promise<StoredMarkerTaskFile> {
		const bookId = await this.assertActiveBookMatches(bookFolder);
		const filePath = markerTaskStorePath(bookId);
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) {
			return { version: STORE_SCHEMA_VERSION, bookId, bookFolder, tasks: [] };
		}
		const raw = await this.app.vault.read(file);
		return parseStoreContent(raw, bookFolder, bookId, false);
	}

	private async resolveActiveBook(): Promise<ActiveBookInfo | null> {
		return extractLiveActiveBook(this.app);
	}

	private async assertActiveBookMatches(bookFolder: string): Promise<string> {
		const activeBook = await this.resolveActiveBook();
		if (!activeBook) {
			throw new Error("Select an active book before creating a private task.");
		}
		if (activeBook.sourceFolder !== bookFolder) {
			throw new Error("Select the same active book before creating a private task.");
		}
		return activeBook.id;
	}

	private indexBookScenes(bookFolder: string): Map<string, TFile[]> {
		// A cut scene, or a copy in a folder the author excluded, keeps its
		// scene's ID but is never the scene.
		const scope = this.bookScope?.();
		const cutFolder = this.cutFolder();
		const bySceneId = new Map<string, TFile[]>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (!isSceneClassFile(this.app, file) || !isManuscriptNote(this.app, file, bookFolder, scope, cutFolder)) {
				continue;
			}
			const sceneId = getSceneIdForFile(this.app, file);
			if (!sceneId) {
				continue;
			}
			const group = bySceneId.get(sceneId) ?? [];
			group.push(file);
			bySceneId.set(sceneId, group);
		}
		return bySceneId;
	}

	private assertUniqueSceneInBook(bookFolder: string, sceneId: string): TFile {
		const matches = this.indexBookScenes(bookFolder).get(sceneId) ?? [];
		if (matches.length === 0) {
			throw new Error("Scene identity could not be verified in the active book.");
		}
		if (matches.length > 1) {
			throw new Error("Multiple scenes share that scene identity in the active book.");
		}
		const sceneFile = matches[0];
		if (!sceneFile) {
			throw new Error("Scene identity could not be verified in the active book.");
		}
		return sceneFile;
	}
}
