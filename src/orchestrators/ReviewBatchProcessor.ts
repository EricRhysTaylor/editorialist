import { removeEditorialismFromText } from "../core/EditorialismImport";
import { saveOpenEditors } from "../services/SaveOpenEditors";
// Owns review-batch orchestration: clipboard load + inspect, duplicate-sweep
// detection, importing a batch (into routed notes or the active note),
// recording the imported batch, and the cleanup / reset paths. Extracted
// verbatim from EditorialistPlugin (main.ts) — notices, ordering, async
// behavior and error handling are byte-identical; main.ts is now only the
// composition root that instantiates this processor and delegates.
//
// The processor knows nothing about the plugin internals: every collaborator
// it needs (note contexts, the import engine, registry/workflow/store
// operations, persistence + refresh) is reached through the narrow
// ReviewBatchProcessorHost it is constructed with.

import { Notice, TFile, type App, type MarkdownView } from "obsidian";
import {
	REVIEW_BLOCK_FENCE,
	appendBlockToNote,
	createReviewBlock,
	findUnimportedReviewBlock,
	getReviewBlockFenceLabel,
	normalizeImportedReviewText,
	removeImportedReviewBlocks,
} from "../core/ReviewBlockFormat";
import { writeOpenNote } from "../core/OpenNoteText";
import { isReviewTemplateText } from "../core/ReviewTemplate";
import type { EditorialistChoiceModalOptions } from "../ui/EditorialistChoiceModal";
import type { BatchDecisionStats } from "../services/ReviewRegistryService";
import { buildDuplicateImportPrompt } from "../core/review/DuplicateImportPrompt";
import type { ActiveNoteImportResult, ClipboardReviewBatch } from "../ui/EditorialistModal";
import type { ImportEngine } from "../core/ImportEngine";
import {
	isExternalReviewPass,
	hasImportableEntries,
	type CompletedSweepState,
	type ReviewImportBatch,
	type ReviewImportNoteGroup,
	type ReviewSweepRegistryEntry,
	type ReviewSweepStatus,
} from "../models/ReviewImport";
import type { GuidedSweepState } from "../state/ReviewStore";

export interface BatchNoteContext {
	filePath: string;
	text: string;
	view: MarkdownView;
}

export interface ReviewBatchProcessorHost {
	readonly app: App;
	getImportEngine(): ImportEngine;
	isReviewTargetPath?(path: string): boolean;
	/** Changes when the manuscript target does, and at no other time. */
	getReviewTargetKey?(): string;
	getActiveNoteContext(): BatchNoteContext | null;
	getReviewNoteContext(): BatchNoteContext | null;
	getNoteContextByPath(filePath: string): BatchNoteContext | null;
	getResolvedCompletedSweepState(): CompletedSweepState | null;
	getGuidedSweep(): GuidedSweepState | null;
	setGuidedSweep(value: GuidedSweepState | null): void;
	persistContributorProfilesIfNeeded(): Promise<void>;
	savePluginData(): Promise<void>;
	resyncSessionForActiveNote(): void;
	refreshReviewPanel(): void;
	// Confirmation and duplicate-import prompts, reached through the host so
	// this module holds no runtime UI import.
	openChoiceModal<T extends string>(options: EditorialistChoiceModalOptions<T>): Promise<T | null>;
	// The check every clean-up of finished passes goes through; see main.ts.
	confirmPassCleanup(
		candidates: () => readonly string[],
		ask: (passes: readonly ReviewSweepRegistryEntry[]) => Promise<boolean>,
		nothingReady?: () => string,
	): Promise<string[]>;
	// registry
	findDuplicateSweep(batch: ReviewImportBatch): ReviewSweepRegistryEntry | null;
	recordImportedBatch(
		batch: ReviewImportBatch,
		importedGroups: ReviewImportNoteGroup[],
		status: ReviewSweepStatus,
		currentNotePath?: string,
	): Promise<void>;
	/** Saves what was accepted in a raw review block, under the batch it is about to be stamped with. `undo` forgets the batch again. */
	saveRawAcceptances(notePath: string, rawBlock: string, stampedBlock: string, noteText: string, batchId: string): { saved: Promise<void>; undo: () => void };
	isSeparateReviewPass?(batchId: string): boolean;
	getSweepRegistryEntry(batchId?: string): ReviewSweepRegistryEntry | null;
	updateSweepRegistry(
		batchId: string,
		updates: Partial<ReviewSweepRegistryEntry>,
		options?: { persist?: boolean },
	): Promise<void>;
	syncSceneInventory(): Promise<void>;
	formatRelativeTime(timestamp: number): string;
	// The registry's single implementation. The duplicate-import warning and
	// the Clean button must report the same counts, so neither may compute
	// its own.
	getBatchDecisionStats(batchId: string): BatchDecisionStats;
	resetBatchHistoryInRegistry(
		batchId: string,
	): Promise<{ removedDecisions: number; removedSignals: number; removedSweep: boolean }>;
	// workflow
	openExistingSweep(entry: ReviewSweepRegistryEntry): Promise<void>;
	startGuidedSweep(batchId: string, importedAt: number, notePaths: string[]): Promise<void>;
}

