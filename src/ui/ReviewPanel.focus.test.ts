// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewSession, ReviewSuggestion } from "../models/ReviewSuggestion";
import type EditorialistPlugin from "../main";
import { ReviewPanel } from "./ReviewPanel";

// Obsidian makes the panel the active leaf on the mousedown that focuses it,
// before mouseup. A repaint in that gap replaces the element under the
// pointer, and the click that focused the panel never arrives. These tests
// render the real panel and send the leaf change the way Obsidian does.

vi.mock("obsidian", async () => ({
	...await import("../../tests/mocks/obsidianDom"),
	Menu: class {},
	DropdownComponent: class {},
}));

const SCENE_8 = "Book/8 Netherfield Dinner.md";

function copyEdit(id: string, entryIndex: number, original: string, revised: string): ReviewSuggestion {
	return {
		id,
		status: "pending",
		operation: "edit",
		executionMode: "direct",
		contributor: { id: "c", displayName: "Morgan Lee", kind: "human", reviewerType: "editor", resolutionStatus: "verified", suggestedReviewerIds: [], raw: { displayName: "Morgan Lee" } },
		source: { blockIndex: 0, entryIndex },
		location: {},
		payload: { original, revised },
		// SAFE: test fixture; the copy-edit list reads only these fields.
	} as unknown as ReviewSuggestion;
}

function mount(session: ReviewSession | null, selected: string | null = null) {
	let activePath = SCENE_8;
	const leafChange: Array<() => void> = [];
	const ticks = new Map<string, boolean>();
	const setCopyEditTick = vi.fn((key: string, ticked: boolean) => void ticks.set(key, ticked));
	const app = {
		vault: { on: () => ({}) },
		workspace: {
			on: (name: string, callback: () => void) => {
				if (name === "active-leaf-change") leafChange.push(callback);
				return {};
			},
			getActiveFile: () => ({ path: activePath }),
		},
	};
	const plugin = {
		getCurrentReviewSession: () => session,
		getSelectedSuggestionId: () => selected,
		getReviewNoteText: () => null,
		canJumpToSuggestionTarget: () => false,
		canJumpToSuggestionAnchor: () => false,
		canJumpToSuggestionSource: () => true,
		canMarkSuggestionRewritten: () => true,
		canAcceptSuggestion: () => false,
		copyTextToClipboard: vi.fn(),
		getCompletedSweepPanelState: () => null,
		getPostCompletionIdleState: () => null,
		getNextLogicalReviewLaunchTarget: () => null,
		getGuidedSweepHandoffState: () => null,
		getPanelOnlyReviewState: () => null,
		getReviewPanelHeaderDetails: () => ({ summary: "" }),
		getReviewStateOverview: () => null,
		collectEditMatrix: async () => ({ scenes: [], startedAt: 0, rounds: [] }),
		getSweepRegistryEntries: () => [],
		getSortedReviewerProfiles: () => [],
		getReviewerProfile: () => null,
		getActiveBookScopeInfo: () => ({ label: "Book" }),
		getManuscriptFiles: () => [],
		getSceneRelevanceContext: () => null,
		canApplySuggestionInReviewAllMode: () => true,
		pendingEdits: { getPendingEditsSummary: () => null },
		contributors: { getProfiles: () => [], canSaveReviewerAlias: () => false },
		reviewActions: {
			getUndoableCopyEdits: () => null,
			getCopyEditTick: (key: string) => ticks.get(key),
			getCopyEditHistory: () => null,
			setCopyEditTick,
			selectSuggestion: vi.fn(async () => {}),
		},
	};
	// SAFE: the panel reaches the plugin and app only through the members stubbed above.
	const panel = new ReviewPanel({ app } as never, plugin as unknown as EditorialistPlugin);
	const focusLeaf = (): void => leafChange.forEach((callback) => callback());
	const openScene = (path: string): void => {
		activePath = path;
		focusLeaf();
	};
	return { panel, plugin, focusLeaf, openScene, setCopyEditTick };
}

beforeEach(() => document.body.replaceChildren());

