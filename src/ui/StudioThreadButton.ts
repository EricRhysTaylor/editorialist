import { bindImmediateAction } from "./util/bindImmediateAction";
import { ButtonComponent, Notice } from "obsidian";
import { studioThreads } from "../core/StudioThreads";
import type EditorialistPlugin from "../main";

export function threadButton(parent: HTMLElement, plugin: EditorialistPlugin, key: string) {
	const threads = studioThreads(plugin.app);
	if (!threads) return;
	const folder = plugin.getActiveBookScopeInfo().sourceFolder;
	if (!folder) return;
	const button = new ButtonComponent(parent).setButtonText("Conversation");
	bindImmediateAction(button.buttonEl, () => {
		void threads.open(folder, key).catch(() => new Notice("This conversation could not open. The reply stays in Editorialist. Check the book and linked passage in Writing Studio."));
	});
}
