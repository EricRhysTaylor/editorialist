import { setAccessibleLabel } from "./primitives/AccessibleLabel";
import { panelHeaderSignature, renderPanelHeader } from "./primitives/PanelHeader";
import { FuzzySuggestModal, ItemView, Notice, TFile, debounce, setIcon, type Debouncer, type WorkspaceLeaf } from "obsidian";
import type EditorialistPlugin from "../main";
import { EDITORIALIST_ICON_ID } from "./EditorialistLogoIcon";
import type { PendingEditsSummary } from "../orchestrators/PendingEditsCoordinator";
import type { ResolvedMarkerTask } from "../services/MarkerTasks";
import { EditMatrixSlot } from "./EditMatrixSlot";
import { pendingEditScenes } from "./PendingEditDots";
import { renderPendingMarkerTasksSection } from "./PendingMarkerTasksSection";
import type { EditMatrixSubset } from "./primitives/EditMatrix";

export const PENDING_EDITS_PANEL_VIEW_TYPE = "editorialist-pending-edits-panel";

const PENDING_EDITS: EditMatrixSubset = { title: "Pending edits", keep: () => true };

// Standalone hub for the cross-book pending-edits queue: an aggregate summary,
// a browsable per-scene list, and launchers into the review sweep. A peer mode
// of the review and editorialism views, swapped in the same leaf.
export class PendingEditsPanel extends ItemView {
	private summary: PendingEditsSummary | null = null;
	private markerTasks: ResolvedMarkerTask[] = [];
	private markerTaskBookTitle: string | null = null;
	private unsubscribeMarkerTasks: (() => void) | null = null;
	private refreshRun = 0;
	// What the panel last drew; see refresh.
	private shownSignature: string | null = null;
	private refreshDebounced: Debouncer<[], void> | null = null;
	private readonly editMatrix: EditMatrixSlot;

	constructor(leaf: WorkspaceLeaf, private readonly plugin: EditorialistPlugin) {
		super(leaf);
		this.editMatrix = new EditMatrixSlot(plugin, () => Promise.resolve({ scenes: pendingEditScenes(this.summary), startedAt: 0, rounds: [] }));
	}

	getViewType(): string {
		return PENDING_EDITS_PANEL_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Pending edits";
	}

