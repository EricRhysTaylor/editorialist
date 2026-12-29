import { describe, expect, it, vi } from "vitest";
import { createReviewBlock } from "./ReviewBlockFormat";
import { buildReviewFile, reviewPassage, reviewProse, type ReviewSource } from "./ReviewFile";
import { REVIEW_SECTION_FIELDS } from "./ReviewBlockGrammar";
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

const UNSURE = "Editorialist can't tell where a private comment ends in this scene. Check its %% marks, then prepare it again.";
it.each([
	["a code span, with a fence", ["~~~", "%%", "~~~", "Use \x60%%\x60 to open.", "%%Note%%", "Use \x60%%\x60 to close."]],
	["a code span on the same line", ["Use \x60%%\x60 to open. %%Note%% Use \x60%%\x60 to close."]],
	["a code span over two lines", ["Use \x60%%", "a\x60 b %%Note%% c \x60%%\x60 d"]],
	["a code span in the comment", ["Prose %%see \x60%%\x60 Note \x60%%\x60 x%% after."]],
	["code by its indent", ["", "    code %%", "", "%%Note%%", "", "    code %%"]],
	["an escape", ["Prose \\%% x %%Note%% y \\%% z"]],
	["a formula", ["Prose $x %% y$ then %%Note%% and $x %% y$ z"]],
	["a formula on lines of its own", ["$$", "50%% x", "$$", "%%Note%%", "$$", "50%%", "$$"]],
	["a link's address", ["Prose [x](http://a.b/%%20) %%Note%% [x](http://a.b/%%20) z"]],
	["a bare address", ["Prose http://a.b/c%%20 then %%Note%% http://a.b/c%%20 z"]],
	["a link to a note", ["Prose [[No%%te]] then %%Note%% and [[No%%te]] z"]],
	["a link's text", ["Prose [50%%](x) %%Note%% [50%%](y) z"]],
	["a tag", ["Prose <i title=\"%%\">s</i> %%Note%% <i title=\"%%\">s</i> z"]],
	["an HTML block", ["<div>", "50%% a", "</div>", "", "%%Note%%", "", "<div>", "50%% a", "</div>"]],
	["emphasis", ["Prose **50%%** %%Note%% **50%%** z"]],
	["a highlight", ["Prose ==50%%== %%Note%% ==50%%== z"]],
	["a table", ["| a | b | c |", "|---|---|---|", "| 50%% | %%Note%% | 50%% |"]],
	["emphasis over two lines", ["Prose **bold", "50%%** %% Note %% **50%%** z"]],
	["a table without outer marks", ["a | b | c", "---|---|---", "50%% x | y %% Note %% z | 50%%"]],
	["a percentage", ["100%% sure. %%Note%% and 50%% off."]],
	["a percentage, with a spaced comment", ["100%% sure. %% Note %% and 50%% off."]],
	["a percentage, over two lines", ["100%% sure. %% Note %% and", "only 50%% off."]],
	["a code span with an HTML comment", ["Use \x60<!-- a --> %%b%%\x60 here."]],
	["a percentage, with a comment over two lines", ["100%% sure. %% Note", "note %% and 50%% off."]],
	["a percentage in another paragraph", ["100%% sure.", "", "%%Note%%", "", "And 50%% off."]],
	["a percentage before a comment of several lines", ["100%% sure.", "", "%%", "Note", "%%", "", "And 50%% off."]],
	["a link title", ["[//]: # (50%%)", "", "%%Note%%", "", "[//]: # (50%%)"]],
	["an HTML comment", ["Prose %% a <!-- %% Note --> c"]],
	["a percentage, with a space before its marks", ["100 %% sure. %% Note %% and 50 %% off."]],
	["a percentage with a space, over two lines", ["100 %% sure. %% Note %% and", "only 50 %% off."]],
	["a percentage with a space, in another paragraph", ["100 %% sure. %% Note %% She ran.", "", "And 50 %% off."]],
	["a percentage with a space, and two comments", ["100 %% sure. %% Note %% and %% Note %% then 50 %% off."]],
	["a percentage with a nonbreaking space", ["100\u00a0%% sure. %% Note %% and 50\u202f%% off."]],
	["a percentage with a wide space", ["100" + " ".repeat(30) + "%% sure. %% Note %% and 50" + "\u2003".repeat(30) + "%% off."]],
	["a percentage with a space written as a code", ["100&#160;%% sure. %% Note %% and 50&#xA0;%% off."]],
	["a percentage with a space written as a name", ["100&thinsp;%% sure. %% Note %% and 50&ensp;%% off."]],
	["a percentage in brackets", ["(100) %% sure. %% Note %% and (50) %% off."]],
	["a percentage in a tag", ["<b>100</b> %% sure. %% Note %% and <b>50</b> %% off."]],
	["a year, with a number at the end of a later comment", ["In 1912 %%Note%% she ran. %%see chapter 12%% The end."]],
	["a percentage in emphasis", ["**100** %% sure. %% Note %% and **50** %% off."]],
])("asks the author to check a comment when the scene also has its marks in %s", async (_place, lines) => {
	const read = async () => ["Opening.", ...lines, "Ending."].join("\n");
	await expect(buildReviewFile("Novel", [chapter], read)).rejects.toThrow(UNSURE);
	await expect(buildReviewFile("Novel", [chapter], read, "Note")).rejects.toThrow(UNSURE);
});

it.each(["She ran. %%note", "She ran. <!-- note", "%%\nnote\n\nShe ran.", "She ran. %%one%% He fell. %%two",
	"[//]: # (note\n\nShe ran (fast).", "[//]: # (note) more\nShe ran (fast).", "Use \x60<!--\x60 here. She ran. <!-- note -->",
	"She ran. <!--> He fell. <!-- note --> The end.", "She ran. <!---> He fell. <!-- note --> The end.", "<!-->\nShe ran.\n<!-- note -->",
	"She ran.\n[//]: # (He fell.)\nThe end.", "> She ran.\n[//]: # (He fell.)", "- She ran.\n  [//]: # (He fell.)", "She ran.\n[1]: #a\n[//]: # (He fell.)",
	"She ran.\n[//]: #\n\"He fell.\"", "She ran.\n2. [//]: # (He fell.)", "She ran.\n1986. He fell.\n1987. [//]: # (The end.)", "- She ran.\n  2. [//]: # (He fell.)",
	"She ran.\n    - [//]: # (He fell.)", "She ran.\n    # He fell.\n[//]: # (The end.)", "She ran.\n\n===\n[//]: # (He fell.)", "- > She ran.\n  > [//]: # (He fell.)", "She ran.\n*\n[//]: # (He fell.)", "[//]: #\n(note) more"])("says so when a comment is never closed (%s)", async raw => {
	await expect(buildReviewFile("Novel", [chapter], async () => raw)).rejects.toThrow("Close the unfinished comment before preparing this scene.");
});

