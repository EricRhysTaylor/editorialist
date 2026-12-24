// An accepted suggestion must still be accepted when its scene is read again
// from the saved data alone, as after a restart, without the acceptance
// outliving an undo the plugin never saw.
import { TFile } from "obsidian";
import { describe, expect, it } from "vitest";
import { getSuggestionPrimaryTarget } from "../../core/OperationSupport";
import { MatchEngine } from "../../core/MatchEngine";
import { ReviewStateMachine } from "../../core/review/ReviewStateMachine";
import type { ReviewStateMachineHost } from "../../core/review/ReviewStateMachineHost";
import { createReviewBlock } from "../../core/ReviewBlockFormat";
import { ReviewEngine } from "../../core/ReviewEngine";
import { SuggestionParser } from "../../core/SuggestionParser";
import type { ReviewSession } from "../../models/ReviewSuggestion";
import { ContributorDirectory } from "../../state/ContributorDirectory";
import { ReviewStore } from "../../state/ReviewStore";
import { ReviewRegistryService } from "../ReviewRegistryService";

const PATH = "Scene.md";

const block = (entry: string) => createReviewBlock(`Reviewer: QA Editor\nBatchId: b1\nImportedBy: Editorialist\n${entry}`);

// One run of the plugin over a note, started from the saved data of the last.
function start(note: { text: string }, saved?: unknown) {
	const file = new TFile();
	file.path = PATH;
	file.basename = "Scene";
	file.extension = "md";
	file.stat = { ctime: 1, mtime: 1, size: 1 };
	const app = {
		vault: {
			configDir: ".obsidian",
			adapter: { exists: async () => false, read: async () => "" },
			getMarkdownFiles: () => [file],
			getAbstractFileByPath: (path: string) => path === PATH ? file : null,
			cachedRead: async () => note.text,
		},
		metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
		workspace: { getLeavesOfType: () => [] },
	} as unknown as ConstructorParameters<typeof ReviewRegistryService>[0];
	const directory = new ContributorDirectory();
	const engine = new ReviewEngine(new SuggestionParser(directory), new MatchEngine());
	const service = new ReviewRegistryService(app, engine, directory, async () => undefined, () => note.text);
	if (saved) service.load(saved as Parameters<typeof service.load>[0]);
	const store = new ReviewStore();
	const read = (previous: ReviewSession | null = null) => service.applyPersistedReviewState(engine.buildSession(PATH, note.text, previous));
	store.setSession(read(), null);
	const editor = {
		offsetToPos: (offset: number) => offset,
		getValue: () => note.text,
		replaceRange: (text: string, from: number, to: number) => { note.text = note.text.slice(0, from) + text + note.text.slice(to); },
		setSelection: () => {}, scrollIntoView: () => {}, focus: () => {},
	};
	const host = {
		store,
		registry: service,
		getReviewNoteContext: () => ({ filePath: PATH, text: note.text, view: { editor } }),
		getSuggestionById: (id: string) => store.getSession()?.suggestions.find((item) => item.id === id) ?? null,
		canAcceptSuggestion: () => true,
		getCurrentSessionTrackingContext: () => ({ sessionId: "b1", sessionStartedAt: 1 }),
		refreshSessionAfterAcceptedEdit: (session: ReviewSession, id: string) => {
			store.replaceSuggestions(engine.refreshSuggestions(note.text, session.suggestions.map((item) => item.id === id ? { ...item, status: "accepted" as const } : item)));
		},
		resyncSessionForActiveNote: () => store.setSession(read(store.getSession()), null),
		setLastAppliedChange: () => {}, getLastAppliedChange: () => null,
		notify: () => {}, setActiveHighlight: () => {}, syncActiveEditorDecorations: () => {},
	} as unknown as ReviewStateMachineHost;
	return {
		service,
		machine: new ReviewStateMachine(host),
		first: () => store.getSession()!.suggestions[0]!,
		sync: () => service.syncReviewerSignalsForSession(store.getSession()),
		save: () => JSON.parse(JSON.stringify(service.buildPluginData([]))) as unknown,
	};
}

async function acceptFirst(prose: string, entry: string) {
	const note = { text: `${prose}\n\n${block(entry)}` };
	const before = note.text;
	const run = start(note);
	await run.machine.applySuggestionById(run.first().id);
	expect(note.text).not.toBe(before);
	expect(run.first().status).toBe("accepted");
	return { note, before, run };
}

