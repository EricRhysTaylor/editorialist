import { describe, expect, it } from "vitest";
import { wordTurns } from "./StudioThreads";
import type { EditorResponseSceneInput } from "./review/EditorResponse";
import type { WordPlacement } from "./word/WordTrackedChanges";

const placement: WordPlacement = {
	operation: "memo", sceneId: "scn_aaaaaaaa", original: "On “Here”: Studio · Question · Why? — Reply: Because.",
	revised: "", commentIds: ["2"], changes: [], studioPassage: "The entire passage",
	studioReply: { prompt: "Studio · Question · Why?", passage: "The entire…", reply: "Because." },
};

function scene(batch = "batch", kind = "human") {
	// SAFE: only the fields consumed by the response key and routing lookup.
	return { title: "One", sceneId: placement.sceneId, notePath: "One.md", suggestions: [], memos: [
		{ kind: "memo", body: placement.original, source: { batchId: batch }, contributor: { displayName: "Editor", kind } },
	] } as unknown as EditorResponseSceneInput;
}

describe("Word responses and Studio", () => {
	it("links a persisted memo to its response key with the full quotation", () => {
		expect(wordTurns("batch", [placement], [scene()])).toEqual([{
			batch: "batch", sceneId: placement.sceneId, by: "Editor", quote: "The entire passage",
			prompt: placement.studioReply?.prompt, text: "Because.", key: "comment::batch::" + placement.original,
		}]);
	});
	it("does not link previews, other reviewers, different scenes or ambiguous response keys", () => {
		for (const scenes of [[], [scene(), scene()], [scene("other")], [scene("batch", "ai")], [{ ...scene(), sceneId: "other" }]]) {
			expect(wordTurns("batch", [placement], scenes)).toEqual([]);
		}
	});
});