export interface CleanupOutcome {
	/** A target change or missing registry entry left this batch uncleaned. */
	skipped?: boolean;
	removedCount: number;
	/** Stamped blocks left in place because they carry no fence. See ReviewBlockFormat. */
	skippedUnfencedCount: number;
}

// Appended to every cleanup notice, wherever cleanup is triggered from. A stamped
// block with no fence cannot be removed safely — its end is a guess, and a wrong
// guess deletes manuscript prose — so a bare "Cleaned N" would tell the user the
// note is clear while a block is still sitting in it.
export function describeUnremovedBlocksSuffix(count: number): string {
	return count > 0 ? ` ${describeSkippedUnfencedBlocks(count)}` : "";
}

function describeSkippedUnfencedBlocks(count: number): string {
	return `${count} unfenced review block${count === 1 ? " was" : "s were"} left in place — ${count === 1 ? "it has" : "they have"} no closing fence, so remove ${count === 1 ? "it" : "them"} by hand.`;
}

export class ReviewBatchProcessor {
	constructor(private readonly host: ReviewBatchProcessorHost) {}

	async readClipboardText(): Promise<string | null> {
		if (!navigator.clipboard?.readText) {
			return null;
		}
		try {
			return await navigator.clipboard.readText();
		} catch {
			return null;
		}
	}

	async loadClipboardReviewBatch(): Promise<ClipboardReviewBatch | null> {
		const rawText = await this.readClipboardText();
		if (rawText === null) {
			return null;
		}

		try {
			// The user just clicked "Copy formatting instructions": the clipboard
			// holds the prompt, not a review. Treat it as empty so the launcher
			// keeps offering the copy/paste cards instead of an import.
			if (isReviewTemplateText(rawText)) {
				return null;
			}
			const normalizedText = normalizeImportedReviewText(rawText);
			if (!normalizedText) {
				return null;
			}

			const context = this.host.getActiveNoteContext();
			const batch = await this.host.getImportEngine().inspectBatch(normalizedText, {
				activeNotePath: context?.filePath,
			});
			await this.host.persistContributorProfilesIfNeeded();
			if (!hasImportableEntries(batch.summary)) {
				return null;
			}

			return {
				rawText: normalizedText,
				batch,
			};
		} catch {
			return null;
		}
	}

	// `onWritten` runs once the review blocks are in the scenes, before the
	// import is recorded, so a caller can tell a failure that left them there.
	async importReviewBatch(batch: ReviewImportBatch, startReview: boolean, afterImport?: () => Promise<void>, onWritten?: () => void): Promise<boolean> {
		if (!(await this.confirmDuplicateImport(batch))) {
			return false;
		}

		const importedGroups = await this.host.getImportEngine().importBatch(batch);
		if (importedGroups.length === 0) {
			new Notice("No review blocks were imported.");
			return false;
		}
		onWritten?.();

		await this.host.recordImportedBatch(batch, importedGroups, "in_progress");
		await afterImport?.();

		if (!startReview) {
			new Notice(
				this.host.getImportEngine().externalReviews
					? `Saved ${describeImportedEntries(importedGroups)} in Editorialist/Reviews. Your scenes are unchanged.`
					: `Imported ${describeImportedEntries(importedGroups)} into ${importedGroups.length} note${importedGroups.length === 1 ? "" : "s"}.`,
			);
		}

		if (!startReview) {
			return true;
		}

		await this.host.startGuidedSweep(
			batch.batchId,
			batch.createdAt,
			importedGroups.map((group) => group.filePath),
		);
		return true;
	}

