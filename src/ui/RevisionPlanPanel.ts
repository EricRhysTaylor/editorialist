import { setAccessibleLabel, setHoverLabel } from "./primitives/AccessibleLabel";
import { isPathInFolderScope, isPathInManuscriptScope } from "../core/VaultScope";
import { AUTHOR_PLAN_SCOPE } from "../core/planning/AuthorPlan";
import { AuthorTargetPanel } from "./AuthorTargetPanel";
import { EDITORIALIST_ICON_ID } from "./EditorialistLogoIcon";
import { deadlineLabel, kindIcons, kindLabels, pendingWorkTitle, planDayLabel } from "../core/planning/WorkPresentation";
import { nextSession, type VaultPlans } from "../core/planning/TodayAgenda";
import { runwayLanes, vaultDays, vaultEngagements } from "./VaultCalendar";
import { renderDayGrid } from "./primitives/DayGrid";
import { renderRunway } from "./primitives/Runway";
import { ItemView, Notice, TFile, TFolder, setIcon, type TAbstractFile, type WorkspaceLeaf } from "obsidian";
import type EditorialistPlugin from "../main";
import { renderPanelHeader } from "./primitives/PanelHeader";
import { MAX_CUSHION_DAYS, emptyRevisionPlan, forecastPlan, isDate, isPlanEntryComplete, localDate, movePlanEntry, progressDoneKeys, rangeText, removePlanEntries, resolvePlanSource, sourceKey, type PlanEntry, type RevisionPlan, type WorkCandidate } from "../core/planning/RevisionPlan";
import { daysBetween, summarizePlanProgress } from "../core/planning/PlanProgress";
import { estimateRange } from "../core/planning/AutoSchedule";
import { movableSessions, vaultWork } from "../core/planning/VaultSchedule";
import { type QueueHead, EditorialProjectPanel } from "./EditorialProjectPanel";
import { EditorialProjectService } from "../services/EditorialProjectService";
import { cushionProgress, deadlineState, engagementReturned, entryWorkDeadline, projectEditor, taskDocument } from "../core/planning/EditorialProject";
import { dayGrid, gridHorizon, gridWeeks, type GridDay, type GridEngagement } from "../core/planning/DayGrid";
import { engagementTrack } from "../core/planning/EngagementTrack";
import { renderCushionBar } from "./primitives/CushionBar";
import { bindCompletionMenu } from "./primitives/CompletionMenu";
import { desktopFileActions, opensInObsidian } from "./primitives/DesktopFileActions";

export const REVISION_PLAN_VIEW_TYPE = "editorialist-revision-plan";
export const AUTHOR_PLAN_VIEW_TYPE = "editorialist-author-plan";
const duration = (minutes: number): string => `${Math.round(minutes / 6) / 10} h`;
// Weeks ahead in a side panel's days, after the week gone by: enough to plan with, short enough to read.
const SIDE_WEEKS = 6;

/** Planning writes only plugin data. Source editing stays in the existing tools. */
export class RevisionPlanPanel extends ItemView {
	private plan: RevisionPlan = emptyRevisionPlan();
	private book: string | null = null;
	private candidates: WorkCandidate[] = [];
	private wordCounts: Record<string, number> = {};
	private goalWords: Record<string, number | null> = {};
	private warnings: string[] = [];
	private calendarOpen = false;
	private section: "overview" | "schedule" = "overview";
	// Each section's last open/closed state as the author left it, kept across
	// re-renders and tab switches; a section never toggled keeps its default.
	private readonly sectionOpen = new Map<string, boolean>();
	private dragging: string | null = null;
	/** A goal Today asked to edit, opened as soon as the goals are loaded. */
	private pendingGoal: string | null = null;
	private busy = false;
	private loaded = false;
	private stale = false;
	private sourceRevision = 0;
	private rtSignature = "";
	private search = "";
	private sourceFilter = "all";
	private deliveryFilter = "all";
	private backlogLimit = 12;
	private refreshTimer: number | null = null;
	private redrawTimer: number | null = null;
	// The author planner's calendar reads every plan, not only its own.
	private vault: VaultPlans | null = null;
	// A day opened from the calendar, shown in the sessions by day and scrolled to once.
	private focusDay: string | null = null;
	private revealPending = false;
	constructor(leaf: WorkspaceLeaf, private readonly plugin: EditorialistPlugin, private readonly author = false) { super(leaf); }
	private authorPanel(): AuthorTargetPanel {
		return new AuthorTargetPanel({ app: this.app, plan: this.plan, busy: this.busy, rt: this.plugin.radialBookGoals, words: this.goalWords, countFolder: (folder) => this.plugin.folderWords.count(folder), save: async (expected, next, edit) => { await this.plugin.saveAuthorGoalPlan(expected, next, edit); }, openSource: async (path) => { await this.app.workspace.openLinkText(path, "", false); } });
	}
	private projectService(): EditorialProjectService { return new EditorialProjectService(this.app); }
	// The book's next session, by the same rule Today uses (see nextSession).
	// Today also weighs writing goals, so it can name a goal session first.
	private queueHead(): QueueHead | null {
		const entry = nextSession([{ scope: this.book ?? "", plan: this.plan, candidates: this.candidates }], localDate(new Date()))?.entry;
		if (!entry) return null;
		const resolved = resolvePlanSource(entry.source, this.candidates);
		const candidate = resolved.state === "ready" ? resolved.candidate : null;
		const isTask = entry.source.kind === "preparation" && entry.source.path === this.plan.project?.id;
		return {
			title: candidate?.title ?? entry.title,
			kindLabel: kindLabels[entry.source.kind],
			detail: candidate?.detail ?? "",
			taskId: isTask ? entry.source.locator : null,
			day: entry.day,
			open: this.stale ? null : this.openAction(entry, candidate),
		};
	}

