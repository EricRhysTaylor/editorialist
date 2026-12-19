import { buildDialog } from "./primitives/Dialog";
import { setIcon, type App } from "obsidian";
import { PromiseModal } from "./modals/PromiseModal";
import { buildModalFooter } from "./primitives/ModalFooter";
import { contributorRoles, formatReviewerTypeLabel, reviewerTypeToKind } from "../core/ContributorIdentity";
import { renderContributorBrandMark, resolveContributorAvatarKind } from "../core/ContributorBrandMarks";
import {
	CONTRIBUTOR_ROLE_DEFINITIONS,
	CONTRIBUTOR_STRENGTH_DEFINITIONS,
} from "../core/ContributorStrengths";
import type {
	ContributorAvatarOverride,
	ContributorStrength,
	ContributorProfile,
	ReviewerType,
} from "../models/ContributorProfile";

interface ContributorStrengthsModalOptions {
	profile: ContributorProfile;
}

export interface ContributorStrengthsModalResult {
	displayName: string;
	strengths: ContributorStrength[];
	reviewerType: ReviewerType;
	roles?: ReviewerType[];
	// null = "Auto": clear any stored override and derive the avatar from
	// kind + provider/model brand detection.
	avatar: ContributorAvatarOverride | null;
}

const avatars: [ContributorAvatarOverride | null, string][] = [
	[null, "Automatic"], ["person", "Person"], ["generic-ai", "AI chip"],
	["openai", "OpenAI"], ["anthropic", "Anthropic"], ["gemini", "Gemini"], ["grok", "Grok"],
];

class ContributorStrengthsModal extends PromiseModal<ContributorStrengthsModalResult> {
	constructor(app: App, private readonly options: ContributorStrengthsModalOptions) {
		super(app);
	}

	protected renderContent(): void {
		const { profile } = this.options;
		const { body, footer } = buildDialog(this, "Edit contributor", "small");
		const form = body.createDiv({ cls: "editorialist-profile" });
		const field = (label: string) => {
			const row = form.createEl("label", { cls: "editorialist-profile__row" });
			row.createSpan({ text: label });
			return row;
		};
		const name = field("Display name").createEl("input", {
			type: "text", value: profile.displayName, attr: { placeholder: "Contributor name", required: "" },
		});
		const multiSelect = <T extends string>(title: string, options: readonly { value: T; label: string }[], initial: T[]) => {
			const selected = new Set(initial);
			const group = form.createEl("details", { attr: { "data-field": title.toLowerCase() } });
			const summary = group.createEl("summary");
			summary.createSpan({ text: title });
			const status = summary.createSpan({ cls: "editorialist-profile__status" });
			const choices = group.createDiv({ cls: "editorialist-profile__choices" });
			const updateSummary = () => {
				status.setText(options.filter((item) => selected.has(item.value)).map((item) => item.label).join(", ") || "Optional");
			};
			for (const { label, value } of options) {
				const choice = choices.createEl("label");
				const check = choice.createEl("input", { type: "checkbox", value });
				check.checked = selected.has(value);
				choice.createSpan({ text: label });
				check.addEventListener("change", () => {
					if (check.checked) selected.add(value);
					else selected.delete(value);
					updateSummary();
				});
			}
			updateSummary();
			return selected;
		};
		const initial = contributorRoles(profile);
		const options = CONTRIBUTOR_ROLE_DEFINITIONS.map(({ value, label }) => ({ value, label }));
		// Retain non-preset imported roles as selectable choices when editing.
		for (const value of [...initial, profile.reviewerType]) {
			if (!options.some((item) => item.value === value)) options.push({ value, label: formatReviewerTypeLabel(value) });
		}
		const roles = multiSelect("Roles", options, initial);
		const avatarRow = field("Avatar").createSpan({ cls: "editorialist-profile__avatar" });
		const mark = avatarRow.createSpan({ attr: { "aria-hidden": "true" } });
		const avatar = avatarRow.createEl("select", { cls: "dropdown" });
		for (const [value, text] of avatars) avatar.createEl("option", { text, value: value ?? "" });
		avatar.value = profile.avatar ?? "";
		const strengths = multiSelect("Strengths", CONTRIBUTOR_STRENGTH_DEFINITIONS, profile.strengths ?? []);

		const draft = (): ContributorStrengthsModalResult => ({
			displayName: name.value.trim(),
			// Keep the existing pass fallback while it is selected or the list is blank.
			reviewerType: roles.has(profile.reviewerType) ? profile.reviewerType : [...roles][0] ?? profile.reviewerType,
			// An unchanged inferred role must remain open to refinement on a later pass.
			roles: roles.size === initial.length && initial.every(value => roles.has(value))
				? profile.roles
				: options.map(({ value }) => value).filter((value) => roles.has(value)),
			avatar: avatars.find(([value]) => value === avatar.value)?.[0] ?? null,
			strengths: [...strengths],
		});
		const valid = () => Boolean(name.value.trim());
		const save = () => { if (valid()) this.finish(draft()); };
		const actions = buildModalFooter(footer, {
			className: "editorialist-contributor-modal__actions",
			buttons: [
				{ text: "Cancel", onClick: () => this.finish(null) },
				{ text: "Save", cta: true, enableWhen: valid, onClick: save },
			],
		});
		const sync = () => {
			const result = draft();
			const kind = resolveContributorAvatarKind({
				...profile, displayName: result.displayName, kind: reviewerTypeToKind(result.reviewerType),
				avatar: result.avatar ?? undefined,
			});
			mark.empty();
			if (kind === "person" || kind === "generic-ai") setIcon(mark, kind === "person" ? "user-round" : "cpu");
			else renderContributorBrandMark(mark, kind);
			actions.syncDisabled();
		};
		name.addEventListener("input", sync);
		name.addEventListener("keydown", (event) => {
			if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); save(); }
		});
		form.addEventListener("change", sync);
		sync();
	}
}

export function openContributorStrengthsModal(
	app: App,
	options: ContributorStrengthsModalOptions,
): Promise<ContributorStrengthsModalResult | null> {
	return new ContributorStrengthsModal(app, options).present();
}
