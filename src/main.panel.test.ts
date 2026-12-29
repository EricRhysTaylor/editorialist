// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import EditorialistPlugin from "./main";
import { ReviewWorkflowService } from "./services/ReviewWorkflowService";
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

describe("confirming a clean-up", () => {
	function setup() {
		const pass = (batchId: string, importedNotePaths: string[]) => ({ batchId, importedNotePaths, status: "completed", totalSuggestions: 1 });
		const passes = [pass("a", ["1.md", "2.md"]), pass("b", ["2.md", "3.md"])];
		// What the next reading of the notes finds, while the decision counts stay as they were.
		const found: Array<() => void> = [];
		const read = async () => { found.splice(0).forEach((change) => change()); };
		const confirm = vi.fn(async (_prompt: string) => true);
		const clean = vi.fn(async (_batchId: string) => ({ removedCount: 1, skippedUnfencedCount: 0 }));
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		Object.assign(plugin, {
			confirmReviewBlockRemoval: confirm,
			confirmClearingAnsweredPass: async () => true,
			collectEditMatrix: async () => ({ scenes: [], startedAt: 0, rounds: [] }),
			registry: { syncSceneInventory: read, rereadSceneInventory: read, getSweepRegistryEntries: () => passes },
			getSceneReviewRecords: () => ["1.md", "2.md", "3.md", "4.md"].map(notePath => ({ notePath })),
			getBatchDecisionStats: () => ({ accepted: 1, rejected: 0, rewritten: 0, deferred: 0 }),
			manuscriptPathSet: () => new Set(["1.md", "2.md", "3.md", "4.md"]),
			batchProcessor: { cleanupReviewBatch: clean, cleanupReviewBatchById: async (id: string) => (await clean(id)).removedCount },
			refreshReviewPanel: vi.fn(),
			getActiveBookScopeInfo: () => ({ sourceFolder: "", label: null }),
		});
		return { plugin, passes, found, confirm, cleaned: () => clean.mock.calls.map(([id]) => id) };
	}

	it.each([
		[["a"], "This removes this pass's imported review blocks from 2 scenes."],
		[["a", "b"], "This removes the imported review blocks of 2 passes from 3 scenes."],
	])("gives the number of scenes for %s and cleans them", async (ids, prompt) => {
		const { plugin, confirm, cleaned } = setup();
		await plugin.cleanupReviewBatchesById(ids);
		expect(confirm.mock.calls).toEqual([[prompt]]);
		expect(cleaned()).toEqual(ids);
	});

	describe.each([
		["Clean in Recent passes", (plugin: EditorialistPlugin) => plugin.cleanupReviewBatchesById(["a", "b"]), "This removes this pass's imported review blocks from 2 scenes."],
		["Clean resolved passes", (plugin: EditorialistPlugin) => plugin.cleanReadyBatches(), "This removes the imported review blocks of 1 resolved pass from their scenes."],
	] as const)("%s", (_name, run, promptForA) => {
		it("asks again, with nothing written, when a pass reaches another scene while the question is open", async () => {
			const { plugin, passes, found, confirm, cleaned } = setup();
			confirm.mockImplementationOnce(async () => { found.push(() => passes[0]!.importedNotePaths.push("4.md")); return true; });
			confirm.mockImplementationOnce(async () => { expect(cleaned()).toEqual([]); return false; });
			await run(plugin);
			expect(confirm).toHaveBeenCalledTimes(2);
			expect(cleaned()).toEqual([]);
		});

		it("leaves out a pass whose suggestion reopened while the question was open, whatever its decision counts say", async () => {
			const { plugin, passes, found, confirm, cleaned } = setup();
			confirm.mockImplementationOnce(async () => { found.push(() => { passes[1]!.status = "in_progress"; }); return true; });
			await run(plugin);
			expect(confirm).toHaveBeenCalledTimes(2);
			expect(confirm).toHaveBeenLastCalledWith(promptForA);
			expect(cleaned()).toEqual(["a"]);
		});

		it("writes nothing when every pass has reopened", async () => {
			const { plugin, passes, found, confirm, cleaned } = setup();
			confirm.mockImplementationOnce(async () => { found.push(() => { for (const pass of passes) pass.status = "in_progress"; }); return true; });
			await run(plugin);
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(cleaned()).toEqual([]);
		});
	});
});

it("does not offer Clean for a pass that reopened, whatever its decision counts say", () => {
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	Object.assign(plugin, {
		registry: { getSweepRegistryEntries: () => ["completed", "in_progress"].map((status) => ({ batchId: status, status, importedNotePaths: ["1.md"], totalSuggestions: 1 })) },
		getBatchDecisionStats: () => ({ accepted: 1, rejected: 0, rewritten: 0, deferred: 0 }),
		manuscriptPathSet: () => new Set(["1.md"]),
	});
	expect(plugin.getCleanableBatchIds()).toEqual(["completed"]);
});

