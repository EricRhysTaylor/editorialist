import type {
	ContributorKind,
	ContributorProfile,
	ParsedContributorReference,
	ReviewerResolutionStatus,
	ReviewerType,
} from "../models/ContributorProfile";
import type { ReviewContributor } from "../models/ReviewSuggestion";

const REVIEWER_TYPE_ALIASES: Record<string, ReviewerType> = {
	author: "author",
	"beta reader": "beta-reader",
	"beta-reader": "beta-reader",
	betareader: "beta-reader",
	editor: "editor",
	// The "human-" prefix mirrors "ai-editor", so reviewers and the wiki reach
	// for it; without this row it fell through to "author".
	"human editor": "editor",
	"human-editor": "editor",
	humaneditor: "editor",
	"developmental editor": "developmental-editor",
	"developmental-editor": "developmental-editor",
	developmentaleditor: "developmental-editor",
	"line editor": "line-editor",
	"line-editor": "line-editor",
	lineeditor: "line-editor",
	"copy editor": "copy-editor",
	"copy-editor": "copy-editor",
	copyeditor: "copy-editor",
	"publisher editor": "publisher-editor",
	"publisher-editor": "publisher-editor",
	publishereditor: "publisher-editor",
	agent: "agent",
	"sensitivity reader": "sensitivity-reader",
	"sensitivity-reader": "sensitivity-reader",
	sensitivityreader: "sensitivity-reader",
	ai: "ai-editor",
	"ai editor": "ai-editor",
	"ai-editor": "ai-editor",
	aieditor: "ai-editor",
	"ai developmental editor": "ai-developmental-editor",
	"ai-developmental-editor": "ai-developmental-editor",
	aidevelopmentaleditor: "ai-developmental-editor",
	"ai line editor": "ai-line-editor",
	"ai-line-editor": "ai-line-editor",
	ailineeditor: "ai-line-editor",
	"ai copy editor": "ai-copy-editor",
	"ai-copy-editor": "ai-copy-editor",
	aicopyeditor: "ai-copy-editor",
};

const PROVIDER_ALIASES: Record<string, string> = {
	openai: "OpenAI",
	"open ai": "OpenAI",
	anthropic: "Anthropic",
	google: "Google",
	"google ai": "Google",
	"google deepmind": "Google",
	deepmind: "Google",
	meta: "Meta",
	mistral: "Mistral",
	deepseek: "DeepSeek",
	perplexity: "Perplexity",
	xai: "xAI",
	"x ai": "xAI",
};

interface ContributorIdentitySeed {
	aliasCandidates: string[];
	displayName: string;
	kind: ContributorKind;
	model?: string;
	provider?: string;
	reviewerType: ReviewerType;
}

export function normalizeContributorValue(value: string): string {
	return value
		.toLowerCase()
		.trim()
		.replace(/[._,;:()[\]{}"'`-]+/g, " ")
		.replace(/\s+/g, " ");
}

export function normalizeProviderName(value?: string): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) {
		return undefined;
	}

	const normalized = normalizeContributorValue(trimmed);
	return PROVIDER_ALIASES[normalized] ?? trimmed;
}

export function canonicalizeModelName(value?: string): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) {
		return undefined;
	}

	const collapsed = trimmed.replace(/\s+/g, " ");
	const normalized = normalizeContributorValue(collapsed);

	if (normalized.startsWith("gpt ")) {
		const suffix = collapsed.replace(/^gpt[\s-]*/i, "").trim().replace(/\s+/g, "");
		return suffix ? `GPT-${suffix}` : "GPT";
	}

	if (normalized.startsWith("claude")) {
		return titleCaseWords(collapsed);
	}

	if (normalized.startsWith("gemini")) {
		return titleCaseWords(collapsed);
	}

	return collapsed;
}

export function normalizeReviewerType(
	value?: string,
	fallbackKind: ContributorKind = "human",
): ReviewerType {
	const normalized = value ? normalizeContributorValue(value) : "";
	if (normalized && REVIEWER_TYPE_ALIASES[normalized]) {
		return REVIEWER_TYPE_ALIASES[normalized];
	}

	return fallbackKind === "ai" ? "ai-editor" : "author";
}

