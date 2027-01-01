import { wordMemoLinks, readMemoLinks, linkWordMemos } from "./WordMemoLinks";
import { removeImportedReviewBlocks } from "../ReviewBlockFormat";
import type { App } from "obsidian";
import { createMockApp } from "../../../tests/mocks/vault";
import { MatchEngine } from "../MatchEngine";
import { ImportEngine } from "../ImportEngine";
import { ContributorDirectory } from "../../state/ContributorDirectory";
import { SuggestionParser } from "../SuggestionParser";
import { wordAnswers, editorReplyKey } from "../review/EditorResponse";
import { describe, expect, it } from "vitest";
import { convertWordTrackedChanges, readWordDocument } from "./WordTrackedChanges";
import { initialsOf, wordDigest, writeWordReplies } from "./WordReplies";
import { attribute, childElements, localName, parseXml, type XmlElement } from "./Xml";
import { readZipEntries, writeZipEntries } from "./Zip";

const ED = "Morgan Lee";
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ins = (text: string, id: string) => `<w:ins w:id="${id}" w:author="${ED}"><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:ins>`;
const del = (text: string, id: string) => `<w:del w:id="${id}" w:author="${ED}"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
const reference = (id: string) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;

const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>`
	+ `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${run("1 The Letter scn_abc123")}</w:p>`
	// A change the editor explained in a comment.
	+ `<w:p>${run("The rain had not stopped since the ferry left the harbour, ")}<w:commentRangeStart w:id="0"/>${del("suddenly ", "10")}<w:commentRangeEnd w:id="0"/>${reference("0")}${run("and the bell rang.")}</w:p>`
	// A change with no comment.
	+ `<w:p>${run("She folded the letter twice and slid it under the clock on the mantel, ")}${del("colour", "11")}${ins("color", "12")}${run(" fading.")}</w:p>`
	// A comment on unchanged text.
	+ `<w:p><w:commentRangeStart w:id="1"/>${run("Nobody in the house had slept since the storm came over the hill.")}<w:commentRangeEnd w:id="1"/>${reference("1")}</w:p>`
	+ `<w:sectPr/></w:body></w:document>`;

const COMMENTS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">`
	+ `<w:comment w:id="0" w:author="${ED}" w:initials="ML"><w:p w14:paraId="0A000001">${run("The bell already interrupts her.")}</w:p></w:comment>`
	+ `<w:comment w:id="1" w:author="${ED}" w:initials="ML"><w:p w14:paraId="0A000002">${run("Who is awake here?")}</w:p></w:comment>`
	+ `</w:comments>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>`;

function docx(parts: Record<string, string>): Uint8Array {
	const encoder = new TextEncoder();
	return writeZipEntries(Object.entries(parts).map(([name, text]) => ({ name, data: encoder.encode(text) })));
}

async function part(bytes: Uint8Array, name: string): Promise<XmlElement> {
	const data = (await readZipEntries(bytes, [name])).get(name);
	if (!data) throw new Error(`no ${name}`);
	return parseXml(new TextDecoder().decode(data));
}

function all(root: XmlElement, name: string): XmlElement[] {
	return childElements(root).flatMap((child) => [...(localName(child) === name ? [child] : []), ...all(child, name)]);
}

const AUTHOR = { name: "Eric Taylor", initials: "ET" };
const SOURCE = docx({
	"[Content_Types].xml": CONTENT_TYPES,
	"word/_rels/document.xml.rels": RELS,
	"word/document.xml": DOCUMENT,
	"word/comments.xml": COMMENTS,
});

async function answer(replyFor: Parameters<typeof writeWordReplies>[1]["replyFor"]) {
	return writeWordReplies(SOURCE, { editor: ED, author: AUTHOR, date: new Date("2026-11-02T18:00:00Z"), replyFor });
}