	async importReviewBatchToActiveNote(rawText: string, startReview: boolean): Promise<ActiveNoteImportResult> {
		const context = this.host.getActiveNoteContext();
		if (!context) {
			new Notice("No active Markdown note to import into.");
			return "stopped";
		}

		const normalizedText = normalizeImportedReviewText(rawText);
		if (!normalizedText) {
			new Notice(`No ${getReviewBlockFenceLabel()} found in the imported text.`);
			return "stopped";
		}

		const batch = await this.inspectReviewBatch(rawText, { activeNotePath: context.filePath });
		const separateReviews = Boolean(this.host.getImportEngine().externalReviews);
		// Text that names no scene can still match another one, or several. The
		// destinations are checked before the duplicate prompt, which the preview's
		// own import asks.
		if (separateReviews && (batch.groups.length !== 1 || batch.groups[0]?.filePath !== context.filePath ||
			!batch.groups[0].isReady || batch.unroutedMemos.length || context.view.file?.path !== context.filePath)) {
			new Notice("Check where the feedback would go before importing.");
			return "check_destinations";
		}

		const duplicateChoice = await this.resolveDuplicateImport(batch);
		if (duplicateChoice !== "import") {
			return duplicateChoice === "open" ? "done" : "stopped";
		}

		if (separateReviews) {
			const groups = await this.host.getImportEngine().importBatch(batch);
			if (!groups.length) {
				new Notice("No review blocks were imported.");
				return "stopped";
			}
			await this.host.recordImportedBatch(batch, groups, "in_progress", context.filePath);
			if (startReview) await this.host.startGuidedSweep(batch.batchId, batch.createdAt, [context.filePath]);
			return "done";
		}

		// A reply can carry an editorialism after the review block; that part is
		// saved to the library on its own, never written into the note.
		const batchText = this.addImportedBlockMetadata(removeEditorialismFromText(normalizedText), batch.batchId);

		if (batch.targetSnapshot) await this.host.getImportEngine().validateImportTarget(batch, context.filePath);
		if (context.view.file?.path !== context.filePath) {
			new Notice("The destination note changed. Open the intended note and import again.");
			return "stopped";
		}
		const currentText = context.view.editor.getValue();
		writeOpenNote(context.view.editor, appendBlockToNote(currentText, batchText.trim()));
		await this.host.recordImportedBatch(
			batch,
			[this.buildActiveNoteGroup(batch, context)],
			"in_progress",
			context.filePath,
		);

		if (startReview) {
			await this.host.startGuidedSweep(batch.batchId, batch.createdAt, [context.filePath]);
			return "done";
		}

		new Notice("Imported review block into the active note.");
		return "done";
	}

