import { isDate, type RevisionPlan } from "../core/planning/RevisionPlan";
import { RT_STAGES, type RTStage, type RTGoalLink, type AuthorTarget } from "../core/planning/AuthorPlan";

/** `folder` is the book's source folder, "" when RT has none. */
export interface RTBookTarget { id: string; title: string; folder: string; dates: Partial<Record<RTStage, string>> }
export interface RTDateEdit { link: RTGoalLink; expectedDate: string | null; date: string }
interface LiveBook { id: string; title: string; sourceFolder?: unknown; stageTargetDates?: Partial<Record<RTStage, string>> }
interface LiveRT {
	settings: { books: LiveBook[]; activeBookId?: unknown };
	saveSettings(): Promise<void>;
	isSettingsPersistenceBlocked(): boolean;
	setActiveBookId?: unknown;
}
export interface RTDateReceipt { link: RTGoalLink; previousDate: string | null; date: string }
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
/** Uses RT's existing live settings and serialized save API; never writes its data.json directly. */
export class RadialBookGoals {
	constructor(private readonly lookup: () => unknown) {}
	private live(): LiveRT | null {
		const plugin = this.lookup();
		if (!record(plugin) || !record(plugin.settings) || !Array.isArray(plugin.settings.books) || typeof plugin.saveSettings !== "function" || typeof plugin.isSettingsPersistenceBlocked !== "function") return null;
		if (!plugin.settings.books.every((book: unknown) => record(book) && typeof book.id === "string" && typeof book.title === "string" && (book.stageTargetDates === undefined || record(book.stageTargetDates)))) return null;
		return plugin as unknown as LiveRT;
	}
	books(): RTBookTarget[] {
		return (this.live()?.settings.books ?? []).map((book) => ({ id: book.id, title: book.title, folder: typeof book.sourceFolder === "string" ? book.sourceFolder.trim().replace(/^\/+|\/+$/g, "") : "", dates: Object.fromEntries(Object.keys(RT_STAGES).flatMap((stage) => { const date = book.stageTargetDates?.[stage as RTStage]; return isDate(date) ? [[stage, date]] : []; })) }));
	}
	status(): { available: boolean; books: RTBookTarget[] } { return { available: this.live() !== null, books: this.books() }; }
	activeBookId(): string | null { const id = this.live()?.settings.activeBookId; return typeof id === "string" ? id : null; }
	/** Switches RT through its own setter, so its timeline and views follow. */
	async select(bookId: string): Promise<void> {
		const plugin = this.live(); if (!plugin) throw new Error("Enable Radial Timeline to switch books.");
		if (plugin.settings.activeBookId === bookId) return;
		if (!plugin.settings.books.some((book) => book.id === bookId)) throw new Error("That book is no longer in Radial Timeline. Reopen the manuscript target.");
		if (plugin.isSettingsPersistenceBlocked()) throw new Error("Radial Timeline settings cannot be saved this session. Repair them before switching books.");
		if (typeof plugin.setActiveBookId !== "function") throw new Error("Update Radial Timeline to switch books from here.");
		await (plugin.setActiveBookId as (id: string) => Promise<void>).call(plugin, bookId);
	}
	resolve(plan: RevisionPlan): { plan: RevisionPlan; warnings: string[]; unavailable: Set<string> } {
		const next = structuredClone(plan), books = this.books(), warnings: string[] = [], unavailable = new Set<string>();
		for (const target of next.targets ?? []) {
			if (!target.rt) continue;
			const book = books.find((item) => item.id === target.rt!.bookId), date = book?.dates[target.rt.stage];
			if (!date) { unavailable.add(target.id); warnings.push(`${target.title}: ${this.warning(target)}`); continue; }
			target.bookLabel = book.title; target.due = date;
			if (target.words) target.words.folder = book.folder;
		}
		return { plan: next, warnings, unavailable };
	}
	/** Why a goal linked to a book can't follow its stage date, in the author's words; null when it can. */
	warning(target: AuthorTarget): string | null {
		if (!target.rt) return null;
		const stage = RT_STAGES[target.rt.stage];
		const kept = "This goal keeps its last date and isn't scheduled.";
		if (!this.live()) return `Radial Timeline is turned off, so this goal can't follow its ${stage} date. ${kept} Turn Radial Timeline on, or edit the goal to choose Standalone goal.`;
		const book = this.books().find((item) => item.id === target.rt!.bookId);
		if (!book) return `${target.bookLabel || "This goal's book"} is no longer in Radial Timeline. ${kept} Edit the goal to choose another book or Standalone goal.`;
		if (!book.dates[target.rt.stage]) return `${book.title} has no ${stage} date in Radial Timeline. ${kept} Set the date in Radial Timeline, or edit the goal to choose Standalone goal.`;
		return null;
	}
	private stageDate(book: LiveBook, stage: RTStage): string | null { const date = book.stageTargetDates?.[stage]; return isDate(date) ? date : null; }
	private validateOrder(book: LiveBook, stage: RTStage, date: string): void {
		const stages = Object.keys(RT_STAGES) as RTStage[], index = stages.indexOf(stage);
		for (const [otherIndex, other] of stages.entries()) {
			const value = this.stageDate(book, other); if (!value || other === stage) continue;
			if (otherIndex < index && date <= value) throw new Error(`${RT_STAGES[stage]} target must be after ${RT_STAGES[other]} (${value}).`);
			if (otherIndex > index && date >= value) throw new Error(`${RT_STAGES[stage]} target must be before ${RT_STAGES[other]} (${value}).`);
		}
	}
	async update(edit: RTDateEdit): Promise<RTDateReceipt | null> {
		if (!isDate(edit.date)) throw new Error("Choose a valid RT stage target date.");
		const plugin = this.live(); if (!plugin) throw new Error("Enable Radial Timeline to update this book target, or unlink the goal.");
		if (plugin.isSettingsPersistenceBlocked()) throw new Error("RT settings cannot be saved this session. Repair them before syncing a goal.");
		const book = plugin.settings.books.find((item) => item.id === edit.link.bookId); if (!book) throw new Error("The selected RT book is unavailable. Reopen goal details.");
		const previousDate = this.stageDate(book, edit.link.stage);
		if (previousDate !== edit.expectedDate) throw new Error("The RT target date changed. Reopen goal details before saving.");
		this.validateOrder(book, edit.link.stage, edit.date);
		if (previousDate === edit.date) return null;
		book.stageTargetDates ??= {}; book.stageTargetDates[edit.link.stage] = edit.date;
		try {
			await plugin.saveSettings();
			if (this.live() !== plugin || plugin.settings.books.find((item) => item.id === edit.link.bookId) !== book || this.stageDate(book, edit.link.stage) !== edit.date) throw new Error("The RT book or target changed during the save. Reopen goal details.");
		}
		catch (error) { if (book.stageTargetDates[edit.link.stage] === edit.date) { if (previousDate) book.stageTargetDates[edit.link.stage] = previousDate; else delete book.stageTargetDates[edit.link.stage]; } throw error; }
		return { link: edit.link, previousDate, date: edit.date };
	}
	async rollback(receipt: RTDateReceipt): Promise<void> {
		const plugin = this.live(), book = plugin?.settings.books.find((item) => item.id === receipt.link.bookId);
		if (!plugin || !book || plugin.isSettingsPersistenceBlocked() || this.stageDate(book, receipt.link.stage) !== receipt.date) throw new Error("RT changed during the save; its newer target date was preserved.");
		if (receipt.previousDate) this.validateOrder(book, receipt.link.stage, receipt.previousDate);
		book.stageTargetDates ??= {};
		if (receipt.previousDate) book.stageTargetDates[receipt.link.stage] = receipt.previousDate; else delete book.stageTargetDates[receipt.link.stage];
		await plugin.saveSettings();
	}
}