it.each([
	["She ran. %%check this%% He fell. %%and this%% The end.", "She ran.  He fell.  The end."],
	["She ran. %%check https://a.b/c%% He fell.", "She ran.  He fell."],
	["She ran.%%one\n\ntwo%% He fell.", "She ran. He fell."],
	["%%\nnotes\n\n- list\n%%\nShe ran.", "She ran."],
	["The \x60key\x60 %%check \x60this\x60%% turned in the \x60lock\x60.", "The \x60key\x60  turned in the \x60lock\x60."],
	["It cost $5 %%check%% and $6 then.", "It cost $5  and $6 then."],
	["**Bold** %%a **note**%% and [a link](http://a.b) %%b%% [[Note]].", "**Bold**  and [a link](http://a.b)  [[Note]]."],
	["\tShe ran. %%note%%\n\n\tHe fell. %%note%%", "She ran. \n\n\tHe fell."],
	["- One %%a%%\n- Two %%b\nc%%\n- Three", "- One \n- Two \n- Three"],
	["She ran. <!-- 50%% --> He fell. %%note%%", "She ran.  He fell."],
	["100% sure, 50% off.", "100% sure, 50% off."],
	["She ran in 1912. %%check%% He fell. %%see chapter 12%% The end.", "She ran in 1912.  He fell.  The end."],
	["Use \x60a <!-- b --> c\x60 and \x60d\x60. She ran. %%note%%", "Use \x60a  c\x60 and \x60d\x60. She ran."],
	["She ran. %%cut | keep?%% He fell. %%and this%% The end.", "She ran.  He fell.  The end."],
	["In 1912 %% check %% she ran. %% see it %% The end.", "In 1912  she ran.  The end."],
	["In 1912 %% check %% she ran.\n\n%% draft 2 %%\n\nThe end.", "In 1912  she ran.\n\nThe end."],
	["She ran. %% draft 2 %% In 1912 %% check %% he fell.", "She ran.  In 1912  he fell."],
	["She ran. %%* a [x] b]%% He *fell*. %%and this%% The end.", "She ran.  He *fell*.  The end."],
])("still prepares ordinary comments (%s)", (raw, prose) => {
	expect(reviewProse(raw)).toBe(prose);
});

it("leaves out a comment written as a link that goes nowhere", () => {
	expect(reviewProse("Prose.\n\n[//]: # (Note)\n\n> [comment]: # \"Note\"\n\n[1]: http://a.b\n[2]: #part\n\nEnding.")).toBe("Prose.\n\n>\n\n[1]: http://a.b\n[2]: #part\n\nEnding.");
	expect(reviewProse("Prose.\n\n[//]: # (Note\nNote)\n\nEnding (soon).")).toBe("Prose.\n\nEnding (soon).");
	expect(reviewProse("Prose.\n\n[//]: #\n  \"Note\"\n\nEnding.")).toBe("Prose.\n\nEnding.");
	expect(() => reviewProse("Prose.\n\n[//]: #\n  \"Note\n\nEnding.")).toThrow("Close the unfinished comment");
	expect(reviewProse("Prose.\n\n[//]: # \"She said \"no\" here\"\n\nEnding.")).toBe("Prose.\n\nEnding.");
});

it.each(['"Go," she said, "now."', '"Go," she said.', "'Go,' she said, 'now.'", '"Go,\nnow," she said.', '"Go \\"now\\"," she said, "now."'])("keeps dialogue on the line under an empty link comment (%s)", line => {
	expect(reviewProse("She ran.\n\n[//]: #\n" + line + "\n\nEnding.")).toBe("She ran.\n\n[//]: #\n" + line + "\n\nEnding.");
	expect(reviewProse("> [//]: #\n> " + line.replace(/\n/g, "\n> "))).toBe("> [//]: #\n> " + line.replace(/\n/g, "\n> "));
});

it.each([
	["# Title\n[//]: # (Note)\nShe ran.", "# Title\n\nShe ran."],
	["Title\n===\n[//]: # (Note)\nShe ran.", "Title\n===\n\nShe ran."],
	["She ran.\n\n***\n[//]: # (Note)\nHe fell.", "She ran.\n\n***\n\nHe fell."],
	["She ran.\n> [//]: # (Note)", "She ran.\n>"],
	["- She ran.\n- [//]: # (Note)", "- She ran.\n-"],
	["1. She ran.\n2. [//]: # (Note)\n3. He fell.", "1. She ran.\n2.\n3. He fell."],
	["She ran.\n\n2. [//]: # (Note)", "She ran.\n\n2."],
	["She ran.\n1. [//]: # (Note)", "She ran.\n1."],
	["- She ran.\n\t- [//]: # (Note)", "- She ran.\n\t-"],
	["She ran.\n\n[1]: http://a.b\n[//]: # (Note)\n[//]: # (Note)\n\nHe fell.", "She ran.\n\n[1]: http://a.b\n\nHe fell."],
	["%%note%%\n[//]: # (Note)\nShe ran.", "She ran."],
	["[//]: # (Note\nNote)\n[//]: # (Note)\nShe ran.", "She ran."],
	["---\nID: x\n---\n[//]: # (Note)\nShe ran.", "She ran."],
])("leaves out a link comment that starts a block (%s)", (raw, prose) => {
	expect(reviewProse(raw)).toBe(prose);
});

