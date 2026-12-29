import { TFile, TFolder } from "obsidian";
import { expect, it, vi } from "vitest";
import { createManuscriptTarget } from "./core/ManuscriptTarget";
import { createReviewBlock } from "./core/ReviewBlockFormat";
import EditorialistPlugin from "./main";
import type { ReviewRegistryService } from "./services/ReviewRegistryService";
import { EditorResponseModal } from "./ui/modals/EditorResponseModal";

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
	Notice: class {},
	Plugin: class { constructor(readonly app: unknown) {} async loadData() { return {}; } async saveData() {} },
}));
vi.mock("./ui/modals/EditorResponseModal", () => ({ EditorResponseModal: vi.fn(function (this: { open: () => void }) { this.open = () => {}; }) }));

const KEPT = "Book/One.md", LEFT_OUT = "Book/Notes/Two.md", ID = "batch-a";
const BLOCK = createReviewBlock(`BatchId: ${ID}\nImportedBy: Editorialist\nReviewer: Morgan Lee\nReviewerType: copy-editor\n\n=== EDIT ===\nOriginal: Rain fell.\nRevised: Snow fell.\n\n=== MEMO ===\nBody: On this: Studio · Question`);

/** An editor's pass in two scenes. One scene's folder is then excluded, and every tracked note read again, as a cleanup does. */
async function afterCleanup(leftOutText: string) {
	const files = new Map([KEPT, LEFT_OUT].map((path) => [path, Object.assign(new TFile(), { path, extension: "md", basename: path })]));
	const texts = new Map([KEPT, LEFT_OUT].map((path) => [path, `Rain fell.\n\n${BLOCK}`]));
	const opened: string[] = [];
	const read = async (file: TFile): Promise<string> => { opened.push(file.path); return texts.get(file.path) ?? ""; };
	const folder = Object.assign(new TFolder(), { path: "Book", children: [...files.values()] });
	const app = {
		workspace: { getLeavesOfType: () => [], getActiveViewOfType: () => null, iterateAllLeaves: () => {} },
		vault: {
			getAbstractFileByPath: (path: string) => path === "Book" ? folder : files.get(path) ?? null,
			getMarkdownFiles: () => [...files.values()], read, cachedRead: read,
		},
		metadataCache: { getFileCache: (file: TFile) => ({ frontmatter: { id: file.path } }) },
	};
	const plugin = new EditorialistPlugin(app as never, {} as never);
	const { registry } = plugin as unknown as { registry: ReviewRegistryService };
	const target = createManuscriptTarget("folder", "Book");
	const useTarget = async (excludedFolders: string[]): Promise<void> => {
		registry.setManuscriptTarget({ ...target, excludedFolders });
		await registry.refreshActiveBookScope();
	};
	await useTarget([]);
	await registry.syncSceneInventory();
	await useTarget(["Book/Notes"]);
	texts.set(LEFT_OUT, leftOutText);
	await registry.rereadSceneInventory();
	opened.length = 0;
	return { plugin, opened };
}

it("takes copy-edit history from the scenes that are not in an excluded folder", async () => {
	const { plugin, opened } = await afterCleanup("Other words.");
	plugin.reviewActions.getCopyEditHistory(ID, "key", KEPT);
	await vi.waitFor(() => expect(opened).toContain(KEPT));
	await new Promise((resolve) => setTimeout(resolve));
	expect(opened).toEqual([KEPT]);
});

it.each([
	["has nothing from the pass", "Other words.", true],
	["still has the feedback", `Rain fell.\n\n${BLOCK}`, false],
])("answers a comment from Writing Studio when a note outside the manuscript %s", async (_when, leftOutText, answers) => {
	const { plugin } = await afterCleanup(leftOutText);
	const response = await plugin.collectEditorResponse(ID);
	const key = response!.scenes.flatMap((scene) => scene.items).find((item) => item.kind === "comment")!.key;
	vi.mocked(EditorResponseModal).mockClear();
	const reply = plugin.writingStudioV1.replyToWord("Book", ID, key);
	await (answers ? reply : expect(reply).rejects.toThrow("Choose the matching book"));
	expect(EditorResponseModal).toHaveBeenCalledTimes(answers ? 1 : 0);
});
