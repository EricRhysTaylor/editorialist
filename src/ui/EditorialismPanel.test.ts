// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { EditorialismPanel } from "./EditorialismPanel";

vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));

describe("Editorialism reviewer identity", () => {
	it("keeps the delivery reviewer out of the byline and file reviewer filter", () => {
		const delivery = { id: "d", title: "Copy edit", reviewer: "Morgan", files: ["A.md", "B.md"], due: "2027-01-17" };
		const plugin = { getEditorialDeliveries: () => [delivery] };
		const panel = new EditorialismPanel({ app: { vault: { getAbstractFileByPath: () => null } } } as never, plugin as never);
		const summaries = [null, "Fran", "Morgan"].map((reviewer, i) => ({
			title: "File " + i, filePath: ["A.md", "B.md", "C.md"][i], reviewer, totalItems: 1,
			doneItems: 0, status: "active",
		}));
		const render = () => {
			panel.contentEl.empty();
			Reflect.get(panel, "renderList").call(panel, panel.contentEl);
		};
		Object.assign(panel, { summaries, render });
		render();
		const bylines = () => [...panel.contentEl.querySelectorAll(".editorialist-editorialism-panel__list-reviewer")].map(el => el.textContent);
		expect(bylines()).toEqual(["Unattributed", "Fran", "Morgan"]);
		expect(panel.contentEl.textContent).toContain("Delivery reviewer · Morgan");
		expect(panel.contentEl.textContent).toContain("Delivery due");
		const filter = (name: string) => {
			const select = panel.contentEl.querySelector("select")!;
			select.value = name;
			select.dispatchEvent(new Event("change"));
		};
		filter("Morgan");
		expect(bylines()).toEqual(["Morgan"]);
		filter("Unattributed");
		expect(bylines()).toEqual(["Unattributed"]);
		expect(delivery.files).toEqual(["A.md", "B.md"]);
	});
});
