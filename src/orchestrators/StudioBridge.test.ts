import { describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { makeEditorialismService } from "../../tests/mocks/editorialismVault";
import { createMockApp } from "../../tests/mocks/vault";
import { passReviewerType } from "../core/ContributorIdentity";
import { ImportEngine, IncompleteRollbackError } from "../core/ImportEngine";
import { MatchEngine } from "../core/MatchEngine";
import { SuggestionParser } from "../core/SuggestionParser";
import { ContributorDirectory } from "../state/ContributorDirectory";
import { parseEditorialism } from "../core/EditorialismParser";
import type { StudioItem, StudioReceipt } from "../core/StudioReview";
import { ReviewDecisionIndex } from "../services/registry/ReviewDecisionIndex";
import { normalizeReviewDecisionIndex } from "../services/registry/ReviewRegistryNormalization";
import { createStudioBridge, type StudioHost } from "./StudioBridge";

const edit: StudioItem = {
	kind: "edit", path: "Book/2 Departure.md", sceneId: "scn_aabcdef1", quote: '"Come here."', replacement: '"Come back."',
	note: "Voice", tags: ["Character arc"], id: "b515e8ae-8e71-428c-a053-a0417cfcbe70",
};
const note: StudioItem = { ...edit, kind: "question", id: "b515e8ae-8e71-428c-a053-a0417cfcbe71", replacement: "", note: "Is this too abrupt?" };
const pass = { author: "June", title: "First pass", folder: "Book", items: [edit, note] };

function fixture(directory = new ContributorDirectory()) {
	const app = createMockApp([{ path: edit.path, body: edit.quote, frontmatter: { Class: "Scene", id: edit.sceneId } }]);
	const parser = new SuggestionParser(directory);
	const engine = new ImportEngine(app as unknown as App, parser, new MatchEngine());
	const files = new Map<string, string>();
	const events: string[] = [];
	const receipts: StudioReceipt[] = [];
	const host: StudioHost = {
		previewWord: async () => { events.push("preview"); },
		refresh: async () => {}, scope: () => ({ label: "Book", sourceFolder: "Book" }),
		paths: () => new Set([edit.path]), sceneId: () => edit.sceneId,
		inspect: async raw => {
			const { value: batch, discard, keep } = await directory.tentatively(() => engine.inspectBatch(raw));
			return { batch, discard, keep };
		},
		importBatch: async (batch, onWritten) => { events.push("import"); await engine.importBatch(batch); onWritten(); return true; },
		save: async agenda => { events.push("save"); files.set("file.md", agenda.content); return { filePath: "file.md" }; },
		attribute: vi.fn(async () => {}), redraw: () => {},
		load: async path => files.has(path) ? parseEditorialism(path, files.get(path)!) : null,
		candidates: () => [...files.keys()],
		batchStatus: () => "in_progress", decision: () => undefined,
		suggestions: async () => parser.parse(await app.vault.read(app.vault.getMarkdownFiles()[0]!)).suggestions,
		openDirective: vi.fn(async () => {}), openEdit: vi.fn(async () => {}),
	};
	const linked = async (receipt: StudioReceipt) => { events.push(receipt.type); receipts.push(receipt); };
	return { bridge: createStudioBridge(host), host, events, files, receipts, linked };
}

describe("Writing Studio bridge", () => {
	it.each(["Morgan Lee", "morgan lee", "M. Lee"])("keeps %s as the pass author without changing an existing editor profile", async author => {
		const directory = new ContributorDirectory();
		const existing = directory.resolveContributor({ rawName: "M. Lee", rawType: "copy-editor" });
		directory.updateProfile(existing.id, { displayName: "Morgan Lee", reviewerType: "copy-editor", roles: ["copy-editor", "beta-reader"], strengths: [] });
		const { bridge, host, linked, events } = fixture(directory);
		await bridge.send({ ...pass, author }, linked);
		expect(events).toEqual(["import", "batch", "save", "file"]);
		const [saved] = await host.suggestions(edit.path);
		expect(saved!.contributor.id).toBe(existing.id);
		expect(passReviewerType(saved!.contributor)).toBe("author");
		expect(saved!.source.studioId).toBe(edit.id);
		expect(directory.getProfiles()).toMatchObject([{ displayName: "Morgan Lee", reviewerType: "copy-editor", roles: ["copy-editor", "beta-reader"] }]);
	});

	it("refuses a scene note without a number before importing even the valid edits", async () => {
		const { bridge, host, linked, events } = fixture();
		const prologue = { ...note, path: "Book/Prologue.md", sceneId: "scn_aabcdef2", quote: "" };
		host.paths = () => new Set([edit.path, prologue.path]);
		host.sceneId = path => path === edit.path ? edit.sceneId : prologue.sceneId;
		await expect(bridge.send({ ...pass, items: [edit, prologue] }, linked)).rejects.toThrow(/Prologue.*number/i);
		expect(events).toEqual([]);
	});

	it("retains the author and role checks on the incoming block", async () => {
		for (const field of ["Reviewer: Someone else", "ReviewerType: copy-editor"]) {
			const directory = new ContributorDirectory();
			const { host, bridge, linked, events } = fixture(directory);
			const inspect = host.inspect;
			host.inspect = raw => inspect(raw.replace(field.startsWith("Reviewer:") ? "Reviewer: June" : "ReviewerType: author", field));
			await expect(bridge.send(pass, linked)).rejects.toThrow("matched exactly");
			expect(events).toEqual([]);
			// A refused send leaves no contributor behind.
			expect(directory.getProfiles()).toEqual([]);
		}
	});

	it("leaves no contributor behind when the author cancels the import", async () => {
		const directory = new ContributorDirectory();
		const { host, bridge, linked, events } = fixture(directory);
		host.importBatch = async () => { events.push("cancel"); return false; };
		await expect(bridge.send(pass, linked)).rejects.toThrow("cancelled");
		expect(events).toEqual(["cancel"]);
		expect(directory.getProfiles()).toEqual([]);
	});

	it("keeps the author when the import fails after writing to the scenes", async () => {
		const directory = new ContributorDirectory();
		const { host, bridge, linked } = fixture(directory);
		const write = host.importBatch;
		host.importBatch = async (batch, onWritten) => { await write(batch, onWritten); throw new Error("record failed"); };
		await expect(bridge.send(pass, linked)).rejects.toThrow("record failed");
		expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["June"]);
	});

	it("leaves no contributor behind when the import fails before writing", async () => {
		const directory = new ContributorDirectory();
		const { host, bridge, linked } = fixture(directory);
		host.importBatch = async () => { throw new Error("The manuscript target changed."); };
		await expect(bridge.send(pass, linked)).rejects.toThrow("target changed");
		expect(directory.getProfiles()).toEqual([]);
	});

	it("keeps the author when blocks could not be rolled back", async () => {
		const directory = new ContributorDirectory();
		const { host, bridge, linked } = fixture(directory);
		host.importBatch = async () => { throw new IncompleteRollbackError("some review blocks could not be rolled back"); };
		await expect(bridge.send(pass, linked)).rejects.toThrow("rolled back");
		expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["June"]);
	});

	it("keeps the author once the edits are imported", async () => {
		const directory = new ContributorDirectory();
		const { bridge, linked } = fixture(directory);
		await bridge.send(pass, linked);
		expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["June"]);
	});

	it("checks the active book before previewing a returned file without importing it", async () => {
		const { events, bridge } = fixture();
		const file = new File([], "Return.docx");
		await expect(bridge.importWord("Elsewhere", file)).rejects.toThrow(/same book/);
		expect(events).toEqual([]);
		await bridge.importWord("Book/", file);
		expect(events).toEqual(["preview"]);
	});
	it("validates before writing either destination and reports cancellation", async () => {
		const { host, bridge, events, linked } = fixture();
		await expect(bridge.send({ ...pass, folder: "Other" }, linked)).rejects.toThrow(/same book/);
		await expect(bridge.send({ ...pass, items: [note, { ...edit, quote: "missing" }] }, linked)).rejects.toThrow(/matched/);
		host.importBatch = async () => false;
		await expect(bridge.send(pass, linked)).rejects.toThrow(/cancelled/);
		expect(events).toEqual([]);
	});
	it("links the batch before a failed file save and reuses it on retry", async () => {
		const { host, bridge, events, linked } = fixture();
		const save = host.save;
		host.save = async () => { throw new Error("file conflict"); };
		await expect(bridge.send(pass, linked)).rejects.toThrow("file conflict");
		expect(events).toEqual(["import", "batch"]);
		host.save = save;
		await bridge.send(pass, linked);
		expect(events).toEqual(["import", "batch", "batch", "save", "file"]);
	});
	it("recovers a lost receipt without importing a second block", async () => {
		const { bridge, events, linked } = fixture();
		await expect(bridge.send(pass, async () => { throw new Error("receipt"); })).rejects.toThrow("receipt");
		await bridge.send(pass, linked);
		expect(events).toEqual(["import", "batch", "save", "file"]);
	});
	it("finds a renamed file by mark id but refuses two possible copies", async () => {
		const { host, bridge, files, receipts, linked } = fixture();
		await bridge.send(pass, linked);
		const path = "Elsewhere/renamed.md";
		files.set(path, files.get("file.md")!.replace("- [ ]", "- [x]"));
		files.delete("file.md");
		expect((await bridge.status(receipts[1]!, [note]))[note.id]).toBe("done");
		await bridge.open(receipts[1]!, note);
		expect(host.openDirective).toHaveBeenCalledWith(path, expect.any(Number));
		files.set("copy.md", files.get(path)!);
		expect((await bridge.status(receipts[1]!, [note]))[note.id]).toBe("unavailable");
	});
	it("reads a decision after cleanup and registry reload without reading scene bodies", async () => {
		const { host, bridge, receipts, linked } = fixture();
		await bridge.send(pass, linked);
		const index = new ReviewDecisionIndex({ noteIdentitiesOf: path => [path] });
		const records = normalizeReviewDecisionIndex(undefined);
		index.persist(records, edit.path, (await host.suggestions(edit.path))[0]!, "accepted");
		const saved = normalizeReviewDecisionIndex(records);
		host.batchStatus = () => "cleaned";
		host.suggestions = async () => { throw new Error("unexpected read"); };
		host.decision = (path, batch, id) => saved[index.studioKeys(path, batch, id)[0]!]?.status;
		expect((await bridge.status(receipts[0]!, [edit]))[edit.id]).toBe("accepted");
		host.decision = () => undefined;
		expect((await bridge.status(receipts[0]!, [edit]))[edit.id]).toBe("cleaned");
	});
});

