// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as obsidian from "obsidian";
import { DOT_CARD_NAME_ATTR, setAccessibleLabel, setDotCardName, setHoverLabel } from "./AccessibleLabel";
import { HOVER_TEXT_ATTR, startHoverHelp, stopHoverHelp } from "./HoverHelp";

vi.mock("obsidian", async () => await import("../../../tests/mocks/obsidianDom"));

function fixture() {
	const spans: { id: string; parentElement: object; text: string; hidden: boolean; setText(value: string): void }[] = [];
	const parent = { createSpan: (options: { attr: { id: string; hidden: string } }) => {
		const span = { id: options.attr.id, parentElement: parent, text: "", hidden: options.attr.hidden === "", setText(value: string) { this.text = value; } };
		spans.push(span);
		return span;
	} };
	const attributes = new Map<string, string>([["title", "Finish task"], ["aria-label", "Finish task"], ["aria-pressed", "false"]]);
	const control = { parentElement: parent, setAttribute: (name: string, value: string) => attributes.set(name, value), removeAttribute: (name: string) => attributes.delete(name) };
	return { control: control as unknown as HTMLElement, attributes, spans };
}

describe("accessible control names without hover labels", () => {
	it("retains a resolvable name while removing both tooltip mechanisms", () => {
		const { control, attributes, spans } = fixture();
		setAccessibleLabel(control, "Finish the engagement task");
		expect(attributes.has("title")).toBe(false);
		expect(attributes.has("aria-label")).toBe(false);
		expect(attributes.get("aria-labelledby")).toBe(spans[0]?.id);
		expect(spans[0]?.text).toBe("Finish the engagement task");
		expect(spans[0]?.hidden).toBe(true);
		expect(attributes.get("aria-pressed")).toBe("false");
	});

	it("updates the existing name for modifier and toggle changes", () => {
		const { control, attributes, spans } = fixture();
		setAccessibleLabel(control, "Finish task");
		const id = attributes.get("aria-labelledby");
		setAccessibleLabel(control, "Reopen task");
		expect(spans).toHaveLength(1);
		expect(attributes.get("aria-labelledby")).toBe(id);
		expect(spans[0]?.text).toBe("Reopen task");
	});

	it("keeps controls in separate windows associated with their own labels", () => {
		const first = fixture(), second = fixture();
		setAccessibleLabel(first.control, "Open source");
		setAccessibleLabel(second.control, "Open source");
		expect(first.attributes.get("aria-labelledby")).not.toBe(second.attributes.get("aria-labelledby"));
		expect(first.spans[0]?.parentElement).toBe(first.control.parentElement);
		expect(second.spans[0]?.parentElement).toBe(second.control.parentElement);
	});
});

describe("controls that say what they do on hover", () => {
	afterEach(() => {
		stopHoverHelp();
		document.body.replaceChildren();
	});

	it("gives an icon-only control a hover label in place of a hidden name", () => {
		const row = document.body.createDiv();
		const button = row.createEl("button", { attr: { title: "Edit" } });
		setAccessibleLabel(button, "Edit");
		expect(row.querySelectorAll("span[hidden]")).toHaveLength(1);
		setHoverLabel(button, "Edit “Query letter”");
		expect(button.getAttribute("aria-label")).toBe("Edit “Query letter”");
		expect(button.getAttribute(HOVER_TEXT_ATTR)).toBe("Edit “Query letter”");
		expect(button.hasAttribute("aria-labelledby")).toBe(false);
		expect(button.hasAttribute("title")).toBe(false);
		expect(row.querySelectorAll("span[hidden]")).toHaveLength(0);
	});

	it("names a dot for screen readers and marks it, so nothing draws the name on screen", () => {
		const dot = document.body.createEl("button");
		setDotCardName(dot, "Mon, Dec 7. 1 session not done.");
		expect(dot.getAttribute("aria-label")).toBe("Mon, Dec 7. 1 session not done.");
		expect(dot.hasAttribute(DOT_CARD_NAME_ATTR)).toBe(true);
		expect(dot.hasAttribute(HOVER_TEXT_ATTR)).toBe(false);
	});

	it("hands the text to Editorialist's hover component, not to Obsidian's tooltip", () => {
		startHoverHelp();
		const tooltip = vi.spyOn(obsidian, "setTooltip");
		const listen = vi.spyOn(document, "addEventListener");
		const button = document.body.createEl("button");
		setHoverLabel(button, "Move to today");
		expect(tooltip).not.toHaveBeenCalled();
		expect(listen.mock.calls.some(([type]) => type === "mouseover")).toBe(true);
	});

	it("takes the hover text away when the label becomes a name only", () => {
		const row = document.body.createDiv();
		const button = row.createEl("button");
		setHoverLabel(button, "Open source");
		setAccessibleLabel(button, "Open source");
		expect(button.hasAttribute(HOVER_TEXT_ATTR)).toBe(false);
		expect(button.hasAttribute("aria-label")).toBe(false);
		expect(button.getAttribute("aria-labelledby")).toBe(row.querySelector("span[hidden]")?.id);
	});
});
