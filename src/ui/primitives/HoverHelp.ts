/**
 * Hover help for Editorialist.
 *
 * One component draws the hover text on Editorialist's controls. Obsidian's
 * own tooltip is not used for them: it fills each line to its full width and
 * leaves what is left on the last line, and its box stays wider than its text.
 *
 * Text reaches the component as `data-editorialist-tip` on the control.
 * `setHoverLabel` in AccessibleLabel.ts is the only writer; it also calls
 * `listenForHoverHelp` for the control's window, which is what starts the
 * component there. Obsidian opens some windows without telling plugins
 * (Settings in its own window, since Obsidian 1.15). The plugin calls
 * `startHoverHelp` when it loads and `stopHoverHelp` when it unloads.
 *
 * Two sizes, chosen from the text by `hoverContentFor`:
 *  - a hint: centred, lines evened out by the browser;
 *  - a card: left-aligned, with a bold name on top when the text gives one.
 * The box is then narrowed until it fits its lines (`fitWidth`), and kept on
 * screen (`place`).
 *
 * The dot card (DotPopover.ts) is a different thing: it has a layout of its
 * own and stays as it is. Radial Timeline has the same component in
 * `src/utils/hoverHelp.ts`; keep the two alike.
 */

export type HoverSide = "top" | "bottom";
export type HoverSize = "hint" | "card";
export interface HoverContent { size: HoverSize; name: string | null; body: string }

/** The attribute the component reads from a control. */
export const HOVER_TEXT_ATTR = "data-editorialist-tip";

/** Hover text up to this long is a hint. Longer text reads as a paragraph, so it is a card. */
export const HOVER_HINT_MAX_CHARS = 120;
/** A first paragraph up to this long, with no full stop, is the card's name. */
export const HOVER_NAME_MAX_CHARS = 40;

/** A control waits this long before its help shows: the wait Obsidian's own tooltips have, so the two feel alike side by side. */
const SHOW_DELAY_MS = 1000;
/** Help that closed this recently opens at once on the next control, so a row of buttons reads without a wait at each. */
const WARM_MS = 300;
const HIDE_DELAY_MS = 100;
/** How often open help checks that its control is still on the page. */
const WATCH_MS = 250;
/** Space between the control and the box, and between the box and the window edge. */
const GAP_PX = 8;
const EDGE_PX = 8;
/** The arrow stays this far from the box's corners. */
const ARROW_INSET_PX = 12;

const BOX_CLASS = "editorialist-tooltip";
const TARGET_SELECTOR = `[${HOVER_TEXT_ATTR}]`;
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

/** A tap also sends mouse events, a moment later. Hover help is for a pointer that rests, so those are skipped. */
const TOUCH_QUIET_MS = 500;

/** False until the plugin loads and again once it unloads, so a panel that finishes drawing after unload cannot start the component again. */
let active = false;
// One box at a time, in the window of the control under the pointer.
let tipEl: HTMLElement | null = null;
let currentTarget: Element | null = null;
/** The control whose help a click or key press closed. It stays closed until the pointer leaves. */
let dismissedTarget: Element | null = null;
/**
 * Where the pointer was at the author's last press, lift or key press. A click
 * or a key often redraws a control, and the new control under a pointer that
 * has not moved gets a mouseover of its own. Help stays closed until a
 * mouseover comes from somewhere else: the author did not point at it.
 */
let pressPoint: { x: number; y: number } | null = null;
/** Where the pointer is, as far as the component has heard. */
let pointerAt: { x: number; y: number } | null = null;
/** Whether a drop has come since the last press. The drop's place is the one to keep. */
let dropped = false;
let touchedAt = 0;
let shown = false;
/** The text in the box, to tell a changed label from the same one written again. */
let shownText = "";
let hiddenAt = 0;
let showTimer: number | null = null;
let hideTimer: number | null = null;
/** Runs only while help is on screen, to close it if its control goes away. */
let watchTimer: number | null = null;
/** Each window the component listens in, with the call that stops it there. */
const listening = new Map<Document, () => void>();

function elementOf(target: EventTarget | null): Element | null {
	// Not `instanceof Element`: a control in a pop-out window belongs to that window's Element.
	const node = target as Node | null;
	if (!node || typeof node.nodeType !== "number") return null;
	return node.nodeType === 1 ? node as Element : node.parentElement;
}

