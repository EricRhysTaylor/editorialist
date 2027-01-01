import type { ReviewSweepRegistryEntry } from "../models/ReviewImport";
import type { GuidedSweepState, ReviewStore } from "../state/ReviewStore";
import type { ReviewRegistryService } from "./ReviewRegistryService";

interface ReviewWorkflowHost {
	isReviewTargetPath?(path: string): boolean;
	/** Whether the note is there and was not cut. */
	noteExists?(path: string): boolean;
	clearReviewSelection: () => Promise<void>;
	enterCompletedSweepAudit: () => Promise<void>;
	notify: (message: string) => void;
	openNoteForReview: (filePath: string) => Promise<void>;
	recordCompletedSceneRevision: (notePath: string, batchId: string) => Promise<{ from: number; to: number } | null>;
}

export class ReviewWorkflowService {
	private transitionInProgress = false;

	constructor(
		private readonly store: ReviewStore,
		private readonly registry: ReviewRegistryService,
		private readonly host: ReviewWorkflowHost,
	) {}

	isTransitioning(): boolean {
		return this.transitionInProgress;
	}

	getCurrentBatchId(noteText: string, notePath: string): string | null {
		return this.registry.resolveCurrentBatchId(this.store.getGuidedSweep()?.batchId ?? null, noteText, notePath);
	}

	async syncCurrentNote(notePath: string): Promise<void> {
		const guidedSweep = this.store.getGuidedSweep();
		if (!guidedSweep) {
			return;
		}

		const currentNoteIndex = guidedSweep.notePaths.findIndex((candidate) => candidate === notePath);
		if (currentNoteIndex === -1) {
			return;
		}

		this.store.updateGuidedSweepCurrentNote(notePath);
		await this.registry.updateSweepRegistry(
			guidedSweep.batchId,
			{
				currentNotePath: notePath,
			},
			{ persist: true },
		);
	}

	async openExistingSweep(entry: ReviewSweepRegistryEntry): Promise<void> {
		// Deleted scenes stay in the pass's history. There is nothing to open in them.
		const every = entry.sceneOrder.length > 0 ? entry.sceneOrder : entry.importedNotePaths;
		const left = every.filter((path) => this.exists(path)), notePaths = left.length > 0 ? left : every;
		if (!this.checkTarget(notePaths)) return;
		const targetPath = entry.currentNotePath && (left.length === 0 || notePaths.includes(entry.currentNotePath)) ? entry.currentNotePath : notePaths[0];
		if (!targetPath) {
			return;
		}

		this.store.setGuidedSweep({
			batchId: entry.batchId,
			currentNoteIndex: Math.max(0, notePaths.findIndex((path) => path === targetPath)),
			notePaths,
			startedAt: entry.importedAt,
		});

		await this.openSweepNote(targetPath);
	}

	async startGuidedSweep(batchId: string, importedAt: number, notePaths: string[]): Promise<void> {
		if (!this.checkTarget(notePaths)) return;
		const [firstNotePath] = notePaths;
		if (!firstNotePath) {
			return;
		}

		this.store.setGuidedSweep({
			batchId,
			currentNoteIndex: 0,
			notePaths,
			startedAt: importedAt,
		});
		await this.registry.updateSweepRegistry(batchId, {
			currentNotePath: firstNotePath,
			sceneOrder: notePaths,
			status: "in_progress",
		});
		await this.openSweepNote(firstNotePath);
	}

	async advanceGuidedSweep(): Promise<void> {
		const guidedSweep = this.store.getGuidedSweep();
		if (!guidedSweep) {
			await this.host.clearReviewSelection();
			return;
		}

		if (!this.checkTarget(guidedSweep.notePaths.filter((path) => this.exists(path)))) return;
		const nextNoteIndex = this.nextNoteIndex(guidedSweep.notePaths, guidedSweep.currentNoteIndex);
		const nextNotePath = guidedSweep.notePaths[nextNoteIndex];
		if (!nextNotePath) {
			await this.finishGuidedSweep();
			return;
		}

		await this.countRevision(guidedSweep);

		await this.registry.updateSweepRegistry(guidedSweep.batchId, {
			currentNotePath: nextNotePath,
			status: "in_progress",
		});
		this.store.setGuidedSweep({
			...guidedSweep,
			currentNoteIndex: nextNoteIndex,
		});
		await this.openSweepNote(nextNotePath);
	}

