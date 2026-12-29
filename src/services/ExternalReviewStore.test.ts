import { createManuscriptTarget } from "../core/ManuscriptTarget";
import { createSuggestionApplyPlan } from "../core/OperationSupport";
import { createMockApp } from "../../tests/mocks/vault";
import { ImportEngine, IncompleteRollbackError } from "../core/ImportEngine";
import { ReviewEngine } from "../core/ReviewEngine";
import { MatchEngine } from "../core/MatchEngine";
import { SuggestionParser } from "../core/SuggestionParser";
import { ContributorDirectory } from "../state/ContributorDirectory";
import { getEndableRoundBatches } from "../orchestrators/EndReviewRound";
import { buildCompletedSweepNextSteps, isBatchFinished, isBatchReadyToClean } from "../core/review/SweepCompletion";
import { TFile, TFolder, type App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { createReviewBlock } from "../core/ReviewBlockFormat";
import type { ExternalReviewInput } from "../core/review/ExternalReviewPackage";
import { normalizePendingMoves, normalizeSceneLinks, type SceneLinks } from "../core/review/SceneLinks";
import { ExternalReviewStore, type SceneIdChange } from "./ExternalReviewStore";

const ROOT = "Editorialist/Reviews";
const SCENE = "Book/One.md";

function makeVault() {
	const nodes = new Map<string, TFile | TFolder>();
	const texts = new Map<string, string>();
	const ids = new Map<string, string>();
	const secondary = new Map<string, string>();
	const classes = new Map<string, string>();
	const writes: string[] = [];
	const unreadable = new Set<string>();
	const workspace = { layoutReady: true };
	let created = 0;
	const parentOf = (path: string) => nodes.get(path.slice(0, path.lastIndexOf("/")));
	const add = (path: string, node: TFile | TFolder): void => {
		node.path = path;
		nodes.set(path, node);
		const parent = parentOf(path);
		if (parent instanceof TFolder) parent.children.push(node);
	};
	const put = (path: string, text: string): void => {
		const segments = path.split("/").slice(0, -1);
		segments.forEach((_, index) => {
			const folder = segments.slice(0, index + 1).join("/");
			if (!nodes.has(folder)) add(folder, new TFolder());
		});
		if (!nodes.has(path)) {
			const file = new TFile();
			file.stat = { ctime: ++created, mtime: 0, size: 0 };
			add(path, file);
		}
		texts.set(path, text);
	};
	const remove = (path: string): void => {
		const node = nodes.get(path), parent = parentOf(path);
		if (parent instanceof TFolder && node) parent.children.splice(parent.children.indexOf(node), 1);
		for (const key of [...nodes.keys()]) {
			if (key !== path && !key.startsWith(`${path}/`)) continue;
			nodes.delete(key);
			texts.delete(key);
		}
	};
	const app = {
		workspace,
		vault: {
			getAbstractFileByPath: (path: string) => nodes.get(path) ?? null,
			getMarkdownFiles: () => [...nodes.values()].filter((node) => node instanceof TFile && node.path.endsWith(".md")),
			createFolder: async (path: string) => { writes.push(path); add(path, new TFolder()); },
			create: async (path: string, text: string) => {
				if (nodes.has(path)) throw new Error("File already exists.");
				writes.push(path);
				put(path, text);
			},
			read: async (file: TFile) => {
				if (unreadable.has(file.path)) throw new Error("offline");
				return texts.get(file.path) ?? "";
			},
			cachedRead: async (file: TFile) => texts.get(file.path) ?? "",
		},
		fileManager: { trashFile: async (file: TFile) => { writes.push(file.path); remove(file.path); } },
		metadataCache: { getFileCache: (file: TFile) => ids.has(file.path) ? { frontmatter: { id: ids.get(file.path), editorial_id: secondary.get(file.path), Class: classes.get(file.path) } } : null },
	} as unknown as App;
	const scene = (path: string, id?: string): void => {
		put(path, "Manuscript prose.");
		if (id) ids.set(path, id);
	};
	// As in Obsidian, a renamed note or folder stays the same object, and so does everything in it.
	const rename = (from: string, to: string): void => {
		const node = nodes.get(from), parent = parentOf(from);
		if (!node) throw new Error(`Nothing at ${from}.`);
		if (parent instanceof TFolder) parent.children.splice(parent.children.indexOf(node), 1);
		const inside = [...nodes].filter(([path]) => path.startsWith(`${from}/`));
		nodes.delete(from);
		for (const [path] of inside) nodes.delete(path);
		add(to, node);
		for (const [path, child] of inside) {
			child.path = to + path.slice(from.length);
			nodes.set(child.path, child);
		}
		for (const values of [texts, ids]) {
			const moved = [...values].filter(([path]) => path === from || path.startsWith(`${from}/`));
			for (const [path] of moved) values.delete(path);
			for (const [path, value] of moved) values.set(to + path.slice(from.length), value);
		}
	};
	return { app, texts, ids, secondary, classes, writes, unreadable, workspace, put, remove, scene, rename };
}

const block = (batchId: string, note = "Tighten this."): string =>
	createReviewBlock(`BatchId: ${batchId}\nImportedBy: Editorialist\nReviewer: Editor\n\n=== MEMO ===\nIssues: ${note}`);

const input = (batchId = "batch-a", sceneId: string | undefined = "scn-1", importedAt = 10): ExternalReviewInput => ({
	batchId, importedAt, bookFolder: "Book", scenes: [{ path: SCENE, ...(sceneId ? { sceneId } : {}), block: block(batchId) }],
});
const withoutId = (batchId = "batch-a"): ExternalReviewInput => ({ ...input(batchId), scenes: [{ path: SCENE, block: block(batchId) }] });

const reviewFile = (batchId = "batch-a"): string => `${ROOT}/${batchId}/review.json`;

async function setup() {
	const vault = makeVault();
	vault.scene(SCENE, "scn-1");
	const store = new ExternalReviewStore(vault.app);
	await store.load();
	return { vault, store };
}

const reload = async (app: App): Promise<ExternalReviewStore> => {
	const store = new ExternalReviewStore(app);
	await store.load();
	return store;
};

describe("ExternalReviewStore packages", () => {
	it("keeps blocks outside the scene and reads them back oldest first after a restart", async () => {
		const { vault, store } = await setup();
		await store.create(input("batch-b", "scn-1", 20));
		await store.create(input("batch-a", "scn-1", 10));
		const expected = [block("batch-a"), block("batch-b")];
		expect(store.blocksFor(SCENE, "scn-1")).toEqual(expected);
		expect((await reload(vault.app)).blocksFor(SCENE, "SCN-1")).toEqual(expected);
		expect(vault.texts.get(SCENE)).toBe("Manuscript prose.");
		expect(vault.writes.every((path) => path === "Editorialist" || path === ROOT || path.startsWith(`${ROOT}/`))).toBe(true);
	});

	it("recognises a replay and refuses different content under the same batch id", async () => {
		const { vault, store } = await setup();
		expect((await store.create(input())).created).toBe(true);
		const saved = vault.texts.get(reviewFile());
		const [first, second] = await Promise.all([store.create(input()), store.create(input())]);
		expect([first.created, second.created]).toEqual([false, false]);
		await expect(store.create(input("batch-a", "scn-1", 11))).rejects.toMatchObject({ code: "collision" });
		await expect(store.create(input("Batch-A"))).rejects.toMatchObject({ code: "collision" });
		expect(vault.texts.get(reviewFile())).toBe(saved);
	});

	it.each([
		["a traversing batch id", { ...input(), batchId: "../escape" }],
		["a reserved batch id", { ...input(), batchId: "con" }],
		["a scene path that climbs out", { ...input(), scenes: [{ path: "Book/../Other.md", block: block("batch-a") }] }],
		["a scene in another book", { ...input(), scenes: [{ path: "Book Two/One.md", block: block("batch-a") }] }],
		["a block stamped for another batch", { ...input(), scenes: [{ path: SCENE, block: block("batch-z") }] }],
		["prose around the block", { ...input(), scenes: [{ path: SCENE, block: `Prose.\n${block("batch-a")}` }] }],
		["two scenes with one id", { ...input(), scenes: [{ path: SCENE, sceneId: "x", block: block("batch-a") }, { path: "Book/Two.md", sceneId: "X", block: block("batch-a") }] }],
		["no scenes", { ...input(), scenes: [] }],
	])("rejects %s without writing", async (_name, bad) => {
		const { vault, store } = await setup();
		await expect(store.create(bad)).rejects.toMatchObject({ code: "invalid" });
		expect(vault.writes).toEqual([]);
	});

	it("reports damaged, newer, unreadable and missing packages and still loads the rest", async () => {
		const { vault, store } = await setup();
		for (const id of ["batch-ok", "batch-edited", "batch-newer", "batch-offline", "batch-gone"]) await store.create(input(id));
		await store.recordDecision({ batchId: "batch-gone", itemKey: "0.1", decision: "accepted" });
		const edit = (id: string, from: string, to: string): void => vault.put(reviewFile(id), (vault.texts.get(reviewFile(id)) ?? "").replace(from, to));
		edit("batch-edited", "Tighten", "Loosen");
		edit("batch-newer", "\"version\": 1", "\"version\": 2");
		vault.unreadable.add(reviewFile("batch-offline"));
		vault.remove(reviewFile("batch-gone"));
		const next = await reload(vault.app);
		expect(["batch-ok", "batch-edited", "batch-newer", "batch-offline", "batch-gone", "batch-never"].map((id) => next.status(id)))
			.toEqual(["ready", "corrupt", "unsupported", "unavailable", "missing", "missing"]);
		expect(next.blocksFor(SCENE, "scn-1")).toEqual([block("batch-ok")]);
		await expect(next.create(input("batch-edited"))).rejects.toMatchObject({ code: "collision" });
		// Importing the same package again recovers it along with its history.
		await next.create(input("batch-gone"));
		expect(next.decisionsFor("batch-gone")[0]?.decision).toBe("accepted");
	});

	it.each(["events", "events/damaged.json", "review (conflict).json"])("never projects a partial pass with %s", async extra => {
		const { vault, store } = await setup();
		await store.create(input());
		vault.put(`${ROOT}/batch-a/${extra}`, "broken");
		await store.load();
		expect(store.status("batch-a")).not.toBe("ready");
		expect(store.hasReviewFiles("batch-a")).toBe(true);
		expect(store.hasReviewFiles("unrelated")).toBe(false);
		expect(store.knownBatchIds()).toEqual(["batch-a"]);
		expect(store.blocksFor(SCENE, "scn-1")).toEqual([]);
		expect(store.issues.some(issue => issue.batchId === "batch-a")).toBe(true);
		await expect(store.setArchived("batch-a", true)).rejects.toThrow();
	});

	it("does not mistake a vault that is still loading for an empty one", async () => {
		const vault = makeVault();
		vault.workspace.layoutReady = false;
		const store = new ExternalReviewStore(vault.app);
		await expect(store.load()).rejects.toMatchObject({ code: "unavailable" });
		expect(store.loaded).toBe(false);
		expect(store.status("batch-a")).toBe("unavailable");
	});
});

describe("ExternalReviewStore rollback", () => {
	it("removes an unchanged package it created", async () => {
		const { vault, store } = await setup();
		const receipt = await store.create(input());
		expect(await store.rollback(receipt)).toBe("removed");
		expect(vault.app.vault.getAbstractFileByPath(`${ROOT}/batch-a`)).toBeNull();
		expect(store.blocksFor(SCENE, "scn-1")).toEqual([]);
		expect(await store.rollback(receipt)).toBe("not-created");
	});

	it("keeps a replayed, changed or decided package", async () => {
		const { vault, store } = await setup();
		const changed = await store.create(input());
		expect(await store.rollback(await store.create(input()))).toBe("not-created");
		expect(await store.rollback({ ...changed })).toBe("not-created");
		const decided = await store.create(input("batch-b"));
		await store.recordDecision({ batchId: "batch-b", itemKey: "0.1", decision: "accepted" });
		vault.put(reviewFile(), "edited elsewhere");
		expect(await store.rollback(changed)).toBe("kept-changed");
		expect(await store.rollback(decided)).toBe("kept-changed");
		expect(vault.texts.get(reviewFile())).toBe("edited elsewhere");
		expect(vault.texts.has(reviewFile("batch-b"))).toBe(true);
	});
});

describe("ExternalReviewStore scene matching", () => {
	it("follows a unique scene id after an unrecorded rename", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		vault.remove(SCENE);
		vault.scene("Book/Renamed.md", "scn-1");
		expect(store.blocksFor("Book/Renamed.md", "scn-1")).toHaveLength(1);
		vault.scene("Book/Copy.md", "scn-1");
		expect(store.blocksFor("Book/Renamed.md", "scn-1")).toEqual([]);
	});

	it("keeps blocks on the original when a copy shares its id, even before the id is read", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		vault.scene("Book/Copy.md", "scn-1");
		expect(store.blocksFor(SCENE, "scn-1")).toHaveLength(1);
		expect(store.blocksFor("Book/Copy.md", "scn-1")).toEqual([]);
		vault.ids.delete(SCENE);
		expect(store.blocksFor("Book/Copy.md", "scn-1")).toEqual([]);
	});

	it.each([
		["in the default Cut folder", "Book/Cut/One.md", undefined],
		["in the chosen cut folder", "Book/Trimmed/One.md", undefined],
		["marked Class: Cut elsewhere", "Book/One (cut).md", "Cut"],
	])("follows a moved scene past its cut file %s, and never gives the cut file the blocks", async (_name, cut, cutClass) => {
		const { vault } = await setup();
		const store = new ExternalReviewStore(vault.app, () => "Book/Trimmed");
		await store.create(input());
		vault.scene(cut, "scn-1");
		if (cutClass) vault.classes.set(cut, cutClass);
		expect(await store.recordRename(SCENE, cut)).toBe(0);
		expect(store.list()[0]?.scenePaths).toEqual([SCENE]);
		vault.classes.set(SCENE, "Cut");
		expect(store.blocksFor(SCENE, "scn-1")).toEqual([]);
		vault.remove(SCENE);
		expect(store.blocksFor(cut, "scn-1")).toEqual([]);
		vault.scene("Book/Renamed.md", "scn-1");
		expect(store.blocksFor("Book/Renamed.md", "scn-1")).toHaveLength(1);
		expect(store.blocksFor(cut, "scn-1")).toEqual([]);
	});

	it.each([
		["a hidden folder", ".trash/Book"],
		["a cut archive", "Book/Cut"],
		["the Reviews folder", `${ROOT}/Book`],
	])("records nothing when a folder moves into %s", async (_name, to) => {
		const { vault, store } = await setup();
		await store.create(withoutId());
		await store.create({ ...withoutId("batch-vault"), bookFolder: "" });
		const writes = vault.writes.length;
		expect(await store.recordRename("Book", to, true)).toBe(0);
		expect(vault.writes).toHaveLength(writes);
		expect(store.blocksFor(SCENE)).toHaveLength(2);
	});

	it("moves the other passes when one pass has a conflict, then reports it", async () => {
		const { vault, store } = await setup();
		const inBook = (batchId: string, book: string, importedAt: number): ExternalReviewInput => ({
			batchId, importedAt, bookFolder: `Lib/${book}`, scenes: [{ path: `Lib/${book}/One.md`, block: block(batchId) }],
		});
		await store.create(inBook("batch-a", "A", 10));
		await store.create(inBook("batch-b", "B", 20));
		const other = await reload(vault.app);
		await store.recordRename("Lib/A", "Lib/X", true);
		await other.recordRename("Lib/A", "Lib/Y", true);
		const next = await reload(vault.app);
		expect(next.status("batch-a")).toBe("conflict");
		expect(next.canArchiveInScope("batch-a", { sourceFolder: "Lib" })).toBe(false);
		for (const folder of ["Lib/X", "Lib/Y"]) {
			await expect(next.recordRename(folder + "/One.md", folder + "/Renamed.md")).rejects.toMatchObject({ code: "conflict" });
			await expect(next.recordRename(folder, "Library/Other", true)).rejects.toMatchObject({ code: "conflict" });
			expect(next.canArchiveInScope("batch-a", { sourceFolder: folder })).toBe(true);
			expect(next.canArchiveInScope("batch-a", { sourceFolder: folder, target: createManuscriptTarget("radial") })).toBe(true);
			expect(next.inScope("batch-a", { sourceFolder: folder })).toBe(true);
			expect(next.inScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("note", folder + "/One.md") })).toBe(true);
		}
		expect(next.inScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("vault") })).toBe(true);
		expect(next.inScope("batch-a", { sourceFolder: "Lib" })).toBe(true);
		expect(next.inScope("batch-a", { sourceFolder: "Lib", target: { ...createManuscriptTarget("folder", "Lib"), includeSubfolders: false } })).toBe(false);
		expect(next.inScope("batch-a", { sourceFolder: null, target: { ...createManuscriptTarget("vault"), excludedFolders: ["Lib"] } })).toBe(false);
		expect(next.status("batch-b")).toBe("ready");
		await expect(next.recordRename("Lib", "Library", true)).rejects.toMatchObject({ code: "conflict" });
		expect(next.list().find((pass) => pass.batchId === "batch-b")?.bookFolder).toBe("Library/B");
		expect((await reload(vault.app)).blocksFor("Library/B/One.md")).toHaveLength(1);
	});

	it("does not attach blocks to a different scene now at the old path", async () => {
		const { store } = await setup();
		await store.create(input());
		expect(store.blocksFor(SCENE, "scn-2")).toEqual([]);
		expect(store.blocksFor(SCENE)).toEqual([]);
		expect(store.blocksFor("Other/One.md", "scn-1")).toEqual([]);
	});

	it("moves the book and previously renamed scenes together across reloads", async () => {
		const { vault, store } = await setup();
		await store.create(withoutId());
		await store.recordRename(SCENE, "Book/Two.md");
		await store.recordRename("Book", "Renamed/Book", true);
		const next = await reload(vault.app);
		expect(next.list()[0]?.bookFolder).toBe("Renamed/Book");
		expect(next.blocksFor("Renamed/Book/Two.md")).toHaveLength(1);
		expect(next.blocksFor("Book/Two.md")).toHaveLength(0);
		await next.recordRename("Renamed/Book/Two.md", "Renamed/Book/Three.md");
		await next.recordRename("Renamed", "Library", true);
		expect((await reload(vault.app)).blocksFor("Library/Book/Three.md")).toHaveLength(1);
	});

	it("never exposes a partial batch while one scene has disputed moves", async () => {
		const { vault, store } = await setup();
		const pass = withoutId();
		const stable = "Book/Stable.md";
		await store.create({ ...pass, scenes: [...pass.scenes, { path: stable, block: block(pass.batchId, "Second") }] });
		await store.create({ ...withoutId("batch-b"), scenes: [{ path: stable, block: block("batch-b") }] });
		expect(store.blocksFor(stable)).toHaveLength(2);
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/Two.md");
		await other.recordRename(SCENE, "Book/Three.md");
		const next = await reload(vault.app);
		expect(next.status(pass.batchId)).toBe("conflict");
		expect(next.blocksFor(stable)).toEqual([block("batch-b")]);
	});

	it("locates all disputed note paths under the renamed book without serving their text", async () => {
		const { vault, store } = await setup();
		await store.create(withoutId());
		await store.recordRename("Book", "New", true);
		const other = await reload(vault.app);
		await store.recordRename("New/One.md", "New/Two.md");
		await other.recordRename("New/One.md", "New/Three.md");
		const next = await reload(vault.app);
		for (const note of ["One", "Two", "Three"]) {
			const path = "New/" + note + ".md";
			expect(next.inScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("note", path) })).toBe(true);
			expect(next.blocksFor(path)).toEqual([]);
		}
	});

	it("holds a disputed scene move unless explicitly archived", async () => {
		const { vault, store } = await setup();
		await store.create(withoutId());
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/Two.md");
		await other.recordRename(SCENE, "Book/Three.md");
		const next = await reload(vault.app);
		expect(next.status("batch-a")).toBe("conflict");
		expect(next.list()[0]?.scenePaths).toEqual([null]);
		expect(next.canArchiveInScope("batch-a", { sourceFolder: "Book" })).toBe(true);
		expect(next.canArchiveInScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("note", SCENE) })).toBe(false);
		expect(next.inScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("note", SCENE) })).toBe(true);
		expect(next.inScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("note", "Book/Two.md") })).toBe(true);
		expect(next.inScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("note", "Other/One.md") })).toBe(false);
		await next.setArchived("batch-a", true);
		expect(next.status("batch-a")).toBe("archived");
		await next.setArchived("batch-a", false);
		expect(next.status("batch-a")).toBe("conflict");
	});

	it("does not attach a move out of a renamed book to a replacement at the old location", async () => {
		const { vault, store } = await setup();
		await store.create(withoutId());
		await store.recordRename("Book", "Book v2", true);
		await store.recordRename("Book v2/One.md", "Book/One.md");
		const next = await reload(vault.app);
		expect(next.list()[0]?.scenePaths).toEqual(["Book/One.md"]);
		expect(next.blocksFor("Book v2/One.md")).toEqual([]);
		expect(next.blocksFor("Book/One.md")).toEqual([]);
		await next.recordRename("Book/One.md", "Book v2/Returned.md");
		expect((await reload(vault.app)).blocksFor("Book v2/Returned.md")).toHaveLength(1);
	});

	it("follows recorded renames of a scene without an id", async () => {
		const { vault, store } = await setup();
		await store.create(withoutId());
		expect(await store.recordRename(SCENE, "Book/Two.md")).toBe(1);
		expect(await store.recordRename("Book/Two.md", "Book/Three.md")).toBe(1);
		const next = await reload(vault.app);
		expect(next.blocksFor("Book/Three.md")).toHaveLength(1);
		expect(next.blocksFor(SCENE)).toEqual([]);
		expect(next.blocksFor("Book/Two.md")).toEqual([]);
	});
});