it.each([
	["a line of dots does not end them", "---\nA: 1\n...\nSynopsis: Note\n---\nProse."],
	["they have only everyday names", "Prose.\n\n---\nPlace: Note\nCharacter:\n  - Note\n---\nProse."],
	["they start with a remark", "\n---\n# private\n\nSynopsis: Note\n---\nProse."],
	["they sit between paragraphs", "Prose.\n\n---\nmine: x\nPublish Stage: Note\n---\nProse."],
	["they sit below a blank line", "\n---\nSynopsis: Note\nTags:\n  - a\n---\nProse."],
])("refuses note properties when %s", (_rule, raw) => {
	expect(() => reviewProse(raw)).toThrow("note properties");
});

it("reads unfinished properties below a blank line at once", () => {
	expect(reviewProse("\n---\nTags:\n" + "  - a\n".repeat(2000) + "Prose.")).toContain("Prose.");
});

it.each([
	"Date: 4 June 1912\nDear Tom, I am well.", "Place: Boston\n\n\tShe ran.", "Dear Tom,\n\nType: a letter\n\nYours",
])("keeps a letter between two scene breaks (%s)", letter => {
	const raw = "She opened it.\n\n---\n" + letter + "\n\n---\n\nHe folded it.";
	expect(reviewProse(raw)).toBe(raw);
});

it.each(["From: Tom\nTo: Anna", "Monday: rain again."])("keeps a block between two scene breaks right after the note properties (%s)", block => {
	expect(reviewProse("---\ntitle: x\n---\n\n---\n" + block + "\n---\n\nShe ran.")).toBe("---\n" + block + "\n---\n\nShe ran.");
});

it("keeps a scene break above the first line of prose", () => {
	expect(reviewProse("\n---\nShe ran: fast.\nHe fell.\n---\nEnding.")).toBe("---\nShe ran: fast.\nHe fell.\n---\nEnding.");
});

it.each(["*Move*", "**Cut**", "_Memo_", "* Memo", "*Memory*", "*Memo* she read.", "Memo", "- Memo", "- [ ] Memo", "[[Memo]]", "# Query", "# Memory", "# The Memo", "## Expand", "[Edit]", "--- Query ---"])("keeps the whole scene after a line that reads like a review header (%s)", async line => {
	const raw = ["Opening.", "", line, "She ran: fast.", "", "The door slammed behind her."].join("\n");
	const file = await buildReviewFile("Novel", [chapter], async () => raw);
	expect(file.content).toContain(raw);
});

it.each(["Before she left: nothing.", "He asked why, and after that: nothing.", "And one more scene: the house.", "“Why?” he asked her: “now?”"])("keeps a scene where a line like a review header comes before a line that only holds a field's name (%s)", line => {
	for (const header of ["*Move.*", "# Cut"]) {
		const raw = "Opening.\n\n" + header + "\n\nShe ran.\n\n" + line;
		expect(reviewProse(raw)).toBe(raw);
	}
});

it.each([
	["marks its sections", ["=== MEMO ===", "Note"]],
	["has only a memo's heading", ["# Memo", "Note"]],
	["has a memo's heading at any level", ["###### memo", "", "Note"]],
	["has marks on a memo's heading", ["## **Memo:** ##", "Note"]],
	["has a memo's heading in a quote", ["> ## Memo", "> Note"]],
	["has a memo's heading in dashes", ["--- MEMO ---", "Note"]],
	["has a memo's title in one star", ["*Memo*", "Note"]],
	["has a memo's title in two stars", ["**MEMO**", "", "Note"]],
	["has a memo's title in three stars", ["***memo***", "Note"]],
	["has a memo's title with stars only before it", ["**MEMO", "Note"]],
	["has a memo's title with other marks after it", ["- ***Memo ##", "Note"]],
	["has a memo's title in spaced stars", ["* Memo *", "Note"]],
	["has a memo's title with a colon", ["- **Memo:**", "Note"]],
	["has a memo's title in stars in a quote", ["> **Memo**", "> Note"]],
	["has a memo's heading in brackets", ["[Memo]", "Note"]],
	["has fields under a plain header", ["## Edit", "", "Original: Note"]],
	["names its reviewer first", ["Reviewer: June", "", "# Memo", "Note"]],
	["has a divider under its reviewer", ["Reviewer: June", "---", "## Memo", "Note"]],
	["has a divider over its fields", ["## Edit", "---", "Original: Note", "Revised: Note"]],
	["has more details under its reviewer", ["Reviewer: June", "SceneId: x", "# Memo", "Note"]],
	["has text over its fields", ["## Edit", "Note", "Original: Note"]],
	["has text over its question", ["## Query", "Note", "Question: Note", "Answer: Note"]],
	["has text over its strengths", ["## Memo", "Note", "Strengths: Note"]],
	["names its reviewer under a header", ["## Memo", "Reviewer: June", "Note"]],
	["has marks on its fields", ["## Edit", "", "**Original:** Note", "- **Revised**: Note"]],
	["has a tag on its fields", ["## Edit", "<b>Original:</b> Note"]],
	["closes a tag before its colon", ["## Edit", "<b>Why</b>: Note"]],
	["has brackets on its fields", ["## Edit", "[Original]: Note"]],
	["has a remark after its field", ["## Edit", "**Original** (line 4): Note", "Revised [short]: Note"]],
	["numbers its fields", ["## Edit", "Original 1: Note"]],
	["has a line number after its fields", ["## Edit", "Original, line 4: Note", "Revised, line 4: Note"]],
	["has a remark after a dash", ["## Edit", "Original — draft: Note", "Revised — draft: Note"]],
	["has two remarks after its field", ["## Edit", "Original (line 4) [short]: Note"]],
	["has a time after its field", ["## Edit", "Original 4:12: Note"]],
	["has something before its field", ["## Edit", "Line 4 — Original: Note"]],
	["has only a reason, with a remark", ["## Cut", "Why, line 4: Note"]],
	["has a label before its reason", ["## Cut", "Line 4 — Why: Note"]],
	["has only a place, with a remark", ["## Move", "(a) Before — draft: Note"]],
	["has its fields in a numbered list", ["## Edit", "1. Original: Note"]],
	["has its fields in tasks", ["## Edit", "- [x] Original: Note"]],
	["names its batch after another field", ["Scene · BatchId: Note"]],
	["names two fields at once", ["## Query", "Question/Answer: Note"]],
	["has text over a memo's body", ["## Memo", "Note", "Body: Note"]],
	["has text over its notes", ["## Memo", "Note", "Notes: Note"]],
	["has text under its reviewer", ["Reviewer: June", "Note", "## Memo", "Note"]],
])("refuses a scene with an unfenced review that %s, never dropping the prose after it", async (_kind, lines) => {
	await expect(buildReviewFile("Novel", [chapter], async () => ["Opening.", "", ...lines, "", "Ending."].join("\n"))).rejects.toThrow("review block");
});