	getIcon(): string {
		return EDITORIALIST_ICON_ID;
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("editorialist-pending-panel");

		const markerTasks = this.plugin.markerTasksV1;
		this.refreshDebounced = debounce(() => void this.refresh(), 600);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file instanceof TFile && (file.extension === "md" || markerTasks.isPrivateTaskPath(file.path))) {
					this.refreshDebounced?.();
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (file instanceof TFile && markerTasks.isPrivateTaskPath(file.path)) {
					this.refreshDebounced?.();
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFile && (file.extension === "md" || markerTasks.isPrivateTaskPath(file.path))) {
					this.refreshDebounced?.();
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (
					(file instanceof TFile && file.extension === "md") ||
					markerTasks.isPrivateTaskPath(file.path) ||
					markerTasks.isPrivateTaskPath(oldPath)
				) {
					this.refreshDebounced?.();
				}
			}),
		);
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf === this.leaf) {
					void this.refresh();
				}
			}),
		);
		this.unsubscribeMarkerTasks?.();
		this.unsubscribeMarkerTasks = markerTasks.onChange(() => {
			void this.refresh();
		});

		await this.refresh();
	}

	async onClose(): Promise<void> {
		// registerEvent stops new modify events on unload, but a refresh already
		// queued inside the debounce window would still fire against the
		// detached view — cancel it.
		this.refreshDebounced?.cancel();
		this.unsubscribeMarkerTasks?.();
		this.unsubscribeMarkerTasks = null;
	}

	// Reads the queue again, but repaints only when what the panel shows has
	// changed. Taking focus refreshes it, and Obsidian moves focus on the
	// mousedown, before mouseup: a repaint then replaced the pressed button and
	// that first click never arrived.
	async refresh(): Promise<void> {
		const run = ++this.refreshRun;
		const markerTasks = this.plugin.markerTasksV1;
		let tasks: ResolvedMarkerTask[] = [];
		let activeBookTitle: string | null = null;
		// The edits, the tasks and the heading are read one after another, and the
		// author can switch books in between. Read again until all are of one book;
		// private tasks never show among another book's edits.
		for (let attempt = 0; attempt < 3; attempt++) {
			const bookId = markerTasks.getActiveBookId();
			if (this.plugin.getManuscriptTarget()?.kind === "radial") await this.plugin.refreshActiveBookScope();
			await this.plugin.pendingEdits.refreshPendingEditsSummary({ force: true });
			try {
				[tasks, activeBookTitle] = await Promise.all([
					markerTasks.listForActiveBook(),
					markerTasks.resolveActiveBookTitle(),
				]);
			} catch (error) {
				console.error("Editorialist: failed to load private marker tasks", error);
			}
			if (run !== this.refreshRun) {
				return;
			}
			// Null when Radial Timeline could not give any edits: then none show.
			const editsBookId = this.plugin.pendingEdits.getSourceBookId();
			if (bookId === markerTasks.getActiveBookId() && (editsBookId === null || editsBookId === bookId)) break;
			tasks = [];
			activeBookTitle = null;
		}
		this.summary = this.plugin.pendingEdits.getPendingEditsSummary();
		this.markerTasks = tasks;
		this.markerTaskBookTitle = activeBookTitle;
		const signature = this.renderSignature();
		if (signature === this.shownSignature) {
			return;
		}
		this.shownSignature = signature;
		this.render();
	}

	private renderSignature(): string {
		const summary = this.summary;
		return JSON.stringify({
			header: panelHeaderSignature(this.plugin, this.sourceBookLabel()),
			unavailable: this.plugin.pendingEdits.getUnavailableReason(),
			summary: summary && {
				segmentCount: summary.segmentCount,
				sceneCount: summary.sceneCount,
				scenes: summary.scenes.map((scene) => [scene.scenePath, scene.title, scene.count, scene.firstExcerpt, scene.segments]),
			},
			markerTasks: this.markerTasks.map((task) => [
				task.id,
				task.bookFolder,
				task.sceneValid,
				task.sceneId,
				task.sceneTitle,
				task.text,
				task.sourceLabel,
				task.status,
			]),
		});
	}

	private render(): void {
		this.contentEl.empty();
		const shell = this.contentEl.createDiv({ cls: "editorialist-pending-panel__shell" });
		this.renderHeader(shell);

		const summary = this.summary;
		const hasFrontmatterEdits = Boolean(summary && summary.segmentCount > 0);
		const hasMarkerTasks = this.markerTasks.length > 0;
		const unavailable = this.plugin.pendingEdits.getUnavailableReason();

		if (!hasFrontmatterEdits && !hasMarkerTasks) {
			if (unavailable) {
				shell.createDiv({ cls: "editorialist-pending-panel__empty", text: unavailable });
			} else {
				this.renderEmpty(shell);
			}
			return;
		}

		if (hasFrontmatterEdits && summary) {
			this.renderSummary(shell, summary);
			this.editMatrix.mount(shell.createDiv({ cls: "editorialist-matrix-slot" }), { subset: PENDING_EDITS });
			this.renderSceneList(shell, summary);
		} else if (unavailable) {
			shell.createDiv({ cls: "editorialist-pending-panel__empty", text: unavailable });
		}

		if (hasMarkerTasks) {
			renderPendingMarkerTasksSection(shell, this.markerTasks, {
				onComplete: (task) => this.completeMarkerTask(task),
				onOpenScene: (task) => this.openMarkerTaskScene(task),
			});
		}
	}

	private async completeMarkerTask(task: ResolvedMarkerTask): Promise<void> {
		try {
			await this.plugin.markerTasksV1.complete({
				bookFolder: task.bookFolder,
				markerId: task.markerId,
			});
			await this.refresh();
		} catch (error) {
			console.error("Editorialist: failed to complete private marker task", error);
			new Notice("Could not complete that task.");
			throw error;
		}
	}

	private async openMarkerTaskScene(task: ResolvedMarkerTask): Promise<void> {
		if (!task.sceneValid) {
			const tasks = this.plugin.markerTasksV1;
			const choices = await tasks.relinkChoices(task);
			if (!choices.length) {
				new Notice("No scenes with unique IDs are available in this book.");
				return;
			}
			const picker = new class extends FuzzySuggestModal<{ id: string; title: string }> {
				getItems() { return choices; }
				getItemText(item: { title: string }): string { return item.title; }
				onChooseItem(item: { id: string }): void {
					void tasks.relink(task, item.id).catch(() => new Notice("The book, task or scene changed. Check Pending edits."));
				}
			}(this.app);
			picker.setPlaceholder("Choose a scene for this private task only");
			picker.open();
			return;
		}
		const opened = await this.plugin.markerTasksV1.openScene(task.bookFolder, task.sceneId);
		if (!opened) {
			new Notice("Could not open that scene.");
		}
	}

	private renderHeader(parent: HTMLElement): void {
		renderPanelHeader(parent, this.plugin, PENDING_EDITS_PANEL_VIEW_TYPE, "Pending edits", this.sourceBookLabel());
	}

	// Pending edits are read from Radial Timeline's active book, whatever the
	// manuscript target is. A target that follows Radial Timeline names that
	// same book, so its button stays. Any other target (a pinned note, a folder)
	// named itself above another book's edits; the header then names the book
	// the list came from instead.
	private sourceBookLabel(): string | undefined {
		if (this.plugin.getManuscriptTarget()?.kind === "radial") {
			return undefined;
		}
		const book = this.plugin.pendingEdits.getSourceBookTitle() ?? this.markerTaskBookTitle;
		return book ? `${book} · Radial Timeline` : undefined;
	}

	private renderEmpty(parent: HTMLElement): void {
		const empty = parent.createDiv({ cls: "editorialist-pending-panel__empty" });
		empty.createDiv({ cls: "editorialist-pending-panel__empty-title", text: "No pending edits" });
		empty.createDiv({
			cls: "editorialist-pending-panel__empty-copy",
			text: "Your revision notes and Inquiry follow-ups appear here, grouped by scene.",
		});
	}

	private renderSummary(parent: HTMLElement, summary: PendingEditsSummary): void {
		const card = parent.createDiv({ cls: "editorialist-pending-panel__summary" });
		const metrics = card.createDiv({ cls: "editorialist-pending-panel__metrics" });
		metrics.setText(`${summary.segmentCount} pending ${summary.segmentCount === 1 ? "edit" : "edits"} · ${summary.sceneCount} ${summary.sceneCount === 1 ? "scene" : "scenes"}`);

		const button = card.createEl("button", {
			cls: "editorialist-pending-panel__review-all",
			attr: { type: "button" },
		});
		setIcon(button.createSpan({ cls: "editorialist-pending-panel__review-all-icon" }), "play");
		button.createSpan({ text: "Review all pending edits" });
		button.addEventListener("click", () => {
			void this.plugin.pendingEdits.startPendingEditsReview();
		});
	}

	private renderSceneList(parent: HTMLElement, summary: PendingEditsSummary): void {
		const list = parent.createDiv({ cls: "editorialist-pending-panel__list" });
		for (const scene of summary.scenes) {
			const row = list.createEl("button", {
				cls: "editorialist-pending-panel__row",
				attr: { type: "button" },
			});
			setAccessibleLabel(row, `Review pending edits in ${scene.title}`);
			const head = row.createDiv({ cls: "editorialist-pending-panel__row-head" });
			head.createDiv({ cls: "editorialist-pending-panel__row-title", text: scene.title });
			head.createSpan({ cls: "editorialist-pending-panel__row-count", text: `${scene.count}` });
			if (scene.firstExcerpt) {
				row.createDiv({ cls: "editorialist-pending-panel__row-excerpt", text: scene.firstExcerpt });
			}
			const scenePath = scene.scenePath;
			row.addEventListener("click", () => {
				void this.plugin.pendingEdits.startPendingEditsReviewForScene(scenePath);
			});
		}
	}
}
