import { describe, expect, it } from "vitest";
import { buildReviewTemplate, isReviewTemplateText, REVIEW_TEMPLATE_BLOCK } from "./ReviewTemplate";

// The injected contract + query listing live between the "AUTHOR QUERIES"
// banner and the trailing "Passage:" label. Scope assertions to that region so
// they don't collide with the base template, which legitimately contains its
// own "SceneId:" examples and the word "passage".
function queriesSection(out: string): string {
	const start = out.indexOf("AUTHOR QUERIES");
	const end = out.indexOf("\nPassage:");
	return out.slice(start, end === -1 ? undefined : end);
}

function passageSection(out: string): string {
	return out.slice(out.indexOf("\nPassage:"));
}

it("explains the available actions for an unmatched passage", () => {
	expect(buildReviewTemplate()).toContain("Check passage");
	expect(buildReviewTemplate()).toContain("Apply is unavailable");
	expect(buildReviewTemplate()).toContain("mark it as rewritten or reject it");
});

describe("buildReviewTemplate — author queries", () => {
	it("strips %%query: …%% markers from the passage sent for review", () => {
		const passage = "She crossed the bridge. %%query: Is this beat too abrupt?%% The lights went out.";
		const out = buildReviewTemplate(passage, { activeSceneId: "scn_abc123" });

		// The marker must not survive into the prose the model edits against.
		// (The template documentation legitimately mentions %%query: — scope the
		// check to the Passage section.)
		const body = passageSection(out);
		expect(body).not.toContain("%%query:");
		expect(body).toContain("She crossed the bridge.");
		expect(body).toContain("The lights went out.");
		expect(body).not.toContain("Is this beat too abrupt?");
		expect(body).not.toContain("%%");
	});

	it("still extracts legacy %%ai:%% markers from the passage", () => {
		const passage = "She crossed the bridge. %%ai: Is this beat too abrupt?%% The lights went out.";
		const out = buildReviewTemplate(passage, { activeSceneId: "scn_abc123" });
		expect(passageSection(out)).not.toContain("%%");
		expect(queriesSection(out)).toContain("[Q1] SceneId: scn_abc123 — Is this beat too abrupt?");
	});

	it("injects an AUTHOR QUERIES block with numbered ids and the active SceneId", () => {
		const passage = "%%query: First question?%% Prose. %%query: Second question?%%";
		const out = buildReviewTemplate(passage, { activeSceneId: "scn_abc123" });

		const section = queriesSection(out);
		expect(section).toContain("=== QUERY ===");
		expect(section).toContain("[Q1] SceneId: scn_abc123 — First question?");
		expect(section).toContain("[Q2] SceneId: scn_abc123 — Second question?");
	});

	it("omits SceneId from the query contract when no active scene is known", () => {
		const passage = "%%query: Does this work?%% Prose here.";
		const out = buildReviewTemplate(passage);

		const section = queriesSection(out);
		expect(section).toContain("[Q1] Does this work?");
		expect(section).not.toContain("SceneId:");
	});

	it("collapses internal whitespace and newlines inside a query", () => {
		const passage = "Prose. %%query:\n  Should the   motif\n  return here?\n%%";
		const out = buildReviewTemplate(passage, { activeSceneId: "scn_x" });
		expect(queriesSection(out)).toContain("[Q1] SceneId: scn_x — Should the motif return here?");
	});

	it("adds no enumerated AUTHOR QUERIES block when the passage has no markers", () => {
		const out = buildReviewTemplate("Just ordinary prose with no markers.", { activeSceneId: "scn_x" });
		expect(out).not.toContain("AUTHOR QUERIES");
		expect(out).toContain("Passage:");
	});

	it("always documents the === QUERY === contract so the export path is covered", () => {
		// The Radial Timeline export is pasted straight into the AI and never
		// passes through Editorialist, so the standing template instruction is the
		// only thing that tells the AI to answer `%%query:%%` markers it finds there.
		const out = buildReviewTemplate("Plain prose, no selection markers.");
		expect(out).toContain("=== QUERY ===");
		expect(out).toContain("%%query:");
		expect(out).toMatch(/hidden `%%query: <question>%%` markers/);
		// Older manuscripts still carry the original name; the reviewer is told so.
		expect(out).toContain("%%ai: <question>%%");
	});

	it("ignores plain comments and editorialist-cut archive blocks", () => {
		const passage = "Prose. %% just a note to self %% More. %% editorialist-cut\nsource: x\n%%";
		const out = buildReviewTemplate(passage, { activeSceneId: "scn_x" });
		expect(out).not.toContain("AUTHOR QUERIES");
	});
});