function resolveTarget(eventTarget: EventTarget | null): Element | null {
	const start = elementOf(eventTarget);
	if (!start) return null;
	const target = start.closest(TARGET_SELECTOR);
	if (!target) return null;
	// A label inside the control that this component did not write is drawn by Obsidian. It owns the hover there.
	const labelled = start.closest("[aria-label]");
	if (labelled && labelled !== target && target.contains(labelled)) return null;
	return target.getAttribute(HOVER_TEXT_ATTR) ? target : null;
}

/** How a text is drawn: its size, and its name when the first short paragraph is one. */
export function hoverContentFor(text: string): HoverContent {
	const paragraphs = text.split(/\n{2,}/);
	const first = (paragraphs[0] ?? "").trim();
	const named = paragraphs.length >= 2 && first.length > 0 && first.length <= HOVER_NAME_MAX_CHARS
		&& !first.includes("\n") && !/[.!?]$/.test(first);
	if (named) return { size: "card", name: first, body: paragraphs.slice(1).join("\n\n").trim() };
	const isList = /^\s*[-*•]\s/m.test(text);
	const length = text.replace(/\s+/g, " ").trim().length;
	return { size: isList || length > HOVER_HINT_MAX_CHARS ? "card" : "hint", name: null, body: text.trim() };
}

/** Let the component start. Called when the plugin loads. */
export function startHoverHelp(): void {
	active = true;
}

/**
 * Start the component in a window, once. `setHoverLabel` calls this with the
 * window of each control it writes hover help for.
 */
export function listenForHoverHelp(doc: Document): void {
	if (!active || listening.has(doc)) return;
	// A closed window keeps its document alive only through this list; let it go.
	for (const [open, stop] of listening) {
		if (!open.defaultView) {
			stop();
			listening.delete(open);
		}
	}
	const scrollOptions = { capture: true, passive: true };
	const moveOptions = { capture: true, passive: true };
	doc.addEventListener("mouseover", onMouseOver);
	doc.addEventListener("mouseout", onMouseOut);
	doc.addEventListener("mousemove", onMouseMove, moveOptions);
	// A press or a key means the author has moved on: the help closes and stays
	// closed. Heard on the way down (capture), and as a pointer event: many
	// controls act on pointerdown and stop it there, and the browser then sends
	// no mousedown at all. The editor and some panels stop keys the same way.
	doc.addEventListener("pointerdown", onPointerDown, true);
	doc.addEventListener("pointerup", onPointerUp, true);
	doc.addEventListener("keydown", onKeyDown, true);
	// A drag of a row ends with a drop, and no lift is sent. The row that was
	// dragged may be off the page by then, so its dragend may never get here.
	doc.addEventListener("drop", onDrop, true);
	doc.addEventListener("dragend", onDragEnd, true);
	// Scroll events do not bubble; capture them from any scrolling element. A
	// scroll closes the help and leaves the remembered press alone: a click that
	// moves the note to its next passage scrolls too.
	doc.addEventListener("scroll", hide, scrollOptions);
	listening.set(doc, () => {
		doc.removeEventListener("mouseover", onMouseOver);
		doc.removeEventListener("mouseout", onMouseOut);
		doc.removeEventListener("mousemove", onMouseMove, moveOptions);
		doc.removeEventListener("pointerdown", onPointerDown, true);
		doc.removeEventListener("pointerup", onPointerUp, true);
		doc.removeEventListener("keydown", onKeyDown, true);
		doc.removeEventListener("drop", onDrop, true);
		doc.removeEventListener("dragend", onDragEnd, true);
		doc.removeEventListener("scroll", hide, scrollOptions);
	});
}

/** Stop the component in every window and remove its box. Called when the plugin unloads. */
export function stopHoverHelp(): void {
	active = false;
	hide();
	for (const stop of listening.values()) stop();
	listening.clear();
	tipEl?.remove();
	tipEl = null;
	dismissedTarget = null;
	pressPoint = null;
	pointerAt = null;
	dropped = false;
	touchedAt = 0;
	hiddenAt = 0;
}

/**
 * A control's hover text was written again. If its help is on screen, show the
 * new text (Shift changes what a toolbar button does while the pointer rests
 * on it). `setHoverLabel` and `setAccessibleLabel` call this.
 */
export function hoverLabelChanged(element: Element): void {
	if (element !== currentTarget || !shown) return;
	const text = element.getAttribute(HOVER_TEXT_ATTR);
	if (!text) hide();
	else if (text !== shownText) show(element);
}

