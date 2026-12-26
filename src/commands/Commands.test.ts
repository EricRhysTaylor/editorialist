import { describe, expect, it } from "vitest";
import type { Command, Editor, MarkdownView } from "obsidian";
import type EditorialistPlugin from "../main";
import { registerCommands } from "./Commands";

describe("localized command registration preserves the command contract", () => {
	it("registers the expected command IDs, English names, order and delegation", () => {
		const commands: Command[] = [];
		const invoked: string[] = [];
		const host = {
			addCommand: (command: Command) => { commands.push(command); },
			...Object.fromEntries([
				"openTodayPanel", "openAuthorPlanner", "openRevisionPlanPanel", "openEditorialProjectWorkspace",
				"openEditorialistModal", "openReviewPanel", "openEditorialismPanel", "openPendingEditsPanel",
				"endCurrentReviewRound", "rescanReviewBlocks", "insertAuthorQuery", "openEditorResponse"
			].map(method => [method, () => { invoked.push(method); }])),
			pendingEdits: { startPendingEditsReview: () => { invoked.push("startPendingEditsReview"); } },
			cutFiles: { backupSelectionToCutFile: () => { invoked.push("backupSelectionToCutFile"); } },
			anchors: {
				anchorSelectionToEditorialismItem: () => { invoked.push("anchorSelectionToEditorialismItem"); },
				goToNextEditorialismAnchor: () => { invoked.push("goToNextEditorialismAnchor"); },
				markCurrentEditorialismAnchorProcessed: () => { invoked.push("markCurrentEditorialismAnchorProcessed"); }
			}
		};
		registerCommands(host as unknown as EditorialistPlugin); // SAFE: registration only needs the delegates above.
		expect(commands.map(command => [command.id, command.name])).toEqual([
			["move-reviews-out-of-scenes", "Move review batches out of scenes"],
			["manage-separate-reviews", "Archive or restore a separate review"],
			["open-today", "Open today"],
			["open-author-planner", "Open author planner"],
			["open-revision-plan", "Open editor engagement"],
			["open-editorial-project-workspace", "Open editorial project in sidebar"],
			["open-review-launcher", "Open review launcher"],
			["open-review-panel", "Open line edits"],
			["open-editorialism-panel", "Open editorialisms"],
			["open-pending-edits-panel", "Open pending edits"],
			["review-pending-edits", "Review pending edits in active book"],
			["end-current-review-round", "Clear feedback from scenes"],
			["rescan-review-blocks", "Rescan review blocks for cleanup"],
			["backup-selection-to-cut-file", "Copy selection to cut file"],
			["insert-author-query", "Insert author query"],
			["respond-to-editor", "Write your response to the editor"],
			["anchor-selection-to-editorialism", "Anchor selection to editorialism directive"],
			["go-to-next-anchor", "Go to next unprocessed anchor"],
			["mark-anchor-processed", "Mark anchor processed and go to next"]
		]);
		for (const command of commands.slice(0, 2)) {
			expect(command.checkCallback?.(true)).toBe(false);
		}
		Object.assign(host, {
			moveReviewsOutOfScenes: async () => { invoked.push("move"); },
			manageSeparateReviews: async () => { invoked.push("manage"); },
		});
		for (const command of commands) {
			if (command.checkCallback) {
				expect(command.checkCallback(true)).toBe(true);
				command.checkCallback(false);
			}
			command.callback?.();
			// These callbacks deliberately re-read live context on the host; arguments are unused.
			command.editorCallback?.({} as Editor, {} as MarkdownView);
		}
		expect(invoked).toEqual([
			"move", "manage",
			"openTodayPanel", "openAuthorPlanner", "openRevisionPlanPanel", "openEditorialProjectWorkspace",
			"openEditorialistModal", "openReviewPanel", "openEditorialismPanel", "openPendingEditsPanel",
			"startPendingEditsReview", "endCurrentReviewRound", "rescanReviewBlocks",
			"backupSelectionToCutFile", "insertAuthorQuery", "openEditorResponse", "anchorSelectionToEditorialismItem",
			"goToNextEditorialismAnchor", "markCurrentEditorialismAnchorProcessed"
		]);
	});
});
