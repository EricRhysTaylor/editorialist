import { describe, expect, it } from "vitest";
import type { ReviewImportBatch } from "../../models/ReviewImport";
import {
	assessImportReadiness,
	decideClipboardImport,
	describeAssignmentsImport,
	describeImportReadiness,
	importButtonLabel,
} from "./ClipboardImportDecision";

// Minimal batch shapes: only the fields the decision reads.
function batch(overrides: {
	results?: { routing?: { sceneId?: string }; resolvedPath?: string; proposedCorrection?: boolean }[];
	groups?: { isReady: boolean; memos?: { routing?: { sceneId?: string } }[] }[];
	unroutedMemos?: { routing?: { sceneId?: string } }[];
	matchedScenes?: number;
	// Suggestions whose text was not found in the note they were given.
	unmatched?: number;
	advisory?: number;
}): ReviewImportBatch {
	return {
		results: (overrides.results ?? []).map((result) => ({
			suggestion: { routing: result.routing },
			resolvedPath: result.resolvedPath,
			proposedCorrection: result.proposedCorrection ? {} : undefined,
		})),
		groups: (overrides.groups ?? []).map((group) => ({ isReady: group.isReady, memos: group.memos ?? [] })),
		unroutedMemos: (overrides.unroutedMemos ?? []).map((memo) => ({ memo, reason: "test" })),
		summary: {
			totalMatchedScenes: overrides.matchedScenes ?? (overrides.groups?.length ?? 0),
			totalResolvedScenes: overrides.groups?.filter((group) => group.isReady).length ?? 0,
			totalSuggestions: overrides.results?.length ?? 0,
			totalUnresolvedMatches: overrides.unmatched ?? 0,
			totalAdvisoryOnly: overrides.advisory ?? 0,
			totalExactMatches: (overrides.results?.length ?? 0) - (overrides.unmatched ?? 0) - (overrides.advisory ?? 0),
		},
	} as unknown as ReviewImportBatch;
}

describe("decideClipboardImport", () => {
	it("writes a batch with no declared destinations into the current note", () => {
		expect(decideClipboardImport(batch({ groups: [{ isReady: true, memos: [{}] }] }))).toBe("import_to_active_note");
	});

	it("does not treat scene-scoped memos as local, even with no suggestions", () => {
		const scoped = batch({
			groups: [
				{ isReady: true, memos: [{ routing: { sceneId: "scn_a" } }] },
				{ isReady: true, memos: [{ routing: { sceneId: "scn_b" } }] },
			],
		});
		expect(decideClipboardImport(scoped)).toBe("import");
	});

	it("previews, rather than imports, when a memo was left out — the preview carries the import action", () => {
		const partial = batch({
			results: [{ routing: { sceneId: "scn_a" }, resolvedPath: "a.md" }],
			groups: [{ isReady: true }],
			unroutedMemos: [{ routing: { sceneId: "scn_invented" } }],
		});
		expect(decideClipboardImport(partial)).toBe("preview");
		expect(describeAssignmentsImport(partial)).toEqual({
			importable: true,
			label: "Import placed entries",
			partial: true,
		});
	});

	it("sends stale SceneIds to the correction step before any memo preview", () => {
		const stale = batch({
			results: [{ routing: { sceneId: "scn_a" }, resolvedPath: "a.md", proposedCorrection: true }],
			groups: [{ isReady: true }],
			unroutedMemos: [{ routing: { sceneId: "scn_invented" } }],
		});
		expect(decideClipboardImport(stale)).toBe("review_corrections");
		expect(describeAssignmentsImport(stale).importable).toBe(false);
	});

	it("previews an all-unplaced memo batch and offers nothing to import there", () => {
		const unplaced = batch({ unroutedMemos: [{ routing: { sceneId: "scn_invented" } }] });
		expect(decideClipboardImport(unplaced)).toBe("preview");
		expect(describeAssignmentsImport(unplaced).importable).toBe(false);
	});

	it("reports no destination when nothing parsed resolved and there is nothing to show", () => {
		expect(
			decideClipboardImport(batch({ results: [{ routing: { sceneId: "scn_x" } }], matchedScenes: 0 })),
		).toBe("no_destination");
	});

	it("imports directly when every entry resolved", () => {
		const clean = batch({
			results: [{ routing: { sceneId: "scn_a" }, resolvedPath: "a.md" }],
			groups: [{ isReady: true }],
		});
		expect(decideClipboardImport(clean)).toBe("import");
		expect(describeAssignmentsImport(clean).label).toBe("Import and start review");
	});
});