it("won't record any decision once a suggestion's separate review no longer has feedback for the open note", () => {
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	let isServed = true;
	const hasBlockFor = vi.fn(() => isServed);
	const suggestion = { id: "s1", operation: "edit", executionMode: "direct", status: "pending", source: { batchId: "word-1" },
		location: { primary: { startOffset: 0, endOffset: 3, matchType: "exact" } }, payload: { original: "Rain", revised: "Snow" } };
	Object.assign(plugin, {
		hasReviewSessionContext: () => true, getSuggestionById: () => suggestion, store: { getSession: () => ({ notePath: "Book/One.md" }) },
		registry: { isSeparateReviewPass: (id: string) => id === "word-1", getSceneIdForNotePath: () => "scn-1" },
		importEngine: { externalReviews: { hasBlockFor } },
	});
	const decisions = () => [plugin.canAcceptSuggestion("s1"), plugin.canRejectSuggestion("s1"), plugin.canDeferSuggestion("s1"), plugin.canMarkSuggestionRewritten("s1")];
	expect(decisions()).toEqual([true, true, true, true]);
	expect(hasBlockFor).toHaveBeenCalledWith("word-1", "Book/One.md", "scn-1");
	isServed = false;
	expect(decisions()).toEqual([false, false, false, false]);
	// A block in the note itself is not a separate review's.
	suggestion.source.batchId = "pasted";
	expect(decisions()).toEqual([true, true, true, true]);
});

describe("answering an author query from a separate review", () => {
	function setup() {
		const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
		const state = { serving: true, text: "Rain. %%query:Too slow?%% Sun.", beforeWrite: () => {} };
		const file = Object.assign(new TFile(), { path: "Book/One.md" });
		const memo = { id: "m1", kind: "query", question: "Too slow?", source: { batchId: "word-1" } };
		const persistAuthorQueryDecision = vi.fn(async () => {}), updateMemoStatus = vi.fn();
		Object.assign(plugin, {
			getReviewSession: () => ({ notePath: file.path, memos: [memo] }), store: { updateMemoStatus },
			registry: { isSeparateReviewPass: () => true, getSceneIdForNotePath: () => "scn-1", persistAuthorQueryDecision },
			importEngine: { externalReviews: { hasBlockFor: () => state.serving } },
			app: { workspace: { getLeavesOfType: () => [] }, vault: { getAbstractFileByPath: () => file,
				process: async (_file: unknown, change: (text: string) => string) => { state.beforeWrite(); state.text = change(state.text); } } },
		});
		return { plugin, state, persistAuthorQueryDecision, updateMemoStatus };
	}

	it("resolves and dismisses while the review has the note", async () => {
		const { plugin, state, persistAuthorQueryDecision } = setup();
		await plugin.dismissAuthorQuery("m1");
		await plugin.resolveAuthorQuery("m1");
		expect(persistAuthorQueryDecision.mock.calls).toEqual([["Book/One.md", "Too slow?", "dismissed"], ["Book/One.md", "Too slow?", "resolved"]]);
		expect(state.text).not.toContain("%%query");
	});

	it.each([["before it starts", true], ["just before the write", false]])("changes nothing when the review lost the note %s", async (_when, isEarly) => {
		const { plugin, state, persistAuthorQueryDecision, updateMemoStatus } = setup();
		const { text } = state;
		if (isEarly) state.serving = false; else state.beforeWrite = () => { state.serving = false; };
		await plugin.resolveAuthorQuery("m1");
		state.serving = false;
		await plugin.dismissAuthorQuery("m1");
		expect(state.text).toBe(text);
		expect(persistAuthorQueryDecision).not.toHaveBeenCalled();
		expect(updateMemoStatus).not.toHaveBeenCalled();
	});
});

