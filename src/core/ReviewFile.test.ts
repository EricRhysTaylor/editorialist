import { describe, expect, it, vi } from "vitest";
import { createReviewBlock } from "./ReviewBlockFormat";
import { buildReviewFile, reviewProse, type ReviewSource } from "./ReviewFile";
import { buildReviewTemplate } from "./ReviewTemplate";

const chapter: ReviewSource = { title: "2 Arrival", path: "Novel/2 Arrival.md", sceneId: "scn_second", note: "2 Arrival" };
const note: ReviewSource = { title: "Return", path: "Novel/Return.md", note: "Novel/Return" };
const text = [
	"---", "Synopsis: Private", "ID: scn_second", "---", "First sentence.",
	"%%Private notes", "on two lines%%", "Second sentence.", "<!-- private -->", "![[Planning]]",
	"\x60\x60\x60editorialist-review", "ImportedBy: Editorialist", "Reviewer: Pat", "Private feedback", "\x60\x60\x60",
].join("\r\n");

describe("Review file", () => {
	it("writes only prose and exact routing fields in manuscript order", async () => {
		const file = await buildReviewFile("A/B", [chapter, note], async s => s === note ? "Final words." : text);
		expect(file.name).toBe("A-B — Review.md");
		expect(file.content).toBe("## 2 Arrival\n\nSceneId: scn_second\n\nFirst sentence.\n\nSecond sentence.\n\n## Return\n\nNote: Novel/Return\n\nFinal words.\n");
		expect(file.words).toBe(6);
		expect(file.omittedBlocks).toBe(0);
		const prompt = buildReviewTemplate(undefined, file.context);
		expect(prompt).toContain("- scn_second — 2 Arrival");
		expect(prompt).toContain("- Novel/Return");
		expect(prompt).not.toContain("Active scene id:");
		expect(prompt).not.toContain("First sentence.");
	});

	it("exports just the passage and refuses selections inside private sections", async () => {
		const file = await buildReviewFile("Novel", [chapter], async () => text, "Second sentence.");
		expect(file.content).toBe("## 2 Arrival\n\nSceneId: scn_second\n\nSecond sentence.\n");
		expect(file.context.activeSceneId).toBe("scn_second");
		for (const selected of ["Private", "on two lines", "Private feedback"]) {
			await expect(buildReviewFile("Novel", [chapter], async () => text, selected)).rejects.toThrow();
		}
	});

	it("never falls back to a larger scope on empty or incomplete input", async () => {
		await expect(buildReviewFile("Novel", [chapter, chapter], async () => text)).rejects.toThrow("share an ID");
		await expect(buildReviewFile("Novel", [], async () => text)).rejects.toThrow();
		await expect(buildReviewFile("Novel", [chapter, note], async () => text, "First")).rejects.toThrow();
		await expect(buildReviewFile("Novel", [chapter], async () => "%%notes%%")).rejects.toThrow();
		expect(() => reviewProse("---\nSynopsis: broken")).toThrow();
		expect(() => reviewProse("Scene\n\x60\x60\x60editorialist-review\nPrivate")).toThrow();
	});
});

it.each(["---\nLetter.\n---\nEnding.", "---\nLetter."])("keeps section breaks in a selection", async passage => {
	const file = await buildReviewFile("Novel", [chapter], async () => "Opening.\n" + passage, passage);
	expect(file.content).toContain(passage);
});

it.each(["---\nprivate", "Opening.\n~~~\nLetter.", "100%% sure.\nEnding.", "Start <!-- unfinished"])("names the problem scene and refuses silent truncation", async broken => {
	await expect(buildReviewFile("Novel", [chapter, note], async s => s === chapter ? text : broken)).rejects.toThrow("Return");
});

it("counts omitted fences across scenes without exporting private blocks", async () => {
	const file = await buildReviewFile("Novel", [chapter, note], async s => s === chapter ? text : "Start\n~~~\nLetter\n~~~\nEnd");
	expect(file.content).not.toContain("Letter");
	expect(file.omittedBlocks).toBe(1);
});

it.each([["\x60\x60\x60\x60", "\x60\x60\x60\x60\x60"], ["~~~", "~~~~~"]])("removes a fence whose closing line is longer than its opener (%s)", async (open, close) => {
	const file = await buildReviewFile("Novel", [chapter], async () => ["Opening.", open + "text", "Letter", close, "Ending."].join("\n"));
	expect(file.omittedBlocks).toBe(1);
	expect(file.content).toContain("Ending.");
	expect(file.content).not.toContain("Letter");
});

