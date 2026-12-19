// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { ContributorDirectory } from "../state/ContributorDirectory";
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
		expect(document.querySelector(".editorialist-profile [data-field=strengths] summary")?.textContent).toContain("Tone");
		name.value = "  ";
		name.dispatchEvent(new Event("input"));
		expect(save.disabled).toBe(true);
		name.value = "  Morgan  ";
		name.dispatchEvent(new Event("input"));
		save.click();
		expect(await result).toEqual({ displayName: "Morgan", reviewerType: "sensitivity-reader", roles: undefined, avatar: "person", strengths: ["tone"] });
	});

	it("saves the role, automatic avatar and multiple strengths together", async () => {
		const result = openContributorStrengthsModal({} as App, { profile });
		const avatar = document.querySelector<HTMLSelectElement>(".editorialist-profile select")!;
		document.querySelector<HTMLInputElement>('[data-field=roles] input[value="sensitivity-reader"]')!.click();
		document.querySelector<HTMLInputElement>('[data-field=roles] input[value="copy-editor"]')!.click();
		avatar.value = "";
		avatar.dispatchEvent(new Event("change"));
		document.querySelector<HTMLInputElement>("[data-field=strengths] input[type=checkbox]")!.click();
		document.querySelector<HTMLButtonElement>(".editorialist-dialog__footer button.mod-cta")!.click();
		expect(await result).toEqual({ displayName: "Morgan Lee", reviewerType: "copy-editor", roles: ["copy-editor"], avatar: null, strengths: ["tone", "clarity"] });
		expect(profile.strengths).toEqual(["tone"]);
	});

	it("can clear every role and save with only a display name", async () => {
		const result = openContributorStrengthsModal({} as App, { profile });
		document.querySelector<HTMLInputElement>("[data-field=roles] input:checked")!.click();
		expect(document.querySelector("[data-field=roles] summary")?.textContent).toContain("Optional");
		const save = document.querySelector<HTMLButtonElement>(".editorialist-dialog__footer button.mod-cta")!;
		expect(save.disabled).toBe(false);
		save.click();
		expect(await result).toMatchObject({ roles: [], reviewerType: profile.reviewerType });
	});

	it("shows and saves several roles without changing the existing fallback or strengths", async () => {
		const result = openContributorStrengthsModal({} as App, { profile });
		document.querySelector<HTMLInputElement>('[data-field=roles] input[value="line-editor"]')!.click();
		expect(document.querySelector("[data-field=roles] summary")?.textContent).toContain("Line editor, Sensitivity reader");
		document.querySelector<HTMLButtonElement>(".editorialist-dialog__footer button.mod-cta")!.click();
		expect(await result).toMatchObject({ roles: ["line-editor", "sensitivity-reader"], reviewerType: "sensitivity-reader", strengths: ["tone"] });
	});
});

it("leaves the role inferred after saving unchanged, so a later pass can refine it", async () => {
	const directory = new ContributorDirectory();
	directory.resolveContributor({ rawName: "Morgan Lee", rawType: "editor" });
	const original = directory.getProfiles()[0]!;
	const result = openContributorStrengthsModal({} as App, { profile: original });
	document.querySelector<HTMLButtonElement>(".editorialist-dialog__footer button.mod-cta")!.click();
	directory.updateProfile(original.id, (await result)!);
	expect(directory.getProfiles()[0]?.roles).toBeUndefined();
	directory.resolveContributor({ rawName: "Morgan Lee", rawType: "developmental-editor" });
	expect(directory.getProfiles()[0]?.reviewerType).toBe("developmental-editor");
});
