import { setAccessibleLabel, setHoverLabel } from "../primitives/AccessibleLabel";
// Idle / completion / workspace section renderers for ReviewPanel.
//
// Extracted from ReviewPanel.ts (Pass 21) to shrink the 2,000-line file
// without changing rendering behavior. Every function in this module is a
// 1:1 move of a former `private render*` / `private format*` method on
// ReviewPanel — DOM structure, class names, callbacks, and call order are
// preserved exactly. The split scope is intentionally narrow: only the
// !session branch sections of ReviewPanel.render() and the completed-sweep
// card. Active-session rendering (suggestion cards, filters, panel-only
// state, handoff card) stays in ReviewPanel.ts and is unaffected.
//
// Each renderer takes its dependencies explicitly via the `host` interface +
// plugin + parent element. The viewmodel layer
// (src/ui/viewmodels/ReviewPanelViewModel.ts) already pins which branch
// fires; this module owns the render bodies the panel dispatches to.

import { formatRelativeTime } from "../../core/RelativeTime";
import type { ReviewSweepRegistryEntry } from "../../models/ReviewImport";
import { setIcon } from "obsidian";
import { renderContributorBrandMark, resolveContributorAvatarKind } from "../../core/ContributorBrandMarks";
import { contributorRoles, formatReviewerTypeLabel } from "../../core/ContributorIdentity";
import { isPathInFolderScope } from "../../core/VaultScope";
import { sceneNumberFromName } from "../../core/SceneRelevance";
import { countPassScenes, isBatchReadyToClean } from "../../core/review/SweepCompletion";
import type EditorialistPlugin from "../../main";

// Re-exported for callers that historically imported it from this module.
export { isBatchReadyToClean };

// Minimal callback surface ReviewPanel exposes to these renderers. Matches
// what was previously reached via `this.*` inside the moved methods.
export interface IdleSectionsHost {
	bindAction(element: HTMLElement, onClick: () => void): void;
	requestRender(): void;
	getOnboardingExpanded(): boolean | null;
	setOnboardingExpanded(value: boolean): void;
	// True only the first time a given card is shown. The panel re-renders
	// on every pause in typing, and replaying the entrance fade each time
	// made the card flash while the author wrote.
	claimCardEntrance(key: string): boolean;
}

// ── completed sweep ──────────────────────────────────────────────────────

