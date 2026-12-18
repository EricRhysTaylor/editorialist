// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type { ContributorProfile } from "../models/ContributorProfile";
import { openContributorStrengthsModal } from "./ContributorStrengthsModal";

vi.mock("obsidian", () => import("../../tests/mocks/obsidianDom"));

const profile: ContributorProfile = {
	id: "m", displayName: "Morgan Lee", kind: "human", reviewerType: "sensitivity-reader",
	aliases: [], createdAt: 1, updatedAt: 2, avatar: "person", strengths: ["tone"],
};

describe("Edit contributor", () => {
	it("keeps an imported role, avatar and folded strengths when only the name changes", async () => {
		const result = openContributorStrengthsModal({} as App, { profile });
		const name = document.querySelector<HTMLInputElement>(".editorialist-profile input")!;
		const save = document.querySelector<HTMLButtonElement>(".editorialist-dialog__footer button.mod-cta")!;
		expect(document.querySelector<HTMLDetailsElement>(".editorialist-profile details")!.open).toBe(false);
		expect(document.querySelector(".editorialist-profile summary")?.textContent).toContain("Tone");
		name.value = "  ";
		name.dispatchEvent(new Event("input"));
		expect(save.disabled).toBe(true);
		name.value = "  Morgan  ";
		name.dispatchEvent(new Event("input"));
		save.click();
		expect(await result).toEqual({ displayName: "Morgan", reviewerType: "sensitivity-reader", avatar: "person", strengths: ["tone"] });
	});

	it("saves the role, automatic avatar and multiple strengths together", async () => {
		const result = openContributorStrengthsModal({} as App, { profile });
		const [role, avatar] = document.querySelectorAll<HTMLSelectElement>(".editorialist-profile select");
		role!.value = "copy-editor";
		avatar!.value = "";
		avatar!.dispatchEvent(new Event("change"));
		document.querySelector<HTMLInputElement>(".editorialist-profile input[type=checkbox]")!.click();
		document.querySelector<HTMLButtonElement>(".editorialist-dialog__footer button.mod-cta")!.click();
		expect(await result).toEqual({ displayName: "Morgan Lee", reviewerType: "copy-editor", avatar: null, strengths: ["tone", "clarity"] });
		expect(profile.strengths).toEqual(["tone"]);
	});
});
