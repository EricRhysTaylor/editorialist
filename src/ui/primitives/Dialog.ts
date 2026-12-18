import { setIcon, type Modal } from "obsidian";
import { EDITORIALIST_ICON_ID } from "../EditorialistLogoIcon";

type DialogSize = "small" | "medium" | "large";

/** A single scrollable body between Obsidian's own title and the action row.
 * Rebuild on each step so focus, handlers and draft state stay with the caller. */
export function buildDialog(modal: Modal, title: string, size: DialogSize = "medium", label = "") {
	const { modalEl, contentEl, titleEl } = modal;
	modalEl.addClass("editorialist-dialog");
	modalEl.dataset.size = size;
	contentEl.empty();
	titleEl.setText(title);
	const bar = contentEl.createDiv({ cls: "editorialist-dialog__bar" });
	setIcon(bar.createSpan({ cls: "editorialist-panel__brand", attr: { "aria-hidden": "true" } }), EDITORIALIST_ICON_ID);
	bar.append(titleEl);
	const context = bar.createSpan({ cls: "editorialist-dialog__context", text: label });
	const body = contentEl.createDiv({ cls: "editorialist-dialog__body" });
	const footer = contentEl.createDiv({ cls: "editorialist-dialog__footer" });
	return { body, context, footer };
}