export function renderCompletedSweepCard(
	host: IdleSectionsHost,
	plugin: EditorialistPlugin,
	parent: HTMLElement,
	completedSweep: ReturnType<EditorialistPlugin["getCompletedSweepPanelState"]>,
): void {
	if (!completedSweep) {
		return;
	}

	// A scene checkpoint inside an unfinished batch uses the quiet neutral
	// card; the green completion treatment is saved for a finished batch.
	const card = parent.createDiv({
		cls: `editorialist-panel__completion${completedSweep.batchFinished ? "" : " editorialist-panel__completion--neutral"}`,
	});
	if (host.claimCardEntrance(`completion:${completedSweep.batchId}:${completedSweep.title}`)) {
		card.addClass("is-entering");
	}

	const titleRow = card.createDiv({ cls: "editorialist-panel__completion-title-row" });
	const titleIcon = titleRow.createSpan({ cls: "editorialist-panel__completion-title-icon" });
	setIcon(titleIcon, completedSweep.batchFinished ? "pen-tool" : "check");
	titleRow.createSpan({
		cls: "editorialist-panel__completion-title",
		text: completedSweep.title,
	});

	card.createDiv({
		cls: "editorialist-panel__completion-summary",
		text: completedSweep.editsReviewedLabel,
	});
	if (completedSweep.durationLabel) {
		card.createDiv({
			cls: "editorialist-panel__completion-duration",
			text: completedSweep.durationLabel,
		});
	}
	card.createDiv({
		cls: "editorialist-panel__completion-description",
		text: completedSweep.description,
	});

	const steps = card.createDiv({ cls: "editorialist-panel__completion-steps" });
	completedSweep.nextSteps.forEach((step, index) => {
		const item = steps.createDiv({ cls: "editorialist-panel__completion-step" });
		if (index === 0) {
			item.addClass("is-primary");
		}
		const bullet = item.createSpan({ cls: "editorialist-panel__completion-step-bullet" });
		setIcon(bullet, "arrow-right");

		if (step.action === "import") {
			const link = item.createEl("a", {
				cls: "editorialist-panel__completion-step-link",
				attr: {
					href: "#",
				},
			});
			link.createSpan({
				cls: "editorialist-panel__completion-link-text",
				text: step.label,
			});
			host.bindAction(link, () => {
				void plugin.openEditorialistModal();
			});
			return;
		}

		if (step.action === "start") {
			const link = item.createEl("a", {
				cls: "editorialist-panel__completion-step-link",
				attr: {
					href: "#",
				},
			});
			link.createSpan({
				cls: "editorialist-panel__completion-link-text",
				text: step.label,
			});
			host.bindAction(link, () => {
				void plugin.reviewActions.resumeCompletedReviewMode();
			});
			return;
		}

		if (step.action === "respond") {
			const link = item.createEl("a", {
				cls: "editorialist-panel__completion-step-link",
				attr: {
					href: "#",
				},
			});
			link.createSpan({
				cls: "editorialist-panel__completion-link-text",
				text: step.label,
			});
			host.bindAction(link, () => {
				void plugin.openEditorResponse(completedSweep.batchId);
			});
			return;
		}

		if (step.action === "clean") {
			const link = item.createEl("a", {
				cls: "editorialist-panel__completion-step-link",
				attr: {
					href: "#",
				},
			});
			link.createSpan({
				cls: "editorialist-panel__completion-link-text",
				text: step.label,
			});
			host.bindAction(link, () => {
				void plugin.cleanupCompletedSweepReviewBlocks();
			});
			return;
		}

		item.createSpan({
			cls: "editorialist-panel__completion-step-text",
			text: step.label,
		});
	});

	const closeRow = card.createDiv({ cls: "editorialist-panel__completion-close" });
	const closeLink = closeRow.createEl("a", {
		cls: "editorialist-panel__completion-close-link",
		attr: {
			href: "#",
		},
	});
	closeLink.createSpan({ text: "→ " });
	closeLink.createSpan({
		cls: "editorialist-panel__completion-link-text",
		text: completedSweep.closeLabel,
	});
	host.bindAction(closeLink, () => {
		void plugin.reviewActions.closeReviewPanel();
	});
}

// ── idle (post-completion) card ──────────────────────────────────────────

export function renderIdleStateCard(
	host: IdleSectionsHost,
	plugin: EditorialistPlugin,
	parent: HTMLElement,
	postCompletionIdle: ReturnType<EditorialistPlugin["getPostCompletionIdleState"]>,
): void {
	if (!postCompletionIdle) {
		return;
	}

	const card = parent.createDiv({
		cls: "editorialist-panel__completion editorialist-panel__completion--neutral",
	});
	if (host.claimCardEntrance("idle")) {
		card.addClass("is-entering");
	}

	card.createDiv({
		cls: "editorialist-panel__completion-summary",
		text: "No active review",
	});
	const descriptionEl = card.createDiv({
		cls: "editorialist-panel__completion-description",
	});
	renderIdleStateDescription(descriptionEl, postCompletionIdle.description);

	const steps = card.createDiv({ cls: "editorialist-panel__completion-steps" });

	const importStep = steps.createDiv({
		cls: "editorialist-panel__completion-step editorialist-panel__completion-step--neutral-primary",
	});
	const importBullet = importStep.createSpan({ cls: "editorialist-panel__completion-step-bullet" });
	setIcon(importBullet, "arrow-right");
	const importLink = importStep.createEl("a", {
		cls: "editorialist-panel__completion-step-link",
		attr: {
			href: "#",
		},
	});
	importLink.createSpan({
		cls: "editorialist-panel__completion-link-text",
		text: "Import new revision notes",
	});
	host.bindAction(importLink, () => {
		void plugin.openEditorialistModal();
	});

	const operationsStep = steps.createDiv({ cls: "editorialist-panel__completion-step" });
	const operationsBullet = operationsStep.createSpan({ cls: "editorialist-panel__completion-step-bullet" });
	setIcon(operationsBullet, "arrow-right");
	operationsStep.createSpan({
		cls: "editorialist-panel__completion-step-text",
		text: "Review revision and contributor details in settings.",
	});
}