describe("the review panel taking focus", () => {
	it("keeps the ticked list in place, so the first click on a tick box lands", async () => {
		const session: ReviewSession = {
			notePath: SCENE_8,
			hasReviewBlock: true,
			parsedAt: 0,
			memos: [],
			suggestions: [copyEdit("s1", 0, "a favourable view", "a favorable view"), copyEdit("s2", 1, "her ancles", "her ankles")],
		};
		const { panel, focusLeaf, setCopyEditTick } = mount(session);
		await panel.onOpen();
		const box = panel.contentEl.querySelector<HTMLInputElement>(".editorialist-copyedits__check");
		expect(box?.checked).toBe(true);

		focusLeaf();

		expect(panel.contentEl.querySelector(".editorialist-copyedits__check")).toBe(box);
		box!.click();
		expect(setCopyEditTick).toHaveBeenCalledWith(`${SCENE_8}::a favourable view::a favorable view`, false);
	});

	it("keeps the panel in place when no review is open, so Import opens on the first click", async () => {
		const { panel, focusLeaf } = mount(null);
		await panel.onOpen();
		const importButton = panel.contentEl.querySelector(".editorialist-panel__import");
		expect(importButton).not.toBeNull();

		focusLeaf();

		expect(importButton?.isConnected).toBe(true);
		expect(panel.contentEl.querySelector(".editorialist-panel__import")).toBe(importButton);
	});

	it("still redraws when the author moves to another scene", async () => {
		const { panel, openScene } = mount(null);
		await panel.onOpen();
		const importButton = panel.contentEl.querySelector(".editorialist-panel__import");

		openScene("Book/9 Elizabeth at Netherfield.md");

		expect(importButton?.isConnected).toBe(false);
		expect(panel.contentEl.querySelector(".editorialist-panel__import")).not.toBeNull();
	});
});

