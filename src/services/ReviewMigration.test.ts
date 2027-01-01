import { TFile, TFolder, type App } from "obsidian";
import { describe, expect, it } from "vitest";
import { createManuscriptTarget } from "../core/ManuscriptTarget";
import { appendBlockToNote, createReviewBlock } from "../core/ReviewBlockFormat";
import { computeNoteTextFingerprint } from "../core/review/SessionAxis";
import type { ReviewSweepRegistryEntry } from "../models/ReviewImport";
import { ExternalReviewStore } from "./ExternalReviewStore";
import { migrationNotice, REVIEW_MIGRATION_BACKUPS_FOLDER, ReviewMigration, ReviewMigrationError } from "./ReviewMigration";

const ONE = "Book/One.md";
const TWO = "Book/Two.md";
const PROSE = "---\nid: scene\n---\n\nA hard break  \nnext line.\n\n\n\nAfter a gap.\n\n";
const REVIEWS = "Editorialist/Reviews";

function makeVault() {
	const nodes = new Map<string, TFile | TFolder>();
	const texts = new Map<string, string>();
	const ids = new Map<string, string>();
	const writes: string[] = [];
	const hooks: {
		beforeProcess?: (path: string) => void;
		afterProcess?: (path: string) => void;
		stored?: (path: string, text: string) => string;
	} = {};
	const add = (path: string, node: TFile | TFolder): void => {
		node.path = path;
		nodes.set(path, node);
		const parent = nodes.get(path.slice(0, path.lastIndexOf("/")));
		if (parent instanceof TFolder) (parent.children as unknown[]).push(node);
	};
	const put = (path: string, text: string): void => {
		const segments = path.split("/").slice(0, -1);
		segments.forEach((_, index) => {
			const folder = segments.slice(0, index + 1).join("/");
			if (!nodes.has(folder)) add(folder, new TFolder());
		});
		if (!nodes.has(path)) add(path, new TFile());
		(nodes.get(path) as TFile).stat = { ctime: 0, mtime: 0, size: text.length };
		texts.set(path, text);
	};
	const remove = (path: string): void => {
		const parent = nodes.get(path.slice(0, path.lastIndexOf("/")));
		if (parent instanceof TFolder) parent.children = parent.children.filter((child) => child.path !== path);
		for (const key of [...nodes.keys()]) {
			if (key !== path && !key.startsWith(`${path}/`)) continue;
			nodes.delete(key);
			texts.delete(key);
		}
	};
	const app = {
		workspace: { layoutReady: true, getLeavesOfType: () => [] },
		vault: {
			getAbstractFileByPath: (path: string) => nodes.get(path) ?? null,
			getMarkdownFiles: () => [...nodes.values()].filter((node) => node instanceof TFile && node.path.endsWith(".md")),
			createFolder: async (path: string) => { add(path, new TFolder()); },
			create: async (path: string, text: string) => {
				if (nodes.has(path)) throw new Error("File already exists.");
				writes.push(path);
				put(path, hooks.stored?.(path, text) ?? text);
			},
			read: async (file: TFile) => texts.get(file.path) ?? "",
			process: async (file: TFile, change: (text: string) => string) => {
				hooks.beforeProcess?.(file.path);
				const next = change(texts.get(file.path) ?? "");
				writes.push(file.path);
				put(file.path, next);
				hooks.afterProcess?.(file.path);
				return next;
			},
		},
		fileManager: { trashFile: async (file: TFile) => { remove(file.path); } },
		metadataCache: { getFileCache: (file: TFile) => ({ frontmatter: ids.has(file.path) ? { id: ids.get(file.path) } : undefined }) },
	} as unknown as App;
	const scene = (path: string, id: string, text: string): void => {
		put(path, text);
		ids.set(path, id);
	};
	return { app, texts, ids, writes, hooks, put, remove, scene };
}

const block = (batchId: string, note = "Tighten this."): string =>
	createReviewBlock(`BatchId: ${batchId}\nImportedBy: Editorialist\nReviewer: Editor\n\n=== MEMO ===\nIssues: ${note}`);