// Pure splitter: highlights the literal token "PENDING EDITS" inside the
// description copy with a pill span. Exported for completeness; the only
// call site is renderIdleStateCard above.
export function renderIdleStateDescription(parent: HTMLElement, description: string): void {
	const token = "PENDING EDITS";
	const tokenIndex = description.indexOf(token);
	if (tokenIndex === -1) {
		parent.setText(description);
		return;
	}
	const before = description.slice(0, tokenIndex);
	const after = description.slice(tokenIndex + token.length);
	if (before.length > 0) {
		parent.createSpan({ text: before });
	}
	parent.createSpan({
		cls: "editorialist-panel__completion-description-pill",
		text: token,
	});
	if (after.length > 0) {
		parent.createSpan({ text: after });
	}
}

// ── header launcher chip (workflows disclosure helper) ───────────────────

export function renderHeaderLauncherChip(
	host: IdleSectionsHost,
	plugin: EditorialistPlugin,
	parent: HTMLElement,
): void {
	const chip = parent.createDiv({ cls: "editorialist-panel__launcher-chip" });
	const keys = chip.createSpan({ cls: "editorialist-panel__launcher-chip-keys" });
	keys.createEl("kbd", { text: "⌘" });
	keys.createEl("kbd", { text: "P" });
	const link = chip.createEl("a", {
		cls: "editorialist-panel__launcher-chip-link",
		attr: { href: "#" },
	});
	link.setText("Launcher");
	host.bindAction(link, () => {
		void plugin.openEditorialistModal();
	});
}

// ── continue review card (workspace dominant card) ───────────────────────

export function renderContinueReviewCard(
	host: IdleSectionsHost,
	plugin: EditorialistPlugin,
	parent: HTMLElement,
	launchTarget: NonNullable<ReturnType<EditorialistPlugin["getNextLogicalReviewLaunchTarget"]>>,
	overview: ReturnType<EditorialistPlugin["getReviewStateOverview"]>,
): void {
	const entry = overview
		? [...overview.pending, ...overview.reviewed].find(
			(candidate) => candidate.notePath === launchTarget.notePath,
		)
		: undefined;

	const card = parent.createDiv({ cls: "editorialist-panel__continue" });

	const eyebrow = card.createDiv({ cls: "editorialist-panel__continue-eyebrow" });
	const eyebrowIcon = eyebrow.createSpan({ cls: "editorialist-panel__continue-eyebrow-icon" });
	setIcon(eyebrowIcon, "pen-tool");
	eyebrow.createSpan({
		cls: "editorialist-panel__continue-eyebrow-text",
		text: launchTarget.intent === "active" ? "Continue review" : "Next in this pass",
	});

	card.createDiv({
		cls: "editorialist-panel__continue-title",
		text: launchTarget.label,
	});

	const metaParts: string[] = [];
	if (entry) {
		if (entry.pendingCount > 0) {
			metaParts.push(`${entry.pendingCount} pending`);
		}
		if (entry.unresolvedCount > 0) {
			metaParts.push(`${entry.unresolvedCount} unmatched`);
		}
		if (entry.deferredCount > 0) {
			metaParts.push(`${entry.deferredCount} deferred`);
		}
		if (entry.processedCount > 0) {
			metaParts.push(`${entry.processedCount} resolved`);
		}
	}
	if (metaParts.length === 0) {
		metaParts.push(`Resume this ${launchTarget.unitLabel}`);
	}
	card.createDiv({
		cls: "editorialist-panel__continue-meta",
		text: metaParts.join(" · "),
	});

	if (entry) {
		card.createDiv({
			cls: "editorialist-panel__continue-timestamp",
			text: `Last opened ${formatRelativeTime(entry.lastUpdated)}`,
		});
	}

	const resumeButton = card.createEl("button", {
		cls: "editorialist-panel__continue-action",
		attr: {
			type: "button",
		},
	});
	resumeButton.createSpan({
		cls: "editorialist-panel__continue-action-text",
		text: launchTarget.intent === "active" ? "Resume review" : `Start ${launchTarget.unitLabel}`,
	});
	host.bindAction(resumeButton, () => {
		void plugin.startOrResumeReviewForNote(launchTarget.notePath);
	});
}

// ── workflows disclosure (onboarding) ────────────────────────────────────

