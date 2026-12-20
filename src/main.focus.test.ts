import { MarkdownView } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import EditorialistPlugin from "./main";
import { PendingEditsPanel } from "./ui/PendingEditsPanel";
import { ReviewPanel } from "./ui/ReviewPanel";

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	ItemView: class {},
	PluginSettingTab: class {},
	SuggestModal: class {},
	FuzzySuggestModal: class {},
}));

// Obsidian makes the review panel the active leaf on the mousedown that
// focuses it. The session resync re-selects the current suggestion, which
// repaints the panel and loses that click, so focusing the panel must not
// resync. See ReviewPanel.focus.test.ts for the panel's own handler.

interface LeafChangeHandler {
	handleActiveLeafChange(this: unknown, leaf: unknown): void;
}

function plugin(transitioning = false) {
	return {
		workflow: { isTransitioning: () => transitioning },
		cutFiles: { rememberActiveScene: vi.fn() },
		resyncSessionForActiveNote: vi.fn(),
		syncActiveEditorDecorations: vi.fn(),
	};
}

function changeLeafTo(stub: ReturnType<typeof plugin>, view: unknown): void {
	// SAFE: the handler is private; it reaches the plugin only through the members stubbed above.
	(EditorialistPlugin.prototype as unknown as LeafChangeHandler).handleActiveLeafChange.call(stub, { view });
}

describe("moving focus between leaves", () => {
	it("leaves the review session alone when the review panel takes focus", () => {
		const stub = plugin();
		changeLeafTo(stub, Object.create(ReviewPanel.prototype));
		expect(stub.resyncSessionForActiveNote).not.toHaveBeenCalled();
		expect(stub.syncActiveEditorDecorations).toHaveBeenCalledTimes(1);
	});

	it("resyncs the review session when a note takes focus", () => {
		const stub = plugin();
		changeLeafTo(stub, Object.create(MarkdownView.prototype));
		expect(stub.cutFiles.rememberActiveScene).toHaveBeenCalledTimes(1);
		expect(stub.resyncSessionForActiveNote).toHaveBeenCalledTimes(1);
		expect(stub.syncActiveEditorDecorations).toHaveBeenCalledTimes(1);
	});

	it("does nothing while a review transition is under way", () => {
		const stub = plugin(true);
		changeLeafTo(stub, Object.create(MarkdownView.prototype));
		expect(stub.resyncSessionForActiveNote).not.toHaveBeenCalled();
		expect(stub.syncActiveEditorDecorations).not.toHaveBeenCalled();
	});
});

it("refreshes Pending edits on a Radial Timeline book change while leaving the pinned target alone", () => {
	const refresh = vi.fn();
	const view = Object.assign(Object.create(PendingEditsPanel.prototype) as PendingEditsPanel, { refresh });
	const activeBookId = vi.fn().mockReturnValueOnce("A").mockReturnValue("B");
	const stub = {
		app: { workspace: { getLeavesOfType: () => [{ view }] } },
		radialBookGoals: { activeBookId },
		getManuscriptTarget: () => ({ kind: "note" }),
		followManuscriptScope: vi.fn(),
		refreshPendingEditsPanels: Reflect.get(EditorialistPlugin.prototype, "refreshPendingEditsPanels") as () => void,
		registerInterval: vi.fn(),
	};
	const setInterval = vi.fn();
	vi.stubGlobal("window", { setInterval });
	try {
		(Reflect.get(EditorialistPlugin.prototype, "watchRadialBook") as () => void).call(stub);
		const tick = setInterval.mock.calls[0]![0] as () => void;
		tick();
		tick();
		expect(refresh).toHaveBeenCalledOnce();
		expect(stub.followManuscriptScope).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("opens a Studio edit in its own tab once and reuses that scene on subsequent jumps", async () => {
	const path = "Book/3 First Ball.md";
	const leaf = (file: string) => ({ getViewState: () => ({ state: { file } }) });
	const existing = leaf(path);
	const leaves = [leaf("Other book/3 First Ball.md")];
	const workspace = {
		getLeavesOfType: () => leaves,
		revealLeaf: vi.fn(), setActiveLeaf: vi.fn(),
		openLinkText: vi.fn(async () => { leaves.push(existing); }),
	};
	const selectSuggestion = vi.fn();
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	Object.assign(plugin, {
		app: { workspace }, sessionOrchestrator: { parseReviewContext: vi.fn() },
		getNoteContextByPath: () => ({ filePath: path }), reviewActions: { selectSuggestion },
		getCurrentReviewSession: () => ({ notePath: path, suggestions: [{ id: "edit" }] }),
	});
	await plugin.openReviewSuggestion(path, "edit", "studio");
	await plugin.openReviewSuggestion(path, "edit", "studio");
	expect(workspace.openLinkText).toHaveBeenCalledExactlyOnceWith(path, "", true);
	expect(workspace.revealLeaf).toHaveBeenCalledWith(existing);
	expect(workspace.setActiveLeaf).toHaveBeenCalledWith(existing, { focus: true });
	expect(selectSuggestion).toHaveBeenCalledTimes(2);
});

it("preserves Writing Studio when Word import starts a guided review without an explicit origin", async () => {
	const path = "Book/3 First Ball.md";
	let type = "radial-timeline-writing-studio";
	const workspace = {
		getMostRecentLeaf: () => ({ view: { getViewType: () => type } }),
		getLeavesOfType: () => [],
		openLinkText: vi.fn(),
	};
	const openSceneNote = vi.fn();
	const plugin = Object.create(EditorialistPlugin.prototype) as EditorialistPlugin;
	Object.assign(plugin, {
		app: { workspace }, sessionOrchestrator: { parseReviewContext: vi.fn() },
		getNoteContextByPath: () => ({ filePath: path }), openSceneNote,
	});
	await plugin.startOrResumeReviewForNote(path);
	expect(workspace.openLinkText).toHaveBeenCalledExactlyOnceWith(path, "", true);
	expect(openSceneNote).not.toHaveBeenCalled();

	type = "markdown";
	await plugin.startOrResumeReviewForNote(path);
	expect(openSceneNote).toHaveBeenCalledExactlyOnceWith(path);
	expect(workspace.openLinkText).toHaveBeenCalledTimes(1);
});