	// What opening a session means: an engagement task opens the document of
	// its related reference; other work opens its source.
	private openAction(entry: PlanEntry, candidate: WorkCandidate | null): (() => void) | null {
		if (entry.source.kind === "preparation") {
			const document = this.plan.project && entry.source.path === this.plan.project.id ? taskDocument(this.plan.project, entry.source.locator) : null;
			return document ? () => { void this.app.workspace.openLinkText(document, "", false); } : null;
		}
		return candidate ? () => { void this.plugin.openRevisionWork(candidate); } : null;
	}
	private projectPanel(): EditorialProjectPanel {
		const book = this.book;
		return new EditorialProjectPanel({ app: this.app, plan: this.plan, busy: this.busy || this.stale, service: this.projectService(), deliveries: this.plugin.getEditorialDeliveries(), saveDelivery: async (delivery) => { await this.plugin.saveEditorialDelivery(delivery); }, getReviewers: () => this.plugin.getReviewerProfiles(), manageEditor: async (id, editor) => { await this.plugin.contributors.openContributorManagementFlow(id, editor); },
			save: async (expected, next) => { if (!book || book !== this.scopeKey()) throw new Error("The active book changed. Reopen the project before saving."); await this.plugin.applyScheduledPlan(book, expected, next); },
			openSchedule: () => this.focusSection("schedule"), openSource: (path) => this.openEngagementFile(path),
			nextInQueue: () => this.queueHead(),
			wordCounts: this.wordCounts,
		});
	}
	// A working note opens in Obsidian; a file that was sent, such as a Word
	// file, opens in the computer's own app for it.
	private async openEngagementFile(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new Error("This file is unavailable. Check its path in the document's details.");
		if (opensInObsidian(file.extension)) { await this.app.workspace.openLinkText(file.path, "", false); return; }
		const files = desktopFileActions(this.app);
		if (!files) throw new Error(`Open ${file.name} from your file manager. It is at ${file.path}.`);
		files.openWithDefaultApp(file.path);
	}
	getViewType(): string { return this.author ? AUTHOR_PLAN_VIEW_TYPE : REVISION_PLAN_VIEW_TYPE; }
	getDisplayText(): string { return this.author ? "Author planner" : "Editor engagement"; }
	getIcon(): string { return EDITORIALIST_ICON_ID; }
	/** Native contributor changes share the existing refresh path and preserve input focus. */
	refreshContributorIdentity(): void { this.scheduleRefresh(); }
	/** Shows a section, and in the author planner opens a goal's editor once the goals have loaded. */
	focusSection(section: "overview" | "schedule", goalId: string | null = null, day: string | null = null): void {
		this.section = section;
		this.focusDay = day;
		this.calendarOpen = Boolean(day);
		this.contentEl.scrollTop = 0;
		this.pendingGoal = goalId;
		if (this.author && (section === "schedule" || day)) { this.openDay(day); return; }
		this.render();
	}
	/** Opens the author planner's sessions, by day at `day` when one is given. */
	private openDay(day: string | null): void {
		if (this.author) {
			this.sectionOpen.set("author-sessions", true);
			const fold = this.contentEl?.querySelector<HTMLDetailsElement>('[data-plan-section="author-sessions"]');
			if (fold) fold.open = true;
		}
		this.focusDay = day;
		this.revealPending = true;
		this.render();
	}
	private revealDay(root: HTMLElement): void {
		if (!this.revealPending || !this.loaded) return;
		this.revealPending = false;
		const target = this.focusDay ? root.querySelector<HTMLElement>(`[data-plan-day="${this.focusDay}"]`) : root.querySelector<HTMLElement>("[data-plan-section='author-sessions']");
		target?.scrollIntoView({ block: this.author ? "start" : "nearest", behavior: "smooth" });
	}
	/**
	 * The author planner on one page: what lies ahead as a lane per goal and
	 * engagement, the days as squares filled by what is planned, then the
	 * goals. The sessions themselves and the setup behind them (time set aside,
	 * work to schedule) fold away below, since they are opened far less often
	 * than the picture is read.
	 */
	private renderAuthor(root: HTMLElement): void {
		for (const warning of [...(this.vault?.notices ?? []), ...this.warnings]) root.createEl("p", { cls: "editorialist-plan__warning", text: warning });
		if (!this.loaded) { root.createEl("p", { cls: "editorialist-plan__hint", text: "Loading your plans…" }); return; }
		const today = localDate(new Date());
		// The planner's own plan is the current one; the rest are as last read.
		const plans = (this.vault?.plans ?? []).map((plan) => plan.scope === AUTHOR_PLAN_SCOPE ? { ...plan, plan: this.plan, candidates: this.candidates } : plan);
		const engagements = vaultEngagements(this.plugin, plans, today);
		const goals = this.plan.targets ?? [];
		const weeks = vaultDays(this.plugin, plans, today, undefined, { before: 1, most: SIDE_WEEKS });
		// The squares stop SIDE_WEEKS out; "Ahead of you" runs on to the last thing due.
		const from = weeks[0]![0]!.day, to = weeks[weeks.length - 1]![6]!.day;
		const lanes = runwayLanes(goals, engagements, this.goalWords, from, today, this.plan.scheduling?.balance === "goals");
		if (lanes.length) {
			const ahead = root.createDiv({ cls: "editorialist-author__panel" });
			const head = ahead.createDiv({ cls: "editorialist-author__panel-head" });
			head.createSpan({ cls: "editorialist-project__eyebrow", text: "Ahead of you" });
			const range = head.createSpan({ cls: "editorialist-author__panel-range" });
			const end = renderRunway(ahead, lanes, from, to, today);
			range.setText(`${planDayLabel(from)} – ${planDayLabel(end)}`);
		}
		const calendar = this.daysPanel(root, weeks, "Click to plan this day");
		const ahead = weeks.flat().filter((day) => day.day >= today);
		const sessions = ahead.reduce((sum, day) => sum + day.sessions.length, 0);
		const over = ahead.filter((day) => day.state === "over").length;
		const foot = calendar.createDiv({ cls: "editorialist-author__panel-foot" });
		foot.createSpan({ text: [sessions ? `${sessions} ${sessions === 1 ? "session" : "sessions"} planned` : "Nothing scheduled yet", ...(over ? [`${over} ${over === 1 ? "day" : "days"} over`] : [])].join(" · ") });
		const available = this.available().length;
		// Goals and each engagement's tasks are planned together, against one set of hours.
		const waiting = vaultWork(plans).length, movable = movableSessions(plans);
		const fill = this.button(foot, "", () => this.plugin.openAuthorScheduler(), !(waiting || movable) || this.stale);
		fill.addClass("editorialist-plan__autoplan");
		if (waiting) fill.addClass("mod-cta");
		setIcon(fill.createSpan(), "calendar-plus");
		fill.createSpan({ text: "Fill my days" });
		setHoverLabel(fill, waiting ? `Plan ${waiting} ${waiting === 1 ? "piece" : "pieces"} of work around your time and deadlines` : movable ? "Move your sessions so your days fit together" : "Everything already has its sessions in the plan");

		const panel = this.authorPanel();
		panel.render(root);
		if (this.pendingGoal && !this.busy) {
			const goal = this.plan.targets?.find((target) => target.id === this.pendingGoal);
			this.pendingGoal = null;
			if (goal) panel.edit(goal); else new Notice("That goal is no longer in your planner.");
		}

		const open = this.plan.entries.filter((entry) => !isPlanEntryComplete(entry, this.candidates, this.doneKeys())).length;
		const sessionsFold = root.createEl("details", { cls: "editorialist-author__fold", attr: { "data-plan-section": "author-sessions" } });
		const sessionsHead = sessionsFold.createEl("summary");
		setIcon(sessionsHead.createSpan({ cls: "editorialist-author__fold-icon" }), "list-ordered");
		sessionsHead.createSpan({ cls: "editorialist-author__fold-title", text: "Sessions" });
		sessionsHead.createSpan({ cls: "editorialist-author__fold-value", text: open ? `${open} open` : "None yet" });
		const sessionsBody = sessionsFold.createDiv({ cls: "editorialist-author__fold-body" });
		this.renderSessions(sessionsBody);
		if (!open) sessionsBody.createEl("p", { cls: "editorialist-plan__hint", text: "Fill my days schedules sessions for your goals and for what's due to your editor. You can also add them one at a time from Capacity & work." });

		const setup = root.createEl("details", { cls: "editorialist-author__fold", attr: { "data-plan-section": "author-setup" } });
		const setupHead = setup.createEl("summary");
		setIcon(setupHead.createSpan({ cls: "editorialist-author__fold-icon" }), "sliders-horizontal");
		setupHead.createSpan({ cls: "editorialist-author__fold-title", text: "Capacity & work" });
		const weekly = this.plan.capacity.reduce((sum, minutes) => sum + minutes, 0);
		setupHead.createSpan({ cls: "editorialist-author__fold-value", text: [`${duration(weekly)} a week`, ...(available ? [`${available} to schedule`] : [])].join(" · ") });
		const setupBody = setup.createDiv({ cls: "editorialist-author__fold-body" });
		this.renderCapacity(setupBody);
		this.renderBacklog(setupBody);
	}
	async onOpen(): Promise<void> {
		this.contentEl.addClass("editorialist-plan");
		const markStale = (): void => {
			this.stale = true;
			this.sourceRevision++;
			for (const button of Array.from(this.contentEl.querySelectorAll<HTMLButtonElement>("[data-plan-source-action]"))) button.disabled = true;
			this.contentEl.setAttribute("aria-busy", "true");
			this.scheduleRefresh();
		};
		this.register(() => { if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer); this.cancelRedraw(); });
		if (this.author) {
			this.rtSignature = JSON.stringify(this.plugin.radialBookGoals.status());
			this.registerInterval(window.setInterval(() => {
				const current = JSON.stringify(this.plugin.radialBookGoals.status());
				if (current !== this.rtSignature) { this.rtSignature = current; markStale(); }
			}, 2000));
		}
		const sourceChanged = (file: TAbstractFile, oldPath?: string): void => {
			if (this.isRelevantSource(file, oldPath)) markStale();
		};
		this.registerEvent(this.app.vault.on("modify", sourceChanged));
		this.registerEvent(this.app.vault.on("create", sourceChanged));
		this.registerEvent(this.app.vault.on("delete", sourceChanged));
		this.registerEvent(this.app.vault.on("rename", sourceChanged));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => { if (this.book !== this.scopeKey()) markStale(); }));
		this.registerEvent(this.app.workspace.on("editor-change", (_editor, info) => { if (info.file) sourceChanged(info.file); }));
		// Obsidian can await onOpen before layout-ready. The plugin refreshes
		// restored panels once the review files have finished loading.
		if (this.app.workspace.layoutReady === false) return;
		await this.refresh();
	}
	/** Rebuild only for manuscript work, agendas or references used by this plan. */
	private isRelevantSource(file: TAbstractFile, oldPath?: string): boolean {
		// Author goals live in plugin data and their RT link has its own change
		// check; only notes counted by a word goal change them.
		if (this.author) {
			const folders = (this.plan.targets ?? []).flatMap((target) => target.words && !target.done && target.words.folder ? [target.words.folder] : []);
			return [file.path, oldPath].filter((path): path is string => Boolean(path)).some((path) => folders.some((root) => isPathInFolderScope(path, root) || (file instanceof TFolder && isPathInFolderScope(root, path))));
		}
		const folder = file instanceof TFolder;
		const scope = this.plugin.getActiveBookScopeInfo();
		const references = [
			...this.candidates.map((candidate) => candidate.path),
			...this.plan.entries.map((entry) => entry.source.path),
			...(this.plan.project?.materials.flatMap((material) => [material.source, material.exportPath]) ?? []),
			...(this.plan.project?.records.map((record) => record.referencePath) ?? []),
		].filter(Boolean);
		return [file.path, oldPath].some((path) => {
			if (!path) return false;
			if (references.some((reference) => reference === path || (folder && isPathInFolderScope(reference, path)))) return true;
			if (!folder && !path.toLowerCase().endsWith(".md")) return false;
			const root = this.plugin.getEditorialismFolder();
			if (isPathInFolderScope(path, root) || (folder && isPathInFolderScope(root, path))) return true;
			if (folder) return Boolean(scope.sourceFolder && (isPathInFolderScope(path, scope.sourceFolder) || isPathInFolderScope(scope.sourceFolder, path)));
			return file instanceof TFile && isPathInManuscriptScope(path, scope);
		});
	}
	// Sources change constantly while the author works; the plan follows on
	// its own after a pause instead of waiting for a manual refresh, so
	// finished work shows up as it happens. It waits while the author is
	// typing in one of the panel's own fields, and while a save is in flight.
	private scheduleRefresh(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			const focused = this.contentEl.ownerDocument.activeElement;
			if (this.busy || (focused && this.contentEl.contains(focused) && focused.matches("input, select, textarea"))) {
				this.scheduleRefresh();
				return;
			}
			void this.refresh();
		}, 2500);
	}
	private doneKeys(): ReadonlySet<string> { return progressDoneKeys(this.plan); }
	private scopeKey(): string | null {
		if (this.author) return AUTHOR_PLAN_SCOPE;
		const folder = this.plugin.getActiveBookScopeInfo().sourceFolder?.replace(/\/$/, "");
		return folder ? JSON.stringify(["folder", folder]) : null;
	}
	async refresh(): Promise<void> {
		if (this.busy) { this.scheduleRefresh(); return; }
		this.busy = true;
		this.contentEl.setAttribute("aria-busy", "true");
		// Keep the existing page in place during background reads.
		if (!this.loaded) this.render();
		try {
			if (this.author) { this.vault = await this.plugin.collectVaultPlans(); this.goalWords = (await this.plugin.recordAuthorWordGoals()).counts; }
			else await this.plugin.refreshActiveBookScope();
			const book = this.scopeKey();
			const revision = this.sourceRevision;
			const revisionWork = this.author ? null : await this.plugin.collectRevisionWork();
			const work = revisionWork ?? this.plugin.collectAuthorWork();
			if (book !== this.scopeKey()) { this.stale = true; return; }
			if (this.book && this.book !== book) {
				this.focusDay = null;
				this.calendarOpen = false;
				this.section = "overview";
				this.search = "";
				this.sourceFilter = this.deliveryFilter = "all";
			}
			this.book = book;
			this.candidates = work.candidates;
			this.warnings = work.warnings;
			this.loaded = true;
			this.stale = revision !== this.sourceRevision;
			// Only a current read may advance progress; work whose source failed
			// to load is held open rather than counted as finished.
			if (revisionWork && book && !this.stale) await this.plugin.recordRevisionProgress(book, revisionWork);
			const plan = this.author ? this.plugin.getAuthorPlanningPlan() : book ? this.plugin.getRevisionPlan(book) : emptyRevisionPlan();
			if (book !== this.scopeKey()) { this.stale = true; return; }
			this.plan = plan;
			this.wordCounts = await this.plugin.materialWordCounts(plan.project);
			if (this.author) this.rtSignature = JSON.stringify(this.plugin.radialBookGoals.status());
			this.stale = revision !== this.sourceRevision;
		} catch { this.stale = true; this.warnings = ["Could not load the revision plan. Refresh to try again."]; }
		finally {
			this.busy = false;
			if (this.book !== this.scopeKey()) {
				// Never display the previous engagement under a newly selected manuscript.
				this.book = null; this.plan = emptyRevisionPlan(); this.candidates = []; this.warnings = []; this.loaded = false;
				this.scheduleRefresh();
			}
			this.contentEl.setAttribute("aria-busy", "false");
			this.render();
		}
	}
	private async change(update: (plan: RevisionPlan) => void): Promise<void> {
		if (this.busy || !this.book || this.book !== this.scopeKey()) {
			new Notice("Refresh the revision plan for the active book first."); return;
		}
		this.busy = true;
		for (const control of Array.from(this.contentEl.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("input, button, select"))) control.disabled = true;
		const next = this.author ? this.plugin.getAuthorPlanningPlan() : this.plugin.getRevisionPlan(this.book);
		const hours = JSON.stringify(next.capacity);
		update(next);
		let saved = false;
		try {
			await this.plugin.saveRevisionPlan(this.book, next);
			saved = true;
		} catch { new Notice("Could not save the revision plan. Refresh before continuing."); this.stale = true; }
		this.plan = this.author ? this.plugin.getAuthorPlanningPlan() : this.plugin.getRevisionPlan(this.book);
		this.busy = false;
		this.render();
		// Every plan shares the hours, and the day squares read them from every
		// plan, so an hours change re-reads them all, not just this page's own.
		if (saved && JSON.stringify(next.capacity) !== hours) await this.plugin.refreshPlanViews();
	}
	/**
	 * Unschedules the session whose Day was cleared. Leaving the field is what
	 * commits it, so unlike change() this neither disables nor redraws the page:
	 * the click or Tab that left the field still has to land.
	 */
	private async clearDay(book: string, id: string): Promise<void> {
		const read = (): RevisionPlan => this.author ? this.plugin.getAuthorPlanningPlan() : this.plugin.getRevisionPlan(book);
		const next = read();
		const entry = next.entries.find((item) => item.id === id);
		if (!entry?.day) return;
		entry.day = null;
		delete entry.locked;
		// The plan in memory changes at once, so the next action builds on the clear.
		const save = this.plugin.saveRevisionPlan(book, next);
		if (this.book === book) this.plan = read();
		this.redrawWhenIdle();
		try { await save; }
		catch {
			new Notice("Could not save the revision plan. Refresh before continuing.");
			this.stale = true;
			if (this.book === book) this.plan = read();
			// The redraw can wait on another field, so the dates that came back show at once.
			for (const field of Array.from(this.contentEl.querySelectorAll<HTMLInputElement>("input[data-plan-entry-day]"))) {
				const date = this.plan.entries.find((item) => item.id === field.dataset.planEntryDay)?.day;
				if (date && field.value === "" && field !== field.ownerDocument.activeElement) field.value = date;
			}
			this.redrawWhenIdle();
		}
	}
	private cancelRedraw(): void {
		if (this.redrawTimer !== null) window.clearTimeout(this.redrawTimer);
		this.redrawTimer = null;
	}
	/** Redraws once the author is not pressing, dragging, typing in or tabbing through the page. */
	private redrawWhenIdle(): void {
		this.cancelRedraw();
		this.redrawTimer = window.setTimeout(() => {
			this.redrawTimer = null;
			const inUse = this.busy || this.dragging || this.contentEl.matches(":active") || this.contentEl.querySelector("input:focus, select:focus, textarea:focus, :focus-visible");
			if (inUse) this.redrawWhenIdle(); else this.render();
		}, 150);
	}
	private button(parent: HTMLElement, label: string, action: () => void, disabled = false): HTMLButtonElement {
		const button = parent.createEl("button", { text: label, attr: { type: "button" } });
		button.disabled = disabled || this.busy;
		button.addEventListener("click", action);
		return button;
	}
	private sourceButton(parent: HTMLElement, label: string, action: () => void, disabled = false): void {
		const button = this.button(parent, label, () => {
			if (this.stale || this.book !== this.scopeKey()) { new Notice("Refresh sources before continuing."); return; }
			action();
		}, disabled || this.stale);
		button.setAttribute("data-plan-source-action", "");
	}
	private input(parent: HTMLElement, label: string, type: string, value: string, change: (value: string) => void): HTMLInputElement {
		const wrapper = parent.createEl("label", { cls: type === "checkbox" ? "editorialist-plan__field editorialist-plan__field--checkbox" : "editorialist-plan__field" });
		wrapper.createSpan({ text: label });
		const input = wrapper.createEl("input", { type, value });
		input.disabled = this.busy;
		if (type === "number") { input.min = "0"; input.step = "1"; }
		input.addEventListener("change", () => { if (input.checkValidity()) change(input.value); else input.reportValidity(); });
		return input;
	}
	private render(): void {
		this.cancelRedraw();
		const container = this.contentEl;
		for (const item of Array.from(container.querySelectorAll<HTMLDetailsElement>("details[data-plan-section]"))) { const key = item.dataset.planSection; if (key) this.sectionOpen.set(key, item.open); }
		// Background refreshes re-render; keep the author's place.
		const scrollTop = container.scrollTop;
		container.empty();
		renderPanelHeader(container, this.plugin, this.getViewType(), this.getDisplayText(), this.author ? "Across your vault" : undefined, this.author ? { label: "Add goal", action: () => this.authorPanel().edit(), disabled: this.busy || !this.loaded } : undefined);
		const root = container.createDiv({ cls: "editorialist-plan__body" });
		if (this.author) {
			this.renderAuthor(root);
			this.restoreSections(root);
			container.scrollTop = scrollTop;
			this.revealDay(root);
			return;
		}

		if (this.plan.project && this.section === "overview") {
			for (const warning of this.warnings) root.createEl("p", { cls: "editorialist-plan__warning", text: warning });
			const project = this.projectPanel();
			project.renderOverview(root);
			project.renderHistory(root);
			this.restoreSections(root);
			if (this.busy) for (const control of Array.from(root.querySelectorAll<HTMLButtonElement>("button"))) control.disabled = true;
			container.scrollTop = scrollTop;
			return;
		}
		if (this.book && this.loaded && !this.plan.project) this.projectPanel().renderOverview(root);
		const toolbar = root.createDiv({ cls: "editorialist-plan__toolbar" });
		if (this.plan.project) {
			const back = this.button(toolbar, "Engagement", () => this.focusSection("overview"));
			const arrow = back.createSpan();
			setIcon(arrow, "arrow-left");
			back.prepend(arrow);
			back.addClass("editorialist-plan__back");
		} else {
			toolbar.createEl("strong", { text: "Schedule" });
		}
		const calendar = this.button(toolbar, "", () => {
			this.calendarOpen = !this.calendarOpen;
			if (!this.calendarOpen) this.focusDay = null;
			this.render();
			this.contentEl.querySelector<HTMLButtonElement>(".editorialist-plan__calendar-toggle")?.focus({ preventScroll: true });
		});
		calendar.addClass("editorialist-plan__icon-button", "editorialist-plan__calendar-toggle");
		calendar.setAttribute("aria-expanded", String(this.calendarOpen));
		setHoverLabel(calendar, this.calendarOpen ? "Hide calendar" : "Show calendar");
		setIcon(calendar.createSpan(), "calendar-days");
		const refresh = this.button(toolbar, "", () => { void this.refresh(); });
		refresh.addClass("editorialist-plan__icon-button");
		setHoverLabel(refresh, "Re-read manuscript notes and feedback to update available work and progress.");
		setIcon(refresh.createSpan(), "refresh-cw");
		for (const warning of this.warnings) root.createEl("p", { cls: "editorialist-plan__warning", text: warning });
		if (!this.book || !this.loaded) return;
		if (this.calendarOpen) this.renderBookDays(root);
		this.renderSessions(root);
		if (!this.focusDay) this.renderBacklog(root);
		if (this.plan.entries.length) this.renderSummary(root);
		this.renderProgress(root);
		this.renderCapacity(root);
		this.restoreSections(root);
		container.scrollTop = scrollTop;
		this.revealDay(root);
	}
	/**
	 * This book's days as squares, as the author planner draws them for the
	 * whole vault: its sessions against the time set aside, and the dates of
	 * its engagement. A day opens in the sessions by day below.
	 */
	private renderBookDays(root: HTMLElement): void {
		const today = localDate(new Date());
		const plans = [{ scope: this.book ?? "", plan: this.plan, candidates: this.candidates }];
		const engagements: GridEngagement[] = [];
		const project = this.plan.project;
		if (project) {
			const track = engagementTrack(project, engagementReturned(project, this.plugin.getEditorialDeliveries()).date ?? null, today);
			if (track.stages.length && track.current !== "done") engagements.push({ label: project.title, editor: projectEditor(project, this.plugin.getReviewerProfiles()).name, track, start: project.submissionDate });
		}
		const weeks = dayGrid(plans, [], engagements, today, Math.min(SIDE_WEEKS, gridWeeks(today, gridHorizon([], engagements, plans))), 1);
		const calendar = this.daysPanel(root, weeks, "Click to see this day's sessions");
		const ahead = weeks.flat().filter((day) => day.day >= today);
		const sessions = ahead.reduce((sum, day) => sum + day.sessions.length, 0);
		const over = ahead.filter((day) => day.state === "over").length;
		const foot = calendar.createDiv({ cls: "editorialist-author__panel-foot" });
		foot.createSpan({ text: [sessions ? `${sessions} ${sessions === 1 ? "session" : "sessions"} planned` : "Nothing scheduled yet", ...(over ? [`${over} ${over === 1 ? "day" : "days"} over`] : [])].join(" · ") });
		// The engagement's tasks share their days with the author's goals, so they are planned together.
		if (project) {
			const fill = this.button(foot, "", () => this.plugin.openAuthorScheduler(), this.stale);
			fill.addClass("editorialist-plan__autoplan");
			setIcon(fill.createSpan(), "calendar-plus");
			fill.createSpan({ text: "Fill my days" });
			setHoverLabel(fill, "Plan this engagement's tasks together with your writing goals");
		}
	}
	/**
	 * "Your days": the week gone by, this week with its time done and planned
	 * against the hours set aside, then the weeks ahead, the squares sharing
	 * the panel's width.
	 */
	private daysPanel(root: HTMLElement, weeks: GridDay[][], hint: string): HTMLElement {
		const calendar = root.createDiv({ cls: "editorialist-author__panel" });
		const head = calendar.createDiv({ cls: "editorialist-author__panel-head" });
		head.createSpan({ cls: "editorialist-project__eyebrow", text: "Your days" });
		head.createSpan({ cls: "editorialist-author__panel-range", text: `${planDayLabel(weeks[0]![0]!.day)} – ${planDayLabel(weeks[weeks.length - 1]![6]!.day)}` });
		renderDayGrid(calendar, weeks, { hint, fluid: true, load: true, open: (day) => this.openDay(day.day) });
		for (const cell of Array.from(calendar.querySelectorAll<HTMLButtonElement>("button[data-day]"))) {
			const day = cell.dataset.day;
			if (!day) continue;
			cell.setAttribute("aria-pressed", String(this.focusDay === day));
			this.dropTarget(cell, (id) => { void this.edit(id, (entry) => { entry.day = day; }); });
		}
		return calendar;
	}
	/** A single priority list. Picking a calendar date narrows it to that day's sessions. */
	private renderSessions(root: HTMLElement): void {
		const open = this.plan.entries.filter((entry) => !isPlanEntryComplete(entry, this.candidates, this.doneKeys()));
		const day = this.focusDay;
		const visible = day ? open.filter((entry) => entry.day === day) : open;
		if (day || visible.length) {
			const heading = root.createDiv({ cls: "editorialist-plan__section-heading" });
			if (day) heading.dataset.planDay = day;
			heading.createEl("h3", { text: day ? planDayLabel(day) : this.author ? "Planned sessions" : "Work plan" });
			if (day) {
				const clear = this.button(heading, "Show all", () => {
					this.focusDay = null;
					this.render();
				});
				clear.addClass("editorialist-plan__clear-day");
				const upper = visible.reduce((sum, entry) => sum + (entry.highMinutes ?? 0), 0);
				const unknown = visible.filter((entry) => entry.highMinutes === null || entry.lowMinutes === null).length;
				const capacity = this.plan.capacity[new Date(day + "T12:00:00").getDay()] ?? 0;
				root.createEl("p", { cls: "editorialist-plan__hint", text: !visible.length ? "No open sessions on this day."
					: unknown === visible.length ? `${visible.length} ${visible.length === 1 ? "session" : "sessions"} · ${duration(capacity)} available`
					: `${duration(upper)} estimated · ${duration(capacity)} available${unknown ? ` · ${unknown} unestimated` : ""}` });
			} else {
				heading.createSpan({ text: String(visible.length) });
			}
		}
		for (const entry of visible) this.renderEntry(root, entry);
		const completed = this.plan.entries.filter((entry) => (!day || entry.day === day) && isPlanEntryComplete(entry, this.candidates, this.doneKeys()));
		if (completed.length) {
			const details = root.createEl("details", { attr: { "data-plan-section": "completed" } });
			details.createEl("summary", { text: completed.length === 1 ? "1 finished session or resolved source" : `${completed.length} finished sessions or resolved sources` });
			for (const entry of completed) this.renderEntry(details, entry);
		}
	}
	private restoreSections(root: HTMLElement): void {
		for (const item of Array.from(root.querySelectorAll<HTMLDetailsElement>("details[data-plan-section]"))) {
			const open = item.dataset.planSection ? this.sectionOpen.get(item.dataset.planSection) : undefined;
			if (open !== undefined) item.open = open;
		}
	}
	// What has actually moved, across the whole book — planned or not, in
	// order or not. The queue below only knows what was added to it; this is
	// the cue that work is getting done.
	private renderProgress(root: HTMLElement): void {
		const progress = this.plan.progress;
		if (!progress) return;
		const today = localDate(new Date());
		const summary = summarizePlanProgress(progress, today, this.plan.deadline);
		const total = summary.done + summary.remaining;
		if (!total) return;
		const progressSection = root.createEl("details", { cls: "editorialist-plan__book-progress", attr: { "data-plan-section": "book-progress" } });
		const heading = progressSection.createEl("summary");
		heading.createSpan({ text: "Book progress" });
		heading.createSpan({ cls: "editorialist-plan__capacity-value", text: `${summary.done} of ${total} done` });
		const card = progressSection.createDiv({ cls: "editorialist-plan__momentum" });
		const label = card.createDiv({ cls: "editorialist-plan__summary-label" });
		setIcon(label.createSpan(), "trending-up");
		label.createSpan({ text: "Progress across the book" });
		label.createSpan({ cls: "editorialist-plan__momentum-since", text: progress.since === today ? "since today" : `since ${planDayLabel(progress.since)}` });
		const headline = card.createDiv({ cls: "editorialist-plan__momentum-headline" });
		headline.createEl("strong", { text: `${summary.done} done` });
		headline.createSpan({ text: ` · ${summary.remaining} to go` });
		const progressBar = card.createEl("progress", { cls: "editorialist-plan__progress", attr: { max: String(total), value: String(summary.done) } });
		setAccessibleLabel(progressBar, `${summary.done} of ${total} pieces of work done`);
		const recent = card.createDiv({ cls: "editorialist-plan__momentum-recent" });
		for (const [value, text] of [[summary.doneToday, "today"], [summary.doneLast7Days, "last 7 days"]] as const) {
			const item = recent.createSpan({ cls: value ? "is-active" : "" });
			item.createEl("strong", { text: String(value) });
			item.createSpan({ text: ` ${text}` });
		}
		const kinds = card.createDiv({ cls: "editorialist-plan__momentum-kinds" });
		for (const [kind, text] of [["batch", "Line edits"], ["directive", "Editorialisms"], ["pending", "Notes"], ["preparation", "Engagement tasks"], ["response", "Responses"]] as const) {
			const counts = summary.byKind[kind];
			if (!counts.done && !counts.remaining) continue;
			kinds.createSpan({ text: `${text} ${counts.done}/${counts.done + counts.remaining}` });
		}
		// Recording a decision is real progress on a directive even though the
		// directive stays open until its passages are carried through, so it
		// is counted live from the agendas rather than as finished work.
		const decisions = this.candidates.filter((candidate) => candidate.kind === "directive" && !candidate.inactive && candidate.decision);
		if (decisions.length) {
			const made = decisions.filter((candidate) => candidate.decision === "made").length;
			kinds.createSpan({ cls: made ? "is-active" : "", text: `Decisions ${made}/${decisions.length}` });
		}
		if (summary.neededPerDay !== null && summary.remaining > 0 && summary.daysLeft) {
			const elapsed = daysBetween(progress.since, today) + 1;
			const needed = Math.ceil(summary.neededPerDay);
			const pace = card.createEl("p", { cls: "editorialist-plan__momentum-pace", text: `${summary.remaining} left over ${summary.daysLeft} ${summary.daysLeft === 1 ? "day" : "days"} · about ${needed} a day to finish by ${planDayLabel(this.plan.deadline!)}` });
			// An average needs a few days behind it before it says anything.
			if (elapsed >= 3) {
				pace.appendText(` · averaging ${Math.round(summary.averagePerDay * 10) / 10} a day`);
				if (summary.averagePerDay < summary.neededPerDay) pace.addClass("is-warning");
			}
		}
		// Book progress and the plan below are different measures; say how far
		// apart they are, so a plan holding one task does not read as the
		// whole picture.
		const planned = this.plan.entries.filter((entry) => !isPlanEntryComplete(entry, this.candidates, this.doneKeys())).length;
		if (summary.remaining > planned) card.createEl("p", { cls: "editorialist-plan__hint", text: `Your plan holds ${planned} of these ${summary.remaining}. Auto-plan brings the rest in and spreads it over your working days.` });
		else if (!summary.done) card.createEl("p", { cls: "editorialist-plan__hint", text: "Finished passes, directives, and notes count here as you work — in the plan or not." });
	}
	private renderSummary(root: HTMLElement): void {
		const forecast = forecastPlan(this.plan, this.candidates);
		const open = this.plan.entries.filter((entry) => !isPlanEntryComplete(entry, this.candidates, this.doneKeys()));
		// With one task and no deadline its own date and estimate already tell the story.
		// Always surface conflicts, even when there is no separate forecast to show.
		if (this.plan.entries.length === 1 && open.length && !this.plan.deadline
			&& !forecast.unlinkedCount && !forecast.afterDeadlineCount && !forecast.inCushionCount
			&& !forecast.overloadedDays.length && !forecast.dependencyWarnings.length
			&& !open.some((entry) => entry.day && entry.day < localDate(new Date()))) return;
		const summary = root.createDiv({ cls: "editorialist-plan__summary" });
		const label = summary.createDiv({ cls: "editorialist-plan__summary-label" });
		setIcon(label.createSpan(), "calendar-check");
		label.createSpan({ text: this.plan.deadline ? `Working toward ${planDayLabel(this.plan.deadline)}` : "Your revision plan" });
		const estimated = open.some((entry) => entry.required && entry.lowMinutes !== null && entry.highMinutes !== null);
		const totals = [
			!open.length ? "All planned work finished" : estimated ? rangeText(duration(forecast.lowMinutes), duration(forecast.highMinutes)) + " estimated" : "",
			forecast.unknownCount ? `${forecast.unknownCount} without estimates` : "",
			forecast.unscheduledCount ? `${forecast.unscheduledCount} unscheduled` : "",
		].filter(Boolean);
		if (totals.length) summary.createEl("p", { text: totals.join(" · ") });
		const resolved = this.plan.entries.length - open.length;
		const progress = summary.createEl("progress", { cls: "editorialist-plan__progress", attr: { max: String(this.plan.entries.length), value: String(resolved) } });
		setAccessibleLabel(progress, `${resolved} of ${this.plan.entries.length} planning tasks finished`);
		progress.createSpan({ text: `${resolved} / ${this.plan.entries.length}` });
		if (forecast.availableMinutes !== null) {
			const uncertain = forecast.unknownCount || forecast.unlinkedCount || this.warnings.length || this.stale;
			const over = forecast.highMinutes > forecast.availableMinutes;
			const status = summary.createEl("p", { cls: "editorialist-plan__forecast-status", text: over ? `Over budget · ${duration(forecast.availableMinutes)} available` : uncertain ? "Estimate incomplete · Add time ranges to plan confidently" : `${duration(forecast.availableMinutes)} available · Required work fits` });
			if (over) status.addClass("is-warning");
		}
		const issues = [
			forecast.unlinkedCount ? `${forecast.unlinkedCount} ${forecast.unlinkedCount === 1 ? "task needs" : "tasks need"} relinking` : "",
			forecast.afterDeadlineCount ? `${forecast.afterDeadlineCount} required tasks fall after the deadline` : "",
			forecast.inCushionCount ? `${forecast.inCushionCount} ${forecast.inCushionCount === 1 ? "session falls" : "sessions fall"} inside your cushion before a deadline` : "",
			forecast.overloadedDays.length ? `Over capacity: ${forecast.overloadedDays.map(planDayLabel).join(", ")}` : "",
			forecast.dependencyWarnings.length ? (forecast.dependencyWarnings.length === 1 ? "1 task needs prerequisite checks" : `${forecast.dependencyWarnings.length} tasks need prerequisite checks`) : "",
			open.some((entry) => entry.day && entry.day < localDate(new Date())) ? "Past dates need rescheduling" : "",
		].filter(Boolean);
		for (const issue of issues) summary.createDiv({ cls: "editorialist-plan__warning", text: issue });
		const notes = summary.createEl("details", { cls: "editorialist-plan__estimate-notes", attr: { "data-plan-section": "estimate-notes" } });
		notes.createEl("summary", { text: "How this estimate works" });
		notes.createEl("p", { text: `Selected required work only. Optional work still occupies daily capacity. Unestimated work is not counted as zero. Work due to an editor aims to finish ${this.plan.cushionDays} ${this.plan.cushionDays === 1 ? "day" : "days"} early.` });
	}
	// The plan only counts work that is in it. Auto-plan brings every open
	// batch, directive, and pending edit in at once, estimated and spread over
	// the working days to the deadline, so the plan reflects the whole book
	// instead of the one or two items added by hand.
	private renderAutoPlanButton(parent: HTMLElement): void {
		const count = this.available().length;
		const button = this.button(parent, "", () => this.plugin.openDeliveryScheduler(null), !count || this.stale);
		button.addClass("editorialist-plan__autoplan", "mod-cta");
		setIcon(button.createSpan(), "calendar-range");
		button.createSpan({ text: `Auto-plan all ${count} open ${count === 1 ? "item" : "items"}` });
	}
	private renderCapacity(root: HTMLElement): void {
		const details = root.createEl("details", { cls: "editorialist-plan__capacity", attr: { "data-plan-section": "capacity" } });
		const summary = details.createEl("summary");
		setIcon(summary.createSpan(), "sliders-horizontal");
		summary.createSpan({ text: "Deadline & capacity" });
		summary.createSpan({ cls: "editorialist-plan__capacity-value", text: this.plan.deadline ? planDayLabel(this.plan.deadline) : "Set up" });
		this.input(details, "Schedule deadline", "date", this.plan.deadline ?? "", (value) => { void this.change((plan) => { plan.deadline = isDate(value) ? value : null; }); });
		const days = details.createDiv({ cls: "editorialist-plan__fields" });
		["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].forEach((day, index) => {
			const input = this.input(days, `${day} minutes`, "number", String(this.plan.capacity[index]), (value) => { void this.change((plan) => { plan.capacity[index] = Math.min(1440, Number(value)); }); });
			input.max = "1440";
		});
		if (!this.author) {
			const cushion = this.input(details, "Finish early by (days)", "number", String(this.plan.cushionDays), (value) => { void this.change((plan) => { plan.cushionDays = Math.max(0, Math.min(MAX_CUSHION_DAYS, Math.round(Number(value) || 0))); }); });
			cushion.min = "0"; cushion.max = String(MAX_CUSHION_DAYS);
		}
		details.createEl("p", { text: this.author ? "Set zero for days off. These are your hours for every book and every goal; they repeat weekly and include a full allowance for today." : "Set zero for days off. These are your hours for every book and every goal; they repeat weekly and include a full allowance for today. Work due to an editor is planned to finish this many days before its deadline, so a slow week does not make you late." });
	}
	// A queue card reads like the engagement rows: a drag handle at the left,
	// the work in the middle led by a check circle that finishes or reopens the
	// session, and quiet icon actions at the right. Scheduling
	// fields stay one click away instead of a footer of grey text buttons;
	// the date and estimate chips open them too.
	private renderEntry(parent: HTMLElement, entry: PlanEntry): void {
		// A session left open past its day is overdue whatever its place in
		// the queue: the order is priority, the day is the commitment.
		const overdue = entry.day !== null && entry.day < localDate(new Date()) && !isPlanEntryComplete(entry, this.candidates, this.doneKeys());
		const row = parent.createDiv({ cls: `editorialist-plan__entry${entry.done ? " is-done" : ""}${overdue ? " is-overdue" : ""}`, attr: { "data-work-kind": entry.source.kind } });
		const resolved = resolvePlanSource(entry.source, this.candidates);
		const layout = row.createDiv({ cls: "editorialist-plan__entry-row" });
		const grip = layout.createSpan({ cls: "editorialist-plan__grip", attr: { draggable: "true" } });
		setHoverLabel(grip, "Drag to reorder the queue or drop onto a day to schedule this session.");
		setIcon(grip, "grip-vertical");
		grip.addEventListener("dragstart", (event) => { this.dragging = entry.id; row.addClass("is-dragging"); event.dataTransfer?.setData("text/plain", entry.id); });
		grip.addEventListener("dragend", () => { this.dragging = null; row.removeClass("is-dragging"); });
		this.dropTarget(row, (id) => { void this.change((plan) => { plan.entries = movePlanEntry(plan.entries, id, entry.id); }); });
		const finish = layout.createEl("button", { attr: { type: "button" } });
		finish.disabled = this.busy;
		bindCompletionMenu(finish, entry.done, (done) => this.edit(entry.id, (item) => { item.done = done; }));
		finish.addClass("clickable-icon", "editorialist-plan__finish");
		if (entry.done) finish.addClass("is-done");
		setAccessibleLabel(finish, `Session status: ${entry.done ? "Done" : "Open"}. Choose a status.`);
		setIcon(finish, entry.done ? "check-circle-2" : "circle");

		const main = layout.createDiv({ cls: "editorialist-plan__entry-main" });
		const heading = main.createDiv({ cls: "editorialist-plan__entry-heading" });
		// The status circle leads the kind line instead of holding its own
		// column, so the title and the cushion bar get the card's width.
		heading.prepend(finish);
		const badge = heading.createSpan({ cls: "editorialist-plan__kind" });
		setIcon(badge.createSpan(), kindIcons[entry.source.kind]);
		badge.createSpan({ text: this.author ? "Writing goal" : kindLabels[entry.source.kind] });
		for (const label of [entry.sessionCount ? `Session ${entry.sessionIndex}/${entry.sessionCount}` : "", entry.estimated ? "Estimated" : "", entry.locked ? "Date kept" : "", entry.done ? "Finished" : "", entry.required ? "" : "Optional"]) {
			if (label) heading.createSpan({ cls: "editorialist-plan__entry-flag", text: label });
		}
		const title = main.createDiv({ cls: "editorialist-plan__task-title", attr: { draggable: "true" } });
		title.setText(resolved.state === "ready" ? resolved.candidate.title : entry.source.kind === "pending" ? pendingWorkTitle(entry.title) : entry.title);
		title.addEventListener("dragstart", (event) => { this.dragging = entry.id; row.addClass("is-dragging"); event.dataTransfer?.setData("text/plain", entry.id); });
		title.addEventListener("dragend", () => { this.dragging = null; row.removeClass("is-dragging"); });
		main.createDiv({ cls: "editorialist-plan__task-context", text: `${resolved.state === "ready" ? resolved.candidate.detail : entry.source.path}${resolved.state === "ready" && resolved.candidate.deferred ? " · Deferred at source" : ""}` });
		if (resolved.state === "ready" && resolved.candidate.inactive) main.createEl("p", { cls: "editorialist-plan__hint", text: "Source inactive · kept in your plan. Keep this task or remove it in its options." });
		const deadline = entryWorkDeadline(this.plan, entry, this.candidates);
		const today = localDate(new Date());
		// Once today is inside the cushion the bar says so with both dates; the amber line would repeat it.
		const barShown = Boolean(deadline && !entry.done && cushionProgress(deadline, today));
		if (deadline && !entry.done && !(barShown && deadlineState(deadline, entry.day ?? today) === "cushion")) {
			// Late against the hard date is red; inside the cushion is amber; on track is quiet.
			const state = deadlineState(deadline, entry.day ?? today);
			const timing = main.createDiv({ cls: `editorialist-plan__deadline${state === "late" ? " is-late" : state === "cushion" ? " is-cushion" : ""}` });
			setIcon(timing.createSpan({ cls: "editorialist-plan__deadline-icon", attr: { "aria-hidden": "true" } }), state === "on-track" ? "flag" : "alert-triangle");
			// Name which date it is: the work's own, or the plan's schedule deadline.
			timing.createSpan({ text: state === "late" ? `${entry.day ? "Scheduled after" : "Past"} ${deadline.schedule ? `your schedule deadline · ${planDayLabel(deadline.due)}` : `its deadline · ${deadlineLabel(deadline, true)}`}` : state === "cushion" ? `${entry.day ? "Scheduled" : "Now"} inside your cushion · ${deadlineLabel(deadline)}` : deadlineLabel(deadline) });
		}
		if (barShown) renderCushionBar(main, deadline, today);

		const details = row.createEl("details", { cls: "editorialist-plan__entry-options", attr: { "data-plan-section": entry.id } });
		details.createEl("summary", { text: "Schedule & options" });
		const metadata = main.createDiv({ cls: "editorialist-plan__task-meta" });
		for (const [icon, text, unset] of [["calendar", entry.day ? `${overdue ? "Overdue · " : ""}${planDayLabel(entry.day)}` : "Unscheduled", !entry.day], ["clock-3", entry.lowMinutes === null || entry.highMinutes === null ? "Add estimate" : `${rangeText(entry.lowMinutes, entry.highMinutes)} min`, entry.lowMinutes === null || entry.highMinutes === null]] as const) {
			const chip = this.button(metadata, "", () => { details.open = true; details.querySelector<HTMLInputElement>("input")?.focus(); });
			chip.addClass("editorialist-plan__chip");
			if (unset) chip.addClass("is-unset");
			if (overdue && icon === "calendar") chip.addClass("is-overdue");
			setIcon(chip.createSpan(), icon); chip.createSpan({ text });
		}

		const actions = layout.createDiv({ cls: "editorialist-plan__entry-actions" });
		const openWork = this.openAction(entry, resolved.state === "ready" ? resolved.candidate : null);
		if (entry.source.kind !== "preparation" || openWork) {
			this.sourceButton(actions, "", () => openWork?.(), !openWork || this.stale);
			const open = actions.lastElementChild as HTMLButtonElement;
			open.addClass("clickable-icon", "editorialist-plan__icon-action"); setHoverLabel(open, entry.source.kind === "preparation" ? "Open document" : "Open source"); setIcon(open, entry.source.kind === "preparation" ? "file-text" : "arrow-up-right");
		}
		const options = this.button(actions, "", () => { details.open = !details.open; });
		options.addClass("clickable-icon", "editorialist-plan__icon-action"); setHoverLabel(options, "Schedule & options"); setIcon(options, "sliders-horizontal");

		details.createEl("p", { cls: "editorialist-plan__hint", text: this.author ? "The check records this work period as finished. Mark complete on the goal when its outcome is ready." : "The check finishes this session in your plan only. It does not accept edits or resolve the source instruction." });
		this.renderSessionDate(details, entry);
		const fields = details.createDiv({ cls: "editorialist-plan__fields" });
		this.input(fields, "Low minutes", "number", entry.lowMinutes === null ? "" : String(entry.lowMinutes), (value) => { void this.edit(entry.id, (item) => { item.lowMinutes = value === "" ? null : Number(value); }); });
		this.input(fields, "High minutes", "number", entry.highMinutes === null ? "" : String(entry.highMinutes), (value) => { void this.edit(entry.id, (item) => { item.highMinutes = value === "" ? null : Number(value); }); });
		if (resolved.state === "ready" && resolved.candidate.suggestedMinutes !== undefined) details.createEl("p", { cls: "editorialist-plan__hint", text: `Suggested estimate: about ${Math.round(resolved.candidate.suggestedMinutes)} min. Enter your own range; this is not measured editing time.` });
		// A session is planning around a task; the task's own target date and
		// document live on the engagement task, so say where and link to it.
		const task = entry.source.kind === "preparation" && this.plan.project && entry.source.path === this.plan.project.id ? this.plan.project.tasks.find((item) => item.id === entry.source.locator) : undefined;
		if (task) {
			const owner = details.createDiv({ cls: "editorialist-plan__task-owner" });
			owner.createSpan({ cls: "editorialist-plan__hint", text: "The target date and document are set on the engagement task." });
			this.button(owner, "Edit task", () => this.projectPanel().editTask(task.id));
		}
		const required = this.input(details, deadline?.schedule || !deadline ? "Required by the schedule deadline" : "Required work", "checkbox", "", () => { void this.edit(entry.id, (item) => { item.required = required.checked; }); });
		required.checked = entry.required;
		const locked = this.input(details, "Keep this date", "checkbox", "", () => { void this.edit(entry.id, (item) => { item.locked = locked.checked && Boolean(item.day); }); });
		locked.checked = Boolean(entry.day && entry.locked);
		locked.disabled = this.busy || !entry.day;
		const label = details.createEl("label", { text: "After", cls: "editorialist-plan__field" });
		const select = label.createEl("select", { cls: "dropdown" });
		setAccessibleLabel(select, "Prerequisite task");
		select.createEl("option", { value: "", text: "No prerequisite" });
		for (const other of this.plan.entries.filter((item) => item.id !== entry.id)) select.createEl("option", { value: other.id, text: other.title });
		if (entry.afterId && !this.plan.entries.some((item) => item.id === entry.afterId)) select.createEl("option", { value: entry.afterId, text: "Missing prerequisite — choose another" });
		select.value = entry.afterId ?? "";
		select.addEventListener("change", () => { void this.edit(entry.id, (item) => { item.afterId = select.value || null; }); });
		const controls = details.createDiv({ cls: "editorialist-plan__actions" });
		const ordered = this.plan.entries.filter((item) => isPlanEntryComplete(item, this.candidates, this.doneKeys()) === isPlanEntryComplete(entry, this.candidates, this.doneKeys()));
		const index = ordered.findIndex((item) => item.id === entry.id);
		this.button(controls, "Move up", () => { void this.change((plan) => { plan.entries = movePlanEntry(plan.entries, entry.id, ordered[index - 1]?.id ?? null); }); }, index === 0);
		this.button(controls, "Move down", () => { void this.change((plan) => { plan.entries = movePlanEntry(plan.entries, entry.id, ordered[index + 2]?.id ?? null); }); }, index === ordered.length - 1);
		this.button(controls, "Remove from plan", () => { void this.change((plan) => { plan.entries = removePlanEntries(plan.entries, (item) => item.id === entry.id); }); });
		if (resolved.state !== "ready" && !isPlanEntryComplete(entry, this.candidates, this.doneKeys())) {
			row.createEl("p", { cls: "editorialist-plan__warning", text: resolved.state === "ambiguous" ? "Multiple source instructions match. Make them distinct in the source, refresh, then relink." : "Source changed or is unavailable. Refresh, then relink; its estimate and date are preserved." });
			const controls = row.createDiv({ cls: "editorialist-plan__actions editorialist-plan__relink" });
			const relink = controls.createEl("select", { cls: "dropdown" });
			setAccessibleLabel(relink, `Relink ${entry.title}`);
			relink.createEl("option", { value: "", text: "Choose replacement source…" });
			this.available().forEach((candidate) => relink.createEl("option", { value: sourceKey(candidate), text: `${kindLabels[candidate.kind]} · ${candidate.detail} · ${candidate.title}` }));
			this.sourceButton(controls, "Relink", () => { const candidate = this.available().find((item) => sourceKey(item) === relink.value); if (candidate) void this.edit(entry.id, (item) => { item.source = { kind: candidate.kind, path: candidate.path, locator: candidate.locator }; item.title = candidate.title; }); }, this.stale);
		}
	}
	private renderSessionDate(parent: HTMLElement, entry: PlanEntry): void {
		const row = parent.createDiv({ cls: "editorialist-plan__session-date" });
		const setDay = (value: string) => {
			void this.edit(entry.id, item => {
				item.day = isDate(value) ? value : null;
				if (!item.day) delete item.locked;
			});
		};
		const book = this.book;
		// An empty Day unschedules once the author leaves the field. A half-typed
		// date also reads as empty; leaving one puts the session's date back.
		const day = this.input(row, "Day", "date", entry.day ?? "", (value) => { if (value) setDay(value); });
		day.dataset.planEntryDay = entry.id;
		let edited = false;
		day.addEventListener("input", () => { edited = true; });
		day.addEventListener("blur", () => {
			const cleared = edited;
			edited = false;
			// A clear or a failed save since the last redraw can have changed the date.
			const date = this.plan.entries.find((item) => item.id === entry.id)?.day;
			if (day.value !== "" || !(date || entry.day) || !book) return;
			// Only passing through a field that is still empty is no second clear.
			if (cleared && !day.validity.badInput) void this.clearDay(book, entry.id);
			else day.value = date ?? "";
		});
		if (entry.day) this.button(row, "Unschedule", () => setDay(""));
	}

	private edit(id: string, update: (entry: PlanEntry) => void): Promise<void> {
		return this.change((plan) => { const entry = plan.entries.find((item) => item.id === id); if (entry) update(entry); });
	}
	private dropTarget(element: HTMLElement, drop: (id: string) => void): void {
		element.addEventListener("dragover", (event) => { if (this.dragging) event.preventDefault(); });
		element.addEventListener("drop", (event) => { if (!this.dragging) return; event.preventDefault(); event.stopPropagation(); drop(this.dragging); this.dragging = null; });
	}
	private available(): WorkCandidate[] {
		const planned = new Set(this.plan.entries.map((entry) => sourceKey(entry.source)));
		return this.candidates.filter((candidate) => !candidate.inactive && !candidate.complete && !planned.has(sourceKey(candidate)) && resolvePlanSource(candidate, this.candidates).state === "ready");
	}
	private renderBacklog(root: HTMLElement): void {
		const starting = !this.author && this.plan.entries.length === 0;
		const details = root.createEl("details", { cls: "editorialist-plan__backlog" });
		if (!this.author) details.dataset.planSection = starting ? "book-work-start" : "book-work";
		details.open = this.author || starting;
		const available = this.available();
		const heading = details.createEl("summary");
		heading.createSpan({ text: this.author ? "Available work" : "Add work from this book" });
		heading.createSpan({ cls: "editorialist-plan__count", text: String(available.length) });
		const searchWrap = details.createDiv({ cls: "editorialist-plan__search" });
		setIcon(searchWrap.createSpan(), "search");
		const search = searchWrap.createEl("input", { type: "search", value: this.search, attr: { placeholder: "Find a scene or instruction…" } });
		setAccessibleLabel(search, "Find available work");
		const filters = details.createDiv({ cls: "editorialist-plan__filters" });
		const deliveryFilter = filters.createEl("select", { cls: "dropdown" });
		setAccessibleLabel(deliveryFilter, "Filter available work by delivery");
		deliveryFilter.createEl("option", { value: "all", text: "All deliveries" });
		for (const delivery of this.plugin.getEditorialDeliveries()) deliveryFilter.createEl("option", { value: delivery.id, text: delivery.title });
		deliveryFilter.value = this.deliveryFilter;
		const list = details.createDiv({ cls: "editorialist-plan__backlog-list" });
		const render = (): void => {
			list.empty();
			const shown = available.filter((candidate) => (this.deliveryFilter === "all" || candidate.deliveryId === this.deliveryFilter) && (this.sourceFilter === "all" || candidate.kind === this.sourceFilter) && `${candidate.title} ${candidate.detail} ${candidate.locator}`.toLowerCase().includes(this.search.toLowerCase()));
			const showAutoPlan = !this.author && shown.length > 0 && shown.length === available.length;
			if (starting && showAutoPlan) this.renderAutoPlanButton(list);
			for (const candidate of shown.slice(0, this.backlogLimit)) {
				const row = list.createDiv({ cls: "editorialist-plan__backlog-row", attr: { "data-work-kind": candidate.kind } });
				const content = row.createDiv({ cls: "editorialist-plan__backlog-content" });
				const title = content.createEl("strong");
				const icon = title.createSpan({ cls: "editorialist-plan__source-icon", attr: { "aria-hidden": "true" } });
				setIcon(icon, kindIcons[candidate.kind]);
				title.createSpan({ text: candidate.title });
				content.createEl("p", { text: `${candidate.detail}${candidate.deferred ? " · Deferred" : ""}` });
				this.sourceButton(row, "", () => { void this.change((plan) => { plan.entries.push({ id: crypto.randomUUID(), source: { kind: candidate.kind, path: candidate.path, locator: candidate.locator }, title: candidate.title, lowMinutes: null, highMinutes: null, day: null, required: true, done: false, afterId: null }); }); }, this.stale);
				const add = row.querySelector<HTMLButtonElement>("button")!;
				add.addClass("editorialist-plan__add");
				setHoverLabel(add, `Add to plan: ${candidate.title}`); setIcon(add.createSpan(), "plus");
			}
			if (shown.length > this.backlogLimit) this.button(list, `Show ${Math.min(12, shown.length - this.backlogLimit)} more`, () => { this.backlogLimit += 12; render(); });
			if (shown.length > 1) {
				const addAll = this.button(list, `Add all ${shown.length} to the plan`, () => {
					// Unscheduled, with the same suggested estimates Auto-plan uses, so
					// the plan's totals are meaningful the moment the work lands.
					void this.change((plan) => {
						for (const candidate of shown) {
							const range = estimateRange(candidate);
							plan.entries.push({ id: crypto.randomUUID(), source: { kind: candidate.kind, path: candidate.path, locator: candidate.locator }, title: candidate.title, lowMinutes: range?.low ?? null, highMinutes: range?.high ?? null, ...(range ? { estimated: true } : {}), day: null, required: true, done: false, afterId: null });
						}
					});
				}, this.stale);
				addAll.addClass("editorialist-plan__add-all");
			}
			if (!starting && showAutoPlan) this.renderAutoPlanButton(list);
			if (!available.length) list.createEl("p", { cls: "editorialist-plan__empty-copy", text: this.author ? "No more work to add." : "No more work to add from this book." });
			else if (!shown.length) list.createEl("p", { cls: "editorialist-plan__empty-copy", text: "No available work matches this filter." });
		};
		const types = { all: "All types", pending: "Pending edits", batch: "Line edits", directive: "Editorialisms", preparation: this.author ? "Goals" : "Engagement tasks", response: "Responses" };
		const type = filters.createEl("select", { cls: "dropdown" });
		setAccessibleLabel(type, "Filter available work by type");
		for (const [value, label] of Object.entries(types)) {
			if (value === "all" || available.some((item) => item.kind === value)) type.createEl("option", { value, text: label });
		}
		filters.prepend(type);
		type.value = this.sourceFilter;
		if (!type.value) type.value = this.sourceFilter = "all";
		if (!deliveryFilter.value) deliveryFilter.value = this.deliveryFilter = "all";
		type.hidden = type.options.length <= 2;
		deliveryFilter.hidden = !available.some((item) => item.deliveryId) || deliveryFilter.options.length === 1;
		if (type.hidden) type.value = this.sourceFilter = "all";
		if (deliveryFilter.hidden) deliveryFilter.value = this.deliveryFilter = "all";
		filters.hidden = type.hidden && deliveryFilter.hidden;
		searchWrap.hidden = !available.length && !this.search;
		type.addEventListener("change", () => { this.sourceFilter = type.value; this.backlogLimit = 12; render(); });
		deliveryFilter.addEventListener("change", () => { this.deliveryFilter = deliveryFilter.value; this.backlogLimit = 12; render(); });
		search.addEventListener("input", () => { this.search = search.value; this.backlogLimit = 12; render(); });
		render();
		const ambiguous = this.candidates.filter((candidate) => resolvePlanSource(candidate, this.candidates).state === "ambiguous");
		if (ambiguous.length) details.createEl("p", { cls: "editorialist-plan__warning", text: `${ambiguous.length} duplicate instructions need distinct wording before they can be added.` });
	}
}
