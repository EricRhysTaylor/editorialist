import type { ReviewFile } from "../../core/ReviewFile";

interface DesktopWindow extends Window {
	require(name: "electron"): DesktopBridge;
	require(name: "process"): { pid: number; kill(pid: number, signal: 0): void };
	require(name: "fs/promises"): {
		readdir(path: string, options: { withFileTypes: true }): Promise<{ name: string; isDirectory(): boolean }[]>;
		lstat(path: string): Promise<{ isFile(): boolean; size: number }>;
		readFile(path: string, encoding: "utf8"): Promise<string>;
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

const active = new Set<() => Promise<void>>();
const marker = ".editorialist-attachment";

export async function disposeReviewAttachments(): Promise<void> {
	await Promise.all(Array.from(active, dispose => dispose()));
}

async function removeSnapshot(host: DesktopWindow, folder: string, name: string): Promise<void> {
	const fs = host.require("fs/promises");
	const paths = host.require("path");
	try {
		await fs.unlink(paths.join(folder, name));
	} catch (error) {
		// Leave the marker for a retry if the file was still in use.
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) return;
	}
	await fs.unlink(paths.join(folder, marker)).catch(() => undefined);
	await fs.rmdir(folder).catch(() => undefined);
}

// Multiple vaults can run simultaneously. Signal 0 checks for a live owner
// without signalling it. In doubt, leave the directory alone.
export async function removeAbandonedReviewAttachments(win: Window): Promise<void> {
	// SAFE: Obsidian desktop supplies Node modules through the renderer window.
	const host = win as DesktopWindow;
	const fs = host.require("fs/promises");
	const paths = host.require("path");
	const process = host.require("process");
	const root = host.require("os").tmpdir();
	for (const entry of await fs.readdir(root, { withFileTypes: true })) {
		const match = /^editorialist-review-([1-9]\d{0,9})-[a-zA-Z0-9]{6}$/.exec(entry.name);
		if (!match || !entry.isDirectory()) continue;
		try {
			process.kill(Number(match[1]), 0);
			continue;
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) continue;
		}
		const folder = paths.join(root, entry.name);
		const owner = paths.join(folder, marker);
		try {
			const stat = await fs.lstat(owner);
			if (!stat.isFile() || stat.size > 512) continue;
			const name = await fs.readFile(owner, "utf8");
			if (!/^[^\\/:\r\n]+ — (Review|Passage)\.md$/.test(name)) continue;
			await removeSnapshot(host, folder, name);
		} catch {
			// No readable marker, or another vault already removed the snapshot.
		}
	}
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
	const pid = host.require("process").pid;
	const write = async () => {
		const folder = await fs.mkdtemp(paths.join(os.tmpdir(), "editorialist-review-" + pid + "-"));
		try {
			const options = { flag: "wx" as const, mode: 0o600 };
			await fs.writeFile(paths.join(folder, marker), file.name, options);
			await fs.writeFile(paths.join(folder, file.name), file.content, options);
			return folder;
		} catch (error) {
			await removeSnapshot(host, folder, file.name);
			throw error;
		}
	};
	// Track the write before its first await so quitting mid-write also cleans up.
	const writing = write();
	let closing: Promise<void> | undefined;
	const dispose = () => closing ??= writing.then(folder => removeSnapshot(host, folder, file.name), () => undefined)
		.finally(() => active.delete(dispose));
	active.add(dispose);
	const folder = await writing.catch(error => { active.delete(dispose); throw error; });
	const path = paths.join(folder, file.name);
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
