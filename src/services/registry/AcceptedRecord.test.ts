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
		all: () => store.getSession()!.suggestions,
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

	it.each([
		["an apostrophe", "The rain fell. I don't know.", "I don't know.", "I don’t know."],
		["a dash", "The rain fell. Wait -- no.", "Wait -- no.", "Wait — no."],
		["quotes in a longer passage", "The rain fell. She said \"go\" and left.", "She said \"go\" and left.", "She said “go” and left."],
		["the author's italics", "The rain fell. It was *late* now.", "It was *late* now.", "It was late now."],
	])("opens again when a change to only %s is put back without the plugin", async (_name, prose, original, revised) => {
		const { note, before, run } = await acceptFirst(prose, `=== EDIT ===\nOriginal: ${original}\nRevised: ${revised}`);
		expect(start(note, run.save()).first().status).toBe("accepted");
		note.text = before;
		expect(start(note, run.save()).first().status).toBe("pending");
	});

	describe("an edit of only punctuation or italics", () => {
		const entry = (original: string, revised: string) => `=== EDIT ===\nOriginal: ${original}\nRevised: ${revised}`;
		const PLAIN: [string, string, string, string] = ["an apostrophe", "I don't know.", "I don't know.", "I don’t know."];
		const EDITS: [string, string, string, string][] = [
			PLAIN,
			["an apostrophe beside carried italics", "I don't *really* know.", "I don't really know.", "I don’t really know."],
			["a dash beside carried bold", "Wait -- **no** more.", "Wait -- no more.", "Wait — no more."],
			["an apostrophe in a passage in italics", "*I don't know.*", "I don't know.", "I don’t know."],
			["quotes, one pair only", "\"Go,\" she said, and he didn't.", "\"Go,\" she said, and he didn't.", "“Go,” she said, and he didn't."],
			["quotes that the reviewer saw as curly", "\"I don't,\" she -- they -- said.", "“I don't,” she -- they -- said.", "“I don't,” she — they — said."],
			["italics taken off", "It was *late* now.", "It was *late* now.", "It was late now."],
			["italics put on", "It was late now.", "It was late now.", "It was *late* now."],
			["italics made bold", "It was *late* now.", "It was *late* now.", "It was **late** now."],
		];
		const later: [string, (prose: string) => string][] = [
			["as it was", (prose) => prose],
			["with italics added on another word", (prose) => prose.replace(/\b(know|more|she|now)\b/, "_$1_")],
			["with text added around it", (prose) => `He left.\n\n${prose} He slept.`],
		];
		it.each(EDITS.flatMap(([name, prose, original, revised]) => later.map(([change, write]) => ({ name, change, prose, original, revised, write }))))("$name, $change: stays accepted, and opens again when it is put back", async ({ prose, original, revised, write }) => {
			const { note, before, run } = await acceptFirst(prose, entry(original, revised));
			const later = (text: string) => { const at = text.indexOf("\n\n```"); return write(text.slice(0, at)) + text.slice(at); };
			note.text = later(note.text);
			const next = start(note, run.save());
			expect(next.first().status).toBe("accepted");
			await next.sync();
			expect(start(note, next.save()).first().status).toBe("accepted");
			note.text = later(before);
			expect(start(note, run.save()).first().status).not.toBe("accepted");
		});
	});

	describe("an edit added next to a paragraph", () => {
		const added = (directive: string, body = "The door closed.") => `=== EDIT ===\nOriginal: (scene)\nRevised: (${directive}) ${body}`;
		// The scene's own text, which the author goes on writing in without the plugin.
		const write = (note: { text: string }, change: (prose: string) => string) => {
			const at = note.text.indexOf("\n\n```");
			note.text = change(note.text.slice(0, at)) + note.text.slice(at);
		};
		const LONG = "The door closed behind them with a long slow groan and nobody spoke.";

		it.each([
			["a paragraph written after an append", "append", undefined, (prose: string) => `${prose}\n\nHe slept.`],
			["a paragraph written between the scene and an append", "append", undefined, (prose: string) => prose.replace("\n\nThe door", "\n\nHe slept.\n\nThe door")],
			["a paragraph written before a prepend", "prepend", undefined, (prose: string) => `He slept.\n\n${prose}`],
			["a paragraph written after an insert", "insert after rain", undefined, (prose: string) => prose.replace("closed.", "closed.\n\nHe slept.")],
			["a new paragraph that the insert's own words match first", "insert after rain", undefined, (prose: string) => `More rain.\n\n${prose}`],
			["the paragraph it went next to rewritten", "append", undefined, (prose: string) => prose.replace("She left.", "She went home at last.")],
			["quotes and dashes changed in it", "append", "“Go,” he said — twice.", (prose: string) => `${prose.replace("“Go,” he said — twice.", "\"Go,\" he said -- twice.")}\n\nHe slept.`],
			["a word of it changed", "append", LONG, (prose: string) => prose.replace("slow", "low")],
		])("stays accepted with %s", async (_name, directive, body, change) => {
			const { note, run } = await acceptFirst("The rain fell.\n\nShe left.", added(directive, body));
			write(note, change);
			const next = start(note, run.save());
			expect(next.first().status).toBe("accepted");
			await next.sync();
			expect(start(note, next.save()).first().status).toBe("accepted");
		});

		it("stays accepted when the same words also stood elsewhere", async () => {
			const { note, run } = await acceptFirst("The door closed.\n\nThe rain fell.\n\nShe left.", added("append"));
			expect(start(note, run.save()).first().status).toBe("accepted");
			write(note, (prose) => `${prose}\n\nHe slept.`);
			expect(start(note, run.save()).first().status).toBe("accepted");
		});

		it("shows where it went in, not the scene's new last paragraph", async () => {
			const { note, run } = await acceptFirst("The rain fell.\n\nShe left.", added("append"));
			write(note, (prose) => `${prose}\n\nHe slept.`);
			const target = getSuggestionPrimaryTarget(start(note, run.save()).first());
			expect(note.text.slice(target?.startOffset, target?.endOffset)).toBe("She left.\n\nThe door closed.");
		});

		it.each([["append"], ["prepend"]])("keeps two accepted %s edits in one scene", async (directive) => {
			const note = { text: `The rain fell.\n\nShe left.\n\n${block(`${added(directive)}\n\n${added(directive, "He slept.")}`)}` };
			const run = start(note);
			await run.machine.applySuggestionsAsBatch(run.all().map((item) => item.id));
			const next = start(note, run.save());
			expect(next.all().map((item) => item.status)).toEqual(["accepted", "accepted"]);
		});

		it.each([
			["is taken out", "The rain fell.\n\nShe left.", (_prose: string, before: string) => before],
			["is taken out and the scene goes on", "The rain fell.\n\nShe left.", (_prose: string, before: string) => `${before}\n\nHe slept.`],
			["is taken out and the paragraph it went next to is rewritten", "The rain fell.\n\nShe left.", (_prose: string, before: string) => before.replace("She left.", "He slept.")],
			["is taken out and the same words stand elsewhere", "The door closed.\n\nThe rain fell.\n\nShe left.", (_prose: string, before: string) => before],
		])("opens again when it %s without the plugin", async (_name, prose, change) => {
			const { note, run } = await acceptFirst(prose, added("append"));
			write(note, (text) => change(text, prose));
			expect(start(note, run.save()).first().status).toBe("pending");
		});
	});

	it("opens again after Undo for an edit added at the end", async () => {
		const { note, before, run } = await acceptFirst("The rain fell.\n\nShe left.", "=== EDIT ===\nOriginal: (end)\nRevised: (append) The door closed.");
		note.text = before;
		expect(start(note, run.save()).first().status).toBe("pending");
	});

	it("opens again when an insert is taken out with the words that placed it", async () => {
		const { note, before, run } = await acceptFirst("The rain fell.\n\nShe left.", "=== EDIT ===\nOriginal: (scene)\nRevised: (insert after rain) The door closed.");
		const accepted = note.text;
		note.text = before.replace("rain", "snow");
		expect(start(note, run.save()).first().status).not.toBe("accepted");
		note.text = accepted.replace("rain", "snow");
		expect(start(note, run.save()).first().status).toBe("accepted");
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
