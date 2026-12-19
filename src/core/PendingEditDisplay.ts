// Only the leading brief is metadata. Keep the original line for navigation,
// planning locators and completion, and preserve other scene references.
const BRIEF = /^\s*\\?"?\[\[(Inquiry Brief — [^\]|\r\n]+|IB-\d{6}(?:-\d{4}(?:-[a-z0-9]+)?)?)(?:\|[^\]\r\n]*)?\]\](?:\\?")?\s*/i;

export function inquirySource(line: string) {
	const match = BRIEF.exec(line);
	return match ? { target: match[1]!.trim(), action: line.slice(match[0].length) } : null;
}

export function readableLinks(text: string): string {
	return text.replace(/\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\]\]/g, (_, target: string, alias?: string) =>
		alias?.trim() || target.trim().split("/").pop()?.replace(/\.md$/i, "") || target.trim());
}

export function pendingEditAction(text: string, sceneTitle?: string): string {
	const source = inquirySource(text);
	if (!source) return readableLinks(text.trim());
	// Older actions explicitly delimit the scene number. Newer ones use
	// a bare S-number, which can also refer to a different scene in the prose.
	let action = source.action.replace(/^(?:—|–|--?)\s*(?:(?:S|Scene\s+)\d+\s*(?:—|–|--?)\s*)?/i, "").trim();
	const label = /^S(\d+)\s+(.+)$/i.exec(action);
	const scene = /^\s*S?(\d+)\b/i.exec(sceneTitle ?? "");
	if (label && scene && Number(label[1]) === Number(scene[1])) action = label[2]!.trim();
	return readableLinks(action) || "Review the brief";
}

export function pendingEditLabel(text: string, sceneTitle?: string): string {
	const action = pendingEditAction(text, sceneTitle);
	return inquirySource(text) ? "Inquiry · " + action : action;
}