it("does not close a backtick fence with tildes", async () => {
	await expect(buildReviewFile("Novel", [chapter], async () => ["Opening.", "\x60\x60\x60", "Letter", "~~~~", "Ending."].join("\n"))).rejects.toThrow();
});

const ticks = "\x60\x60\x60";
it.each([
	["a line indented like code does not close a fence", [ticks, "Letter", "    " + ticks, "Letter", "    " + ticks, "Letter", ticks]],
	["nor does a longer one", [ticks, "Letter", "    " + ticks + "\x60", "Letter", "    " + ticks + "\x60", "Letter", ticks]],
	["nor does one indented by a tab", [ticks, "Letter", "\t" + ticks, "Letter", ticks]],
	["a closing fence can be indented by three spaces", ["  " + ticks, "Letter", "   " + ticks + "\x60 \t"]],
	["a closing fence has nothing after it", [ticks, "Letter", ticks + " text", "Letter", ticks]],
	["a fence is measured from its list item", ["1.  Item", "", "    " + ticks, "    Letter", "        " + ticks, "    Letter", "    " + ticks]],
	["a fence in a list can close three spaces deeper", ["- Item", "  " + ticks, "  Letter", "     " + ticks]],
	["a fence in a list can be indented by a tab", ["- Item", "\t" + ticks, "\tLetter", "\t" + ticks]],
	["a comment inside a fence stays code", ["~~~", "~~~~ <!-- sample -->", "Letter", "~~~txt", "~~~"]],
	["an unfinished comment inside a fence stays code", [ticks, "Letter %% <!--", ticks]],
])("follows Markdown's fence rules: %s", async (_rule, lines) => {
	const file = await buildReviewFile("Novel", [chapter], async () => ["Opening.", ...lines, "Ending."].join("\n"));
	expect(file.content).toMatch(/Opening\.\n[^]*\nEnding\.\n/);
	expect(file.content).not.toContain("Letter");
	expect(file.omittedBlocks).toBe(1);
});

it.each([
	["a shorter fence does not close a longer one", ["\x60" + ticks, "Letter", ticks, "Letter", ticks, "Letter", ticks]],
	["a fence closed only by an indented line is unfinished", [ticks, "Letter", "    " + ticks]],
	["a line with backticks after the fence opens nothing", [ticks + "a" + ticks, "Prose", "\x60" + ticks, "Letter", ticks + "b" + ticks, "Letter", "\x60" + ticks]],
	["an indented fence belongs to no list", ["    " + ticks, "Prose", ticks, "Letter", ticks, "    " + ticks]],
	["a fence in a list never closes", ["- Item", "  " + ticks, "  Letter", "Letter", "  " + ticks]],
	["a fence may or may not belong to a list", ["- Item", "more text", "  " + ticks, "  Letter", "     " + ticks]],
	["a number may or may not start a list", ["1986. A year", "      " + ticks, "      Letter", "      " + ticks]],
	["a fence in a quote never closes", ["> " + ticks, "> Letter", "", ticks, "Letter", ticks]],
	["a fence in a quote is closed outside it", ["> " + ticks, "> Letter", ticks, "Letter", ticks]],
	["a line without its quote mark comes before a fence in the quote", ["> - Item", "more", ">   ~~~", ">   Letter", ">     ~~~", ">   Prose", ">   ~~~"]],
	["a quote with a fence starts inside raw HTML", ["<pre>", "> - Item </pre>", ">   ~~~", ">   Letter", ">     ~~~", ">   Prose", ">   ~~~"]],
	["a quote with a fence starts inside a comment", ["Prose <!-- a", "> - b -->", ">   ~~~", ">   Letter", ">     ~~~", ">   Prose", ">   ~~~"]],
	["a quote with a fence sits in a list", ["- > " + ticks, "  > Letter", "  > " + ticks]],
	["a fence starts on a list marker's line", ["- " + ticks, "  Letter", "  " + ticks, "- " + ticks, "  Letter", "  " + ticks]],
	["a fence sits inside other markup", ["<div>", ticks, "", ticks, "Letter", ticks, "</div>"]],
	["a comment begun mid-line runs over a fence", ["Prose <!-- note", ticks, "Letter -->", ticks, "Letter", ticks]],
])("asks the author to check the scene when %s", async (_rule, lines) => {
	await expect(buildReviewFile("Novel", [chapter], async () => ["Opening.", ...lines, "Ending."].join("\n"))).rejects.toThrow("code fence");
});

