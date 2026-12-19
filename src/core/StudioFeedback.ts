import { buildAnchorFragments, formatAnchorBody } from "./EditorialismParser";
import { localDate } from "./planning/RevisionPlan";
import { sceneNumberFromName } from "./SceneRelevance";
import type { StudioFeedback } from "./StudioReview";

// The model supplies plain feedback, never Markdown tasks, routing fields,
// a reviewer identity or a proposed change to the manuscript.
function plain(value: string): string {
	return value.replace(/\s+/g, " ").trim().replace(/\[/g, "［").replace(/\]/g, "］")
		.replace(/</g, "＜").replace(/>/g, "＞").replace(/`/g, "ˋ").replace(/%%/g, "％％");
}

export function feedbackAgenda(feedback: StudioFeedback, book: string) {
	const reviewer = plain(feedback.reviewer);
	if (!reviewer) throw new Error("The AI feedback needs a model name.");
	const now = new Date();
	const day = localDate(now);
	const title = "Studio feedback · " + day + " " + [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, "0")).join(".");
	const lines = ["---", "type: editorialism", "title: " + JSON.stringify(title), "book: " + JSON.stringify(book),
		"reviewer: " + JSON.stringify(reviewer), "reviewer_type: ai-editor", "status: in-progress", "created: " + day,
		"---", "", "# " + title, "", "## Writing Studio"];
	for (const item of feedback.items) {
		const scene = sceneNumberFromName(item.path.split("/").pop() ?? "");
		if (scene === null) throw new Error("Number the scene before importing AI feedback into Editorialist.");
		if (!/^[a-f0-9-]{36}$/.test(item.id) || item.kind !== "comment" || !plain(item.answer) || !plain(item.note)) {
			throw new Error("Check the selected author notes and AI replies.");
		}
		lines.push(`- [ ] ${plain(item.note)} — AI feedback · ${plain(item.answer)} [scope:: ${scene}] [studio:: ${item.id}]`);
		if (item.quote) {
			const fragments = buildAnchorFragments(item.quote.replace(/^["“]+|["”]+$/g, ""));
			if (!fragments) throw new Error("This passage could not be anchored. Check the quotation in Studio.");
			lines.push("  - [ ] " + formatAnchorBody(String(scene), fragments));
		}
	}
	return { content: lines.join("\n") + "\n", title, book, reviewer };
}