export function renderWorkflowsDisclosure(
	host: IdleSectionsHost,
	plugin: EditorialistPlugin,
	parent: HTMLElement,
	defaultExpanded: boolean,
): void {
	const expanded = host.getOnboardingExpanded() ?? defaultExpanded;
	const section = parent.createDiv({
		cls: `editorialist-panel__workflows${expanded ? "" : " is-collapsed"}`,
	});

	const heading = section.createDiv({
		cls: "editorialist-panel__section-header editorialist-panel__workflows-header",
	});
	const caret = heading.createSpan({ cls: "editorialist-panel__workflows-caret" });
	setIcon(caret, expanded ? "chevron-down" : "chevron-right");
	heading.createDiv({ cls: "editorialist-panel__section-title", text: "How Editorialist works" });
	host.bindAction(heading, () => {
		host.setOnboardingExpanded(!expanded);
		host.requestRender();
	});
	renderHeaderLauncherChip(host, plugin, heading);

	if (!expanded) {
		return;
	}

	const grid = section.createDiv({ cls: "editorialist-panel__workflow-grid" });
	const workflows: Array<{ icon: string; title: string; body: string }> = [
		{
			icon: "download-cloud",
			title: "Imported pass",
			body: "Pull in contributor notes from a human reader or AI editor. Each scene gets a review block appended to the end of the note; accept, reject, or rewrite each suggestion in turn, then clean the block away when you're done.",
		},
		{
			icon: "compass",
			title: "Editorialisms",
			body: "A long-form checklist of directives and recommendations, pinned to the passages they concern. It is its own document, kept permanently in the vault's Editorialist folder. Each scene shows the directives that apply there, one at a time, as you review.",
		},
		{
			icon: "clipboard-list",
			title: "Pending edits",
			body: "Work through the notes in each scene's Pending Edits property — the revision notes you keep with Radial Timeline — scene by scene across the active book.",
		},
		{
			icon: "users",
			title: "Contributor directory",
			body: "Track which feedback helps most — from alpha readers, editors, and AI models. Star trusted reviewers. See who shaped each draft.",
		},
	];
	for (const wf of workflows) {
		const card = grid.createDiv({ cls: "editorialist-panel__workflow-card" });
		const iconWrap = card.createSpan({ cls: "editorialist-panel__workflow-icon" });
		setIcon(iconWrap, wf.icon);
		const text = card.createDiv({ cls: "editorialist-panel__workflow-text" });
		text.createDiv({ cls: "editorialist-panel__workflow-title", text: wf.title });
		text.createDiv({ cls: "editorialist-panel__workflow-body", text: wf.body });
	}
}

// ── recent activity block ────────────────────────────────────────────────

// One Recent Reviews row: every batch imported against the same scene set,
// newest pass first. Re-importing a scene produces a fresh batch each time, so
// a single evening of iterating on one scene used to fill the whole five-row
// list with what looked like five separate review sessions.
export interface RecentReviewGroup<Entry> {
	key: string;
	// Most recent pass by import time. Supplies the row title, the status
	// modifier, and the timestamp.
	latest: Entry;
	// Every pass against this scene set, newest first.
	passes: Entry[];
	lastImportedAt: number;
	firstImportedAt: number;
}

// Groups batches by the scenes they cover and orders both the groups and the
// passes inside them by IMPORT time — when the review actually happened.
//
// The previous ordering key was `cleanedAt ?? importedAt`, which is when the
// inventory sync first saw the batch's block gone. That is not activity: a
// burst of cleanups stamps near-identical times on passes whose imports were
// hours apart, so the list both misdated and misordered real work.
export function groupRecentReviews<
	Entry extends {
		sceneOrder: readonly string[];
		importedNotePaths: readonly string[];
		importedAt: number;
	},
>(entries: readonly Entry[], scopeFolder: string | null = null): RecentReviewGroup<Entry>[] {
	const groups = new Map<string, RecentReviewGroup<Entry>>();
	for (const entry of entries) {
		// Sorted so two passes that listed the same scenes in a different order
		// still land in one group.
		const key = [...resolveRecentReviewPaths(entry, scopeFolder)].sort().join("\0");
		const existing = groups.get(key);
		if (existing) {
			existing.passes.push(entry);
			continue;
		}
		groups.set(key, {
			key,
			latest: entry,
			passes: [entry],
			lastImportedAt: entry.importedAt,
			firstImportedAt: entry.importedAt,
		});
	}

	const ordered = [...groups.values()];
	for (const group of ordered) {
		group.passes.sort((left, right) => right.importedAt - left.importedAt);
		group.latest = group.passes[0] ?? group.latest;
		group.lastImportedAt = group.passes[0]?.importedAt ?? group.lastImportedAt;
		group.firstImportedAt =
			group.passes[group.passes.length - 1]?.importedAt ?? group.firstImportedAt;
	}
	ordered.sort((left, right) => right.lastImportedAt - left.lastImportedAt);
	return ordered;
}