describe("ExternalReviewStore when a scene's note changes id or is deleted", () => {
	const TWO = "Book/Two.md";
	const two = (): ExternalReviewInput => ({ ...input(), scenes: [...input().scenes, { path: TWO, sceneId: "scn-2", block: block("batch-a", "Second") }] });

	// Obsidian and the plugin's own data, both of which outlive a restart.
	async function open(pass: ExternalReviewInput = input()) {
		const vault = makeVault();
		for (const { path, sceneId } of pass.scenes) {
			vault.scene(path, sceneId);
			vault.put(path, `Prose of ${path}.`);
		}
		let saved = "{}";
		const idChanges: SceneIdChange[] = [];
		const start = async (): Promise<ExternalReviewStore> => {
			const store = new ExternalReviewStore(vault.app);
			store.links = {
				read: () => normalizeSceneLinks(JSON.parse(saved)),
				save: (changes, idChange) => {
					saved = JSON.stringify(Object.fromEntries(Object.entries({ ...JSON.parse(saved), ...changes }).filter(([, link]) => link)));
					if (idChange) idChanges.push(idChange);
				},
			};
			await store.load();
			return store;
		};
		const app = { store: await start() };
		await app.store.create(pass);
		const fileAt = (path: string): TFile => vault.app.vault.getAbstractFileByPath(path) as TFile;
		return {
			vault, app, idChanges,
			restart: async () => { app.store = await start(); },
			edit: (path: string, id: string | undefined, text = vault.texts.get(path) ?? "") => {
				vault.texts.set(path, text);
				vault.ids.set(path, id ?? "");
				app.store.noteChanged(fileAt(path), `---\nid: ${id ?? ""}\n---\n${text}`);
			},
			drop: (path: string) => {
				const file = fileAt(path);
				vault.remove(path);
				vault.ids.delete(path);
				app.store.noteDeleted(path, file);
			},
			write: (path: string, id: string | undefined, text: string) => {
				vault.scene(path, id);
				vault.put(path, text);
				app.store.noteChanged(fileAt(path), text);
			},
			shown: (path: string) => app.store.blocksFor(path, vault.ids.get(path)),
		};
	}

	it.each([["changed", "scn-9"], ["removed", undefined]])("keeps feedback on a scene whose id was %s, after a rename and a restart too", async (_name, id) => {
		const { app, vault, edit, shown, restart, idChanges } = await open();
		edit(SCENE, id);
		expect(shown(SCENE)).toEqual([block("batch-a")]);
		expect(app.store.liveSceneCount("batch-a")).toBe(1);
		expect(idChanges).toEqual([{ path: SCENE, from: "scn-1", to: id ?? "" }]);
		vault.rename(SCENE, "Book/Renamed.md");
		await app.store.recordRename(SCENE, "Book/Renamed.md");
		await restart();
		edit("Book/Renamed.md", id, "The author rewrote it.");
		expect(shown("Book/Renamed.md")).toEqual([block("batch-a")]);
	});

	it("follows an id that changes before the note's rename is recorded", async () => {
		const { app, vault, edit, shown } = await open();
		vault.rename(SCENE, TWO);
		edit(TWO, "scn-9");
		await app.store.recordRename(SCENE, TWO);
		expect(shown(TWO)).toHaveLength(1);
	});

	it("follows an id that changes again, and one that is put back", async () => {
		const { edit, shown, restart } = await open();
		edit(SCENE, "scn-8");
		await restart();
		edit(SCENE, "scn-9");
		await restart();
		expect(shown(SCENE)).toHaveLength(1);
		edit(SCENE, "scn-1");
		await restart();
		expect(shown(SCENE)).toHaveLength(1);
	});

	it("stays with the scene, not its copy, when the scene gets a new id", async () => {
		const { vault, edit, shown } = await open();
		vault.scene("Book/Copy.md", "scn-1");
		vault.scene("Backup/One.md", "scn-1");
		edit(SCENE, "scn-9");
		expect(shown(SCENE)).toHaveLength(1);
		expect(shown("Book/Copy.md")).toEqual([]);
	});

	it.each([["with an id", "scn-9"], ["without one", undefined]])("gives a new note %s in a deleted scene's place nothing", async (_name, id) => {
		for (const pass of [input(), withoutId()]) for (const linked of [false, true]) {
			const { app, vault, drop, edit, write, shown, restart } = await open(pass);
			if (linked) edit(SCENE, undefined);
			drop(SCENE);
			write(SCENE, id, "Another scene.");
			expect(shown(SCENE)).toEqual([]);
			expect(app.store.liveSceneCount("batch-a")).toBe(0);
			vault.rename(SCENE, TWO);
			await app.store.recordRename(SCENE, TWO);
			vault.rename(TWO, SCENE);
			await app.store.recordRename(TWO, SCENE);
			edit(SCENE, "scn-10");
			await app.store.recordRename("Book", "Novel", true);
			vault.rename("Book", "Novel");
			await restart();
			expect(shown("Novel/One.md")).toEqual([]);
		}
	});

	it("gives nothing to a new note that sync writes over the scene, and keeps the review open", async () => {
		const { app, edit, shown } = await open();
		edit(SCENE, "scn-9", "Another scene, saved in one step.");
		expect(shown(SCENE)).toEqual([]);
		// Its feedback is hidden, so the pass must not finish without the author.
		expect(app.store.liveSceneCount("batch-a")).toBe(1);
	});

	it("gives nothing to a note without words, which could be any note", async () => {
		const { edit, shown, restart } = await open();
		edit(SCENE, "scn-1", "");
		await restart();
		edit(SCENE, "scn-9", "");
		expect(shown(SCENE)).toEqual([]);
	});

	it("follows the ids when two notes are swapped outside Obsidian", async () => {
		const { vault, edit, shown } = await open(two());
		const [one, second] = [vault.texts.get(SCENE), vault.texts.get(TWO)];
		edit(SCENE, "scn-2", second);
		edit(TWO, "scn-1", one);
		expect(shown(SCENE)).toEqual([block("batch-a", "Second")]);
		expect(shown(TWO)).toEqual([block("batch-a")]);
	});

	it("keeps a scene's own feedback when it is given a deleted scene's id", async () => {
		const { app, drop, edit, shown } = await open(two());
		drop(TWO);
		expect(app.store.liveSceneCount("batch-a")).toBe(1);
		edit(SCENE, "scn-2");
		expect(shown(SCENE)).toEqual([block("batch-a")]);
	});

	it.each([["with an id", input()], ["without one", withoutId()]])("shows feedback again when a deleted scene %s comes back", async (_name, pass) => {
		const { drop, write, shown, restart } = await open(pass);
		const id = pass.scenes[0]?.sceneId;
		drop(SCENE);
		await restart();
		write(SCENE, id, `Prose of ${SCENE}.`);
		expect(shown(SCENE)).toHaveLength(1);
		write(SCENE, id, "Edited since.");
		expect(shown(SCENE)).toHaveLength(1);
	});

	it("gives a new note in a cut scene's place nothing, and the scene its feedback when it is put back", async () => {
		const { app, vault, shown, write } = await open(withoutId());
		const cut = "Book/Cut/One.md";
		vault.put("Book/Cut/Other.md", "");
		vault.rename(SCENE, cut);
		await app.store.recordRename(SCENE, cut);
		write(SCENE, undefined, "Another scene.");
		expect(shown(SCENE)).toEqual([]);
		vault.remove(SCENE);
		vault.rename(cut, SCENE);
		await app.store.recordRename(cut, SCENE);
		expect(shown(SCENE)).toHaveLength(1);
	});

	it("counts the scenes that still exist, shown or not", async () => {
		const { app, vault } = await open(two());
		expect(app.store.liveSceneCount("batch-a")).toBe(2);
		expect(app.store.liveSceneCount("missing")).toBeUndefined();
		// Hidden because two notes share its id, but not gone.
		vault.remove(TWO);
		vault.scene("Book/Copy A.md", "scn-2");
		vault.scene("Book/Copy B.md", "scn-2");
		expect(app.store.blocksFor("Book/Copy A.md", "scn-2")).toEqual([]);
		expect(app.store.liveSceneCount("batch-a")).toBe(2);
		vault.remove("Book/Copy A.md");
		vault.remove("Book/Copy B.md");
		// A cut file and a copy of the whole book keep the id without being the scene.
		vault.scene("Book/Cut/Two.md", "scn-2");
		vault.scene("Backup/Two.md", "scn-2");
		expect(app.store.liveSceneCount("batch-a")).toBe(1);
	});
});

