import { ButtonComponent, Notice } from "obsidian";
import { studioThreads } from "../core/StudioThreads";
import type EditorialistPlugin from "../main";

export function threadButton(parent: HTMLElement, plugin: EditorialistPlugin, key: string) {
	const threads = studioThreads(plugin.app);
	if (!threads) return;
	const folder = plugin.getActiveBookScopeInfo().sourceFolder;
	if (!folder) return;
	new ButtonComponent(parent).setButtonText("Conversation").onClick(async () => {
			try { await threads.open(folder, key); }
			catch (error) { new Notice(error instanceof Error ? error.message : "Open this book in Writing Studio."); }
		});
}