// Sums decision counts across every pass in a group, so the chips report what
// was decided on the scene rather than what survived in the final import.
export function sumGroupStats(
	passes: readonly { batchId: string }[],
	getStats: (batchId: string) => {
		accepted: number;
		rejected: number;
		rewritten: number;
		deferred: number;
	},
): { accepted: number; rejected: number; rewritten: number; deferred: number } {
	const total = { accepted: 0, rejected: 0, rewritten: 0, deferred: 0 };
	for (const pass of passes) {
		const stats = getStats(pass.batchId);
		total.accepted += stats.accepted;
		total.rejected += stats.rejected;
		total.rewritten += stats.rewritten;
		total.deferred += stats.deferred;
	}
	return total;
}

// The most recently finished sweep — completed or cleaned. `in_progress` is
// deliberately excluded: the point of the line is to say where the author left
// off, and a batch still being worked is not somewhere they left off.
function findLastFinishedSweep(
	entries: readonly ReviewSweepRegistryEntry[],
): ReviewSweepRegistryEntry | null {
	return (
		entries
			.filter((entry) => entry.status === "completed" || entry.status === "cleaned")
			.sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null
	);
}

function renderLibraryHeading(parent: HTMLElement, title: string, icon: string, count: number): void {
	const summary = parent.createEl("summary");
	setIcon(summary.createSpan({ cls: "editorialist-panel__disclosure-caret", attr: { "aria-hidden": "true" } }), "chevron-right");
	setIcon(summary.createSpan({ cls: "editorialist-panel__disclosure-icon", attr: { "aria-hidden": "true" } }), icon);
	summary.createSpan({ cls: "editorialist-panel__disclosure-title", text: title });
	summary.createSpan({ cls: "editorialist-panel__disclosure-count", text: String(count) });
}