describe("buildReviewTemplate — direct vs advisory", () => {
	// Both CONDENSE and EXPAND accept an optional `Suggestion:`; omitting it is how
	// a reviewer says "your call" instead of inventing prose. The template used to
	// document that for EXPAND only and show CONDENSE's Suggestion as though it
	// were required, so models always supplied one — including when they had no
	// good wording, which is the one case the advisory mode exists for.
	const out = buildReviewTemplate("Plain prose.");

	it("marks Suggestion optional on BOTH condense and expand", () => {
		const condense = out.slice(out.indexOf("=== CONDENSE ==="), out.indexOf("=== EXPAND ==="));
		const expand = out.slice(out.indexOf("=== EXPAND ==="), out.indexOf("=== MOVE ==="));
		expect(condense).toMatch(/Suggestion: Optional\./);
		expect(expand).toMatch(/Suggestion: Optional\./);
	});

	it("names what the author actually sees for an advisory entry", () => {
		expect(out).toContain("original passage and your");
		expect(out).toContain("without a proposed version to copy");
	});

	it("tells the reviewer advisory is a legitimate answer, not a failure", () => {
		expect(out).toMatch(/Advisory is a first-class outcome/);
		expect(out).toMatch(/fabricated/i);
	});

	it("still explains the condense anchor-pair target format", () => {
		expect(out).toMatch(/Target: "<opening>" → "<closing>"/);
	});
});

describe("buildReviewTemplate — plugin-owned fields", () => {
	// A reviewer that has seen a real block (they survive in Radial Timeline
	// content logs) imitates the shape and invents a BatchId. The template showed
	// a sample block without these fields but never said they were forbidden.
	it("forbids the import stamps by name", () => {
		const out = buildReviewTemplate("Prose.");
		expect(out).toMatch(/Never write `BatchId:`, `ImportedBy:` or `ImportedAt:`/);
	});

	it("keeps them out of the sample block", () => {
		const out = buildReviewTemplate("Prose.");
		const block = out.slice(out.indexOf("```editorialist-review"), out.indexOf("=== MOVE ==="));
		expect(block).not.toMatch(/^BatchId:/m);
		expect(block).not.toMatch(/^ImportedBy:/m);
	});
});

describe("isReviewTemplateText", () => {
	it("still rejects the previous hardcoded-attribution prompt as importable feedback", () => {
		const oldBlock = REVIEW_TEMPLATE_BLOCK
			.replace("Reviewer: <Actual reviewer name or model name>", "Reviewer: GPT-5.4")
			.replace("ReviewerType: <Accepted role for the actual reviewer>", "ReviewerType: ai-editor")
			.replace("Provider: <Actual AI provider; omit for human feedback>", "Provider: OpenAI")
			.replace("Model: <Actual model if known; otherwise omit>", "Model: GPT-5.4");
		expect(isReviewTemplateText(oldBlock.replace(/\n/g, "\r\n"))).toBe(true);
	});

	it("recognises the copied prompt, with or without scene context and a passage", () => {
		expect(isReviewTemplateText(buildReviewTemplate())).toBe(true);
		expect(
			isReviewTemplateText(
				buildReviewTemplate("Some prose.", {
					activeSceneId: "scn_abc123",
					bookLabel: "Book",
					sceneIds: [{ id: "scn_abc123", title: "Scene" }],
				}),
			),
		).toBe(true);
	});

	it("survives Windows line endings on the clipboard", () => {
		expect(isReviewTemplateText(buildReviewTemplate().replace(/\n/g, "\r\n"))).toBe(true);
	});

	it("does not flag a real review that uses the same header", () => {
		const review = [
			"```editorialist-review",
			"Template: Editorialist advanced",
			"Reviewer: GPT-5.4",
			"",
			"=== EDIT ===",
			"SceneId: scn_abc123",
			"Original: She crossed the bridge.",
			"Revised: She crossed the bridge at a run.",
			"Why: Pace.",
			"```",
		].join("\n");
		expect(isReviewTemplateText(review)).toBe(false);
		expect(isReviewTemplateText("")).toBe(false);
	});
});

describe("buildReviewTemplate — memo-only batches", () => {
	const out = buildReviewTemplate("Plain prose.");

	it("tells the reviewer a memo-only batch is a valid shape for an editorial letter", () => {
		expect(out).toContain("A batch may be MEMOs only");
		expect(out).toContain("editorial letter");
	});
});