const entry = (batchId = "batch-a", paths = [ONE, TWO], over: Partial<ReviewSweepRegistryEntry> = {}): ReviewSweepRegistryEntry => ({
	batchId, contentHash: "hash", importedAt: 10, updatedAt: 10, importedNotePaths: paths, sceneOrder: paths,
	status: "in_progress", totalSuggestions: 0, ...over,
});

function setup() {
	const vault = makeVault();
	vault.scene(ONE, "scn-1", appendBlockToNote(PROSE, block("batch-a", "One.")));
	vault.scene(TWO, "scn-2", appendBlockToNote("Second scene.\n", block("batch-a", "Two.")));
	const store = new ExternalReviewStore(vault.app);
	return { vault, store, migration: new ReviewMigration(vault.app, store) };
}

const packageFile = (batchId: string): string => `${REVIEWS}/${batchId}/review.json`;
const backups = (texts: Map<string, string>): string[] => [...texts.keys()].filter((path) => path.startsWith(`${REVIEW_MIGRATION_BACKUPS_FOLDER}/`));

describe("ReviewMigration", () => {
	it.each(["excluded", "no children", "structured"])("respects the manuscript scope (%s)", async mode => {
		const { vault, migration } = setup();
		const path = "Book/Skip/Three.md";
		vault.scene(path, "scn-1", appendBlockToNote(PROSE, block("batch-a")));
		const target = createManuscriptTarget("folder", "Book");
		if (mode === "excluded") target.excludedFolders = ["Book/Skip"];
		if (mode === "no children") target.includeSubfolders = false;
		const scope = { sourceFolder: "Book", label: "Book", structured: mode === "structured", target };
		if (scope.structured) {
			expect((await migration.preview(scope, [entry()])).sceneCount).toBe(0);
		} else {
			expect((await migration.preview(scope, [entry()])).sceneCount).toBe(2);
			await expect(migration.preview(scope, [entry("batch-a", [ONE, TWO, path])])).rejects.toBeInstanceOf(ReviewMigrationError);
		}
		expect(vault.writes).toEqual([]);
	});

	it("moves blocks out, restores the prose exactly and leaves the registry alone", async () => {
		const { vault, store, migration } = setup();
		const original = vault.texts.get(ONE);
		const entries = [entry()];
		const saved = structuredClone(entries);
		const plan = await migration.preview("Book", entries);
		expect(plan).toEqual({ sceneCount: 2, batchCount: 1 });
		expect(vault.writes).toEqual([]);

		const result = await migration.run(plan);
		expect(result).toMatchObject({ sceneCount: 2, batchCount: 1 });
		expect(migrationNotice(result)).toContain("Moved 1 pass from 2 scenes. Backup saved");
		expect(vault.texts.get(ONE)).toBe(PROSE);
		expect(vault.texts.get(TWO)).toBe("Second scene.\n");
		expect(store.blocksFor(ONE, "scn-1")).toEqual([block("batch-a", "One.")]);
		expect(store.list()).toMatchObject([{ batchId: "batch-a", importedAt: 10, bookFolder: "Book" }]);
		expect(entries).toEqual(saved);
		const backup = JSON.parse(vault.texts.get(result.backupPath ?? "") ?? "") as { scenes: Array<{ path: string; text: string }> };
		expect(backup.scenes[0]).toMatchObject({ path: ONE, text: original });
		// Backup, then package, then scenes.
		expect(vault.writes).toEqual([result.backupPath, packageFile("batch-a"), ONE, TWO]);
	});

	it.each([false, true])("never revives feedback removed during preview (all removed: %s)", async all => {
		const { vault, migration } = setup();
		const plan = await migration.preview("Book", [entry()]);
		vault.put(ONE, PROSE);
		if (all) vault.put(TWO, "Second scene.\n");
		await expect(migration.run(plan)).rejects.toMatchObject({ scenesUnchanged: true });
		expect(vault.writes).toEqual([]);
		expect(vault.texts.has(packageFile("batch-a"))).toBe(false);
	});

	it("does nothing the second time", async () => {
		const { vault, migration } = setup();
		const plan = await migration.preview("Book", [entry()]);
		await migration.run(plan);
		const writes = [...vault.writes];
		const repeated = await migration.run(plan);
		expect(repeated).toEqual({ sceneCount: 0, batchCount: 0, backupPath: null });
		expect(migrationNotice(repeated)).toBe("These reviews were already moved. No new backup was needed.");
		const again = await migration.preview("Book", [entry()]);
		expect(again).toEqual({ sceneCount: 0, batchCount: 0 });
		await migration.run(again);
		expect(vault.writes).toEqual(writes);
	});

	it("moves several passes from one scene and leaves an unknown pass in place", async () => {
		const { vault, store, migration } = setup();
		const unknown = block("batch-unknown");
		let text = PROSE;
		for (const item of [block("batch-a"), unknown, block("batch-b")]) text = appendBlockToNote(text, item);
		vault.put(ONE, text);
		const plan = await migration.preview("Book", [entry("batch-a", [ONE, TWO]), entry("batch-b", [ONE])]);
		expect(plan).toEqual({ sceneCount: 2, batchCount: 2 });
		await migration.run(plan);
		expect(vault.texts.get(ONE)).toBe(appendBlockToNote(PROSE, unknown));
		expect(store.blocksFor(ONE, "scn-1")).toEqual([block("batch-a"), block("batch-b")]);
	});

	it.each([
		["a blank line on each side", "Before.\n\n", "\n\nAfter.\n", "Before.\n\nAfter.\n"],
		["prose right under it", "Before.\n\n", "\nAfter.\n", "Before.\n\nAfter.\n"],
		["extra blank lines", "Before.\n\n\n\n", "\n\n\nAfter.", "Before.\n\n\n\n\nAfter."],
		["prose right above it", "Before.\n", "\nAfter.", "Before.\n\nAfter."],
	])("keeps the surrounding text with %s", async (_name, before, after, expected) => {
		const { vault, migration } = setup();
		vault.put(ONE, before + block("batch-b") + after);
		await migration.run(await migration.preview("Book", [entry("batch-b", [ONE])]));
		expect(vault.texts.get(ONE)).toBe(expected);
	});

	it("ignores separate passes and passes from another book", async () => {
		const { migration } = setup();
		const entries = [entry("external-batch-abc-0123abcd", [ONE]), entry("batch-other", ["Other/One.md"]), entry("batch-cleaned", [])];
		expect(await migration.preview("Book", entries)).toEqual({ sceneCount: 0, batchCount: 0 });
	});
});