it("counts a fence that holds a line like a review header", async () => {
	const file = await buildReviewFile("Novel", [chapter], async () => ["Opening.", ticks, "# Memo", "Letter", ticks].join("\n"));
	expect(file.omittedBlocks).toBe(1);
});

it.each([
	["an HTML comment", ["A letter <!-- personal", "not for AI -->", "", " ~~~", "Letter", " ~~~"]],
	["an Obsidian comment", ["A letter %%personal", "", "not for AI%%", "", "  " + ticks, "Letter".padStart(8), "  " + ticks]],
	["a comment inside its list item", ["- Item %%personal", "  not for AI%%", "", "  ~~~", "  Letter", "  ~~~"]],
	["a comment inside an HTML block", ["<div> <!-- a", "", "b -->", "", " ~~~", " Letter", " ~~~"]],
])("removes an indented fence after %s of several lines", async (_kind, lines) => {
	const file = await buildReviewFile("Novel", [chapter], async () => ["Opening.", "", ...lines, "Ending."].join("\n"));
	expect(file.content).toMatch(/Opening\.\n[^]*Ending\.\n/);
	expect(file.content).not.toMatch(/Letter|personal/);
	expect(file.omittedBlocks).toBe(1);
});

it("still asks about a fence that a comment may have moved out of its list item", async () => {
	const lines = ["- Item %%a", "", "b%%", "", "  ~~~", "    ~~~", "  Letter", "  ~~~"];
	await expect(buildReviewFile("Novel", [chapter], async () => lines.join("\n"))).rejects.toThrow("code fence");
});