function onMouseOver(event: MouseEvent): void {
	pointerAt = { x: event.clientX, y: event.clientY };
	// No help opens while a mouse button is held. The toolbar acts on the press
	// and is drawn again before the button lifts; a drag crosses other controls.
	if (event.buttons) return;
	if (Date.now() - touchedAt < TOUCH_QUIET_MS) return;
	if (pressPoint) {
		// The pointer has not moved since the author's last press: the control under it was drawn there.
		// A press is placed in fractions of a pixel and a mouseover in whole ones, so they can be a pixel apart.
		if (Math.abs(event.clientX - pressPoint.x) <= 1 && Math.abs(event.clientY - pressPoint.y) <= 1) return;
		pressPoint = null;
	}
	const target = resolveTarget(event.target);
	if (!target) {
		dismissedTarget = null;
		hide();
		return;
	}
	if (target === dismissedTarget) return;
	dismissedTarget = null;
	cancelHide();
	if (target === currentTarget) return;

	const warm = shown || Date.now() - hiddenAt < WARM_MS;
	hide();
	currentTarget = target;
	if (warm) {
		show(target);
		return;
	}
	showTimer = window.setTimeout(() => {
		showTimer = null;
		show(target);
	}, SHOW_DELAY_MS);
}

function onMouseOut(event: MouseEvent): void {
	// Still inside the control, or onto another one: mouseover handles the switch.
	if (resolveTarget(event.relatedTarget)) return;
	// The pointer has left, so help that a click closed may open again. Leaving
	// the window fires no mouseover, so this is the only place that hears it.
	dismissedTarget = null;
	// Out of the window: the component no longer knows where the pointer is.
	if (!event.relatedTarget) pointerAt = null;
	if (!currentTarget) return;
	cancelHide();
	hideTimer = window.setTimeout(hide, HIDE_DELAY_MS);
}

function dismiss(): void {
	if (!currentTarget) return;
	dismissedTarget = currentTarget;
	hide();
}

function onPointerDown(event: PointerEvent): void {
	if (event.pointerType === "touch") touchedAt = Date.now();
	dropped = false;
	pressPoint = pointerAt = { x: event.clientX, y: event.clientY };
	dismiss();
}

function onPointerUp(event: PointerEvent): void {
	// The mouse events a tap sends come after the finger lifts.
	if (event.pointerType === "touch") touchedAt = Date.now();
	// A click acts when the button lifts, and the hand may have slipped since
	// the press. What the click redraws appears under this point. A control that
	// takes the press for itself gets no mouse moves until the lift, so this is
	// also the first news of where the pointer went.
	pressPoint = pointerAt = { x: event.clientX, y: event.clientY };
}

/** What a drop redraws appears under this point. */
function onDrop(event: DragEvent): void {
	dropped = true;
	pressPoint = pointerAt = { x: event.clientX, y: event.clientY };
}

/** A drag that ended with no drop (let go over nothing, or Escape). After a drop, the drop's place stands: not every system gives a drag's end a true place. */
function onDragEnd(event: DragEvent): void {
	if (dropped) return;
	pressPoint = pointerAt = { x: event.clientX, y: event.clientY };
}

function onMouseMove(event: MouseEvent): void {
	pointerAt = { x: event.clientX, y: event.clientY };
}

function onKeyDown(event: KeyboardEvent): void {
	// Shift and the other modifiers are held while pointing (Shift changes what a toolbar click does). They are not typing.
	if (MODIFIER_KEYS.has(event.key)) return;
	// A key can redraw a control (typing in the note redraws the toolbar). As
	// after a click, what appears under a pointer that has not moved stays closed.
	if (pointerAt) pressPoint = pointerAt;
	dismiss();
}

/** Help whose control was removed or redrawn while the pointer stayed still would point at nothing; close it. */
function closeIfTargetGone(): void {
	if (!currentTarget?.isConnected || !currentTarget.getAttribute(HOVER_TEXT_ATTR)) hide();
}

function cancelHide(): void {
	if (hideTimer === null) return;
	window.clearTimeout(hideTimer);
	hideTimer = null;
}

