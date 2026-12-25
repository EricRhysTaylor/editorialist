import type { App } from "obsidian";
import { TFile, TFolder } from "obsidian";
import { EditorialismService } from "../../src/services/EditorialismService";

// Minimal in-memory vault exercising the create/modify/createFolder surface the
// save method touches.
class FakeVault {
	folders = new Set<string>();
	files = new Map<string, TFile>();
	contents = new Map<string, string>();

	getAbstractFileByPath(path: string): TFile | TFolder | null {
		const file = this.files.get(path);
		if (file) {
			return file;
		}
		if (this.folders.has(path)) {
			const folder = new TFolder();
			folder.path = path;
			return folder;
		}
		return null;
	}

	async createFolder(path: string): Promise<void> {
		if (this.folders.has(path)) {
			throw new Error("folder exists");
		}
		this.folders.add(path);
	}

	async create(path: string, data: string): Promise<TFile> {
		const file = new TFile();
		file.path = path;
		file.extension = "md";
		file.basename = path.split("/").pop()?.replace(/\.md$/, "") ?? "";
		this.files.set(path, file);
		this.contents.set(path, data);
		return file;
	}

	async modify(file: TFile, data: string): Promise<void> {
		this.contents.set(file.path, data);
	}

	async read(file: TFile): Promise<string> { return this.contents.get(file.path) ?? ""; }
	async process(file: TFile, callback: (text: string) => string): Promise<string> { const text = callback(await this.read(file)); await this.modify(file, text); return text; }

	async cachedRead(file: TFile): Promise<string> {
		return this.contents.get(file.path) ?? "";
	}
}

export function makeEditorialismService(): {
	service: EditorialismService;
	vault: FakeVault;
	markAsScene: (path: string) => void;
} {
	const vault = new FakeVault();
	const sceneFrontmatter = new Map<string, Record<string, unknown>>();
	const metadataCache = {
		getFileCache(file: TFile) {
			const frontmatter = sceneFrontmatter.get(file.path);
			return frontmatter ? { frontmatter } : null;
		},
	};
	const service = new EditorialismService({ vault, metadataCache, workspace: { getLeavesOfType: () => [] } } as unknown as App);
	const markAsScene = (path: string): void => {
		void vault.create(path, "existing manuscript prose");
		sceneFrontmatter.set(path, { Class: "Scene" });
	};
	return { service, vault, markAsScene };
}