describe("Studio AI feedback", () => {
	const item = { ...note, id: "b515e8ae-8e71-428c-a053-a0417cfcbe72", kind: "comment" as const, answer: "Leave a pause.\n- [ ] Extra [scope:: 8] [[file]]" };
	const feedback = { reviewer: "AI · test model", folder: "Book", items: [item] };
	it("checks the same anchor before a paid request without creating a file", async () => {
		const { bridge, events } = fixture();
		await bridge.checkFeedback(feedback);
		const bad = { ...item, quote: "She turned. " + "quietly ".repeat(20) + '"Fine."' };
		await expect(bridge.checkFeedback({ ...feedback, items: [item, { ...bad, id: note.id }] })).rejects.toThrow(/Note 2 in 2 Departure.md.*quotation/);
		expect(events).toEqual([]);
	});
	it("keeps feedback inert and attributes the same cleaned contributor as the saved file", async () => {
		for (const reader of [true, false]) {
			const { bridge, host, files } = fixture();
			const input = { ...feedback, reviewer: "Model [test]", items: [{ ...item, answer: "@liz · #loved #🔥 #🌿/draft # café https://example.com www.example.com" }] };
			const result = await (reader ? bridge.importReaderFeedback(input) : bridge.importFeedback(input));
			const saved = files.get(result.key)!;
			expect(saved).toContain("@liz · ＃loved ＃🔥 ＃🌿/draft # café");
			expect(saved).not.toMatch(/#loved|#🔥|#🌿|:\/\/|www\./);
			expect(host.attribute).toHaveBeenCalledWith(reader ? "Community readers" : "Model ［test］", reader ? "beta-reader" : "ai-editor");
		}
	});
	it.each(["reader", "AI"])("saves selected %s replies once without replacing other files", async source => {
		const { host, bridge, events } = fixture();
		const { service, vault, markAsScene } = makeEditorialismService();
		markAsScene(edit.path);
		await vault.create("Research.md", "Unrelated note");
		const original = new Map(vault.contents);
		host.save = agenda => service.saveEditorialismFile(agenda, async () => false);
		host.candidates = () => [...vault.contents.keys()].filter(path => path.startsWith("Editorialist/"));
		host.load = async path => vault.contents.has(path) ? parseEditorialism(path, vault.contents.get(path)!) : null;
		const reader = source === "reader";
		const first = { ...item, quote: reader ? "" : item.quote, note: reader ? "Round 1 · Version 2" : item.note, answer: "@alice · Needs time.\n- [ ] Extra [scope:: 8] [[Research]]" };
		const second = { ...first, id: note.id, answer: "@bob · #agree\n---\nreviewer: Other" };
		const input = { ...feedback, reviewer: reader ? "Community readers" : feedback.reviewer, items: [first, second] };
		const save = () => reader ? bridge.importReaderFeedback(input) : bridge.importFeedback(input);
		const receipt = await save();
		expect(receipt.key).toMatch(reader ? /^Editorialist\/Book\/Reader feedback .*\.md$/ : /^Editorialist\/Book\/Studio feedback .*\.md$/);
		const saved = vault.contents.get(receipt.key)!;
		expect(saved).not.toMatch(/\[\[Research\]\]|\[scope:: 8\]|#agree|\nreviewer: Other/);
		const parsed = parseEditorialism(receipt.key, saved);
		expect(parsed.sections.flatMap(section => section.items.map(row => row.studioId))).toEqual([first.id, second.id]);
		if (reader) expect(await bridge.savedReaderFeedback(input)).toEqual({ [first.id]: receipt.key, [second.id]: receipt.key });
		expect(await save()).toEqual(receipt);
		expect(vault.contents).toEqual(new Map([...original, [receipt.key, saved]]));
		expect(events).toEqual([]);
	});
	it("keeps a reader reply attached to its Studio turn without taking a reviewer name or task syntax from it", async () => {
		const { bridge, events, files } = fixture();
		const result = await bridge.importReaderFeedback(feedback);
		const saved = files.get(result.key)!;
		expect(parseEditorialism(result.key, saved).reviewerType).toBe("beta-reader");
		expect(saved).toContain("Community readers");
		expect(saved).toContain("[studio:: " + item.id + "]");
		expect(saved).not.toMatch(/AI feedback|test model|\[scope:: 8\]/);
		expect(await bridge.savedReaderFeedback({ ...feedback, items: [item, { ...item, id: note.id }] })).toEqual({ [item.id]: result.key });
		expect(await bridge.importReaderFeedback(feedback)).toEqual(result);
		expect(events).toEqual(["save"]);
	});
	it("saves only one attributed task per reply and never imports an edit or consumes the author's mark", async () => {
		const { bridge, events, files, host } = fixture();
		const result = await bridge.importFeedback(feedback);
		const doc = parseEditorialism(result.key, files.get(result.key)!);
		expect(doc.reviewerType).toBe("ai-editor");
		expect(doc.sections[0]?.items).toHaveLength(1);
		expect(doc.sections[0]?.items[0]?.text).toContain("Is this too abrupt?");
		expect(doc.sections[0]?.items[0]?.text).toContain("Leave a pause.");
		expect(doc.sections[0]?.items[0]?.anchors[0]?.scene).toBe("2");
		expect(files.get(result.key)).not.toContain("[scope:: 8]");
		expect(await bridge.importFeedback(feedback)).toEqual(result);
		expect(events).toEqual(["save"]);
		await bridge.open(result, item);
		expect(host.openDirective).toHaveBeenCalledOnce();
	});
	it("refuses mismatched books, scene IDs, unnumbered notes and edit payloads before writing", async () => {
		const { bridge, events, host } = fixture();
		await expect(bridge.importFeedback({ ...feedback, folder: "Other" })).rejects.toThrow();
		await expect(bridge.importFeedback({ ...feedback, items: [{ ...item, sceneId: "scn_00000000" }] })).rejects.toThrow();
		await expect(bridge.importFeedback({ ...feedback, items: [{ ...item, kind: "edit" }] })).rejects.toThrow();
		const path = "Book/No number.md";
		host.paths = () => new Set([path]);
		await expect(bridge.importFeedback({ ...feedback, items: [{ ...item, path }] })).rejects.toThrow(/Number/);
		expect(events).toEqual([]);
	});
});