describe("ReviewMigration refusals", () => {
	type Vault = ReturnType<typeof makeVault>;
	const cases: Array<[string, (vault: Vault) => void, ReviewSweepRegistryEntry?]> = [
		["a repeated block", (vault) => vault.put(ONE, `${block("batch-a")}\n\n${block("batch-a")}\n`)],
		["a listed scene without feedback", (vault) => vault.put(ONE, PROSE)],
		["a block that lost its fence", (vault) => vault.put(ONE, block("batch-a").replace(/`{3,}.*/g, ""))],
		["a relabelled fence", (vault) => vault.put(ONE, block("batch-a").replace("editorialist-review", "text"))],
		["an indented closing fence", (vault) => vault.put(ONE, block("batch-a").replace(/```$/, "  ```"))],
		["a changed stamp", (vault) => vault.put(ONE, block("batch-a").replace("ImportedBy: Editorialist", "ImportedBy: Someone"))],
		["a block quoted in another fence", (vault) => vault.put(ONE, `~~~\n${block("batch-a")}\n~~~\n`)],
		["mixed line endings inside the block", (vault) => {
			// Only the opening fence has a Windows line ending.
			const [fence, ...body] = block("batch-a").split("\n");
			vault.put(ONE, fence + "\r\n" + body.join("\n"));
		}],
		["a block quoted in a longer fence", (vault) => vault.put(ONE, `\`\`\`\`\n${block("batch-a")}\n\`\`\`\`\n`)],
		["a missing scene that no renamed scene replaces", (vault) => vault.remove(ONE)],
		["a copy in an unlisted note", (vault) => vault.scene("Book/Copy.md", "scn-3", block("batch-a"))],
		["a duplicate scene id", (vault) => vault.scene("Book/Copy.md", "SCN-1", "Prose.")],
		["a scene without an id", (vault) => void vault.ids.delete(ONE)],
		["a scene outside the book", (vault) => vault.scene("Other/X.md", "x", block("batch-a")), entry("batch-a", [ONE, TWO, "Other/X.md"])],
		["a different recorded book", () => undefined, entry("batch-a", [ONE, TWO], { activeBookSourceFolder: "Other" })],
	];

	it.each(cases)("refuses %s and writes nothing", async (_name, change, record = entry()) => {
		const { vault, migration } = setup();
		change(vault);
		await expect(migration.preview("Book", [record])).rejects.toBeInstanceOf(ReviewMigrationError);
		expect(vault.writes).toEqual([]);
	});

	it("needs a book folder and its own plan", async () => {
		const { migration } = setup();
		await expect(migration.preview("", [entry()])).rejects.toBeInstanceOf(ReviewMigrationError);
		await expect(migration.preview("Missing", [entry()])).rejects.toBeInstanceOf(ReviewMigrationError);
		await expect(migration.run({ sceneCount: 1, batchCount: 1 })).rejects.toBeInstanceOf(ReviewMigrationError);
	});

	it("refuses a scene edited after the preview", async () => {
		const { vault, migration } = setup();
		const plan = await migration.preview("Book", [entry()]);
		vault.put(TWO, `New line.\n${vault.texts.get(TWO)}`);
		await expect(migration.run(plan)).rejects.toMatchObject({ scenesUnchanged: true });
		expect(vault.writes).toEqual([]);
	});

	it.each([
		["backup", REVIEW_MIGRATION_BACKUPS_FOLDER],
		["package", `${REVIEWS}/batch-b`],
	])("changes no scene when a %s is not saved completely", async (_name, damaged) => {
		const { vault, migration } = setup();
		vault.put(ONE, appendBlockToNote(vault.texts.get(ONE) ?? "", block("batch-b")));
		const before = [vault.texts.get(ONE), vault.texts.get(TWO)];
		const plan = await migration.preview("Book", [entry(), entry("batch-b", [ONE])]);
		vault.hooks.stored = (path, text) => path.startsWith(damaged) ? text.slice(0, -5) : text;
		await expect(migration.run(plan)).rejects.toMatchObject({ scenesUnchanged: true });
		expect([vault.texts.get(ONE), vault.texts.get(TWO)]).toEqual(before);
		expect(vault.writes).not.toContain(ONE);
		expect(vault.texts.has(packageFile("batch-a"))).toBe(false);
	});
});