export function renderRecentActivityBlock(
	plugin: EditorialistPlugin,
	parent: HTMLElement,
): void {
	const eligible = new Set(plugin.getManuscriptFiles().map((file) => file.path));
	// sceneOrder keeps the scenes a pass was cleaned from; importedNotePaths is empty by then.
	const allEntries = plugin.getSweepRegistryEntries().filter((entry) => [...entry.sceneOrder, ...entry.importedNotePaths].some((path) => eligible.has(path)));
	const scopeFolder = plugin.getActiveBookScopeInfo().sourceFolder;
	const allGroups = groupRecentReviews(allEntries, scopeFolder);
	renderLibraryHeading(parent, "Recent passes", "history", allEntries.length);
	if (!allGroups.length) {
		parent.createEl("p", { cls: "editorialist-panel__section-meta", text: "No reviews for this book yet." });
		return;
	}
	const groups = allGroups.slice(0, 5);

	const section = parent.createDiv({ cls: "editorialist-panel__history" });

	// The batch the author most recently finished, named above the list. Recent
	// reviews is grouped by scene, so nothing in the rows themselves says which
	// import a pass belonged to — and the id is what the duplicate-import warning
	// and the review blocks in the notes both quote.
	const lastFinished = findLastFinishedSweep(allEntries);
	if (lastFinished) {
		const batchLine = section.createDiv({ cls: "editorialist-panel__history-batch" });
		batchLine.createSpan({
			cls: "editorialist-panel__history-batch-label",
			text: lastFinished.status === "cleaned" ? "Last cleaned" : "Last completed",
		});
		batchLine.createSpan({
			cls: "editorialist-panel__history-batch-id",
			text: `${formatRecentReviewSceneTitle(lastFinished, scopeFolder)} · ${formatRelativeTime(lastFinished.updatedAt)}`,
		});
	}

	const list = section.createDiv({ cls: "editorialist-panel__history-list" });
	for (const group of groups) {
		const entry = group.latest;
		const passCount = group.passes.length;
		const row = list.createDiv({ cls: "editorialist-panel__history-row" });
		const main = row.createDiv({ cls: "editorialist-panel__history-main" });

		const sceneTitle = formatRecentReviewSceneTitle(entry, scopeFolder);
		main.createDiv({
			cls: "editorialist-panel__history-title",
			text: sceneTitle,
		});

		const metaParts: string[] = [];
		if (entry.status === "ended_early") metaParts.push("Ended early");
		if (passCount > 1) {
			metaParts.push(`${passCount} passes`);
		}
		if (entry.totalSuggestions > 0) {
			metaParts.push(`${entry.totalSuggestions} ${entry.totalSuggestions === 1 ? "suggestion" : "suggestions"}`);
		}
		metaParts.push(formatRelativeTime(group.lastImportedAt));
		const meta = main.createDiv({
			cls: "editorialist-panel__history-meta",
			text: metaParts.join(" · "),
		});
		// The suggestion count names the latest pass only; the tooltip says so
		// and spans the group so a collapsed row is never read as a single import.
		setHoverLabel(meta, formatGroupTooltip(passCount, entry.totalSuggestions, group.firstImportedAt, group.lastImportedAt));

		const stats = sumGroupStats(group.passes, (batchId) => plugin.getBatchDecisionStats(batchId));
		const statusModifier = entry.status.replace(/_/g, "-");
		const chip = row.createDiv({
			cls: `editorialist-panel__history-stats editorialist-panel__history-stats--${statusModifier}`,
		});
		setAccessibleLabel(chip, formatStatsTooltip(stats));
		renderStatChip(chip, "check", stats.accepted, "accepted");
		renderStatChip(chip, "x", stats.rejected, "rejected");
		renderStatChip(chip, "pencil-line", stats.rewritten, "rewritten");
		if (stats.deferred > 0) {
			renderStatChip(chip, "circle-pause", stats.deferred, "deferred");
		}

		// Cleanable-ness is per batch, and each batch owns its own block, so the
		// group's button cleans every pass that still has one. Already-cleaned
		// passes fail isBatchReadyToClean and are skipped. So is a pass with feedback
		// left outside the manuscript: cleaning it would be refused, with the others.
		const cleanablePasses = group.passes.filter((pass) =>
			pass.importedNotePaths.every((path) => eligible.has(path)) &&
			isBatchReadyToClean(pass, plugin.getBatchDecisionStats(pass.batchId)),
		);
		if (cleanablePasses.length > 0) {
			const cleanButton = row.createEl("button", {
				cls: "editorialist-panel__review-state-row-clean",
				attr: { type: "button" },
			});
			const sceneCount = countPassScenes(cleanablePasses);
			const scenes = `${sceneCount} ${sceneCount === 1 ? "scene" : "scenes"}`;
			setHoverLabel(cleanButton, cleanablePasses.length === 1
				? `Clean this pass's review blocks from ${scenes}`
				: `Clean the review blocks of ${cleanablePasses.length} passes from ${scenes}`);
			const cleanIcon = cleanButton.createSpan({ cls: "editorialist-panel__review-state-row-clean-icon" });
			setIcon(cleanIcon, "eraser");
			cleanButton.createSpan({
				cls: "editorialist-panel__review-state-row-clean-text",
				text: "Clean",
			});
			cleanButton.addEventListener("click", () => {
				void plugin.cleanupReviewBatchesById(cleanablePasses.map((pass) => pass.batchId));
			});
		}
	}
}

// Spells out what a collapsed row covers: how many passes, what the suggestion
// count refers to, and the span of the work.
export function formatGroupTooltip(
	passCount: number,
	latestSuggestions: number,
	firstImportedAt: number,
	lastImportedAt: number,
	now: number = Date.now(),
): string {
	if (passCount <= 1) {
		return `Imported ${formatRelativeTime(lastImportedAt, now)}`;
	}
	return [
		`${passCount} import passes on this scene`,
		`Latest pass: ${latestSuggestions} ${latestSuggestions === 1 ? "suggestion" : "suggestions"}, imported ${formatRelativeTime(lastImportedAt, now)}`,
		`First pass imported ${formatRelativeTime(firstImportedAt, now)}`,
	].join("\n");
}

// ── contributors block ───────────────────────────────────────────────────