describe("individual line edits", () => {
	async function render(...suggestions: ReviewSuggestion[]) {
		const result = mount({ notePath: SCENE_8, hasReviewBlock: true, parsedAt: 0, memos: [], suggestions }, "s1");
		await result.panel.onOpen();
		return { root: result.panel.contentEl, plugin: result.plugin };
	}

	it("copies the proposed text without selecting the row or writing prose", async () => {
		const { root, plugin } = await render(copyEdit("s1", 0, "a favourable view", "a favorable view"));
		const button = root.querySelector<HTMLButtonElement>(".editorialist-suggestion__passage-action");
		expect(button?.textContent).toBe("Copy");
		button!.click();
		expect(plugin.copyTextToClipboard).toHaveBeenCalledWith("a favorable view", expect.any(String), expect.any(String));
		expect(plugin.reviewActions.selectSuggestion).not.toHaveBeenCalled();
	});

	it.each(["expand", "condense"] as const)("renders %s advice without placeholder prose or a copy button", async operation => {
		const { root } = await render({
			...copyEdit("s1", 0, "", ""), operation, executionMode: "advisory",
			payload: { target: "Darcy nodded." }, why: "Give him a moment.",
			location: { target: { text: "Darcy nodded.", matchType: "exact", startOffset: 0, endOffset: 13 } },
		});
		expect(root.querySelector(".editorialist-suggestion__label-icon")?.getAttribute("data-icon")).toBe("pencil");
		expect(root.querySelectorAll(".editorialist-suggestion__prose")).toHaveLength(1);
		expect(root.querySelector(".editorialist-suggestion__passage-action")).toBeNull();
		expect(root.textContent).toContain("Give him a moment.");
		expect(root.textContent).toContain("Mark as rewritten");
	});

	it("keeps the destination legible when it cannot be located and other rows closed until chosen", async () => {
		const { root, plugin } = await render({
			...copyEdit("s1", 0, "", ""), operation: "move", status: "unresolved",
			payload: { target: "She waited.", placement: "after", anchor: "The bell rang." },
			location: { target: { text: "She waited.", matchType: "exact", startOffset: 0, endOffset: 11 } },
		}, { ...copyEdit("s2", 1, "", ""), operation: "cut", payload: { target: "He left." } });
		expect(root.textContent).toContain("Place after");
		expect(root.textContent).toContain("The bell rang.");
		expect(root.querySelector(".editorialist-suggestion__passage-action")).toBeNull();
		const row = root.querySelector<HTMLButtonElement>(".editorialist-suggestion__summary");
		row!.focus();
		expect(root.querySelectorAll(".editorialist-suggestion__footer")).toHaveLength(1);
		row!.click();
		expect(plugin.reviewActions.selectSuggestion).toHaveBeenCalledWith("s2");
	});

	it("closes the navigation menu across scenes with matching local ids", async () => {
		const scene = { notePath: SCENE_8, hasReviewBlock: true, parsedAt: 0, memos: [], suggestions: [copyEdit("s1", 0, "a", "b")] };
		const { panel } = mount(scene, "s1");
		await panel.onOpen();
		panel.contentEl.querySelector<HTMLButtonElement>(".editorialist-suggestion__footer-actions [aria-expanded]")!.click();
		expect(panel.contentEl.querySelector(".editorialist-reviewer-picker")).not.toBeNull();
		scene.notePath = "Book/9 Elizabeth at Netherfield.md";
		panel.render();
		expect(panel.contentEl.querySelector(".editorialist-reviewer-picker")).toBeNull();
	});

	it.each([
		"Match found once differences in quotes, dashes, spacing or italics were set aside.",
		"Your italics and bold stay in place when you apply.",
		"Anchored via (append) directive at scene end.",
	])("preserves the matcher explanation for an applicable edit – %s", async (reason) => {
		const edit = copyEdit("s1", 0, "She paused.", "She waited.");
		edit.location.primary = { text: "She paused.", matchType: "exact", reason };
		const { panel, plugin } = mount({ notePath: SCENE_8, hasReviewBlock: true, parsedAt: 0, memos: [], suggestions: [edit] }, "s1");
		plugin.canAcceptSuggestion = () => true;
		await panel.onOpen();
		expect(panel.contentEl.textContent).toContain(reason);
		expect(panel.contentEl.textContent).toContain("Use Apply");
		expect(panel.contentEl.textContent).not.toContain("replace the original");
	});

	it("labels a resolved append as an insertion", async () => {
		const edit = copyEdit("s1", 0, "She paused.", "She paused.\n\nHe left.");
		edit.parsedParts = ["(end)", "(append) He left."];
		const { root } = await render(edit);
		expect(root.querySelector(".editorialist-suggestion__meta strong")?.textContent).toBe("Insert");
	});

	it.each([
		["(insert after missing phrase) She left.", "Insert"],
		["(insert before missing phrase) She left.", "Insert"],
		["(prepend) She left.", "Insert"],
		["(append) She left.", "Insert"],
		["(insert before) She left.", "Replace"],
		["(Later that afternoon) She left.", "Replace"],
	])("labels unresolved instructions without guessing from parentheses – %s", async (revised, label) => {
		const edit = copyEdit("s1", 0, "(the lane)", revised);
		edit.location.primary = { text: "(the lane)", matchType: "none", reason: "Text not found in the manuscript." };
		const { root } = await render(edit);
		expect(root.querySelector(".editorialist-suggestion__meta strong")?.textContent).toBe(label);
		expect(root.textContent).not.toContain("Use Apply");
	});

	it("explains a failed check when the quotation is present", async () => {
		const edit = copyEdit("s1", 0, "She paused.", "She paused.");
		const reason = "Original and revised text are identical. Check this suggestion.";
		edit.location.primary = { text: "She paused.", matchType: "none", reason };
		const { root } = await render(edit);
		expect(root.textContent).toContain(reason);
		expect(root.textContent).not.toContain("Passage not found");
	});

	it("distinguishes a missing quotation from evidence of a prior revision", async () => {
		const edit = copyEdit("s1", 0, "She paused.", "She waited.");
		edit.location.primary = { text: "She paused.", matchType: "none" };
		const { root } = await render(edit);
		expect(root.textContent).toContain("Passage not found");
		expect(root.textContent).not.toContain("Already revised");
		expect(root.querySelector(".editorialist-panel__reconcile")).toBeNull();
	});
});
