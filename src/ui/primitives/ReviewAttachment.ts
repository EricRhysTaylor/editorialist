import type { ReviewFile } from "../../core/ReviewFile";

interface DesktopWindow extends Window {
	require(name: "electron"): DesktopBridge;
	require(name: "fs/promises"): {
		mkdtemp(prefix: string): Promise<string>;
		writeFile(path: string, content: string, options: { flag: "wx"; mode: number }): Promise<void>;
		unlink(path: string): Promise<void>;
		rmdir(path: string): Promise<void>;
	};
	require(name: "path"): { join(...parts: string[]): string };
	require(name: "os"): { tmpdir(): string };
}

interface DesktopBridge {
	shell: { showItemInFolder(path: string): void };
	remote?: {
		app: { getFileIcon(path: string): Promise<unknown> };
		getCurrentWebContents(): { startDrag(options: { file: string; icon: unknown }): void };
	};
}

export interface ReviewAttachment {
	drag(): boolean;
	reveal(): void;
	dispose(): Promise<void>;
}

// A private temporary directory keeps the snapshot out of the manuscript, sync and search.
// Remove only the file we created, never other files an author put in the folder.
export async function createReviewAttachment(file: ReviewFile, win: Window): Promise<ReviewAttachment> {
	// SAFE: the desktop host exposes Electron on its window, including in popouts.
	const host = win as DesktopWindow;
	const desktop = host.require("electron");
	const fs = host.require("fs/promises");
	const os = host.require("os");
	const paths = host.require("path");
	const folder = await fs.mkdtemp(paths.join(os.tmpdir(), "editorialist-"));
	const path = paths.join(folder, file.name);
	const dispose = async () => {
		await fs.unlink(path).catch(() => undefined);
		await fs.rmdir(folder).catch(() => undefined);
	};
	try {
		await fs.writeFile(path, file.content, { flag: "wx", mode: 0o600 });
	} catch (error) {
		await dispose();
		throw error;
	}
	const remote = desktop.remote;
	let icon: unknown;
	try {
		icon = await remote?.app.getFileIcon(path);
	} catch {
		// Finder or Explorer can still hand off the file.
	}
	return {
		reveal: () => desktop.shell.showItemInFolder(path),
		drag: () => {
			if (!remote || !icon) return false;
			try {
				remote.getCurrentWebContents().startDrag({ file: path, icon });
				return true;
			} catch {
				return false;
			}
		},
		dispose,
	};
}
