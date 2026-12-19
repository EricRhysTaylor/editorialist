import type { App } from "obsidian";
import { ImportEngine } from "./ImportEngine";
import { MatchEngine } from "./MatchEngine";
import { createMockApp } from "../../tests/mocks/vault";
import { describe, expect, it, vi } from "vitest";
import { ContributorDirectory } from "../state/ContributorDirectory";
import { SuggestionParser } from "./SuggestionParser";
import { parseEditorialism } from "./EditorialismParser";
import { verifyStudioBatch, findDirective, sameEdit, studioAgenda, studioBatch, type StudioItem } from "./StudioReview";

const item: StudioItem = { id: "b515e8ae-8e71-428c-a053-a0417cfcbe70", sceneId: "scn_aabcdef1",
	path: "Book/2 Departure.md", quote: "It was a cold day.", note: "Check the weather", tags: ["continuity"],
	kind: "question", replacement: "" };
const pass = { author: "June", title: "First pass", folder: "Book", items: [item] };

describe("Writing Studio handoff", () => {
	it("uses the same local instant for the file title and creation date", () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date(2026, 11, 19, 20, 3, 7));
			const agenda = studioAgenda(pass, "Book", [item]);
			expect(agenda.title).toBe("First pass · 2026-12-19 20.03.07");
			expect(agenda.content).toContain("created: 2026-12-19\n");
		} finally {
			vi.useRealTimers();
		}
	});

	it("preserves a question's link through a directive decision", () => {
		const agenda = studioAgenda(pass, "Book", [item]);
		const doc = parseEditorialism("agenda.md", agenda.content.replace("- [ ]", "- [x]"));
		const directive = findDirective(doc, item);
		expect(directive?.status).toBe("done");
		expect(directive?.tags).toEqual(["continuity"]);
		expect(directive?.anchors[0]?.opening).toBe(item.quote);
		expect(directive?.text).toBe("Question · Check the weather");
	});
	it("round-trips the author's four operations through the real parser", () => {
		const edits = (["edit", "cut", "expand", "condense"] as const).map(kind => ({ ...item, kind,
			replacement: kind === "edit" ? "It was winter." : "" }));
		const parsed = new SuggestionParser(new ContributorDirectory()).parse(studioBatch(pass, edits));
		expect(parsed.suggestions).toHaveLength(4);
		for (const [i, suggestion] of parsed.suggestions.entries()) {
			expect(suggestion.contributor.reviewerType).toBe("author");
			expect(suggestion.routing?.sceneId).toBe(item.sceneId);
			expect(sameEdit(suggestion, edits[i]!)).toBe(true);
			expect(suggestion.executionMode).toBe(i < 2 ? "direct" : "advisory");
		}
	});
});

describe("Studio literal text through review import and note reload", () => {
	it.each([
		["edit", '"Come here."', '"Come back."'],
		["cut", '"Come here."', ""],
		["cut", "'Stay.'", ""],
		["cut", "She stopped.\n\nNote: she had left the key.", ""],
		["edit", 'She stopped.\n\nThe note read: "Wait."', 'She stopped.\n\nNote: wait here.'],
		["cut", "She *almost* stopped.", ""],
	] as const)("preserves %s of %s", async (kind, quote, replacement) => {
		const edit = { ...item, kind, quote, replacement };
		const app = createMockApp([{ path: item.path, body: quote, frontmatter: { Class: "Scene", id: item.sceneId } }]);
		const parser = new SuggestionParser(new ContributorDirectory());
		const engine = new ImportEngine(app as unknown as App, parser, new MatchEngine());
		const batch = await engine.inspectBatch(studioBatch(pass, [edit]));
		expect(sameEdit(batch.results[0]!.suggestion, edit)).toBe(true);
		verifyStudioBatch(batch, [edit], pass.author);
		expect(await engine.importBatch(batch)).toHaveLength(1);
		const saved = await app.vault.read(app.vault.getMarkdownFiles()[0]!);
		const suggestion = parser.parse(saved).suggestions[0]!;
		expect(sameEdit(suggestion, edit)).toBe(true);
		expect(suggestion.source.batchId).toBe(batch.batchId);
		expect(suggestion.source.studioId).toBe(item.id);
	});
});
