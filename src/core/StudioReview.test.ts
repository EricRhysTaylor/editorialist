import { describe, expect, it } from "vitest";
import { ContributorDirectory } from "../state/ContributorDirectory";
import { SuggestionParser } from "./SuggestionParser";
import { parseEditorialism } from "./EditorialismParser";
import { findDirective, sameEdit, studioAgenda, studioBatch, type StudioItem } from "./StudioReview";

const item: StudioItem = { id: "b515e8ae-8e71-428c-a053-a0417cfcbe70", sceneId: "scn_aabcdef1",
	path: "Book/2 Departure.md", quote: "It was a cold day.", note: "Check the weather", tags: ["continuity"],
	kind: "question", replacement: "" };
const pass = { author: "June", title: "First pass", folder: "Book", items: [item] };

describe("Writing Studio handoff", () => {
	it("preserves a question's link through a directive decision", () => {
		const agenda = studioAgenda(pass, "Book", [item], "pass");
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
