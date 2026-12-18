import { buildDialog } from "./primitives/Dialog";
import { setIcon, type App } from "obsidian";
import { PromiseModal } from "./modals/PromiseModal";
import { buildModalFooter } from "./primitives/ModalFooter";
import { formatReviewerTypeLabel, reviewerTypeToKind } from "../core/ContributorIdentity";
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
		const role = field("Role").createEl("select", { cls: "dropdown" });
		// Keep roles imported from other tools even when absent from the six presets.
		const roles = CONTRIBUTOR_ROLE_DEFINITIONS.map(({ value, label }) => ({ value, label }));
		if (!roles.some(({ value }) => value === profile.reviewerType)) {
			roles.unshift({ value: profile.reviewerType, label: formatReviewerTypeLabel(profile.reviewerType) });
		}
		for (const { value, label } of roles) role.createEl("option", { value, text: label });
		role.value = profile.reviewerType;
		const avatarRow = field("Avatar").createSpan({ cls: "editorialist-profile__avatar" });
		const mark = avatarRow.createSpan({ attr: { "aria-hidden": "true" } });
		const avatar = avatarRow.createEl("select", { cls: "dropdown" });
		for (const [value, text] of avatars) avatar.createEl("option", { text, value: value ?? "" });
		avatar.value = profile.avatar ?? "";
		const selected = new Set<ContributorStrength>(profile.strengths);
		const strengths = form.createEl("details");
		const summary = strengths.createEl("summary");
		summary.createSpan({ text: "Strengths" });
		const status = summary.createSpan({ cls: "editorialist-profile__status" });
		const choices = strengths.createDiv({ cls: "editorialist-profile__choices" });
		const updateSummary = () => {
			status.setText(CONTRIBUTOR_STRENGTH_DEFINITIONS.filter((item) => selected.has(item.value))
				.map((item) => item.label).join(", ") || "Optional");
		};
		for (const { label, value } of CONTRIBUTOR_STRENGTH_DEFINITIONS) {
			const choice = choices.createEl("label");
			const check = choice.createEl("input", { type: "checkbox" });
			check.checked = selected.has(value);
			choice.createSpan({ text: label });
			check.addEventListener("change", () => {
				if (check.checked) selected.add(value);
				else selected.delete(value);
				updateSummary();
			});
		}
		updateSummary();

		const draft = (): ContributorStrengthsModalResult => ({
			displayName: name.value.trim(),
			reviewerType: roles.find(({ value }) => value === role.value)?.value ?? profile.reviewerType,
			avatar: avatars.find(([value]) => value === avatar.value)?.[0] ?? null,
			strengths: [...selected],
		});
		const valid = () => Boolean(name.value.trim() && role.value);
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
		role.addEventListener("change", sync);
		avatar.addEventListener("change", sync);
		sync();
	}
}

export function openContributorStrengthsModal(
	app: App,
	options: ContributorStrengthsModalOptions,
): Promise<ContributorStrengthsModalResult | null> {
	return new ContributorStrengthsModal(app, options).present();
}