// The same line in every way an editor or an author could write it. PRIVATE must never be in the output, KEPT must never go missing from it.
describe("variants", () => {
	const outcome = (raw: string): string => {
		try { return reviewProse(raw); } catch (error) { return (error as Error).message; }
	};
	const UNFENCED = /review block/;
	const names = ["Why", "Notes", "Before", "Original"];
	const separators = [" · ", " • ", " — ", " - ", " | ", " / ", "/", " > ", " → ", ": ", "; ", ". ", " & ", " + ", " ~ ", " … ", ", ", " "];
	const remarks = ["", " (line 4)", " [short]", " {short}", ", line 4", ", at 4:12", " (line 4:12)", " [4:12]", " — 4:12", " 4:12", " at 4:12", " line 4", " 4", ", 4:12-4:20", " (line 4) [4:12]", " · draft"];
	const lineStarts = ["", "- ", "1. ", "> ", "> - ", "- > ", "- [ ] ", "2) "];
	const marked = [(name: string) => name, (name: string) => `**${name}**`, (name: string) => `_${name}_`, (name: string) => `<b>${name}</b>`];

	it.each(names.flatMap((name) => separators.map((mark) => [`Editor${mark}${name}: PRIVATE`])))("stops at a review's field after a label (%s)", (line) => {
		expect(outcome(`Opening.\n\n## Cut\n${line}\n\nEnding.`)).toMatch(UNFENCED);
	});
	it.each(names.flatMap((name) => remarks.flatMap((remark) => lineStarts.map((start) => [`${start}${name}${remark}: PRIVATE`]))))("stops at a review's field with a remark (%s)", (line) => {
		expect(outcome(`Opening.\n\n## Move\n${line}\n\nEnding.`)).toMatch(UNFENCED);
	});
	it.each(names.flatMap((name) => marked.flatMap((mark) => ["At 4:12 — ", "4:12 ", "Line 4: ", "(4:12) "].map((label) => [`${label}${mark(name)}: PRIVATE`]))))("stops at a review's field after a time or a line (%s)", (line) => {
		expect(outcome(`Opening.\n\n## Cut\n${line}\n\nEnding.`)).toMatch(UNFENCED);
	});
	it.each([
		"She left before 10:30: nobody saw.", "The clock said 10:30. Before that, nothing.", "Nobody knew why: not even Tom.",
		"He came after 10:30 and she asked him why: he did not say.", "Before she left: nothing.", "She had one scene to write: the last.",
	].flatMap((line) => ["", "> ", "- "].map((start) => [start + line])))("keeps ordinary prose under a one-word line (%s)", (line) => {
		const raw = `Opening.\n\n*Cut.*\n\n${line}\n\nEnding.`;
		expect(outcome(raw)).toBe(raw);
	});

	const signs = ["%%", " %%", "  %%", "\t%%", "&nbsp;%%", ") %%", "** %%", "+ %%"];
	const gaps: [string, string][] = [["", ""], ["", " "], [" ", ""], [" ", " "]];
	it.each(signs.flatMap((sign) => gaps.flatMap(([after, before]) => gaps.map(([open, close]) => [`About 100${sign}${after}KEPT.${before}%%${open}PRIVATE${close}%% and 50${sign} off.`]))))("stops when two percentages could pair with a comment's marks (%s)", (line) => {
		expect(outcome(line)).toBe(UNSURE);
	});
	it.each(signs.flatMap((sign) => gaps.map(([after]) => [`About 100${sign}${after}KEPT and 50${sign} off.`])))("stops when two percentages could be a comment's marks (%s)", (line) => {
		expect(outcome(line)).toBe(UNSURE);
	});
	it.each(["In 1912 %%PRIVATE%% she ran.", "In 1912 %% PRIVATE %% she ran. %%PRIVATE%% The end.", "She ran. %%PRIVATE, chapter 12%% The end.", "She ran. %% PRIVATE 2 %% In 1912 he fell.", "About 100% KEPT, %%PRIVATE%% and 50 % off."])("still leaves out a comment near a number (%s)", (line) => {
		expect(outcome(line)).toBe(line.replace(/%%[^%]*%%/g, ""));
	});

	// Obsidian shows these lines as text: a link that is a comment can't start where they stand.
	it.each([
		...["2. ", "1986) ", "7. - ", "2. > ", "2. > > ", "2) - > ", "- > ", "3. 1. "].flatMap((marks) => ["She ran.\n", "> She ran.\n> ", "- She ran.\n  "].map((before) => before + marks + "[//]: # (KEPT)")),
		...["> ", ">> ", "- ", "+ ", "1. ", "* ", "# "].flatMap((marks) => [`[//]: #\n${marks}"KEPT"`, `[//]: # (a\n${marks}KEPT)`, `[//]:\n${marks}# (KEPT)`]),
		"> [//]: #\n\"KEPT\"", "> [//]: #\n> > \"KEPT\"", "> > [//]: #\n> \"KEPT\"", "- [//]: #\n  > \"KEPT\"", "> [//]: # (a\n>> KEPT)", "[//]: # (a\n***\nKEPT)", "[//]: # (a\n---\nKEPT)",
	])("never drops a line that may not be a comment (%j)", (raw) => {
		const result = outcome(raw + "\n\nEnding.");
		if (!result.startsWith("Close the unfinished comment")) expect(result).toContain("KEPT");
	});
	it.each(["", "> ", "> > ", "- ", "> - ", "1. ", "- - "])("still leaves out a comment over two lines after %j", (marks) => {
		const next = marks.replace(/[-\d.]/g, " ");
		for (const comment of [`[//]: #\n${next}"PRIVATE"`, `[//]: # (a\n${next}PRIVATE)`]) {
			expect(outcome(`She ran.\n\n${marks}${comment}\n\nEnding.`)).toMatch(/^She ran\.\n\n(?!.*PRIVATE)[^]*Ending\.$/);
		}
	});

	// Each field's name in every way it can be typed, with its value in or after whatever marks it.
	const cases = [...REVIEW_SECTION_FIELDS].flatMap((name) => [name, name[0]!.toUpperCase() + name.slice(1), name.toUpperCase()]);
	const holders: ((name: string) => string)[] = [
		(name) => `${name}: PRIVATE`, (name) => `"${name}": PRIVATE`, (name) => `“${name}”: PRIVATE`, (name) => `‘${name}’: PRIVATE`, (name) => `“${name}:” PRIVATE`,
		(name) => `(${name}: PRIVATE)`, (name) => `[${name}: PRIVATE]`, (name) => `{${name}: PRIVATE}`, (name) => `[${name}: PRIVATE](https://a.b)`, (name) => `[${name}](https://a.b): PRIVATE`,
		(name) => `[[${name}]]: PRIVATE`, (name) => `[[Page|${name}]]: PRIVATE`, (name) => `**${name}**: PRIVATE`, (name) => `**(${name}: PRIVATE)**`, (name) => `<i>${name}</i>: PRIVATE`, (name) => `\x60${name}\x60: PRIVATE`,
		(name) => `Line 4, ${name}: PRIVATE`, (name) => `4. ${name}, 4:12: PRIVATE`, (name) => `Page 12 (${name}: PRIVATE)`, (name) => `Editor, ${name}: PRIVATE`, (name) => `(line 4) ${name}: PRIVATE`, (name) => `4:12 (${name}: PRIVATE)`,
		(name) => `Editor said: (${name}: PRIVATE)`, (name) => `Editor said: "${name}": PRIVATE`, (name) => `Editor: [${name}: PRIVATE](https://a.b)`,
	];
	it.each(holders.map((holder) => [holder("NAME"), holder] as const))("stops at every review field written as %s", (_shape, holder) => {
		for (const name of cases) expect([name, outcome(`Opening.\n\n## Cut\n${holder(name)}\n\nEnding.`)]).toEqual([name, expect.stringMatching(UNFENCED)]);
	});
	const roles = ["Editor", "editor", "Copyeditor", "Copy editor", "Line editor", "Developmental editor", "Reviewer", "Author", "Beta reader", "Proofreader", "Agent", "Publisher", "Margin", "My", "General"];
	it.each(roles.map((role) => [role]))("stops at a small-letter field after an editorial label (%s)", (role) => {
		for (const label of [`${role} notes`, `${role} note`, `The ${role} notes`, `${role}'s notes`, `${role}’s note`, `**${role} notes**`, `${role}, note`, `${role}, notes`, `${role}, before`, `${role}, why`]) {
			for (const value of ["PRIVATE", "private words"]) expect([label, outcome(`Opening.\n\n## Cut\n${label}: ${value}\n\nEnding.`)]).toEqual([label, expect.stringMatching(UNFENCED)]);
		}
	});
	it.each(["Jane's notes: PRIVATE", "Jane’s note: PRIVATE", "Jane, note: PRIVATE", "dear Jane, note: PRIVATE", "Jane, Note: private", "“Why,” line four: PRIVATE", "“Note,” the editor said: PRIVATE"])("stops at a line that may be someone's note (%s)", (line) => {
		expect(outcome(`Opening.\n\n## Cut\n${line}\n\nEnding.`)).toMatch(UNFENCED);
	});
	it.each([
		"Tom, note: it is late.", "Jane, note: private words", "Before 4:12 cut this line", "before 4:12, cut this line", "Before 10:30 the street was empty.", "After 9:15 she knew one thing: he was gone.", "Why 10:30 and not noon?", "She left, after 10:30, alone.", "At last, before 10:30, she ran.",
		"“Why?” It was 10:30.", "“Why?” at 4:12 cut this", "“Why?” he said: cut this", "“Why?” Tom asked. Cut at 4:12.", "“Note?” he said: cut this", "“After,” it is late: private",
	])("stops where a word before the first colon may be a review's field (%s)", (line) => {
		for (const start of ["", "> ", "- "]) for (const title of ["## Cut", "*Move.*"]) expect([title, outcome(`Opening.\n\n${title}\n\n${start}${line}\n\nEnding.`)]).toEqual([title, expect.stringMatching(UNFENCED)]);
	});
	it.each([
		"Editor notes on the ending", "The editor's notes for Jane", "My notes on how it ends", "Jane's thoughts and notes on the end", "Editor's second round notes on pace", "Reviewer comments on the ending", "Editorial feedback", "Beta reader feedback on the ending", "Notes on the ending", "Notes for Jane", "Note to self", "A note on the ending", "Some notes about 4:12", "Comments", "Line 4, editor notes on the end",
		"Editor on the ending", "Editor", "The reviewer, on page 4", "Editor says", "Proofreader at 4:12", "**Editor notes** on the _ending_", "Scene notes on the ending", "Private notes from June",
	])("stops at an editorial label with any words after it (%s)", (label) => {
		for (const value of ["PRIVATE", "private words"]) expect(outcome(`Opening.\n\n## Cut\n${label}: ${value}\n\nEnding.`)).toMatch(UNFENCED);
	});
	it.each([
		"The editor knew why: he had read it.", "Nobody left any notes: they had fled.",
		"“Why?” he asked. “It is 10:30.”", "“Why?” he asked her: “now?”", "“Why?” my mother asked: “now?”", "\"Why?\" asked Tom: \"now?\"", "The note said: come at once.", "Before long she knew: he was gone.",
	])("keeps ordinary prose with a time or a question in it (%s)", (line) => {
		const raw = `Opening.\n\n*Cut.*\n\n${line}\n\nEnding.`;
		expect(outcome(raw)).toBe(raw);
	});

	const numbers: ((number: string) => string)[] = [
		(n) => `[${n}](https://a.b)`, (n) => `[${n}](https://a.b "c")`, (n) => `[**${n}**](https://a.b)`, (n) => `[[${n}]]`, (n) => `[[Page|${n}]]`, (n) => `[${n}][ref]`, (n) => `\x60${n}\x60`, (n) => `\x60\x60${n}\x60\x60`,
		(n) => `$${n}$`, (n) => `$$${n}$$`, (n) => `$\\frac{${n}}{2}$`, (n) => `$${n}\\text{ or so}$`, (n) => `<b>${n}</b>`, (n) => `<span title="a > b">${n}</span>`, (n) => `${n}[^1]`, (n) => `${n}\\`, (n) => `[${n}](https://a.b/c_(d_(e)))`, (n) => `[${n}](<https://a.b/c d>)`, (n) => `[${n}](https://a.b "c (d (e)) f")`, (n) => `[a [${n}] b](https://a.b)`,
		(n) => [...n].map((digit) => `&#${digit.charCodeAt(0)};`).join(""), (n) => [...n].map((digit) => `&#x${digit.charCodeAt(0).toString(16)};`).join(""), (n) => `${n}&frac12;`, () => "&frac12;", (n) => `<span a=">${n}`, (n) => `==${n}==`, (n) => `~~${n}~~`,
		(n) => `${n} <!-- a -->`, (n) => `[(${n})](https://a.b)`, (n) => `${n}°`, (n) => `${n}\u200b`, (n) => `“${n}”`, (n) => `${n} /`,
	];
	it.each(numbers.map((number) => [number("100"), number] as const))("stops when percentages written as %s could pair with a comment's marks", (_shape, number) => {
		for (const other of [number, (n: string) => n]) {
			for (const [first, last] of [[number("100"), other("50")], [other("100"), number("50")]]) {
				const raw = `About ${first} %% KEPT. %% PRIVATE %% and ${last} %% off.`;
				expect([raw, outcome(raw)]).toEqual([raw, UNSURE]);
			}
		}
	});
	it.each([
		"100 %% sure. %% PRIVATE %% and 50\n%% off.", "100\n%% sure. %% PRIVATE %% and 50 %% off.", "> 100\n> %% sure. %% PRIVATE %% and 50\n> %% off.", "100  \n%% sure. %% PRIVATE %% and 50\\\n%% off.", "- 100\n  %% sure. %% PRIVATE %% and 50\n  %% off.",
	])("stops when a line break stands between a number and its percent sign (%j)", (raw) => {
		expect(outcome(raw)).toBe(UNSURE);
	});
	it.each(["^[footnote]", "^[see [a](b) and [[c]]]", "^[a [b] c]", "^[a (b", "^a", " ^note-1", "{.small}", " #tag", " (half)", " [about]", "<sup>a</sup>", " <sup><b>a</b></sup>", "<b>a</b>", "ᵃ", "†", "\\", "*^[a]*"].flatMap((mark) => [[mark, `100 %% sure. %% PRIVATE %% and 50${mark} %% off.`], [mark, `100${mark} %% sure. %% PRIVATE %% and 50 %% off.`]]))("stops when %s stands between a number and its percent sign: %s", (_mark, raw) => {
		expect(outcome(raw)).toBe(UNSURE);
	});
	it.each(["She ran in 1912\nand fell. %%PRIVATE%% The end.", "It was 1912.\n%%PRIVATE%%\nThe end 2."])("still leaves out a comment on a line after a number (%j)", (raw) => {
		expect(outcome(raw)).toBe(raw.replace(/%%[^%]*%%/g, ""));
	});
	const afterLabel = [" (line 4)", " (line four)", " [draft two]", " {short}", ", line 4", ", second pass", " — on the ending", " (a (b))", " (see [2])", " (unfinished", " #2", " / draft"];
	it.each(["Editor notes", "The editor's note", "Reviewer, notes", "My notes", "Jane's notes", "Beta reader note"].flatMap((label) => afterLabel.map((rest) => [`${label}${rest}: PRIVATE`])))("stops at an editorial label with more after it (%s)", (line) => {
		expect(outcome(`Opening.\n\n## Cut\n${line}\n\nEnding.`)).toMatch(UNFENCED);
	});

	it.each(["See [the map](https://a.b/12) %%PRIVATE%% now. %%PRIVATE%% The end.", "Use \x60x\x60 %%PRIVATE%% here.", "In 1912, %%PRIVATE%% she ran. %%see chapter 12%% The end."])("still leaves out a comment after a link, code or a pause (%s)", (line) => {
		expect(outcome(line)).toBe(line.replace(/%%[^%]*%%/g, ""));
	});

	it("reads a long scene with many comments quickly", () => {
		const started = performance.now();
		expect(outcome("She %%PRIVATE%% ran ".repeat(8000))).not.toContain("PRIVATE");
		expect(outcome(`[1]: u (${" ".repeat(20000)}x\n[//]: # (KEPT)`)).toMatch(/^Close/);
		expect(performance.now() - started).toBeLessThan(3000);
	});

	// A line that looks like a link's definition but isn't one is a paragraph, which goes on over the next line.
	it.each([
		"[1]: https://a.b extra words", "[1]: https://a.b \"title\" words", "[1]: https://a.b (title", "[1]: https://a.b \"bad\"words\"", "[1]: https://a.b 'bad'words'", "[1]: https://a.b 'didn't'", "[1]: https://a.b 'a' 'b'", "[1]: <https://a.b", "[1]: <a b>c", "[1]: a(b", "[1]: a) b", "[ ]: https://a.b", "[a\\]: https://a.b", "[^1]: https://a.b",
	])("stops at a link comment under a line that only looks like a link's definition (%s)", (line) => {
		expect(outcome(`${line}\n[//]: # (KEPT)\n\nEnding.`)).toMatch(/^Close the unfinished comment/);
	});
	it.each(["(oops(", "(oops (", "(oops\\)", "(oops (a)", "((", "\"oops", "'oops\\'"])("stops at a link comment under a link's title that is not closed (%s)", (title) => {
		expect(outcome(`[1]: url ${title}\n[//]: # (KEPT)\n\nEnding.`)).toMatch(/^Close the unfinished comment/);
	});
	it.each([
		"She ran.\n\n    > [//]: # (KEPT)", "    > [//]: # (KEPT)", "She ran.\n\n\t> [//]: # (KEPT)", "She ran.\n\n    > > [//]: # (KEPT)", "She ran.\n\n>     > [//]: # (KEPT)", "- She ran.\n\n      > [//]: # (KEPT)", "She ran.\n\n    > [//]: #\n    > \"KEPT\"",
		"She ran.\n\n    [//]: # (KEPT)", "    [//]: # (KEPT)", "She ran.\n\n\t[//]: # (KEPT)", "She ran.\n\n    - [//]: # (KEPT)", ">     [//]: # (KEPT)", "-     [//]: # (KEPT)", "# One\n    [//]: # (KEPT)", "- She ran.\n\n      [//]: # (KEPT)", "She ran.\n\n    [//]: #\n    \"KEPT\"",
	])("stops at an indented line that looks like a link comment (%j)", (raw) => {
		expect(outcome(`${raw}\n\nEnding.`)).toMatch(/^Close the unfinished comment/);
	});
	it.each(["[1]: https://a.b", "[1]: <a b>", "[1]: https://a.b \"title\"", "[1]: https://a.b 'title'", "[1]: a(b)c (title)", "[1]: https://a.b \"a \\\" b\"  "])("still leaves out a link comment under a link's definition (%s)", (line) => {
		expect(outcome(`${line}\n[//]: # (PRIVATE)\n\nEnding.`)).toBe(`${line}\n\nEnding.`);
	});
	it.each([
		"[//]: # (a) KEPT (b)", "[//]: # \"a\" KEPT \"b\"", "[//]: # 'a' KEPT 'b'", "[//]: # \"a\"KEPT\"", "> [//]: # (a\n>\n> KEPT)", "> > [//]: # (a\n> > \n> > KEPT)", "- > [//]: # (a\n  >\n  > KEPT)", "[//]: # (KEPT\\)", "[//]: # \"KEPT\\\"", "[^1]: # (KEPT)", "[a\\]: # (KEPT)", "[ ]: # (KEPT)", "[//]: a(b (KEPT)", "[//]: <a (KEPT)", "[//]: # (a) KEPT\n(b)", "[//]: #\n\"KEPT\".", "[//]: #\n'KEPT': a", "[//]: #\n\"KEPT\"(a)", "[//]: #\n\"KEPT\" a", "[//]: #\n\"KEPT,\" — ",
	])("stops at a line that is not wholly a link comment (%j)", (raw) => {
		expect(outcome(`${raw}\n\nEnding.`)).toMatch(/^Close the unfinished comment/);
	});
	it.each(["[//]: # (a (b) c)", "[//]: # (a \\) b)", "[//]: # \"She said \"no\" here\"", "[//]: # 'She didn't go'", "[comment]: <> (PRIVATE)", "[//]: https://a.b \"PRIVATE\""])("still leaves out a whole link comment (%s)", (raw) => {
		expect(outcome(`She ran.\n\n${raw}\n\nEnding.`)).toBe("She ran.\n\nEnding.");
	});
	// Between angle brackets, a link's address can hold spaces.
	it.each([
		"[//]: <draft notes.md> \"PRIVATE\"", "[//]: <draft notes.md> 'PRIVATE'", "[//]: <draft notes.md> (PRIVATE)", "[comment]: <my draft notes> (PRIVATE)", "[//]: <a \\> b> \"PRIVATE\"",
		"[//]: <draft notes.md>\n\"PRIVATE\"", "[//]: <draft notes.md> (a\nPRIVATE)", "[//]: <draft notes.md>\t\"PRIVATE\"  ",
	])("leaves out a whole link comment whose address has spaces (%j)", (raw) => {
		expect(outcome(`She ran.\n\n${raw}\n\nEnding.`)).toBe("She ran.\n\nEnding.");
	});
	// The last one's second line could be HTML to Markdown.
	it.each(["[//]: <draft notes.md> (PRIVATE", "[//]: <draft notes.md> \"PRIVATE", "[//]: <draft notes.md> \"a\" PRIVATE \"b\"", "[//]: <draft notes.md>\n\"PRIVATE\" a", "[//]:\n<draft notes.md> \"PRIVATE\""])("stops at a link comment whose address has spaces and that may not be a whole comment (%j)", (raw) => {
		expect(outcome(`She ran.\n\n${raw}\n\nEnding.`)).toMatch(/^Close the unfinished comment/);
	});
	it("keeps a link comment whose address has spaces out of the prepared file", async () => {
		const scene = { path: "Book/1.md", title: "One", note: "1" };
		const file = await buildReviewFile("Book", [scene], async () => "Opening.\n\n[//]: <draft notes.md> \"PRIVATE\"\n\nEnding.");
		expect(file.content).toBe("## One\n\nNote: 1\n\nOpening.\n\nEnding.\n");
	});

	it.each(["", " ", "\n"].flatMap((gap) => [[`She ran. ![[map.png]]${gap}%%query: Is this needed?%% He fell.`], [`She ran. %%query: Is this needed?%%${gap}![[map.png]] He fell.`], [`![[a]]![[b]]${gap}%%query: Is this needed?%%`]]))("copies a question next to an embed (%j)", (raw) => {
		expect(reviewPassage("Scene", raw, raw).text).toContain("%%query: Is this needed?%%");
	});
	it("leaves out a question inside a link comment", () => {
		const raw = "She ran.\n\n[//]: # (a %%query: PRIVATE%% b)\n\nHe fell.";
		expect(reviewPassage("Scene", raw, raw).text).not.toContain("PRIVATE");
	});
});

