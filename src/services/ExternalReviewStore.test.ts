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
import { ExternalReviewStore } from "./ExternalReviewStore";
import { ReviewRegistryService } from "./ReviewRegistryService";
import { ReviewWorkflowService } from "./ReviewWorkflowService";
import { ReviewStore } from "../state/ReviewStore";
import { getSceneIdForFile, isCutNote, isPathInFolderScope } from "../core/VaultScope";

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
	type Listener = { event: string; run: (file: { path: string }, from: string) => void };
	const listeners = new Set<Listener>();
	const emit = (event: string, path: string): void => { for (const listener of [...listeners]) if (listener.event === event) listener.run({ path }, path); };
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
		const isNew = !nodes.has(path);
		if (isNew) add(path, new TFile());
		texts.set(path, text);
		(nodes.get(path) as TFile).stat.size = text.length;
		emit(isNew ? "create" : "modify", path);
	};
	const remove = (path: string): void => {
		const node = nodes.get(path), parent = parentOf(path);
		if (parent instanceof TFolder && node) parent.children.splice(parent.children.indexOf(node), 1);
		for (const key of [...nodes.keys()]) {
			if (key !== path && !key.startsWith(`${path}/`)) continue;
			nodes.delete(key);
			texts.delete(key);
		}
		emit("delete", path);
	};
	const app = {
		workspace,
		vault: {
			on: (event: string, run: Listener["run"]) => { const listener = { event, run }; listeners.add(listener); return listener; },
			offref: (listener: Listener) => listeners.delete(listener),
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
		},
		fileManager: { trashFile: async (file: TFile) => { writes.push(file.path); remove(file.path); } },
		metadataCache: { getFileCache: (file: TFile) => ids.has(file.path) ? { frontmatter: { id: ids.get(file.path), editorial_id: secondary.get(file.path), Class: classes.get(file.path) } } : null },
	} as unknown as App;
	const scene = (path: string, id?: string): void => {
		put(path, "Manuscript prose.");
		if (id) ids.set(path, id);
	};
	return { app, texts, ids, secondary, classes, writes, unreadable, workspace, listeners, put, remove, scene };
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

	it.each(["events", "events/damaged.json", "events 2/copy.json"])("never projects a partial pass with %s", async extra => {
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

	it("keeps a review visible beside a conflict copy, which it never uses or changes", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const event = await store.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "accepted" });
		// The copy is another whole review, as a sync service leaves it when two devices differ.
		const other = makeVault();
		await new ExternalReviewStore(other.app).create(input("batch-a", "scn-1", 11));
		const folder = `${ROOT}/batch-a`;
		const extras = new Map([
			[`${folder}/events/${event.id} (conflict).json`, vault.texts.get(`${folder}/events/${event.id}.json`)!],
			[`${folder}/review (conflict).json`, other.texts.get(reviewFile())!],
		]);
		const saved = vault.texts.get(reviewFile());
		for (const [path, text] of extras) vault.put(path, text);
		await store.load();
		expect(store.status("batch-a")).toBe("ready");
		expect(store.issues).toEqual([]);
		expect([...store.extraFiles].sort()).toEqual([...extras.keys()].sort());
		expect(store.blocksFor(SCENE, "scn-1")).toEqual([block("batch-a")]);
		expect(store.decisionsFor("batch-a").map(({ decision, events }) => [decision, events.length])).toEqual([["accepted", 1]]);
		await store.recordDecision({ batchId: "batch-a", itemKey: "0.2", decision: "rejected" });
		await store.setArchived("batch-a", true);
		expect(store.extraFiles).toHaveLength(2);
		for (const [path, text] of [...extras, [reviewFile(), saved] as const]) expect(vault.texts.get(path)).toBe(text);
	});

	// Main holds it too. Its text is never needed, so it stays unread.
	it.each(["Notes.md", "review notes.md", "old.json", "desktop.ini", "events/Notes.md", "events/old.json", "events/desktop.ini"])("holds a review beside a file that is not its own, without opening %s", async (name) => {
		const { vault, store } = await setup();
		await store.create(input());
		const path = `${ROOT}/batch-a/${name}`;
		vault.put(path, "Other words.");
		const read = vi.spyOn(vault.app.vault, "read");
		await store.load();
		expect(store.status("batch-a")).toBe("unexpected");
		expect(read.mock.calls.map(([file]) => file.path)).toEqual([reviewFile()]);
		vault.remove(path);
		await store.load();
		expect(store.status("batch-a")).toBe("ready");
	});

	it("reads only the review's own files when a reset reads them again", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const path = `${ROOT}/batch-a/events/Notes.md`;
		vault.put(path, "Other words.");
		await store.load();
		const read = vi.spyOn(vault.app.vault, "read");
		await store.reread?.();
		expect(read.mock.calls.map(([file]) => file.path)).not.toContain(path);
	});

	it.each([["cut short", 0], ["longer", 2]])("holds a review beside a copy of it that is %s, without opening it", async (_how, times) => {
		const { vault, store } = await setup();
		await store.create(input());
		const text = vault.texts.get(reviewFile())!, path = `${ROOT}/batch-a/review 2.json`;
		vault.put(path, times ? text.repeat(times) : text.slice(0, 60));
		const read = vi.spyOn(vault.app.vault, "read");
		await store.load();
		expect(store.status("batch-a")).toBe("unexpected");
		expect(read.mock.calls.map(([file]) => file.path)).toEqual([reviewFile()]);
	});

	it.each(["without its original", "with other content"])("still holds a review whose events folder has a copy %s", async (kind) => {
		const { vault, store } = await setup();
		await store.create(input());
		await store.setArchived("batch-a", true);
		const folder = `${ROOT}/batch-a/events`;
		const path = [...vault.texts.keys()].find((each) => each.startsWith(folder))!;
		const text = vault.texts.get(path)!;
		if (kind === "without its original") vault.remove(path);
		const other = makeVault();
		if (kind === "with other content") {
			other.scene(SCENE, "scn-1");
			const twin = new ExternalReviewStore(other.app);
			await twin.create(input());
			await twin.recordDecision({ batchId: "batch-a", itemKey: "0.1", decision: "accepted" });
		}
		vault.put(`${path.slice(0, -5)} (conflict).json`, [...other.texts].find(([each]) => each.startsWith(folder))?.[1] ?? text);
		await store.load();
		expect(store.status("batch-a")).toBe("corrupt");
		expect(store.blocksFor(SCENE, "scn-1")).toEqual([]);
	});

	// An event the store does not know about can be a move or an archive.
	it.each([
		["with an ending added", "events/ID.json.bak", 0],
		["with another ending", "events/ID.txt", 0],
		["with another name", "events/old.bak", 0],
		["with another name and cut short", "events/old.bak", 60],
		["with an ending added and cut short", "events/ID.json.bak", 3],
		["with another name and emptied", "events/old.bak", -1],
		["moved beside the review", "ID.json", 0],
		["moved beside the review with another name", "old.json", 0],
	])("holds a review whose only move event was left %s", async (_how, name, length) => {
		const { vault, store } = await setup();
		await store.create(withoutId());
		vault.remove(SCENE);
		vault.scene("Book/New.md");
		await store.recordRename(SCENE, "Book/New.md");
		// Other writing is at the old place now, and must not get this feedback.
		vault.put(SCENE, "Other writing.");
		const folder = `${ROOT}/batch-a`, path = [...vault.texts.keys()].find((each) => each.startsWith(`${folder}/events/`))!, text = vault.texts.get(path)!;
		const id = path.slice(path.lastIndexOf("/") + 1, -5);
		vault.remove(path);
		vault.put(`${folder}/${name.replace("ID", id)}`, length < 0 ? "" : length ? text.slice(0, length) : text);
		await store.load();
		expect(store.status("batch-a")).toBe("unexpected");
		expect(store.extraFiles).toEqual([]);
		expect(store.blocksFor(SCENE)).toEqual([]);
		// Putting the event back frees the review.
		vault.remove(`${folder}/${name.replace("ID", id)}`);
		vault.put(path, text);
		await store.load();
		expect(store.status("batch-a")).toBe("ready");
		expect(store.blocksFor("Book/New.md")).toHaveLength(1);
	});

	it("calls only a review without a folder missing", async () => {
		const { vault, store } = await setup();
		for (const id of ["batch-gone", "batch-damaged", "batch-half"]) await store.create(input(id));
		await store.setArchived("batch-half", true);
		vault.put(reviewFile("batch-damaged"), "broken");
		for (const path of [reviewFile("batch-half"), reviewFile("batch-gone"), `${ROOT}/batch-gone`]) vault.remove(path);
		const next = new ExternalReviewStore(vault.app);
		expect(next.isFolderMissing("batch-gone")).toBe(false);
		await next.load();
		expect(["batch-gone", "batch-damaged", "batch-half"].filter((id) => next.isFolderMissing(id))).toEqual(["batch-gone"]);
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

	it("names the same notes for a locked review and another review's hidden scene", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/Two.md");
		await other.recordRename(SCENE, "Book/Three.md");
		vault.remove(SCENE);
		vault.scene("Book/Two.md", "scn-1");
		vault.scene("Book/Three.md", "scn-1");
		await (await reload(vault.app)).create(input("batch-b"));
		const next = await reload(vault.app);
		expect(next.hiddenScenes()).toMatchObject([{ reason: "copies", notes: next.disputes()[0] }]);
	});

	it("looks through the notes no more often for a longer review whose disputed move is settled", async () => {
		const { vault, store } = await setup();
		const more = Array.from({ length: 20 }, (_, index) => ({ path: `Book/More ${index}.md`, sceneId: `more-${index}`, block: block("batch-a", `Text ${index}`) }));
		for (const { path, sceneId } of more) vault.scene(path, sceneId);
		await store.create({ ...input(), scenes: [...input().scenes, ...more] });
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/Two.md");
		await other.recordRename(SCENE, "Book/Three.md");
		vault.remove(SCENE);
		vault.scene("Book/Two.md", "scn-1");
		const next = await reload(vault.app);
		expect(next.status("batch-a")).toBe("ready");
		const listed = vi.spyOn(vault.app.vault, "getMarkdownFiles");
		expect(next.hiddenScenes()).toEqual([]);
		expect(listed.mock.calls.length).toBeLessThan(5);
		listed.mockClear();
		expect(next.liveSceneCount("batch-a")).toBe(21);
		expect(listed.mock.calls.length).toBeLessThan(5);
	});

	it("unlocks a review that devices moved differently once one note has the scene's id", async () => {
		const { vault, store } = await setup();
		const pass = input();
		const stable = "Book/Stable.md";
		vault.scene(stable, "scn-2");
		await store.create({ ...pass, scenes: [...pass.scenes, { path: stable, sceneId: "scn-2", block: block("batch-a", "Second") }] });
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/Two.md");
		await other.recordRename(SCENE, "Book/Three.md");
		vault.remove(SCENE);
		vault.scene("Book/Two.md", "scn-1");
		vault.scene("Book/Three.md", "scn-1");
		// Neither a cut file nor a copy of the book is the scene.
		vault.scene("Book/Cut/One.md", "scn-1");
		vault.scene("Backup/One.md", "scn-1");
		const writes = vault.writes.length;
		const next = await reload(vault.app);
		expect(next.status("batch-a")).toBe("conflict");
		expect(next.disputes()).toEqual([["Book/Three.md", "Book/Two.md"]]);
		expect(next.blocksFor("Book/Two.md", "scn-1")).toEqual([]);
		vault.remove("Book/Three.md");
		expect(next.status("batch-a")).toBe("ready");
		expect(next.disputes()).toEqual([]);
		expect(next.blocksFor("Book/Two.md", "scn-1")).toEqual([block("batch-a")]);
		expect(next.blocksFor(stable, "scn-2")).toHaveLength(1);
		expect(vault.writes).toHaveLength(writes);
		// The extra note locks it again if it comes back.
		vault.put("Book/Three.md", "Not read yet.");
		expect(next.status("batch-a")).toBe("conflict");
		expect(next.hasBlockFor("batch-a", "Book/Two.md", "scn-1")).toBe(false);
		vault.remove("Book/Three.md");
		// The author can rename what is left. That settles where the scene is.
		vault.remove("Book/Two.md");
		vault.scene("Book/Four.md", "scn-1");
		await next.recordRename("Book/Two.md", "Book/Four.md");
		for (const store of [next, await reload(vault.app)]) {
			expect(store.status("batch-a")).toBe("ready");
			expect(store.blocksFor("Book/Four.md", "scn-1")).toEqual([block("batch-a")]);
		}
	});

	it("keeps conflicting moves locked when the only note with the id is one no device recorded", async () => {
		const { vault, store } = await setup();
		await store.create(input());
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/Two.md");
		await other.recordRename(SCENE, "Book/Three.md");
		vault.remove(SCENE);
		vault.scene("Book/Notes.md", "scn-1");
		const next = await reload(vault.app);
		expect(next.status("batch-a")).toBe("conflict");
		expect(next.blocksFor("Book/Notes.md", "scn-1")).toEqual([]);
		// Renaming that note says nothing about the scene.
		vault.remove("Book/Notes.md");
		vault.scene("Book/Other.md", "scn-1");
		expect(await next.recordRename("Book/Notes.md", "Book/Other.md")).toBe(0);
		expect(next.status("batch-a")).toBe("conflict");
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
	const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	await expect(engine.importBatch(batch)).rejects.toBeInstanceOf(IncompleteRollbackError);
	const logged = consoleError.mock.calls;
	consoleError.mockRestore();
	expect(logged).toEqual(outcome === "failure" ? [[expect.stringContaining("review file"), expect.objectContaining({ message: "offline" })]] : []);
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

it("still shows a scene's feedback when an empty ID is added beside its own", async () => {
	const { vault, store } = await setup();
	await store.create(input());
	vault.ids.set(SCENE, "");
	vault.secondary.set(SCENE, "scn-1");
	const blocks = () => store.blocksFor(SCENE, getSceneIdForFile(vault.app, vault.app.vault.getAbstractFileByPath(SCENE) as TFile));
	expect(blocks()).toEqual([block("batch-a")]);
	expect(store.hiddenScenes()).toEqual([]);
	// Without its own ID, the note is not known to be the scene.
	vault.secondary.delete(SCENE);
	expect(blocks()).toEqual([]);
	expect(store.hiddenScenes()).toMatchObject([{ reason: "id" }]);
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

describe("ExternalReviewStore when a scene's note can't be told for certain", () => {
	const TWO = "Book/Two.md";
	const pair = (): ExternalReviewInput => ({ ...input(), scenes: [...input().scenes, { path: TWO, sceneId: "scn-2", block: block("batch-a", "Second") }] });
	async function two() {
		const { vault, store } = await setup();
		vault.scene(TWO, "scn-2");
		await store.create(pair());
		// An empty id is a note Obsidian has read, without an id. No entry is a note it has not read.
		const setId = (path: string, id: string) => vault.ids.set(path, id);
		const shown = (path: string) => store.blocksFor(path, vault.ids.get(path)).length;
		// The same answers after a restart, from the files alone, and nothing written.
		const writes = vault.writes.length;
		const same = async () => {
			const next = await reload(vault.app);
			expect(next.hiddenScenes()).toEqual(store.hiddenScenes());
			expect(next.liveSceneCount("batch-a")).toBe(store.liveSceneCount("batch-a"));
			expect(vault.writes).toHaveLength(writes);
		};
		return { vault, store, setId, shown, same };
	}

	it.each([["changed", "scn-9"], ["removed", ""]])("names the scene whose id was %s, and shows its feedback again once the id is back", async (_name, id) => {
		const { vault, store, setId, shown, same } = await two();
		expect(store.hiddenScenes()).toEqual([]);
		setId(SCENE, id);
		expect(shown(SCENE)).toBe(0);
		expect(shown(TWO)).toBe(1);
		expect(store.hiddenScenes()).toEqual([{ path: SCENE, sceneId: "scn-1", reason: "id", notes: [] }]);
		expect(store.liveSceneCount("batch-a")).toBe(2);
		await same();
		vault.ids.set(SCENE, "scn-1");
		expect(shown(SCENE)).toBe(1);
		expect(store.hiddenScenes()).toEqual([]);
	});

	it("doesn't count a deleted or cut scene, and counts it again when it comes back", async () => {
		const { vault, store, shown, same } = await two();
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		expect(store.liveSceneCount("batch-a")).toBe(1);
		expect(store.hiddenScenes()).toEqual([]);
		vault.scene("Book/Cut/One.md", "scn-1");
		expect(store.liveSceneCount("batch-a")).toBe(1);
		await same();
		vault.scene(SCENE, "scn-1");
		expect(store.liveSceneCount("batch-a")).toBe(2);
		expect(shown(SCENE)).toBe(1);
		expect(store.liveSceneCount("missing")).toBeUndefined();
	});

	it("gives a new note in a deleted scene's place nothing, and says so", async () => {
		const { vault, store, shown, same } = await two();
		vault.remove(SCENE);
		vault.scene(SCENE, "scn-new");
		expect(shown(SCENE)).toBe(0);
		expect(store.hiddenScenes()).toMatchObject([{ path: SCENE, reason: "id" }]);
		await same();
	});

	it.each(["", "Backup/Two.md"])("never gives a deleted scene's feedback to another reviewed scene that was given its id, with the copy '%s' outside the book", async (copy) => {
		const { vault, store, setId, shown, same } = await two();
		if (copy) vault.scene(copy, "scn-2");
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		setId(TWO, "scn-1");
		expect(shown(TWO)).toBe(0);
		expect(store.hiddenScenes()).toEqual([{ path: TWO, sceneId: "scn-2", reason: "id", notes: [] }]);
		await same();
		setId(TWO, "scn-2");
		expect(shown(TWO)).toBe(1);
		expect(store.liveSceneCount("batch-a")).toBe(1);
	});

	it("never takes a copy in a folder the author left out of the manuscript for the scene", async () => {
		const { vault, setId } = await two();
		const target = { ...createManuscriptTarget("folder", "Book"), excludedFolders: ["Book/Backup"] };
		const store = new ExternalReviewStore(vault.app, () => "", () => ({ label: "Book", sourceFolder: "Book", structured: false, target }));
		await store.load();
		vault.scene("Book/Backup/Two.md", "scn-2");
		expect(store.hiddenScenes()).toEqual([]);
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		setId(TWO, "scn-1");
		expect(store.blocksFor(TWO, "scn-1")).toEqual([]);
		expect(store.hasBlockFor("batch-a", TWO, "scn-1")).toBe(false);
		expect(store.hiddenScenes()).toEqual([{ path: TWO, sceneId: "scn-2", reason: "id", notes: [] }]);
		setId(TWO, "scn-2");
		expect(store.blocksFor(TWO, "scn-2")).toHaveLength(1);
		expect(store.hiddenScenes()).toEqual([]);
	});

	it.each([false, true])("never settles conflicting moves on another reviewed scene that was given the id, itself moved twice: %s", async (isMoved) => {
		const { vault, store, setId } = await two();
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/X.md");
		await other.recordRename(SCENE, "Book/Y.md");
		const now = isMoved ? "Book/Z.md" : TWO;
		if (isMoved) {
			await store.recordRename(TWO, now);
			await other.recordRename(TWO, "Book/W.md");
		}
		for (const path of [SCENE, TWO]) { vault.remove(path); vault.ids.delete(path); }
		vault.scene(now, "scn-1");
		await store.load();
		expect(store.blocksFor(now, "scn-1")).toEqual([]);
		expect(store.status("batch-a")).toBe("conflict");
		setId(now, "scn-2");
		vault.scene("Book/X.md", "scn-1");
		expect(store.blocksFor(now, "scn-2")).toHaveLength(1);
		expect(store.blocksFor("Book/X.md", "scn-1")).toHaveLength(1);
	});

	it.each([
		["another review", "scn-2"], ["an archived review", "scn-2"], ["a review saved without its id", undefined],
	])("never gives a deleted scene's feedback to a scene of %s that was given its id", async (where, sceneId) => {
		const { vault, store } = await setup();
		vault.scene(TWO, sceneId ?? "");
		await store.create(input());
		await store.create({ batchId: "batch-b", importedAt: 11, bookFolder: "Book", scenes: [{ path: TWO, ...(sceneId ? { sceneId } : {}), block: block("batch-b") }] });
		if (where === "an archived review") await store.setArchived("batch-b", true);
		vault.remove(SCENE);
		vault.ids.set(TWO, "scn-1");
		for (const now of [store, await reload(vault.app)]) {
			expect(now.blocksFor(TWO, "scn-1").filter((text) => text.includes("batch-a"))).toEqual([]);
			expect(now.hasBlockFor("batch-a", TWO, "scn-1")).toBe(false);
			expect(now.liveSceneCount("batch-a")).toBe(0);
			expect(now.hiddenScenes()).toEqual(where === "another review" ? [{ path: TWO, sceneId: "scn-2", reason: "id", notes: [] }]
				// The other scene has no ID, so its feedback still shows and says nothing about this one.
				: where === "an archived review" ? [] : [{ path: SCENE, sceneId: "scn-1", reason: "missing", notes: [] }]);
		}
	});

	it("never gives a deleted scene's feedback to another reviewed scene that has its own id as well", async () => {
		const { vault, store, shown } = await two();
		vault.remove(SCENE);
		vault.ids.set(TWO, "scn-1");
		vault.secondary.set(TWO, "scn-2");
		expect(store.blocksFor(TWO, "scn-1")).toEqual([block("batch-a", "Second")]);
		expect(shown(TWO)).toBe(1);
	});

	describe.each([
		["the book's folder", createManuscriptTarget("folder", "Book"), "Book"], ["the folder above it", createManuscriptTarget("folder", ""), ""],
		["the entire vault", createManuscriptTarget("vault"), null],
	] as const)("with a copy in a folder left out of the manuscript, which is %s", (_name, target, sourceFolder) => {
		async function withCopy(path: string, id: string) {
			const { vault, setId } = await two();
			const scope = { label: "Book", sourceFolder, structured: false, target: { ...target, excludedFolders: ["Book/Backup"] } };
			const store = new ExternalReviewStore(vault.app, () => "", () => scope);
			await store.load();
			vault.scene(path, id);
			vault.remove(SCENE);
			vault.ids.delete(SCENE);
			return { vault, store, setId, scope };
		}

		it("never gives a deleted scene's feedback to another reviewed scene that was given its id", async () => {
			const { store, setId } = await withCopy("Book/Backup/Two.md", "scn-2");
			setId(TWO, "scn-1");
			expect(store.blocksFor(TWO, "scn-1")).toEqual([]);
			expect(store.hiddenScenes()).toEqual([{ path: TWO, sceneId: "scn-2", reason: "id", notes: [] }]);
		});

		it("doesn't count a deleted scene for its copy, and shows it no feedback", async () => {
			const { store } = await withCopy("Book/Backup/One.md", "scn-1");
			expect(store.liveSceneCount("batch-a")).toBe(1);
			expect(store.blocksFor("Book/Backup/One.md", "scn-1")).toEqual([]);
			expect(store.hiddenScenes()).toEqual([{ path: SCENE, sceneId: "scn-1", reason: "missing", notes: [] }]);
		});

		it("keeps a scene's feedback from a copy while the scene itself is in a folder left out", async () => {
			const { vault } = await two();
			vault.scene("Book/Copy.md", "scn-1");
			const excluded = { ...target, excludedFolders: [] as string[] };
			const store = new ExternalReviewStore(vault.app, () => "", () => ({ label: "Book", sourceFolder, structured: false, target: excluded }));
			await store.load();
			await store.recordRename(SCENE, "Book/Backup/One.md");
			vault.remove(SCENE);
			vault.ids.delete(SCENE);
			vault.scene("Book/Backup/One.md", "scn-1");
			for (const folders of [[], ["Book/Backup"]]) {
				excluded.excludedFolders = folders;
				expect(store.blocksFor("Book/Copy.md", "scn-1")).toEqual([]);
				expect(store.hasBlockFor("batch-a", "Book/Copy.md", "scn-1")).toBe(false);
			}
			// Once the scene itself is gone, the note left with its id is the scene.
			vault.remove("Book/Backup/One.md");
			expect(store.blocksFor("Book/Copy.md", "scn-1")).toHaveLength(1);
		});

		it("settles conflicting moves without counting a copy in the folder left out", async () => {
			const { vault, store, scope } = await withCopy("Book/Backup/One.md", "scn-1");
			const other = new ExternalReviewStore(vault.app, () => "", () => scope);
			await other.load();
			await store.recordRename(SCENE, "Book/X.md");
			await other.recordRename(SCENE, "Book/Y.md");
			vault.scene("Book/X.md", "scn-1");
			await store.load();
			expect(store.status("batch-a")).toBe("ready");
			expect(store.blocksFor("Book/X.md", "scn-1")).toHaveLength(1);
			vault.scene("Book/Y.md", "scn-1");
			expect(store.status("batch-a")).toBe("conflict");
			expect(store.disputes()).toEqual([["Book/X.md", "Book/Y.md"]]);
		});

		it("still counts a copy left out of the manuscript at a place a device recorded", async () => {
			const { vault, store, scope } = await withCopy("Book/Backup/One.md", "scn-1");
			const other = new ExternalReviewStore(vault.app, () => "", () => scope);
			await other.load();
			await store.recordRename(SCENE, "Book/X.md");
			await other.recordRename(SCENE, "Book/Backup/One.md");
			vault.scene("Book/X.md", "scn-1");
			await store.load();
			expect(store.status("batch-a")).toBe("conflict");
		});

		it("still finds a scene that moved while nobody saw it", async () => {
			const { vault, store, scope } = await withCopy("Book/Backup/One.md", "scn-1");
			vault.scene("Book/Moved.md", "scn-1");
			expect(store.blocksFor("Book/Moved.md", "scn-1")).toHaveLength(1);
			expect(store.hiddenScenes()).toEqual([]);
			// Leaving out the whole book says nothing about which of its notes are scenes.
			vault.remove("Book/Backup/One.md");
			scope.target.excludedFolders = ["Book"];
			if (sourceFolder !== "Book") expect(store.blocksFor("Book/Moved.md", "scn-1")).toHaveLength(1);
		});
	});

	it.each(["the same review", "another review", "an archived review"])("keeps conflicting moves locked when the only note with the id is a scene of %s", async (where) => {
		const vault = makeVault();
		vault.scene(SCENE, "scn-1");
		vault.scene(TWO, "scn-2");
		const store = await reload(vault.app);
		if (where === "the same review") await store.create(pair());
		else {
			await store.create(input());
			await store.create({ batchId: "batch-b", importedAt: 11, bookFolder: "Book", scenes: [{ path: TWO, sceneId: "scn-2", block: block("batch-b") }] });
			if (where === "an archived review") await store.setArchived("batch-b", true);
		}
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/X.md");
		await other.recordRename(SCENE, "Book/Y.md");
		// A copy of the second scene is still in the book.
		vault.scene("Book/Backup/Two.md", "scn-2");
		vault.remove(SCENE);
		vault.ids.set(TWO, "scn-1");
		await store.load();
		expect(store.status("batch-a")).toBe("conflict");
		expect(store.blocksFor(TWO, "scn-1").filter((text) => text.includes("batch-a"))).toEqual([]);
	});

	it.each(["the same review", "another review"])("never settles conflicting moves on a scene of %s that moved to one of the places and was given the id", async (where) => {
		const vault = makeVault();
		vault.scene(SCENE, "scn-1");
		vault.scene(TWO, "scn-2");
		const store = await reload(vault.app);
		if (where === "the same review") await store.create(pair());
		else {
			await store.create(input());
			await store.create({ batchId: "batch-b", importedAt: 11, bookFolder: "Book", scenes: [{ path: TWO, sceneId: "scn-2", block: block("batch-b") }] });
		}
		const other = await reload(vault.app);
		await store.recordRename(SCENE, "Book/X.md");
		await other.recordRename(SCENE, "Book/Y.md");
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		await store.load();
		await store.recordRename(TWO, "Book/X.md");
		vault.remove(TWO);
		vault.ids.delete(TWO);
		vault.scene("Book/X.md", "scn-1");
		const served = (path: string) => store.blocksFor(path, "scn-1").filter((text) => text.includes("batch-a"));
		expect(store.status("batch-a")).toBe("conflict");
		expect(served("Book/X.md")).toEqual([]);
		// A rename of that note doesn't settle it either.
		vault.remove("Book/X.md");
		vault.scene("Book/Z.md", "scn-1");
		await store.recordRename("Book/X.md", "Book/Z.md").catch(() => 0);
		for (const now of [store, await reload(vault.app)]) {
			expect(now.status("batch-a")).toBe("conflict");
			expect(now.blocksFor("Book/Z.md", "scn-1").filter((text) => text.includes("batch-a"))).toEqual([]);
		}
	});

	it.each([[undefined, undefined], [undefined, "scn-2"]])("says that two scenes share a place, their ids %s and %s, until the review is archived", async (firstId, secondId) => {
		const vault = makeVault();
		vault.scene(SCENE);
		vault.scene(TWO);
		vault.ids.set(SCENE, "");
		vault.ids.set(TWO, secondId ?? "");
		const store = await reload(vault.app);
		await store.create({ batchId: "batch-a", importedAt: 10, bookFolder: "Book", scenes: [
			{ path: SCENE, ...(firstId ? { sceneId: firstId } : {}), block: block("batch-a", "First") },
			{ path: TWO, ...(secondId ? { sceneId: secondId } : {}), block: block("batch-a", "Second") },
		] });
		expect(store.hiddenScenes()).toEqual([]);
		for (const path of [SCENE, TWO]) { vault.remove(path); vault.ids.delete(path); }
		vault.scene(SCENE);
		vault.ids.set(SCENE, secondId ?? "");
		await store.recordRename(TWO, SCENE);
		expect(store.blocksFor(SCENE, secondId)).toEqual([]);
		expect(store.hiddenScenes()).toMatchObject([{ path: SCENE, reason: "place" }, { path: SCENE, reason: "place" }]);
		expect(store.liveSceneCount("batch-a")).toBe(2);
		expect(store.canArchiveInScope("batch-a", { sourceFolder: "Book" })).toBe(true);
		await store.setArchived("batch-a", true);
		expect(store.hiddenScenes()).toEqual([]);
	});

	it("says nothing when the scenes that share a place belong to two reviews, which both still show", async () => {
		const vault = makeVault();
		vault.scene(SCENE);
		vault.scene(TWO);
		vault.ids.set(TWO, "");
		const store = await reload(vault.app);
		await store.create(withoutId());
		await store.create({ batchId: "batch-b", importedAt: 11, bookFolder: "Book", scenes: [{ path: TWO, block: block("batch-b") }] });
		for (const path of [SCENE, TWO]) { vault.remove(path); vault.ids.delete(path); }
		vault.scene(SCENE);
		vault.ids.set(SCENE, "");
		await store.recordRename(TWO, SCENE);
		expect(store.blocksFor(SCENE)).toHaveLength(2);
		expect(store.hiddenScenes()).toEqual([]);
	});

	it("still follows two scenes that swapped places while nobody saw it", async () => {
		const { store, setId, shown } = await two();
		setId(SCENE, "scn-2");
		setId(TWO, "scn-1");
		expect([shown(SCENE), shown(TWO)]).toEqual([1, 1]);
		expect(store.hiddenScenes()).toEqual([]);
	});

	it("stops serving an open suggestion's note once another note takes the same id", async () => {
		const { vault, store } = await two();
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		vault.scene("Book/Moved.md", "scn-1");
		vault.scene("Book/Other.md", "scn-7");
		// The session was opened here. Accept asks hasBlockFor again.
		expect(store.hasBlockFor("batch-a", "Book/Moved.md", "scn-1")).toBe(true);
		vault.ids.set("Book/Other.md", "scn-1");
		expect(store.hasBlockFor("batch-a", "Book/Moved.md", "scn-1")).toBe(false);
	});

	it("names the notes when several have a missing scene's id", async () => {
		const { vault, store } = await two();
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		vault.scene("Book/B.md", "scn-1");
		vault.scene("Book/A.md", "scn-1");
		expect(store.hiddenScenes()).toEqual([{ path: SCENE, sceneId: "scn-1", reason: "copies", notes: ["Book/A.md", "Book/B.md"] }]);
		vault.remove("Book/B.md");
		expect(store.hiddenScenes()).toEqual([]);
	});

	it("shows feedback of a scene renamed while its review could not be read", async () => {
		const { vault, store } = await two();
		vault.unreadable.add(reviewFile());
		await store.load();
		expect(store.liveSceneCount("batch-a")).toBeUndefined();
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		vault.scene("Book/Renamed.md", "scn-1");
		await store.recordRename(SCENE, "Book/Renamed.md");
		vault.unreadable.clear();
		await store.load();
		expect(store.blocksFor("Book/Renamed.md", "scn-1")).toHaveLength(1);
		expect(store.hiddenScenes()).toEqual([]);
	});

	it("says where a scene without an id, or a scene now outside the book, was expected", async () => {
		const plain = await setup();
		await plain.store.create(withoutId());
		plain.vault.remove(SCENE);
		expect(plain.store.hiddenScenes()).toEqual([{ path: SCENE, sceneId: undefined, reason: "missing", notes: [] }]);
		expect(plain.store.liveSceneCount("batch-a")).toBe(0);
		plain.vault.scene(SCENE);
		expect(plain.store.hiddenScenes()).toEqual([]);

		const { vault, store } = await two();
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		vault.scene("Elsewhere/One.md", "scn-1");
		expect(store.hiddenScenes()).toEqual([{ path: SCENE, sceneId: "scn-1", reason: "missing", notes: [] }]);
		expect(store.liveSceneCount("batch-a")).toBe(1);
	});

	it("takes a reviewed scene renamed onto a deleted one's place for itself, not the deleted one", async () => {
		const { vault, store } = await two();
		for (const path of [SCENE, TWO]) { vault.remove(path); vault.ids.delete(path); }
		vault.scene(SCENE, "scn-2");
		expect(store.hiddenScenes()).toMatchObject([{ path: SCENE, sceneId: "scn-1", reason: "id" }]);
		await store.recordRename(TWO, SCENE);
		expect(store.hiddenScenes()).toEqual([]);
		expect(store.liveSceneCount("batch-a")).toBe(1);
		expect(store.blocksFor(SCENE, "scn-2")).toHaveLength(1);
	});

	it("says nothing and counts every scene until Obsidian has read the book's notes", async () => {
		const { vault, store } = await two();
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		vault.put("Book/New.md", "Not read yet.");
		expect(store.hiddenScenes()).toEqual([]);
		expect(store.liveSceneCount("batch-a")).toBe(2);
	});

	it("isn't held up by an empty note, which Obsidian never reads", async () => {
		const { vault, store, setId } = await two();
		vault.put("Book/Untitled.md", "");
		setId(SCENE, "scn-9");
		expect(store.hiddenScenes()).toMatchObject([{ path: SCENE, reason: "id" }]);
		vault.remove(SCENE);
		vault.ids.delete(SCENE);
		expect(store.hiddenScenes()).toEqual([]);
		expect(store.liveSceneCount("batch-a")).toBe(1);
	});

	it("says nothing about archived reviews and reads no scene's text", async () => {
		const { vault, store, setId } = await two();
		setId(SCENE, "scn-9");
		vault.unreadable.add(SCENE).add(TWO);
		expect((await reload(vault.app)).hiddenScenes()).toHaveLength(1);
		expect(store.isReviewedPlace(SCENE)).toBe(true);
		await store.setArchived("batch-a", true);
		expect(store.hiddenScenes()).toEqual([]);
		expect(store.isReviewedPlace(SCENE)).toBe(false);
	});
});

it("does not hold a separate review open for decisions in a scene that is gone", () => {
	const pass = { batchId: "batch-a", separateReview: true, status: "completed", totalSuggestions: 3 };
	const decided = { accepted: 1, rejected: 0, rewritten: 0, deferred: 1 };
	expect(isBatchFinished(pass, decided)).toBe(true);
	expect(isBatchFinished({ ...pass, status: "in_progress" }, decided)).toBe(false);
	expect(isBatchFinished({ ...pass, separateReview: false }, decided)).toBe(false);
});

describe("a guided pass over a separate review", () => {
	const ID = "external-batch-abc-01234567", TWO = "Book/Two.md", CUT = "Book/Cut/One.md";
	const edit = (text: string) => createReviewBlock(`BatchId: ${ID}\nImportedBy: Editorialist\nReviewer: Editor\n\n=== EDIT ===\nOriginal: ${text}\nRevised: Changed.`);

	async function pass(sceneIds: [string?, string?] = ["scn-1", "scn-2"]) {
		const vault = makeVault();
		Object.assign(vault.app.vault, { cachedRead: (file: TFile) => vault.app.vault.read(file), configDir: ".obsidian" });
		const put = (path: string, text: string, id = "") => {
			vault.put(path, text);
			(vault.app.vault.getAbstractFileByPath(path) as TFile).extension = "md";
			vault.ids.set(path, id);
		};
		const remove = (path: string) => { vault.remove(path); vault.ids.delete(path); };
		put(SCENE, "Alpha rain fell.", sceneIds[0]);
		put(TWO, "Beta sun rose.", sceneIds[1]);
		const store = await reload(vault.app);
		await store.create({ batchId: ID, importedAt: 10, bookFolder: "Book", scenes: [
			{ path: SCENE, ...(sceneIds[0] ? { sceneId: sceneIds[0] } : {}), block: edit("Alpha rain fell.") },
			{ path: TWO, ...(sceneIds[1] ? { sceneId: sceneIds[1] } : {}), block: edit("Beta sun rose.") },
		] });
		const engine = new ReviewEngine(new SuggestionParser(new ContributorDirectory()), new MatchEngine());
		engine.externalBlocks = (path) => store.blocksFor(path, registry.getSceneIdForNotePath(path));
		const registry = new ReviewRegistryService(vault.app, engine, new ContributorDirectory(), async () => {}, () => null);
		registry.setBookFolderOverride("Book");
		registry.hasReviewFiles = (id) => store.hasReviewFiles(id);
		registry.liveSceneCount = (id) => store.liveSceneCount(id);
		registry.hasSceneLeft = (id) => store.hasSceneLeft(id);
		registry.isArchivedReview = (id) => store.status(id) === "ready" ? false : undefined;
		await registry.syncSceneInventory();
		const reviews = new ReviewStore(), opened: string[] = [], notify = vi.fn();
		const isScene = (path: string) => {
			const file = vault.app.vault.getAbstractFileByPath(path);
			return file instanceof TFile && !isCutNote(vault.app, file, "");
		};
		const workflow = new ReviewWorkflowService(reviews, registry, {
			noteExists: isScene, isReviewTargetPath: (path) => isScene(path) && isPathInFolderScope(path, "Book"), notify,
			clearReviewSelection: async () => {}, enterCompletedSweepAudit: async () => {}, recordCompletedSceneRevision: async () => null,
			openNoteForReview: async (path) => { opened.push(path); },
		});
		const rename = async (from: string, to: string) => {
			const text = vault.texts.get(from)!, id = vault.ids.get(from);
			remove(from);
			put(to, text, id);
			await store.recordRename(from, to);
			await registry.renameNotePath(from, to);
			reviews.renameNotePath(from, to);
		};
		const session = (path: string) => registry.applyPersistedReviewState(engine.buildSession(path, vault.texts.get(path)!, null));
		const reject = async (path: string) => {
			for (const suggestion of session(path).suggestions) await registry.persistReviewDecision(path, suggestion, "rejected", { sessionId: ID });
			await registry.syncSceneInventory();
		};
		const status = async () => { await registry.syncSceneInventory(); return registry.getSweepRegistryEntry(ID)?.status; };
		return { vault, store, registry, workflow, reviews, opened, notify, rename, remove, reject, status, session };
	}

	it.each([["moved to Cut", "scn-1"], ["given the class Cut", "scn-1"], ["given the class Cut", undefined]])("goes on, finishes and reopens after an undecided scene is %s, its id %s", async (how, id) => {
		const { vault, registry, workflow, reviews, opened, notify, rename, reject, status, session } = await pass([id, "scn-2"]);
		await workflow.startGuidedSweep(ID, 10, [SCENE, TWO]);
		const cut = async (isCut: boolean) => {
			if (how === "moved to Cut") await rename(isCut ? SCENE : CUT, isCut ? CUT : SCENE);
			else if (isCut) vault.classes.set(SCENE, "Cut"); else vault.classes.delete(SCENE);
		};
		await cut(true);
		await workflow.advanceGuidedSweep();
		expect(opened).toEqual([SCENE, TWO]);
		await reject(TWO);
		await workflow.finishGuidedSweep();
		expect(notify.mock.calls).toEqual([["Pass complete."]]);
		expect(await status()).toBe("completed");

		reviews.setGuidedSweep(null);
		await workflow.openExistingSweep(registry.getSweepRegistryEntry(ID)!);
		expect(opened).toEqual([SCENE, TWO, TWO]);

		await cut(false);
		expect(await status()).toBe("in_progress");
		expect(session(SCENE).suggestions).toMatchObject([{ status: "pending" }]);
	});

	it.each([["Book", "scn-9"], ["Book", ""], ["Other", "scn-9"]])("keeps a pass open while a scene that came back is undecided (%s, %j)", async (book, id) => {
		const { vault, registry, remove, reject, status } = await pass();
		remove(TWO);
		await status();
		await reject(SCENE);
		await status();
		remove(SCENE);
		vault.put(TWO, "Beta sun rose.");
		(vault.app.vault.getAbstractFileByPath(TWO) as TFile).extension = "md";
		vault.ids.set(TWO, id);
		registry.setBookFolderOverride(book);
		for (let scan = 0; scan < 3; scan++) expect(await status()).toBe("in_progress");
	});

	it.each([true, false])("finishes a recovered pass without a scene that was moved out of its book, deleted there %s", async (isDeleted) => {
		const { registry, workflow, notify, rename, remove, reject, status, session } = await pass();
		await rename(SCENE, "Other/One.md");
		if (isDeleted) remove("Other/One.md");
		Object.assign(registry, { sweepRegistry: {}, sceneReviewIndex: {} });
		await registry.syncSceneInventory();
		await reject(TWO);
		expect(await status()).toBe("completed");
		await workflow.openExistingSweep(registry.getSweepRegistryEntry(ID)!);
		await workflow.finishGuidedSweep();
		expect(notify.mock.calls).toEqual([["Pass complete."]]);
		expect(await status()).toBe("completed");
		if (isDeleted) return;
		// Back in the book, it can be decided again.
		await rename("Other/One.md", SCENE);
		expect(await status()).toBe("in_progress");
		expect(session(SCENE).suggestions).toMatchObject([{ status: "pending" }]);
	});

	it("keeps decisions made before, during and after an empty ID beside the scene's own", async () => {
		const { vault, registry, session } = await pass();
		vault.ids.set(SCENE, undefined as unknown as string);
		vault.secondary.set(SCENE, "scn-1");
		const decide = (status: "rejected" | "deferred") => registry.persistReviewDecision(SCENE, session(SCENE).suggestions[0]!, status, { sessionId: ID });
		const shown = () => session(SCENE).suggestions.map(({ status }) => status);
		await decide("rejected");
		vault.ids.set(SCENE, "");
		expect(shown()).toEqual(["rejected"]);
		await decide("deferred");
		expect(shown()).toEqual(["deferred"]);
		vault.ids.set(SCENE, undefined as unknown as string);
		expect(shown()).toEqual(["deferred"]);
		// Decided beside the empty ID, it also stays when the author fills that ID in.
		vault.ids.set(SCENE, "");
		await decide("rejected");
		vault.ids.set(SCENE, "scn-9");
		expect(shown()).toEqual(["rejected"]);
	});

	it.each([true, false])("keeps a decision made beside an empty ID after a rename outside Obsidian, decided before too %s", async (isDecidedBefore) => {
		const { vault, store, registry, remove, session } = await pass();
		const decide = (status: "rejected" | "deferred") => registry.persistReviewDecision(SCENE, session(SCENE).suggestions[0]!, status, { sessionId: ID });
		const setIds = (path: string, id?: string) => { vault.ids.set(path, id as string); vault.secondary.set(path, "scn-1"); };
		setIds(SCENE);
		if (isDecidedBefore) await decide("deferred");
		setIds(SCENE, "");
		await decide("rejected");
		const text = vault.texts.get(SCENE)!, moved = "Book/Moved.md";
		remove(SCENE);
		vault.secondary.delete(SCENE);
		vault.put(moved, text);
		(vault.app.vault.getAbstractFileByPath(moved) as TFile).extension = "md";
		setIds(moved, "");
		await store.load();
		registry.load(structuredClone(registry.buildPluginData([])));
		const shown = () => session(moved).suggestions.map(({ status }) => status);
		expect(shown()).toEqual(["rejected"]);
		setIds(moved);
		expect(shown()).toEqual(["rejected"]);
		// The decision is saved twice, and counts once.
		const saved = Object.values(registry.buildPluginData([]).reviewDecisionIndex);
		expect(saved).toHaveLength(2);
		expect(saved.filter(({ isCopy }) => !isCopy)).toHaveLength(1);
	});

	it("keeps a pass complete when every suggestion was decided and both scenes get another ID", async () => {
		const { vault, reject, status } = await pass();
		await reject(SCENE);
		await reject(TWO);
		expect(await status()).toBe("completed");
		vault.ids.set(SCENE, "scn-8");
		vault.ids.set(TWO, "scn-9");
		for (let scan = 0; scan < 3; scan++) expect(await status()).toBe("completed");
	});

	it("retires a cut scene outside the open manuscript without reading it", async () => {
		const { vault, registry, status, reject } = await pass([undefined, undefined]);
		await reject(TWO);
		vault.scene("Other/One.md", "scn-7");
		registry.setBookFolderOverride("Other");
		vault.put(SCENE, "Something else.");
		vault.classes.set(SCENE, "Cut");
		const read = vi.spyOn(vault.app.vault, "cachedRead");
		expect(await status()).toBe("completed");
		expect(registry.getSceneReviewRecords().find(({ notePath }) => notePath === SCENE)).toMatchObject({ status: "cleaned", batchCount: 0 });
		expect(read.mock.calls.map(([file]) => file.path)).not.toContain(SCENE);
	});

	it.each([true, false])("drops a cut scene from a separate pass and keeps the feedback written in its note, unread, its counts by pass: %s", async (isByPass) => {
		const { vault, registry, status, reject } = await pass();
		vault.put(SCENE, `Alpha rain fell.\n\n${edit("Alpha rain fell.").replace(ID, "embedded")}`);
		await registry.syncSceneInventory();
		await reject(TWO);
		const record = () => registry.getSceneReviewRecords().find(({ notePath }) => notePath === SCENE)!;
		expect(record()).toMatchObject({ batchCount: 2, pendingCount: 2 });
		if (!isByPass) delete record().batchTallies;
		vault.classes.set(SCENE, "Cut");
		const read = vi.spyOn(vault.app.vault, "cachedRead");
		expect(await status()).toBe(isByPass ? "completed" : "in_progress");
		expect(record()).toMatchObject(isByPass ? { batchIds: ["embedded"], batchCount: 1, pendingCount: 1, status: "in_progress" } : { batchCount: 2, pendingCount: 2 });
		expect(read.mock.calls.map(([file]) => file.path)).not.toContain(SCENE);
		// Back in the manuscript, both count again.
		vault.classes.delete(SCENE);
		expect(await status()).toBe("in_progress");
		expect(record()).toMatchObject({ batchCount: 2, pendingCount: 2 });
	});

	it.each(["one", "all"])("does not reset %s when a review's folder went away a moment ago", async (mode) => {
		const { vault, store, registry, reject } = await pass();
		await reject(SCENE);
		registry.isReviewFolderMissing = (id) => store.isFolderMissing(id);
		registry.readReviewFiles = () => store.reread();
		const before = structuredClone(registry.buildPluginData([]));
		vault.remove(`${ROOT}/${ID}`);
		await expect(mode === "one" ? registry.resetBatchHistory(ID) : registry.resetAllRevisionHistory([])).rejects.toThrow(/sync/);
		expect(registry.buildPluginData([])).toEqual(before);
	});

	it.each([["one", "removes"], ["all", "removes"], ["one", "changes"], ["all", "changes"], ["one", "damages"], ["all", "damages"], ["one", "changes at the last moment"], ["all", "changes at the last moment"]])("does not reset %s when sync %s a review while the files are read", async (mode, how) => {
		const { vault, store, registry, reject } = await pass();
		await store.create({ ...withoutId("zz-later"), importedAt: 20 });
		await reject(SCENE);
		registry.isReviewFolderMissing = (id) => store.isFolderMissing(id);
		registry.readReviewFiles = () => store.reread();
		const before = structuredClone(registry.buildPluginData([])), read = vault.app.vault.read.bind(vault.app.vault);
		const reset = () => mode === "one" ? registry.resetBatchHistory(ID) : registry.resetAllRevisionHistory([]);
		const text = vault.texts.get(reviewFile(ID))!;
		let checks = 0;
		vault.app.vault.read = async (file) => {
			// Reviews are read by name, so the first one was read already.
			if (file.path === reviewFile("zz-later") && (how !== "changes at the last moment" || ++checks === 2)) {
				if (how === "removes") vault.remove(`${ROOT}/${ID}`);
				// Damage can keep the size and the time. Obsidian reports no change then.
				else if (how === "damages") vault.texts.set(reviewFile(ID), text.replace(/Alpha/g, "Alphz"));
				else vault.put(reviewFile(ID), text + " ");
			}
			return read(file);
		};
		await expect(reset()).rejects.toThrow(/sync/);
		expect(registry.buildPluginData([])).toEqual(before);
		// Once the files are at rest again, it works.
		vault.app.vault.read = read;
		vault.put(reviewFile(ID), text);
		await reset();
		expect(registry.buildPluginData([]).reviewDecisionIndex).toEqual({});
		expect(vault.listeners.size).toBe(0);
	});

	it.each([["without an ID", undefined], ["with a copy outside the book", "scn-1"]])("stays complete after a deleted scene %s", async (_kind, id) => {
		const { vault, store, workflow, notify, remove, reject, status } = await pass([id, "scn-2"]);
		await workflow.startGuidedSweep(ID, 10, [SCENE, TWO]);
		if (id) vault.scene("Backup/One.md", id);
		remove(SCENE);
		await workflow.advanceGuidedSweep();
		await reject(TWO);
		await workflow.finishGuidedSweep();
		expect(notify).toHaveBeenCalledWith("Pass complete.");
		expect(await status()).toBe("completed");
		expect(store.hiddenScenes()).toMatchObject([{ path: SCENE, reason: "missing" }]);
		// The note comes back undecided.
		vault.put(SCENE, "Alpha rain fell.");
		vault.ids.set(SCENE, id ?? "");
		expect(await status()).toBe("in_progress");
	});
});
