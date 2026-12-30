import { TFile, TFolder } from "obsidian";
import { expect, it, vi } from "vitest";
import { createManuscriptTarget, type ManuscriptTarget } from "./core/ManuscriptTarget";
import { MatchEngine } from "./core/MatchEngine";
import { createReviewBlock } from "./core/ReviewBlockFormat";
import { ReviewEngine } from "./core/ReviewEngine";
import { SuggestionParser } from "./core/SuggestionParser";
import EditorialistPlugin from "./main";
import type { ReviewRegistryService } from "./services/ReviewRegistryService";
import type { ReviewStore } from "./state/ReviewStore";
import { ContributorDirectory } from "./state/ContributorDirectory";
import { openEditorialistChoiceModal } from "./ui/EditorialistChoiceModal";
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
vi.mock("./ui/EditorialistChoiceModal", () => ({ openEditorialistChoiceModal: vi.fn() }));
vi.mock("./ui/modals/EditorResponseModal", () => ({ EditorResponseModal: vi.fn(function (this: { open: () => void }) { this.open = () => {}; }) }));

const KEPT = "Book/One.md", LEFT_OUT = "Book/Notes/Two.md", ID = "batch-a";
const BLOCK = createReviewBlock(`BatchId: ${ID}\nImportedBy: Editorialist\nReviewer: Morgan Lee\nReviewerType: copy-editor\n\n=== EDIT ===\nOriginal: Rain fell.\nRevised: Snow fell.\n\n=== MEMO ===\nBody: On this: Studio · Question`);

type Change = Partial<ManuscriptTarget>;
const EXCLUDED: Change = { excludedFolders: ["Book/Notes"] }, NO_SUBFOLDERS: Change = { includeSubfolders: false };
const WAYS = [["in an excluded folder", EXCLUDED], ["in a subfolder that is left out", NO_SUBFOLDERS]] as const;

/** An editor's finished pass in two scenes. One scene is then left out, and every tracked note read again, as a cleanup does. */
async function afterCleanup(leftOutText: string, change = EXCLUDED) {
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
	const { registry, store } = plugin as unknown as { registry: ReviewRegistryService; store: ReviewStore };
	const target = createManuscriptTarget("folder", "Book");
	const useTarget = async (changed: Change): Promise<void> => {
		registry.setManuscriptTarget({ ...target, ...changed });
		await registry.refreshActiveBookScope();
	};
	await useTarget({});
	await registry.syncSceneInventory();
	for (const path of [KEPT, LEFT_OUT]) {
		const { suggestions } = new ReviewEngine(new SuggestionParser(new ContributorDirectory()), new MatchEngine()).buildSession(path, texts.get(path)!, null);
		for (const suggestion of suggestions) await registry.persistReviewDecision(path, suggestion, "rejected", { sessionId: ID, persist: false });
	}
	await registry.syncSceneInventory();
	await useTarget(change);
	texts.set(LEFT_OUT, leftOutText);
	await registry.rereadSceneInventory();
	opened.length = 0;
	return { plugin, store, opened };
}

it.each(WAYS)("takes copy-edit history from the manuscript, not from a note %s", async (_where, change) => {
	const { plugin, opened } = await afterCleanup("Other words.", change);
	plugin.reviewActions.getCopyEditHistory(ID, "key", KEPT);
	await vi.waitFor(() => expect(opened).toContain(KEPT));
	await new Promise((resolve) => setTimeout(resolve));
	expect(opened).toEqual([KEPT]);
});

it.each(WAYS.flatMap(([where, change]) => (["Recent Reviews", "the finish card"] as const).map((from) => [from, where, change] as const)))(
	"reads only the manuscript for a cleanup from %s, not a note %s", async (from, _where, change) => {
		const { plugin, store, opened } = await afterCleanup("Other words.", change);
		// The first question is answered with yes, the editor's one with no.
		vi.mocked(openEditorialistChoiceModal).mockReset().mockResolvedValueOnce("confirm").mockResolvedValue("cancel");
		if (from === "Recent Reviews") await plugin.cleanupReviewBatchesById([ID]);
		else {
			store.setCompletedSweep({ batchId: ID, completedAt: 1, currentNoteIndex: 0, notePaths: [KEPT], startedAt: 1, hasSweepStart: false, totalSuggestions: 1 });
			await plugin.cleanupCompletedSweepReviewBlocks();
		}
		expect(new Set(opened)).toEqual(new Set([KEPT]));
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
