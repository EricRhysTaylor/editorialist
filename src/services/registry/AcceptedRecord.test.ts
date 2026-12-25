// An accepted suggestion must still be accepted when its scene is read again
// from the saved data alone, as after a restart, without the acceptance
// outliving an undo the plugin never saw.
import { TFile } from "obsidian";
import { describe, expect, it } from "vitest";
import { getSuggestionPrimaryTarget } from "../../core/OperationSupport";
import { MatchEngine } from "../../core/MatchEngine";
import { ReviewStateMachine } from "../../core/review/ReviewStateMachine";
import { computeNoteTextFingerprint } from "../../core/review/SessionAxis";
import type { ReviewStateMachineHost } from "../../core/review/ReviewStateMachineHost";
import { createReviewBlock } from "../../core/ReviewBlockFormat";
import { ReviewEngine } from "../../core/ReviewEngine";
import { sameEdit } from "../../core/StudioReview";
import { SuggestionParser } from "../../core/SuggestionParser";
import type { ReviewSession } from "../../models/ReviewSuggestion";
import { ReviewBatchProcessor, type ReviewBatchProcessorHost } from "../../orchestrators/ReviewBatchProcessor";
import { ContributorDirectory } from "../../state/ContributorDirectory";
import { ReviewStore } from "../../state/ReviewStore";
import { ReviewRegistryService } from "../ReviewRegistryService";

const PATH = "Scene.md";

const block = (entry: string, batchId = "b1") => createReviewBlock(`Reviewer: QA Editor\nBatchId: ${batchId}\nImportedBy: Editorialist\n${entry}`);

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
			getAbstractFileByPath: (path: string) => path === file.path ? file : null,
			cachedRead: async () => note.text,
		},
		metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
		workspace: { getLeavesOfType: () => [] },
	} as unknown as ConstructorParameters<typeof ReviewRegistryService>[0];
	const saves: unknown[] = [];
	const directory = new ContributorDirectory();
	const engine = new ReviewEngine(new SuggestionParser(directory), new MatchEngine());
	let failing = false;
	let failingOnce = false;
	const service = new ReviewRegistryService(app, engine, directory, async () => {
		if (failing || failingOnce) { failingOnce = false; throw new Error("disk full"); }
		saves.push(JSON.parse(JSON.stringify(service.buildPluginData([]))));
	}, () => note.text);
	if (saved) service.load(saved as Parameters<typeof service.load>[0]);
	const store = new ReviewStore();
	const read = (previous: ReviewSession | null = null) => service.applyPersistedReviewState(engine.buildSession(file.path, note.text, previous));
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
		getReviewNoteContext: () => ({ filePath: file.path, text: note.text, view: { editor } }),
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
		saves,
		machine: new ReviewStateMachine(host),
		rebuild: () => store.setSession(read(store.getSession()), null),
		session: () => store.getSession(),
		all: () => store.getSession()!.suggestions,
		first: () => store.getSession()!.suggestions[0]!,
		path: () => file.path,
		rename: async (path: string) => { const old = file.path; file.path = path; await service.renameNotePath(old, path); store.renameNotePath(old, path); },
		/** Another note was opened, and this one again. */
		reopen: () => store.setSession(read(), null),
		failSaves: (fail: boolean) => { failing = fail; },
		failNextSave: () => { failingOnce = true; },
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

const CUT = "=== CUT ===\nTarget: The rain fell.";
const MOVE = "=== MOVE ===\nTarget: She left.\nAfter: He sat.";
const edit = (original: string, revised: string) => `=== EDIT ===\nOriginal: ${original}\nRevised: ${revised}`;
const added = (directive: string, body = "The door closed.") => edit("(scene)", `(${directive}) ${body}`);

// Changes the scene's own text, as an author writing on without the plugin.
function write(note: { text: string }, change: (prose: string) => string): void {
	const at = note.text.indexOf("\n\n```");
	note.text = change(note.text.slice(0, at)) + note.text.slice(at);
}

// Accepted through two restarts, with the sync that follows each.
async function expectAccepted(note: { text: string }, saved: unknown): Promise<unknown> {
	const next = start(note, saved);
	expect(next.first().status).toBe("accepted");
	await next.sync();
	const again = start(note, next.save());
	expect(again.first().status).toBe("accepted");
	return again.save();
}

// A review block an AI wrote into the note: it has no batch until it is formalized.
const raw = (entry: string) => createReviewBlock(`Reviewer: QA Editor\n${entry}`);

async function formalize(note: { text: string }, run: ReturnType<typeof start>, record: () => Promise<void> = async () => undefined): Promise<void> {
	const importEngine = {
		inspectBatch: async () => ({ batchId: "b7", createdAt: 1, summary: { totalSuggestions: 1 }, results: [], groups: [] }),
	};
	const editor = {
		getValue: () => note.text,
		offsetToPos: (offset: number) => offset,
		// The panel is rebuilt as the note changes.
		replaceRange: (text: string, from: number, to: number) => { note.text = note.text.slice(0, from) + text + note.text.slice(to); run.rebuild(); },
	};
	const context = () => ({ filePath: run.path(), text: note.text, view: { file: { path: run.path(), basename: "Scene" }, editor } });
	await new ReviewBatchProcessor({
		app: { vault: { getAbstractFileByPath: () => null } },
		getActiveNoteContext: context,
		getNoteContextByPath: context,
		getImportEngine: () => importEngine,
		persistContributorProfilesIfNeeded: async () => undefined,
		findDuplicateSweep: () => null,
		recordImportedBatch: record,
		saveRawAcceptances: (...args: Parameters<typeof run.service.saveRawAcceptances>) => run.service.saveRawAcceptances(...args),
	} as unknown as ReviewBatchProcessorHost).formalizeAuthoredReviewBlockInActiveNote(false);
}

// What 3.8.1 does, checked by running this same table on it: entries with the
// same words share the last decision, whichever block they are in.
describe("a rejection, deferral or rewrite is shared as in 3.8.1", () => {
	const layouts: Array<[string, string, boolean]> = [
		["one entry", block(EDIT), false],
		["two equal entries", block(`${EDIT}\n\n${EDIT}`), false],
		["two passes", `${block(EDIT)}\n\n${block(EDIT, "b2")}`, false],
		["one raw entry", raw(EDIT), true],
		["two equal raw entries", raw(`${EDIT}\n\n${EDIT}`), true],
		["a pass and a raw block", `${block(EDIT)}\n\n${raw(EDIT)}`, true],
	];
	const cases = layouts.flatMap(([name, blocks, isRaw]) => (["rejected", "deferred", "rewritten"] as const).map((status) => ({ name, blocks, isRaw, status })));
	it.each(cases)("$status, $name", async ({ blocks, isRaw, status }) => {
		const note = { text: `The rain fell. She grinned widely.\n\n${blocks}` };
		const run = start(note);
		const count = run.all().length;
		const later = status === "rejected" ? "deferred" : "rejected";
		const shown = (saved: unknown) => start(note, saved).all().map((item) => item.status);
		const decide = async (at: number, to: typeof status) => run.service.persistReviewDecision(PATH, run.all()[at]!, to, { sessionId: "b1" });
		await decide(count - 1, status);
		expect(shown(run.save())).toEqual(Array(count).fill(status));
		await decide(0, later);
		expect(shown(run.save())).toEqual(Array(count).fill(later));
		await decide(count - 1, status);
		if (isRaw) await formalize(note, run);
		expect(shown(run.save())).toEqual(Array(count).fill(status));
	});
});

