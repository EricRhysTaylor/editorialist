import { pendingWorkTitle } from "./WorkPresentation";
import { needsDecision } from "../DirectiveText";
import { isEditorialismActive, type Editorialism } from "../../models/Editorialism";
import type { PendingEditsSession } from "../../models/PendingEditSegment";
import type { ReviewSession } from "../../models/ReviewSuggestion";
import { splitFieldLines } from "../PendingEditsSegments";
import { estimateEditorialismEffort, type EffortParams } from "../EffortEstimate";
import type { WorkCandidate } from "./RevisionPlan";

export function pendingWork(session: PendingEditsSession): WorkCandidate[] {
	return session.scenes.flatMap((scene) => splitFieldLines(scene.rawField).filter((line) => line.trim()).map((line) => ({
		kind: "pending", path: scene.scenePath, locator: line.trim(), title: pendingWorkTitle(line, scene.sceneTitle), detail: scene.sceneTitle, complete: false, deferred: false,
	})));
}
export function directiveWork(document: Editorialism, params: EffortParams): WorkCandidate[] {
	return document.sections.flatMap((section) => section.items.map((item) => ({
		kind: "directive", path: document.filePath, inactive: !isEditorialismActive(document),
		// Status and line position can change without changing the instruction.
		locator: JSON.stringify([section.heading, item.text, item.scope?.raw ?? ""]),
		sceneOrder: item.scope?.raw ?? document.title,
		title: item.text, detail: [document.title, document.reviewer, item.scope?.raw].filter(Boolean).join(" · "),
		complete: item.status === "done", deferred: item.status === "deferred", line: item.lineIndex,
		...(needsDecision(item) ? { decision: item.decision !== undefined ? "made" as const : "needed" as const } : {}),
		suggestedMinutes: estimateEditorialismEffort({ ...document, sections: [{ ...section, items: [{ ...item, status: "open" }] }] }, params).totalMinutes,
	})));
}
export function batchWork(session: ReviewSession): WorkCandidate[] {
	const ids = new Set([...session.suggestions, ...session.memos].map((item) => item.source.batchId).filter((id): id is string => Boolean(id)));
	return [...ids].map((id) => {
		const suggestions = session.suggestions.filter((item) => item.source.batchId === id);
		const memos = session.memos.filter((item) => item.source.batchId === id);
		const remaining = suggestions.filter((item) => !["accepted", "rejected", "rewritten"].includes(item.status));
		return { kind: "batch", path: session.notePath, locator: id,
			sceneOrder: session.notePath.split("/").pop(),
			// Planning heuristic only, shown as estimated and editable before applying.
			suggestedMinutes: remaining.length * 5 + memos.length * 15,
			title: `Review ${session.notePath.split("/").pop()?.replace(/\.md$/i, "") ?? session.notePath}`,
			detail: `${[...new Set([...suggestions, ...memos].map((item) => item.contributor.displayName))].join(", ")} · ${remaining.length} ${remaining.length === 1 ? "suggestion" : "suggestions"} remaining${memos.length ? ` · ${memos.length} ${memos.length === 1 ? "note" : "notes"}` : ""}`,
			// A batch is finished when every suggestion is decided, the same rule
			// the sweep uses — its memos are advisory and ride along with it.
			// Requiring memos to be "done" (they have no such state) meant a
			// batch with a single memo could never finish. A memo-only batch has
			// nothing to decide, so it stays open until its planned session is
			// finished explicitly.
			complete: suggestions.length > 0 && remaining.length === 0,
			deferred: remaining.some((item) => item.status === "deferred"),
		};
	});
}
