// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { openEditorialistChoiceModal } from "./EditorialistChoiceModal";
import { EditorialistSettingTab } from "./EditorialistSettingTab";

vi.mock("obsidian", async () => ({
	...await import("../../tests/mocks/obsidian"),
	...await import("../../tests/mocks/obsidianDom"),
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
}));
vi.mock("./EditorialistChoiceModal", () => ({ openEditorialistChoiceModal: vi.fn(async () => null) }));

it.each(["Clean all scenes", "Clean completed scenes"])("%s names the book it cleans, also when Radial Timeline switched books since Settings opened", async (label) => {
	let book = "First";
	const clean = async (ask: () => Promise<boolean>) => { book = "Second"; await ask(); return null; };
	const tab = Object.create(EditorialistSettingTab.prototype) as EditorialistSettingTab;
	Object.assign(tab, { app: {}, plugin: {
		getActiveBookScopeInfo: () => ({ label: book, sourceFolder: book, structured: true }),
		cleanupAllSceneReviewNotes: clean, cleanupCompletedSceneReviewNotes: clean,
	} });
	const parent = document.body.createDiv();
	// SAFE: draws one section of the page; it reaches the plugin only through the members stubbed above.
	(tab as unknown as { renderMaintenanceSection(parent: HTMLElement, book: string): void }).renderMaintenanceSection(parent, book);
	[...parent.querySelectorAll("button")].find((button) => button.textContent === label)!.click();
	await vi.waitFor(() => expect(openEditorialistChoiceModal).toHaveBeenCalled());
	expect(vi.mocked(openEditorialistChoiceModal).mock.lastCall![1].description).toContain("scenes in Second.");
	vi.mocked(openEditorialistChoiceModal).mockClear();
});