// The data file can't be written once, and can again right after. The edit is in the note by then.
describe("an accepted suggestion whose save fails once", () => {
	const cases: [string, string, string][] = [
		["an addition at the end", "The rain fell.\n\nShe left.", added("append")],
		["an addition at the start", "The rain fell.\n\nShe left.", added("prepend")],
		["an edit", "The rain fell. She grinned widely.", EDIT],
		["a cut", "The rain fell. She grinned widely.", CUT],
	];
	it.each(cases)("is in the data last written: %s", async (_name, prose, entry) => {
		const note = { text: `${prose}\n\n${block(entry)}` };
		const run = start(note);
		await run.service.syncSceneInventory();
		const written = run.saves.length;
		run.failNextSave();
		await run.machine.applySuggestionById(run.first().id);
		expect(run.first().status).toBe("accepted");
		expect(run.saves.length).toBeGreaterThan(written);
		// A restart reads what was last written.
		const next = start(note, run.saves.at(-1));
		expect(next.first().status).toBe("accepted");
		await next.sync();
		expect(start(note, next.save()).first().status).toBe("accepted");
	});

	it("is written by the scene's next reading when the second save fails too", async () => {
		const note = { text: `The rain fell.\n\nShe left.\n\n${block(added("append"))}` };
		const run = start(note);
		run.failSaves(true);
		await run.machine.applySuggestionById(run.first().id);
		expect(run.saves).toEqual([]);
		run.failSaves(false);
		await run.service.syncSceneInventoryForSession(run.session());
		expect(start(note, run.saves.at(-1)).first().status).toBe("accepted");
		// Nothing is owed after that.
		const written = run.saves.length;
		await run.service.syncSceneInventoryForSession(run.session());
		expect(run.saves.length).toBe(written);
	});
});

