import { describe, expect, it, vi } from "vitest";
import { normalizePath, TFile, TFolder, type App } from "obsidian";
import {
	MARKER_TASK_SOURCE_LABEL,
	MarkerTasks,
	markerTaskStorePath,
	PRIVATE_TASKS_FOLDER,
} from "../src/services/MarkerTasks";

interface SceneFixture {
	path: string;
	frontmatter?: Record<string, unknown>;
	content?: string;
}

interface BookFixture {
	id: string;
	title: string;
	sourceFolder: string;
}

function makeFile(path: string): TFile {
	const normalized = normalizePath(path);
	const file = new TFile();
	file.path = normalized;
	const name = normalized.split("/").pop() ?? normalized;
	const dot = name.lastIndexOf(".");
	file.basename = dot > 0 ? name.slice(0, dot) : name;
	file.extension = dot > 0 ? name.slice(dot + 1) : "";
	return file;
}

function makeFolder(path: string): TFolder {
	const folder = new TFolder();
	folder.path = normalizePath(path);
	folder.name = folder.path.split("/").pop() ?? folder.path;
	return folder;
}

function createVaultHarness(options: {
	activeBook: BookFixture | null;
	scenes: SceneFixture[];
}) {
	let activeBook = options.activeBook;
	const files = new Map<string, TFile>();
	const contents = new Map<string, string>();
	const folders = new Set<string>();
	const frontmatterByPath = new Map<string, Record<string, unknown>>();
	const writtenPaths: string[] = [];

	const addParentFolders = (filePath: string): void => {
		const parts = normalizePath(filePath).split("/").slice(0, -1);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			folders.add(current);
		}
	};

	for (const scene of options.scenes) {
		const normalized = normalizePath(scene.path);
		const file = makeFile(normalized);
		files.set(normalized, file);
		contents.set(normalized, scene.content ?? "Scene prose");
		addParentFolders(normalized);
		if (scene.frontmatter) {
			frontmatterByPath.set(normalized, { ...scene.frontmatter });
		}
	}

	const openFile = vi.fn(async (_file: TFile) => undefined);
	const processFrontMatter = vi.fn(async () => undefined);
	const adapterRead = vi.fn(async () => {
		throw new Error("adapter.read should not be used for private tasks");
	});
	const adapterWrite = vi.fn(async () => {
		throw new Error("adapter.write should not be used for private tasks");
	});

	const app = {
		vault: {
			configDir: ".obsidian",
			adapter: {
				exists: vi.fn(async () => false),
				read: adapterRead,
				write: adapterWrite,
			},
			getAbstractFileByPath: (path: string) => {
				const normalized = normalizePath(path);
				const file = files.get(normalized);
				if (file) return file;
				if (folders.has(normalized)) return makeFolder(normalized);
				return null;
			},
			getMarkdownFiles: () =>
				[...files.values()].filter((file) => file.extension === "md"),
			createFolder: vi.fn(async (path: string) => {
				const normalized = normalizePath(path);
				folders.add(normalized);
				return makeFolder(normalized);
			}),
			create: vi.fn(async (path: string, data: string) => {
				const normalized = normalizePath(path);
				const file = makeFile(normalized);
				files.set(normalized, file);
				contents.set(normalized, data);
				writtenPaths.push(normalized);
				addParentFolders(normalized);
				return file;
			}),
			read: vi.fn(async (file: TFile) => {
				const value = contents.get(file.path);
				if (value === undefined) throw new Error("Missing file");
				return value;
			}),
			process: vi.fn(async (file: TFile, fn: (data: string) => string) => {
				const current = contents.get(file.path) ?? "";
				const next = fn(current);
				if (next !== current) {
					contents.set(file.path, next);
					writtenPaths.push(file.path);
				}
				return next;
			}),
		},
		metadataCache: {
			getFileCache: (file: TFile) => {
				const frontmatter = frontmatterByPath.get(file.path);
				return frontmatter ? { frontmatter } : null;
			},
		},
		fileManager: {
			processFrontMatter,
		},
		workspace: {
			getLeaf: () => ({ openFile }),
		},
		plugins: {
			getPlugin: (id: string) => {
				if (id !== "radial-timeline") return null;
				return {
					getActiveBook: () => activeBook,
				};
			},
		},
	} as unknown as App;

	return {
		app,
		files,
		contents,
		folders,
		frontmatterByPath,
		writtenPaths,
		openFile,
		processFrontMatter,
		adapterRead,
		adapterWrite,
		setActiveBook(next: BookFixture | null) {
			activeBook = next;
		},
	};
}

