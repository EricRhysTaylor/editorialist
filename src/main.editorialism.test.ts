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
	it.each(["left", "right", "main"])("reopens from the %s area", async side => {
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
		expect(workspace.revealLeaf).toHaveBeenCalledWith(side === "main" ? fallback : previous);
		expect(previous.detach).toHaveBeenCalledTimes(side === "main" ? 1 : 0);
	});
});