describe("writeWordReplies", () => {
	it("places a Studio answer on the root range while replying to the editor's child comment", async () => {
		const bytes = docx({
			"[Content_Types].xml": CONTENT_TYPES,
			"word/_rels/document.xml.rels": RELS,
			"word/document.xml": DOCUMENT,
			"word/comments.xml": COMMENTS.replace("Who is awake here?", "Studio · Question · Who is awake here?")
				.replace("</w:comments>", `<w:comment w:id="2" w:author="${ED}"><w:p w14:paraId="0B000003">${run("Everyone.")}</w:p></w:comment></w:comments>`),
			"word/commentsExtended.xml": '<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:commentEx w15:paraId="0B000003" w15:paraIdParent="0A000002"/></w15:commentsEx>',
		});
		const result = await writeWordReplies(bytes, { editor: ED, author: AUTHOR, date: new Date(),
			replyFor: placement => placement.studioReply ? "I will clarify." : null });
		expect(result.placed).toBe(1);
		const saved = await readWordDocument(result.bytes);
		expect(saved.comments.get("3")).toMatchObject({ parentId: "2", text: "I will clarify." });
		expect(all(saved.body, "commentRangeStart").some(node => attribute(node, "id") === "3")).toBe(true);
	});
	it("threads a reply under the editor's comment, a reason under an explained change, and comments on an unexplained one", async () => {
		const result = await answer((placement) => {
			if (placement.operation === "memo") return "Everyone; I'll make that clearer.";
			if (placement.commentIds.length > 0) return "Stet. The interruption is the point.";
			return "Stet. British spelling throughout.";
		});
		expect(result.placed).toBe(3);

		const comments = all(await part(result.bytes, "word/comments.xml"), "comment");
		const mine = comments.filter((comment) => attribute(comment, "author") === AUTHOR.name);
		expect(mine.map((comment) => attribute(comment, "id"))).toEqual(["2", "3", "4"]);
		expect(mine.every((comment) => attribute(comment, "initials") === "ET" && attribute(comment, "date") === "2026-11-02T18:00:00Z")).toBe(true);

		// Two of the three are replies, threaded to the editor's comments.
		const threads = all(await part(result.bytes, "word/commentsExtended.xml"), "commentEx");
		expect(threads.map((entry) => attribute(entry, "paraIdParent")).filter(Boolean).sort()).toEqual(["0A000001", "0A000002"]);

		// Each new comment is anchored and referenced in the text.
		const body = await part(result.bytes, "word/document.xml");
		for (const id of ["2", "3", "4"]) {
			expect(all(body, "commentReference").some((element) => attribute(element, "id") === id)).toBe(true);
			expect(all(body, "commentRangeStart").some((element) => attribute(element, "id") === id)).toBe(true);
		}
	});

	it("adds the parts a file without threaded comments needs", async () => {
		const result = await answer((placement) => placement.operation === "memo" ? "Everyone." : null);
		const types = await part(result.bytes, "[Content_Types].xml");
		expect(all(types, "Override").some((element) => attribute(element, "PartName") === "/word/commentsExtended.xml")).toBe(true);
		const rels = await part(result.bytes, "word/_rels/document.xml.rels");
		expect(all(rels, "Relationship").some((element) => attribute(element, "Target") === "commentsExtended.xml")).toBe(true);
	});

	it("leaves the editor's changes and comments reading exactly as they did", async () => {
		const result = await answer(() => "Stet.");
		const before = convertWordTrackedChanges(await readWordDocument(SOURCE), { author: ED, reviewerType: "copy-editor" });
		const after = convertWordTrackedChanges(await readWordDocument(result.bytes), { author: ED, reviewerType: "copy-editor" });
		expect(after.text).toBe(before.text);
	});

	it("writes nothing new when there is nothing to say", async () => {
		const result = await answer(() => null);
		expect(result.placed).toBe(0);
		expect(all(await part(result.bytes, "word/comments.xml"), "comment")).toHaveLength(2);
	});

	it("keeps text that needs escaping", async () => {
		const result = await answer((placement) => placement.operation === "memo" ? "Me & <you>, \"both\"." : null);
		const comments = all(await part(result.bytes, "word/comments.xml"), "t").map((element) => element.children.join(""));
		expect(comments).toContain("Me & <you>, \"both\".");
	});

	it("drops control characters XML forbids, so Word can still open the file", async () => {
		const result = await writeWordReplies(SOURCE, {
			editor: ED,
			author: { name: "Eric\u0001 Taylor", initials: "ET" },
			date: new Date("2026-11-02T18:00:00Z"),
			replyFor: (placement) => placement.operation === "memo" ? "Pasted from Word\u000Bwith a line break." : null,
		});
		const data = (await readZipEntries(result.bytes, ["word/comments.xml"])).get("word/comments.xml");
		const xml = new TextDecoder().decode(data);
		expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
		const comments = all(parseXml(xml), "t").map((element) => element.children.join(""));
		expect(comments).toContain("Pasted from Wordwith a line break.");
	});
});

