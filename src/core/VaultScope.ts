import { normalizePath, type App, type TFile } from "obsidian";
import type { ManuscriptTarget } from "./ManuscriptTarget";

export interface ActiveBookScopeInfo {
	label: string | null;
	sourceFolder: string | null;
	// True only when the scope is supplied by Radial Timeline, which guarantees
	// Class: Scene notes inside the book folder. A scope from the manuscript
	// folder setting (non-RT authors) is unstructured: membership is folder-only
	// and notes are not required to carry Class: Scene. Consumers use this to
	// decide whether scene-class is a hard filter or just a hint.
	structured: boolean;
	target?: ManuscriptTarget;
	unavailableReason?: string;
}

// Scope derived from the configured manuscript/book folder. Used as the
// fallback scope root when Radial Timeline is not supplying one. The label is
// the folder's own basename so the UI has something to show; membership is
// folder-only (structured: false).
export function buildConfiguredBookScope(folderOverride: string): ActiveBookScopeInfo {
	const trimmed = folderOverride.trim();
	if (!trimmed) {
		return { label: null, sourceFolder: null, structured: false };
	}
	const normalized = normalizePath(trimmed);
	const basename = normalized.split("/").pop() || normalized;
	return { label: basename, sourceFolder: normalized, structured: false };
}

export function getFrontmatterStringValues(
	frontmatter: Record<string, unknown> | undefined,
	keys: string[],
): string[] {
	if (!frontmatter) {
		return [];
	}

	return keys.flatMap((key) => {
		const value = frontmatter[key];
		if (Array.isArray(value)) {
			return value.filter((item): item is string => typeof item === "string");
		}

		return typeof value === "string" ? [value] : [];
	});
}

export function isPathInFolderScope(filePath: string, scopeRoot: string): boolean {
	const normalizedScopeRoot = normalizePath(scopeRoot);
	const normalizedFilePath = normalizePath(filePath);
	if (!normalizedScopeRoot) {
		return !normalizedFilePath.includes("/");
	}

	return normalizedFilePath === normalizedScopeRoot || normalizedFilePath.startsWith(`${normalizedScopeRoot}/`);
}

// Folder name cut archives are written into. Lives here rather than in
// CutArchiveService so consumers that must *exclude* cut files (anchor scene
// resolution) can share the constant without importing the service — which
// imports this module, and would be a cycle.
export const CUT_FOLDER_NAME = "Cut";

// Obsidian holds nothing for a note for a few milliseconds after every write,
// while it reads the note again. The note's class has not gone anywhere in that
// time, so the class last read answers until the new reading arrives. Without
// it a scene Editorialist had just written was briefly no scene of its book:
// cleaning a batch stopped after its first scene, and the scan that follows a
// cleanup skipped the scene written last and kept it on the batch.
const lastClassValues = new WeakMap<TFile, string[]>();

function classValuesFor(app: App, file: TFile): string[] {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) {
		return lastClassValues.get(file) ?? [];
	}
	const values = getFrontmatterStringValues(cache.frontmatter, ["class", "Class", "classes", "Classes"]);
	lastClassValues.set(file, values);
	return values;
}

export function isSceneClassFile(app: App, file: TFile): boolean {
	return classValuesFor(app, file).some((value) => value.trim().toLowerCase() === "scene");
}

// A cut archive is stamped `Class: Cut` by CutArchiveService.
export function isCutClassFile(app: App, file: TFile): boolean {
	return classValuesFor(app, file).some((value) => value.trim().toLowerCase() === "cut");
}

// Path-level cut detection. A cut file deliberately carries the SAME basename
// as the scene it archives and sits inside the book folder, so any lookup that
// matches scenes by file name will also match the cut file unless it excludes
// this. Checked by path as well as by class so a cut file whose frontmatter was
// stripped still can't impersonate its scene.
export function isCutArchivePath(filePath: string, cutFolderOverride: string): boolean {
	const normalizedPath = normalizePath(filePath);
	const override = cutFolderOverride.trim();
	if (override && isPathInFolderScope(normalizedPath, normalizePath(override))) {
		return true;
	}
	// Any ancestor folder named "Cut" — covers the default
	// `<book>/Cut/` and the per-scene-folder fallback alike.
	return normalizedPath.split("/").slice(0, -1).includes(CUT_FOLDER_NAME);
}