describe("ExternalReviewStore renames made while a review can't be read", () => {
	const ONE = "Book/One.md", TWO = "Book/Two.md", THREE = "Book/Three.md";
	const pass = (...paths: string[]): ExternalReviewInput => ({
		batchId: "batch-a", importedAt: 10, bookFolder: "Book", scenes: paths.map((path) => ({ path, block: block("batch-a", `About ${path}`) })),
	});
	const about = (path: string): string[] => [block("batch-a", `About ${path}`)];

	// The plugin's own data, which outlives a restart.
	function ownData() {
		const data = { links: {} as SceneLinks, moves: {} as Record<string, string[]> };
		const connect = (store: ExternalReviewStore): ExternalReviewStore => {
			store.links = {
				read: () => data.links,
				save: (changes) => { data.links = normalizeSceneLinks({ ...data.links, ...changes }); },
			};
			store.moves = {
				read: () => data.moves,
				save: async (batchId, events) => { data.moves = normalizePendingMoves({ ...data.moves, [batchId]: events }); },
			};
			return store;
		};
		return { data, connect };
	}

	// A pass over notes without ids, read once and then damaged.
	async function damaged(...paths: string[]) {
		const vault = makeVault();
		for (const path of paths) vault.scene(path);
		const { data, connect } = ownData();
		const store = connect(new ExternalReviewStore(vault.app));
		await store.create(pass(...paths));
		const other = await reload(vault.app);
		vault.unreadable.add(reviewFile());
		await store.load();
		expect(store.status("batch-a")).toBe("unavailable");
		const rename = async (from: string, to: string, folder = false): Promise<void> => {
			vault.rename(from, to);
			await store.recordRename(from, to, folder);
		};
		const readable = async (): Promise<void> => { vault.unreadable.clear(); await store.load(); };
		const eventCount = (): number => [...vault.texts.keys()].filter((path) => path.includes("/events/")).length;
		const restart = async (): Promise<ExternalReviewStore> => {
			const next = connect(new ExternalReviewStore(vault.app));
			await next.load();
			return next;
		};
		return { vault, store, other, rename, readable, eventCount, restart, data };
	}

	// Runs with every save failing.
	async function withFullDisk(vault: ReturnType<typeof makeVault>, run: () => Promise<void>): Promise<void> {
		const create = vault.app.vault.create;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vault.app.vault.create = async () => { throw new Error("disk full"); };
		try { await run(); } finally {
			vault.app.vault.create = create;
			warn.mockRestore();
		}
	}

	it.each([
		["a scene twice", [[ONE, TWO], [TWO, THREE]], THREE],
		["the book folder", [["Book", "Novel"]], "Novel/One.md"],
		["the scene and then the book folder", [[ONE, TWO], ["Book", "Novel"]], "Novel/Two.md"],
		["the scene out of the book", [[ONE, "Other/One.md"]], "Other/One.md"],
	] as const)("follows %s and saves it once", async (_name, renames, now) => {
		const { vault, store, rename, readable, eventCount } = await damaged(ONE);
		for (const [from, to] of renames) await rename(from, to, !from.endsWith(".md"));
		await readable();
		const listed = store.list()[0]?.scenePaths;
		expect(listed).toEqual([now]);
		const events = eventCount();
		await store.load();
		expect(eventCount()).toBe(events);
		expect((await reload(vault.app)).list()[0]?.scenePaths).toEqual([now]);
	});

	it("follows two scenes that swapped names", async () => {
		const { store, rename, readable } = await damaged(ONE, TWO);
		await rename(ONE, "Book/Temp.md");
		await rename(TWO, ONE);
		await rename("Book/Temp.md", TWO);
		await readable();
		expect(store.blocksFor(TWO)).toEqual(about(ONE));
		expect(store.blocksFor(ONE)).toEqual(about(TWO));
	});

	it("follows a second rename made after the first could not be saved", async () => {
		const { vault, store, rename, readable } = await damaged(ONE);
		await rename(ONE, TWO);
		await withFullDisk(vault, async () => {
			await readable();
			// Still held back, so nothing shows at a path that is out of date.
			expect(store.blocksFor(ONE)).toEqual([]);
			await rename(TWO, THREE);
		});
		await store.load();
		expect(store.blocksFor(THREE)).toEqual(about(ONE));
		expect(store.blocksFor(TWO)).toEqual([]);
	});

	it.each([
		["renumbered", [ONE], [[TWO, THREE], [ONE, TWO]], { [TWO]: about(ONE), [THREE]: [] }],
		["renumbered together", [ONE, TWO], [[TWO, THREE], [ONE, TWO]], { [TWO]: about(ONE), [THREE]: about(TWO) }],
		["swapped", [ONE, TWO], [[ONE, "Book/Temp.md"], [TWO, ONE], ["Book/Temp.md", TWO]], { [ONE]: about(TWO), [TWO]: about(ONE) }],
	] as const)("saves nothing when another device already recorded scenes that were %s", async (_name, reviewed, renames, expected) => {
		const { vault, store, other, rename, readable, eventCount } = await damaged(...reviewed);
		if (!vault.texts.has(TWO)) vault.scene(TWO);
		for (const [from, to] of renames) {
			await rename(from, to);
			await other.recordRename(from, to);
		}
		const events = eventCount();
		await readable();
		expect(eventCount()).toBe(events);
		for (const [path, blocks] of Object.entries(expected)) expect(store.blocksFor(path)).toEqual(blocks);
	});

	it("leaves another device's different move alone", async () => {
		const { store, other, rename, readable, eventCount } = await damaged(ONE);
		await rename(ONE, TWO);
		await other.recordRename(ONE, THREE);
		await readable();
		expect(eventCount()).toBe(1);
		expect(store.list()[0]?.scenePaths).toEqual([THREE]);
	});

	it.each([["a part of the book", "Book/Part", "Book/Act"], ["the book", "Book", "Novel"]])("keeps a rename of %s when one scene is disputed and another could not be saved", async (_name, from, to) => {
		const left = "Book/Part/Left.md", right = "Book/Part/Right.md";
		const vault = makeVault();
		vault.scene(left);
		vault.scene(right);
		const store = ownData().connect(new ExternalReviewStore(vault.app));
		await store.create(pass(left, right));
		const [first, second] = [await reload(vault.app), await reload(vault.app)];
		await first.recordRename(left, "Book/Part/Left A.md");
		await second.recordRename(left, "Book/Part/Left B.md");
		await store.load();
		expect(store.status("batch-a")).toBe("conflict");
		vault.unreadable.add(reviewFile());
		await store.load();
		vault.rename(from, to);
		await store.recordRename(from, to, true);
		vault.unreadable.clear();
		await withFullDisk(vault, () => store.load());
		await store.load();
		expect(store.list()[0]?.scenePaths).toEqual([null, right.replace(from, to)]);
		expect(store.status("batch-a")).toBe("conflict");
	});

	it.each([true, false])("does not carry a rename over to a review imported again under the same id (read in between: %s)", async (readBetween) => {
		const { vault, store, rename, eventCount } = await damaged(ONE);
		await rename(ONE, TWO);
		vault.scene(ONE);
		vault.unreadable.clear();
		vault.remove(`${ROOT}/batch-a`);
		if (readBetween) await store.load();
		await store.create(pass(ONE));
		await store.load();
		expect(eventCount()).toBe(0);
		expect(store.blocksFor(ONE)).toEqual(about(ONE));
		expect(store.blocksFor(TWO)).toEqual([]);
	});

	it("saves nothing for a different note that took the scene's place", async () => {
		const { vault, store, rename, readable, eventCount } = await damaged(ONE);
		vault.remove(ONE);
		vault.scene(ONE);
		await rename(ONE, TWO);
		await readable();
		expect(eventCount()).toBe(0);
		expect(store.blocksFor(TWO)).toEqual([]);
	});

	it.each([[true, 0], [false, 1]])("follows the book folder unless it would bring feedback to a different note (replaced: %s)", async (replaced, events) => {
		const { vault, rename, readable, eventCount } = await damaged(ONE, TWO);
		vault.remove(ONE);
		if (replaced) vault.scene(ONE);
		await rename("Book", "Novel", true);
		await readable();
		expect(eventCount()).toBe(events);
	});

	it("follows a scene that was cut and put back", async () => {
		const { store, rename, readable } = await damaged(ONE);
		await rename(ONE, "Book/Cut/One.md");
		await rename("Book/Cut/One.md", TWO);
		await readable();
		expect(store.blocksFor(TWO)).toEqual(about(ONE));
	});

	it("gives a new note in a cut scene's place nothing", async () => {
		const { vault, store, rename, readable, eventCount } = await damaged(ONE);
		await rename(ONE, "Book/Cut/One.md");
		vault.put(ONE, "Another scene.");
		await readable();
		expect(eventCount()).toBe(0);
		expect(store.blocksFor(ONE)).toEqual([]);
		vault.unreadable.add(reviewFile());
		await store.load();
		await rename("Book/Cut/One.md", TWO);
		await readable();
		expect(store.blocksFor(ONE)).toEqual([]);
	});

	it("gives nothing to a new note in the place of a scene deleted meanwhile", async () => {
		const { vault, store, rename, readable } = await damaged(ONE);
		await rename(ONE, TWO);
		const file = vault.app.vault.getAbstractFileByPath(TWO) as TFile;
		vault.remove(TWO);
		store.noteDeleted(TWO, file);
		vault.put(ONE, "Another scene.");
		vault.put(TWO, "A third scene.");
		await readable();
		expect(store.blocksFor(ONE)).toEqual([]);
		expect(store.blocksFor(TWO)).toEqual([]);
	});

	it("reaches the same place when renames are still waiting to be recorded", async () => {
		const { vault, store, readable, rename, restart } = await damaged(ONE, TWO);
		await rename(ONE, THREE);
		// Obsidian has renamed the notes, but the plugin's queue has not reached these yet.
		const waiting = [[THREE, "Book/Four.md"], [TWO, ONE], ["Book/Four.md", TWO]] as const;
		for (const [from, to] of waiting) vault.rename(from, to);
		await readable();
		for (const [from, to] of waiting) await store.recordRename(from, to);
		for (const each of [store, await restart()]) {
			expect(each.blocksFor(TWO)).toEqual(about(ONE));
			expect(each.blocksFor(ONE)).toEqual(about(TWO));
		}
		await rename(TWO, THREE);
		expect(store.blocksFor(THREE)).toEqual(about(ONE));
	});

	it("follows a rename that was waiting when the review became unreadable", async () => {
		const { vault, store, readable } = await damaged(ONE);
		await readable();
		vault.rename(ONE, TWO);
		vault.scene(ONE);
		vault.unreadable.add(reviewFile());
		await store.load();
		await store.recordRename(ONE, TWO);
		await readable();
		expect(store.blocksFor(TWO)).toEqual(about(ONE));
		expect(store.blocksFor(ONE)).toEqual([]);
	});

	it("saves a scene's rename when another device recorded the same rename of the book", async () => {
		const { store, other, rename, readable, eventCount } = await damaged(ONE);
		await rename(ONE, TWO);
		await rename("Book", "Novel", true);
		await other.recordRename("Book", "Novel", true);
		await readable();
		expect(eventCount()).toBe(2);
		expect(store.blocksFor("Novel/Two.md")).toEqual(about(ONE));
	});

	it("never shows part of a rotation, even when Obsidian restarts halfway through saving it", async () => {
		const { vault, rename, readable, restart, store, eventCount, data } = await damaged(ONE, TWO, THREE);
		for (const [from, to] of [[THREE, "Book/Temp.md"], [TWO, THREE], [ONE, TWO], ["Book/Temp.md", ONE]] as const) await rename(from, to);
		const create = vault.app.vault.create;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		let left = 1;
		vault.app.vault.create = async (path, text) => {
			if (left-- <= 0) throw new Error("disk full");
			return create(path, text);
		};
		await readable();
		const reopened = await restart();
		expect(eventCount()).toBe(1);
		for (const each of [store, reopened]) for (const path of [ONE, TWO, THREE]) expect(each.blocksFor(path)).toEqual([]);
		vault.app.vault.create = create;
		warn.mockRestore();
		const next = await restart();
		expect(eventCount()).toBe(3);
		expect([ONE, TWO, THREE].map((path) => next.blocksFor(path))).toEqual([about(THREE), about(ONE), about(TWO)]);
		expect(data.moves).toEqual({});
	});

	it("writes nothing when the list of moves can't be saved first", async () => {
		const { store, rename, readable, eventCount } = await damaged(ONE);
		await rename(ONE, TWO);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const save = store.moves!.save;
		store.moves!.save = async () => { throw new Error("disk full"); };
		await readable();
		expect(eventCount()).toBe(0);
		expect(store.status("batch-a")).toBe("unavailable");
		store.moves!.save = save;
		await store.load();
		warn.mockRestore();
		expect(store.blocksFor(TWO)).toEqual(about(ONE));
	});

	it("saves nothing for a review it had not read before the rename", async () => {
		const { vault, eventCount } = await damaged(ONE);
		const fresh = await reload(vault.app);
		vault.rename(ONE, TWO);
		await fresh.recordRename(ONE, TWO);
		vault.unreadable.clear();
		await fresh.load();
		expect(eventCount()).toBe(0);
	});
});

