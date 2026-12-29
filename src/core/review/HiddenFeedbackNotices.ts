import type { HiddenScene } from "../../services/ExternalReviewStore";

const SHOWN = 3;
const quoted = (items: readonly string[]): string => items.map((item) => `“${item}”`).join(items.length === 2 ? " and " : ", ");
const listed = (items: readonly string[]): string => items.length <= SHOWN ? quoted(items) : `${items.slice(0, SHOWN).map((item) => `“${item}”`).join(", ")} and ${items.length - SHOWN} more`;

/** Why feedback is hidden and what brings it back, one notice for each reason. */
export function hiddenFeedbackNotices(scenes: readonly HiddenScene[]): string[] {
	const of = (reason: HiddenScene["reason"]) => scenes.filter((scene, index) =>
		scene.reason === reason && scenes.findIndex((each) => each.reason === reason && each.path === scene.path && each.sceneId === scene.sceneId) === index);
	const notices: string[] = [];
	const changed = of("id"), missing = of("missing");
	if (changed.length === 1) notices.push(`Feedback is hidden because “${changed[0]!.path}” no longer has the scene ID “${changed[0]!.sceneId}”. Put the ID back to see it.`);
	if (changed.length > 1) notices.push(`Feedback is hidden because these notes no longer have the scene IDs it was saved with: ${listed(changed.map(({ path, sceneId }) => `${path}: ${sceneId}`))}. Put the IDs back to see it.`);
	if (missing.length === 1) notices.push(`Feedback is hidden because there is no note at “${missing[0]!.path}”. Move the note back, or archive the review if you deleted it.`);
	if (missing.length > 1) notices.push(`Feedback is hidden because there are no notes at ${listed(missing.map(({ path }) => path))}. Move the notes back, or archive the review if you deleted them.`);
	for (const { notes } of of("copies")) notices.push(`Feedback is hidden because these notes have the same scene ID: ${quoted(notes)}. It shows again once only one of them has it.`);
	for (const path of new Set(of("place").map((scene) => scene.path))) notices.push(`Feedback is hidden because more than one reviewed scene was saved at the same place: “${path}”. Archive the review if you no longer need it.`);
	return notices;
}

/** Says each notice once, until it changes. Returns whether what is hidden changed. `read` gives null while the reviews are not read yet. */
export function hiddenFeedbackReporter(read: () => readonly HiddenScene[] | null, say: (notice: string) => void): () => boolean {
	let said: string[] = [];
	return () => {
		const scenes = read();
		if (!scenes) return false;
		const before = said;
		said = hiddenFeedbackNotices(scenes);
		for (const notice of said) if (!before.includes(notice)) say(notice);
		return said.join("\n") !== before.join("\n");
	};
}

/** Leaves out copies the author was already told about because they lock another review: the same notes, the same remedy. */
export function withoutToldCopies(scenes: readonly HiddenScene[], told: readonly (readonly string[])[]): HiddenScene[] {
	const lists = told.map((notes) => notes.join("\n"));
	return scenes.filter(({ reason, notes }) => reason !== "copies" || !lists.includes(notes.join("\n")));
}
