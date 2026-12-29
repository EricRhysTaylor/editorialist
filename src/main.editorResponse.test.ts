import { TFile } from "obsidian";
import { expect, it, vi } from "vitest";
import { MatchEngine } from "./core/MatchEngine";
import { createManuscriptTarget } from "./core/ManuscriptTarget";
import { ReviewEngine } from "./core/ReviewEngine";
import { createReviewBlock } from "./core/ReviewBlockFormat";
import { SuggestionParser } from "./core/SuggestionParser";
import { writeWordReplies } from "./core/word/WordReplies";
import EditorialistPlugin from "./main";
import { ContributorDirectory } from "./state/ContributorDirectory";

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
	Notice: class {},
}));
vi.mock("./core/word/WordReplies", async (importOriginal) => ({
	...await importOriginal<typeof import("./core/word/WordReplies")>(),
	writeWordReplies: vi.fn(),
}));

// The editor made the same change in both scenes. The author accepted the first and rejected the second.
const FIRST = "Book/Private/1.md", SECOND = "Book/2.md", SCENE_IDS: Record<string, string> = { [FIRST]: "scn_1", [SECOND]: "scn_2" };

async function answersInWord({ isExcluded = false, isCut = false, hasIds = true, isServed = true, opened = [] as string[] }) {
	const block = createReviewBlock("Reviewer: Morgan Lee\nReviewerType: copy-editor\nBatchId: pass\nImportedBy: Editorialist\n\n=== EDIT ===\nOriginal: She grinned widely.\nRevised: She smiled.");
	const files = new Map([FIRST, SECOND, "Word.docx"].map((path) => [path, Object.assign(new TFile(), { path })]));
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	Object.assign(plugin, {
		app: { vault: {
			getAbstractFileByPath: (path: string) => files.get(path) ?? null, readBinary: async () => new ArrayBuffer(0),
			cachedRead: async (file: TFile) => {
				opened.push(file.path);
				return file.path === FIRST && (isCut || !isServed) ? "She smiled." : `She smiled.\n\n${block}`;
			},
		} },
		reviewEngine: new ReviewEngine(new SuggestionParser(new ContributorDirectory()), new MatchEngine()),
		importEngine: { externalReviews: { hasBlockFor: (_id: string, path: string) => path === SECOND || isServed } },
		registry: {
			isSeparateReviewPass: () => !isServed,
			getSceneIdForNotePath: (path: string) => hasIds ? SCENE_IDS[path] : null, getEditorReplies: () => ({}),
			applyPersistedReviewState: (session: { notePath: string; suggestions: object[] }) =>
				({ ...session, suggestions: session.suggestions.map((suggestion) => ({ ...suggestion, status: session.notePath === SECOND ? "rejected" : "accepted" })) }),
		},
		getSweepRegistryEntry: () => ({ batchId: "pass", status: "completed", importedNotePaths: isCut ? [SECOND] : [FIRST, SECOND], sceneOrder: [FIRST, SECOND] }),
		getActiveBookScopeInfo: () => ({ sourceFolder: "Book", target: { ...createManuscriptTarget("folder", "Book"), excludedFolders: isExcluded ? ["Book/Private"] : [] } }),
		getBatchWordSource: () => ({ path: "Word.docx", editor: "Morgan Lee" }), getAuthorName: () => "June",
		resolveOpenNoteText: () => null, getNoteDisplayLabel: (path: string) => path.split("/").pop()!, ensureVaultFolder: async () => false,
	});
	const answers: Array<string | null> = [];
	vi.mocked(writeWordReplies).mockImplementation(async (_bytes, { replyFor }) => {
		for (const path of [FIRST, SECOND]) answers.push(replyFor({ operation: "edit", sceneId: SCENE_IDS[path], original: "She grinned widely.", revised: "She smiled.", commentIds: [], changes: [] }));
		return { bytes: new Uint8Array(), placed: 1 };
	});
	await plugin.saveRepliesInWordFile("pass");
	return answers;
}

it.each([
	["both are in the manuscript", {}],
	["the first scene's folder is excluded", { isExcluded: true }],
	["the first scene's folder is excluded and the notes have no IDs", { isExcluded: true, hasIds: false }],
	["the first scene was cut from a separate review", { isCut: true }],
])("answers a change repeated in two scenes in its own place in Word when %s", async (_when, options) => {
	expect(await answersInWord(options)).toEqual([null, "Stet."]);
});

it("never opens an excluded note that a separate review has nothing for", async () => {
	const opened: string[] = [];
	expect(await answersInWord({ isExcluded: true, isServed: false, opened })).toEqual([null, "Stet."]);
	expect(opened).toEqual([SECOND]);
});
