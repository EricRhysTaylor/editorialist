import { describe, expect, it } from "vitest";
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
	["a fence inside a list closes at its own depth", ["    " + ticks, "    Letter", "    " + ticks]],
])("follows Markdown's fence rules: %s", async (_rule, lines) => {
	const file = await buildReviewFile("Novel", [chapter], async () => ["Opening.", ...lines, "Ending."].join("\n"));
	expect(file.content).toContain("Opening.\n\nEnding.\n");
	expect(file.omittedBlocks).toBe(1);
});

it.each([
	["a shorter fence does not close a longer one", ["\x60" + ticks, "Letter", ticks, "Letter", ticks, "Letter", ticks]],
	["a fence closed only by an indented line is unfinished", [ticks, "Letter", "    " + ticks]],
	["a line with backticks after the fence opens nothing", [ticks + "a" + ticks, "Prose", "\x60" + ticks, "Letter", ticks + "b" + ticks, "Letter", "\x60" + ticks]],
])("asks the author to check the scene when %s", async (_rule, lines) => {
	await expect(buildReviewFile("Novel", [chapter], async () => ["Opening.", ...lines, "Ending."].join("\n"))).rejects.toThrow("code fence");
});

it("never lets an indented line pair off with a real fence", async () => {
	const lines = ["Opening.", "    " + ticks, "Prose", ticks, "Letter", ticks, "    " + ticks, "Ending."];
	const file = await buildReviewFile("Novel", [chapter], async () => lines.join("\n"));
	expect(file.content).toContain("Ending.");
	expect(file.content).not.toContain("Letter");
});

it("counts an author's fence once among multiple generated review blocks", async () => {
	const review = createReviewBlock("Reviewer: June\nReviewerType: author\n\n=== CUT ===\nTarget: Passage\nWhy: Private");
	const raw = [review.replace("editorialist-review", ""), "Opening.", "\x60\x60\x60text", "Letter", "\x60\x60\x60", review, "Ending."].join("\n");
	const file = await buildReviewFile("Novel", [chapter], async () => raw);
	expect(file.omittedBlocks).toBe(1);
	expect(file.content).toContain("Ending.");
	expect(file.content).not.toMatch(/Letter|Private/);
});
