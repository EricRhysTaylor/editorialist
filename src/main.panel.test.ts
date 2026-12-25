// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import EditorialistPlugin from "./main";
import { renderPanelHeader } from "./ui/primitives/PanelHeader";

const menuItems = vi.hoisted(() => new Map<string, () => void>());

vi.mock("obsidian", async () => ({
	...await import("../tests/mocks/obsidian"),
	...await import("../tests/mocks/obsidianDom"),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
	Menu: class {
		addSeparator(): void {}
		addItem(build: (item: unknown) => void): void {
			let title = "";
			const item = {
				setTitle(text: string) { title = text; return item; },
				setIcon: () => item,
				setChecked: () => item,
				onClick(action: () => void) { menuItems.set(title, action); return item; },
			};
			build(item);
		}
		showAtMouseEvent(): void {}
	},
}));

const REVIEW = "editorialist-review-panel";
const TODAY = "editorialist-today";

beforeEach(() => { menuItems.clear(); document.body.replaceChildren(); });

describe("the view switcher", () => {
	function setup() {
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		const leaf = (root: string) => {
			const containerEl = document.body.createDiv();
			return { getRoot: () => root, view: { getViewType: () => REVIEW, containerEl }, setViewState: vi.fn(), detach: vi.fn() };
		};
		const docked = leaf("right"), main = leaf("main"), popout = leaf("popout");
		const workspace = {
			leftSplit: "left", rightSplit: "right", revealLeaf: vi.fn(), getRightLeaf: vi.fn(),
			getLeavesOfType: (type: string) => type === REVIEW ? [docked, main, popout] : [],
		};
		Object.assign(plugin, {
			app: { workspace },
			getActiveBookScopeInfo: () => ({}), getManuscriptFiles: () => [],
		});
		// SAFE: the header reaches the plugin only through the members stubbed above.
		for (const { view } of [docked, main, popout]) renderPanelHeader(view.containerEl, plugin, REVIEW, "Line edits", "Book");
		const choose = (from: typeof docked, title: string) => {
			from.view.containerEl.querySelector<HTMLElement>(".editorialist-panel__view-selector")!.click();
			menuItems.get(title)!();
		};
		return { docked, main, popout, choose, workspace };
	}

	it.each(["main", "popout"] as const)("changes the %s tab it was opened from, not the sidebar", (place) => {
		const all = setup();
		all.choose(all[place], "Today");
		expect(all[place].setViewState).toHaveBeenCalledWith({ type: TODAY, active: true });
		for (const other of [all.docked, all.main, all.popout]) if (other !== all[place]) expect(other.setViewState).not.toHaveBeenCalled();
		expect(all.workspace.revealLeaf).not.toHaveBeenCalled();
	});

	it("changes the sidebar panel when opened from the sidebar", () => {
		const all = setup();
		all.choose(all.docked, "Today");
		expect(all.docked.setViewState).toHaveBeenCalledWith({ type: TODAY, active: false });
		expect(all.main.setViewState).not.toHaveBeenCalled();
	});
});

describe("confirming a clean-up from Recent passes", () => {
	function setup() {
		const pass = (batchId: string, importedNotePaths: string[]) => ({ batchId, importedNotePaths, status: "completed", totalSuggestions: 1 });
		const passes = [pass("a", ["1.md", "2.md"]), pass("b", ["2.md", "3.md"]), pass("c", ["4.md"])];
		const undecided = new Set<string>();
		const confirm = vi.fn(async (_prompt: string) => true);
		const clean = vi.fn(async (_batchId: string) => 1);
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, {
			confirmReviewBlockRemoval: confirm,
			confirmClearingAnsweredPass: async () => true,
			registry: { syncSceneInventory: async () => {} },
			getSweepRegistryEntries: () => passes,
			getBatchDecisionStats: (id: string) => ({ accepted: undecided.has(id) ? 0 : 1, rejected: 0, rewritten: 0, deferred: 0 }),
			batchProcessor: { cleanupReviewBatchById: clean },
			refreshReviewPanel: vi.fn(),
		});
		return { plugin, passes, undecided, confirm, clean };
	}

	it.each([
		[["a"], "This removes this pass's imported review blocks from 2 scenes."],
		[["c"], "This removes this pass's imported review blocks from 1 scene."],
		[["a", "b"], "This removes the imported review blocks of 2 passes from 3 scenes."],
	])("gives the number of scenes for %s and cleans them", async (ids, prompt) => {
		const { plugin, confirm, clean } = setup();
		await plugin.cleanupReviewBatchesById(ids);
		expect(confirm.mock.calls).toEqual([[prompt]]);
		expect(clean.mock.calls).toEqual(ids.map((id) => [id]));
	});

	it("asks again, with nothing written, when a pass reaches another scene while the question is open", async () => {
		const { plugin, passes, confirm, clean } = setup();
		confirm.mockImplementationOnce(async () => { passes[0]!.importedNotePaths.push("5.md"); return true; });
		confirm.mockImplementationOnce(async () => { expect(clean).not.toHaveBeenCalled(); return false; });
		await plugin.cleanupReviewBatchesById(["a"]);
		expect(confirm).toHaveBeenLastCalledWith("This removes this pass's imported review blocks from 3 scenes.");
		expect(clean).not.toHaveBeenCalled();
	});

	it("leaves out a pass that has a suggestion to decide again", async () => {
		const { plugin, undecided, confirm, clean } = setup();
		confirm.mockImplementationOnce(async () => { undecided.add("b"); return true; });
		await plugin.cleanupReviewBatchesById(["a", "b"]);
		expect(confirm).toHaveBeenLastCalledWith("This removes this pass's imported review blocks from 2 scenes.");
		expect(clean.mock.calls).toEqual([["a"]]);
	});

	it("writes nothing when no pass is finished any more", async () => {
		const { plugin, undecided, confirm, clean } = setup();
		confirm.mockImplementationOnce(async () => { undecided.add("c"); return true; });
		await plugin.cleanupReviewBatchesById(["c"]);
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(clean).not.toHaveBeenCalled();
	});
});