describe("ReviewMigration and the author's prose", () => {
	const unclosed = block("batch-b").replace(/\n```$/, "");
	const only = (over: Partial<ReviewSweepRegistryEntry> = {}) => [entry("batch-b", [ONE], over)];

	it.each([
		["a paragraph with a field-like second line", `${unclosed}\n\nAuthor paragraph.\nNote: private.\n\`\`\`\n`],
		["an unrelated field after an edit", `${unclosed.replace("=== MEMO ===\nIssues: Tighten this.", "=== EDIT ===\nOriginal: Old\nRevised: New")}\nBefore: my paragraph.\n\`\`\`\n`],
		["a bare fence", `${unclosed}\n\nMy paragraph.\n\n\`\`\`\n`],
		["prose straight under the feedback and a bare fence", `${unclosed}\nMy paragraph.\n\`\`\`\n`],
		["prose that looks like a field", `${unclosed}\n\nNote: my paragraph.\n\`\`\`\n`],
		["prose that looks like a heading", `${unclosed}\n\n# Cut\n\nMy paragraph.\n\`\`\`\n`],
		["a code block", `${unclosed}\n\nMy paragraph.\n\n\`\`\`\ncode\n\`\`\`\n`],
		["a labelled code block", `${unclosed}\n\nMy paragraph.\n\n\`\`\`js\ncode\n\`\`\`\n`],
		["another review block", `${unclosed}\n\nMy paragraph.\n\n${block("batch-c")}\n`],
		["an indented fence inside", `${unclosed}\n\n\t\`\`\`\nMy paragraph.\n\`\`\`\n`],
		["the end of the note", `${unclosed}\n\nMy paragraph.\n`],
	])("refuses a block that lost its closing fence before %s", async (_name, text) => {
		const { vault, migration } = setup();
		vault.put(ONE, `Before.\n\n${text}`);
		await expect(migration.preview("Book", only())).rejects.toBeInstanceOf(ReviewMigrationError);
		expect(vault.writes).toEqual([]);
	});

	it("moves feedback whose earlier parts have several paragraphs or a quoted fence", async () => {
		const { vault, store, migration } = setup();
		const long = createReviewBlock("BatchId: batch-b\nImportedBy: Editorialist\nReviewer: Editor\n\n=== MEMO ===\nStrengths: One.\n\nTwo.\n\n```\nquoted\n```\n\n=== CUT ===\nTarget: Old line.\nWhy: Slow.\nContext: 65 \"a\"\n- 64 \"b\"");
		vault.put(ONE, appendBlockToNote(PROSE, long));
		await migration.run(await migration.preview("Book", only()));
		expect(vault.texts.get(ONE)).toBe(PROSE);
		expect(store.blocksFor(ONE, "scn-1")).toEqual([long]);
	});

	it("accepts closing paragraphs only when the Word import vouches for them", async () => {
		const { vault, migration } = setup();
		const memo = "First paragraph.\n\nSecond paragraph.";
		const word = createReviewBlock(`BatchId: batch-b\nImportedBy: Editorialist\nReviewer: Editor\n\n=== MEMO ===\n${memo}`);
		const wordMemoLinks = [{ path: ONE, sceneId: "scn-1", ids: ["1"], fingerprints: [computeNoteTextFingerprint(memo)] }];
		vault.put(ONE, appendBlockToNote(PROSE, word));
		await expect(migration.preview("Book", only())).rejects.toBeInstanceOf(ReviewMigrationError);
		expect(await migration.preview("Book", only({ wordMemoLinks }))).toEqual({ sceneCount: 1, batchCount: 1 });

		vault.put(ONE, appendBlockToNote(PROSE, word.replace(/\n```$/, "\n\nMy paragraph.\n```")));
		await expect(migration.preview("Book", only({ wordMemoLinks }))).rejects.toBeInstanceOf(ReviewMigrationError);
	});

	it("accepts closing paragraphs only when the pasted review's hash vouches for them", async () => {
		const { vault, migration } = setup();
		const pasted = "```editorialist-review\nReviewer: Editor\n\n=== MEMO ===\nIssues: One.\n\nTwo.\n```";
		const stamped = pasted.replace("review\n", "review\nBatchId: batch-b\nImportedBy: Editorialist\n");
		let hash = 2166136261;
		for (const character of pasted) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
		const contentHash = (hash >>> 0).toString(16).padStart(8, "0");
		vault.put(ONE, appendBlockToNote(PROSE, stamped));
		await expect(migration.preview("Book", only())).rejects.toBeInstanceOf(ReviewMigrationError);
		expect(await migration.preview("Book", only({ contentHash }))).toEqual({ sceneCount: 1, batchCount: 1 });

		vault.put(ONE, appendBlockToNote(PROSE, stamped.replace("Two.", "Two, edited.")));
		await expect(migration.preview("Book", only({ contentHash }))).rejects.toBeInstanceOf(ReviewMigrationError);
	});

	it.each([
		["a note saved with Windows line endings", (note: string) => appendBlockToNote(note, block("batch-b")).replace(/\r?\n/g, "\r\n")],
		["a plain block in a Windows note", (note: string) => appendBlockToNote(note, block("batch-b"))],
	])("restores %s exactly", async (_name, embed) => {
		const { vault, store, migration } = setup();
		const original = PROSE.replace(/\n/g, "\r\n");
		vault.put(ONE, embed(original));
		await migration.run(await migration.preview("Book", only()));
		expect(vault.texts.get(ONE)).toBe(original);
		expect(store.blocksFor(ONE, "scn-1")).toEqual([block("batch-b")]);
	});
});

describe("ReviewMigration and changed books", () => {
	const RENAMED = "Book/Part 1/Renamed.md";
	const rename = (vault: ReturnType<typeof makeVault>, id = "scn-1"): void => {
		const text = vault.texts.get(ONE) ?? "";
		vault.remove(ONE);
		vault.ids.delete(ONE);
		vault.scene(RENAMED, id, text);
	};

	it("skips a cleaned-up pass whose scenes hold nothing of it", async () => {
		const { vault, migration } = setup();
		const retired = [
			entry("batch-old", [ONE, TWO], { status: "cleaned" }),
			entry("batch-gone", ["Book/Deleted.md"]),
			entry("old batch", [ONE]),
		];
		await migration.run(await migration.preview("Book", [...retired, entry()]));
		expect(vault.texts.get(ONE)).toBe(PROSE);
		expect(vault.texts.has(packageFile("batch-old"))).toBe(false);
	});

	it("still refuses a retired pass that left a damaged block", async () => {
		const { vault, migration } = setup();
		vault.scene("Book/Three.md", "scn-3", block("batch-old").replace(/\n```$/, "\n"));
		await expect(migration.preview("Book", [entry("batch-old", [], { status: "cleaned" }), entry()])).rejects.toBeInstanceOf(ReviewMigrationError);
	});

	it("follows a renamed scene, before and after its review file is saved", async () => {
		const { vault, store, migration } = setup();
		const embedded = vault.texts.get(ONE) ?? "";
		rename(vault);
		await migration.run(await migration.preview("Book", [entry()]));
		expect(vault.texts.get(RENAMED)).toBe(PROSE);
		expect(store.blocksFor(RENAMED, "scn-1")).toEqual([block("batch-a", "One.")]);

		vault.remove(RENAMED);
		vault.scene("Book/Again.md", "scn-1", embedded);
		expect(await migration.preview("Book", [entry()])).toEqual({ sceneCount: 1, batchCount: 1 });
	});

	it("refuses a renamed scene whose ID is not the recorded one", async () => {
		const { vault, migration } = setup();
		rename(vault, "scn-9");
		const wordMemoLinks = [{ path: ONE, sceneId: "scn-1", ids: ["1"], fingerprints: ["1:1"] }];
		await expect(migration.preview("Book", [entry("batch-a", [ONE, TWO], { wordMemoLinks })])).rejects.toBeInstanceOf(ReviewMigrationError);
	});

	it("ignores the ID a cut file shares with its scene", async () => {
		const { vault, migration } = setup();
		vault.scene("Book/Cut/One.md", "scn-1", "Cut lines.");
		await migration.run(await migration.preview("Book", [entry()]));
		expect(vault.texts.get(ONE)).toBe(PROSE);
	});
});

describe("ReviewMigration interruptions", () => {
	it("waits for a review file that has only partly synced", async () => {
		const { vault, migration } = setup();
		vault.put(`${REVIEWS}/batch-a/events/11111111-aaaa.json`, "{}");
		await expect(migration.preview("Book", [entry()])).rejects.toBeInstanceOf(ReviewMigrationError);
		expect(vault.writes).toEqual([]);
	});

	it("keeps a damaged backup and saves a complete one beside it", async () => {
		const { vault, migration } = setup();
		const plan = await migration.preview("Book", [entry()]);
		vault.hooks.stored = (path, text) => path.startsWith(REVIEW_MIGRATION_BACKUPS_FOLDER) ? text.slice(0, -5) : text;
		await expect(migration.run(plan)).rejects.toMatchObject({ scenesUnchanged: true });
		const [damaged = ""] = backups(vault.texts);
		const kept = vault.texts.get(damaged);

		vault.hooks.stored = undefined;
		const { backupPath } = await migration.run(plan);
		expect(backupPath).not.toBe(damaged);
		expect(vault.texts.get(damaged)).toBe(kept);
		expect(vault.texts.get(ONE)).toBe(PROSE);
	});

	it("puts scenes and packages back when a later scene fails, and can run again", async () => {
		const { vault, migration } = setup();
		const before = [vault.texts.get(ONE), vault.texts.get(TWO)];
		const plan = await migration.preview("Book", [entry()]);
		vault.hooks.beforeProcess = (path) => { if (path === TWO) throw new Error("disk full"); };
		await expect(migration.run(plan)).rejects.toMatchObject({ scenesUnchanged: true });
		expect([vault.texts.get(ONE), vault.texts.get(TWO)]).toEqual(before);
		expect(vault.texts.has(packageFile("batch-a"))).toBe(false);
		expect(backups(vault.texts)).toHaveLength(1);

		vault.hooks.beforeProcess = undefined;
		await migration.run(plan);
		expect(vault.texts.get(ONE)).toBe(PROSE);
		expect(backups(vault.texts)).toHaveLength(1);
	});

	it("puts back a scene whose write landed before it failed", async () => {
		const { vault, migration } = setup();
		const before = vault.texts.get(ONE);
		const plan = await migration.preview("Book", [entry()]);
		vault.hooks.afterProcess = () => {
			vault.hooks.afterProcess = undefined;
			throw new Error("closed");
		};
		await expect(migration.run(plan)).rejects.toMatchObject({ scenesUnchanged: true });
		expect(vault.texts.get(ONE)).toBe(before);
	});

	it("never overwrites an edit while undoing, and keeps the package that scene needs", async () => {
		const { vault, store, migration } = setup();
		const plan = await migration.preview("Book", [entry()]);
		const edited = `${PROSE}A new sentence.\n`;
		vault.hooks.beforeProcess = (path) => {
			if (path !== TWO) return;
			vault.put(ONE, edited);
			throw new Error("disk full");
		};
		await expect(migration.run(plan)).rejects.toMatchObject({ scenesUnchanged: false });
		expect(vault.texts.get(ONE)).toBe(edited);
		expect(store.blocksFor(ONE, "scn-1")).toEqual([block("batch-a", "One.")]);

		vault.hooks.beforeProcess = undefined;
		const rest = await migration.preview("Book", [entry()]);
		expect(rest).toEqual({ sceneCount: 1, batchCount: 1 });
		await migration.run(rest);
		expect(vault.texts.get(ONE)).toBe(edited);
		expect(vault.texts.get(TWO)).toBe("Second scene.\n");
	});

	it("resumes after a restart, keeping prose written meanwhile", async () => {
		const { vault, migration } = setup();
		const embedded = vault.texts.get(TWO) ?? "";
		await migration.run(await migration.preview("Book", [entry()]));
		vault.put(TWO, `Added later.\n\n${embedded}`);

		const next = new ReviewMigration(vault.app, new ExternalReviewStore(vault.app));
		const plan = await next.preview("Book", [entry("batch-a", [TWO], { importedAt: 99 })]);
		expect(plan).toEqual({ sceneCount: 1, batchCount: 1 });
		await next.run(plan);
		expect(vault.texts.get(TWO)).toBe("Added later.\n\nSecond scene.\n");
		expect(backups(vault.texts)).toHaveLength(2);
	});

	it("refuses to resume when the remaining block no longer matches its package", async () => {
		const { vault, migration } = setup();
		const embedded = vault.texts.get(TWO) ?? "";
		await migration.run(await migration.preview("Book", [entry()]));
		const edited = embedded.replace("Two.", "Two, edited.");
		vault.put(TWO, edited);
		await expect(migration.preview("Book", [entry()])).rejects.toBeInstanceOf(ReviewMigrationError);
		expect(vault.texts.get(TWO)).toBe(edited);
	});

	it.each(["events/missing.json", "review (conflict).json"])("refuses a readable review with a damaged companion %s", async extra => {
		const { vault, migration } = setup();
		const embedded = vault.texts.get(TWO)!;
		await migration.run(await migration.preview("Book", [entry()]));
		vault.put(TWO, embedded);
		const resume = await migration.preview("Book", [entry()]);
		vault.put(`${REVIEWS}/batch-a/${extra}`, "not synced");
		await expect(migration.run(resume)).rejects.toBeInstanceOf(ReviewMigrationError);
		await expect(migration.preview("Book", [entry()])).rejects.toBeInstanceOf(ReviewMigrationError);
		expect(vault.texts.get(TWO)).toBe(embedded);
	});

	it("refuses to empty scenes into an archived review", async () => {
		const { vault, store, migration } = setup();
		const embedded = vault.texts.get(TWO) ?? "";
		await migration.run(await migration.preview("Book", [entry()]));
		await store.setArchived("batch-a", true);
		expect(await migration.preview("Book", [entry()])).toEqual({ sceneCount: 0, batchCount: 0 });
		vault.put(TWO, embedded);
		await expect(migration.preview("Book", [entry()])).rejects.toBeInstanceOf(ReviewMigrationError);
	});
});