const EDIT = "=== EDIT ===\nOriginal: She grinned widely.\nRevised: She smiled.";

describe("an accepted suggestion after a restart", () => {
	it.each([
		["an edit whose new wording is also elsewhere", "She smiled. The rain fell. She grinned widely.", EDIT],
		["a cut", "The rain fell. She grinned widely.", "=== CUT ===\nTarget: She grinned widely."],
		["a cut with a similar passage left", "She grinned wildly at him. The rain fell. She grinned widely at him.", "=== CUT ===\nTarget: She grinned widely at him."],
		["a condense by its first and last words that keeps both", "The rain fell hard on the town all day and stopped at dusk. The end.", "=== CONDENSE ===\nTarget: \"The rain fell\" → \"stopped at dusk.\"\nSuggestion: The rain fell and stopped at dusk."],
		["a condense by its first and last words that drops both", "Rain. The rain fell hard on the town all day and stopped at dusk. Rain. The end.", "=== CONDENSE ===\nTarget: \"The rain fell\" → \"stopped at dusk.\"\nSuggestion: Rain."],
		["an edit added at the end", "The rain fell.\n\nShe left.", "=== EDIT ===\nOriginal: (end)\nRevised: (append) The door closed."],
	])("stays accepted: %s", async (_name, prose, entry) => {
		const { note, run } = await acceptFirst(prose, entry);
		const next = start(note, run.save());
		expect(next.first().status).toBe("accepted");
		await next.sync();
		expect(start(note, next.save()).first().status).toBe("accepted");
	});

	it("keeps the card's place in the note", async () => {
		const { note, run } = await acceptFirst("She smiled. The rain fell. She grinned widely.", EDIT);
		const target = getSuggestionPrimaryTarget(start(note, run.save()).first());
		expect(note.text.slice(target?.startOffset, target?.endOffset)).toBe("She smiled.");
	});

	it("keeps a Writing Studio Cut's accepted record", async () => {
		const { note, run } = await acceptFirst("The rain fell. She grinned widely.", "=== CUT ===\nStudioId: 5b0f7a52-3a0e-4d6e-9a55-0f8a0d1c2b3e\nTarget: \"She grinned widely.\"");
		const id = run.first().source.studioId!;
		expect(id).toBeTruthy();
		const next = start(note, run.save());
		await next.sync();
		expect(next.service.getStudioDecision(PATH, "b1", id)).toBe("accepted");
	});

	it("opens again when the author puts the old text back without the plugin", async () => {
		const { note, before, run } = await acceptFirst("She smiled. The rain fell. She smiled. She grinned widely.", EDIT);
		note.text = before;
		const next = start(note, run.save());
		expect(next.first().status).toBe("pending");
		await next.sync();
		// It is open again, so rewriting the passage by hand must not bring the acceptance back.
		note.text = before.replace("She grinned widely.", "He left.");
		expect(start(note, next.save()).first().status).toBe("unresolved");
	});

	it("opens again after Undo", async () => {
		const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${block(EDIT)}` };
		const run = start(note);
		const batch = await run.machine.applySuggestionsAsBatch([run.first().id]);
		expect(await run.machine.undoAppliedBatch(batch!)).toBe(true);
		expect(run.first().status).toBe("pending");
		expect(start(note, run.save()).first().status).toBe("pending");
	});

	it("opens again after Undo for an edit added at the end", async () => {
		const { note, before, run } = await acceptFirst("The rain fell.\n\nShe left.", "=== EDIT ===\nOriginal: (end)\nRevised: (append) The door closed.");
		note.text = before;
		expect(start(note, run.save()).first().status).toBe("pending");
	});

	it("gives way to a later decision", async () => {
		const { note, run } = await acceptFirst("The rain fell.\n\nShe left.", "=== EDIT ===\nOriginal: (end)\nRevised: (append) The door closed.");
		await run.service.persistReviewDecision(PATH, run.first(), "rejected");
		expect(start(note, run.save()).first().status).not.toBe("accepted");
		await run.service.clearPersistedReviewDecision(PATH, run.first());
		expect(Object.keys(run.service.buildPluginData([]).reviewDecisionIndex)).toHaveLength(0);
	});

	it("is not assumed for a suggestion the author never accepted", () => {
		const note = { text: `She smiled. The rain fell. She smiled.\n\n${block(EDIT)}` };
		expect(start(note).first().status).not.toBe("accepted");
	});
});
