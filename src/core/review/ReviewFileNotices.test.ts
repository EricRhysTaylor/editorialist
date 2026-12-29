import { expect, it } from "vitest";
import { reviewFileNotices } from "./ReviewFileNotices";

const quiet = { disputes: [], extraFiles: [], hasUnreadableFiles: false };

it("says nothing when every review file is in order", () => {
	expect(reviewFileNotices(quiet)).toEqual([]);
});

it("names the two notes that share a scene's ID", () => {
	expect(reviewFileNotices({ ...quiet, disputes: [["Book/Three.md", "Book/Two.md"]] })).toEqual([
		"These notes have the same scene ID: “Book/Three.md” and “Book/Two.md”. Their review opens again once only one of them has it.",
	]);
});

it("points at the Reviews folder when no notes can be named", () => {
	const held = "Conflicting scene moves. Check the Reviews folder and sync before continuing.";
	expect(reviewFileNotices({ ...quiet, disputes: [[], []] })).toEqual([held]);
	// Another review's clash does not stand in for it.
	expect(reviewFileNotices({ ...quiet, disputes: [["A.md", "B.md"], []] })).toEqual([expect.stringContaining("“A.md” and “B.md”"), held]);
});

it("names an extra file, apart from files that could not be opened", () => {
	expect(reviewFileNotices({ ...quiet, hasUnreadableFiles: true, extraFiles: ["Editorialist/Reviews/a/review (conflict).json"] })).toEqual([
		"Some review files could not be opened. Check the Reviews folder and sync.",
		"Extra file in a review’s folder: “Editorialist/Reviews/a/review (conflict).json”. Editorialist does not use it.",
	]);
});
