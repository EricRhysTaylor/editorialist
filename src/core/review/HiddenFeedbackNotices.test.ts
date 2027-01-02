import { expect, it, vi } from "vitest";
import type { HiddenScene } from "../../services/ExternalReviewStore";
import { hiddenFeedbackNotices, hiddenFeedbackReporter, withoutToldCopies } from "./HiddenFeedbackNotices";

const scene = (reason: HiddenScene["reason"], path = "Book/One.md", sceneId = "scn-1", notes: string[] = []): HiddenScene => ({ path, sceneId, reason, notes });

it("says why feedback is hidden and what brings it back", () => {
	expect(hiddenFeedbackNotices([])).toEqual([]);
	expect(hiddenFeedbackNotices([scene("copies", "Book/One.md", "scn-1", ["A.md", "B.md"]), scene("missing", "Book/Two.md"), scene("id")])).toEqual([
		"Feedback is hidden because “Book/One.md” no longer has the scene ID “scn-1”. Put the ID back to see it.",
		"Feedback is hidden because there is no note at “Book/Two.md”. Move the note back, or archive the review if you deleted it.",
		"Feedback is hidden because these notes have the same scene ID: “A.md” and “B.md”. It shows again once only one of them has it.",
	]);
});

it("keeps many scenes in one short notice, and names a scene of two reviews once", () => {
	const many = [1, 2, 3, 4, 5].map((n) => scene("missing", `${n}.md`));
	expect(hiddenFeedbackNotices([...many, ...many])).toEqual([
		"Feedback is hidden because there are no notes at “1.md”, “2.md”, “3.md” and 2 more. Move the notes back, or archive the review if you deleted them.",
	]);
	expect(hiddenFeedbackNotices([scene("id"), scene("id", "Book/Two.md", "scn-2")])).toEqual([
		"Feedback is hidden because these notes no longer have the scene IDs it was saved with: “Book/One.md: scn-1” and “Book/Two.md: scn-2”. Put the IDs back to see it.",
	]);
});

it("says a thing once until it changes, and waits for the reviews to be read", () => {
	let scenes: HiddenScene[] | null = null;
	const say = vi.fn(), report = hiddenFeedbackReporter(() => scenes, say);
	expect(report()).toBe(false);
	scenes = [scene("id")];
	expect([report(), report()]).toEqual([true, false]);
	expect(say).toHaveBeenCalledOnce();
	scenes = [];
	expect(report()).toBe(true);
	scenes = [scene("id")];
	expect(report()).toBe(true);
	expect(say).toHaveBeenCalledTimes(2);
});

it("names copies once when they also lock another review", () => {
	const copies = scene("copies", "One.md", "scn-1", ["A.md", "B.md"]), missing = scene("missing", "Two.md");
	expect(withoutToldCopies([copies, missing], [["A.md", "B.md"]])).toEqual([missing]);
	expect(withoutToldCopies([copies, missing], [["A.md", "C.md"], []])).toEqual([copies, missing]);
});

it("names a place two scenes share once", () => {
	expect(hiddenFeedbackNotices([scene("place", "Book/One.md"), scene("place", "Book/One.md", "scn-2")])).toEqual([
		"Feedback is hidden because more than one reviewed scene was saved at the same place: “Book/One.md”. Archive the review if you no longer need it.",
	]);
});

it("says which reviewed scene a note can be, and both ways to settle it", () => {
	expect(hiddenFeedbackNotices([scene("id", "Book/Two.md", "scn-2", ["Book/One.md"])])).toEqual([
		"Feedback is hidden for “Book/Two.md” because it has the scene ID of “Book/One.md”. If you moved or renamed “Book/One.md” to this note, move it back. If not, change this note’s scene ID back to “scn-2”.",
	]);
	expect(hiddenFeedbackNotices([{ ...scene("id", "Book/Two.md", "", ["Book/One.md"]), sceneId: undefined }])).toEqual([
		"Feedback is hidden for “Book/Two.md” because it has the scene ID of “Book/One.md”. If you moved or renamed “Book/One.md” to this note, move it back. If not, give this note a new scene ID.",
	]);
});
