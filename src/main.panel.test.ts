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
	it.each([
		[["a"], "This removes this pass's imported review blocks from 2 scenes."],
		[["c"], "This removes this pass's imported review blocks from 1 scene."],
		[["a", "b"], "This removes the imported review blocks of 2 passes from 3 scenes."],
	])("gives the number of scenes for %s", async (ids, prompt) => {
		const confirmReviewBlockRemoval = vi.fn(async () => false);
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, {
			confirmReviewBlockRemoval,
			getSweepRegistryEntries: () => [
				{ batchId: "a", importedNotePaths: ["1.md", "2.md"] },
				{ batchId: "b", importedNotePaths: ["2.md", "3.md"] },
				{ batchId: "c", importedNotePaths: ["4.md"] },
			],
		});
		await plugin.cleanupReviewBatchesById(ids);
		expect(confirmReviewBlockRemoval).toHaveBeenCalledWith(prompt);
	});
});