	async finishGuidedSweep(): Promise<void> {
		const started = this.store.getGuidedSweep();
		if (!started) {
			return;
		}

		if (!this.checkTarget(started.notePaths.filter((path) => this.exists(path)))) return;
		// A sweep can only complete when no pending/deferred/unresolved items
		// remain (centralized rule in SweepCompletion). If the user reaches the
		// end of the guided navigation with work still open, stop the guided
		// run but leave the sweep in_progress so it can be resumed — do not
		// fabricate a "completed" state or open the completed-sweep audit.
		// A scene deleted or cut a moment ago is not in the inventory yet.
		await this.registry.syncSceneInventory();
		// The scan takes time, so the pass is checked again.
		const guidedSweep = this.store.getGuidedSweep();
		if (guidedSweep?.batchId !== started.batchId || !this.checkTarget(guidedSweep.notePaths.filter((path) => this.exists(path)))) return;
		if (!this.registry.isSweepRegistryComplete(guidedSweep.batchId)) {
			await this.registry.updateSweepRegistry(guidedSweep.batchId, {
				status: "in_progress",
			});
			this.store.setGuidedSweep(null);
			await this.host.clearReviewSelection();
			this.host.notify(
				"Sweep paused — pending, deferred, or unresolved items remain. Resolve them, then finish the sweep again.",
			);
			return;
		}

		await this.countRevision(guidedSweep);

		const entry = this.registry.getSweepRegistryEntry(guidedSweep.batchId);
		await this.registry.updateSweepRegistry(guidedSweep.batchId, {
			status: "completed",
		});
		this.store.setCompletedSweep({
			batchId: guidedSweep.batchId,
			completedAt: Date.now(),
			currentNoteIndex: guidedSweep.currentNoteIndex,
			notePaths: [...guidedSweep.notePaths],
			startedAt: guidedSweep.startedAt,
			hasSweepStart: true,
			totalSuggestions: entry?.totalSuggestions ?? 0,
		});
		this.store.setGuidedSweep(null);
		await this.host.enterCompletedSweepAudit();
		this.host.notify("Pass complete.");
	}

	/**
	 * Raises the scene's revision count, unless a scene of the pass is gone: Obsidian
	 * writes every property again to do it, and drops the author's comments there.
	 */
	private async countRevision({ batchId, notePaths, currentNoteIndex }: GuidedSweepState): Promise<void> {
		const path = notePaths[currentNoteIndex], order = this.registry.getSweepRegistryEntry(batchId)?.sceneOrder ?? [];
		if (!path || ![...notePaths, ...order].every((each) => this.exists(each))) return;
		const update = await this.host.recordCompletedSceneRevision(path, batchId);
		if (update) this.host.notify(`Revision count updated: ${update.from} → ${update.to}`);
	}

	/** The next scene of a pass that is still in the manuscript, or -1. */
	nextNoteIndex(notePaths: readonly string[], from: number): number {
		return notePaths.findIndex((path, index) => index > from && this.exists(path) && (this.host.isReviewTargetPath?.(path) ?? true));
	}

	private exists(path: string): boolean {
		return this.host.noteExists?.(path) ?? true;
	}

	private checkTarget(paths: readonly string[]): boolean {
		if (this.host.isReviewTargetPath && paths.some((path) => !this.host.isReviewTargetPath!(path))) {
			this.host.notify("This pass includes notes outside the manuscript target. Choose its manuscript before continuing.");
			return false;
		}
		return true;
	}

	private async openSweepNote(filePath: string): Promise<void> {
		if (!this.checkTarget([filePath])) return;
		this.transitionInProgress = true;
		try {
			await this.host.openNoteForReview(filePath);
		} finally {
			this.transitionInProgress = false;
		}
	}
}