it("names the next scene that is left, never a deleted one, on the handoff card and as next in this pass", () => {
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	const exists = new Set(["1.md", "3.md"]), notePaths = ["1.md", "2.md", "3.md"], session = { notePath: "1.md", suggestions: [], hasReviewBlock: true };
	Object.assign(plugin, {
		workflow: new ReviewWorkflowService({} as never, {} as never, { noteExists: (path: string) => exists.has(path), isReviewTargetPath: (path: string) => path !== "4.md" } as never),
		getGuidedSweep: () => ({ batchId: "a", currentNoteIndex: 0, notePaths, startedAt: 1 }),
		getReviewSession: () => session, shouldShowGuidedSweepHandoff: () => true, getNoteDisplayLabel: (path: string) => path,
		getPostCompletionIdleState: () => null, getActiveNoteContext: () => ({ filePath: "1.md", text: "" }), isManuscriptTargetPath: () => true,
		store: { getSession: () => session, getGuidedSweep: () => null }, reviewEngine: { buildSession: () => session },
		hasLiveActionableSuggestions: () => false, getSceneReviewRecords: () => [{ batchCount: 1 }], getSceneReviewRecordByPath: () => null, isSweepableSceneRecord: () => false,
		registry: { usesSceneTerminology: () => true, applyPersistedReviewState: (value: unknown) => value, resolveCurrentBatchId: () => "a",
			getSweepRegistryEntry: () => ({ sceneOrder: notePaths, importedNotePaths: ["1.md", "3.md"] }) },
	});
	expect(plugin.getGuidedSweepHandoffState()).toMatchObject({ nextPath: "3.md", isFinal: false, primaryActionLabel: "Next scene" });
	expect(plugin.getNextLogicalReviewLaunchTarget()).toMatchObject({ intent: "next", notePath: "3.md" });
	exists.delete("3.md");
	exists.add("4.md");
	notePaths.push("4.md"); // In the vault, outside the manuscript.
	expect(plugin.getNextLogicalReviewLaunchTarget()).toBeNull();
	expect(plugin.getGuidedSweepHandoffState()).toMatchObject({ nextPath: undefined, isFinal: true, primaryActionLabel: "Finish pass" });
});

it.each([
	["loses its feedback", false, ["word-1"], true, 1], ["gets its feedback back", true, [], true, 1], ["still has it", true, ["word-1"], true, 0],
	["never had it", false, [], true, 0], ["is outside the manuscript", true, [], false, 0],
])("reads the scenes again only when a reviewed note's properties change what it shows: it %s", (_name, isServed, batchIds, isTarget, scans) => {
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin, schedule = vi.fn();
	Object.assign(plugin, {
		importEngine: { externalReviews: { isReviewedPlace: () => true, blocksFor: () => isServed ? ["block"] : [] } },
		registry: { getSceneIdForNotePath: () => "scn-1", isSeparateReviewPass: () => true }, isManuscriptTargetPath: () => isTarget,
		getSceneReviewRecords: () => [{ notePath: "1.md", batchIds }], reportHiddenFeedback: () => false,
		resyncSessionForActiveNote: vi.fn(), inventoryRescanDebouncer: { schedule },
	});
	(plugin as unknown as { handleNotePropertiesChanged(path: string): void }).handleNotePropertiesChanged("1.md");
	expect(schedule).toHaveBeenCalledTimes(scans);
});

it.each([
	["every scene is there", ["1.md", "2.md", "3.md"], "completed", "5 edits reviewed across 3 scenes"],
	["one was deleted", ["1.md", "3.md"], "completed", "1 edit reviewed across 1 scene"],
	["one came back undecided", ["1.md", "2.md", "3.md"], "in_progress", "1 edit reviewed"],
])("counts on the finish card only what was reviewed: %s", (_name, existing, status, label) => {
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	const batchId = "external-batch-abc-01234567", notePaths = ["1.md", "2.md", "3.md"];
	Object.assign(plugin, {
		workflow: new ReviewWorkflowService({} as never, {} as never, { noteExists: (path: string) => existing.includes(path) } as never),
		getResolvedCompletedSweepState: () => ({ batchId, completedAt: 2, currentNoteIndex: 0, notePaths, startedAt: 1, hasSweepStart: true, totalSuggestions: 5 }),
		store: { getAcknowledgedCompletedSweepBatchId: () => null }, getReviewStateOverview: () => null, getBatchResponder: () => null,
		getSweepRegistryEntry: () => ({ batchId, separateReview: true, status, totalSuggestions: 5, importedNotePaths: notePaths }), getBatchDecisionStats: () => ({}),
		registry: { usesSceneTerminology: () => true, getDecidedCounts: () => ({ edits: 1, scenes: 1 }) },
	});
	expect(plugin.getCompletedSweepPanelState()?.editsReviewedLabel).toBe(label);
});

it("reads the review files again before it says which are missing", async () => {
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	let missing: string[] = [];
	Object.assign(plugin, { reviewFilesRead: Promise.resolve(), registry: { readReviewFiles: async () => { missing = ["a"]; }, getMissingReviewIds: () => missing } });
	expect(await plugin.getMissingReviewIds()).toEqual(["a"]);
});
