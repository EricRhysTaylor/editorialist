import { describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createReviewAttachment, disposeReviewAttachments, removeAbandonedReviewAttachments } from "../src/ui/primitives/ReviewAttachment";

const source = { name: "Scene — Review.md", content: "SceneId: scn_1\n\nText", words: 1, omittedBlocks: 0, context: {} };

function desktop(native: boolean, root = os.tmpdir()) {
	const showItemInFolder = vi.fn<(file: string) => void>();
	const startDrag = vi.fn<(item: { file: string; icon: unknown }) => void>();
	const icon = {};
	const remote = native ? {
		app: { getFileIcon: async () => icon },
		getCurrentWebContents: () => ({ startDrag }),
	} : undefined;
	const modules: Record<string, unknown> = { "fs/promises": fs, os: { tmpdir: () => root }, process, path, electron: { shell: { showItemInFolder }, remote } };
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

it("clears open attachments together at shutdown, including popouts", async () => {
	const { win, showItemInFolder } = desktop(false);
	const first = await createReviewAttachment(source, win);
	const second = await createReviewAttachment(source, win);
	first.reveal();
	second.reveal();
	await disposeReviewAttachments();
	for (const [file] of showItemInFolder.mock.calls) {
		await expect(fs.stat(path.dirname(file))).rejects.toMatchObject({ code: "ENOENT" });
	}
	await first.dispose();
});

it("reaps a crashed process's marked file but skips live owners, unmarked directories and unrelated files", async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "ed-cleanup-test-"));
	const { win, showItemInFolder } = desktop(false, root);
	try {
		const live = await createReviewAttachment(source, win);
		live.reveal();
		const current = showItemInFolder.mock.calls[0]![0];
		const stale = await fs.mkdtemp(path.join(root, "editorialist-review-2147483647-"));
		const unmarked = await fs.mkdtemp(path.join(root, "editorialist-review-2147483647-"));
		await fs.cp(path.dirname(current), stale, { recursive: true });
		await fs.writeFile(path.join(stale, "Other.md"), "leave alone");
		await fs.writeFile(path.join(unmarked, source.name), "unrelated");
		await fs.symlink(unmarked, path.join(root, "editorialist-review-2147483647-abc123"), "dir");
		await removeAbandonedReviewAttachments(win);
		await expect(fs.stat(path.join(stale, source.name))).rejects.toMatchObject({ code: "ENOENT" });
		expect(await fs.readFile(path.join(stale, "Other.md"), "utf8")).toBe("leave alone");
		expect(await fs.readFile(path.join(unmarked, source.name), "utf8")).toBe("unrelated");
		expect(await fs.readFile(current, "utf8")).toBe(source.content);
	} finally {
		await disposeReviewAttachments();
		await fs.rm(root, { recursive: true, force: true });
	}
});

it("waits for an attachment still being written when shutdown starts", async () => {
	const { win, showItemInFolder } = desktop(false);
	const creating = createReviewAttachment(source, win);
	await disposeReviewAttachments();
	const attachment = await creating;
	attachment.reveal();
	await expect(fs.stat(showItemInFolder.mock.calls[0]![0])).rejects.toMatchObject({ code: "ENOENT" });
});
