import { TFile, TFolder, type App } from "obsidian";
import { expect, it, vi } from "vitest";
import { MatchEngine } from "./core/MatchEngine";
import { ReviewEngine } from "./core/ReviewEngine";
import { createReviewBlock } from "./core/ReviewBlockFormat";
import { SuggestionParser } from "./core/SuggestionParser";
import EditorialistPlugin from "./main";
import { ExternalReviewStore } from "./services/ExternalReviewStore";
import { ContributorDirectory } from "./state/ContributorDirectory";

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
	Notice: class {},
}));

const SCENE = "Book/One.md", ID = "external-batch-abc-01234567";
const BLOCK = createReviewBlock(`BatchId: ${ID}\nImportedBy: Editorialist\nReviewer: Editor\n\n=== EDIT ===\nOriginal: Rain fell.\nRevised: Snow fell.\n\n=== QUERY ===\nId: Q1\nQuestion: Too slow?\nAnswer: No.`);
const PROSE = "Rain fell. %%query:Too slow?%%";

/** One scene, and a review file for it in the given state. */
async function setup(files: "archived" | "damaged" | "healthy", sceneId: string, isInNote: boolean) {
	const nodes = new Map<string, TFile | TFolder>(), texts = new Map<string, string>();
	let id = "scn-1";
	const add = (path: string, node: TFile | TFolder): void => {
		node.path = path;
		nodes.set(path, node);
		const parent = nodes.get(path.slice(0, path.lastIndexOf("/")));
		if (parent instanceof TFolder) parent.children.push(node);
	};
	const app = {
		workspace: { layoutReady: true, getLeavesOfType: () => [] },
		vault: {
			on: () => ({}), offref: () => {},
			getAbstractFileByPath: (path: string) => nodes.get(path) ?? null,
			getMarkdownFiles: () => [...nodes.values()].filter((node) => node instanceof TFile && node.path.endsWith(".md")),
			createFolder: async (path: string) => add(path, new TFolder()),
			create: async (path: string, text: string) => { texts.set(path, text); add(path, new TFile()); },
			read: async (file: TFile) => texts.get(file.path) ?? "",
			process: async (file: TFile, change: (text: string) => string) => { texts.set(file.path, change(texts.get(file.path) ?? "")); },
		},
		metadataCache: { getFileCache: () => ({ frontmatter: { id } }) },
	} as unknown as App;
	add("Book", new TFolder());
	add(SCENE, new TFile());
	const store = new ExternalReviewStore(app);
	await store.load();
	await store.create({ batchId: ID, importedAt: 10, bookFolder: "Book", scenes: [{ path: SCENE, sceneId: "scn-1", block: BLOCK }] });
	const engine = new ReviewEngine(new SuggestionParser(new ContributorDirectory()), new MatchEngine());
	engine.externalBlocks = (path) => store.blocksFor(path, id);
	// The author's own note text: an older version came back with its feedback, or it never had any.
	texts.set(SCENE, isInNote ? `${PROSE}\n\n${BLOCK}` : PROSE);
	const session = engine.buildSession(SCENE, texts.get(SCENE)!, null);
	id = sceneId;
	if (files === "archived") await store.setArchived(ID, true);
	if (files === "damaged") texts.set([...texts.keys()].find((path) => path.endsWith("review.json"))!, "{");
	await store.load();

	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin, answers: string[] = [];
	Object.assign(plugin, {
		app, importEngine: { externalReviews: store },
		store: { getSession: () => session, updateMemoStatus: () => {} },
		hasReviewSessionContext: () => true, getReviewSession: () => session,
		getSuggestionById: (item: string) => session.suggestions.find((suggestion) => suggestion.id === item),
		registry: {
			isSeparateReviewPass: (batchId: string) => store.hasReviewFiles(batchId), getSceneIdForNotePath: () => id,
			persistAuthorQueryDecision: async (_path: string, _question: string, status: string) => { answers.push(status); },
		},
	});
	const [suggestion] = session.suggestions, [question] = session.memos;
	const allowed = async () => {
		await plugin.dismissAuthorQuery(question!.id);
		await plugin.resolveAuthorQuery(question!.id);
		return {
			accept: plugin.canAcceptSuggestion(suggestion!.id), reject: plugin.canRejectSuggestion(suggestion!.id),
			later: plugin.canDeferSuggestion(suggestion!.id), rewritten: plugin.canMarkSuggestionRewritten(suggestion!.id),
			dismiss: answers.includes("dismissed"), resolve: answers.includes("resolved") && !texts.get(SCENE)!.includes("%%query"),
		};
	};
	return { allowed };
}

const every = (value: boolean) => ({ accept: value, reject: value, later: value, rewritten: value, dismiss: value, resolve: value });

it.each([
	["archived", "scn-1"], ["damaged", "scn-1"], ["healthy", "scn-1"], ["healthy", "scn-2"],
] as const)("lets the author decide feedback written in the note when the pass also has a review file that is %s and the note's ID is %s", async (files, sceneId) => {
	const { allowed } = await setup(files, sceneId, true);
	expect(await allowed()).toEqual(every(true));
});

it.each([
	["archived", "scn-1", false], ["damaged", "scn-1", false], ["healthy", "scn-1", true], ["healthy", "scn-2", false],
] as const)("decides feedback kept only in a review file that is %s, with the note's ID %s: %s", async (files, sceneId, isAllowed) => {
	const { allowed } = await setup(files, sceneId, false);
	expect(await allowed()).toEqual(every(isAllowed));
});