describe("ExternalReviewStore events", () => {
	it("records decisions once and refuses prose", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const first = await store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "accepted" });
		expect(await store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "accepted" })).toEqual(first);
		await store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "rejected" });
		expect((await reload(vault.app)).decisionsFor("batch-a")).toMatchObject([{ itemKey: "0.1", decision: "rejected" }]);
		await expect(store.recordDecision({ batchId: "batch-a", itemKey: "She closed the door", decision: "accepted" })).rejects.toMatchObject({ code: "invalid" });
		await expect(store.recordDecision({ batchId: "batch-none", itemKey: "0.1", decision: "accepted" })).rejects.toMatchObject({ code: "missing" });
	});

	it("keeps both sides when two devices disagree until the author chooses", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const other = await reload(vault.app);
		await store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "accepted" });
		await other.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "rejected" });
		await store.load();
		const [item] = store.decisionsFor("batch-a");
		expect(item?.decision).toBeNull();
		expect(item?.events.map((event) => event.value).sort()).toEqual(["accepted", "rejected"]);
		await expect(store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "accepted" })).rejects.toMatchObject({ code: "conflict" });
		await store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "accepted", resolveConflict: true });
		expect(store.decisionsFor("batch-a")[0]?.decision).toBe("accepted");
	});

	it("archives and brings back a pass without changing its package", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const saved = vault.texts.get(reviewFile());
		await store.setArchived("batch-a", true);
		const next = await reload(vault.app);
		expect(next.status("batch-a")).toBe("archived");
		expect(next.blocksFor(SCENE, "scn-1")).toEqual([]);
		await next.setArchived("batch-a", false);
		expect(next.blocksFor(SCENE, "scn-1")).toHaveLength(1);
		expect(vault.texts.get(reviewFile())).toBe(saved);
	});
});

