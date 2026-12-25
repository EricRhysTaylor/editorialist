import { DropdownComponent, Notice, setIcon } from "obsidian";
import { buildReviewFile, reviewContext, reviewPassage, type ReviewSource } from "../core/ReviewFile";
import type { ReviewTemplateContext } from "../core/ReviewTemplate";
import { setAccessibleLabel } from "./primitives/AccessibleLabel";
import { revealLabel } from "./primitives/DesktopFileActions";
import { createReviewAttachment, type ReviewAttachment } from "./primitives/ReviewAttachment";

export interface ReviewSources {
	sources: ReviewSource[];
	currentPath?: string;
	selectedText?: string;
	scope: "book" | "folder" | "individual";
	signal?: AbortSignal;
	read(source: ReviewSource): Promise<string>;
}

interface Prepared {
	file: ReviewAttachment;
	name: string;
	detail: string;
	context: ReviewTemplateContext;
}

function leftOut(blocks: number): string {
	return blocks ? blocks + " fenced " + (blocks === 1 ? "block" : "blocks") + " left out" : "";
}

/** The selected passage for the copied instructions. When it can't be prepared, a notice says why and the instructions go without it. */
export async function copyablePassage(title: string, read: () => Promise<string>, selection: string | undefined): Promise<string | undefined> {
	if (!selection) return undefined;
	try {
		const passage = reviewPassage(title, await read(), selection);
		if (passage.omittedBlocks) new Notice(leftOut(passage.omittedBlocks));
		return passage.text;
	} catch (error) {
		new Notice(error instanceof Error ? error.message : "Could not prepare the review file.");
		return undefined;
	}
}

export class ReviewFileStep {
	private readonly current?: ReviewSource;
	private readonly checked = new Set<string>();
	private mode: string;
	private ready?: Prepared;
	private generation = 0;
	private preparing = false;
	private root?: HTMLElement;

	constructor(private input: ReviewSources, private book: string, private unit: string) {
		this.current = input.sources.find(source => source.path === input.currentPath);
		if (input.scope === "folder") this.unit = "note";
		this.mode = this.current && input.scope !== "folder" ? "current" : "choose";
		if (this.current && input.selectedText) this.mode = "selection";
		if (this.current) this.checked.add(this.current.path);
	}

	clear(): void {
		this.generation++;
		void this.ready?.file.dispose();
		this.ready = undefined;
		this.preparing = false;
	}

	private chosen(): ReviewSource[] {
		if (this.mode === "all") return this.input.scope === "book" ? this.input.sources : [];
		if (this.mode === "choose") return this.input.sources.filter(source => this.checked.has(source.path));
		return this.current ? [this.current] : [];
	}

	private count(n: number): string {
		return n + " " + this.unit + (n === 1 ? "" : "s");
	}

	/** What the copied instructions hold: the scenes and, until a file has it, the selected passage with only its scene text. */
	async instructions(): Promise<{ context: ReviewTemplateContext; passage?: string }> {
		const context = this.ready?.context ?? reviewContext(this.book, this.chosen());
		const current = this.current;
		if (this.ready || this.preparing || this.mode !== "selection" || !current) return { context };
		return { context, passage: await copyablePassage(current.title, () => this.input.read(current), this.input.selectedText) };
	}

	mount(step: HTMLElement): void {
		const root = step.createDiv({ cls: "editorialist-review-file" });
		this.root = root;
		this.draw(root);
	}

