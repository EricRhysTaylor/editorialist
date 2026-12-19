// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { EditDot, EditMatrixScene } from "../../core/review/EditMatrix";
import { editorialismItems, renderEditMatrix, type EditMatrixRound } from "./EditMatrix";

interface Choice { title: string; disabled: boolean; select: () => void }
const state = vi.hoisted(() => ({ menus: [] as { choices: Choice[] }[] }));
vi.mock("obsidian", async () => ({
	...(await import("../../../tests/mocks/obsidianDom")),
	Menu: class {
		choices: Choice[] = [];
		constructor() { state.menus.push(this); }
		addItem(build: (item: unknown) => void) {
			const choice: Choice = { title: "", disabled: false, select: () => {} };
			const item = {
				setTitle: (title: string) => { choice.title = title; return item; },
				setIcon: () => item,
				setDisabled: (disabled: boolean) => { choice.disabled = disabled; return item; },
				onClick: (select: () => void) => { choice.select = select; return item; },
			};
			build(item); this.choices.push(choice); return this;
		}
		addSeparator() { return this; }
		showAtPosition() {}
	},
}));

const dot = (key: string, source: EditDot["source"], state: EditDot["state"], status: EditDot["status"], summary: string, live = true, viaWord = false, ai = false): EditDot =>
	({ key, id: `review-1-${key}`, source, state, status, summary, viaWord, ai, live });

const scenes: EditMatrixScene[] = [
	{ notePath: "Book/12 Harbor.md", title: "12 Harbor", dots: [dot("1", "copy", "done", "accepted", "“teh” → “the”"), dot("2", "copy", "open", "pending", "“its” → “it's”")] },
	{ notePath: "Book/3 Arrival.md", title: "3 Arrival", dots: [dot("3", "copy", "declined", "rejected", "Delete “very”", false, true), dot("4", "editor", "open", "unresolved", "Condense “The rain…”", true, false, true)] },
];

function render(round: Partial<EditMatrixRound> = {}) {
	const root = document.createElement("div");
	const actions = { open: vi.fn(), newRound: vi.fn(), bringIn: vi.fn(), openAgendas: vi.fn(), spotlight: vi.fn() };
	renderEditMatrix(root, { scenes, startedAt: 0, rounds: [], ...round }, actions);
	return { root, actions };
}

