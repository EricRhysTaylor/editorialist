import { TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import EditorialistPlugin from "./main";

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
}));

describe("Standalone Editorialism imports", () => {
	it.each([
		["Morgan Lee", "copy-editor", true],
		["Morgan Lee", "copy-editor", false],
		["Claude", "ai-developmental-editor", true],
	] as const)("keeps attribution without touching delivery records for %s (%s, new file %s)", async (reviewer, role, created) => {
		const filePath = "Editorialist/Book/Pacing.md";
		const saveEditorialismFile = vi.fn(async () => ({ filePath, created }));
		const resolveContributor = vi.fn();
		const getEditorialDeliveries = vi.fn(() => []);
		const saveEditorialDelivery = vi.fn();
		const saveRevisionPlan = vi.fn();
		const openEditorialismPanel = vi.fn();
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, {
			app: { vault: { getAbstractFileByPath: () => null } },
			editorialismService: { saveEditorialismFile },
			reviewerDirectory: { resolveContributor },
			persistContributorProfilesIfNeeded: vi.fn(),
			getActiveBookScopeInfo: () => ({ sourceFolder: "Book" }),
			registry: { getEditorialDeliveries, saveEditorialDelivery },
			saveRevisionPlan, openEditorialismPanel,
		});
		const text = ["---", "type: editorialism", "title: Pacing", "book: Book",
			`reviewer: ${reviewer}`, `reviewer_type: ${role}`, "---", "## Opening", "- [ ] Shorten the introduction."].join("\n");
		expect(await plugin.saveEditorialismFromText(text)).toBe(true);
		expect(saveEditorialismFile).toHaveBeenCalledOnce();
		expect(resolveContributor).toHaveBeenCalledWith({ rawName: reviewer, rawType: role });
		expect(openEditorialismPanel).toHaveBeenCalledOnce();
		expect(getEditorialDeliveries).not.toHaveBeenCalled();
		expect(saveEditorialDelivery).not.toHaveBeenCalled();
		expect(saveRevisionPlan).not.toHaveBeenCalled();
	});
});

describe("Editorialist sidebar placement", () => {
	it.each(["left", "right", "main", "popout"])("reopens from the %s area", async side => {
		const leaf = (root: string) => ({
			getRoot: () => root, view: { getViewType: () => "previous" }, setViewState: vi.fn(), detach: vi.fn(),
		});
		const previous = leaf(side), fallback = leaf("right");
		const workspace = {
			leftSplit: "left", rightSplit: "right", getLeavesOfType: vi.fn().mockReturnValueOnce([previous]).mockReturnValue([]),
			getRightLeaf: vi.fn(() => fallback), revealLeaf: vi.fn(),
		};
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, { app: { workspace } });
		await plugin.openAuthorPlanner();
		const docked = side === "left" || side === "right";
		expect(workspace.revealLeaf).toHaveBeenCalledWith(docked ? previous : fallback);
		// A tab in the main area or a pop-out window is the author's; it stays open.
		expect(previous.detach).not.toHaveBeenCalled();
	});

	it("closes an extra sidebar copy but not a main-area tab", async () => {
		const leaf = (root: string) => ({
			getRoot: () => root, view: { getViewType: () => "previous" }, setViewState: vi.fn(), detach: vi.fn(),
		});
		const right = leaf("right"), left = leaf("left"), main = leaf("main");
		const workspace = {
			leftSplit: "left", rightSplit: "right", getLeavesOfType: vi.fn().mockReturnValueOnce([main, left, right]).mockReturnValue([]),
			getRightLeaf: vi.fn(), revealLeaf: vi.fn(),
		};
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, { app: { workspace } });
		await plugin.openAuthorPlanner();
		expect(workspace.revealLeaf).toHaveBeenCalledWith(right);
		expect(left.detach).toHaveBeenCalledTimes(1);
		expect(main.detach).not.toHaveBeenCalled();
		expect(right.detach).not.toHaveBeenCalled();
	});
});

describe("the cut file pane", () => {
	it("splits beneath the sidebar Line edits panel, not a main-area tab", () => {
		const main = { getRoot: () => "main" }, docked = { getRoot: () => "right" };
		const workspace = { leftSplit: "left", rightSplit: "right", getLeavesOfType: vi.fn(() => [main, docked]) };
		const plugin = new EditorialistPlugin({} as never, {} as never);
		Object.assign(plugin, { app: { workspace } });
		// SAFE: reads the controller's host, which the plugin builds and keeps private.
		const host = (plugin.cutFiles as unknown as { host: { getReviewPanelLeaf(): unknown } }).host;
		expect(host.getReviewPanelLeaf()).toBe(docked);
		workspace.getLeavesOfType.mockReturnValue([main]);
		expect(host.getReviewPanelLeaf()).toBeUndefined();
	});
});