describe("MarkerTasks", () => {
	it("stores private tasks under Editorialist/Private tasks via Vault APIs without writing scenes or quotes", async () => {
		const harness = createVaultHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [
				{
					path: "Books/Book One/05 Kitchen Talk.md",
					frontmatter: { Class: "Scene", id: "scn_11223344", "Pending Edits": "Tighten opening" },
					content: "Secret manuscript prose that must never be copied.",
				},
			],
		});
		const service = new MarkerTasks(harness.app);

		// Extra runtime fields (like quotes or scene paths) must be ignored.
		const noisyInput = {
			bookFolder: "Books/Book One",
			sceneId: "scn_11223344",
			markerId: "mk_alpha",
			text: "  Clarify why Mara\nhesitates at the door  ",
			quote: "Secret manuscript prose",
			scenePath: "Books/Book One/05 Kitchen Talk.md",
		};
		await service.create(noisyInput);

		const storePath = markerTaskStorePath("b1");
		expect(storePath.startsWith(`${PRIVATE_TASKS_FOLDER}/`)).toBe(true);
		expect(storePath).not.toContain("Book One");
		expect(harness.writtenPaths).toEqual([storePath]);
		expect(harness.processFrontMatter).not.toHaveBeenCalled();
		expect(harness.adapterWrite).not.toHaveBeenCalled();
		expect(harness.contents.get("Books/Book One/05 Kitchen Talk.md")).toBe(
			"Secret manuscript prose that must never be copied.",
		);

		const rawStored = harness.contents.get(storePath) ?? "";
		expect(rawStored).toContain("Clarify why Mara hesitates at the door");
		expect(rawStored).not.toContain("Secret manuscript prose");
		expect(rawStored).not.toContain("05 Kitchen Talk.md");

		const lookedUp = await service.lookup({ bookFolder: "Books/Book One", markerId: "mk_alpha" });
		expect(lookedUp).toMatchObject({
			bookFolder: "Books/Book One",
			sceneId: "scn_11223344",
			markerId: "mk_alpha",
			text: "Clarify why Mara hesitates at the door",
			sourceLabel: MARKER_TASK_SOURCE_LABEL,
			status: "open",
			completedAt: null,
		});
		harness.setActiveBook({ id: "b1", title: "Book One", sourceFolder: "Renamed" });
		expect(await service.lookup({ bookFolder: "Renamed", markerId: "mk_alpha" })).toMatchObject({
			bookFolder: "Renamed", text: "Clarify why Mara hesitates at the door",
		});
		harness.setActiveBook({ id: "b1", title: "Book One", sourceFolder: "Books/Book One" });
		const conflict = JSON.parse(rawStored) as { tasks: unknown[] };
		conflict.tasks.push(conflict.tasks[0]);
		const damaged = JSON.stringify(conflict);
		harness.contents.set(storePath, damaged);
		await expect(service.complete({ bookFolder: "Books/Book One", markerId: "mk_alpha" })).rejects.toThrow(/conflicting/);
		expect(harness.contents.get(storePath)).toBe(damaged);
	});

	it("is idempotent by marker + book across repeated, trailing-slash, concurrent, and post-completion creates", async () => {
		const harness = createVaultHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [
				{
					path: "Books/Book One/01 Arrival.md",
					frontmatter: { Class: "Scene", id: "scn_aabbccdd" },
				},
			],
		});
		const service = new MarkerTasks(harness.app);
		const onChange = vi.fn();
		service.onChange(onChange);

		await Promise.all([
			service.create({
				bookFolder: "Books/Book One",
				sceneId: "scn_aabbccdd",
				markerId: "mk_1",
				text: "First task wording",
			}),
			service.create({
				bookFolder: "Books/Book One/",
				sceneId: "scn_aabbccdd",
				markerId: "mk_1",
				text: "Duplicate wording should not replace or duplicate",
			}),
		]);

		let tasks = await service.listForBook("Books/Book One", { includeCompleted: true });
		expect(tasks).toHaveLength(1);
		expect(tasks[0]?.text).toBe("First task wording");
		expect(onChange).toHaveBeenCalledTimes(1);

		await service.complete({ bookFolder: "Books/Book One", markerId: "mk_1" });
		await service.create({
			bookFolder: "Books/Book One",
			sceneId: "scn_aabbccdd",
			markerId: "mk_1",
			text: "Retry after completion",
		});

		tasks = await service.listForBook("Books/Book One", { includeCompleted: true });
		expect(tasks).toHaveLength(1);
		expect(tasks[0]?.status).toBe("completed");
		expect(tasks[0]?.text).toBe("First task wording");
	});

	it("scopes tasks by active book and lets different books hold the same markerId separately", async () => {
		const harness = createVaultHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [
				{
					path: "Books/Book One/01 Opening.md",
					frontmatter: { Class: "Scene", id: "scn_11111111" },
				},
				{
					path: "Books/Book Two/01 Sequel.md",
					frontmatter: { Class: "Scene", id: "scn_22222222" },
				},
			],
		});
		const service = new MarkerTasks(harness.app);

		await expect(
			service.create({
				bookFolder: "Books/Book Two",
				sceneId: "scn_22222222",
				markerId: "mk_shared",
				text: "Wrong active book",
			}),
		).rejects.toThrow("Select the same active book");

		await service.create({
			bookFolder: "Books/Book One",
			sceneId: "scn_11111111",
			markerId: "mk_shared",
			text: "Book One task",
		});

		harness.setActiveBook({ id: "b2", title: "Book Two", sourceFolder: "Books/Book Two" });
		expect(await service.listForActiveBook()).toEqual([]);

		await service.create({
			bookFolder: "Books/Book Two",
			sceneId: "scn_22222222",
			markerId: "mk_shared",
			text: "Book Two task",
		});

		const activeTwo = await service.listForActiveBook();
		expect(activeTwo).toHaveLength(1);
		expect(activeTwo[0]?.text).toBe("Book Two task");
		expect(activeTwo[0]?.sceneTitle).toBe("01 Sequel");

		harness.setActiveBook(null);
		expect(await service.listForActiveBook()).toEqual([]);
	});

	it("validates scene identity strictly against unique Class: Scene notes in the active book", async () => {
		const harness = createVaultHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [
				{
					path: "Books/Book One/02 Beat Note.md",
					frontmatter: { Class: "Beat", id: "scn_beat1111" },
				},
				{
					path: "Books/Book One/Cut/03 Cut Scene.md",
					frontmatter: { Class: "Scene", id: "scn_cut11111" },
				},
				{
					path: "Books/Book One/04 Dup A.md",
					frontmatter: { Class: "Scene", id: "scn_dup11111" },
				},
				{
					path: "Books/Book One/05 Dup B.md",
					frontmatter: { Class: "Scene", id: "scn_dup11111" },
				},
				{
					path: "Books/Book Two/06 Other Book.md",
					frontmatter: { Class: "Scene", id: "scn_other111" },
				},
			],
		});
		const service = new MarkerTasks(harness.app);

		for (const sceneId of ["scn_missing1", "scn_beat1111", "scn_cut11111", "scn_other111"]) {
			await expect(
				service.create({
					bookFolder: "Books/Book One",
					sceneId,
					markerId: `mk_${sceneId}`,
					text: "Revise beat",
				}),
			).rejects.toThrow("Scene identity could not be verified");
		}

		await expect(
			service.create({
				bookFolder: "Books/Book One",
				sceneId: "scn_dup11111",
				markerId: "mk_dup",
				text: "Ambiguous scene",
			}),
		).rejects.toThrow("Multiple scenes share that scene identity");

		// Rejects path-like sceneId and blank wording without leaking paths.
		await expect(
			service.create({
				bookFolder: "Books/Book One",
				sceneId: "Books/Book One/01.md",
				markerId: "mk_path",
				text: "No paths",
			}),
		).rejects.toThrow("Invalid scene identity.");

		await expect(
			service.create({
				bookFolder: "Books/Book One",
				sceneId: "scn_dup11111",
				markerId: "mk_empty",
				text: "   \n\t  ",
			}),
		).rejects.toThrow("Enter task wording");
	});

	it("supports independent completion, reopening, scene opening, and keeps invalidated tasks visible", async () => {
		const harness = createVaultHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [
				{
					path: "Books/Book One/10 Confrontation.md",
					frontmatter: {
						Class: "Scene",
						id: "scn_10101010",
						"Pending Edits": "Frontmatter note stays untouched",
					},
				},
			],
		});
		const service = new MarkerTasks(harness.app);

		await service.create({
			bookFolder: "Books/Book One",
			sceneId: "scn_10101010",
			markerId: "mk_10",
			text: "Sharpen the argument",
		});

		expect(await service.openScene("Books/Book One", "scn_10101010")).toBe(true);
		expect(harness.openFile).toHaveBeenCalledWith(expect.objectContaining({ path: "Books/Book One/10 Confrontation.md" }));

		const completed = await service.complete({ bookFolder: "Books/Book One", markerId: "mk_10" });
		expect(completed).toBe(true);
		expect(harness.processFrontMatter).not.toHaveBeenCalled();
		expect(harness.frontmatterByPath.get("Books/Book One/10 Confrontation.md")?.["Pending Edits"]).toBe(
			"Frontmatter note stays untouched",
		);
		expect(await service.listForActiveBook()).toEqual([]);

		const completedRecord = await service.lookup({ bookFolder: "Books/Book One", markerId: "mk_10" });
		expect(completedRecord?.status).toBe("completed");
		expect(completedRecord?.completedAt).not.toBeNull();

		// Reopen independently.
		expect(await service.setCompleted({ bookFolder: "Books/Book One", markerId: "mk_10" }, false)).toBe(true);
		expect(await service.listForActiveBook()).toHaveLength(1);

		// If scene identity is removed from the note, active listing marks it unavailable and openScene refuses.
		harness.frontmatterByPath.set("Books/Book One/10 Confrontation.md", { Class: "Scene" });
		expect(await service.listForActiveBook()).toMatchObject([{ sceneValid: false, markerId: "mk_10" }]);
		expect(await service.openScene("Books/Book One", "scn_10101010")).toBe(false);
		const broken = (await service.listForActiveBook())[0]!;
		harness.frontmatterByPath.set("Books/Book One/10 Confrontation.md", { Class: "Scene", id: "scn_12121212" });
		expect(await service.relinkChoices(broken)).toMatchObject([{ id: "scn_12121212" }]);
		await service.relink(broken, "scn_12121212");
		expect(await service.listForActiveBook()).toMatchObject([{ sceneValid: true, sceneId: "scn_12121212", text: broken.text }]);
		await expect(service.relink(broken, "scn_12121212")).rejects.toThrow("Task changed");
		expect(harness.processFrontMatter).not.toHaveBeenCalled();
	});

	it("treats a scene in an excluded or cut folder as no scene of the book", async () => {
		const folder = "Books/Book One";
		const scene = { Class: "Scene", id: "scn_1" };
		const target = { version: 1 as const, kind: "radial" as const, path: "", includeSubfolders: true, excludedFolders: [`${folder}/Drafts`] };
		const make = (scenes: string[]) => {
			const harness = createVaultHarness({ activeBook: { id: "b1", title: "Book One", sourceFolder: folder }, scenes: scenes.map((path) => ({ path, frontmatter: scene })) });
			const service = new MarkerTasks(harness.app, () => ({ label: "Book One", sourceFolder: folder, structured: true, target }), () => `${folder}/Removed`);
			return { harness, service };
		};
		const task = { bookFolder: folder, sceneId: "scn_1", markerId: "mk_1", text: "Check the door" };

		// A backup that keeps the scene's id doesn't get in the way.
		const { harness, service } = make([`${folder}/1 Door.md`, `${folder}/Drafts/1 Door.md`, `${folder}/Removed/1 Door.md`]);
		await service.create(task);
		expect(await service.openScene(folder, "scn_1")).toBe(true);
		expect(harness.openFile).toHaveBeenCalledWith(expect.objectContaining({ path: `${folder}/1 Door.md` }));

		// Once only the retired draft is left, the task has no scene.
		harness.files.delete(`${folder}/1 Door.md`);
		expect(await service.listForActiveBook()).toMatchObject([{ sceneValid: false }]);
		expect(await service.openScene(folder, "scn_1")).toBe(false);
		await expect(make([`${folder}/Drafts/1 Door.md`]).service.create(task)).rejects.toThrow("could not be verified");
	});

	it("names the folder of scenes that share a name when a task is linked again", async () => {
		const folder = "Books/Book One";
		const harness = createVaultHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: folder },
			scenes: ["1 Door", "Part 1/2 Return", "Part 2/2 Return", "3 Coda"].map((name, index) => ({ path: `${folder}/${name}.md`, frontmatter: { Class: "Scene", id: `scn_${index}` } })),
		});
		const service = new MarkerTasks(harness.app);
		await service.create({ bookFolder: folder, sceneId: "scn_0", markerId: "mk_1", text: "Check the door" });
		harness.files.delete(`${folder}/1 Door.md`);
		const [broken] = await service.listForActiveBook();
		expect((await service.relinkChoices(broken!)).map(({ title }) => title)).toEqual([`${folder}/Part 1/2 Return`, `${folder}/Part 2/2 Return`, "3 Coda"]);
	});
});
