import type { ReviewerType } from "./ContributorProfile";

// Editorialism — a manuscript-level / subplot-level editorial agenda.
// Lives as a markdown file under `Editorialist/<Book>/<Title>.md`.
// The author's source of truth is the markdown; Editorialist parses + renders.

// The frontmatter `type:` value that marks a note as an editorialism. Owned
// here, beside the shape it identifies, so core parsers and the service that
// saves the files read the same word.
export const EDITORIALISM_TYPE_VALUE = "editorialism";

// Frontmatter keys for attribution, shared by the parser, the paste extractor
// and the template so the spelling lives in one place.
export const EDITORIALISM_REVIEWER_KEY = "reviewer";
export const EDITORIALISM_REVIEWER_TYPE_KEY = "reviewer_type";
export const EDITORIALISM_SOURCE_KEY = "source";

export type EditorialismItemStatus =
	| "open"
	| "in-progress"
	| "done"
	| "deferred"
	| "question";

// `manuscript` is work that touches every scene; `general` is guidance the
// reviewer gave without naming any place in the book.
export type EditorialismScopeKind = "manuscript" | "general" | "scene" | "range" | "subplot" | "unknown";

export interface EditorialismItemScope {
	kind: EditorialismScopeKind;
	scene?: string;
	start?: string;
	end?: string;
	subplotName?: string;
	raw: string;
}

// Optional effort hints an item can declare via inline metadata, used by the
// revision-effort estimate. `[words:: 1500]`, `[scenes:: 2]`, `[effort:: heavy]`.
// When absent, the estimator falls back to scope-weighted heuristics.
export type EditorialismEffortTier = "light" | "medium" | "heavy";

export interface EditorialismItemEffort {
	words?: number;
	scenes?: number;
	tier?: EditorialismEffortTier;
}

// An anchor pins a directive to a specific stretch of prose. It is deliberately
// NOT an operation: there is no payload and nothing is ever applied to the
// manuscript. It exists so the author can jump straight to the passages a
// manuscript-wide comment is actually about, edit them by hand, and mark the
// anchor processed — the editing stays with the author.
//
// Source form is a nested GFM task line under its item:
//   - [ ] 14 "She poured the coffee and didn't look up."
//   - [ ] 17 "Marla laughed" → "nobody else was laughing."
export interface EditorialismAnchor {
	lineIndex: number;
	status: EditorialismItemStatus;
	// Leading scene token ("14"), used to open the right note without scanning
	// the book. Null when the author omitted it; the locator then falls back to
	// the parent item's scope.
	scene: string | null;
	// Verbatim manuscript fragment. For a span anchor this is the opening
	// delimiter and `closing` is the other end — the same two-fragment grammar
	// the review format already uses for CONDENSE targets.
	opening: string;
	closing: string | null;
	// Optional free text after the fragment(s), shown as the anchor's label.
	note: string | null;
	raw: string;
}

// Done means the author has worked this passage. Deferred means they chose to
// skip it. Both retire the anchor from the "next unprocessed" walk; only done
// counts toward the processed tally.
export function isAnchorProcessed(status: EditorialismItemStatus): boolean {
	return status === "done";
}

export function isAnchorRetired(status: EditorialismItemStatus): boolean {
	return status === "done" || status === "deferred";
}

export interface EditorialismItem {
	studioId?: string;
	lineIndex: number;
	status: EditorialismItemStatus;
	text: string;
	scope: EditorialismItemScope | null;
	tags: string[];
	effort?: EditorialismItemEffort;
	// The author's answer to a directive that asks for a choice ("Choose
	// raspberries or blueberries…"), written back as `[decision:: …]` on the
	// item line. Recording it once turns every anchor into a "make this match"
	// check instead of a fresh deliberation in each scene.
	decision?: string;
	// The author's own question about the directive, written back as
	// `[question:: …]` when they mark it a Question. It travels to the AI in
	// the hand-off so the question is answered rather than re-asked.
	question?: string;
	anchors: EditorialismAnchor[];
}

export interface EditorialismSection {
	heading: string;
	items: EditorialismItem[];
}

// Who the agenda came from, mirroring a review batch's Reviewer / ReviewerType
// header. `reviewerType` is the normalized role; `reviewer` is the display
// name as written. `source` is the frontmatter value verbatim — usually a
// wiki link to the editorial letter or document the agenda was distilled from.
export interface EditorialismAttribution {
	reviewer: string | null;
	reviewerType: ReviewerType | null;
	source: string | null;
}

export interface Editorialism extends EditorialismAttribution {
	filePath: string;
	title: string;
	book: string | null;
	status: string | null;
	created: string | null;
	sections: EditorialismSection[];
}

export interface EditorialismSummary extends EditorialismAttribution {
	created?: string | null;
	remainingMinutes?: number;
	deferredItems?: number;
	filePath: string;
	title: string;
	book: string | null;
	status: string | null;
	totalItems: number;
	doneItems: number;
	mtime: number;
}

/** Existing files stay active unless explicitly deactivated. */
export function isEditorialismActive(document: { status: string | null }): boolean {
	return document.status?.trim().toLowerCase() !== "inactive";
}
