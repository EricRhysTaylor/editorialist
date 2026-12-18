import { FuzzySuggestModal, Modal, Notice, setIcon, Setting, TFolder, type App } from "obsidian";
import { createManuscriptTarget, normalizeManuscriptTarget, resolveManuscriptTarget, type ManuscriptTarget } from "../core/ManuscriptTarget";
import { bookChoiceLabel, bookChoiceNote, type RadialBookChoice } from "../core/RadialBookChoices";
import { isSceneNoteForScope } from "../core/VaultScope";
import { EDITORIALIST_ICON_ID } from "./EditorialistLogoIcon";
import { setAccessibleLabel } from "./primitives/AccessibleLabel";
import type EditorialistPlugin from "../main";

export class FolderPicker extends FuzzySuggestModal<TFolder> {
	constructor(app: App, private readonly choose: (folder: TFolder) => void) {
		super(app);
		this.setPlaceholder("Choose a vault folder…");
	}
	getItems(): TFolder[] { return this.app.vault.getAllLoadedFiles().filter((entry): entry is TFolder => entry instanceof TFolder && Boolean(entry.path)); }
	getItemText(folder: TFolder): string { return folder.path; }
	onChooseItem(folder: TFolder): void { this.choose(folder); }
}

export class ManuscriptTargetModal extends Modal {
	private target: ManuscriptTarget;
	private readonly notePath: string;
	private folderPath: string;
	private readonly books: RadialBookChoice[];
	private bookId: string;
	private previewRun = 0;
	private saving = false;
	private panel!: HTMLElement;

	constructor(private readonly plugin: EditorialistPlugin, private readonly onSaved?: () => void) {
		super(plugin.app);
		const current = plugin.getActiveBookScopeInfo();
		this.target = plugin.getManuscriptTarget() ?? createManuscriptTarget(current.structured ? "radial" : current.sourceFolder ? "folder" : "vault", current.sourceFolder ?? "");
		this.notePath = plugin.app.workspace.getActiveFile()?.path ?? "";
		this.folderPath = this.target.kind === "folder" ? this.target.path : plugin.getBookFolderOverride();
		this.books = plugin.getRadialBookChoices();
		this.bookId = this.books.find((book) => book.active)?.id ?? "";
	}

	private chosenBook(): RadialBookChoice | undefined {
		return this.target.kind === "radial" ? this.books.find((book) => book.id === this.bookId) : undefined;
	}

	onOpen(): void { this.render(); }
	onClose(): void { this.previewRun++; this.contentEl.empty(); }

	private setting(): Setting {
		const setting = new Setting(this.panel);
		setting.settingEl.addClass("editorialist-target__setting");
		setting.controlEl.addClass("editorialist-target__control");
		return setting;
	}