	// Formalize a raw review block an AI wrote directly into the active note
	// (no clipboard round-trip). Unlike importReviewBatchToActiveNote, which
	// appends a fresh block, this stamps the EXISTING block in place: same
	// inspect → dedup → record → guided-sweep pipeline, but the only note ever
	// mutated is the active one (the block's own range). Gated by the
	// detectFileWrittenReviewBlocks setting at the call site.
	async formalizeAuthoredReviewBlockInActiveNote(startReview: boolean): Promise<void> {
		if (this.host.getImportEngine().externalReviews) {
			new Notice("This block is still in your note. To keep it separately, cut the block and paste it into Import.");
			return;
		}
		const context = this.host.getActiveNoteContext();
		if (!context) {
			new Notice("No active Markdown note to import from.");
			return;
		}

		const currentText = context.view.editor.getValue();
		const targetBlock = findUnimportedReviewBlock(currentText);
		if (!targetBlock) {
			new Notice(`No unimported ${getReviewBlockFenceLabel()} found in this note.`);
			return;
		}

		const rawBlockText = currentText.slice(targetBlock.startOffset, targetBlock.endOffset);
		const normalizedText = normalizeImportedReviewText(rawBlockText);
		if (!normalizedText) {
			new Notice(`No ${getReviewBlockFenceLabel()} found in this note.`);
			return;
		}

		const batch = await this.inspectReviewBatch(rawBlockText, { activeNotePath: context.filePath });
		// This path stamps the block where it already sits, so routing is moot:
		// anything that parsed — a suggestion or a memo — is worth formalizing.
		if (batch.summary.totalSuggestions === 0 && batch.summary.totalMemos === 0) {
			new Notice("Review block found, but no valid review entries were parsed.");
			return;
		}

		// Guard: this in-place path records the WHOLE block against the active note
		// (buildActiveNoteGroup collapses every result onto context.filePath). So
		// if ANY resolved suggestion routes to a different note, that collapse
		// would mis-file it — refuse, and let the author use clipboard import,
		// which appends a routed block per scene.
		if (this.batchRoutesToOtherNotes(batch, context.filePath)) {
			new Notice(
				"This review block targets other notes. Use clipboard import so each edit routes to its own scene.",
			);
			return;
		}

		if (!(await this.confirmDuplicateImport(batch))) {
			return;
		}

		if (batch.targetSnapshot) await this.host.getImportEngine().validateImportTarget(batch, context.filePath);
		if (context.view.file?.path !== context.filePath) {
			new Notice("The destination note changed. Open the intended note and import again.");
			return;
		}

		// Re-locate against the LIVE buffer: inspectReviewBatch and the duplicate
		// modal above both yield, so the author (or a sync) may have edited the
		// note meanwhile — splicing the pre-await snapshot into setValue would
		// silently overwrite those edits. Proceed only if the block is still
		// present with identical text; otherwise touch nothing.
		const liveText = context.view.editor.getValue();
		const liveBlock = findUnimportedReviewBlock(liveText);
		if (!liveBlock || liveText.slice(liveBlock.startOffset, liveBlock.endOffset) !== rawBlockText) {
			new Notice("The note changed while formalizing — nothing was modified. Run the command again.");
			return;
		}

		// Canonicalize as we stamp: rebuild the block from its body with an
		// `editorialist-review` fence regardless of how the author/AI fenced it
		// (a generic ``` fence would otherwise survive normalization and never get
		// the BatchId/ImportedBy stamp, orphaning the block from cleanup). The
		// classifier guarantees this body carries no prior stamp.
		//
		// A fenced block below other text is found from the line break before it,
		// so that break is part of what is replaced. The stamped block keeps it.
		// Without it the opening fence joined the sentence above, and the block
		// was no longer read as one.
		const lineBreakBefore = /^\r?\n/.exec(rawBlockText)?.[0] ?? "";
		const stampedBlock = lineBreakBefore + createReviewBlock(
			[`BatchId: ${batch.batchId}`, "ImportedBy: Editorialist", liveBlock.bodyText.trim()].join("\n"),
		);
		const nextText =
			liveText.slice(0, liveBlock.startOffset) + stampedBlock + liveText.slice(liveBlock.endOffset);
		const acceptances = this.host.saveRawAcceptances(context.filePath, rawBlockText, stampedBlock, liveText, batch.batchId);
		writeOpenNote(context.view.editor, nextText);
		try {
			await acceptances.saved;
			await this.host.recordImportedBatch(
				batch,
				[this.buildActiveNoteGroup(batch, context)],
				"in_progress",
				context.filePath,
			);
		} catch (error) {
			// Without its batch the block can be imported again, acceptances included.
			console.error("Editorialist: a review block's import could not be saved", error);
			if (!(await this.unstamp(context.filePath, stampedBlock, rawBlockText, acceptances.undo))) throw error;
			new Notice("The import could not be saved. The review block is as it was. Try again.");
			return;
		}

		if (startReview) {
			await this.host.startGuidedSweep(batch.batchId, batch.createdAt, [context.filePath]);
			return;
		}

		new Notice("Formalized the review block in the active note.");
	}

	// Puts the raw block back in place of the stamped one. `undo` runs right
	// before the note changes, and not at all when the stamped block is gone.
	private async unstamp(notePath: string, stampedBlock: string, rawBlock: string, undo: () => void): Promise<boolean> {
		let done = false;
		const restore = (text: string): string => {
			if (!text.includes(stampedBlock)) return text;
			undo();
			done = true;
			return text.replace(stampedBlock, () => rawBlock);
		};
		const open = this.host.getNoteContextByPath(notePath);
		const file = this.host.app.vault.getAbstractFileByPath(notePath);
		if (open) {
			const text = restore(open.view.editor.getValue());
			if (done) writeOpenNote(open.view.editor, text);
		} else if (file instanceof TFile) {
			await this.host.app.vault.process(file, restore);
		}
		return done;
	}