function hide(): void {
	cancelHide();
	if (showTimer !== null) {
		window.clearTimeout(showTimer);
		showTimer = null;
	}
	currentTarget = null;
	if (watchTimer !== null) {
		window.clearInterval(watchTimer);
		watchTimer = null;
	}
	if (!shown) return;
	shown = false;
	hiddenAt = Date.now();
	tipEl?.removeClass("is-visible");
}

function ensureTip(doc: Document): HTMLElement {
	// The box lives in the window of the control under the pointer; make a new
	// one when the author hovers in a different window.
	if (tipEl?.ownerDocument === doc && tipEl.isConnected) return tipEl;
	tipEl?.remove();
	// Screen readers already have the text, in the control's aria-label.
	tipEl = doc.body.createDiv({ cls: BOX_CLASS, attr: { "aria-hidden": "true" } });
	return tipEl;
}

/**
 * Narrow the box to the least width that keeps its line count. The browser
 * has already evened out the lines; this takes away the space they left.
 */
function fitWidth(tip: HTMLElement): void {
	tip.style.removeProperty("--editorialist-tooltip-width");
	const natural = tip.getBoundingClientRect();
	if (natural.width <= 0) return;
	const growsAt = (width: number): boolean => {
		tip.style.setProperty("--editorialist-tooltip-width", `${width}px`);
		return tip.getBoundingClientRect().height > natural.height + 0.5;
	};

	// Text that did not wrap is already as narrow as it can be: one check, not a search.
	if (growsAt(natural.width - 1)) {
		tip.style.setProperty("--editorialist-tooltip-width", `${Math.ceil(natural.width)}px`);
		return;
	}
	let lo = natural.width * 0.5;
	let hi = natural.width - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) / 2;
		if (growsAt(mid)) lo = mid;
		else hi = mid;
	}
	tip.style.setProperty("--editorialist-tooltip-width", `${Math.ceil(hi)}px`);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Put the box below its control, or above it when there is no room below,
 * and never off the window. The arrow keeps pointing at the control.
 */
function place(tip: HTMLElement, target: Element): void {
	const view = tip.ownerDocument.defaultView;
	if (!view) return;
	const box = tip.getBoundingClientRect();
	const anchor = target.getBoundingClientRect();
	const centerX = (anchor.left + anchor.right) / 2;

	const roomBelow = anchor.bottom + GAP_PX + box.height <= view.innerHeight - EDGE_PX;
	const roomAbove = anchor.top - GAP_PX - box.height >= EDGE_PX;
	const side: HoverSide = !roomBelow && roomAbove ? "top" : "bottom";

	const left = clamp(centerX - box.width / 2, EDGE_PX, view.innerWidth - box.width - EDGE_PX);
	const top = clamp(side === "bottom" ? anchor.bottom + GAP_PX : anchor.top - GAP_PX - box.height, EDGE_PX, view.innerHeight - box.height - EDGE_PX);
	const arrow = clamp(centerX - left, ARROW_INSET_PX, box.width - ARROW_INSET_PX);

	tip.toggleClass("is-top", side === "top");
	tip.toggleClass("is-bottom", side === "bottom");
	tip.style.setProperty("--editorialist-tooltip-arrow", `${Math.round(arrow)}px`);
	tip.style.setProperty("--editorialist-tooltip-left", `${Math.round(left)}px`);
	tip.style.setProperty("--editorialist-tooltip-top", `${Math.round(top)}px`);
}

function show(target: Element): void {
	const text = target.getAttribute(HOVER_TEXT_ATTR);
	if (!text || !target.isConnected) {
		hide();
		return;
	}
	const tip = ensureTip(target.ownerDocument);
	const content = hoverContentFor(text);

	tip.empty();
	if (content.name) {
		tip.createDiv({ cls: `${BOX_CLASS}__name`, text: content.name });
		tip.createDiv({ cls: `${BOX_CLASS}__body`, text: content.body });
	} else {
		tip.setText(content.body);
	}

	// Start from the plain box at the window's corner, so the last control's
	// size and place do not shape this measurement.
	tip.removeClass("is-visible", "is-top", "is-bottom");
	tip.toggleClass(`${BOX_CLASS}--card`, content.size === "card");
	tip.style.removeProperty("--editorialist-tooltip-left");
	tip.style.removeProperty("--editorialist-tooltip-top");
	fitWidth(tip);
	place(tip, target);

	shown = true;
	shownText = text;
	tip.addClass("is-visible");
	if (watchTimer === null) watchTimer = window.setInterval(closeIfTargetGone, WATCH_MS);
}