	private draw(root: HTMLElement): void {
		root.empty();
		if (this.ready) {
			this.renderReady(root, this.ready);
			root.createDiv({ cls: "editorialist-review-file__hint", text: "Paste the instructions into your chat, then drag the file there. Keep this window open until it attaches." });
			return;
		}
		const row = root.createDiv({ cls: "editorialist-review-file__row" });
		const scope = new DropdownComponent(row);
		if (this.current) {
			if (this.input.selectedText) scope.addOption("selection", "Selected passage");
			if (this.input.scope !== "folder") scope.addOption("current", "Current " + this.unit);
		}
		scope.addOption("choose", "Choose " + this.unit + "s…");
		if (this.input.scope === "book") scope.addOption("all", "Entire manuscript");
		scope.selectEl.hidden = scope.selectEl.options.length === 1;
		scope.setValue(this.mode).onChange(value => {
			this.clear();
			this.mode = value;
			this.draw(root);
			root.querySelector("select")?.focus();
		});
		setAccessibleLabel(scope.selectEl, "Include in the review file");
		const summary = row.createSpan({ cls: "editorialist-review-file__summary", attr: { "aria-live": "polite" } });
		let selectAll: HTMLInputElement | undefined;
		const prepare = row.createEl("button", { attr: { type: "button" } });
		const update = () => {
			const count = this.chosen().length;
			summary.setText(this.mode === "choose" ? (this.input.scope === "folder" ? this.book + " · " : "") + this.count(count) + " selected" :
				this.mode === "all" ? this.book + " · " + this.count(count) : this.current?.title ?? "");
			prepare.disabled = count === 0 || this.preparing;
			if (selectAll) {
				selectAll.checked = count === this.input.sources.length && count > 0;
				selectAll.indeterminate = count > 0 && count < this.input.sources.length;
			}
		};
		setIcon(prepare.createSpan(), "file-output");
		prepare.createSpan({ text: this.preparing ? "Preparing…" :
			this.mode === "all" ? "Prepare manuscript" : "Prepare for AI" });
		prepare.addEventListener("click", () => {
			void this.prepare(root);
		});

		if (this.mode === "choose") {
			const list = root.createDiv({ cls: "editorialist-review-file__list" });
			// A plain folder can mix manuscript pages, research and outlines.
			// Keep the whole-vault picker strictly opt-in for each note.
			if (this.input.scope === "folder") {
				const label = list.createEl("label", { cls: "editorialist-review-file__all" });
				const all = label.createEl("input", { type: "checkbox" });
				selectAll = all;
				all.disabled = this.preparing;
				label.createSpan({ text: "Select all" });
				all.addEventListener("change", () => {
					this.checked.clear();
					if (all.checked) for (const source of this.input.sources) this.checked.add(source.path);
					for (const check of Array.from(list.querySelectorAll<HTMLInputElement>("input"))) check.checked = all.checked;
					update();
				});
			}
			for (const source of this.input.sources) {
				const label = list.createEl("label");
				const check = label.createEl("input", { type: "checkbox" });
				check.checked = this.checked.has(source.path);
				check.disabled = this.preparing;
				label.createSpan({ text: source.note });
				check.addEventListener("change", () => {
					if (check.checked) this.checked.add(source.path);
					else this.checked.delete(source.path);
					update();
				});
			}
			if (this.checked.size) list.querySelector("input:checked")?.scrollIntoView?.({ block: "nearest" });
		}
		update();
		root.createDiv({ cls: "editorialist-review-file__hint", text: this.mode === "choose" && this.input.scope === "folder"
			? "Check the list for outlines or research. Only selected notes go into the file."
			: "Create one Markdown file with the text and scene identifiers. Nothing is sent automatically." });
	}

	private async prepare(root: HTMLElement): Promise<void> {
		const version = ++this.generation;
		const sources = this.chosen();
		this.preparing = true;
		this.draw(root);
		try {
			const selection = this.mode === "selection" ? this.input.selectedText : undefined;
			const result = await buildReviewFile(this.book, sources, source => this.input.read(source), selection);
			if (version !== this.generation || this.input.signal?.aborted) return;
			const file = await createReviewAttachment(result, root.ownerDocument.win);
			if (version !== this.generation || this.input.signal?.aborted) {
				await file.dispose();
				return;
			}
			const bytes = new TextEncoder().encode(result.content).length;
			const size = bytes < 1024 ? bytes + " B" : Math.ceil(bytes / 1024) + " KB";
			const detail = [this.mode === "selection" ? "Passage" : this.count(sources.length),
				result.words.toLocaleString() + " words", size,
				leftOut(result.omittedBlocks),
			].filter(Boolean).join(" · ");
			this.ready = { file, name: result.name, context: result.context, detail };
		} catch (error) {
			if (version === this.generation) new Notice(error instanceof Error ? error.message : "Could not prepare the review file.");
		} finally {
			if (version === this.generation) {
				this.preparing = false;
				if (this.root) this.draw(this.root);
			}
		}
	}

	private renderReady(root: HTMLElement, ready: Prepared): void {
		const row = root.createDiv({ cls: "editorialist-review-file__ready" });
		const drag = row.createDiv({ cls: "editorialist-review-file__drag", attr: { draggable: "true" } });
		setIcon(drag.createSpan(), "grip-vertical");
		setIcon(drag.createSpan({ cls: "editorialist-review-file__icon" }), "file-text");
		const meta = drag.createDiv();
		meta.createDiv({ text: ready.name });
		meta.createDiv({ cls: "editorialist-review-file__hint", text: ready.detail });
		drag.addEventListener("dragstart", event => {
			event.preventDefault();
			if (!ready.file.drag()) ready.file.reveal();
		});
		const change = row.createEl("button", { text: "Change", attr: { type: "button" } });
		change.addEventListener("click", () => {
			this.clear();
			this.draw(root);
			root.querySelector("select")?.focus();
		});
		const reveal = row.createEl("button", { text: revealLabel(), attr: { type: "button" } });
		reveal.addEventListener("click", () => ready.file.reveal());
	}
}