	// True when the batch resolves ANY ready destination outside the active note.
	// The in-place path can only honestly track edits that belong to the note the
	// block sits in, so even a single off-note route disqualifies it (the author
	// is steered to clipboard import, which routes per scene). An all-advisory /
	// unresolved batch (no ready group) routes nowhere and stays a valid
	// active-note import, matching the paste-into-active-note semantics.
	private batchRoutesToOtherNotes(batch: ReviewImportBatch, activeNotePath: string): boolean {
		return batch.groups.some((group) => group.isReady && group.filePath !== activeNotePath);
	}

	private buildActiveNoteGroup(batch: ReviewImportBatch, context: BatchNoteContext): ReviewImportNoteGroup {
		return {
			filePath: context.filePath,
			fileName: context.view.file?.basename ?? context.filePath,
			sceneId: undefined,
			suggestions: batch.results,
			memos: [],
			exactCount: batch.summary.totalExactMatches,
			declaredCount: batch.summary.totalDeclaredRoutes,
			inferredCount: batch.summary.totalInferredRoutes,
			exactInferredCount: batch.results.filter(
				(result) => result.routeStrategy === "inferred_exact" && result.verificationStatus === "exact",
			).length,
			advisoryCount: batch.summary.totalAdvisoryOnly,
			unresolvedCount: batch.summary.totalUnresolvedMatches,
			mismatchCount: batch.summary.totalMismatches,
			isReady: true,
		};
	}

	private addImportedBlockMetadata(blockText: string, batchId: string): string {
		if (blockText.includes(`BatchId: ${batchId}`)) {
			return blockText;
		}

		return blockText.replace(
			new RegExp(`^\\\`\\\`\\\`${REVIEW_BLOCK_FENCE}\\s*$`, "m"),
			(match) => `${match}\nBatchId: ${batchId}\nImportedBy: Editorialist`,
		);
	}


	// One prompt for every import entry point. These three call sites carried
	// byte-identical copies of the old modal, which is part of why the warning
	// was never strengthened — it would have had to be edited in three places.
	//
	// Returns true when the import should proceed.
	private async confirmDuplicateImport(batch: ReviewImportBatch): Promise<boolean> {
		return (await this.resolveDuplicateImport(batch)) === "import";
	}

	/** "import" to go ahead, "open" once the earlier review was opened instead, null when cancelled. */
	private async resolveDuplicateImport(batch: ReviewImportBatch): Promise<"import" | "open" | null> {
		const duplicateSweep = this.host.findDuplicateSweep(batch);
		if (!duplicateSweep) {
			return "import";
		}

		const prompt = buildDuplicateImportPrompt({
			status: duplicateSweep.status,
			batchId: duplicateSweep.batchId,
			importedAtLabel: this.host.formatRelativeTime(duplicateSweep.importedAt),
			sceneCount: duplicateSweep.importedNotePaths.length,
			decisions: this.host.getBatchDecisionStats(duplicateSweep.batchId),
		});

		const choice = await this.host.openChoiceModal({
			title: prompt.title,
			description: prompt.description,
			details: prompt.details,
			choices: prompt.choices,
		});
		if (choice === "open") {
			await this.host.openExistingSweep(duplicateSweep);
			return "open";
		}
		return choice === "import" ? "import" : null;
	}

	async inspectReviewBatch(
		rawText: string,
		options?: Parameters<ImportEngine["inspectBatch"]>[1],
	): Promise<ReviewImportBatch> {
		const batch = await this.host.getImportEngine().inspectBatch(rawText, options);
		await this.host.persistContributorProfilesIfNeeded();
		return batch;
	}

	async resetBatchHistory(
		batchId: string,
	): Promise<{ removedDecisions: number; removedSignals: number; removedSweep: boolean }> {
		const result = await this.host.resetBatchHistoryInRegistry(batchId);
		await this.host.savePluginData();
		this.host.resyncSessionForActiveNote();
		this.host.refreshReviewPanel();
		return result;
	}

	async cleanupReviewBatchById(batchId: string, options?: { notify?: boolean }): Promise<number> {
		return (await this.cleanupReviewBatch(batchId, options)).removedCount;
	}