describe("Edit matrix", () => {
	it("draws one dot per edit, scenes in story order, coloured by source and filled by state", () => {
		const { root } = render();
		expect([...root.querySelectorAll(".editorialist-matrix__scene")].map((group) => group.getAttribute("aria-label"))).toEqual(["3 Arrival", "12 Harbor"]);
		const dots = [...root.querySelectorAll<HTMLButtonElement>(".editorialist-matrix__grid .editorialist-matrix__dot")];
		expect(dots.map((item) => item.className)).toEqual([
			"editorialist-matrix__dot is-copy is-declined",
			"editorialist-matrix__dot is-editor is-open is-ai",
			"editorialist-matrix__dot is-copy is-done",
			"editorialist-matrix__dot is-copy is-open",
		]);
		expect(dots[0]!.getAttribute("aria-label")).toBe("3 Arrival. Copy edit · from Word · declined. Scene cleaned. Delete “very”");
		expect(dots[1]!.getAttribute("aria-label")).toBe("3 Arrival. Editorial pass · AI · to do. Passage not found. Condense “The rain…”");
		expect(root.querySelector(".editorialist-panel__review-state-summary")?.textContent).toBe("2 of 4 handled");
		expect([...root.querySelectorAll(".editorialist-matrix__key")].map((key) => key.textContent)).toEqual([
			"Copy edit1 of 3 to do", "Editorial pass1 to do · all AI",
		]);
	});

	it("opens the scene at the clicked edit", () => {
		const { root, actions } = render();
		root.querySelectorAll<HTMLButtonElement>(".editorialist-matrix__grid .editorialist-matrix__dot")[3]!.click();
		expect(actions.open).toHaveBeenCalledWith(expect.objectContaining({ notePath: "Book/12 Harbor.md" }), expect.objectContaining({ id: "review-1-2" }));
	});

	it("draws one kind of work as a subset, without rounds, and nothing when there is none", () => {
		const root = document.createElement("div");
		const actions = { open: vi.fn(), newRound: vi.fn(), bringIn: vi.fn(), openAgendas: vi.fn(), spotlight: vi.fn() };
		const round = { scenes, startedAt: 0, rounds: [] };
		renderEditMatrix(root, round, actions, { title: "Editorial pass", keep: (_scene, item) => item.source === "editor" });
		expect(root.querySelector(".editorialist-panel__review-state-title")?.textContent).toBe("Editorial pass");
		expect([...root.querySelectorAll(".editorialist-matrix__scene")].map((group) => group.getAttribute("aria-label"))).toEqual(["3 Arrival"]);
		expect(root.querySelectorAll(".editorialist-matrix__grid .editorialist-matrix__dot")).toHaveLength(1);
		expect(root.querySelector(".editorialist-panel__review-state-summary")?.textContent).toBe("1 to do");
		expect(root.querySelector(".editorialist-matrix__menu")).toBeNull();
		const empty = document.createElement("div");
		renderEditMatrix(empty, round, actions, { title: "Editorialisms", keep: (_scene, item) => item.source === "editorialism" });
		expect(empty.hasChildNodes()).toBe(false);
	});

	it("shows only live items from the selected files while Today retains round history", () => {
		const ai = dot("5", "editorialism", "done", "accepted", "Check pace", true, false, true);
		const history = dot("6", "editorialism", "declined", "rejected", "Cut paragraph", false);
		const file = "Editorialist/Book/Pace.md";
		const round = { scenes: [
			{ notePath: file, title: "Pace", dots: [ai, history] },
			{ notePath: "Editorialist/Book/Tone.md", title: "Tone", dots: [ai] },
		], startedAt: 0, rounds: [] };
		const { root, actions } = render(round);
		expect(root.querySelectorAll("button.editorialist-matrix__dot")).toHaveLength(3);
		const panel = document.createElement("div");
		renderEditMatrix(panel, round, actions, editorialismItems("Directives", [file]));
		expect(panel.querySelectorAll("button.editorialist-matrix__dot")).toHaveLength(1);
		expect(panel.querySelector("button.is-ai.is-done")?.getAttribute("aria-label")).toContain("AI · done");
		expect(panel.querySelector(".is-sample.is-ai")).not.toBeNull();
		const empty = document.createElement("div");
		renderEditMatrix(empty, round, actions, editorialismItems("Directives", []));
		expect(empty.hasChildNodes()).toBe(false);
	});

	it("shows an edit in a popover while the pointer is over its dot", () => {
		vi.useFakeTimers();
		const directive = dot("5", "editorialism", "open", "pending", "**C16** — Review FP06 in the final batch.", true, false, true);
		const { root } = render({ scenes: [{ notePath: "Editorialist/Book/Letter.md", title: "Stage 2 Handoff", dots: [directive] }] });
		document.body.appendChild(root);
		const button = root.querySelector<HTMLButtonElement>(".editorialist-matrix__grid .editorialist-matrix__dot")!;
		expect(button.getAttribute("data-tooltip-position")).toBeNull();
		button.dispatchEvent(new PointerEvent("pointerenter"));
		expect(document.querySelector(".editorialist-dot-popover")).toBeNull();
		vi.advanceTimersByTime(300);
		const card = document.querySelector(".editorialist-dot-popover")!;
		const text = (part: string) => card.querySelector(`.editorialist-dot-popover__${part}`)?.textContent;
		expect([text("kind"), text("tag"), text("state"), text("title"), text("summary")]).toEqual(["Editorialism", "AI", "To do", "Stage 2 Handoff", "Review FP06 in the final batch."]);
		expect(text("hint")).toBe("Click to open the Editorialism file · Hold Shift to find the scene");
		button.dispatchEvent(new PointerEvent("pointerleave"));
		expect(document.querySelector(".editorialist-dot-popover")).toBeNull();
		root.remove();
		vi.useRealTimers();
	});

	it("lights a dot's scene up only while Shift is held over it", () => {
		const { root, actions } = render();
		const dot = root.querySelectorAll<HTMLButtonElement>(".editorialist-matrix__grid .editorialist-matrix__dot")[3]!;
		document.body.appendChild(root);
		dot.dispatchEvent(new PointerEvent("pointerenter"));
		expect(actions.spotlight).not.toHaveBeenCalled();
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true }));
		expect(actions.spotlight).toHaveBeenLastCalledWith({ scene: expect.objectContaining({ notePath: "Book/12 Harbor.md" }), dot: expect.objectContaining({ id: "review-1-2" }) });
		document.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", shiftKey: false }));
		expect(actions.spotlight).toHaveBeenLastCalledWith(null);
		dot.dispatchEvent(new PointerEvent("pointerenter", { shiftKey: true }));
		dot.dispatchEvent(new PointerEvent("pointerleave"));
		expect(actions.spotlight).toHaveBeenLastCalledWith(null);
		// Once the pointer has left, Shift lights nothing.
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true }));
		expect(actions.spotlight).toHaveBeenCalledTimes(4);
		root.remove();
	});

	it("offers a new round or an archive, and lists earlier rounds", () => {
		const counts = { copy: { open: 1, done: 6, declined: 1 }, editor: { open: 0, done: 0, declined: 0 }, editorialism: { open: 0, done: 0, declined: 0 } };
		const { root, actions } = render({ rounds: [{ startedAt: 0, endedAt: Date.UTC(2026, 10, 2, 12), scenes: 3, counts }] });
		root.querySelector<HTMLButtonElement>(".editorialist-matrix__menu")!.click();
		const menu = state.menus[state.menus.length - 1]!;
		expect(menu.choices.map((item) => [item.title, item.disabled])).toEqual([
			["Start a new round", false],
			["Archive this round and start a new one", false],
			["Earlier rounds", true],
			["Until Nov 2 · 8 edits, 6 done", true],
		]);
		menu.choices[1]!.select();
		expect(actions.newRound).toHaveBeenCalledWith(true);
	});

	it("starts a new round as an empty tray that reports the last round and asks for the next pass", () => {
		const counts = { copy: { open: 0, done: 50, declined: 4 }, editor: { open: 0, done: 4, declined: 2 }, editorialism: { open: 0, done: 0, declined: 0 } };
		const { root, actions } = render({ scenes: [], startedAt: Date.UTC(2026, 10, 11, 12), rounds: [{ startedAt: Date.UTC(2026, 9, 2, 12), endedAt: Date.UTC(2026, 10, 11, 12), scenes: 9, counts }] });
		expect(root.querySelector(".editorialist-matrix__grid")).toBeNull();
		expect(root.querySelectorAll(".editorialist-matrix__tray-dot").length).toBeGreaterThan(0);
		expect(root.querySelector(".editorialist-matrix__tray-title")?.textContent).toBe("Ready for the next round");
		expect(root.querySelector(".editorialist-matrix__tray-last")?.textContent).toBe("Last round · Oct 2 – Nov 11 · 60 edits, 54 done");
		const buttons = [...root.querySelectorAll<HTMLButtonElement>(".editorialist-matrix__tray-actions button")];
		expect(buttons.map((button) => button.textContent)).toEqual(["Bring in edits", "Open Editorialisms"]);
		buttons[0]!.click();
		buttons[1]!.click();
		expect(actions.bringIn).toHaveBeenCalledTimes(1);
		expect(actions.openAgendas).toHaveBeenCalledTimes(1);
		// With nothing to clear, the menu only lists the earlier rounds.
		root.querySelector<HTMLButtonElement>(".editorialist-matrix__menu")!.click();
		expect(state.menus[state.menus.length - 1]!.choices.map((item) => item.title)).toEqual(["Earlier rounds", "Oct 2 – Nov 11 · 60 edits, 54 done"]);
	});

	it("invites a first round for a book that has never had edits", () => {
		const { root } = render({ scenes: [] });
		expect(root.querySelector(".editorialist-matrix__tray-title")?.textContent).toBe("Your first round starts here");
		expect(root.querySelector(".editorialist-matrix__tray-last")).toBeNull();
		expect(root.querySelector(".editorialist-matrix__menu")).toBeNull();
	});
	it("keeps the first-round tray when only pending edits are in the scenes", () => {
		const pending = [{ notePath: "Book/4 Harbor.md", title: "4 Harbor", dots: [dot("pending|h", "pending", "open", "pending", "Open on the rain.")] }];
		const { root } = render({ scenes: pending });
		expect(root.querySelector(".editorialist-matrix__tray-title")?.textContent).toBe("Your first round starts here");
		expect(root.querySelector(".editorialist-matrix__grid")).toBeNull();
		const panel = document.createElement("div");
		renderEditMatrix(panel, { scenes: pending, startedAt: 0, rounds: [] }, { open: vi.fn(), newRound: vi.fn(), bringIn: vi.fn(), openAgendas: vi.fn(), spotlight: vi.fn() }, { title: "Pending edits", keep: () => true });
		expect(panel.querySelector(".editorialist-panel__review-state-summary")?.textContent).toBe("1 to do");
	});
});
