import { describe, expect, it } from "vitest";
import type { ReviewStateIndexEntry } from "../../main";
import { readReviewedSort, sortReviewedEntries } from "./ReviewedSort";

const entry = (noteTitle: string): ReviewStateIndexEntry => ({
	notePath: `Book/${noteTitle}.md`,
	noteTitle,
	pendingCount: 0,
	unresolvedCount: 0,
	deferredCount: 0,
	processedCount: 0,
	lastUpdated: 0,
	cleaned: true,
});

const titles = (entries: readonly ReviewStateIndexEntry[]): string[] => entries.map((item) => item.noteTitle);

describe("sortReviewedEntries", () => {
	const entries = [entry("12 Odd Job"), entry("2 Repairing Char"), entry("Epilogue"), entry("1 Training")];
	const edited: Record<string, number> = {
		"Book/12 Odd Job.md": 300,
		"Book/2 Repairing Char.md": 100,
		"Book/Epilogue.md": 200,
	};

	it("reads in narrative order: by scene number, unnumbered notes last", () => {
		expect(titles(sortReviewedEntries(entries, "narrative", () => 0))).toEqual(["1 Training", "2 Repairing Char", "12 Odd Job", "Epilogue"]);
	});

	it("puts the scene edited last first, and a note that is gone at the end", () => {
		expect(titles(sortReviewedEntries(entries, "edited", (path) => edited[path] ?? 0))).toEqual(["12 Odd Job", "Epilogue", "2 Repairing Char", "1 Training"]);
	});

	it("keeps narrative order between scenes edited at the same moment", () => {
		expect(titles(sortReviewedEntries([entry("9 B"), entry("3 A")], "edited", () => 50))).toEqual(["3 A", "9 B"]);
	});

	it("leaves the list it was given as it was", () => {
		const before = titles(entries);
		sortReviewedEntries(entries, "edited", (path) => edited[path] ?? 0);
		expect(titles(entries)).toEqual(before);
	});
});

describe("readReviewedSort", () => {
	it("keeps a saved choice and falls back to narrative order for anything else", () => {
		expect(readReviewedSort("edited")).toBe("edited");
		expect(readReviewedSort("narrative")).toBe("narrative");
		expect(readReviewedSort(null)).toBe("narrative");
		expect(readReviewedSort("newest")).toBe("narrative");
	});
});