	async cleanupCompletedSweepReviewBlocks(): Promise<void> {
		const completedSweep = this.host.getResolvedCompletedSweepState();
		if (!completedSweep) {
			new Notice("No completed revision pass is available to clean.");
			return;
		}

		const { batchId } = completedSweep;
		// Cleanup deletes the review-block fences from the notes. After that
		// the audit view ("Review changes") has no data to render, since
		// suggestion prose only lives inside those fences (the persisted
		// decision index stores status only). Warn the user before destroying
		// that affordance.
		const ask = async (): Promise<boolean> => await this.host.openChoiceModal({
			title: "Clean review blocks?",
			description:
				"This removes the imported review blocks from your notes. After cleanup you will no longer be able to walk through this pass with \"Review changes\" — the audit data only lives inside those blocks.",
			details: await this.describeBatchReviewBlocks(batchId),
			choices: [
				{ label: "Clean review blocks", value: "confirm" },
				{ label: "Cancel", value: "cancel" },
			],
		}) === "confirm";
		// Cleaning is batch-wide. A batch with undecided suggestions in other
		// scenes must never be cleaned from here: that would delete review
		// blocks the author has not worked through. Refuse clearly.
		const nothingReady = (): string => {
			const status = this.host.getSweepRegistryEntry(batchId)?.status;
			return !status || status === "cleaned"
				? "No completed revision pass is available to clean."
				: "This pass still has scenes with suggestions to review. Finish them before cleaning its review blocks.";
		};
		for (const confirmed of await this.host.confirmPassCleanup(() => [batchId], ask, nothingReady)) {
			await this.cleanupReviewBatch(confirmed);
		}
	}

	async removeImportedReviewBlocksInCurrentNote(): Promise<void> {
		const context = this.host.getActiveNoteContext();
		if (!context) {
			new Notice("No active Markdown note.");
			return;
		}

		const removed = removeImportedReviewBlocks(context.view.editor.getValue(), undefined, this.host.isSeparateReviewPass);
		if (removed.removedCount === 0) {
			new Notice(
				removed.skippedUnfencedCount > 0
					? describeSkippedUnfencedBlocks(removed.skippedUnfencedCount)
					: "No imported Editorialist review blocks found in this note.",
			);
			return;
		}

		writeOpenNote(context.view.editor, removed.text);
		await this.host.syncSceneInventory();
		this.host.resyncSessionForActiveNote();
		new Notice(
			`Removed ${removed.removedCount} imported review block${removed.removedCount === 1 ? "" : "s"} from this note.` +
				(removed.skippedUnfencedCount > 0 ? ` ${describeSkippedUnfencedBlocks(removed.skippedUnfencedCount)}` : ""),
		);
	}

	// Builds the per-scene list shown in the "Clean review blocks?" modal so the
	// user can see exactly which scenes lose their imported blocks. Each row is
	// the scene basename plus how many imported blocks for this batch it holds.
	// Notes with an open editor are read from the live buffer (catching unsaved
	// edits); the rest fall back to the vault's cached read. Scenes with zero
	// remaining blocks are omitted so the list reflects what cleanup will touch.
	private async describeBatchReviewBlocks(batchId: string): Promise<string[]> {
		const entry = this.host.getSweepRegistryEntry(batchId);
		if (!entry) {
			return [];
		}

		const rows: string[] = [];
		for (const notePath of entry.importedNotePaths) {
			const sceneName = notePath.split("/").pop()?.replace(/\.md$/i, "")?.trim() || notePath;

			const context = this.host.getNoteContextByPath(notePath);
			let text: string | null = null;
			if (context) {
				text = context.view.editor.getValue();
			} else {
				const file = this.host.app.vault.getAbstractFileByPath(notePath);
				if (file instanceof TFile) {
					text = await this.host.app.vault.cachedRead(file);
				}
			}
			if (text === null) {
				continue;
			}

			const count = removeImportedReviewBlocks(text, batchId).removedCount;
			if (count > 0) {
				rows.push(`${sceneName} · ${count} block${count === 1 ? "" : "s"}`);
			}
		}
		return rows;
	}

