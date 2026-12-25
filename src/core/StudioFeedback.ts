import { studioAgenda, type StudioFeedback } from "./StudioReview";

// Editors and readers supply plain feedback, never Markdown tasks, routing fields,
// a reviewer identity or a proposed change to the manuscript.
function plain(value: string): string {
	return value.replace(/\s+/g, " ").trim().replace(/\[/g, "［").replace(/\]/g, "］")
		.replace(/</g, "＜").replace(/>/g, "＞").replace(/`/g, "ˋ").replace(/%%/g, "％％")
		.replace(/#(?=[\p{L}\p{M}\p{N}_/-])/gu, "＃").replace(/:\/\//g, "：//").replace(/\bwww\./gi, "www．");
}

export function feedbackAgenda(feedback: StudioFeedback, book: string, reader = false) {
	const reviewer = reader ? "Community readers" : plain(feedback.reviewer);
	if (!reviewer) throw new Error("The AI feedback needs a model name.");
	const items = feedback.items.map(item => {
		if (!/^[a-f0-9-]{36}$/.test(item.id) || item.kind !== "comment" || !plain(item.answer) || !plain(item.note)) {
			throw new Error("Check the selected author notes and replies.");
		}
		return { ...item, tags: [], note: plain(item.note) + (reader ? " — " : " — AI feedback · ") + plain(item.answer) };
	});
	const pass = { folder: feedback.folder, title: reader ? "Reader feedback" : "Studio feedback", author: reviewer, items };
	return studioAgenda(pass, book, items, reader ? "beta-reader" : "ai-editor");
}