// Every private part, in every place an author could put it: none may reach the file, whether the scene is refused or prepared.
describe("private text", () => {
	const inline = ["%%WORD%%", "%% WORD %%", "%%a\nWORD%%", "%%\nWORD\n%%", "%%a\n\nWORD\n%%", "<!-- WORD -->", "<!-- a\nWORD -->", "%%query: WORD%%"];
	const blocks = [
		"[//]: # (WORD)", "[//]: # \"WORD\"", "[//]: #\n\"WORD\"", "[//]: # (a\nWORD)", "[//]: # (WORD", "[comment]: <> (WORD)",
		"[//]: <draft notes.md> \"WORD\"", "[//]: <draft notes.md> 'WORD'", "[//]: <draft notes.md> (WORD)", "[//]: <draft notes.md>\n\"WORD\"", "[//]: <draft notes.md> (a\nWORD)", "[//]: <draft notes.md> (WORD", "[comment]: <my draft notes> (WORD)",
		"---\nSynopsis: WORD\n---", "---\n# mine\nPlot secret: WORD\nPOV: x\n---",
		"```\nWORD\n```", "~~~\na\n\nWORD\n~~~", "```editorialist-review\n=== MEMO ===\nWORD\n```",
		"=== MEMO ===\nWORD", "# Memo\nWORD", "*Memo*\nWORD", "**MEMO**\n\nWORD", "***Memo***\na\nWORD", "**MEMO\nWORD", "### Memo ###\n\na\n\nWORD", "## Memo\nReviewer: June\nWORD", "Reviewer: June\n\n## Memo\nWORD", "## Edit\na\nOriginal: WORD", "*Cut*\n---\nTarget: WORD",
		...REVIEW_SECTION_FIELDS.map((field) => "# Query\n\na\n\n" + field + ": WORD"),
	];
	const around: [string, (text: string) => string][] = [
		["alone", (text) => text],
		["after a line", (text) => "Prose.\n" + text],
		["between lines", (text) => "Prose.\n" + text + "\nProse."],
		["between paragraphs", (text) => "Prose.\n\n" + text + "\n\nProse."],
		["below blank lines", (text) => "\n\n" + text + "\nProse."],
		["in a quote", (text) => "> Prose.\n" + text.replace(/^/gm, "> ") + "\n\nProse."],
		["in a quote in a quote", (text) => text.replace(/^/gm, "> > ")],
		["in a list", (text) => "- Prose.\n- " + text.replace(/\n/g, "\n  ") + "\n- Prose."],
		["in a numbered list", (text) => "1. " + text.replace(/\n/g, "\n   ")],
		["indented", (text) => "Prose.\n\n" + text.replace(/^/gm, "  ")],
		["with marked fields", (text) => text.replace(/^([A-Za-z ]+):/gm, "**$1:**")],
		["with fields in a list", (text) => text.replace(/^([A-Za-z ]+:)/gm, "- _$1_")],
	];
	const beside: [string, (text: string) => string][] = [
		["after prose", (text) => "Prose. " + text],
		["in prose", (text) => "Prose. " + text + " Prose."],
		["in tight prose", (text) => "Prose" + text + "prose."],
		["in emphasis", (text) => "Prose *a* **" + text + "** _b_."],
		["in half emphasis", (text) => "**Prose " + text + "** more."],
		["after code", (text) => "Prose `a` " + text + " `b`."],
		["next to a comment", (text) => "%%a%% " + text + " %%b%% Prose."],
		["between percentages", (text) => "100%% sure. " + text + " and 50%% off."],
		["between percentages on other lines", (text) => "100%% sure.\n" + text + "\nand 50%% off."],
		["between marks in code", (text) => "Use `%%` " + text + " or `%%`."],
	];
	const cases = [
		...[...inline, ...blocks].flatMap((text) => around.map(([place, put]) => [place, put(text)])),
		...inline.flatMap((text) => beside.flatMap(([place, put]) => [[place, put(text)], ...around.map(([outer, wrap]) => [place + ", " + outer, wrap(put(text))])])),
	];
	it.each(cases)("stays out of the file %s: %j", (_place, raw) => {
		let prose = "";
		try { prose = reviewProse(raw!); } catch { return; }
		expect(prose).not.toContain("WORD");
	});

	it("is left out of most scenes without refusing them", () => {
		const plain = inline.flatMap((text) => [...around, ...beside.slice(0, 2)].map(([, put]) => put("She ran. " + text)));
		for (const raw of plain) expect(() => reviewProse(raw)).not.toThrow();
	});
});

it.each([
	["a time under a line of its own", ["*Move.*", "", "She ran.", "", "Before 10:30 the street was empty."], "Before 10:30 the street was empty."],
	["a memo's heading", ["She ran.", "", "## Memo", "", "He read it."], "## Memo"],
	["a stamp", ["She ran.", "", "ImportedBy: Editorialist"], "ImportedBy: Editorialist"],
	["a long line", ["*Move.*", "", `Before 10:30 ${"the street was empty and ".repeat(8)}`], "Before 10:30 the street was empty and the street was empty and the street was e…"],
])("names the line that stops a scene: %s", async (_name, lines, named) => {
	const scene = { path: "Novel/2.md", title: "2 Arrival", note: "2 Arrival" };
	await expect(buildReviewFile("Novel", [scene], async () => ["Opening.", "", ...lines, "", "Ending."].join("\n"))).rejects
		.toThrow(`“2 Arrival” — This line looks like part of a review block: “${named}”. Remove the whole block, or reword the line if it is your prose.`);
});
