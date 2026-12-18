import { buildDialog } from "../primitives/Dialog";
import { Setting, type App, type ButtonComponent } from "obsidian";
import { PromiseModal } from "./PromiseModal";

// Collects an author query — the question an author wants Editorialist to
// address on the next review. Resolves the trimmed question text, or null on
// cancel. The caller turns it into a `%%query: …%%` marker and places it; this
// modal only gathers the text.
export class AuthorQueryModal extends PromiseModal<string> {
	private value = "";

	constructor(app: App) {
		super(app);
	}

	protected renderContent(): void {
		const { body, footer } = buildDialog(this, "Insert author query", "small");

		body.createEl("p", {
			cls: "editorialist-author-query__hint",
			text: "Adds a `%%query:…%%` note to the scene, hidden in reading view. Your next reviewer answers it. It stays in exports unless you strip author queries.",
		});

		let insert: ButtonComponent;
		const field = new Setting(body);
		field.settingEl.addClass("editorialist-dialog__text-field");
		field.setName("Question").addTextArea((textArea) => {
			textArea
				.setPlaceholder("E.g. Is this beat too abrupt after the reveal?")
				.setValue(this.value)
				.onChange((value) => {
					this.value = value;
					insert.setDisabled(!value.trim());
				});
			textArea.inputEl.rows = 3;
			textArea.inputEl.addClass("editorialist-author-query__input");
			textArea.inputEl.addEventListener("keydown", (evt) => {
				// Submit on Cmd/Ctrl+Enter so newlines inside the question still work.
				if ((evt.metaKey || evt.ctrlKey) && evt.key === "Enter") {
					evt.preventDefault();
					this.submit();
				}
			});
		});

		new Setting(footer)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.finish(null)))
			.addButton((button) => {
				insert = button.setButtonText("Insert").setCta().setDisabled(!this.value.trim()).onClick(() => this.submit());
			});

		body.querySelector<HTMLTextAreaElement>(".editorialist-author-query__input")?.focus();
	}

	private submit(): void {
		const trimmed = this.value.trim();
		if (!trimmed) {
			return;
		}
		this.finish(trimmed);
	}
}