// Whether a note may be treated as a scene of the active book.
//
// Scene relevance (which Editorialism directives light up) and anchor
// navigation (which note an anchor opens) must answer this identically. When
// they disagreed, relevance fired on Beat, frontmatter, and cut notes that
// anchor navigation correctly refused to open — a numbered structural note like
// `29.01 Crossing the Threshold` read as scene 29.
//
// The tiering is deliberate and each tier is load-bearing:
//   - Cut archives are ALWAYS rejected. A cut file carries its scene's exact
//     basename, so anything matching scenes by name matches the cut too.
//   - `Class: Scene` is required ONLY when the book scope is structured.
//     Unstructured, non-Radial-Timeline vaults have no Class frontmatter at
//     all; demanding it there would disable the feature for those vaults.
//   - Folder membership is checked whenever the scope declares a root, so a
//     note from another book cannot impersonate one in this book.
/** Whether a note is a cut file, by its place or its class. */
export function isCutNote(app: App, file: TFile, cutFolderOverride: string): boolean {
	return isCutArchivePath(file.path, cutFolderOverride) || isCutClassFile(app, file);
}

export function isSceneNoteForScope(
	app: App,
	file: TFile,
	scope: Pick<ActiveBookScopeInfo, "sourceFolder" | "structured" | "target" | "unavailableReason">,
	cutFolderOverride: string,
): boolean {
	if (isCutNote(app, file, cutFolderOverride)) {
		return false;
	}
	if (!isPathInManuscriptScope(file.path, scope)) {
		return false;
	}
	if (scope.structured) {
		return isSceneClassFile(app, file);
	}
	return true;
}

/**
 * Whether a note is part of the manuscript in a folder, or in any folder when
 * that is empty. Only the open manuscript's rules are known, so they count
 * where the two overlap, and its excluded folders do too. A cut file or a copy
 * in an excluded folder keeps its scene's id but is never the scene.
 */
export function isManuscriptNote(app: App, file: TFile, bookFolder: string, open: ActiveBookScopeInfo | undefined, cutFolderOverride: string): boolean {
	if (!isSceneNoteForScope(app, file, { sourceFolder: bookFolder, structured: false }, cutFolderOverride)) return false;
	if (!open) return true;
	const { sourceFolder, target } = open;
	// Leaving out the whole book says nothing about the notes in it.
	if (target?.excludedFolders.some((folder) => !isPathInFolderScope(bookFolder, folder) && isPathInFolderScope(file.path, folder))) return false;
	const isOpenPart = sourceFolder && (!bookFolder || isPathInFolderScope(sourceFolder, bookFolder)) && isPathInFolderScope(file.path, sourceFolder);
	return !isOpenPart || isSceneNoteForScope(app, file, open, cutFolderOverride);
}

const SCENE_ID_KEYS = [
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
];

// Obsidian briefly drops the cache after a note write. As with Class, keep
// the last known values for this file object only until a fresh cache arrives.
// A fresh cache with no ID explicitly clears the old identity.
const lastSceneIds = new WeakMap<TFile, string[]>();
function sceneIdsFor(app: App, file: TFile): string[] {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) return lastSceneIds.get(file) ?? [];
	const ids = getFrontmatterStringValues(cache.frontmatter, SCENE_ID_KEYS);
	lastSceneIds.set(file, ids);
	return ids;
}

/** A note's own id: the first that isn't empty. */
export function getSceneIdForFile(app: App, file: TFile): string | undefined {
	return sceneIdsFor(app, file).find((id) => id.trim())?.trim();
}

/** Every id a note has, its own first. */
export function getSceneIdsForFile(app: App, file: TFile): string[] {
	return [...sceneIdsFor(app, file)];
}

export function hasSceneId(app: App, file: TFile, id: string): boolean {
	return sceneIdsFor(app, file).some(value => value.trim().toLowerCase() === id.trim().toLowerCase());
}

export function matchesSceneId(app: App, file: TFile, sceneId: string): boolean {
	const normalizedSceneId = sceneId.trim().toLowerCase();
	const frontmatterCandidates = getFrontmatterStringValues(
		app.metadataCache.getFileCache(file)?.frontmatter,
		SCENE_ID_KEYS,
	).map((value) => value.trim().toLowerCase());

	return frontmatterCandidates.includes(normalizedSceneId) || matchesNoteName(file, sceneId);
}

// A note is named by its whole name or its vault path, with or without `.md`.
// Only the whole name counts: a substring test made `Chapter 1` also match
// `Chapter 10`–`Chapter 19`, and the ambiguity left the entry unplaced.
export function matchesNoteName(file: TFile, name: string): boolean {
	const normalizedName = name.trim().toLowerCase();
	const path = file.path.toLowerCase();
	return file.basename.toLowerCase() === normalizedName || path === normalizedName || path === `${normalizedName}.md`;
}

