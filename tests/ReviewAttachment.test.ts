import { describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createReviewAttachment } from "../src/ui/primitives/ReviewAttachment";

const source = { name: "Scene — Review.md", content: "SceneId: scn_1\n\nText", words: 1, context: {} };

function desktop(native: boolean) {
	const showItemInFolder = vi.fn<(file: string) => void>();
	const startDrag = vi.fn<(item: { file: string; icon: unknown }) => void>();
	const icon = {};
	const remote = native ? {
		app: { getFileIcon: async () => icon },
		getCurrentWebContents: () => ({ startDrag }),
	} : undefined;
	const modules: Record<string, unknown> = { "fs/promises": fs, os, path, electron: { shell: { showItemInFolder }, remote } };
	const win = { require: (name: string) => modules[name] } as unknown as Window;
	return { win, startDrag, showItemInFolder, icon };
}

describe("Desktop review attachment", () => {
	it("passes a real, readable Markdown file to the desktop and removes just that snapshot", async () => {
		const { win, startDrag, showItemInFolder, icon } = desktop(true);
		const first = await createReviewAttachment(source, win);
		const second = await createReviewAttachment(source, win);
		try {
			expect(first.drag()).toBe(true);
			const file = startDrag.mock.calls[0]![0].file;
			expect(startDrag).toHaveBeenCalledWith({ file, icon });
			expect(path.basename(file)).toBe(source.name);
			expect(await fs.readFile(file, "utf8")).toBe(source.content);
			first.reveal();
			expect(showItemInFolder).toHaveBeenCalledWith(file);
			await first.dispose();
			await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
			second.reveal();
			const other = showItemInFolder.mock.calls[1]![0];
			expect(other).not.toBe(file);
			expect(await fs.readFile(other, "utf8")).toBe(source.content);
		} finally {
			await first.dispose();
			await second.dispose();
		}
	});

	it("offers a file-manager path if the native drag bridge is unavailable", async () => {
		const { win, showItemInFolder } = desktop(false);
		const attachment = await createReviewAttachment(source, win);
		try {
			expect(attachment.drag()).toBe(false);
			attachment.reveal();
			expect(await fs.readFile(showItemInFolder.mock.calls[0]![0], "utf8")).toBe(source.content);
		} finally {
			await attachment.dispose();
		}
	});
});
