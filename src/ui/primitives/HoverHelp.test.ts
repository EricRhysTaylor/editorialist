// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DOT_CARD_NAME_ATTR, setAccessibleLabel, setHoverLabel } from "./AccessibleLabel";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOVER_TEXT_ATTR, hoverContentFor, listenForHoverHelp, startHoverHelp, stopHoverHelp } from "./HoverHelp";

vi.mock("obsidian", async () => await import("../../../tests/mocks/obsidianDom"));
// Loading the mock gives elements Obsidian's helpers (createEl, toggleClass, ...).
import "../../../tests/mocks/obsidianDom";

const LONG = "Re-read manuscript notes and feedback to update available work and progress, then put every session back where your days have room for it.";

/**
 * happy-dom lays nothing out, so the test gives the box a size the way a
 * browser would: 6 px a character, 20 px a line, 24 px of padding, 300 px wide
 * at most, and as many lines as its width needs. `layouts` counts how often
 * the box was measured.
 */
let layouts = 0;
let controlRect = { left: 500, top: 100, width: 20, height: 20 };
function rect(left: number, top: number, width: number, height: number): DOMRect {
	return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}
function fakeLayout(): void {
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		if (!this.classList.contains("editorialist-tooltip")) return rect(controlRect.left, controlRect.top, controlRect.width, controlRect.height);
		layouts++;
		const textWidth = (this.textContent ?? "").length * 6;
		const asked = parseFloat(this.style.getPropertyValue("--editorialist-tooltip-width"));
		const width = Number.isNaN(asked) ? Math.min(300, textWidth + 24) : asked;
		const lines = Math.max(1, Math.ceil(textWidth / (width - 24)));
		return rect(parseFloat(this.style.getPropertyValue("--editorialist-tooltip-left")) || 0, parseFloat(this.style.getPropertyValue("--editorialist-tooltip-top")) || 0, width, lines * 20 + 16);
	});
}

function control(text: string, parent: HTMLElement = document.body): HTMLElement {
	const button = parent.createEl("button");
	setHoverLabel(button, text);
	return button;
}
/** Where the pointer is, unless a test says otherwise. */
const HERE: [number, number] = [510, 110];
const over = (element: Element, from: Element | null = null, at: [number, number] = HERE): boolean => element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: from, clientX: at[0], clientY: at[1] }));
const out = (element: Element, to: Element | null = null): boolean => element.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: to }));
const press = (element: Element, pointerType = "mouse", at: [number, number] = HERE): boolean => element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType, clientX: at[0], clientY: at[1] }));
const lift = (element: Element, at: [number, number] = HERE, pointerType = "mouse"): boolean => element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType, clientX: at[0], clientY: at[1] }));
const move = (element: Element, at: [number, number]): boolean => element.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: at[0], clientY: at[1] }));
const box = (): HTMLElement | null => document.querySelector<HTMLElement>(".editorialist-tooltip");
const visible = (): boolean => box()?.classList.contains("is-visible") ?? false;
const px = (name: string): number => parseFloat(box()!.style.getPropertyValue(name));

beforeEach(() => {
	vi.useFakeTimers();
	layouts = 0;
	controlRect = { left: 500, top: 100, width: 20, height: 20 };
	Object.defineProperty(window, "innerWidth", { value: 1000, configurable: true });
	Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
	fakeLayout();
	startHoverHelp();
});

