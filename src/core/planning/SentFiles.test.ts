import { describe, expect, it } from "vitest";
import { suggestSentFiles, type VaultFileLike } from "./SentFiles";

const now = Date.parse("2026-11-23T15:00:00Z");
const file = (path: string, daysAgo: number): VaultFileLike => {
	const name = path.split("/").pop()!;
	const dot = name.lastIndexOf(".");
	return { path, basename: name.slice(0, dot), extension: name.slice(dot + 1), stat: { mtime: now - daysAgo * 86400000 } };
};

describe("the files most likely sent", () => {
	it("offers the newest exports first, and never notes or kept copies", () => {
		const files = [
			// Named like the document, but older than today's exports.
			file("Radial Timeline/Export/reference-manuscript.docx", 17),
			file("Radial Timeline/Export/Manuscript Nov 28 @ 4.23PM.docx", 0.1),
			file("Radial Timeline/Export/Manuscript Nov 28 @ 4.55PM.docx", 0),
			file("Outline/Manuscript.md", 0),
			file("Old/Series overview draft.docx", 60),
			file("Radial Timeline/Export/Synopsis.pdf", 2),
			// The copy kept when the query letter was recorded as sent.
			file("Editorialist/Engagement history/p1/abc/Query Letter.pdf", 0),
		];
		expect(suggestSentFiles(files, now)).toEqual([
			"Radial Timeline/Export/Manuscript Nov 28 @ 4.55PM.docx",
			"Radial Timeline/Export/Manuscript Nov 28 @ 4.23PM.docx",
			"Radial Timeline/Export/Synopsis.pdf",
		]);
	});
	it("offers nothing when nothing was exported lately", () => {
		expect(suggestSentFiles([file("Notes/Plan.md", 0), file("Old/Letter.docx", 90)], now)).toEqual([]);
	});
});