export function reviewerTypeToKind(reviewerType: ReviewerType): ContributorKind {
	return reviewerType.startsWith("ai-") ? "ai" : "human";
}

export function inferContributorKind(raw: ParsedContributorReference): ContributorKind {
	const provider = normalizeProviderName(raw.rawProvider);
	const model = canonicalizeModelName(raw.rawModel);
	const reviewerType = raw.rawType ? normalizeContributorValue(raw.rawType) : "";
	const rawName = canonicalizeModelName(raw.rawName);
	const rawNameKey = rawName ? normalizeContributorValue(rawName) : "";

	if (reviewerType.startsWith("ai")) {
		return "ai";
	}

	if (provider || model) {
		return "ai";
	}

	if (
		/^(gpt|claude|gemini|chatgpt|grok|llama|mistral|deepseek|o\d|fable|mythos|anthropic|openai)/.test(rawNameKey)
	) {
		return "ai";
	}

	return "human";
}

export function deriveContributorIdentitySeed(raw: ParsedContributorReference): ContributorIdentitySeed {
	const kindHint = inferContributorKind(raw);
	const reviewerType = normalizeReviewerType(raw.rawType, kindHint);
	const kind = reviewerTypeToKind(reviewerType);
	const provider = normalizeProviderName(raw.rawProvider);
	const rawName = raw.rawName?.trim();
	const normalizedModel = canonicalizeModelName(raw.rawModel);
	const fallbackModel = kind === "ai" ? canonicalizeModelName(rawName) : undefined;
	const model = kind === "ai" ? normalizedModel ?? fallbackModel : undefined;
	const displayName = kind === "ai"
		? model ?? "Unknown AI contributor"
		: rawName || "Unknown contributor";

	const aliasCandidates = uniqueNonEmpty([
		rawName,
		raw.rawModel?.trim(),
		provider && model ? `${provider} ${model}` : undefined,
	]);

	return {
		aliasCandidates: aliasCandidates.filter(
			(alias) => normalizeContributorValue(alias) !== normalizeContributorValue(displayName),
		),
		displayName,
		kind,
		model,
		provider,
		reviewerType,
	};
}

// What a parser needs from the contributor directory: the ability to turn a
// raw reviewer reference into a contributor. Typed here, in core, so the
// parser depends on the capability and not on the directory class in state.
export interface ContributorResolver {
	// `batchId` names the pass the notes came from, for passes the author
	// moved to another contributor.
	resolveContributor(raw: ParsedContributorReference, batchId?: string): ReviewContributor;
}

// The one slug rule for contributor ids. Both the directory's profile ids
// and the synthetic ids of unresolved contributors derive from it, so a raw
// reviewer name always maps to the same id whichever path parsed it.
export function contributorSlug(value: string): string {
	return (
		value
			.toLowerCase()
			.trim()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "unknown"
	);
}

// A suggestion's contributor once it has been matched to a directory profile.
export function buildResolvedContributor(
	profile: ContributorProfile,
	raw: ParsedContributorReference,
	resolutionStatus: ReviewerResolutionStatus,
): ReviewContributor {
	return {
		id: profile.id,
		displayName: profile.displayName,
		kind: profile.kind,
		reviewerType: profile.reviewerType,
		provider: profile.provider,
		model: profile.model,
		reviewerId: profile.id,
		resolutionStatus,
		suggestedReviewerIds: [],
		raw,
	};
}

// A suggestion's contributor when no profile matched. The id is synthetic
// and derived only from the raw name, so every path that leaves a reviewer
// unresolved — the parser, "use suggested reviewer", detaching a profile —
// lands on the same id for the same name.
export function buildUnresolvedContributor(
	raw: ParsedContributorReference,
	suggestedReviewerIds: string[] = [],
): ReviewContributor {
	const seed = deriveContributorIdentitySeed(raw);
	return {
		id: raw.rawName ? `parsed-${contributorSlug(raw.rawName)}` : "parsed-unknown-reviewer",
		displayName: seed.displayName,
		kind: seed.kind,
		reviewerType: seed.reviewerType,
		provider: seed.provider,
		model: seed.model,
		reviewerId: undefined,
		resolutionStatus: "unresolved",
		suggestedReviewerIds,
		raw,
	};
}