export function renderContributorsBlock(plugin: EditorialistPlugin, parent: HTMLElement): void {
	const allProfiles = plugin.getSortedReviewerProfiles();
	renderLibraryHeading(parent, "Contributors", "users", allProfiles.length);
	if (allProfiles.length === 0) {
		parent.createEl("p", { cls: "editorialist-panel__section-meta", text: "Contributors appear here after importing feedback." });
		return;
	}

	const profiles = allProfiles.slice(0, 5);
	const section = parent.createDiv({ cls: "editorialist-panel__contributors" });

	const list = section.createDiv({ cls: "editorialist-panel__contributors-list" });
	for (const profile of profiles) {
		// Each row opens the contributor's Edit dialog.
		const row = list.createEl("button", { cls: "editorialist-panel__contributors-row", attr: { type: "button" } });
		setAccessibleLabel(row, `Edit ${profile.displayName}`);
		row.addEventListener("click", () => void plugin.contributors.editContributorStrengths(profile.id));

		const avatarKind = resolveContributorAvatarKind(profile);
		const brand = avatarKind === "person" || avatarKind === "generic-ai" ? null : avatarKind;
		const avatarClasses = ["editorialist-panel__contributors-avatar"];
		if (avatarKind !== "person") {
			avatarClasses.push("is-ai");
		}
		if (profile.isStarred) {
			avatarClasses.push("is-starred");
		}
		if (brand) {
			avatarClasses.push(`is-provider-${brand}`);
		}
		const avatar = row.createSpan({ cls: avatarClasses.join(" ") });
		const avatarIcon = avatar.createSpan({ cls: "editorialist-panel__contributors-avatar-icon" });
		if (brand) {
			avatarIcon.addClass("is-brand");
			renderContributorBrandMark(avatarIcon, brand);
		} else if (avatarKind === "generic-ai") {
			setIcon(avatarIcon, "cpu");
		} else {
			setIcon(avatarIcon, profile.isStarred ? "user-star" : "user-round");
		}

		const main = row.createDiv({ cls: "editorialist-panel__contributors-main" });
		main.createDiv({ cls: "editorialist-panel__contributors-name", text: profile.displayName });

		const metaParts = contributorRoles(profile).map(formatReviewerTypeLabel);
		if (profile.kind === "ai" && profile.provider) {
			metaParts.push(profile.provider);
		}
		if (metaParts.length) main.createDiv({
			cls: "editorialist-panel__contributors-meta",
			text: metaParts.join(" · "),
		});

		const stat = profile.stats?.totalSuggestions ?? 0;
		if (stat > 0) {
			row.createDiv({
				cls: "editorialist-panel__contributors-stat",
				text: `${stat} ${stat === 1 ? "suggestion" : "suggestions"}`,
			});
		}
	}

	// Merging, moving a pass and the full list live in the Contributors tab.
	const all = section.createEl("a", {
		cls: "editorialist-panel__contributors-all",
		text: allProfiles.length > profiles.length ? `See all ${allProfiles.length} contributors` : "Manage contributors",
		attr: { href: "#" },
	});
	all.addEventListener("click", (event) => {
		event.preventDefault();
		plugin.openSettings("reviewer");
	});
}

// ── pure helpers ─────────────────────────────────────────────────────────

export function renderStatChip(
	parent: HTMLElement,
	icon: string,
	value: number,
	kind: string,
): void {
	const chip = parent.createSpan({
		cls: `editorialist-panel__history-stat editorialist-panel__history-stat--${kind}${value === 0 ? " is-zero" : ""}`,
	});
	const iconEl = chip.createSpan({ cls: "editorialist-panel__history-stat-icon" });
	setIcon(iconEl, icon);
	chip.createSpan({
		cls: "editorialist-panel__history-stat-value",
		text: `${value}`,
	});
}

export function formatStatsTooltip(stats: {
	accepted: number;
	rejected: number;
	rewritten: number;
	deferred: number;
}): string {
	const parts = [
		`${stats.accepted} accepted`,
		`${stats.rejected} rejected`,
		`${stats.rewritten} rewritten`,
	];
	if (stats.deferred > 0) {
		parts.push(`${stats.deferred} deferred`);
	}
	return parts.join(" · ");
}