// Every suggestion gets a note to go to, the open one if nothing else, so a
// group is "ready" even when none of its text is in the book. An unrelated
// Word file read "7 suggestions ready · 1 matched scene" over "0 exact".
describe("a batch whose text is not in the manuscript", () => {
	const placed = (count: number) => Array.from({ length: count }, () => ({ routing: { sceneId: "scn_a" }, resolvedPath: "a.md" }));

	it("is not called ready when none of its suggestions was found", () => {
		const unrelated = batch({ results: placed(7), groups: [{ isReady: true }], unmatched: 7 });
		expect(assessImportReadiness(unrelated)).toEqual({ state: "unverified", suggestions: 7, unmatched: 7 });
		expect(describeImportReadiness(unrelated, "7 suggestions", "1 matched scene")).toEqual({
			ok: false,
			text: "None of the 7 suggestions matches your manuscript. Check where the feedback would go before importing.",
		});
		expect(importButtonLabel(unrelated)).toBe("Import anyway");
		expect(describeAssignmentsImport(unrelated).label).toBe("Import anyway");
	});

	it("opens the preview from the one-click card instead of importing", () => {
		expect(decideClipboardImport(batch({ results: placed(7), groups: [{ isReady: true }], unmatched: 7 }))).toBe("preview");
	});

	// The usual case: a reply that names no scene falls to the open note, which
	// may be the wrong note. One click wrote it in and called it ready.
	it("opens the preview for a reply that names no scene, when none of it is in the open note", () => {
		const unnamed = (count: number) => Array.from({ length: count }, () => ({ resolvedPath: "open.md" }));
		expect(decideClipboardImport(batch({ results: unnamed(2), groups: [{ isReady: true }], unmatched: 2 }))).toBe("preview");
		// Some of it is there: the open note is the right one.
		expect(decideClipboardImport(batch({ results: unnamed(2), groups: [{ isReady: true }], unmatched: 1 }))).toBe("import_to_active_note");
		// No note is open, so there is nothing to preview; the import says so itself.
		expect(decideClipboardImport(batch({ results: [{}, {}], unmatched: 2 }))).toBe("import_to_active_note");
	});

	it("says how many did not match when only some were found, and still imports", () => {
		const mixed = batch({ results: placed(3), groups: [{ isReady: true }], unmatched: 2 });
		expect(assessImportReadiness(mixed).state).toBe("partial");
		expect(describeImportReadiness(mixed, "3 suggestions", "1 matched scene")).toEqual({
			ok: false,
			text: "3 suggestions · 2 did not match your manuscript. Check where the feedback would go before importing.",
		});
		expect(decideClipboardImport(mixed)).toBe("import");
		expect(importButtonLabel(mixed)).toBe("Import and start review");
	});

	it("does not use advice without a passage as evidence that the other edits belong here", () => {
		const mixed = batch({ results: placed(2), groups: [{ isReady: true }], unmatched: 1, advisory: 1 });
		expect(decideClipboardImport(mixed)).toBe("preview");
		expect(importButtonLabel(mixed)).toBe("Import anyway");
		expect(describeImportReadiness(mixed, "2 suggestions", "1 matched scene").text).toContain("1 suggestion");
		const advice = batch({ results: placed(1), groups: [{ isReady: true }], advisory: 1 });
		expect(decideClipboardImport(advice)).toBe("import");
	});

	it("words a single unmatched suggestion in the singular", () => {
		const one = batch({ results: placed(1), groups: [{ isReady: true }], unmatched: 1 });
		expect(describeImportReadiness(one, "1 suggestion", "1 matched scene").text).toBe(
			"The suggestion does not match your manuscript. Check where the feedback would go before importing.",
		);
	});

	it("keeps the green line when every suggestion was found", () => {
		const clean = batch({ results: placed(2), groups: [{ isReady: true }] });
		expect(describeImportReadiness(clean, "2 suggestions", "1 matched scene")).toEqual({
			ok: true,
			text: "2 suggestions ready · 1 matched scene",
		});
	});
});

it("requires preview for fallback advice with no verified passage", () => {
	const input = batch({ results: [{ resolvedPath: "open.md" }], groups: [{ isReady: true }], advisory: 1 });
	input.results[0]!.routeStrategy = "fallback_active_note";
	expect(decideClipboardImport(input)).toBe("preview");
	expect(importButtonLabel(input)).toBe("Import anyway");
	expect(describeImportReadiness(input, "1 suggestion", "1 scene").ok).toBe(false);
});

it("distinguishes a repeated passage from a missing one", () => {
	const input = batch({ results: [{ resolvedPath: "open.md" }], groups: [{ isReady: true }], unmatched: 1 });
	input.results[0]!.verificationStatus = "multiple";
	expect(describeImportReadiness(input, "1 suggestion", "1 scene").text).toContain("more than once");
	expect(decideClipboardImport(input)).toBe("preview");
});