export function formatReviewerTypeLabel(reviewerType: ReviewerType): string {
	switch (reviewerType) {
		case "author":
			return "Author";
		case "beta-reader":
			return "Beta reader";
		case "editor":
			return "Editor";
		case "developmental-editor":
			return "Developmental editor";
		case "line-editor":
			return "Line editor";
		case "copy-editor":
			return "Copy editor";
		case "publisher-editor":
			return "Publisher editor";
		case "agent":
			return "Agent";
		case "sensitivity-reader":
			return "Sensitivity reader";
		case "ai-editor":
			return "AI editor";
		case "ai-developmental-editor":
			return "AI developmental editor";
		case "ai-line-editor":
			return "AI line editor";
		case "ai-copy-editor":
			return "AI copy editor";
	}
}

type ProfileRoles = Pick<ContributorProfile, "reviewerType" | "roles">;

/** A cleared profile must not regain its legacy role on the next load. */
export function contributorRoles(profile: ProfileRoles): ReviewerType[] {
	return profile.roles ?? [profile.reviewerType];
}

export function normalizeProfileRoles(value: unknown): ReviewerType[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const known = new Set<unknown>(Object.values(REVIEWER_TYPE_ALIASES));
	return [...new Set(value.filter((role: unknown): role is ReviewerType => known.has(role)))];
}

// A pass keeps the role its notes name, even when its contributor has several.
export function passReviewerType(contributor: Pick<ReviewContributor, "reviewerType" | "raw">): ReviewerType {
	const named = contributor.raw.rawType ? REVIEWER_TYPE_ALIASES[normalizeContributorValue(contributor.raw.rawType)] : undefined;
	return named ?? contributor.reviewerType;
}

// Studio edits are the author's own work, even if their profile also lists
// an editor role. Keep the edits in the plan without a delivery or reply.
export function isOutsideReview(item: { source: { studioId?: string }; contributor: Pick<ReviewContributor, "reviewerType" | "raw"> }): boolean {
	return !item.source.studioId && passReviewerType(item.contributor) !== "author";
}

// The person to answer when a batch is finished: its first outside reviewer.
// Null for the author's own pass, Studio included, and for AI.
export function batchResponder<T extends { source: { batchId?: string; studioId?: string }; contributor: ReviewContributor }>(
	items: readonly T[],
	batchId: string,
): ReviewContributor | null {
	const item = items.find((entry) => entry.source.batchId === batchId && isOutsideReview(entry));
	return item && item.contributor.kind === "human" ? item.contributor : null;
}

// "Morgan Lee · Copy editor". For a contributor on a pass, the pass's role.
export function formatContributorIdentityLabel(
	contributor: Pick<ContributorProfile, "displayName" | "reviewerType" | "roles"> | Pick<ReviewContributor, "displayName" | "reviewerType" | "raw">,
): string {
	const roles = "raw" in contributor ? [passReviewerType(contributor)] : contributorRoles(contributor);
	return [contributor.displayName, ...roles.map(formatReviewerTypeLabel)].join(" · ");
}

export function getLegacyContributorSignatureKind(
	contributor:
		| Pick<ContributorProfile, "kind" | "reviewerType">
		| Pick<ReviewContributor, "kind" | "reviewerType">,
): "author" | "editor" | "beta-reader" | "ai" {
	if (contributor.kind === "ai") {
		return "ai";
	}

	if (contributor.reviewerType === "author") {
		return "author";
	}

	if (contributor.reviewerType === "beta-reader") {
		return "beta-reader";
	}

	return "editor";
}

function titleCaseWords(value: string): string {
	return value
		.split(" ")
		.map((part) => {
			if (!part) {
				return part;
			}

			if (/^[0-9.]+$/.test(part)) {
				return part;
			}

			return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
		})
		.join(" ");
}

function uniqueNonEmpty(values: Array<string | undefined>): string[] {
	const unique: string[] = [];
	for (const value of values) {
		const trimmed = value?.trim();
		if (!trimmed) {
			continue;
		}

		if (unique.some((item) => normalizeContributorValue(item) === normalizeContributorValue(trimmed))) {
			continue;
		}

		unique.push(trimmed);
	}

	return unique;
}