describe("buildReviewTemplate — reviewer roles", () => {
	const out = buildReviewTemplate("Plain prose.");

	it("names the accepted human ReviewerType values so converted notes are credited to the right role", () => {
		expect(out).toContain("developmental-editor");
		expect(out).toContain("copy-editor");
		expect(out).toContain("beta-reader");
		expect(out).not.toContain("human-editor");
	});
});

describe("buildReviewTemplate — editorialism attribution", () => {
	const out = buildReviewTemplate("Plain prose.");

	it("asks for reviewer, reviewer_type and source on the editorialism file", () => {
		const fileTemplate = out.slice(out.indexOf("type: editorialism"));
		expect(fileTemplate).toContain("reviewer:");
		expect(fileTemplate).toContain("reviewer_type:");
		expect(fileTemplate).toContain("source:");
	});

	it("tells an AI converting a human letter to name the human, not itself", () => {
		expect(out).toContain("CONVERSION");
		expect(out).toContain("human, not yourself");
		expect(out).toContain("YOUR OWN READ");
	});
});

describe("buildReviewTemplate — planning handoff", () => {
	it("keeps attribution and scheduling ownership explicit without changing source contracts", () => {
		const out = buildReviewTemplate(undefined, { bookLabel: "Book", sceneIds: [{ id: "scn_real", title: "1 Arrival" }] });
		expect(out).not.toContain("GPT-5.4");
		expect(out).toContain("Plan this delivery");
		expect(out).toContain("do not create a schedule.");
		expect(out).toContain("Importing files each one under its reviewer's open delivery");
		expect(out).toContain("MEMOs have no individual completion checkbox");
		expect(out).toContain("preserve unchanged item wording");
		expect(out).toContain("[effort:: light|medium|heavy]");
		expect(out).toContain("scn_real — 1 Arrival");
		expect(isReviewTemplateText(out)).toBe(true);
	});
});

// A book outside Radial Timeline: plain chapter notes with no scene ids. The
// instructions once listed no scenes at all yet required every SceneId to
// match one, so an AI had no way to place a memo on its chapter.
describe("buildReviewTemplate — notes without scene ids", () => {
	const chapters = ["Chapter 1", "Chapter 2", "Chapter 10"];

	it("lists the notes and tells the AI to route them with Note", () => {
		const out = buildReviewTemplate(undefined, { bookLabel: "The Bennet Sisters", noteNames: chapters });
		expect(out).toContain("Notes in this book without a scene id (3):");
		expect(out).toContain("- Chapter 10");
		expect(out).toContain("`Note: <name exactly as listed>`");
		expect(out).toContain("Never put a note name in SceneId");
		expect(out).not.toContain("must match one of the values above");
		expect(isReviewTemplateText(out)).toBe(true);
	});

	it("explains how Format B numbers a chapter note", () => {
		expect(buildReviewTemplate(undefined, { noteNames: chapters })).toContain("`Chapter 9` is `9`");
		expect(buildReviewTemplate(undefined, { noteNames: ["The Storm"] })).toContain("cannot point at them");
	});

	it("keeps the id list and its rule for a book with ids", () => {
		const out = buildReviewTemplate(undefined, { sceneIds: [{ id: "scn_real", title: "1 Arrival" }], noteNames: ["Epilogue"] });
		expect(out).toContain("scn_real — 1 Arrival");
		expect(out).toContain("must match one of the values above");
		expect(out).toContain("- Epilogue");
	});

	it("routes query answers to the open note by its Note", () => {
		const out = buildReviewTemplate("Prose %%query: Too abrupt?%% here.", { activeNoteName: "Chapter 3", noteNames: chapters });
		expect(out).toContain("Active note (no scene id): Chapter 3");
		expect(out).toContain("echoing its Id and Note");
		expect(out).toContain("[Q1] Note: Chapter 3 — Too abrupt?");
	});
});

// A letter point with no stated place used to become an invented range or
// `manuscript`, which look like real placements in the panel.
describe("buildReviewTemplate — general guidance scope", () => {
	const out = buildReviewTemplate();

	it("offers general apart from manuscript", () => {
		expect(out).toContain("`general`            — guidance the reviewer gave without naming any place in the book");
		expect(out).toContain("`manuscript`         — work that touches every scene");
		expect(out).toContain("[scope:: general]");
	});

	it("forbids turning vague hints into a range", () => {
		expect(out).toContain("use `general`; do not turn hints");
		expect(out).toContain("a guessed range sends the author to the wrong scenes");
	});
});