describe("ExternalReviewStore restore", () => {
	it("restores packages and decisions into an empty vault, once", async () => {
		const { store } = await setup();
		await store.create(input());
		await store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "deferred" });
		const snapshot: unknown = JSON.parse(JSON.stringify(await store.snapshot()));
		const target = makeVault();
		const restored = new ExternalReviewStore(target.app);
		expect(await restored.restore(snapshot)).toEqual({ restored: ["batch-a"], unchanged: [], conflicts: [] });
		expect(restored.blocksFor(SCENE, "scn-1")).toHaveLength(1);
		expect(restored.decisionsFor("batch-a")[0]?.decision).toBe("deferred");
		expect(await restored.restore(snapshot)).toEqual({ restored: [], unchanged: ["batch-a"], conflicts: [] });
	});

	it("never overwrites a different package and writes nothing from a damaged snapshot", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const snapshot = await store.snapshot();
		const target = makeVault();
		const other = new ExternalReviewStore(target.app);
		await expect(other.restore({ ...snapshot, reviews: [...snapshot.reviews, { review: "{}", events: [] }] })).rejects.toMatchObject({ code: "corrupt" });
		expect(target.writes).toEqual([]);
		vault.put(reviewFile(), "damaged");
		expect((await store.restore(snapshot)).conflicts).toEqual(["batch-a"]);
		expect(vault.texts.get(reviewFile())).toBe("damaged");
	});
});

