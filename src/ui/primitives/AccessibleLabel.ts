import { HOVER_TEXT_ATTR, hoverLabelChanged, listenForHoverHelp } from "./HoverHelp";

/** Name a control without showing that name on hover.
 * Use it where visible text already says what the control does and only
 * the screen-reader name is more specific, or for a group that needs a name
 * and no hover text. A control whose name should show on hover uses
 * setHoverLabel. Never combine it with a native title tooltip.
 */
const labels = new WeakMap<HTMLElement, HTMLSpanElement>();
export function setAccessibleLabel(element: HTMLElement, text: string): void {
	const parent = element.parentElement;
	if (!parent) throw new Error("Attach the control before naming it.");
	let label = labels.get(element);
	if (!label || label.parentElement !== parent) {
		label = parent.createSpan({ attr: { id: `editorialist-label-${crypto.randomUUID()}`, hidden: "" } });
		labels.set(element, label);
	}
	label.setText(text);
	element.setAttribute("aria-labelledby", label.id);
	element.removeAttribute("aria-label");
	element.removeAttribute("title");
	element.removeAttribute(HOVER_TEXT_ATTR);
	hoverLabelChanged(element);
}

/**
 * Name a control and show that name on hover: an icon with no text of its
 * own, a bar that stands for a number, or a control whose hover text adds
 * what a click does. This is the only way hover text is set in Editorialist.
 * The text is the control's aria-label, for screen readers, and Editorialist's
 * hover component (HoverHelp.ts) draws it on screen; styles.css tells
 * Obsidian not to draw the same label as its own tooltip.
 */
export function setHoverLabel(element: HTMLElement, text: string): void {
	labels.get(element)?.remove();
	labels.delete(element);
	element.removeAttribute("aria-labelledby");
	element.removeAttribute("title");
	element.setAttribute("aria-label", text);
	element.setAttribute(HOVER_TEXT_ATTR, text);
	listenForHoverHelp(element.ownerDocument);
	hoverLabelChanged(element);
}

/** Marks an element named by setDotCardName; styles.css turns Obsidian's tooltip off for it. */
export const DOT_CARD_NAME_ATTR = "data-editorialist-dot-name";

/**
 * Name a dot, a day, a mark or one of their groups, where the dot card
 * (DotPopover.ts) shows the detail on hover. The name is a plain aria-label
 * for screen readers; nothing draws it on screen.
 */
export function setDotCardName(element: HTMLElement, text: string): void {
	element.setAttribute("aria-label", text);
	element.setAttribute(DOT_CARD_NAME_ATTR, "");
}
