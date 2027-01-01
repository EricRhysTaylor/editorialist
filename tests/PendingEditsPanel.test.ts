// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async () => {
	const dom = await import("./mocks/obsidianDom");
	return {
		...dom,
		Menu: class {},
	};
});
import "./mocks/obsidianDom";

import { normalizePath, TFile, TFolder, type App, type WorkspaceLeaf } from "obsidian";
import type EditorialistPlugin from "../src/main";
import type { PendingEditsSummary } from "../src/orchestrators/PendingEditsCoordinator";
import { MARKER_TASK_SOURCE_LABEL, MarkerTasks } from "../src/services/MarkerTasks";
import { PendingEditsPanel } from "../src/ui/PendingEditsPanel";

interface SceneFixture {
	path: string;
	frontmatter: Record<string, unknown>;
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
	return folder;
}

function createPanelHarness(options: {
	activeBook: { id: string; title: string; sourceFolder: string } | null;
	scenes: SceneFixture[];
	frontmatterSummary: PendingEditsSummary | null;
	unavailableReason?: string | null;
}) {
	let activeBook = options.activeBook;
	const files = new Map<string, TFile>();
	const contents = new Map<string, string>();
	const folders = new Set<string>();
	const frontmatterByPath = new Map<string, Record<string, unknown>>();

	const ensureParents = (filePath: string): void => {
		const parts = normalizePath(filePath).split("/").slice(0, -1);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			folders.add(current);
		}
	};

	for (const scene of options.scenes) {
		const normalized = normalizePath(scene.path);
		files.set(normalized, makeFile(normalized));
		contents.set(normalized, "Manuscript prose quote that must never appear in UI");
		frontmatterByPath.set(normalized, { ...scene.frontmatter });
		ensureParents(normalized);
	}

	const openFile = vi.fn(async () => undefined);
	const app = {
		vault: {
			configDir: ".obsidian",
			adapter: { exists: vi.fn(async () => false) },
			on: vi.fn(() => ({})),
			getAbstractFileByPath: (path: string) => {
				const normalized = normalizePath(path);
				const file = files.get(normalized);
				if (file) return file;
				if (folders.has(normalized)) return makeFolder(normalized);
				return null;
			},
			getMarkdownFiles: () => [...files.values()].filter((file) => file.extension === "md"),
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
				ensureParents(normalized);
				return file;
			}),
			read: vi.fn(async (file: TFile) => contents.get(file.path) ?? ""),
			process: vi.fn(async (file: TFile, fn: (data: string) => string) => {
				const current = contents.get(file.path) ?? "";
				const next = fn(current);
				contents.set(file.path, next);
				return next;
			}),
		},
		metadataCache: {
			getFileCache: (file: TFile) => {
				const frontmatter = frontmatterByPath.get(file.path);
				return frontmatter ? { frontmatter } : null;
			},
		},
		workspace: {
			on: vi.fn(() => ({})),
			getLeaf: () => ({ openFile }),
		},
		plugins: {
			getPlugin: (id: string) =>
				id === "radial-timeline" ? { getActiveBook: () => activeBook } : null,
		},
	} as unknown as App;

	const markerTasksV1 = new MarkerTasks(app);
	const pendingEdits = {
		refreshPendingEditsSummary: vi.fn(async () => undefined),
		getPendingEditsSummary: vi.fn(() => options.frontmatterSummary),
		getUnavailableReason: vi.fn(() => options.unavailableReason ?? null),
		getSourceBookTitle: vi.fn(() => activeBook?.title ?? null),
		getSourceBookId: vi.fn(() => activeBook?.id ?? null),
		startPendingEditsReview: vi.fn(async () => undefined),
		startPendingEditsReviewForScene: vi.fn(async () => undefined),
	};

	const plugin = {
		app,
		markerTasksV1,
		pendingEdits,
		getManuscriptTarget: () => ({ kind: "radial" as const }),
		refreshActiveBookScope: vi.fn(async () => undefined),
		getActiveBookScopeInfo: () => ({
			label: activeBook?.title ?? null,
			sourceFolder: activeBook?.sourceFolder ?? null,
			structured: Boolean(activeBook),
		}),
		getManuscriptFiles: () => [...files.values()].filter((file) => file.extension === "md"),
		showPanelModeMenu: vi.fn(),
		openEditorialistModal: vi.fn(),
		openManuscriptTargetSelector: vi.fn(),
		openManuscriptReconnection: vi.fn(),
		collectEditMatrix: vi.fn(async () => ({ scenes: [], startedAt: 0, rounds: [] })),
		openEditorialismItem: vi.fn(),
		openReviewSuggestion: vi.fn(),
		openSceneNote: vi.fn(),
		startNewEditRound: vi.fn(),
		openEditorialismPanel: vi.fn(),
		spotlightEdit: vi.fn(),
	} as unknown as EditorialistPlugin & { readonly markerTasksV1: MarkerTasks };

	const leaf = { app } as unknown as WorkspaceLeaf;
	const panel = new PendingEditsPanel(leaf, plugin);

	return {
		panel,
		plugin,
		markerTasksV1,
		openFile,
		setActiveBook(next: { id: string; title: string; sourceFolder: string } | null) {
			activeBook = next;
		},
	};
}