describe("initialsOf", () => {
	it("takes the first letter of each word", () => {
		expect(initialsOf("Eric Rhys Taylor")).toBe("ERT");
		expect(initialsOf("  morgan  ")).toBe("M");
	});
});

it("replies to only the selected comment after importing identical comments and reloading both scenes", async () => {
	const body = ["scn_abc123", "scn_xyz456"].map((scene, i) =>
		`<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${run((i + 1) + " Letter " + scene)}</w:p>` +
		`<w:p><w:commentRangeStart w:id="${i}"/>${run("The door was open.")}<w:commentRangeEnd w:id="${i}"/>${reference(String(i))}</w:p>`
	).join("");
	const comments = [0, 1].map(i =>
		`<w:comment w:id="${i}" w:author="${ED}"><w:p w14:paraId="0A00000${i + 1}">${run("Why?")}</w:p></w:comment>`
	).join("");
	const bytes = docx({
		"[Content_Types].xml": CONTENT_TYPES,
		"word/_rels/document.xml.rels": RELS,
		"word/document.xml": `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
		"word/comments.xml": `<w:comments xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${comments}</w:comments>`,
	});
	const conv = convertWordTrackedChanges(await readWordDocument(bytes), { author: ED, reviewerType: "copy-editor" });
	const notes = conv.placements.map((p, i) => ({
		path: `Book/${i}.md`, body: "The door was open.\n\n", frontmatter: { Class: "Scene", id: p.sceneId! },
	}));
	const app = createMockApp(notes);
	const parser = new SuggestionParser(new ContributorDirectory());
	const engine = new ImportEngine(app as unknown as App, parser, new MatchEngine());
	const batch = await engine.inspectBatch(conv.text);
	expect(batch.groups).toHaveLength(2);
	const older = await engine.inspectBatch(conv.text.replace(/^WordCommentId: .*\n/gm, ""));
	expect(batch.contentHash).toBe(older.contentHash);
	const originals = await Promise.all(notes.map(n => app.vault.read(app.vault.getAbstractFileByPath(n.path)!)));
	const imported = await engine.importBatch(batch);
	// Both groups claim the first scene, but the second was redirected.
	const redirected = imported.map(group => ({ ...group, sceneId: notes[0]!.frontmatter.id }));
	const links = readMemoLinks(JSON.parse(JSON.stringify(wordMemoLinks(redirected,
		path => notes.find(note => note.path === path)?.frontmatter.id))));
	expect(links?.map(link => link.sceneId)).toEqual(notes.map(note => note.frontmatter.id));
	const scenes = await Promise.all(notes.map(async (n, index) => {
		const persisted = await app.vault.read(app.vault.getAbstractFileByPath(n.path)!);
		expect(removeImportedReviewBlocks(persisted, batch.batchId).text).toBe(originals[index]);
		expect(persisted).not.toContain("WordCommentId:");
		const { memos: parsed, suggestions } = parser.parse(persisted);
		const memos = linkWordMemos(parsed, n.path, n.frontmatter.id, () => links);
		expect(memos).toHaveLength(1);
		expect(linkWordMemos(parsed, n.path, "changed-id", () => links)).toEqual(memos);
		expect(linkWordMemos(parsed, n.path, undefined, () => links)).toEqual(memos);
		return { notePath: n.path, title: n.path, sceneId: n.frontmatter.id, suggestions, memos };
	}));
	const keys = scenes.map(s => editorReplyKey(s.notePath, batch.batchId, s.memos[0]!));
	expect(new Set(keys).size).toBe(2);
	const answers = wordAnswers({ batchId: batch.batchId, scenes, replies: { [keys[0]!]: "Only for the first scene." } });
	const options = { editor: ED, author: AUTHOR, date: new Date(), expectedDigest: await wordDigest(bytes) };
	const result = await writeWordReplies(bytes, { ...options, replyFor: answers.answerFor });
	const saved = await readWordDocument(result.bytes);
	expect(answers.expected).toBe(1);
	expect(result.placed).toBe(1);
	expect([...saved.comments.values()].filter(c => c.parentId).map(c => [c.parentId, c.text])).toEqual([["0", "Only for the first scene."]]);

	// Never export a reply the author can no longer see in the dialog.
	const afterCleanup = { batchId: batch.batchId, scenes: scenes.slice(1),
		replies: { [keys[0]!]: "First", [keys[1]!]: "Second" } };
	const unverified = wordAnswers(afterCleanup);
	expect(unverified.expected).toBe(2);
	const savedPartial = await writeWordReplies(bytes, { ...options, replyFor: unverified.answerFor });
	expect(savedPartial.placed).toBe(1);
	const doc = await readWordDocument(savedPartial.bytes);
	expect([...doc.comments.values()].filter(c => c.parentId).map(c => [c.parentId, c.text])).toEqual([["1", "Second"]]);

	const first = scenes[0]!;
	const base = first.memos[0]!;
	const commentsIn = (texts: string[], original: boolean) => texts.map((body, index) =>
		({ ...base, body, source: { ...base.source, wordCommentId: original ? String(index) : undefined } }));
	const linksFor = (texts: string[]) => wordMemoLinks([{ ...imported[0]!, filePath: first.notePath, memos: commentsIn(texts, true) }]);
	const rematch = (before: string[], after: string[]) => linkWordMemos(commentsIn(after, false), first.notePath, undefined, () => linksFor(before));
	const remaining = rematch(["A", "B", "C"], ["C", "A"]);
	expect(remaining.map(m => m.source.wordCommentId)).toEqual(["2", "0"]);
	expect(rematch(["A", "A", "B"], ["A", "B"]).map(m => m.source.wordCommentId)).toEqual([undefined, "2"]);
	const partial = wordAnswers({ batchId: batch.batchId, scenes: [{ ...first, memos: remaining }],
		replies: { [keys[0]!]: "A", [keys[1]!]: "B" } });
	expect(partial).toMatchObject({ unlinked: 1, expected: 2 });

	const edited = { ...base, source: { ...base.source, wordCommentId: undefined }, body: "Edited question" };
	const changed = wordAnswers({ batchId: batch.batchId, scenes: [{ ...first, memos: [edited] }],
		replies: { [keys[0]!]: "Hidden", [editorReplyKey(first.notePath, batch.batchId, edited)]: "Visible" } });
	expect(changed.unlinked).toBe(1);
	expect((await writeWordReplies(bytes, { ...options, replyFor: changed.answerFor })).placed).toBe(0);

	for (const body of ["Issues: pacing drags", '"Keep the quotation marks."']) {
		const labeled = await engine.inspectBatch(conv.text.replace(/^Body: .*$/gm, "Body: " + body));
		const before = await Promise.all(notes.map(n => app.vault.read(app.vault.getAbstractFileByPath(n.path)!)));
		const grouped = await engine.importBatch(labeled);
		for (const [index, n] of notes.entries()) {
			const text = await app.vault.read(app.vault.getAbstractFileByPath(n.path)!);
			const literal = parser.parse(text).memos.filter(m => m.source.batchId === labeled.batchId);
			expect(linkWordMemos(literal, n.path, n.frontmatter.id, () => wordMemoLinks(grouped))[0])
				.toMatchObject({ body, source: { wordCommentId: String(index) } });
			expect(removeImportedReviewBlocks(text, labeled.batchId).text).toBe(before[index]);
		}
	}

	const legacy = scenes.map(scene => ({
		...scene, memos: scene.memos.map(m => ({ ...m, source: { ...m.source, wordCommentId: undefined } })),
	}));
	const key = editorReplyKey(legacy[0]!.notePath, batch.batchId, legacy[0]!.memos[0]!);
	const old = wordAnswers({ batchId: batch.batchId, scenes: legacy, replies: { [key]: "Ambiguous" } });
	await expect(writeWordReplies(bytes, { ...options, replyFor: old.answerFor })).rejects.toThrow(/Several Word comments/);
});

it("refuses a different document at the saved path", async () => {
	const expectedDigest = await wordDigest(SOURCE);
	await expect(writeWordReplies(new Uint8Array([1, 2]), {
		editor: ED, author: AUTHOR, date: new Date(), expectedDigest, replyFor: () => null,
	})).rejects.toThrow(/file has changed/);
});