	private render(focus?: "source" | "book" | "folder" | "exclusions"): void {
		const { contentEl } = this;
		this.modalEl.addClass("editorialist-target-dialog");
		contentEl.empty();
		this.setTitle("Manuscript target");
		const bar = contentEl.createDiv({ cls: "editorialist-target-dialog__bar" });
		setIcon(bar.createSpan({ cls: "editorialist-panel__brand", attr: { "aria-hidden": "true" } }), EDITORIALIST_ICON_ID);
		bar.append(this.titleEl);
		const context = bar.createSpan({ cls: "editorialist-target-dialog__context" });
		this.panel = contentEl.createDiv({ cls: "editorialist-target-dialog__body" });
		// Only for a folder that is gone, or a folder target's own name: a book
		// Radial Timeline tracks keeps its folder and title there.
		const associations = this.plugin.getManuscriptAssociations();
		const missing = associations.some((folder) => folder.missing);
		const reconnect = (): void => {
			this.setting().setName(missing ? "Manuscript folder unavailable" : "Moved or renamed manuscript").setDesc("Reconnect saved work to its folder, or update the manuscript name.").addButton((button) => button.setButtonText("Reconnect…").onClick(() => { this.close(); this.plugin.openManuscriptReconnection(this.onSaved); }));
		};
		// A missing folder is the thing to fix, so it leads. Renaming a healthy
		// folder target's manuscript is a rare chore, so it sits with the folder
		// settings below and the dialog opens on the choice of what to review.
		if (missing) reconnect();
		this.setting().setName("Review").setDesc("Opening other notes keeps this target.").addDropdown((dropdown) => {
			dropdown.selectEl.dataset.field = "source";
			setAccessibleLabel(dropdown.selectEl, "Review");
			dropdown.addOptions({ none: "Choose a target…", radial: "Follow Radial Timeline", folder: "A folder", note: "Current note", vault: "Entire vault" }).setValue(this.target.kind).onChange((kind) => {
				if (this.target.kind === "folder") this.folderPath = this.target.path;
				const path = kind === "note" ? this.notePath : kind === "folder" ? this.folderPath : "";
				this.target = createManuscriptTarget(kind as ManuscriptTarget["kind"], path);
				this.render("source");
			});
		});
		if (this.target.kind === "radial" && this.books.length) {
			const chosen = this.chosenBook();
			const book = this.setting().setName("Book").setDesc(chosen ? bookChoiceNote(chosen, this.books) : "Choose a book from Radial Timeline.");
			book.addDropdown((dropdown) => {
				dropdown.selectEl.dataset.field = "book";
				setAccessibleLabel(dropdown.selectEl, "Book");
				if (!chosen) dropdown.addOption("", "Choose a book…");
				for (const choice of this.books) dropdown.addOption(choice.id, bookChoiceLabel(choice));
				dropdown.setValue(this.bookId).onChange((id) => { this.bookId = id; this.render("book"); });
			});
		}
		if (this.target.kind === "folder") {
			this.setting().setName("Folder").setDesc(this.target.path || "Choose the folder containing your manuscript.").addButton((button) => {
				button.buttonEl.dataset.field = "folder";
				button.setButtonText("Choose folder…").onClick(() => {
					new FolderPicker(this.app, (folder) => { this.target.path = folder.path; this.render("folder"); }).open();
				});
			});
			this.setting().setName("Include subfolders").addToggle((toggle) => {
				setAccessibleLabel(toggle.toggleEl, "Include subfolders");
				toggle.setValue(this.target.includeSubfolders).onChange((value) => { this.target.includeSubfolders = value; void updatePreview(); });
			});
			if (!missing && associations.length) reconnect();
		}
		if (this.target.kind === "note") {
			this.setting().setName("Pinned note").setDesc(this.target.path || "Open a Markdown note before choosing this target.").addButton((button) => button.setButtonText("Use current note").setDisabled(!this.notePath || this.notePath === this.target.path).onClick(() => {
				this.target.path = this.notePath;
				this.render("source");
			}));
		}
		if (["folder", "radial", "vault"].includes(this.target.kind)) {
			this.setting().setName("Exclude folders").setDesc("One path per line. Cut archives stay excluded.").addButton((button) => {
				button.setButtonText("Add excluded folder…").onClick(() => {
					new FolderPicker(this.app, (folder) => { this.target.excludedFolders.push(folder.path); this.render("exclusions"); }).open();
				});
			});
			const paths = this.panel.createEl("textarea", { attr: { placeholder: "Book/research", rows: "2", "data-field": "exclusions" } });
			setAccessibleLabel(paths, "Exclude folders");
			paths.value = this.target.excludedFolders.join("\n");
			paths.addEventListener("input", () => {
				this.target.excludedFolders = paths.value.split("\n");
				void updatePreview();
			});
		}
		const actions = contentEl.createDiv({ cls: "editorialist-target-dialog__footer" });
		const preview = actions.createDiv({ cls: "editorialist-target-dialog__status", attr: { role: "status", "aria-live": "polite" } });
		const cancel = actions.createEl("button", { text: "Cancel", attr: { type: "button" } });
		cancel.addEventListener("click", () => this.close());
		const save = actions.createEl("button", { cls: "mod-cta", text: "Use target", attr: { type: "button" } });
		const updatePreview = async (): Promise<void> => {
			const run = ++this.previewRun;
			save.disabled = true;
			const scope = await resolveManuscriptTarget(this.app, normalizeManuscriptTarget(this.target), "", this.chosenBook());
			if (run !== this.previewRun) return;
			if (this.target.kind === "folder" && !scope.unavailableReason) scope.label = this.plugin.getManuscriptAssociations().find((folder) => folder.path === this.target.path)?.name ?? scope.label;
			const files = this.app.vault.getMarkdownFiles().filter((file) => isSceneNoteForScope(this.app, file, scope, this.plugin.getCutFolderOverride()));
			context.setText(scope.label ?? "");
			const needsFolder = this.target.kind === "folder" && !this.target.path;
			preview.toggleClass("is-error", Boolean(scope.unavailableReason) && this.target.kind !== "none" && !needsFolder);
			preview.setText(needsFolder ? "Choose a folder to continue." : scope.unavailableReason ?? `${files.length} eligible note${files.length === 1 ? "" : "s"}`);
			save.disabled = Boolean(scope.unavailableReason) || this.saving;
		};
		save.addEventListener("click", () => {
			if (this.saving) return;
			this.saving = true;
			for (const control of Array.from(contentEl.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>("input, select, textarea, button"))) control.disabled = true;
			const book = this.chosenBook();
			// RT can ask about its Timetable during a switch; that prompt must not stack on this dialog.
			if (book && !book.active) this.close();
			void (book ? this.plugin.radialBookGoals.select(book.id) : Promise.resolve()).then(() => this.plugin.setManuscriptTarget(this.target)).then(() => { this.onSaved?.(); this.close(); }).catch((error: unknown) => {
				this.saving = false;
				new Notice(error instanceof Error ? error.message : "Could not save the manuscript target.");
				if (contentEl.isConnected) this.render();
			});
		});
		if (focus) contentEl.querySelector<HTMLElement>(`[data-field="${focus}"]`)?.focus();
		void updatePreview();
	}
}
