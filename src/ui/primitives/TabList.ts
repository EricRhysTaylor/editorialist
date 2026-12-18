import { setIcon } from "obsidian";

export interface TabSpec<Id extends string> {
	id: Id;
	icon: string;
	label: string;
}

export interface TabListOptions<Id extends string> {
	/** Class of the row; each tab takes `tabCls`, with `-icon` and `-label` inside it. */
	cls: string;
	tabCls: string;
	/** Prefix of each tab's element id, which its panel names as its label. */
	idPrefix: string;
	tabs: readonly TabSpec<Id>[];
	active: Id;
	onSelect: (id: Id) => void;
}

export const tabElementId = (idPrefix: string, id: string): string => `${idPrefix}-${id}`;

/**
 * A row of tabs that a keyboard reaches. The Tab key lands on the selected
 * tab; the arrow keys, Home and End move along the row; Enter or Space selects
 * the tab in focus. The settings tabs were plain boxes with a click handler,
 * so nothing but a pointer could change tab.
 */
export function renderTabList<Id extends string>(parent: HTMLElement, options: TabListOptions<Id>): Map<Id, HTMLElement> {
	const row = parent.createDiv({ cls: options.cls, attr: { role: "tablist" } });
	const elements = new Map<Id, HTMLElement>();
	const order = options.tabs.map((tab) => tab.id);

	for (const tab of options.tabs) {
		const selected = tab.id === options.active;
		const el = row.createDiv({
			cls: options.tabCls + (selected ? " is-active" : ""),
			attr: {
				role: "tab",
				id: tabElementId(options.idPrefix, tab.id),
				"aria-selected": String(selected),
				tabindex: selected ? "0" : "-1",
			},
		});
		setIcon(el.createSpan({ cls: `${options.tabCls}-icon` }), tab.icon);
		el.createSpan({ cls: `${options.tabCls}-label`, text: tab.label });
		el.addEventListener("click", () => options.onSelect(tab.id));
		el.addEventListener("keydown", (event) => {
			// Cmd+Left and the like belong to the app, not to the row.
			if (event.altKey || event.ctrlKey || event.metaKey) return;
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				options.onSelect(tab.id);
				return;
			}
			const target = neighbourTab(event.key, order.indexOf(tab.id), order.length);
			if (target === null) return;
			event.preventDefault();
			const next = order[target];
			if (next !== undefined) elements.get(next)?.focus();
		});
		elements.set(tab.id, el);
	}
	return elements;
}

/**
 * A keydown handler for a page that runs its own Tab order, so that Tab on the
 * page itself goes into the tab row. Obsidian's Settings does this from 1.15:
 * from the page, Tab goes to the first Setting row and to nothing else. A tab
 * row is no Setting row, so Tab skipped it, and on a page with no Setting row
 * Tab did nothing. Listen in the capture phase, ahead of the page's own handler.
 */
export function enterTabListOnTab(page: HTMLElement, selectedTab: () => HTMLElement | undefined): (event: KeyboardEvent) => void {
	return (event) => {
		if (event.target !== page || event.key !== "Tab") return;
		if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
		// The page outlives this tab row when it is shared, as Obsidian's is by
		// every settings tab. A row that has left it takes no key from the page.
		const tab = selectedTab();
		if (!tab?.isConnected) return;
		event.preventDefault();
		tab.focus();
	};
}

/** The tab an arrow, Home or End key moves focus to; null for any other key. */
export function neighbourTab(key: string, index: number, count: number): number | null {
	switch (key) {
		case "ArrowRight":
			return (index + 1) % count;
		case "ArrowLeft":
			return (index - 1 + count) % count;
		case "Home":
			return 0;
		case "End":
			return count - 1;
		default:
			return null;
	}
}