afterEach(() => {
	stopHoverHelp();
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("what a hover text is drawn as", () => {
	it("draws a sentence or two as a hint", () => {
		expect(hoverContentFor("Move to today")).toEqual({ size: "hint", name: null, body: "Move to today" });
	});

	it("draws a paragraph as a card", () => {
		expect(hoverContentFor(LONG).size).toBe("card");
	});

	it("draws a list as a card", () => {
		expect(hoverContentFor("Two things:\n- one\n- two").size).toBe("card");
	});

	it("takes a short first paragraph without a full stop as the card's name", () => {
		expect(hoverContentFor("Cushion\n\nThe days between your aim and the deadline.")).toEqual({ size: "card", name: "Cushion", body: "The days between your aim and the deadline." });
	});

	it("keeps a first paragraph that is a sentence in the body", () => {
		expect(hoverContentFor("Click to zoom in.\n\nShift-click to open.").name).toBeNull();
	});
});

describe("hover help on a control", () => {
	it("shows after the wait Obsidian's own tooltips have, and not before", () => {
		const button = control("Move to today");
		over(button);
		vi.advanceTimersByTime(999);
		expect(visible()).toBe(false);
		vi.advanceTimersByTime(1);
		expect(visible()).toBe(true);
		expect(box()!.textContent).toBe("Move to today");
		expect(box()!.classList.contains("editorialist-tooltip--card")).toBe(false);
		expect(box()!.getAttribute("aria-hidden")).toBe("true");
	});

	it("shows a paragraph as a card, and a named text with its name on top", () => {
		const long = control(LONG);
		over(long);
		vi.advanceTimersByTime(1000);
		expect(box()!.classList.contains("editorialist-tooltip--card")).toBe(true);

		const named = control("Cushion\n\nThe days between your aim and the deadline.");
		over(named, long);
		expect(box()!.querySelector(".editorialist-tooltip__name")?.textContent).toBe("Cushion");
		expect(box()!.querySelector(".editorialist-tooltip__body")?.textContent).toBe("The days between your aim and the deadline.");
	});

	it("opens at once on the next control in a row", () => {
		const first = control("Open source"), second = control("Schedule & options");
		over(first);
		vi.advanceTimersByTime(1000);
		out(first);
		vi.advanceTimersByTime(150);
		expect(visible()).toBe(false);
		over(second);
		expect(visible()).toBe(true);
		expect(box()!.textContent).toBe("Schedule & options");
	});

	it("opens after the full wait again once the row has been left for a moment", () => {
		const first = control("Open source"), second = control("Schedule & options");
		over(first);
		vi.advanceTimersByTime(1000);
		out(first);
		vi.advanceTimersByTime(100 + 300);
		over(second);
		expect(visible()).toBe(false);
		vi.advanceTimersByTime(1000);
		expect(visible()).toBe(true);
	});

	it("stays open when the pointer slips off its control and straight back", () => {
		const button = control("Open source");
		over(button);
		vi.advanceTimersByTime(1000);
		out(button);
		vi.advanceTimersByTime(99);
		over(button);
		vi.advanceTimersByTime(500);
		expect(visible()).toBe(true);
	});

	it("does not open when the pointer leaves, or a key is pressed, during the wait", () => {
		const button = control("Open source");
		over(button);
		vi.advanceTimersByTime(600);
		out(button);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);

		over(button, null, [512, 112]);
		vi.advanceTimersByTime(600);
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("closes on a click and stays closed until the pointer leaves", () => {
		const button = control("Start this session");
		const icon = button.createSpan();
		over(button);
		vi.advanceTimersByTime(1000);
		press(button);
		expect(visible()).toBe(false);
		over(icon, button, [515, 112]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("closes on a click that the control itself takes on pointerdown", () => {
		// The toolbar and the status menus act on pointerdown and stop it there. The browser then sends no mousedown.
		const button = control("Passage status: Open — choose a status");
		button.addEventListener("pointerdown", (event) => { event.preventDefault(); event.stopPropagation(); });
		over(button);
		vi.advanceTimersByTime(1000);
		press(button);
		expect(visible()).toBe(false);
	});

	it("does not open during the wait if the control is clicked first", () => {
		const button = control("Passage status: Open — choose a status");
		over(button);
		vi.advanceTimersByTime(400);
		press(button);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("stays closed when a click redraws the control under a pointer that has not moved", () => {
		const row = document.body.createDiv();
		const before = control("Apply edit", row);
		over(before);
		vi.advanceTimersByTime(1000);
		press(before);
		// The click applies the edit and the toolbar is drawn again: a new button, the same place.
		before.remove();
		const after = control("Apply edit", row);
		over(after);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);

		// The pointer moves off and onto another control: help works again.
		const next = control("Reject", row);
		over(next, after, [560, 110]);
		vi.advanceTimersByTime(1000);
		expect(visible()).toBe(true);
		expect(box()!.textContent).toBe("Reject");
	});

	it("stays closed when the hand slipped between the press and the lift", () => {
		// The click acts on the lift. What it redraws appears where the pointer is then.
		const row = document.body.createDiv();
		const before = control("Apply edit", row);
		over(before);
		vi.advanceTimersByTime(1000);
		press(before);
		lift(before, [513, 112]);
		before.remove();
		const after = control("Apply edit", row);
		over(after, null, [513, 112]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("stays closed when a key redraws the control under a pointer that has not moved", () => {
		// Typing in the note redraws the toolbar. The editor keeps its keys to itself, so the key is heard on its way down.
		const row = document.body.createDiv();
		const note = document.body.createEl("textarea");
		note.addEventListener("keydown", (event) => event.stopPropagation());
		const before = control("Apply edit", row);
		over(before);
		move(before, [514, 113]);
		note.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		before.remove();
		const after = control("Apply edit", row);
		over(after, null, [514, 113]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);

		const next = control("Reject", row);
		over(next, after, [560, 110]);
		vi.advanceTimersByTime(1000);
		expect(box()!.textContent).toBe("Reject");
	});

	it("stays closed when the toolbar is drawn again while the button is still held and the hand slips", () => {
		// The toolbar acts on the press. Its new button is under the pointer before the button lifts.
		const row = document.body.createDiv();
		const before = control("Next pending edit", row);
		over(before);
		vi.advanceTimersByTime(1000);
		press(before);
		before.remove();
		const after = control("Previous pending edit", row);
		after.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, buttons: 1, clientX: 513, clientY: 112 }));
		vi.advanceTimersByTime(100);
		expect(visible()).toBe(false);
		lift(after, [513, 112]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);

		const next = control("Reject", row);
		over(next, after, [560, 110]);
		vi.advanceTimersByTime(1000);
		expect(box()!.textContent).toBe("Reject");
	});

	it("stays closed on the row drawn under the pointer where a dragged row was dropped", () => {
		// A drag of a row sends no lift. The list is drawn again at the drop, with the dragged row gone from where it was.
		const list = document.body.createDiv();
		const grip = control("Drag to reorder the queue", list);
		const target = list.createDiv();
		over(grip);
		vi.advanceTimersByTime(1000);
		press(grip);
		target.dispatchEvent(new MouseEvent("drop", { bubbles: true, clientX: 520, clientY: 300 }));
		grip.remove();
		const after = control("Drag to reorder the queue", list);
		over(after, null, [520, 300]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("keeps the drop's place when the drag's end reports another", () => {
		const list = document.body.createDiv();
		const grip = control("Drag to reorder the queue", list);
		const target = list.createDiv();
		press(grip);
		target.dispatchEvent(new MouseEvent("drop", { bubbles: true, clientX: 520, clientY: 300 }));
		grip.dispatchEvent(new MouseEvent("dragend", { bubbles: true, clientX: 0, clientY: 0 }));
		grip.remove();
		const after = control("Drag to reorder the queue", list);
		over(after, null, [520, 300]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("stays closed where a drag ended with no drop", () => {
		const list = document.body.createDiv();
		const grip = control("Drag to reorder the queue", list);
		press(grip);
		grip.dispatchEvent(new MouseEvent("dragend", { bubbles: true, clientX: 520, clientY: 300 }));
		grip.remove();
		const after = control("Drag to reorder the queue", list);
		over(after, null, [520, 300]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("stays closed on a control the pointer was slid onto with the button held, until it leaves and comes back", () => {
		// A choice: the author let go there, they did not point at it.
		const first = control("Apply edit"), second = control("Reject");
		press(first);
		second.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, buttons: 1, relatedTarget: first, clientX: 560, clientY: 110 }));
		lift(second, [560, 110]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
		out(second, null);
		over(second, null, [562, 111]);
		vi.advanceTimersByTime(1000);
		expect(box()!.textContent).toBe("Reject");
	});

	it("does not count Shift as a press at the pointer's place", () => {
		const row = document.body.createDiv();
		const before = control("Apply edit", row);
		over(before);
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
		before.remove();
		// Shift changes the toolbar's buttons, and the new one under the pointer says what a click now does.
		const after = control("Apply and go to the next change", row);
		over(after);
		vi.advanceTimersByTime(1000);
		expect(box()!.textContent).toBe("Apply and go to the next change");
	});

	it("uses the lift as the pointer's place when a key comes next", () => {
		// A control that takes the press for itself gets no mouse moves until the lift.
		const row = document.body.createDiv();
		const before = control("Apply edit", row);
		over(before, null, [513, 112]);
		press(before, "mouse", [513, 112]);
		lift(before, [516, 114]);
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		before.remove();
		const after = control("Apply edit", row);
		over(after, null, [516, 114]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("forgets the pointer's place once the pointer has left the window", () => {
		const row = document.body.createDiv();
		const before = control("Apply edit", row);
		press(before, "mouse", [300, 300]);
		lift(before, [300, 300]);
		over(before);
		out(before, null);
		vi.advanceTimersByTime(150);
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		// The pointer comes back in where it left. The key did not put a press there.
		over(before);
		vi.advanceTimersByTime(1000);
		expect(visible()).toBe(true);
	});

	it("stays closed when the click itself scrolls the page", () => {
		// A click on Next moves the note to its next passage, and the toolbar is drawn again. The author did not scroll.
		const row = document.body.createDiv();
		const before = control("Next pending edit", row);
		over(before);
		vi.advanceTimersByTime(1000);
		press(before);
		lift(before);
		document.body.dispatchEvent(new Event("scroll"));
		before.remove();
		const after = control("Next pending edit", row);
		over(after);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
	});

	it("opens again after a click once the pointer has left the window and come back", () => {
		const button = control("Start this session");
		over(button);
		vi.advanceTimersByTime(1000);
		press(button);
		out(button, null);
		over(button, null, [505, 119]);
		vi.advanceTimersByTime(1000);
		expect(visible()).toBe(true);
	});

	it("stays open while Shift is held, and closes when the author types", () => {
		const button = control("Apply and go to the next change");
		over(button);
		vi.advanceTimersByTime(1000);
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
		expect(visible()).toBe(true);
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		expect(visible()).toBe(false);
	});

	it("shows the new text when the label changes while it is open", () => {
		// Holding Shift over the toolbar's Apply button changes what a click does, and its label.
		const button = control("Apply edit");
		over(button);
		vi.advanceTimersByTime(1000);
		setHoverLabel(button, "Apply and go to the next change");
		expect(visible()).toBe(true);
		expect(box()!.textContent).toBe("Apply and go to the next change");
		expect(px("--editorialist-tooltip-width")).toBe("Apply and go to the next change".length * 6 + 24);
	});

	it("does not measure again when the same label is written again", () => {
		const button = control("Apply edit");
		over(button);
		vi.advanceTimersByTime(1000);
		const measured = layouts;
		setHoverLabel(button, "Apply edit");
		expect(layouts).toBe(measured);
		expect(visible()).toBe(true);
	});

	it("ignores the mouse events a tap on a touch screen sends", () => {
		const button = control("Start this session");
		press(button, "touch");
		button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
		over(button, null, [512, 112]);
		vi.advanceTimersByTime(2000);
		expect(visible()).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("closes when its control is removed while the pointer stays still", () => {
		const button = control("Jump to this passage");
		over(button);
		vi.advanceTimersByTime(1000);
		button.remove();
		vi.advanceTimersByTime(250);
		expect(visible()).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("closes when the control's label becomes a name without hover text", () => {
		const row = document.body.createDiv();
		const button = control("Open the source document", row);
		over(button);
		vi.advanceTimersByTime(1000);
		setAccessibleLabel(button, "Open the source document");
		expect(button.hasAttribute(HOVER_TEXT_ATTR)).toBe(false);
		expect(visible()).toBe(false);
	});

	it("closes when something else takes the hover text off the control", () => {
		const button = control("Open the source document");
		over(button);
		vi.advanceTimersByTime(1000);
		button.removeAttribute(HOVER_TEXT_ATTR);
		vi.advanceTimersByTime(250);
		expect(visible()).toBe(false);
	});

	it("leaves a label it did not write, inside its control, to Obsidian", () => {
		const row = control("Open this scene");
		const inner = row.createSpan({ attr: { "aria-label": "Obsidian's own" } });
		over(inner);
		vi.advanceTimersByTime(1000);
		expect(visible()).toBe(false);
	});

	it("closes when the page under it scrolls", () => {
		const list = document.body.createDiv();
		const button = control("Drag to reorder the queue", list);
		over(button);
		vi.advanceTimersByTime(1000);
		list.dispatchEvent(new Event("scroll"));
		expect(visible()).toBe(false);
	});
});

describe("the box", () => {
	it("is narrowed to the least width that keeps its lines", () => {
		// At 300 px wide this text takes two lines. Two lines need half the text's width, plus the padding.
		const text = "Plan seven pieces of work around your time and deadlines, starting with today";
		const least = Math.ceil((text.length * 6) / 2) + 24;
		expect(least).toBeLessThan(280);
		const button = control(text);
		over(button);
		vi.advanceTimersByTime(1000);
		const width = px("--editorialist-tooltip-width");
		expect(width).toBeGreaterThanOrEqual(least);
		expect(width).toBeLessThanOrEqual(least + 2);
	});

	it("does not search for a width when the text did not wrap", () => {
		const button = control("Move to today");
		over(button);
		vi.advanceTimersByTime(1000);
		expect(px("--editorialist-tooltip-width")).toBe(13 * 6 + 24);
		expect(layouts).toBeLessThanOrEqual(3);
	});

	it("sits below its control, centred, with the arrow in the middle", () => {
		const button = control("Move to today");
		over(button);
		vi.advanceTimersByTime(1000);
		expect(box()!.classList.contains("is-bottom")).toBe(true);
		expect(px("--editorialist-tooltip-top")).toBe(100 + 20 + 8);
		expect(px("--editorialist-tooltip-left")).toBe(510 - 51);
		expect(px("--editorialist-tooltip-arrow")).toBe(51);
	});

	it("moves above its control when there is no room below", () => {
		controlRect = { left: 500, top: 770, width: 20, height: 20 };
		const button = control("Move to today");
		over(button);
		vi.advanceTimersByTime(1000);
		expect(box()!.classList.contains("is-top")).toBe(true);
		expect(px("--editorialist-tooltip-top")).toBe(770 - 8 - 36);
	});

	it("stays below, inside the window, when there is no room above or below", () => {
		Object.defineProperty(window, "innerHeight", { value: 60, configurable: true });
		controlRect = { left: 500, top: 20, width: 20, height: 20 };
		const button = control("Move to today");
		over(button);
		vi.advanceTimersByTime(1000);
		expect(box()!.classList.contains("is-bottom")).toBe(true);
		// The box is 36 px tall: its bottom stops 8 px short of the window's.
		expect(px("--editorialist-tooltip-top")).toBe(60 - 36 - 8);
	});

	it("stays inside the window at its left edge, with the arrow still on the control", () => {
		controlRect = { left: 4, top: 100, width: 24, height: 24 };
		const button = control("Hide toolbar");
		over(button);
		vi.advanceTimersByTime(1000);
		expect(px("--editorialist-tooltip-left")).toBe(8);
		// The control's centre is 16 px from the window's edge, so 8 px into the box; the arrow stops 12 px from the corner.
		expect(px("--editorialist-tooltip-arrow")).toBe(12);
	});

	it("stays inside the window at its right edge, with the arrow still on the control", () => {
		controlRect = { left: 970, top: 100, width: 20, height: 20 };
		const button = control("Move to today");
		over(button);
		vi.advanceTimersByTime(1000);
		// The box is 102 px wide: its left edge stops 8 px short of the window's right edge.
		expect(px("--editorialist-tooltip-left")).toBe(1000 - 102 - 8);
		expect(px("--editorialist-tooltip-arrow")).toBe(102 - 12);
	});
});

describe("starting and stopping", () => {
	it("listens in a window once, however many labels are written there", () => {
		const add = vi.spyOn(document, "addEventListener");
		control("One");
		control("Two");
		listenForHoverHelp(document);
		expect(add.mock.calls.filter(([type]) => type === "mouseover")).toHaveLength(1);
	});

	it("removes its box and stops listening when the plugin unloads", () => {
		const button = control("Move to today");
		over(button);
		vi.advanceTimersByTime(1000);
		stopHoverHelp();
		expect(box()).toBeNull();
		over(button);
		vi.advanceTimersByTime(1000);
		expect(box()).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("forgets where the pointer was when the plugin unloads", () => {
		const first = control("Move to today");
		over(first);
		stopHoverHelp();
		startHoverHelp();
		const button = control("Start this session");
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		over(button);
		vi.advanceTimersByTime(1000);
		expect(visible()).toBe(true);
	});

	it("does not start again for a panel that finishes drawing after the plugin unloads", () => {
		stopHoverHelp();
		const add = vi.spyOn(document, "addEventListener");
		const button = control("Move to today");
		expect(add).not.toHaveBeenCalled();
		over(button);
		vi.advanceTimersByTime(1000);
		expect(box()).toBeNull();
	});
});

describe("the stylesheet", () => {
	const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "styles.css"), "utf8").replace(/\s+/g, " ");

	it("tells Obsidian not to draw its own tooltip for a control with hover help", () => {
		expect(css).toContain(`[${HOVER_TEXT_ATTR}] { --no-tooltip: true; }`);
	});

	it("tells Obsidian not to draw its own tooltip for a dot card's name", () => {
		expect(css).toContain(`[${DOT_CARD_NAME_ATTR}] { --no-tooltip: true; }`);
	});

	it("lets a label Obsidian owns inside such a control show", () => {
		expect(css).toContain(`:where([${HOVER_TEXT_ATTR}]) * { --no-tooltip: initial; }`);
	});
});