// Builds the row title from the scenes a batch touched. One scene shows its
// basename. Two or three list them comma-separated. Four or more truncate
// to the first two plus a "+N more" suffix.
// The scenes a batch is displayed as covering. Single source of truth for both
// the row title and the Recent Reviews grouping key — if these two disagreed,
// two rows carrying the same visible title could refuse to collapse.
//
// When `scopeFolder` is set, only scenes inside it count, so a batch that
// happened to touch a note outside the active book (e.g. a content log) is
// named by its in-scope scenes alone. A null scope (no Radial Timeline book and
// no configured manuscript folder) keeps every path. If filtering would empty
// the list, the unfiltered paths are used so a fully out-of-scope batch never
// resolves to nothing.
export function resolveRecentReviewPaths(
	entry: {
		sceneOrder: readonly string[];
		importedNotePaths: readonly string[];
	},
	scopeFolder: string | null = null,
): readonly string[] {
	const allPaths = entry.sceneOrder.length > 0 ? entry.sceneOrder : entry.importedNotePaths;
	if (!scopeFolder) {
		return allPaths;
	}
	const scopedPaths = allPaths.filter((path) => isPathInFolderScope(path, scopeFolder));
	return scopedPaths.length > 0 ? scopedPaths : allPaths;
}

export function formatRecentReviewSceneTitle(
	entry: {
		sceneOrder: readonly string[];
		importedNotePaths: readonly string[];
		activeBookLabel?: string;
	},
	scopeFolder: string | null = null,
): string {
	const paths = resolveRecentReviewPaths(entry, scopeFolder);
	const titles = paths
		.map((path) => path.split("/").pop()?.replace(/\.md$/i, "")?.trim())
		.filter((title): title is string => Boolean(title));
	if (titles.length === 0) {
		return entry.activeBookLabel?.trim() || "Review pass";
	}
	if (titles.length === 1) {
		return titles[0] ?? "Review pass";
	}
	// Multi-scene batches: order by scene number, shorten each name to
	// "<number> + 2 words…", and name up to MAX_NAMED before a count suffix.
	// Short names let the title wrap to a second line (see styles.css) instead
	// of ellipsis-truncating mid-word.
	const MAX_NAMED = 4;
	const ordered = [...titles].sort(compareSceneTitles).map(shortenSceneTitle);
	if (ordered.length <= MAX_NAMED) {
		return ordered.join(", ");
	}
	const head = ordered.slice(0, MAX_NAMED).join(", ");
	return `${head}, +${ordered.length - MAX_NAMED} more`;
}

// Trims a scene name to its leading number plus two words (e.g. "51 Long Road
// Up, Part 2" -> "51 Long Road…"). Names without a numeric prefix keep their
// first two words. Anything already at or below the limit is returned as-is.
export function shortenSceneTitle(title: string): string {
	const tokens = title.split(/\s+/).filter(Boolean);
	if (tokens.length === 0) {
		return title;
	}
	const hasNumberPrefix = /^\d+(?:\.\d+)?$/.test(tokens[0] ?? "");
	const keep = hasNumberPrefix ? 3 : 2;
	if (tokens.length <= keep) {
		return tokens.join(" ");
	}
	return `${tokens.slice(0, keep).join(" ")}…`;
}

// Story order for scene names, by the scene number Editorialism anchors use:
// "14 Arrival" and "Chapter 14" are both scene 14. Numbered names come first;
// the rest, and ties, compare as text with numbers read as numbers.
export function compareSceneTitles(left: string, right: string): number {
	const leftNumber = sceneNumberFromName(left);
	const rightNumber = sceneNumberFromName(right);
	if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) return leftNumber - rightNumber;
	if (leftNumber !== null && rightNumber === null) return -1;
	if (leftNumber === null && rightNumber !== null) return 1;
	return left.localeCompare(right, undefined, { numeric: true });
}


/** Give idle reviewers an obvious next action without expanding administration. */
export function renderReviewWelcomeCard(plugin: EditorialistPlugin, parent: HTMLElement): void {
	const card = parent.createDiv({ cls: "editorialist-panel__welcome" });
	setIcon(card.createSpan({ cls: "editorialist-panel__welcome-icon" }), "messages-square");
	card.createEl("h3", { text: "Ready for your next review" });
	card.createEl("p", { text: "Import an editor’s notes, or organize your next revision session in the plan." });
	const actions = card.createDiv({ cls: "editorialist-panel__welcome-actions" });
	const start = actions.createEl("button", { text: "Import feedback", cls: "mod-cta", attr: { type: "button" } });
	start.addEventListener("click", () => { void plugin.openEditorialistModal(); });
	const plan = actions.createEl("button", { text: "Open plan", attr: { type: "button" } });
	plan.addEventListener("click", () => { void plugin.openRevisionPlanPanel(); });
}
