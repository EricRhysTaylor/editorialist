import type { ReviewStateIndexEntry } from "../../main";
import { compareSceneTitles } from "./ReviewPanelIdleSections";

/**
 * How the Reviewed list is ordered: by scene number, as the book reads, or by
 * the scene note's last change, newest first, to find what was just worked on.
 */
export type ReviewedSort = "narrative" | "edited";

export const REVIEWED_SORTS: readonly ReviewedSort[] = ["narrative", "edited"];

export const REVIEWED_SORT_LABEL: Record<ReviewedSort, string> = {
	narrative: "Narrative order",
	edited: "Last edited",
};

/** Per vault and per device, like the panel's other view choices. */
export const REVIEWED_SORT_KEY = "editorialist-reviewed-sort";

export function readReviewedSort(stored: unknown): ReviewedSort {
	return REVIEWED_SORTS.includes(stored as ReviewedSort) ? (stored as ReviewedSort) : "narrative";
}

/**
 * `editedAt` gives a scene note's last change. A note that is gone reads 0 and
 * sorts last. Ties keep narrative order, so the list never shuffles between
 * renders.
 */
export function sortReviewedEntries(
	entries: readonly ReviewStateIndexEntry[],
	sort: ReviewedSort,
	editedAt: (notePath: string) => number,
): ReviewStateIndexEntry[] {
	const narrative = (a: ReviewStateIndexEntry, b: ReviewStateIndexEntry): number => compareSceneTitles(a.noteTitle, b.noteTitle);
	if (sort === "narrative") return [...entries].sort(narrative);
	const at = new Map(entries.map((entry) => [entry.notePath, editedAt(entry.notePath)]));
	return [...entries].sort((a, b) => (at.get(b.notePath) ?? 0) - (at.get(a.notePath) ?? 0) || narrative(a, b));
}