describe("planning an imported pass", () => {
	it.each([
		["author", undefined, false],
		["copy-editor", "studio-edit", false],
		["copy-editor", undefined, true],
	] as const)("routes %s, Studio ID %s, to the right work", async (role, studioId, external) => {
		const plugin = new EditorialistPlugin({} as never, {} as never);
		const path = "Book/1.md";
		const file = Object.assign(new TFile(), { path });
		const batch = { batchId: "pass", importedAt: Date.now(), importedNotePaths: [path], status: "in_progress" };
		// The author's profile can have an editor role from another pass.
		const contributor = { kind: "human", displayName: "June", reviewerType: "copy-editor", raw: { rawType: role, rawName: "June" } };
		const suggestion = { contributor, source: { batchId: batch.batchId, studioId }, status: "pending" };
		const groups = [{ suggestions: [{ suggestion }], memos: [] }];
		const recordImportedBatch = vi.fn();
		const linkBatchToDelivery = vi.fn();
		Object.assign(plugin, {
			importEngine: { externalReviews: undefined },
			reviewFilesRead: Promise.resolve(),
			app: { vault: { getAbstractFileByPath: () => file } },
			registry: { recordImportedBatch, applyPersistedReviewState: (value: unknown) => value },
			linkBatchToDelivery, getRevisionPlan: () => ({}), manuscriptPathSet: () => new Set([path]),
			listEditorialismsForActiveBook: () => [], getSweepRegistryEntries: () => [batch], getEditorialDeliveries: () => [],
			resolveOpenNoteText: () => "Scene", reviewEngine: { buildSession: () => ({ notePath: path, suggestions: [suggestion], memos: [] }) },
		});
		await plugin["batchProcessor"]["host"].recordImportedBatch(batch as never, groups as never, "in_progress");
		expect(recordImportedBatch).toHaveBeenCalledOnce();
		expect.soft(linkBatchToDelivery).toHaveBeenCalledTimes(external ? 1 : 0);
		const work = await plugin["collectBookWork"]({ label: "Book", sourceFolder: "Book", structured: false }, null);
		expect(work.warnings).toEqual([]);
		expect(work.candidates.map(item => item.kind)).toEqual(external ? ["batch", "response"] : ["batch"]);
	});

	it("switches only the sidebar panel to Today on a new day", () => {
		const leaf = (root: string, type: string) => ({ getRoot: () => root, view: { getViewType: () => type }, setViewState: vi.fn() });
		// The main-area tab is a type the switch checks first, so the old code took it.
		const main = leaf("main", "editorialist-review-panel"), docked = leaf("right", "editorialist-author-plan");
		const workspace = {
			leftSplit: "left", rightSplit: "right",
			getLeavesOfType: vi.fn((type: string) => [main, docked].filter(candidate => candidate.view.getViewType() === type)),
		};
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, { app: { workspace, loadLocalStorage: () => null } });
		// SAFE: reaching a private method to test it on its own.
		(plugin as unknown as { showTodayOnNewDay(): void }).showTodayOnNewDay();
		expect(main.setViewState).not.toHaveBeenCalled();
		expect(docked.setViewState).toHaveBeenCalledWith({ type: "editorialist-today", active: false });
	});

	it("reveals the sidebar panel, not a main-area tab, when making sure it is open", async () => {
		const main = { getRoot: () => "main" }, docked = { getRoot: () => "right" };
		const workspace = {
			leftSplit: "left", rightSplit: "right", revealLeaf: vi.fn(),
			getLeavesOfType: vi.fn().mockReturnValueOnce([main]).mockReturnValueOnce([docked]).mockReturnValue([]),
		};
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, { app: { workspace } });
		await plugin.ensureEditorialistPanelOpen();
		expect(workspace.revealLeaf).toHaveBeenCalledWith(docked);
	});
});

describe("Review startup", () => {
	it("holds batch and response progress when a move conflict arrives before its registry entry", async () => {
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		const externalReviews = { loaded: true, issues: [], list: () => [{ archived: false, scenePaths: ["Book/1.md", null] }] };
		Object.assign(plugin, {
			importEngine: { externalReviews }, reviewFilesRead: Promise.resolve(),
			registry: { migrationEntries: () => [] }, manuscriptPathSet: () => new Set(["Book/1.md"]),
			getRevisionPlan: () => ({}), listEditorialismsForActiveBook: () => [],
			getSweepRegistryEntries: () => [], getEditorialDeliveries: () => [],
		});
		const work = await plugin["collectBookWork"]({ label: "Book", sourceFolder: "Book", structured: false }, null);
		expect(work.held).toEqual(expect.arrayContaining([{ kind: "batch" }, { kind: "response" }]));
	});

	it("waits for separate reviews before reconciling the edit ledger", async () => {
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		let finish!: () => void;
		const reviewFilesRead = new Promise<void>(resolve => { finish = resolve; });
		const collectEditMatrix = vi.fn(async () => ({ scenes: [], startedAt: 0, rounds: [] }));
		Object.assign(plugin, {
			reviewFilesRead,
			getActiveBookScopeInfo: () => ({ sourceFolder: "Book" }),
			listEditorialismsForActiveBook: async () => [],
			registry: { collectEditMatrix },
		});
		const collecting = plugin.collectEditMatrix();
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(collectEditMatrix).not.toHaveBeenCalled();
		finish();
		await collecting;
		expect(collectEditMatrix).toHaveBeenCalledOnce();
	});
});