it("imports a pass without appending to scenes or exposing package offsets in the editor", async () => {
	const { vault, store } = await setup();
	const app = createMockApp([{ path: SCENE, body: "Manuscript prose.", frontmatter: { Class: "Scene", id: "scn-1" } }]);
	const file = app.vault.getAbstractFileByPath(SCENE)!;
	const before = await app.vault.read(file);
	const parser = new SuggestionParser(new ContributorDirectory());
	const matcher = new MatchEngine();
	const engine = new ImportEngine(app as unknown as App, parser, matcher);
	engine.externalReviews = store;
	const batch = await engine.inspectBatch(createReviewBlock([
		"Reviewer: Morgan", "ReviewerType: copy-editor", "", "=== MEMO ===", "SceneId: scn-1",
		"WordCommentId: 55", "Body: Check the opening.", "", "=== EDIT ===", "SceneId: scn-1",
		"Original: Manuscript prose.", "Revised: A better opening.",
	].join("\n")));
	expect(batch.batchId).toMatch(/^external-batch-/);
	const noId = createMockApp([{ path: SCENE, body: "Manuscript prose.", frontmatter: { Class: "Scene" } }]);
	const other = new ImportEngine(noId as unknown as App, parser, matcher);
	other.externalReviews = store;
	await expect(other.importBatch({ ...batch, batchId: "batch-stale" })).rejects.toThrow(/Preview/);
	expect(vault.writes).toHaveLength(0);
	expect(await engine.importBatch(batch)).toHaveLength(1);
	const reopened = new ExternalReviewStore(vault.app);
	await reopened.load();
	const review = new ReviewEngine(parser, matcher);
	review.externalBlocks = path => reopened.blocksFor(path, "scn-1");
	const session = review.buildSession(SCENE, before);
	expect(session.hasReviewBlock).toBe(true);
	expect(session.memos[0]?.source.wordCommentId).toBe("55");
	expect(session.suggestions).toHaveLength(1);
	expect(createSuggestionApplyPlan(before, session.suggestions[0]!)).toMatchObject({
		from: before.indexOf("Manuscript prose."), to: before.length, text: "A better opening.",
	});
	expect(session.suggestions[0]?.source.startOffset).toBeUndefined();
	expect(session.suggestions[0]?.source.endOffset).toBeUndefined();
	expect(session.suggestions[0]?.source.batchId).toBe(batch.batchId);
	expect(isBatchReadyToClean({ batchId: batch.batchId, status: "completed", totalSuggestions: 1 },
		{ accepted: 1, rejected: 0, rewritten: 0, deferred: 0 })).toBe(false);
	expect(isBatchFinished({ batchId: batch.batchId, status: "completed", totalSuggestions: 1 },
		{ accepted: 1, rejected: 0, rewritten: 0, deferred: 0 })).toBe(true);
	expect(buildCompletedSweepNextSteps({ separateReview: true, isCleaned: false, hasImportedNotes: true, respondTo: "Morgan" })
		.map(step => step.action)).toEqual(["respond", "start", "import"]);
	expect(getEndableRoundBatches([{ batchId: batch.batchId, contentHash: "x", importedAt: 1, updatedAt: 1,
		importedNotePaths: [SCENE], sceneOrder: [SCENE], status: "completed", totalSuggestions: 1 }], "Book", batch.batchId)).toEqual([]);
	await reopened.setArchived(batch.batchId, true);
	expect(review.buildSession(SCENE, before).hasReviewBlock).toBe(false);
	expect(await app.vault.read(file)).toBe(before);
	expect(vault.writes).not.toContain(SCENE);
});