describe("an accepted suggestion after a restart", () => {
	it.each([
		["an edit whose new wording is also elsewhere", "She smiled. The rain fell. She grinned widely.", EDIT],
		["a cut", "The rain fell. She grinned widely.", "=== CUT ===\nTarget: She grinned widely."],
		["a cut with a similar passage left", "She grinned wildly at him. The rain fell. She grinned widely at him.", "=== CUT ===\nTarget: She grinned widely at him."],
		["a condense by its first and last words that keeps both", "The rain fell hard on the town all day and stopped at dusk. The end.", "=== CONDENSE ===\nTarget: \"The rain fell\" → \"stopped at dusk.\"\nSuggestion: The rain fell and stopped at dusk."],
		["a condense by its first and last words that drops both", "Rain. The rain fell hard on the town all day and stopped at dusk. Rain. The end.", "=== CONDENSE ===\nTarget: \"The rain fell\" → \"stopped at dusk.\"\nSuggestion: Rain."],
		["a cut with the same words in other quotes left", "I don’t know. The rain fell. I don't know.", "=== CUT ===\nTarget: I don't know."],
		["a move", "He sat.\n\nThe rain fell.\n\nShe left.", MOVE],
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

	const LONG = "The door closed behind them with a long slow groan and nobody spoke.";
	const RED = "The rain fell.\n\nHe closed the red door.";
	// Each one reopened, or was offered again, in an earlier version of this check.
	const CASES: { name: string; prose: string; entry: string; later?: (prose: string) => string }[] = [
		{ name: "an edit whose new wording is also elsewhere", prose: "She smiled. The rain fell. She smiled. She grinned widely.", entry: EDIT },
		{ name: "a cut", prose: "The rain fell. She grinned widely.", entry: "=== CUT ===\nTarget: She grinned widely." },
		{ name: "a cut with the same words in other quotes left", prose: "I don’t know. The rain fell. I don't know.", entry: "=== CUT ===\nTarget: I don't know." },
		{ name: "a condense by its first and last words", prose: "The rain fell hard on the town all day and stopped at dusk. The end.", entry: "=== CONDENSE ===\nTarget: \"The rain fell\" → \"stopped at dusk.\"\nSuggestion: The rain fell and stopped at dusk.", later: (prose) => prose.replace("and stopped", "then stopped") },
		{ name: "an expand with an added word changed", prose: "He sat. She left. The rain fell.", entry: `=== EXPAND ===\nTarget: She left.\nSuggestion: She left. ${LONG}`, later: (prose) => prose.replace("slow", "low") },
		{ name: "an edit with an added word changed", prose: "He sat. She left. The rain fell.", entry: edit("She left.", `She left. ${LONG}`), later: (prose) => prose.replace("slow", "low") },
		{ name: "a move with a paragraph written in between", prose: "He sat.\n\nThe rain fell.\n\nShe left.", entry: MOVE, later: (prose) => prose.replace("He sat.", "He sat.\n\nHe slept.") },
		{ name: "an apostrophe", prose: "The rain fell. I don't know.", entry: edit("I don't know.", "I don’t know."), later: (prose) => prose.replace("know", "*know*") },
		{ name: "an apostrophe beside carried italics", prose: "I don't *really* know.", entry: edit("I don't really know.", "I don’t really know."), later: (prose) => prose.replace("know", "_know_") },
		{ name: "an apostrophe in a passage in italics", prose: "*I don't know.*", entry: edit("I don't know.", "I don’t know."), later: (prose) => `${prose} He slept.` },
		{ name: "two apostrophes, one of them curly already", prose: "I don’t think he can't.", entry: edit("I don't think he can't.", "I don’t think he can’t."), later: (prose) => `${prose} He slept.` },
		{ name: "a dash beside carried bold", prose: "Wait -- **no** more.", entry: edit("Wait -- no more.", "Wait — no more."), later: (prose) => prose.replace("more", "_more_") },
		{ name: "quotes in a longer passage", prose: "The rain fell. She said \"go\" and left.", entry: edit("She said \"go\" and left.", "She said “go” and left."), later: (prose) => prose.replace("left", "*left*") },
		{ name: "italics taken off", prose: "It was *late* now.", entry: edit("It was *late* now.", "It was late now."), later: (prose) => prose.replace("now", "*now*") },
		{ name: "italics put on", prose: "It was late now.", entry: edit("It was late now.", "It was *late* now."), later: (prose) => prose.replace("now", "*now*") },
		{ name: "an append with a paragraph written after it", prose: "The rain fell.\n\nShe left.", entry: added("append"), later: (prose) => `${prose}\n\nHe slept.` },
		{ name: "an append with a word of it changed", prose: "The rain fell.\n\nShe left.", entry: added("append", LONG), later: (prose) => prose.replace("slow", "low") },
		{ name: "an append with its quotes and dashes changed", prose: "The rain fell.\n\nShe left.", entry: added("append", "“Go,” he said — twice."), later: (prose) => prose.replace("“Go,” he said — twice.", "\"Go,\" he said -- twice.") },
		{ name: "an append whose words also stood inside another paragraph", prose: "At midnight. The door closed.\n\nThe rain fell.\n\nShe left.", entry: added("append"), later: (prose) => `${prose}\n\nHe slept.` },
		{ name: "a prepend with a paragraph written before it", prose: "The rain fell.\n\nShe left.", entry: added("prepend"), later: (prose) => `He slept.\n\n${prose}` },
		{ name: "an insert that a new paragraph matches first", prose: "The rain fell.\n\nShe left.", entry: added("insert after rain"), later: (prose) => `More rain.\n\n${prose}` },
		{ name: "an insert whose placing words are gone", prose: "The rain fell.\n\nShe left.", entry: added("insert after rain"), later: (prose) => prose.replace("rain", "snow") },
		{ name: "an insert beside a paragraph like it", prose: RED, entry: added("insert after rain", "He closed the blue door."), later: (prose) => prose.replace("blue", "green") },
	];
	it.each(CASES)("stays accepted while the author writes on, and opens again when it is undone: $name", async ({ prose, entry, later }) => {
		const { note, before, run } = await acceptFirst(prose, entry);
		let saved = await expectAccepted(note, run.save());
		if (later) {
			const applied = note.text;
			write(note, later);
			expect(note.text).not.toBe(applied);
			saved = await expectAccepted(note, saved);
		}
		note.text = before;
		const undone = start(note, saved);
		expect(undone.first().status).toBe("pending");
		// The acceptance ends there, so rewriting the passage by hand doesn't bring it back.
		await undone.sync();
		expect(Object.keys(undone.service.buildPluginData([]).reviewDecisionIndex)).toHaveLength(0);
	});

	it.each(CASES)("stays accepted when it is undone and the text around it is different: $name", async ({ prose, entry }) => {
		const { note, before, run } = await acceptFirst(prose, entry);
		note.text = `Then ${before.replace("\n\n```", " Then.\n\n```")}`;
		await expectAccepted(note, run.save());
	});

	it("opens again when the editor's undo takes it back during a session", async () => {
		const { note, before, run } = await acceptFirst("The rain fell. She grinned widely.", EDIT);
		run.rebuild();
		expect(run.first().status).toBe("accepted");
		note.text = before;
		run.rebuild();
		expect(run.first().status).toBe("pending");
	});

	it("keeps two moves to one place", async () => {
		const note = { text: `He sat.\n\nThe rain fell.\n\nShe left.\n\nHe slept.\n\n${block(`${MOVE}\n\n${MOVE.replace("She left.", "He slept.")}`)}` };
		const before = note.text;
		const run = start(note);
		await run.machine.applySuggestionsAsBatch(run.all().map((item) => item.id));
		expect(note.text).toMatch(/^He sat\.\n\nHe slept\.\n\nShe left\.\n\nThe rain fell\./);
		const next = start(note, run.save());
		expect(next.all().map((item) => item.status)).toEqual(["accepted", "accepted"]);
		await next.sync();
		expect(start(note, next.save()).all().map((item) => item.status)).toEqual(["accepted", "accepted"]);
		note.text = before;
		expect(start(note, next.save()).first().status).toBe("pending");
	});

	it.each([["append"], ["prepend"]])("keeps two accepted %s edits in one scene", async (directive) => {
		const note = { text: `The rain fell.\n\nShe left.\n\n${block(`${added(directive)}\n\n${added(directive, "He slept.")}`)}` };
		const run = start(note);
		await run.machine.applySuggestionsAsBatch(run.all().map((item) => item.id));
		expect(start(note, run.save()).all().map((item) => item.status)).toEqual(["accepted", "accepted"]);
	});

	it("shows the added text, not the scene's new last paragraph", async () => {
		const { note, run } = await acceptFirst("The rain fell.\n\nShe left.", added("append"));
		write(note, (prose) => `${prose}\n\nHe slept.`);
		const target = getSuggestionPrimaryTarget(start(note, run.save()).first());
		expect(note.text.slice(target?.startOffset, target?.endOffset)).toBe("The door closed.");
	});

	it("stays accepted, even with its old text there, when nothing was saved about the change", async () => {
		const note = { text: `The rain fell. She grinned widely.\n\n${block(EDIT)}` };
		const run = start(note);
		await run.service.persistReviewDecision(PATH, run.first(), "accepted");
		await expectAccepted(note, run.save());
	});

	it("saves only a short excerpt of a long passage", async () => {
		const long = `The rain began. ${"It fell all day on the town. ".repeat(200)}It stopped.`;
		const { note, before, run } = await acceptFirst(`He sat. ${long} She left.`, "=== CONDENSE ===\nTarget: \"The rain began.\" → \"It stopped.\"\nSuggestion: Rain.");
		const [record] = Object.values(run.service.buildPluginData([]).reviewDecisionIndex);
		expect(JSON.stringify(record!.applied).length).toBeLessThan(600);
		note.text = before.replace("town. It stopped", "city. It stopped");
		await expectAccepted(note, run.save());
		note.text = before;
		expect(start(note, run.save()).first().status).toBe("pending");
	});

	it("opens again after Undo", async () => {
		const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${block(EDIT)}` };
		const run = start(note);
		const batch = await run.machine.applySuggestionsAsBatch([run.first().id]);
		expect(await run.machine.undoAppliedBatch(batch!)).toBe(true);
		expect(run.first().status).toBe("pending");
		expect(start(note, run.save()).first().status).toBe("pending");
	});

	it("gives way to a later decision", async () => {
		const { note, run } = await acceptFirst("The rain fell.\n\nShe left.", "=== EDIT ===\nOriginal: (end)\nRevised: (append) The door closed.");
		await run.service.persistReviewDecision(PATH, run.first(), "rejected");
		expect(start(note, run.save()).first().status).not.toBe("accepted");
		expect(Object.values(run.service.buildPluginData([]).reviewDecisionIndex).map((record) => record.status)).toEqual(["rejected"]);
	});

	it("is not assumed for a suggestion the author never accepted", () => {
		const note = { text: `She smiled. The rain fell. She smiled.\n\n${block(EDIT)}` };
		expect(start(note).first().status).not.toBe("accepted");
	});

	describe("belongs to its own pass and its own entry", () => {
		const statuses = (run: ReturnType<typeof start>) => run.all().map((item) => item.status);
		const records = (run: ReturnType<typeof start>) => Object.values(run.service.buildPluginData([]).reviewDecisionIndex).map((record) => [record.status, record.sessionId]);

		it.each([["with the first block still there", true], ["once the first block is gone", false]])("does not mark the same edit in a later pass, %s", async (_name, keepFirst) => {
			const { note, run } = await acceptFirst("She grinned widely. The rain fell.", EDIT);
			const first = block(EDIT);
			note.text = note.text.replace(first, `${keepFirst ? `${first}\n\n` : ""}${block(EDIT, "b2")}`).replace("The rain fell.", "The rain fell. Later, at dusk, she sat by the fire and then: She grinned widely.");
			const next = start(note, run.save());
			expect(next.all().at(-1)!.status).toBe("pending");
			await next.sync();
			run.rebuild();
			expect(run.all().at(-1)!.status).toBe("pending");
			if (keepFirst) expect(start(note, next.save()).first().status).toBe("accepted");
			await next.machine.applySuggestionById(next.all().at(-1)!.id);
			await next.service.persistReviewDecision(PATH, next.all().at(-1)!, "accepted");
			expect(new Set(statuses(start(note, next.save())))).toEqual(new Set(["accepted"]));
		});

		it.each([["one block", `${EDIT}\n\n${EDIT}`, ""], ["two passes", EDIT, block(EDIT, "b2")]])("survives an open entry with the same words in %s", async (_name, entry, more) => {
			const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${block(entry)}\n\n${more}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			await run.sync();
			const next = start(note, run.save());
			expect(statuses(next)).toEqual(["accepted", "unresolved"]);
			await next.sync();
			expect(statuses(start(note, next.save()))).toEqual(["accepted", "unresolved"]);
		});

		it("is kept apart when the second of two equal entries is the accepted one", async () => {
			const note = { text: `The rain fell. She grinned widely.\n\n${block(`${EDIT}\n\n${EDIT}`)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.all()[1]!.id);
			write(note, (prose) => `${prose} He sat and waited a long while by the cold door. She grinned widely.`);
			expect(statuses(start(note, run.save()))).toEqual(["pending", "accepted"]);
		});

		it("outlasts another pass's decision and undo", async () => {
			const { note, run } = await acceptFirst("She smiled. The rain fell. She grinned widely.", EDIT);
			note.text += `\n\n${block(EDIT, "b2")}`;
			const next = start(note, run.save());
			await next.service.persistReviewDecision(PATH, next.all()[1]!, "rejected");
			expect(statuses(start(note, next.save()))).toEqual(["accepted", "rejected"]);
			await next.service.clearPersistedReviewDecision(PATH, next.all()[1]!);
			expect(start(note, next.save()).first().status).toBe("accepted");
		});

		it.each([
			["the same entry rejected in another pass", "rejected"],
			["the same entry put off in another pass", "deferred"],
			["the same entry rewritten in another pass", "rewritten"],
		] as const)("ends alone when its change is undone: %s", async (_name, status) => {
			for (const undo of ["in the editor", "with Undo"]) {
				const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${block(EDIT)}\n\n${block(EDIT, "b2")}` };
				const before = note.text;
				const run = start(note);
				const batch = await run.machine.applySuggestionsAsBatch([run.first().id]);
				await run.service.persistReviewDecision(PATH, run.all()[1]!, status);
				if (undo === "with Undo") expect(await run.machine.undoAppliedBatch(batch!)).toBe(true);
				note.text = before;
				const next = start(note, run.save());
				await next.sync();
				expect(records(next)).toEqual([[status, "b2"]]);
				const again = start(note, next.save());
				expect(again.all()[1]!.status).toBe(status);
				expect(again.first().status).not.toBe("accepted");
			}
		});

		it("does not end the same entry's rejection in another pass when it is saved", async () => {
			const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${block(EDIT)}\n\n${block(EDIT, "b2")}` };
			const run = start(note);
			await run.service.persistReviewDecision(PATH, run.all()[1]!, "rejected");
			await run.machine.applySuggestionById(run.first().id);
			expect(statuses(start(note, run.save()))).toEqual(["accepted", "rejected"]);
		});

		it("ends alone when another entry's acceptance stays", async () => {
			const { note, before, run } = await acceptFirst("She smiled. The rain fell. She grinned widely.", EDIT);
			await run.service.persistReviewDecision(PATH, { ...run.first(), source: { ...run.first().source, batchId: "b2" } }, "accepted");
			note.text = `${before}\n\n${block(EDIT, "b2")}`;
			const next = start(note, run.save());
			await next.sync();
			expect(records(next)).toEqual([["accepted", "b2"]]);
			expect(statuses(start(note, next.save()))).toEqual(["pending", "accepted"]);
		});

		// Saved before an acceptance named its pass and entry in its key.
		const older = (run: ReturnType<typeof start>, sessionId?: string) => {
			const data = run.save() as { reviewDecisionIndex: Record<string, { key: string; sessionId?: string }> };
			const [record] = Object.values(data.reviewDecisionIndex);
			const key = record!.key.replace(/::accepted::b1::0$/, "");
			data.reviewDecisionIndex = { [key]: { ...record!, key, sessionId } };
			return data;
		};

		it("matches an older acceptance to its pass by its session", async () => {
			const { note, run } = await acceptFirst("She smiled. The rain fell. She grinned widely.", EDIT);
			note.text += `\n\n${block(EDIT, "b2")}`;
			const next = start(note, older(run, "b1"));
			expect(statuses(next)).toEqual(["accepted", "unresolved"]);
			await next.sync();
			await next.service.persistReviewDecision(PATH, next.all()[1]!, "rejected");
			expect(statuses(start(note, next.save()))).toEqual(["accepted", "rejected"]);
		});

		it("ends an older acceptance when its change is undone", async () => {
			const { note, before, run } = await acceptFirst("The rain fell. She grinned widely.", EDIT);
			const saved = older(run, "b1");
			note.text = before;
			const next = start(note, saved);
			expect(next.first().status).toBe("pending");
			await next.sync();
			write(note, (prose) => prose.replace("grinned widely", "laughed"));
			expect(start(note, next.save()).first().status).not.toBe("accepted");
		});

		it("takes an older acceptance without a session as before", async () => {
			const { note, run } = await acceptFirst("She smiled. The rain fell. She grinned widely.", EDIT);
			note.text += `\n\n${block(EDIT, "b2")}`;
			expect(statuses(start(note, older(run)))).toEqual(["accepted", "accepted"]);
		});
	});

	describe("in a review block an AI wrote into the note", () => {
		it.each([
			["added text", "The rain fell.\n\nShe left.", added("append")],
			["an edit whose new wording is also elsewhere", "She smiled. The rain fell. She grinned widely.", EDIT],
			["a cut", "The rain fell. She grinned widely.", "=== CUT ===\nTarget: She grinned widely."],
		])("stays accepted once the block is formalized: %s", async (_name, prose, entry) => {
			const note = { text: `${prose}\n\n${raw(entry)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			await formalize(note, run);
			expect(run.first().status).toBe("accepted");
			expect(run.saves.at(-1)).toEqual(run.save());
			expect(Object.values(run.service.buildPluginData([]).reviewDecisionIndex).map((record) => [record.status, record.sessionId, record.key.split("::").slice(-3)])).toEqual([["accepted", "b7", ["accepted", "b7", "0"]]]);
			await expectAccepted(note, run.save());
		});

		const SMILED = "She smiled. The rain fell on the town all day, and no one came to the door.";
		const statuses = (run: ReturnType<typeof start>) => run.all().map((item) => item.status);
		const decisions = (run: ReturnType<typeof start>) => Object.keys(run.service.buildPluginData([]).reviewDecisionIndex);

		it.each([
			["added text", "The rain fell.\n\nShe left.", added("append"), "The door closed."],
			["a condense by its first and last words", "The rain fell hard on the town all day and stopped at dusk. The end.", "=== CONDENSE ===\nTarget: \"The rain fell\" → \"stopped at dusk.\"\nSuggestion: The rain fell and stopped at dusk.", "The rain fell and stopped at dusk."],
		])("stays accepted when the panel is rebuilt: %s", async (_name, prose, entry, text) => {
			const note = { text: `${prose}\n\n${raw(entry)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			for (let times = 0; times < 2; times++) {
				run.rebuild();
				expect(run.first().status).toBe("accepted");
				await run.machine.applySuggestionsAsBatch(run.all().filter((item) => item.status === "pending").map((item) => item.id));
				expect(note.text.split("```")[0]!.split(text)).toHaveLength(2);
			}
		});

		it.each([["an edit", "The rain fell. She grinned widely.", EDIT], ["added text", "The rain fell.\n\nShe left.", added("append")]])("opens again when it is undone in the editor, and stays open after a later rewrite: %s", async (_name, prose, entry) => {
			const note = { text: `${prose}\n\n${raw(entry)}` };
			const before = note.text;
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			run.rebuild();
			await run.sync();
			expect(run.first().status).toBe("accepted");
			note.text = before;
			run.rebuild();
			expect(run.first().status).toBe("pending");
			await run.sync();
			note.text = note.text.replace("The rain fell.", "The rain stopped.");
			await formalize(note, run);
			expect(run.first().status).toBe("pending");
			expect(decisions(run)).toEqual([]);
		});

		// The plugin has not read the note since the author put the words back.
		it.each([
			["an edit", "The rain fell. She grinned widely.", EDIT],
			["an edit whose new wording is also elsewhere", "She smiled. The rain fell. She grinned widely.", EDIT],
			["added text", "The rain fell.\n\nShe left.", added("append")],
			["a cut", "The rain fell. She grinned widely.", "=== CUT ===\nTarget: She grinned widely."],
		])("is open, with nothing saved, when it is undone in the editor and the block is formalized right after: %s", async (_name, prose, entry) => {
			const note = { text: `${prose}\n\n${raw(entry)}` };
			const before = note.text;
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			expect(note.text).not.toBe(before);
			note.text = before;
			await formalize(note, run);
			expect(note.text).toContain("BatchId: b7");
			expect(decisions(run)).toEqual([]);
			for (const each of [run, start(note, run.save())]) expect(statuses(each)).toEqual(["pending"]);
		});

		it("keeps the acceptance when the import can't be saved, unless it was undone in the editor first", async () => {
			const note = { text: `The rain fell. She grinned widely.\n\n${raw(EDIT)}` };
			const before = note.text;
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			note.text = before;
			await formalize(note, run, async () => { throw new Error("disk full"); });
			expect(note.text).toBe(before);
			run.rebuild();
			expect(statuses(run)).toEqual(["pending"]);
			await run.machine.applySuggestionById(run.first().id);
			expect(note.text.match(/She smiled\./g)).toHaveLength(2);
			expect(statuses(run)).toEqual(["accepted"]);
		});

		it("keeps every other decision of the block when it is formalized", async () => {
			const note = { text: `The rain fell. She grinned widely.\n\n${raw(`${EDIT}\n\n${EDIT}`)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			await run.service.persistReviewDecision(PATH, run.all()[1]!, "rejected");
			run.rebuild();
			expect(statuses(run)).toEqual(["accepted", "rejected"]);
			await formalize(note, run);
			for (const each of [run, start(note, run.save())]) expect(statuses(each)).toEqual(["accepted", "rejected"]);
		});

		it.each([
			["the note is renamed", (run: ReturnType<typeof start>) => run.rename("Opening.md")],
			["its folder is renamed", async (run: ReturnType<typeof start>) => { run.service.moveRawAcceptances("Book", "Novel"); await run.rename("Novel/Scene.md"); }],
		])("follows when %s", async (_name, move) => {
			const note = { text: `The rain fell.\n\nShe left.\n\n${raw(added("append"))}` };
			const run = start(note);
			await run.rename("Book/Scene.md");
			run.reopen();
			await run.machine.applySuggestionById(run.first().id);
			await move(run);
			run.reopen();
			expect(statuses(run)).toEqual(["accepted"]);
			await formalize(note, run);
			expect(statuses(run)).toEqual(["accepted"]);
			expect(Object.values(run.service.buildPluginData([]).reviewDecisionIndex)).toHaveLength(1);
		});

		it.each([["added text", "The rain fell.\n\nShe left.", added("append")], ["an edit", "She smiled. The rain fell. She grinned widely.", EDIT]])("is there again after another note was open, and open once it is undone: %s", async (_name, prose, entry) => {
			const note = { text: `${prose}\n\n${raw(entry)}` };
			const before = note.text;
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			const after = note.text;
			run.reopen();
			expect(statuses(run)).toEqual(["accepted"]);
			await run.sync();
			note.text = before;
			run.reopen();
			expect(statuses(run)).toEqual(["pending"]);
			if (entry !== EDIT) return;
			note.text = after;
			run.reopen();
			await run.service.persistReviewDecision(PATH, run.first(), "rejected");
			run.reopen();
			expect(statuses(run)).toEqual(["rejected"]);
		});

		it("does not mark either of two blocks that read the same", async () => {
			const note = { text: `The rain fell. She grinned widely.\n\n${raw(EDIT)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			note.text = `She grinned widely. ${note.text}\n\n${raw(EDIT)}`;
			run.reopen();
			expect(statuses(run)).not.toContain("accepted");
		});

		it.each([["the acceptances", true], ["the import", false]])("leaves the block as it was when saving %s fails, and can be tried again", async (_name, isFirst) => {
			const note = { text: `The rain fell.\n\nShe left.\n\n${raw(added("append"))}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			const before = note.text;
			run.failSaves(isFirst);
			await formalize(note, run, async () => { throw new Error("disk full"); });
			expect(note.text).toBe(before);
			expect(statuses(run)).toEqual(["accepted"]);
			expect(decisions(run)).toEqual([]);
			run.failSaves(false);
			await formalize(note, run);
			expect(note.text).toContain("BatchId: b7");
			for (const each of [run, start(note, run.save())]) expect(statuses(each)).toEqual(["accepted"]);
			expect(note.text.match(/^The door closed\.$/gm)).toHaveLength(1);
		});

		it("is not saved by formalizing after the revision history is reset", async () => {
			const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${raw(EDIT)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			await run.service.resetAllRevisionHistory();
			await formalize(note, run);
			expect(decisions(run)).toEqual([]);
		});

		it("saves no acceptance, and drops an earlier decision, before it is formalized", async () => {
			const note = { text: `The rain fell. She grinned widely.\n\n${raw(EDIT)}` };
			const run = start(note);
			await run.service.persistReviewDecision(PATH, run.first(), "rejected");
			await run.machine.applySuggestionById(run.first().id);
			expect(run.first().status).toBe("accepted");
			expect(decisions(run)).toEqual([]);
		});

		describe.each([
			["added text", "The rain fell. He sat.\n\nShe left.", added("append"), "The door closed."],
			["an edit whose new wording is also elsewhere", "She smiled. The rain fell. He sat. She grinned widely.", EDIT, "She smiled."],
		])("when another entry of the block changes: %s", (_name, prose, entry, text) => {
			const other = edit("He sat.", "He stood.");
			const changes: Array<[string, string, string]> = [
				["corrected", `${other}\n\n${entry}`, `${edit("He sat.", "He stood up.")}\n\n${entry}`],
				["added", entry, `${other}\n\n${entry}`],
				["deleted", `${other}\n\n${entry}`, entry],
			];
			const accepted = async (from: string, to: string) => {
				const note = { text: `${prose}\n\n${raw(from)}` };
				const run = start(note);
				await run.machine.applySuggestionById(run.all().at(-1)!.id);
				const count = note.text.split(text).length;
				note.text = note.text.replace(raw(from), () => raw(to));
				return { note, run, count };
			};

			it.each(changes)("stays accepted once formalized, %s", async (_change, from, to) => {
				const { note, run, count } = await accepted(from, to);
				run.rebuild();
				await formalize(note, run);
				for (const each of [run, start(note, run.save())]) expect(each.all().at(-1)!.status).toBe("accepted");
				expect(note.text.split(text)).toHaveLength(count);
			});

			it.each(changes)("is there again after another note was open, %s", async (_change, from, to) => {
				const { note, run } = await accepted(from, to);
				run.reopen();
				expect(run.all().at(-1)!.status).toBe("accepted");
				if (run.all().length > 1) expect(run.first().status).toBe("pending");
				await run.sync();
				await formalize(note, run);
				expect(start(note, run.save()).all().at(-1)!.status).toBe("accepted");
			});

			it("opens again when it is undone", async () => {
				const { note, run } = await accepted(...(changes[1]!.slice(1) as [string, string]));
				run.rebuild();
				note.text = `${prose}\n\n${raw(changes[1]![2])}`;
				run.rebuild();
				expect(run.all().at(-1)!.status).toBe("pending");
				await run.sync();
				await formalize(note, run);
				expect(decisions(run)).toEqual([]);
			});
		});

		it("does not mark the same entry of a block pasted above it", async () => {
			const note = { text: `The rain fell. He sat. She grinned widely.\n\n${raw(EDIT)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			note.text = `She grinned widely. ${note.text.replace(raw(EDIT), () => `${raw(`${EDIT}\n\n${CUT}`)}\n\n${raw(EDIT)}`)}`;
			run.reopen();
			expect(statuses(run)).toEqual(["pending", "pending", "accepted"]);
		});

		it("does not mark the same edit in a raw block that replaced it", async () => {
			const note = { text: `She grinned widely. The rain fell.\n\n${raw(EDIT)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			note.text = `She smiled. The rain fell. Later, at dusk, she sat by the fire and then: She grinned widely.\n\n${raw(`${EDIT}\nWhy: Again.`)}`;
			expect(statuses(start(note, run.save()))).toEqual(["pending"]);
			note.text = note.text.replace("\nWhy: Again.", "");
			expect(statuses(start(note, run.save()))).toEqual(["pending"]);
			run.rebuild();
			note.text = note.text.replace(raw(EDIT), raw(`${EDIT}\n\n${CUT}`));
			await formalize(note, run);
			expect(statuses(run)[0]).toBe("pending");
			expect(statuses(start(note, run.save()))[0]).toBe("pending");
		});

		it("does not mark the second of two raw blocks once the first is deleted", async () => {
			for (const second of [raw(EDIT), raw(`${EDIT}\n\n${CUT}`)]) {
				const note = { text: `She grinned widely. The rain fell.\n\n${raw(EDIT)}\n\n${second}` };
				const run = start(note);
				await run.machine.applySuggestionById(run.first().id);
				note.text = `She smiled. The rain fell. Later, at dusk, she sat by the fire and then: She grinned widely.\n\n${second}`;
				expect(statuses(start(note, run.save()))[0]).toBe("pending");
				await formalize(note, run);
				expect(statuses(start(note, run.save()))[0]).toBe("pending");
			}
		});

		it.each(["append", "prepend", "insert after rain", "insert before left"])("guards a repeated %s after restart and import", async directive => {
			for (const body of ["The door closed.", "The door closed.\n\nHe was gone."]) {
				const note = { text: `The rain fell.\n\nShe left.\n\n${raw(added(directive, body))}` };
				const run = start(note);
				await run.machine.applySuggestionById(run.first().id);
				expect(run.first().status).toBe("accepted");
				const restarted = start(note, run.save());
				expect(restarted.first().status).not.toBe("pending");
				await formalize(note, restarted);
				expect(note.text).toContain("BatchId: b7");
				expect(start(note, restarted.save()).first().status).not.toBe("pending");
				expect(note.text.split("```")[0]!.match(/The door closed\./g)).toHaveLength(1);
			}
		});

		it.each(["append", "prepend", "insert before left"])("keeps %s unresolved after writing on, restarting and importing", async directive => {
			const body = "He left the door open.";
			const note = { text: `The rain fell.\n\nShe left.\n\n${raw(added(directive, body))}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			expect(run.first().status).toBe("accepted");
			write(note, prose => `At dawn.\n\n${prose}\n\nThen it cleared.`);
			const restarted = start(note, run.save());
			await formalize(note, restarted);
			expect(note.text).toContain("BatchId: b7");
			expect(start(note, restarted.save()).first().status).not.toBe("pending");
			expect(note.text.split("```")[0]!.split(body)).toHaveLength(2);
		});

		it.each(["append", "prepend"])("checks both additions after import for two %s entries", async directive => {
			const entries = [added(directive), added(directive, "They waited.")].join("\n\n");
			const note = { text: `The rain fell.\n\nShe left.\n\n${raw(entries)}` };
			const run = start(note);
			for (let i = 0; i < 2; i++) await run.machine.applySuggestionById(run.all()[i]!.id);
			expect(statuses(run)).toEqual(["accepted", "accepted"]);
			const restarted = start(note, run.save());
			await formalize(note, restarted);
			expect(note.text).toContain("BatchId: b7");
			expect(statuses(start(note, restarted.save()))).not.toContain("pending");
		});

		it.each(["## Later\n\nShe woke.", "She %%quietly%% woke.", "~~~\na note\n~~~\n\nShe woke.", "## Later"])("recognizes a previously added passage with structure: %s", async body => {
			const note = { text: `The rain fell.\n\nShe left.\n\n${raw(added("append", body))}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			expect(run.first().status).toBe("accepted");
			const restarted = start(note, run.save());
			expect(restarted.first().status).not.toBe("pending");
			await formalize(note, restarted);
			expect(note.text).toContain("BatchId: b7");
			expect(start(note, restarted.save()).first().status).not.toBe("pending");
		});

		it.each(["---\nId: x\n---\n", "## Earlier\n", "%%before%%\n"])("recognizes an addition directly below %s", async prefix => {
			for (const body of ["The door closed.", "## Later\n\nShe woke."]) {
				const note = { text: `${prefix}The rain fell.\n\nShe left.\n\n${raw(added("prepend", body))}` };
				const run = start(note);
				await run.machine.applySuggestionById(run.first().id);
				expect(run.first().status).toBe("accepted");
				expect(note.text.startsWith(prefix + body)).toBe(true);
				const restarted = start(note, run.save());
				expect(restarted.first().status).not.toBe("pending");
				await formalize(note, restarted);
				expect(note.text).toContain("BatchId: b7");
				expect(start(note, restarted.save()).first().status).not.toBe("pending");
			}
		});

		it.each([
			["append", "She left. %%check%%", "The door closed."],
			["insert after left", "She left. %%check%%", "The door closed."],
			["prepend", '"Stop," she said.', "“Go,” he said."],
			["insert before Stop", '"Stop," she said.', "“Go,” he said."],
		])("recognizes %s after formatting and comments", async (directive, prose, body) => {
			const note = { text: `${prose}\n\n${raw(added(directive, body))}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			expect(run.first().status).toBe("accepted");
			const restarted = start(note, run.save());
			expect(restarted.first().status).not.toBe("pending");
			await formalize(note, restarted);
			expect(note.text).toContain("BatchId: b7");
			expect(start(note, restarted.save()).first().status).not.toBe("pending");
		});

		it.each(["insert after rain", "append"])("rechecks %s before the next Apply all step", async second => {
			const next = second === "append" ? "They waited." : "The door closed.";
			const entries = [added("append"), added(second, next)].join("\n\n");
			const note = { text: `The rain fell.\n\nShe left.\n\n${raw(entries)}` };
			const run = start(note);
			const ids = run.all().map(entry => entry.id);
			expect(ids).toHaveLength(2);
			for (const id of ids) await run.machine.applySuggestionById(id, { syncSceneInventory: false });
			const end = second === "append" ? "\n\nThey waited." : "";
			expect(note.text.split("```")[0]!.trim()).toBe("The rain fell.\n\nShe left.\n\nThe door closed." + end);
		});

		it("does not offer added text a second time once it is formalized", async () => {
			const note = { text: `The rain fell.\n\nShe left.\n\n${raw(added("append"))}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			await formalize(note, run);
			for (const each of [run, start(note, run.save())]) {
				await each.machine.applySuggestionsAsBatch(each.all().filter((item) => item.status === "pending").map((item) => item.id));
				expect(note.text.split("```")[0]!.match(/The door closed\./g)).toHaveLength(1);
			}
		});

		it.each([["right before the block", "The rain fell. She smiled."], ["farther from it", SMILED]])("opens again when an edit %s is undone after formalizing", async (_name, end) => {
			const prose = end.replace("She smiled.", "She grinned widely.");
			const note = { text: `${prose}\n\n${raw(EDIT)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.first().id);
			await formalize(note, run);
			await expectAccepted(note, run.save());
			note.text = note.text.replace(end, prose);
			run.rebuild();
			expect(run.first().status).toBe("pending");
			expect(start(note, run.save()).first().status).toBe("pending");
		});

		it("saves every acceptance of the block before the panel is rebuilt", async () => {
			const note = { text: `She smiled. The rain fell. She grinned widely.\n\nShe left.\n\n${raw(`${EDIT}\n\n${added("append")}`)}` };
			const run = start(note);
			await run.machine.applySuggestionsAsBatch(run.all().map((item) => item.id));
			await formalize(note, run);
			for (const each of [run, start(note, run.save())]) expect(statuses(each)).toEqual(["accepted", "accepted"]);
		});

		it("is not saved by formalizing after Undo", async () => {
			const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${raw(EDIT)}` };
			const run = start(note);
			const batch = await run.machine.applySuggestionsAsBatch([run.first().id]);
			expect(await run.machine.undoAppliedBatch(batch!)).toBe(true);
			await formalize(note, run);
			expect(decisions(run)).toEqual([]);
			expect(run.first().status).not.toBe("accepted");
		});

		it("saves an acceptance made after formalizing as usual", async () => {
			const note = { text: `She smiled. The rain fell. She grinned widely.\n\n${raw(EDIT)}` };
			const run = start(note);
			await formalize(note, run);
			await run.machine.applySuggestionById(run.first().id);
			await expectAccepted(note, run.save());
		});

		it("keeps which of two equal entries was accepted, and leaves another pass alone", async () => {
			const note = { text: `The rain fell. She grinned widely.\n\n${block(EDIT)}\n\n${raw(`${EDIT}\n\n${EDIT}`)}` };
			const run = start(note);
			await run.machine.applySuggestionById(run.all()[2]!.id);
			write(note, (prose) => `${prose} He sat and waited a long while by the cold door. She grinned widely.`);
			await formalize(note, run);
			expect(statuses(start(note, run.save()))).toEqual(["pending", "pending", "accepted"]);
		});
	});

	describe("two edits close together", () => {
		const NODDED = edit("He nodded.", "He left.");
		const statuses = (run: ReturnType<typeof start>) => run.all().map((item) => item.status);
		const both = async (accept: (run: ReturnType<typeof start>) => Promise<unknown>) => {
			const note = { text: `She grinned widely. He nodded.\n\n${block(`${EDIT}\n\n${NODDED}`)}` };
			const before = note.text;
			const run = start(note);
			await accept(run);
			expect(note.text.startsWith("She smiled. He left.\n")).toBe(true);
			return { note, before, run };
		};
		const together = (run: ReturnType<typeof start>) => run.machine.applySuggestionsAsBatch(run.all().map((item) => item.id));
		const inTurn = async (run: ReturnType<typeof start>) => { for (const { id } of run.all()) await run.machine.applySuggestionById(id); };
		const lastFirst = async (run: ReturnType<typeof start>) => { for (const { id } of [...run.all()].reverse()) await run.machine.applySuggestionById(id); };

		it.each([["together", together], ["one after the other", inTurn], ["the later one first", lastFirst]])("both open again when the scene is put back as it was, accepted %s", async (_name, accept) => {
			const { note, before, run } = await both(accept);
			let saved = run.save();
			for (let restarts = 0; restarts < 2; restarts++) {
				const next = start(note, saved);
				expect(statuses(next)).toEqual(["accepted", "accepted"]);
				await next.sync();
				saved = next.save();
			}
			note.text = before;
			const undone = start(note, saved);
			expect(statuses(undone)).toEqual(["pending", "pending"]);
			await undone.sync();
			expect(statuses(start(note, undone.save()))).toEqual(["pending", "pending"]);
			expect(Object.keys(undone.service.buildPluginData([]).reviewDecisionIndex)).toHaveLength(0);
		});

		it.each([["together", together], ["one after the other", inTurn], ["the later one first", lastFirst]])("only the one undone by hand opens again, accepted %s", async (_name, accept) => {
			const { note, run } = await both(accept);
			const applied = note.text;
			note.text = applied.replace("He left.", "He nodded.");
			expect(statuses(start(note, run.save()))).toEqual(["accepted", "pending"]);
			note.text = applied.replace("She smiled.", "She grinned widely.");
			expect(statuses(start(note, run.save()))).toEqual(["pending", "accepted"]);
		});

		// The second edit only takes words away, and the first stands right against where they were.
		// So nothing is saved of the text after them.
		it("opens a shortening again when its words are put back right against another accepted edit", async () => {
			const note = { text: `She ran quickly. The end.\n\n${block(`${edit("She ran quickly.", "She ran quickly!")}\n\n${edit("She ran quickly", "She ran")}`)}` };
			const before = note.text;
			const run = start(note);
			await inTurn(run);
			const applied = note.text;
			expect(applied.startsWith("She ran! The end.\n")).toBe(true);
			const saved = run.save();
			const after = (text: string) => { note.text = text; return statuses(start(note, saved)); };
			expect(after(applied)).toEqual(["accepted", "accepted"]);
			expect(after(applied.replace("She ran!", "She ran quickly!"))).toEqual(["accepted", "pending"]);
			// The first is open again. Its own words are not all there to find: the shortening still stands.
			expect(after(applied.replace("She ran!", "She ran."))).toEqual(["unresolved", "accepted"]);
			expect(after(before)).toEqual(["pending", "pending"]);
		});

		// The second edit only takes a mark away, and the first stands right against it on the other side.
		// So nothing is saved of the text before it.
		it("opens a cut-down start again when its mark is put back right after another accepted edit", async () => {
			const note = { text: `She ran?! The end.\n\n${block(`${edit("She ran?!", "She walked?!")}\n\n${edit("?!", "!")}`)}` };
			const before = note.text;
			const run = start(note);
			await inTurn(run);
			const applied = note.text;
			expect(applied.startsWith("She walked! The end.\n")).toBe(true);
			const saved = run.save();
			const after = (text: string) => { note.text = text; return statuses(start(note, saved)); };
			expect(after(applied)).toEqual(["accepted", "accepted"]);
			expect(after(applied.replace("walked!", "walked?!"))).toEqual(["accepted", "pending"]);
			// The first is open again. Its own words are not all there to find: the cut still stands.
			expect(after(applied.replace("walked!", "ran!"))).toEqual(["unresolved", "accepted"]);
			expect(after(before)).toEqual(["pending", "pending"]);
		});

		// The second edit only adds words, right before the mark the first one changed. Nothing of the
		// note stands between the two. What is saved of the added words then reaches into the other edit.
		describe("words added right before another accepted edit", () => {
			const accepted = async (accept: (run: ReturnType<typeof start>) => Promise<unknown>) => {
				const note = { text: `She ran. The end.\n\n${block(`${edit(". The end", "! The end")}\n\n${edit("She ran", "She ran fast")}`)}` };
				const before = note.text;
				const run = start(note);
				await accept(run);
				const applied = note.text;
				expect(applied.startsWith("She ran fast! The end.\n")).toBe(true);
				const saved = run.save();
				return { before, applied, after: (text: string) => { note.text = text; return statuses(start(note, saved)); } };
			};

			// Either acceptance order supports restoring both edits.
			it("open again when they alone are taken out, accepted after that edit", async () => {
				const { before, applied, after } = await accepted(inTurn);
				expect(after(before)).toEqual(["pending", "pending"]);
				expect(after(applied)).toEqual(["accepted", "accepted"]);
				expect(after(applied.replace("ran fast!", "ran!"))).toEqual(["accepted", "pending"]);
				expect(after(applied.replace("fast!", "fast."))).toEqual(["pending", "accepted"]);
				// Rewritten, not taken out.
				expect(after(applied.replace("ran fast!", "ran quick!"))).toEqual(["accepted", "accepted"]);
			});

			// Undo the insertion while keeping the punctuation, or restore both.
			it("open again with that edit when the scene is put back, accepted before it", async () => {
				const { before, applied, after } = await accepted(lastFirst);
				expect(after(applied.replace("ran fast!", "ran!"))).toEqual(["accepted", "pending"]);
				expect(after(applied)).toEqual(["accepted", "accepted"]);
				expect(after(applied.replace("fast!", "fast."))).toEqual(["pending", "accepted"]);
				expect(after(before)).toEqual(["pending", "pending"]);
				expect(after(applied.replace("ran fast!", "ran quick!"))).toEqual(["accepted", "accepted"]);
			});
		});

		// One edit is in a block an AI wrote, the other in a pass. The first is recorded again when its block is formalized.
		it.each([
			["the raw edit first", (run: ReturnType<typeof start>) => lastFirst(run)],
			["the pass's edit first", (run: ReturnType<typeof start>) => inTurn(run)],
		])("each opens again alone when a raw block's edit and a pass's edit are side by side, accepted %s, formalized since", async (_name, accept) => {
			const note = { text: `She grinned widely. He nodded.\n\n${block(NODDED)}\n\n${raw(EDIT)}` };
			const run = start(note);
			expect(run.all().map((item) => item.source.batchId)).toEqual(["b1", undefined]);
			await accept(run);
			await formalize(note, run);
			const applied = note.text;
			expect(applied.startsWith("She smiled. He left.\n")).toBe(true);
			const saved = run.save();
			const after = (text: string) => { note.text = text; return statuses(start(note, saved)); };
			expect(after(applied)).toEqual(["accepted", "accepted"]);
			expect(after(applied.replace("She smiled.", "She grinned widely."))).toEqual(["accepted", "pending"]);
			expect(after(applied.replace("He left.", "He nodded."))).toEqual(["pending", "accepted"]);
			expect(after(applied.replace("She smiled. He left.", "She grinned widely. He nodded."))).toEqual(["pending", "pending"]);
		});

		const RAN = edit("They ran.", "They walked.");
		it.each([[[0, 1, 2]], [[2, 1, 0]], [[1, 0, 2]], [[0, 2, 1]], [[1, 2, 0]]])("three in one line open again, accepted in the order %j", async (order) => {
			const note = { text: `She grinned widely. He nodded. They ran.\n\n${block(`${EDIT}\n\n${NODDED}\n\n${RAN}`)}` };
			const before = note.text;
			const run = start(note);
			for (const at of order) await run.machine.applySuggestionById(run.all()[at]!.id);
			const applied = note.text;
			expect(applied.startsWith("She smiled. He left. They walked.\n")).toBe(true);
			const next = start(note, run.save());
			expect(statuses(next)).toEqual(["accepted", "accepted", "accepted"]);
			await next.sync();
			for (const [at, [revised, original]] of [["She smiled.", "She grinned widely."], ["He left.", "He nodded."], ["They walked.", "They ran."]].entries()) {
				note.text = applied.replace(revised!, original!);
				expect(statuses(start(note, next.save()))).toEqual(["accepted", "accepted", "accepted"].map((status, index) => index === at ? "pending" : status));
			}
			note.text = before;
			const undone = start(note, next.save());
			expect(statuses(undone)).toEqual(["pending", "pending", "pending"]);
			await undone.sync();
			expect(Object.keys(undone.service.buildPluginData([]).reviewDecisionIndex)).toHaveLength(0);
		});

		it.each([["in turn", inTurn], ["the later one first", lastFirst]])("both open again when they were accepted %s in a block an AI wrote, formalized since", async (_name, accept) => {
			const note = { text: `She grinned widely. He nodded.\n\n${raw(`${EDIT}\n\n${NODDED}`)}` };
			const before = note.text;
			const run = start(note);
			await accept(run);
			await formalize(note, run);
			const saved = run.save();
			expect(statuses(start(note, saved))).toEqual(["accepted", "accepted"]);
			note.text = note.text.replace("She smiled. He left.", "She grinned widely. He nodded.");
			expect(note.text).not.toBe(before);
			expect(statuses(start(note, saved))).toEqual(["pending", "pending"]);
		});
	});

	it.each([
		["a shortening with the same words later", "She ran quickly. She ran to him.", edit("She ran quickly", "She ran"), 0, "She ran"],
		["a shortening with the same words earlier", "She ran to him. She ran quickly.", edit("She ran quickly", "She ran"), 16, "She ran"],
		["a cut-down ending with the same words later", "He sat down. He sat.", edit("He sat down.", "He sat."), 0, "He sat."],
		["new figures right after the same figures", "It was 2099 then.", edit("99", "20"), 9, "20"],
		["new letters right after the same letters", "A tomcat sat.", edit("cat", "tom"), 5, "tom"],
		["new figures that end the same as the old", "It was 2025 then.", edit("25", "20"), 9, "20"],
		["a cut-down start right after the same figures", "It was 209920 then.", edit("9920", "20"), 9, "20"],
		["a cut-down start right after the same words", "No, no, oh no, she said.", edit("oh no,", "no,"), 8, "no,"],
		["a cut-down start that opens like what is left", "It was 202520 then.", edit("2520", "20"), 9, "20"],
	])("shows its own place after a restart: %s", async (_name, prose, entry, at, wording) => {
		const { note, run } = await acceptFirst(prose, entry);
		const target = getSuggestionPrimaryTarget(start(note, run.save()).first());
		expect([target?.startOffset, target?.endOffset]).toEqual([at, at + wording.length]);
	});

	// Builds of main from before the sides were kept apart saved each stretch with
	// the text around it inside it. This writes a change the way they did.
	function earlierShape(noteBefore: string, noteAfter: string): unknown {
		const [before, after] = [`\u0002${noteBefore}\u0003`, `\u0002${noteAfter}\u0003`];
		let same = 0;
		while (same < Math.min(before.length, after.length) && before[same] === after[same]) same++;
		let sameEnd = 0;
		while (sameEnd < Math.min(before.length, after.length) - same && before.at(-1 - sameEnd) === after.at(-1 - sameEnd)) sameEnd++;
		const around = (text: string) => {
			const stretch = text.slice(Math.max(0, same - 40), text.length - Math.max(0, sameEnd - 40));
			return { start: stretch.slice(0, 200), fingerprint: computeNoteTextFingerprint(stretch) };
		};
		return { before: around(before), after: around(after) };
	}

	describe("saved in the earlier shape", () => {
		const saved = async (prose: string, entry: string) => {
			const { note, before, run } = await acceptFirst(prose, entry);
			const data = run.save() as { reviewDecisionIndex: Record<string, { applied?: unknown }> };
			const records = Object.values(data.reviewDecisionIndex);
			expect(records).toHaveLength(1);
			records[0]!.applied = earlierShape(before, note.text);
			return { note, before, data };
		};

		it.each([
			["an edit", "The rain fell. She grinned widely. He nodded.", EDIT],
			["a cut", "The rain fell. She grinned widely.", CUT],
			["an edit added at the end", "The rain fell.\n\nShe left.", added("append")],
		])("opens again once the scene is put back as it was: %s", async (_name, prose, entry) => {
			const { note, before, data } = await saved(prose, entry);
			const next = start(note, data);
			expect(next.first().status).toBe("accepted");
			await next.sync();
			note.text = before;
			const undone = start(note, next.save());
			expect(undone.first().status).toBe("pending");
			await undone.sync();
			expect(start(note, undone.save()).first().status).toBe("pending");
		});

		it("keeps the card's place in the note", async () => {
			const { note, data } = await saved("She smiled. The rain fell. She grinned widely.", EDIT);
			const target = getSuggestionPrimaryTarget(start(note, data).first());
			expect([target?.startOffset, target?.endOffset]).toEqual([27, 38]);
		});

		it.each([
			["a shortening with the same words later", "She ran quickly. She ran to him.", edit("She ran quickly", "She ran"), 0, "She ran"],
			["a shortening with the same words earlier", "She ran to him. She ran quickly.", edit("She ran quickly", "She ran"), 16, "She ran"],
			["new figures right after the same figures", "It was 2099 then.", edit("99", "20"), 9, "20"],
		])("keeps the card's place: %s", async (_name, prose, entry, at, wording) => {
			const { note, data } = await saved(prose, entry);
			const target = getSuggestionPrimaryTarget(start(note, data).first());
			expect([target?.startOffset, target?.endOffset]).toEqual([at, at + wording.length]);
		});

		it("is no reason to leave an edit accepted beside it open or closed wrongly", async () => {
			const NODDED = edit("He nodded.", "He left.");
			const note = { text: `She grinned widely. He nodded.\n\n${block(`${EDIT}\n\n${NODDED}`)}` };
			const first = start(note);
			const before = note.text;
			await first.machine.applySuggestionById(first.first().id);
			const data = first.save() as { reviewDecisionIndex: Record<string, { applied?: unknown }> };
			Object.values(data.reviewDecisionIndex)[0]!.applied = earlierShape(before, note.text);
			const run = start(note, data);
			await run.machine.applySuggestionById(run.all()[1]!.id);
			const applied = note.text;
			note.text = applied.replace("He left.", "He nodded.");
			expect(start(note, run.save()).all().map((item) => item.status)).toEqual(["accepted", "pending"]);
		});
	});

	const PAUSE = "(A pause.)";
	const SIGHS = "(She sighs.) He sits.";
	const STUDIO_ID = "5b0f7a52-3a0e-4d6e-9a55-0f8a0d1c2b3e";
	it.each([
		["in a pass", `Original: ${PAUSE}\nRevised: ${SIGHS}`],
		["sent from Writing Studio", `StudioId: ${STUDIO_ID}\nOriginal: ${JSON.stringify(PAUSE)}\nRevised: ${JSON.stringify(SIGHS)}`],
	])("keeps all of a replacement that opens with words in brackets, %s", async (_name, fields) => {
		const { note, run } = await acceptFirst(`The rain fell.\n\n${PAUSE}\n\nShe left.`, `=== EDIT ===\n${fields}`);
		expect(note.text.startsWith(`The rain fell.\n\n${SIGHS}\n\nShe left.`)).toBe(true);
		run.rebuild();
		for (const each of [run, start(note, run.save())]) {
			const suggestion = each.first();
			expect(suggestion.status).toBe("accepted");
			expect(suggestion.operation === "edit" && suggestion.payload).toEqual({ original: PAUSE, revised: SIGHS });
			// Writing Studio opens its edit by these same words.
			expect(sameEdit(suggestion, { id: STUDIO_ID, kind: "edit", sceneId: "", path: PATH, quote: PAUSE, note: "", replacement: SIGHS, tags: [] })).toBe(true);
			const target = getSuggestionPrimaryTarget(suggestion);
			expect(note.text.slice(target?.startOffset, target?.endOffset)).toBe(SIGHS);
		}
	});

	it.each([
		["At midnight. The door closed.\n\nShe left.\n", added("append"), "The door closed."],
		['"Go," he smiled.\n\n“Go,” he grinned.', edit('"Go," he grinned.', '"Go," he smiled.'), '"Go," he smiled.'],
	])("locates repeated text after a leading review block in %s", async (prose, entry, wording) => {
		const note = { text: `${block(entry)}\n\n${prose}` };
		const run = start(note);
		await run.machine.applySuggestionById(run.first().id);
		expect(run.first().status).toBe("accepted");
		const target = getSuggestionPrimaryTarget(start(note, run.save()).first());
		expect(target?.startOffset).toBe(note.text.lastIndexOf(wording));
	});

	it.each(["The rain fell.\n\nThe door closed.", "The door closed.\n\nThe rain fell.\n\nShe left."])("guards repeats and still locates a previously accepted one after %s", async prose => {
		const end = "The door closed.";
		const note = { text: `${prose}\n\n${block(added("append"))}` };
		const run = start(note);
		expect(run.first().status).toBe("unresolved");
		const before = note.text;
		write(note, prose => `${prose}\n\n${end}`);
		await run.service.persistReviewDecision(PATH, run.first(), "accepted", { sessionId: "b1", change: { before, after: note.text } });
		const target = getSuggestionPrimaryTarget(start(note, run.save()).first());
		expect(target?.startOffset).toBe(prose.length + 2);
	});

	it.each([
		["put in place of others", "She smiled. The rain fell. She grinned widely.", EDIT, "The rain fell. She smiled."],
	])("points at its own wording when the same words stand earlier: %s", async (_name, prose, entry, end) => {
		const { note, run } = await acceptFirst(prose, entry);
		const target = getSuggestionPrimaryTarget(start(note, run.save()).first());
		expect(target?.endOffset).toBe(note.text.indexOf(end) + end.length);
		expect(note.text.slice(target?.startOffset, target?.endOffset)).toBe(end.split(/\n\n|(?<=\.) /).at(-1));
	});
});
