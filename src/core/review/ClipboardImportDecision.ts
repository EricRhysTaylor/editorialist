import { isLocalNoteBatch, type ReviewImportBatch } from "../../models/ReviewImport";

// What the launcher's one-click clipboard card should do with a batch. Pulled
// out of the modal so the routing can be pinned by tests without a DOM: the
// bug this replaces was a branch that opened the destination preview for a
// batch with an omitted memo, where the preview then offered no way to import.
export type ClipboardImportDecision =
	// Nothing in the batch names a destination: write it into the current note.
	| "import_to_active_note"
	// Something is unplaced or ambiguous: show the destination preview, which
	// carries its own import action for whatever did resolve.
	| "preview"
	// Nothing resolved and nothing to preview.
	| "no_destination"
	// Entries with a stale SceneId need the author's re-target decision first.
	| "review_corrections"
	// Everything resolved and nothing is left out: import directly.
	| "import";

export function hasImportReadyGroup(batch: ReviewImportBatch): boolean {
	return batch.groups.some((group) => group.isReady);
}

export function hasAnySceneMatch(batch: ReviewImportBatch): boolean {
	return batch.summary.totalMatchedScenes > 0 || batch.summary.totalResolvedScenes > 0;
}

export function hasProposedCorrections(batch: ReviewImportBatch): boolean {
	return batch.results.some((result) => Boolean(result.proposedCorrection));
}

// Whether the batch's suggestions were found in the manuscript text. A group
// being ready only says every suggestion has a note to go to, and a suggestion
// that matches nothing still gets one: the open note. Reading "ready" off the
// groups told an author that seven suggestions from an unrelated Word file
// were ready when none of their passages was in the book.
export interface ImportReadiness {
	// "ready": every suggestion was found, or is advisory and has no passage.
	// "partial": some were not found; they come in for the author to place.
	// "unverified": none was found, so nothing vouches for the destination.
	state: "ready" | "partial" | "unverified";
	suggestions: number;
	// Suggestions whose passage is absent from the note, or there more than once.
	unmatched: number;
}

export function assessImportReadiness(batch: ReviewImportBatch): ImportReadiness {
	const suggestions = batch.summary.totalSuggestions;
	const fallbackAdvice = batch.summary.totalExactMatches === 0 && batch.summary.totalAdvisoryOnly === suggestions
		&& batch.results.some(result => result.routeStrategy === "fallback_active_note");
	const unmatched = fallbackAdvice ? suggestions : batch.summary.totalUnresolvedMatches;
	// Advice without a quoted passage cannot confirm the destination of other edits.
	const state = unmatched === 0 ? "ready" : batch.summary.totalExactMatches > 0 ? "partial" : "unverified";
	return { state, suggestions, unmatched };
}

export function decideClipboardImport(batch: ReviewImportBatch): ClipboardImportDecision {
	// One click must not import a batch none of whose text is in the book. That
	// holds for a reply that names no scene too: the open note takes it, and it
	// may be the wrong note.
	const unverified = assessImportReadiness(batch).state === "unverified";
	if (isLocalNoteBatch(batch)) {
		return unverified && hasImportReadyGroup(batch) ? "preview" : "import_to_active_note";
	}
	if (!hasImportReadyGroup(batch)) {
		return hasAnySceneMatch(batch) || batch.unroutedMemos.length > 0 ? "preview" : "no_destination";
	}
	if (hasProposedCorrections(batch)) {
		return "review_corrections";
	}
	if (batch.unroutedMemos.length > 0) {
		return "preview";
	}
	return unverified ? "preview" : "import";
}

/** The import button's words: plain when the text was found, "anyway" when none was. */
export function importButtonLabel(batch: ReviewImportBatch): string {
	return assessImportReadiness(batch).state === "unverified" ? "Import anyway" : "Import and start review";
}

/** The line above the import button, and whether it reads as good news. */
export function describeImportReadiness(batch: ReviewImportBatch, entries: string, matchedScenes: string): { ok: boolean; text: string } {
	const { state, suggestions, unmatched } = assessImportReadiness(batch);
	if (state === "ready") {
		return { ok: true, text: `${entries} ready · ${matchedScenes}` };
	}
	const repeated = batch.results.filter(result => result.verificationStatus === "multiple").length;
	if (repeated) {
		const count = repeated === 1 ? "One passage appears" : repeated + " passages appear";
		const missing = unmatched - repeated;
		const rest = missing > 0 ? " " + missing + " other " + (missing === 1 ? "suggestion needs" : "suggestions need") + " attention." : "";
		return { ok: false, text: count + " more than once." + rest + " Check where the feedback would go before importing." };
	}
	if (state === "unverified" && unmatched < suggestions) {
		const count = unmatched === 1 ? "1 suggestion needs" : `${unmatched} suggestions need`;
		return { ok: false, text: `No passage matched. ${count} attention. Check where the feedback would go before importing.` };
	}
	if (state === "partial") {
		return { ok: false, text: `${entries} · ${unmatched} did not match your manuscript. Check where the feedback would go before importing.` };
	}
	return {
		ok: false,
		text: `${suggestions === 1 ? "The suggestion does not match" : `None of the ${suggestions} suggestions matches`} your manuscript. Check where the feedback would go before importing.`,
	};
}

export interface AssignmentsImportAction {
	// False when the preview has nothing importable or when re-targeting must
	// happen first; the preview then offers the correction route instead.
	importable: boolean;
	label: string;
	// True when some parsed entry will not be written: an unresolved
	// suggestion or an unplaced memo. The label says "placed" so the author
	// knows the import is partial.
	partial: boolean;
}

export function describeAssignmentsImport(batch: ReviewImportBatch): AssignmentsImportAction {
	const partial =
		batch.unroutedMemos.length > 0 || batch.results.some((result) => !result.resolvedPath);
	return {
		importable: hasImportReadyGroup(batch) && !hasProposedCorrections(batch),
		label: partial ? "Import placed entries" : importButtonLabel(batch),
		partial,
	};
}