it("makes a vault pass available to archive under the containing book", async () => {
	const { store } = await setup();
	await store.create({ ...input(), bookFolder: "" });
	expect(store.inScope("batch-a", { sourceFolder: "Book" })).toBe(true);
	expect(store.inScope("batch-a", { sourceFolder: "Other" })).toBe(false);
});

it.each(["kept-changed", "not-created", "failure"] as const)("reports incomplete rollback if the target changes and the review stays (%s)", async outcome => {
	const { store } = await setup();
	const app = createMockApp([{ path: SCENE, body: "Manuscript prose.", frontmatter: { Class: "Scene", id: "scn-1" } }]);
	const engine = new ImportEngine(app as unknown as App, new SuggestionParser(new ContributorDirectory()), new MatchEngine());
	engine.externalReviews = store;
	const batch = await engine.inspectBatch(createReviewBlock(["Reviewer: Morgan", "ReviewerType: copy-editor", "", "=== MEMO ===", "SceneId: scn-1", "Body: Check the opening."].join("\n")));
	engine.validateImportTarget = async () => { if (store.hasReviewFiles(batch.batchId)) throw new Error("changed"); };
	store.rollback = async () => {
		if (outcome === "failure") throw new Error("offline");
		return outcome;
	};
	await expect(engine.importBatch(batch)).rejects.toBeInstanceOf(IncompleteRollbackError);
});