it.each([
	["a list marker inside raw HTML starts no list", ["<pre>", "- item </pre>", "", "  ~~~", "    ~~~~", "  Letter", "  ~~~~", "  ~~~~", "  ~~~", "  ~~~~"], 2],
	["nor does one inside an HTML block", ["<div>", "- item", "</div>", "", "  ~~~", "    ~~~", "  Letter", "  ~~~"], 1],
	["nor one after a blank line in raw HTML", ["<pre>", "", "- item", "</pre>", "  ~~~", "    ~~~", "  Letter", "  ~~~"], 1],
	["an HTML block ends with its list item", ["- <div>", "~~~", "Letter", "~~~"], 1],
	["doubt about a tag in a comment ends at the blank line", ["Prose <!-- a", "<br>", "b -->", "", "More prose.", "", ticks, "Letter", ticks], 1],
	["doubt about raw HTML in a comment ends with its closing tag", ["Prose <!-- a", "<pre>", "</pre>", "b -->", "", ticks, "Letter", ticks], 1],
	["a list in a comment does not hold a fence outside it", ["<div> <!-- a", "", "- b -->", "", ticks, "Letter", ticks], 1],
	["a comment in raw HTML leaves the block open", ["<pre> <!-- a", "b -->", "- item </pre>", "  ~~~", "    ~~~", "  Letter", "  ~~~"], 1],
])("reads HTML as Markdown does: %s", async (_rule, lines, fences) => {
	const file = await buildReviewFile("Novel", [chapter], async () => ["Opening.", "", ...lines, "Ending."].join("\n"));
	expect(file.content).toMatch(/Opening\.\n[^]*Ending\.\n/);
	expect(file.content).not.toContain("Letter");
	expect(file.omittedBlocks).toBe(fences);
});

it.each([
	["<em>Opening.</em>"], ["<em>Opening</em> line."], ["<span class=\"a\">Opening.</span>"], ["<https://example.com>"], ["Opening.\n<br>"], ["- Opening.\n  <em>"],
])("exports a scene with inline HTML straight before a fence (%s)", async line => {
	const file = await buildReviewFile("Novel", [chapter], async () => [line, ticks, "Letter", ticks, "Ending."].join("\n"));
	expect(file.content).toContain(line + "\n");
	expect(file.content).toContain("Ending.");
	expect(file.content).not.toContain("Letter");
	expect(file.omittedBlocks).toBe(1);
});

it.each([
	["a tag alone on its line opens a block", ["<br>", ticks, "Letter", ticks]],
	["a tag comes straight after a list item, where Markdown programs differ", ["- Item", "<em>", ticks, "Letter", ticks]],
	["a tag may or may not open a block", ["# Title", "<em>", ticks, "Letter", ticks]],
	["a comment begun mid-line holds an HTML line", ["Prose <!-- a", "</div>", "b -->", ticks, "", ticks, "Letter", ticks]],
	["a comment hides where an HTML block ends", ["<div> <!-- a", "", "- b -->", "", "  " + ticks, "  Letter", "  " + ticks]],
	["a comment may leave raw HTML open", ["Prose <!-- a", "<pre>", "b -->", "", ticks, "</pre>", ticks, "Letter", ticks]],
])("asks the author to check the scene when %s before a fence", async (_rule, lines) => {
	await expect(buildReviewFile("Novel", [chapter], async () => ["Opening.", "", ...lines, "Ending."].join("\n"))).rejects.toThrow("code fence");
});

it.each([
	["a quoted letter", ["> Dear June,", "> " + ticks, "> Letter", "> " + ticks, "> Yours"], "> Dear June,\n>\n> Yours"],
	["a callout", ["> [!note] Dear June,", ">" + ticks + "text", ">Letter", ">" + ticks + "\x60", ">Yours"], "> [!note] Dear June,\n>\n>Yours"],
	["a quote in a quote", ["> Dear June,", "> > " + ticks, "> > Letter", "> > " + ticks, "> > Yours"], "> Dear June,\n> >\n> > Yours"],
	["a quote with a tab in its code", ["> Dear June,", "> " + ticks, "> \tLetter", ">\tLetter", "> " + ticks, ">\tYours"], "> Dear June,\n>\n>\tYours"],
	["a quote whose fence closes after a tab", ["> Dear June,", "> " + ticks, "> Letter", "> \t" + ticks, "> Yours"], "> Dear June,\n>\n> Yours"],
	["a list in a quote", ["> - Dear June,", ">   " + ticks, ">   Letter", ">   " + ticks, ">", "> Yours"], "> - Dear June,\n>\n>\n> Yours"],
])("removes a fence in %s and keeps the rest of the quote", async (_place, lines, kept) => {
	const file = await buildReviewFile("Novel", [chapter], async () => ["Opening.", "", ...lines, "", ticks, "Letter", ticks, "Ending."].join("\n"));
	expect(file.content).toContain("Opening.\n\n" + kept + "\n\n");
	expect(file.content).toContain("Ending.");
	expect(file.content).not.toContain("Letter");
	expect(file.omittedBlocks).toBe(2);
});