// What an AI writes in `Note:` to reach a manuscript note that has no scene id:
// its name, or its vault path when another manuscript note shares that name.
export function noteRouteName(file: TFile, manuscriptFiles: readonly TFile[]): string {
	const name = file.basename.toLowerCase();
	const shared = manuscriptFiles.some((other) => other.path !== file.path && other.basename.toLowerCase() === name);
	return shared ? file.path.replace(/\.md$/i, "") : file.basename;
}

export function getActiveNoteScopeRoot(activeNotePath: string | undefined): string | null {
	if (!activeNotePath) {
		return null;
	}

	const normalizedActivePath = normalizePath(activeNotePath);
	const lastSlashIndex = normalizedActivePath.lastIndexOf("/");
	if (lastSlashIndex === -1) {
		return "";
	}

	return normalizedActivePath.slice(0, lastSlashIndex);
}

export async function readRadialTimelineActiveBookScope(app: App): Promise<ActiveBookScopeInfo> {
	try {
		// SAFE: Obsidian exposes loaded plugins outside the public App typings.
		const plugins = (app as App & { plugins?: { plugins?: Record<string, unknown> } }).plugins;
		if (!plugins?.plugins?.["radial-timeline"]) return { label: null, sourceFolder: null, structured: false };
		const radialDataPath = normalizePath(`${app.vault.configDir}/plugins/radial-timeline/data.json`);
		// vault.adapter is required here: the file lives under .obsidian/plugins, which is
		// outside the Markdown file index that Vault API methods operate on.
		const adapter = app.vault.adapter;
		if (!(await adapter.exists(radialDataPath))) {
			return {
				label: null,
				sourceFolder: null,
				structured: false,
			};
		}

		const raw = await adapter.read(radialDataPath);
		const parsed = JSON.parse(raw) as {
			activeBookId?: string;
			books?: Array<{ id?: string; name?: string; title?: string; sourceFolder?: string }>;
		};
		const books = Array.isArray(parsed.books) ? parsed.books : [];
		const activeBookId = typeof parsed.activeBookId === "string" ? parsed.activeBookId : "";
		const activeBook = books.find((book) => book.id === activeBookId);
		const sourceFolder = activeBook?.sourceFolder?.trim();
		const label =
			activeBook?.title?.trim() || activeBook?.name?.trim() || activeBook?.id?.trim() || null;

		const normalizedSourceFolder = sourceFolder ? normalizePath(sourceFolder) : null;
		return {
			label,
			sourceFolder: normalizedSourceFolder,
			// Only a real RT book folder is a structured (scene-class) scope.
			structured: normalizedSourceFolder !== null,
		};
	} catch {
		return {
			label: null,
			sourceFolder: null,
			structured: false,
		};
	}
}

export function getBookHintForPath(notePath: string, activeBookScope: ActiveBookScopeInfo): string | undefined {
	if (
		activeBookScope.label &&
		activeBookScope.sourceFolder &&
		isPathInFolderScope(notePath, activeBookScope.sourceFolder)
	) {
		return activeBookScope.label;
	}

	const normalizedPath = normalizePath(notePath);
	const segments = normalizedPath.split("/");
	return segments.length > 1 ? segments.slice(0, -1).join("/") : undefined;
}

export function isPathInManuscriptScope(path: string, scope: Pick<ActiveBookScopeInfo, "sourceFolder" | "target" | "unavailableReason">): boolean {
	if (scope.unavailableReason) return false;
	const target = scope.target;
	if (target?.kind === "none") return false;
	if (target?.kind === "note" && path !== target.path) return false;
	if (scope.sourceFolder && !isPathInFolderScope(path, scope.sourceFolder)) return false;
	if (target?.kind === "folder" && !target.includeSubfolders && path.slice(0, path.lastIndexOf("/")) !== scope.sourceFolder) return false;
	return !target?.excludedFolders.some((folder) => isPathInFolderScope(path, folder));
}


/** RT owns its book titles even when the renamed folder belongs to an inactive book. */
export function loadedRadialTimelineBookTitle(app: App, folders: readonly string[]): string | null {
	// SAFE: RT's loaded settings are outside the public Obsidian App typings.
	const plugin = (app as App & { plugins?: { plugins?: Record<string, { settings?: { books?: unknown } }> } }).plugins?.plugins?.["radial-timeline"];
	const books = plugin?.settings?.books;
	if (!Array.isArray(books)) return null;
	for (const raw of books) {
		if (!raw || typeof raw !== "object") continue;
		const book = raw as Record<string, unknown>;
		if (typeof book.sourceFolder !== "string" || !folders.includes(normalizePath(book.sourceFolder.trim()))) continue;
		for (const title of [book.title, book.name]) if (typeof title === "string" && title.trim()) return title.trim();
	}
	return null;
}