it("lists the pass from partial targets but archives only with every scene and its own ledger", async () => {
	const { store } = await setup();
	const pass = withoutId();
	await store.create({ ...pass, scenes: [...pass.scenes, { path: "Book/Two.md", block: block(pass.batchId, "Two") }] });
	for (const target of [createManuscriptTarget("vault"), createManuscriptTarget("note", SCENE)]) {
		expect(store.inScope(pass.batchId, { sourceFolder: null, target })).toBe(true);
		expect(store.canArchiveInScope(pass.batchId, { sourceFolder: null, target })).toBe(false);
	}
	expect(store.canArchiveInScope(pass.batchId, { sourceFolder: "Book" })).toBe(true);
	expect(store.canArchiveInScope(pass.batchId, { sourceFolder: "Book", target: { ...createManuscriptTarget("folder", "Book"), excludedFolders: ["Book"] } })).toBe(false);
});

it("keeps a pass manageable from its book after the last scene leaves", async () => {
	const { store, vault } = await setup();
	await store.create(withoutId());
	await store.recordRename(SCENE, "Other/One.md");
	const next = await reload(vault.app);
	const book = { sourceFolder: "Book", target: createManuscriptTarget("folder", "Book") };
	expect(next.inScope("batch-a", book)).toBe(true);
	expect(next.inScope("batch-a", { sourceFolder: "Book", target: createManuscriptTarget("radial") })).toBe(true);
	expect(next.canArchiveInScope("batch-a", book)).toBe(true);
	expect(next.canArchiveInScope("batch-a", { sourceFolder: "Other" })).toBe(false);
	await next.setArchived("batch-a", true);
	expect((await reload(vault.app)).inScope("batch-a", book)).toBe(true);
});

it("allows a single note to archive only a complete review from the same ledger", async () => {
	const { store } = await setup();
	const one = { ...withoutId(), bookFolder: "" };
	const note = { sourceFolder: null, target: createManuscriptTarget("note", SCENE) };
	await store.create(one);
	expect(store.canArchiveInScope(one.batchId, note)).toBe(true);
	await store.create({ ...withoutId("batch-b"), bookFolder: "", scenes: [
		{ path: SCENE, block: block("batch-b") }, { path: "Book/Two.md", block: block("batch-b") },
	] });
	expect(store.canArchiveInScope("batch-b", note)).toBe(false);
});

it("does not attach a review twice when the original ID is now secondary", async () => {
	const { vault, store } = await setup();
	await store.create(input());
	vault.ids.set(SCENE, "new-primary");
	vault.secondary.set(SCENE, "scn-1");
	vault.scene("Book/Copy.md", "scn-1");
	expect(store.blocksFor(SCENE, "new-primary")).toHaveLength(1);
	expect(store.blocksFor("Book/Copy.md", "scn-1")).toHaveLength(0);
});

it("reports a rename or subfolder move on either candidate without inventing a winner", async () => {
	const { store, vault } = await setup();
	await store.create(withoutId());
	const other = await reload(vault.app);
	await store.recordRename(SCENE, "Book/A/Two.md");
	await other.recordRename(SCENE, "Book/B/Three.md");
	const next = await reload(vault.app);
	const before = vault.writes.length;
	for (const path of ["Book/A/Two.md", "Book/B/Three.md"]) {
		await expect(next.recordRename(path, "Book/Four.md")).rejects.toMatchObject({ code: "conflict" });
		await expect(next.recordRename(path.slice(0, path.lastIndexOf("/")), "Book/C", true)).rejects.toMatchObject({ code: "conflict" });
	}
	expect(await next.recordRename(SCENE, "Book/New.md")).toBe(0);
	expect(await next.recordRename("Book/C", "Book/D", true)).toBe(0);
	expect(vault.writes).toHaveLength(before);
});

it("follows parked scenes through a shared parent rename and back into the book", async () => {
	const { store, vault } = await setup();
	await store.create({ ...withoutId(), bookFolder: "Lib/Book", scenes: [
		{ path: "Lib/Book/One.md", block: block("batch-a") },
		{ path: "Lib/Book/Two.md", block: block("batch-a", "Two") },
	] });
	await store.recordRename("Lib/Book/One.md", "Lib/Parking/One.md");
	expect(await store.recordRename("Lib", "Archive", true)).toBe(2);
	const next = await reload(vault.app);
	expect(next.list()[0]?.scenePaths).toEqual(["Archive/Parking/One.md", "Archive/Book/Two.md"]);
	await next.recordRename("Archive/Parking/One.md", "Archive/Book/One.md");
	expect((await reload(vault.app)).blocksFor("Archive/Book/One.md")).toHaveLength(1);
});

it.each([false, true])("distinguishes rebased and parked candidates on an ancestor rename (parked: %s)", async parked => {
	const { store, vault } = await setup();
	await store.create({ ...withoutId(), bookFolder: "Lib/Book", scenes: [
		{ path: "Lib/Book/One.md", block: block("batch-a") },
	] });
	const other = await reload(vault.app);
	await store.recordRename("Lib/Book/One.md", "Lib/Book/A.md");
	await other.recordRename("Lib/Book/One.md", parked ? "Lib/Parking/B.md" : "Lib/Book/B.md");
	const next = await reload(vault.app);
	const move = next.recordRename("Lib", "Archive", true);
	if (parked) await expect(move).rejects.toMatchObject({ code: "conflict" });
	else await move;
	const current = await reload(vault.app);
	expect(current.list()[0]?.bookFolder).toBe("Archive/Book");
	expect(current.status("batch-a")).toBe("conflict");
	for (const name of parked ? ["A"] : ["A", "B"]) {
		const path = "Archive/Book/" + name + ".md";
		expect(current.inScope("batch-a", { sourceFolder: null, target: createManuscriptTarget("note", path) })).toBe(true);
		expect(current.blocksFor(path)).toEqual([]);
	}
});

it("does not hold a separate review open for decisions in a scene that is gone", () => {
	const pass = { batchId: "batch-a", separateReview: true, status: "completed", totalSuggestions: 3 };
	const decided = { accepted: 1, rejected: 0, rewritten: 0, deferred: 1 };
	expect(isBatchFinished(pass, decided)).toBe(true);
	expect(isBatchFinished({ ...pass, status: "in_progress" }, decided)).toBe(false);
	expect(isBatchFinished({ ...pass, separateReview: false }, decided)).toBe(false);
});
