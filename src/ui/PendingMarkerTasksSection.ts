import { setIcon } from "obsidian";
import type { ResolvedMarkerTask } from "../services/MarkerTasks";
import { setHoverLabel } from "./primitives/AccessibleLabel";

export interface PendingMarkerTasksActions {
	onComplete(task: ResolvedMarkerTask): Promise<void>;
	onOpenScene(task: ResolvedMarkerTask): Promise<void>;
}

/**
 * Renders opt-in private marker revision tasks inside Pending Edits using the
 * panel's existing card, row, and icon-button styles. Shows only the author's
 * task wording, validated scene title, and private source label — never vault
 * paths or quoted manuscript prose.
 */
export function renderPendingMarkerTasksSection(
	parent: HTMLElement,
	tasks: readonly ResolvedMarkerTask[],
	actions: PendingMarkerTasksActions,
): void {
	if (tasks.length === 0) {
		return;
	}

	const card = parent.createDiv({
		cls: "editorialist-panel__review-state editorialist-panel__review-state--upnext",
	});

	const header = card.createDiv({ cls: "editorialist-panel__review-state-header" });
	setIcon(header.createSpan({ cls: "editorialist-panel__review-state-title-icon" }), "bookmark");
	header.createSpan({ cls: "editorialist-panel__review-state-title", text: "Private tasks" });
	header.createSpan({
		cls: "editorialist-panel__review-state-summary",
		text: `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`,
	});

	for (const task of tasks) {
		const row = card.createDiv({ cls: "editorialist-project__row" });

		const completeButton = row.createEl("button", {
			cls: "clickable-icon editorialist-project__icon-button editorialist-project__check",
			attr: { type: "button", "aria-pressed": "false" },
		});
		setIcon(completeButton, "circle");
		setHoverLabel(completeButton, "Mark private task complete");
		completeButton.addEventListener("click", () => {
			if (completeButton.disabled) {
				return;
			}
			completeButton.disabled = true;
			void actions.onComplete(task).catch(() => {
				completeButton.disabled = false;
			});
		});

		const main = row.createDiv({ cls: "editorialist-project__row-main" });
		main.createDiv({ cls: "editorialist-project__row-title", text: task.text });

		const meta = main.createDiv({ cls: "editorialist-project__row-meta" });
		meta.createSpan({ text: `${task.sceneTitle} · ` });
		meta.createSpan({ text: task.sourceLabel });

		const rowActions = row.createDiv({ cls: "editorialist-project__row-actions" });
		const openButton = rowActions.createEl("button", {
			cls: "clickable-icon editorialist-project__icon-button",
			attr: { type: "button" },
		});
		setIcon(openButton, task.sceneValid ? "arrow-up-right" : "link");
		setHoverLabel(openButton, task.sceneValid ? `Open ${task.sceneTitle}` : "Link private task to a scene");
		openButton.addEventListener("click", () => {
			void actions.onOpenScene(task);
		});
	}
}