it.each([
	["> Dear June,\n> \n> More."], [">Yours"], [">> Aside"], ["  > Spaced"],
])("reviews a passage selected from a quote that holds a fence (%s)", async (selection) => {
	const raw = ["> Dear June,", "> ", "> More.", "> " + ticks, "> Letter", "> " + ticks, ">Yours", ">", ">> Aside", "", "  > Spaced", "> " + ticks, "> Letter", "> " + ticks].join("\n");
	const file = await buildReviewFile("Novel", [chapter], async () => raw, selection);
	expect(file.content).toContain(selection.trim());
	expect(file.content).not.toContain("Letter");
});

it("looks for the next comment once, not again on every line", () => {
	const exec = vi.spyOn(RegExp.prototype, "exec");
	const searches = (lines: number) => {
		exec.mockClear();
		reviewProse("Prose.\n".repeat(lines) + "%%note%%");
		return exec.mock.contexts.filter(pattern => (pattern as RegExp).source === "%%|<!--").length;
	};
	try { expect(searches(400)).toBe(searches(4)); } finally { exec.mockRestore(); }
});

it("keeps the paragraphs between fences in a list", async () => {
	const part = (n: number) => ["- Item", "  " + ticks, "  Letter", "    " + ticks, "", "Prose " + n + "."];
	const lines = [...[1, 2, 3, 4].flatMap(part), ticks + "text", "Letter", ticks];
	const file = await buildReviewFile("Novel", [chapter], async () => lines.join("\n"));
	for (const n of [1, 2, 3, 4]) expect(file.content).toContain("Prose " + n + ".");
	expect(file.content).not.toContain("Letter");
	expect(file.omittedBlocks).toBe(5);
});

it("pairs two fences of different lengths within one list item", async () => {
	const lines = ["- item", "", "  ~~~", "  first", "    ~~~", "  public", "  ~~~~", "  Letter", "  ~~~", "  more", "  ~~~~"];
	const file = await buildReviewFile("Novel", [chapter], async () => lines.join("\n"));
	expect(file.content).toContain("public");
	expect(file.content).not.toMatch(/first|Letter|more/);
});

it.each([["%%", "%%"], ["<!--", "-->"]])("removes a comment with a lone fence line in it and reads on normally (%s)", async (open, close) => {
	const lines = ["Opening.", open, ticks, "Letter", close, "Prose.", ticks, "Letter", ticks, "Ending."];
	const file = await buildReviewFile("Novel", [chapter], async () => lines.join("\n"));
	expect(file.content).toContain("Opening.\n\nProse.\n\nEnding.");
	expect(file.content).not.toContain("Letter");
	expect(file.omittedBlocks).toBe(1);
});

it("exports scene breaks, lists and comments around a fence as before", async () => {
	const lines = ["Opening.", "", "* * *", "", "- One %%note%%", "- Two", "", "1986. That was the year.", "", ticks, "Letter", ticks, "", "Prose <!-- a", "b --> goes on.", "---", "Ending."];
	const file = await buildReviewFile("Novel", [chapter], async () => lines.join("\n"));
	expect(file.content).toContain("Opening.\n\n* * *\n\n- One \n- Two\n\n1986. That was the year.\n\nProse  goes on.\n---\nEnding.\n");
});

it("counts an author's fence once among multiple generated review blocks", async () => {
	const review = createReviewBlock("Reviewer: June\nReviewerType: author\n\n=== CUT ===\nTarget: Passage\nWhy: Private");
	const raw = [review.replace("editorialist-review", ""), "Opening.", "\x60\x60\x60text", "Letter", "\x60\x60\x60", review, "Ending."].join("\n");
	const file = await buildReviewFile("Novel", [chapter], async () => raw);
	expect(file.omittedBlocks).toBe(1);
	expect(file.content).toContain("Ending.");
	expect(file.content).not.toMatch(/Letter|Private/);
});
