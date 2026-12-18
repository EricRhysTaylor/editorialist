// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { enterTabListOnTab, neighbourTab, renderTabList } from "./TabList";

// The settings tabs were plain boxes with a click handler: no role, no place
// in the Tab order, no key that chose one. Only a pointer could change tab.

vi.mock("obsidian", () => import("../../../tests/mocks/obsidianDom"));

type Id = "core" | "reviewer" | "configuration";

function mount(active: Id = "core") {
	const onSelect = vi.fn();
	const tabs = renderTabList<Id>(document.body, {
		cls: "tabs",
		tabCls: "tab",
		idPrefix: "settings-tab",
		tabs: [
			{ id: "core", icon: "settings", label: "Core" },
			{ id: "reviewer", icon: "users", label: "Contributors" },
			{ id: "configuration", icon: "sliders-horizontal", label: "Configuration" },
		],
		active,
		onSelect,
	});
	const press = (id: Id, key: string): KeyboardEvent => {
		const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
		tabs.get(id)!.dispatchEvent(event);
		return event;
	};
	return { tabs, onSelect, press };
}

beforeEach(() => document.body.replaceChildren());

describe("a row of tabs", () => {
	it("is a tab list whose selected tab is the one the Tab key reaches", () => {
		const { tabs } = mount("reviewer");
		expect(document.body.querySelector(".tabs")?.getAttribute("role")).toBe("tablist");
		expect([...tabs.values()].map((tab) => [tab.getAttribute("role"), tab.getAttribute("aria-selected"), tab.tabIndex])).toEqual([
			["tab", "false", -1],
			["tab", "true", 0],
			["tab", "false", -1],
		]);
		expect(tabs.get("reviewer")!.id).toBe("settings-tab-reviewer");
		expect(tabs.get("reviewer")!.classList.contains("is-active")).toBe(true);
	});

	it("selects the tab in focus on Enter and on Space, without scrolling the page", () => {
		const { onSelect, press } = mount();
		expect(press("configuration", "Enter").defaultPrevented).toBe(true);
		expect(press("reviewer", " ").defaultPrevented).toBe(true);
		expect(onSelect.mock.calls).toEqual([["configuration"], ["reviewer"]]);
	});

	it("moves focus along the row with the arrow keys, Home and End, and wraps", () => {
		const { tabs, onSelect, press } = mount();
		tabs.get("core")!.focus();
		press("core", "ArrowRight");
		expect(document.activeElement).toBe(tabs.get("reviewer"));
		press("reviewer", "End");
		expect(document.activeElement).toBe(tabs.get("configuration"));
		press("configuration", "ArrowRight");
		expect(document.activeElement).toBe(tabs.get("core"));
		press("core", "ArrowLeft");
		expect(document.activeElement).toBe(tabs.get("configuration"));
		press("configuration", "Home");
		expect(document.activeElement).toBe(tabs.get("core"));
		// Moving focus selects nothing: the page redraws only on Enter or Space.
		expect(onSelect).not.toHaveBeenCalled();
	});

	it("still selects on a click, and leaves other keys alone", () => {
		const { tabs, onSelect, press } = mount();
		tabs.get("configuration")!.click();
		expect(onSelect).toHaveBeenCalledWith("configuration");
		expect(press("core", "a").defaultPrevented).toBe(false);
		expect(neighbourTab("Tab", 0, 3)).toBeNull();
	});
});

// Obsidian 1.15 gives its Settings page its own Tab order. With focus on the
// page, Tab went to the first Setting row and skipped the tab row; on a tab
// with no Setting row it did nothing.
describe("a page that keeps the Tab key to itself", () => {
	function mountOnPage() {
		const page = document.body.createDiv({ attr: { tabindex: "-1" } });
		const tabs = renderTabList<Id>(page, {
			cls: "tabs", tabCls: "tab", idPrefix: "settings-tab",
			tabs: [{ id: "core", icon: "settings", label: "Core" }, { id: "reviewer", icon: "users", label: "Contributors" }],
			active: "reviewer", onSelect: vi.fn(),
		});
		// The page's own handler, as Obsidian's: it takes Tab unless someone already did.
		const pageTookTab = vi.fn();
		page.addEventListener("keydown", (event) => { if (event.key === "Tab" && !event.defaultPrevented) pageTookTab(); });
		page.addEventListener("keydown", enterTabListOnTab(page, () => tabs.get("reviewer")), { capture: true });
		const press = (target: HTMLElement, init: KeyboardEventInit): KeyboardEvent => {
			const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
			target.dispatchEvent(event);
			return event;
		};
		return { page, tabs, pageTookTab, press };
	}

	it("sends Tab from the page into the selected tab, ahead of the page's own handler", () => {
		const { page, tabs, pageTookTab, press } = mountOnPage();
		page.focus();
		expect(press(page, { key: "Tab" }).defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(tabs.get("reviewer"));
		expect(pageTookTab).not.toHaveBeenCalled();
	});

	it("leaves Shift+Tab, other keys, and Tab pressed inside the page alone", () => {
		const { page, tabs, press } = mountOnPage();
		page.focus();
		expect(press(page, { key: "Tab", shiftKey: true }).defaultPrevented).toBe(false);
		expect(press(page, { key: "ArrowDown" }).defaultPrevented).toBe(false);
		expect(press(tabs.get("reviewer")!, { key: "Tab" }).defaultPrevented).toBe(false);
		expect(document.activeElement).toBe(page);
	});

	// Obsidian's page is shared by every settings tab. If the listener outlived
	// its row, Tab would be taken and go nowhere on another plugin's settings.
	it("takes no key once the tab row has left the page", () => {
		const { page, tabs, pageTookTab, press } = mountOnPage();
		tabs.get("reviewer")!.parentElement!.remove();
		page.focus();
		expect(press(page, { key: "Tab" }).defaultPrevented).toBe(false);
		expect(pageTookTab).toHaveBeenCalledOnce();
	});
});

describe("a tab and the app's own shortcuts", () => {
	it("leaves an arrow or Enter pressed with Cmd, Ctrl or Alt to the app", () => {
		const { tabs, onSelect } = mount();
		tabs.get("core")!.focus();
		for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
			for (const key of ["ArrowRight", "Enter"]) {
				const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifier });
				tabs.get("core")!.dispatchEvent(event);
				expect(event.defaultPrevented).toBe(false);
			}
		}
		expect(document.activeElement).toBe(tabs.get("core"));
		expect(onSelect).not.toHaveBeenCalled();
	});
});