async function flushAsyncWork(): Promise<void> {
	for (let step = 0; step < 12; step++) {
		await Promise.resolve();
	}
	await new Promise<void>((resolve) => {
		window.setTimeout(resolve, 0);
	});
}

function collectAttributeValues(root: HTMLElement): string {
	return [...root.querySelectorAll("*")]
		.flatMap((element) => [...element.attributes].map((attr) => attr.value))
		.join(" ");
}

afterEach(() => {
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

describe("PendingEditsPanel private marker tasks", () => {
	it("renders private marker tasks with the My marker · Private source label even when there are no frontmatter pending edits", async () => {
		const harness = createPanelHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [
				{
					path: "Books/Book One/05 Kitchen Talk.md",
					frontmatter: { Class: "Scene", id: "scn_05050505" },
				},
			],
			frontmatterSummary: null,
		});

		await harness.markerTasksV1.create({
			bookFolder: "Books/Book One",
			sceneId: "scn_05050505",
			markerId: "mk_kitchen",
			text: "Cut the repeated backstory",
		});

		await harness.panel.onOpen();

		const text = harness.panel.contentEl.textContent ?? "";
		expect(text).toContain("Private tasks");
		expect(text).toContain("Cut the repeated backstory");
		expect(text).toContain("05 Kitchen Talk");
		expect(text).toContain(MARKER_TASK_SOURCE_LABEL);
		expect(text).not.toContain("No pending edits");
		expect(text).not.toContain("Review all pending edits");
		// Never leak vault paths or scene prose quotes into rendered DOM text or attributes.
		const attrs = collectAttributeValues(harness.panel.contentEl);
		expect(text).not.toContain("Books/Book One/05 Kitchen Talk.md");
		expect(attrs).not.toContain("Books/Book One/05 Kitchen Talk.md");
		expect(text).not.toContain("Manuscript prose quote");
		expect(attrs).not.toContain("Manuscript prose quote");

		const openButton = harness.panel.contentEl.querySelector<HTMLButtonElement>(
			'button[aria-label="Open 05 Kitchen Talk"]',
		);
		expect(openButton).not.toBeNull();
		openButton?.click();
		await flushAsyncWork();
		expect(harness.openFile).toHaveBeenCalledWith(expect.objectContaining({ path: "Books/Book One/05 Kitchen Talk.md" }));

		const completeButton = harness.panel.contentEl.querySelector<HTMLButtonElement>(
			'button[aria-label="Mark private task complete"]',
		);
		expect(completeButton).not.toBeNull();
		completeButton?.click();
		await flushAsyncWork();

		const lookup = await harness.markerTasksV1.lookup({
			bookFolder: "Books/Book One",
			markerId: "mk_kitchen",
		});
		expect(lookup?.status).toBe("completed");
		expect(harness.panel.contentEl.textContent ?? "").toContain("No pending edits");
		expect(harness.panel.contentEl.textContent ?? "").not.toContain("Cut the repeated backstory");

		await harness.panel.onClose();
	});

	it("renders private marker tasks alongside frontmatter pending edits and isolates inactive books", async () => {
		const summary: PendingEditsSummary = {
			sceneCount: 1,
			segmentCount: 1,
			humanCount: 1,
			inquiryCount: 0,
			scenePaths: new Set(["Books/Book One/01 Opening.md"]),
			segmentCountsByScene: new Map([["Books/Book One/01 Opening.md", 1]]),
			scenes: [
				{
					scenePath: "Books/Book One/01 Opening.md",
					title: "01 Opening",
					count: 1,
					firstExcerpt: "Tighten the opening line",
					segments: [{ id: "Books/Book One/01 Opening.md::human", inquiry: false, excerpt: "Tighten the opening line" }],
				},
			],
		};
		const harness = createPanelHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [
				{
					path: "Books/Book One/01 Opening.md",
					frontmatter: { Class: "Scene", id: "scn_01010101" },
				},
				{
					path: "Books/Book Two/01 Sequel.md",
					frontmatter: { Class: "Scene", id: "scn_02020202" },
				},
			],
			frontmatterSummary: summary,
		});

		await harness.markerTasksV1.create({
			bookFolder: "Books/Book One",
			sceneId: "scn_01010101",
			markerId: "mk_open",
			text: "Keep the weather ominous",
		});

		await harness.panel.onOpen();

		const text = harness.panel.contentEl.textContent ?? "";
		expect(text).toContain("1 pending edit · 1 scene");
		expect(text).toContain("Tighten the opening line");
		expect(text).toContain("Keep the weather ominous");
		expect(text).toContain(MARKER_TASK_SOURCE_LABEL);

		// Switching to another active book hides Book One's private tasks.
		harness.setActiveBook({ id: "b2", title: "Book Two", sourceFolder: "Books/Book Two" });
		await harness.panel.refresh();
		expect(harness.panel.contentEl.textContent ?? "").not.toContain("Keep the weather ominous");

		await flushAsyncWork();
		await harness.panel.onClose();
	});

	it.each(["radial", "folder"])("never shows one book's tasks with another book's edits when the book changes while loading (%s target)", async (kind) => {
		const one = { id: "b1", title: "Book One", sourceFolder: "Books/Book One" };
		const two = { id: "b2", title: "Book Two", sourceFolder: "Books/Book Two" };
		const summary: PendingEditsSummary = {
			sceneCount: 1, segmentCount: 1, humanCount: 1, inquiryCount: 0,
			scenePaths: new Set(["Books/Book One/01 Opening.md"]),
			segmentCountsByScene: new Map([["Books/Book One/01 Opening.md", 1]]),
			scenes: [{ scenePath: "Books/Book One/01 Opening.md", title: "01 Opening", count: 1, firstExcerpt: "Tighten the opening line", segments: [] }],
		};
		const harness = createPanelHarness({
			activeBook: two,
			scenes: [{ path: "Books/Book Two/01 Sequel.md", frontmatter: { Class: "Scene", id: "scn_02020202" } }],
			frontmatterSummary: null,
		});
		await harness.markerTasksV1.create({ bookFolder: two.sourceFolder, sceneId: "scn_02020202", markerId: "mk_two", text: "Book Two's secret" });
		harness.setActiveBook(one);

		// Like the real reader: each takes the active book when it starts, and the scope is read separately.
		let scope = one, read = one;
		let reads = 0;
		const { plugin } = harness;
		Object.assign(plugin, {
			getManuscriptTarget: () => ({ kind }),
			getActiveBookScopeInfo: () => ({ label: kind === "radial" ? scope.title : "A folder", sourceFolder: scope.sourceFolder, structured: true }),
			refreshActiveBookScope: async () => { scope = reads === 0 ? one : two; },
		});
		Object.assign(plugin.pendingEdits, {
			refreshPendingEditsSummary: async () => {
				read = reads++ === 0 ? one : two;
				harness.setActiveBook(two);
			},
			getPendingEditsSummary: () => (read === one ? summary : null),
			getSourceBookTitle: () => read.title,
			getSourceBookId: () => read.id,
		});

		await harness.panel.onOpen();
		const text = harness.panel.contentEl.textContent ?? "";
		expect(text).toContain("Book Two's secret");
		expect(text).toContain("Book Two");
		expect(text).not.toContain("Tighten the opening line");
		expect(text).not.toContain("Book One");
		await harness.panel.onClose();
	});

	it("leaves private tasks out while the edits still belong to another book", async () => {
		const harness = createPanelHarness({
			activeBook: { id: "b1", title: "Book One", sourceFolder: "Books/Book One" },
			scenes: [{ path: "Books/Book One/01 Opening.md", frontmatter: { Class: "Scene", id: "scn_01010101" } }],
			frontmatterSummary: null,
		});
		await harness.markerTasksV1.create({ bookFolder: "Books/Book One", sceneId: "scn_01010101", markerId: "mk_one", text: "Private wording" });
		Object.assign(harness.plugin.pendingEdits, { getSourceBookId: () => "b2" });
		await harness.panel.onOpen();
		expect(harness.panel.contentEl.textContent ?? "").not.toContain("Private wording");
		await harness.panel.onClose();
	});
});
