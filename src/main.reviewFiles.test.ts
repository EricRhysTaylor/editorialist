import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EditorialistPlugin from "./main";
import { ExternalReviewStore } from "./services/ExternalReviewStore";
import { ReviewMigration } from "./services/ReviewMigration";
import { openEditorialistChoiceModal } from "./ui/EditorialistChoiceModal";
import { removeAbandonedReviewAttachments } from "./ui/primitives/ReviewAttachment";

const notices = vi.hoisted((): string[] => []);
const cleanups = vi.hoisted((): Array<() => void> => []);

vi.mock("obsidian", async (importOriginal) => {
	const original = await importOriginal<typeof import("obsidian")>();
	return {
		...original,
		ItemView: class {},
		PluginSettingTab: class {},
		SuggestModal: class {},
		FuzzySuggestModal: class {},
		addIcon: () => {},
		Notice: class { constructor(message: string) { notices.push(message); } },
		Plugin: class {
			constructor(readonly app: unknown) {}
			addCommand() {}
			addRibbonIcon() {}
			addSettingTab() {}
			registerView() {}
			registerEditorExtension() {}
			registerDomEvent() {}
			registerEvent() {}
			registerInterval() {}
			register(cleanup: () => void) { cleanups.push(cleanup); }
			async loadData() { return {}; }
			async saveData() {}
		},
	};
});
vi.mock("./ui/EditorialistChoiceModal", () => ({ openEditorialistChoiceModal: vi.fn() }));
vi.mock("./ui/EditorialistSettingTab", () => ({ EditorialistSettingTab: class {} }));
vi.mock("./ui/primitives/ReviewAttachment", () => ({
	removeAbandonedReviewAttachments: vi.fn(async () => {}),
	disposeReviewAttachments: async () => {},
	createReviewAttachment: async () => { throw new Error("not used"); },
}));

type VaultHandler = (file: { path: string }) => void;

// Loads the plugin as far as its separate reviews: the first layout-ready
// callback is the one that sets them up, and the others are left out.
async function loadPlugin() {
	const vaultHandlers = new Map<string, VaultHandler>();
	let startReviewFiles: (() => void) | undefined;
	const app = {
		workspace: {
			layoutReady: true,
			on: () => ({}),
			onLayoutReady: (callback: () => void) => { startReviewFiles ??= callback; },
			getLeavesOfType: () => [],
			getActiveViewOfType: () => null,
			getActiveFile: () => null,
			iterateAllLeaves: () => {},
		},
		vault: {
			on: (name: string, handler: VaultHandler) => { vaultHandlers.set(name, handler); return {}; },
			getAbstractFileByPath: () => null,
			getMarkdownFiles: () => [],
			getFiles: () => [],
		},
		metadataCache: { on: () => ({}), getFileCache: () => null },
	};
	const plugin = new EditorialistPlugin(app as never, {} as never);
	await plugin.onload();
	startReviewFiles?.();
	await vi.advanceTimersByTimeAsync(0);
	vi.spyOn(plugin, "getActiveBookScopeInfo").mockReturnValue({ label: "Book", sourceFolder: "Book", structured: false } as never);
	const unload = (): void => {
		plugin.onunload();
		for (const cleanup of cleanups.splice(0)) cleanup();
	};
	return { plugin, unload, reviewFileChanged: () => vaultHandlers.get("create")?.({ path: "Editorialist/Reviews/batch-a/review.json" }) };
}

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	notices.length = 0;
	cleanups.length = 0;
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("errors in the separate review files", () => {
	it("logs why old review attachments could not be removed", async () => {
		const failure = new Error("temporary folder is locked");
		vi.mocked(removeAbandonedReviewAttachments).mockRejectedValueOnce(failure);
		const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await loadPlugin();
		expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining("attachments"), failure);
		expect(notices).toEqual([]);
	});

	it("logs why a review could not be archived or restored, and keeps the notice", async () => {
		const { plugin } = await loadPlugin();
		const failure = new Error("offline");
		vi.spyOn(ExternalReviewStore.prototype, "load").mockRejectedValue(failure);
		await plugin.manageSeparateReviews?.();
		expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("archive or restore"), failure);
		expect(notices).toEqual(["Check the Reviews folder and sync before trying again."]);
	});
});

describe("moving reviews out of scenes", () => {
	it("asks and answers about reviews", async () => {
		const { plugin } = await loadPlugin();
		const preview = vi.spyOn(ReviewMigration.prototype, "preview").mockResolvedValue({ sceneCount: 0, batchCount: 0 } as never);
		await plugin.moveReviewsOutOfScenes?.();
		expect(notices).toEqual(["No imported reviews to move in this book."]);
		preview.mockResolvedValue({ sceneCount: 1, batchCount: 1 } as never);
		await plugin.moveReviewsOutOfScenes?.();
		expect(vi.mocked(openEditorialistChoiceModal).mock.lastCall?.[1].title).toBe("Move reviews out of scenes?");
	});

	it.each([[false, 1], [true, 0]])("reads changed review files again after a move, unless the plugin was turned off (off: %s)", async (off, reloads) => {
		const { plugin, unload, reviewFileChanged } = await loadPlugin();
		let finishPreview = (): void => {};
		vi.spyOn(ReviewMigration.prototype, "preview").mockImplementation(() => new Promise((resolve) => {
			finishPreview = () => resolve({ sceneCount: 0, batchCount: 0 } as never);
		}));
		const load = vi.spyOn(ExternalReviewStore.prototype, "load").mockResolvedValue();
		const move = plugin.moveReviewsOutOfScenes?.();
		await vi.advanceTimersByTimeAsync(0);
		reviewFileChanged();
		if (off) unload();
		finishPreview();
		await move;
		await vi.advanceTimersByTimeAsync(1000);
		expect(load).toHaveBeenCalledTimes(reloads);
	});
});