	async cleanupReviewBatch(
		batchId: string,
		options?: { notify?: boolean },
	): Promise<CleanupOutcome> {
		if (this.host.isSeparateReviewPass?.(batchId) || isExternalReviewPass(batchId, this.host.getSweepRegistryEntry(batchId))) return { removedCount: 0, skippedUnfencedCount: 0, skipped: true };
		const notify = options?.notify ?? true;
		const entry = this.host.getSweepRegistryEntry(batchId);
		if (!entry) {
			if (notify) {
				new Notice("Editorialist has no record of this pass.");
			}
			return { removedCount: 0, skippedUnfencedCount: 0, skipped: true };
		}

		if (this.host.isReviewTargetPath && entry.importedNotePaths.some((path) => !this.host.isReviewTargetPath!(path))) {
			new Notice("This pass includes notes outside the manuscript target. Choose its manuscript before cleaning it.");
			return { removedCount: 0, skippedUnfencedCount: 0, skipped: true };
		}

		let removedCount = 0;
		let skippedUnfencedCount = 0;
		let skipped = false;
		// The notes were checked against the target above. From here the only
		// question is whether the target itself changed, so it is asked of the
		// target. Asking each note again stopped the run by itself: Obsidian
		// holds no properties for a note for a few milliseconds after a write,
		// a Radial Timeline book reads Class from them, and the scene this run
		// had just cleaned read as outside the book.
		const targetKey = this.host.getReviewTargetKey?.();
		const targetChanged = (): boolean => this.host.getReviewTargetKey?.() !== targetKey;
		for (const notePath of entry.importedNotePaths) {
			if (targetChanged()) { skipped = true; break; }
			const context = this.host.getNoteContextByPath(notePath);
			if (context) {
				const removed = removeImportedReviewBlocks(context.view.editor.getValue(), batchId, this.host.isSeparateReviewPass);
				skippedUnfencedCount += removed.skippedUnfencedCount;
				if (removed.removedCount > 0) {
					writeOpenNote(context.view.editor, removed.text);
					removedCount += removed.removedCount;
				}
				continue;
			}

			const file = this.host.app.vault.getAbstractFileByPath(notePath);
			if (!(file instanceof TFile)) {
				continue;
			}

			let currentRemovedCount = 0;
			await saveOpenEditors(this.host.app, file.path);
			await this.host.app.vault.process(file, (currentText) => {
				if (targetChanged()) { skipped = true; return currentText; }
				const removed = removeImportedReviewBlocks(currentText, batchId, this.host.isSeparateReviewPass);
				currentRemovedCount = removed.removedCount;
				skippedUnfencedCount += removed.skippedUnfencedCount;
				return removed.removedCount > 0 ? removed.text : currentText;
			});
			removedCount += currentRemovedCount;
		}

		if (skipped || targetChanged()) {
			await this.host.syncSceneInventory();
			this.host.resyncSessionForActiveNote();
			if (notify) new Notice(`Cleanup stopped because the manuscript target changed. ${removedCount} review block${removedCount === 1 ? " was" : "s were"} removed before it changed; remaining blocks were retained.`);
			return { removedCount, skippedUnfencedCount, skipped: true };
		}
		// With a block left in place, the scan below decides from the scenes
		// whether this pass is gone. Never call it cleaned up front.
		if (skippedUnfencedCount === 0) {
			await this.host.updateSweepRegistry(
				batchId,
				{
					status: "cleaned",
					cleanedAt: Date.now(),
				},
				{ persist: false },
			);
		}
		if (this.host.getGuidedSweep()?.batchId === batchId) {
			this.host.setGuidedSweep(null);
		}
		await this.host.syncSceneInventory();
		this.host.resyncSessionForActiveNote();
		if (notify) {
			new Notice(
				(removedCount > 0
					? `Cleaned ${removedCount} imported review block${removedCount === 1 ? "" : "s"}.`
					: "No imported review blocks were found for this pass.") +
					(skippedUnfencedCount > 0 ? ` ${describeSkippedUnfencedBlocks(skippedUnfencedCount)}` : ""),
			);
		}
		return { removedCount, skippedUnfencedCount };
	}
}

// "3 suggestions", "2 memos", or "3 suggestions and 2 memos" — a memo-only
// batch must not report zero suggestions as if nothing landed.
export function describeImportedEntries(groups: readonly ReviewImportNoteGroup[]): string {
	const suggestions = groups.reduce((count, group) => count + group.suggestions.length, 0);
	const memos = groups.reduce((count, group) => count + group.memos.length, 0);
	const parts: string[] = [];
	if (suggestions > 0 || memos === 0) {
		parts.push(`${suggestions} suggestion${suggestions === 1 ? "" : "s"}`);
	}
	if (memos > 0) {
		parts.push(`${memos} memo${memos === 1 ? "" : "s"}`);
	}
	return parts.join(" and ");
}
