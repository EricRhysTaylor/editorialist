import {
	canonicalizeModelName,
	deriveContributorIdentitySeed,
	normalizeContributorValue,
	reviewerTypeToKind,
	buildResolvedContributor,
	buildUnresolvedContributor,
	contributorSlug,
	contributorRoles,
	normalizeProfileRoles,
} from "../core/ContributorIdentity";
import { normalizeContributorStrengths } from "../core/ContributorStrengths";
import { isContributorAvatarOverride } from "../core/ContributorBrandMarks";
import type { ReviewContributor } from "../models/ReviewSuggestion";
import type {
	ContributorAvatarOverride,
	ContributorStrength,
	ParsedContributorReference,
	ContributorProfile,
	ReviewerResolutionStatus,
	ReviewerStats,
	ReviewerType,
} from "../models/ContributorProfile";

export class ContributorDirectory {
	private profiles: ContributorProfile[] = [];
	private didChange = false;
	// Profiles a tentative inspection added or changed, until every inspection
	// that relies on them is kept or discarded. `owners` are the inspections
	// still pending; `used` means a kept inspection or a plain import relied on
	// the profile, so it stays.
	private pending = new Map<string, { original: ContributorProfile | undefined; made: ContributorProfile; owners: Set<object>; used: boolean }>();
	private tentativeOwner: object | null = null;

	setProfiles(profiles: ContributorProfile[]): void {
		this.didChange = false;
		this.profiles = profiles.map((profile) => this.normalizeProfile(profile));
	}

	getProfiles(): ContributorProfile[] {
		return this.profiles.map((profile) => ({
			...profile,
			aliases: [...profile.aliases],
			roles: profile.roles?.slice(),
			strengths: profile.strengths ? [...profile.strengths] : undefined,
		}));
	}

	consumeDidChange(): boolean {
		const didChange = this.didChange;
		this.didChange = false;
		return didChange;
	}

	/**
	 * Run work that may add or update contributors, and hand back `discard`,
	 * which takes those changes out again for a result the caller refuses, and
	 * `keep`, for one it accepts. Call one of them.
	 *
	 * The work's changes are the ones made before its first `await`: an import
	 * resolves every contributor while it parses, synchronously, before reading
	 * any note. Discard undoes only those, and only where a profile still looks
	 * as the work left it, so a contributor edit made meanwhile (in settings, or
	 * by another import) is kept. A profile another pending inspection also
	 * relies on is undone when the last of them is discarded, and stays if any
	 * is kept or a plain import used it. Statistics are worked out from the
	 * decisions, so a rebuild of them meanwhile is not an edit. If the work
	 * throws, its changes are discarded at once.
	 */
	async tentatively<T>(work: () => Promise<T>): Promise<{ value: T; discard: () => void; keep: () => void }> {
		const owner = {};
		const before = new Map(this.profiles.map((profile) => [profile.id, structuredClone(profile)]));
		const outer = this.tentativeOwner;
		this.tentativeOwner = owner;
		let pending: Promise<T>;
		try {
			pending = work();
		} finally {
			this.tentativeOwner = outer;
		}
		const same = (left: ContributorProfile | undefined, right: ContributorProfile | undefined) =>
			left !== undefined && right !== undefined && JSON.stringify(left) === JSON.stringify(right);
		const details = (profile: ContributorProfile): ContributorProfile => ({ ...profile, stats: undefined, updatedAt: 0 });
		for (const profile of this.profiles) {
			const original = before.get(profile.id);
			if (same(original, profile)) continue;
			const entry = this.pending.get(profile.id);
			if (entry) {
				entry.owners.add(owner);
				entry.made = structuredClone(profile);
			} else {
				this.pending.set(profile.id, { original, made: structuredClone(profile), owners: new Set([owner]), used: false });
			}
		}
		let settled = false;
		const release = (undo: boolean) => {
			if (settled) return;
			settled = true;
			let changed = false;
			for (const [id, entry] of [...this.pending]) {
				if (!entry.owners.delete(owner)) continue;
				if (!undo) entry.used = true;
				if (entry.owners.size > 0) continue;
				this.pending.delete(id);
				if (entry.used) continue;
				const index = this.profiles.findIndex((profile) => profile.id === id);
				const current = this.profiles[index];
				if (!current || !same(details(current), details(entry.made))) continue;
				// A new contributor who already has decisions is in use.
				if (!entry.original && (current.stats?.totalSuggestions ?? 0) > 0) continue;
				if (entry.original) this.profiles[index] = { ...structuredClone(entry.original), stats: current.stats };
				else this.profiles.splice(index, 1);
				changed = true;
			}
			// A save may already have written the tentative profile, so the next
			// save must write the directory again.
			if (changed) this.didChange = true;
		};
		const discard = () => release(true);
		const keep = () => release(false);
		try {
			return { value: await pending, discard, keep };
		} catch (error) {
			discard();
			throw error;
		}
	}

	getProfileById(id: string): ContributorProfile | null {
		return this.profiles.find((profile) => profile.id === id) ?? null;
	}

	getSortedProfiles(): ContributorProfile[] {
		return this.getProfiles().sort((left, right) => {
			if (Boolean(left.isStarred) !== Boolean(right.isStarred)) {
				return left.isStarred ? -1 : 1;
			}

			const leftContributions = left.stats?.totalSuggestions ?? 0;
			const rightContributions = right.stats?.totalSuggestions ?? 0;
			if (leftContributions !== rightContributions) {
				return rightContributions - leftContributions;
			}

			return left.displayName.localeCompare(right.displayName);
		});
	}

	// Passes the author moved to another contributor, by batch id.
	private passAssignments: Readonly<Record<string, string>> = {};

	setPassAssignments(assignments: Readonly<Record<string, string>>): void {
		this.passAssignments = { ...assignments };
	}

	// The contributor behind notes from one pass. A pass the author moved to
	// someone else resolves to them, keeping the notes' own raw reference.
	resolveContributor(raw: ParsedContributorReference, batchId?: string): ReviewContributor {
		const assigned = batchId ? this.getProfileById(this.passAssignments[batchId] ?? "") : null;
		if (assigned) {
			return this.toContributor(assigned, raw, "exact");
		}
		const seed = deriveContributorIdentitySeed(raw);
		const rawName = raw.rawName?.trim();
		const exactIdMatch = rawName
			? this.findUniqueProfile((profile) => this.normalizeValue(profile.id) === this.normalizeValue(rawName), raw)
			: null;
		if (exactIdMatch) {
			return this.toContributor(this.mergeProfileIdentity(exactIdMatch, seed), raw, "exact");
		}

		const providerModelMatch = seed.kind === "ai" && seed.model
			? this.findUniqueProfile(
					(profile) =>
						profile.kind === "ai" &&
						this.normalizeValue(profile.model ?? profile.displayName) === this.normalizeValue(seed.model as string) &&
						(!seed.provider ||
							!profile.provider ||
							this.normalizeValue(profile.provider) === this.normalizeValue(seed.provider)),
					raw,
				)
			: null;
		if (providerModelMatch) {
			return this.toContributor(this.mergeProfileIdentity(providerModelMatch, seed), raw, "exact");
		}

		const displayMatch = seed.displayName
			? this.findUniqueProfile(
					(profile) => this.normalizeValue(profile.displayName) === this.normalizeValue(seed.displayName),
					raw,
				)
			: null;
		if (displayMatch) {
			return this.toContributor(this.mergeProfileIdentity(displayMatch, seed), raw, "exact");
		}

		const aliasCandidates = [seed.displayName, ...seed.aliasCandidates];
		const aliasMatch = aliasCandidates.length > 0
			? this.findUniqueProfile(
					(profile) =>
						aliasCandidates.some((candidate) =>
							profile.aliases.some((alias) => this.normalizeValue(alias) === this.normalizeValue(candidate)),
						),
					raw,
				)
			: null;
		if (aliasMatch) {
			return this.toContributor(this.mergeProfileIdentity(aliasMatch, seed), raw, "alias");
		}

		if (seed.displayName.startsWith("Unknown ")) {
			return buildUnresolvedContributor(raw);
		}

		const profile = this.createProfileFromSeed(seed);
		return this.toContributor(profile, raw, "new");
	}

	createProfileFromParsedReviewer(raw: ParsedContributorReference): ContributorProfile {
		return this.createProfileFromSeed(deriveContributorIdentitySeed(raw));
	}

	mergeProfiles(sourceReviewerId: string, targetReviewerId: string): ContributorProfile | null {
		if (sourceReviewerId === targetReviewerId) {
			return this.getProfileById(targetReviewerId);
		}

		const source = this.getProfileById(sourceReviewerId);
		const target = this.getProfileById(targetReviewerId);
		if (!source || !target) {
			return null;
		}

		const nextAliases = [...target.aliases];
		for (const alias of [source.displayName, ...source.aliases]) {
			if (!alias.trim()) {
				continue;
			}
			if (this.normalizeValue(alias) === this.normalizeValue(target.displayName)) {
				continue;
			}
			if (nextAliases.some((item) => this.normalizeValue(item) === this.normalizeValue(alias))) {
				continue;
			}
			nextAliases.push(alias);
		}

		target.aliases = nextAliases;
		target.isStarred = Boolean(target.isStarred || source.isStarred);
		target.provider = target.provider ?? source.provider;
		target.model = target.model ?? source.model;
		const preferred = this.chooseReviewerType(target.reviewerType, source.reviewerType);
		// Inferred profiles must still learn from later passes. Only combine
		// role lists when someone has actually edited one of them.
		if (target.roles !== undefined || source.roles !== undefined) {
			const roles = [target, source].flatMap(profile =>
				profile.roles === undefined && profile.reviewerType === "author" ? [] : contributorRoles(profile));
			target.roles = [...new Set(roles)];
		}
		target.reviewerType = target.roles?.length && !target.roles.includes(preferred) ? target.roles[0]! : preferred;
		target.kind = reviewerTypeToKind(target.reviewerType);
		target.strengths = this.mergeStrengths(source.strengths, target.strengths);
		target.stats = this.mergeStats(source.stats, target.stats);
		target.updatedAt = Date.now();

		this.profiles = this.profiles.filter((profile) => profile.id !== sourceReviewerId);
		this.didChange = true;
		return target;
	}

	addAlias(reviewerId: string, alias: string): ContributorProfile | null {
		const normalizedAlias = alias.trim();
		if (!normalizedAlias) {
			return null;
		}

		const profile = this.getProfileById(reviewerId);
		if (!profile) {
			return null;
		}

		const aliasExists = profile.aliases.some((item) => this.normalizeValue(item) === this.normalizeValue(normalizedAlias));
		if (!aliasExists) {
			profile.aliases = [...profile.aliases, normalizedAlias];
			this.didChange = true;
		}
		profile.updatedAt = Date.now();
		return profile;
	}

	updateProfile(
		reviewerId: string,
		updates: {
			displayName: string;
			reviewerType: ReviewerType;
			roles?: ReviewerType[];
			strengths: ContributorStrength[];
			// undefined = leave unchanged; null = clear back to auto.
			avatar?: ContributorAvatarOverride | null;
		},
	): ContributorProfile | null {
		const profile = this.getProfileById(reviewerId);
		if (!profile) {
			return null;
		}

		const trimmedDisplayName = updates.displayName.trim();
		if (!trimmedDisplayName) {
			return null;
		}

		const nextRoles = normalizeProfileRoles(updates.roles)
			?? (updates.reviewerType === profile.reviewerType ? profile.roles : [updates.reviewerType]);
		const nextType = nextRoles?.length && !nextRoles.includes(updates.reviewerType) ? nextRoles[0]! : updates.reviewerType;
		const nextKind = reviewerTypeToKind(nextType);
		const nextDisplayName = nextKind === "ai"
			? canonicalizeModelName(trimmedDisplayName) ?? trimmedDisplayName
			: trimmedDisplayName;
		const conflictingProfile = this.profiles.find(
			(candidate) =>
				candidate.id !== reviewerId &&
				this.normalizeValue(candidate.displayName) === this.normalizeValue(nextDisplayName),
		);
		if (conflictingProfile) {
			return null;
		}

		const nextAliases = [...profile.aliases];
		if (
			this.normalizeValue(profile.displayName) !== this.normalizeValue(nextDisplayName) &&
			!nextAliases.some((alias) => this.normalizeValue(alias) === this.normalizeValue(profile.displayName))
		) {
			nextAliases.push(profile.displayName);
		}

		const normalizedAliases: string[] = [];
		for (const alias of nextAliases) {
			const trimmedAlias = alias.trim();
			if (!trimmedAlias || this.normalizeValue(trimmedAlias) === this.normalizeValue(nextDisplayName)) {
				continue;
			}
			if (normalizedAliases.some((existing) => this.normalizeValue(existing) === this.normalizeValue(trimmedAlias))) {
				continue;
			}
			normalizedAliases.push(trimmedAlias);
		}

		const nextStrengths = this.normalizeStrengths(updates.strengths);
		const currentStrengths = this.normalizeStrengths(profile.strengths ?? []);
		const nextModel = nextKind === "ai" ? nextDisplayName : profile.model;
		const nextAvatar = updates.avatar === undefined ? profile.avatar : updates.avatar ?? undefined;
		const didChange = profile.displayName !== nextDisplayName
			|| profile.reviewerType !== nextType
			|| JSON.stringify(profile.roles) !== JSON.stringify(nextRoles)
			|| profile.kind !== nextKind
			|| profile.model !== nextModel
			|| profile.avatar !== nextAvatar
			|| JSON.stringify(currentStrengths) !== JSON.stringify(nextStrengths)
			|| JSON.stringify(profile.aliases.map((alias) => this.normalizeValue(alias)))
				!== JSON.stringify(normalizedAliases.map((alias) => this.normalizeValue(alias)));
		if (!didChange) {
			return profile;
		}

		profile.displayName = nextDisplayName;
		profile.kind = nextKind;
		profile.reviewerType = nextType;
		profile.roles = nextRoles;
		profile.aliases = normalizedAliases;
		profile.model = nextModel;
		profile.avatar = nextAvatar;
		profile.strengths = nextStrengths.length > 0 ? nextStrengths : undefined;
		profile.updatedAt = Date.now();
		this.didChange = true;
		return profile;
	}

	setStrengths(reviewerId: string, strengths: ContributorStrength[]): ContributorProfile | null {
		const profile = this.getProfileById(reviewerId);
		if (!profile) {
			return null;
		}

		const normalizedStrengths = this.normalizeStrengths(strengths);
		const currentStrengths = this.normalizeStrengths(profile.strengths ?? []);
		if (JSON.stringify(normalizedStrengths) === JSON.stringify(currentStrengths)) {
			return profile;
		}

		profile.strengths = normalizedStrengths.length > 0 ? normalizedStrengths : undefined;
		profile.updatedAt = Date.now();
		this.didChange = true;
		return profile;
	}

	toggleStar(reviewerId: string): ContributorProfile | null {
		const profile = this.getProfileById(reviewerId);
		if (!profile) {
			return null;
		}

		profile.isStarred = !profile.isStarred;
		profile.updatedAt = Date.now();
		this.didChange = true;
		return profile;
	}

	deleteProfile(reviewerId: string): ContributorProfile | null {
		const profile = this.getProfileById(reviewerId);
		if (!profile) {
			return null;
		}

		this.profiles = this.profiles.filter((candidate) => candidate.id !== reviewerId);
		this.didChange = true;
		return profile;
	}

	clearProfiles(): number {
		const removedCount = this.profiles.length;
		if (removedCount === 0) {
			return 0;
		}

		this.profiles = [];
		this.didChange = true;
		return removedCount;
	}

	setStats(reviewerId: string, stats: ReviewerStats): ContributorProfile | null {
		const profile = this.getProfileById(reviewerId);
		if (!profile) {
			return null;
		}

		profile.stats = {
			...this.createEmptyStats(),
			...stats,
		};
		profile.updatedAt = Date.now();
		this.didChange = true;
		return profile;
	}

	getStats(reviewerId: string): ReviewerStats | null {
		return this.getProfileById(reviewerId)?.stats ?? null;
	}

	ensureProfileFromReassignment(
		displayName: string,
		sourceProfile: ContributorProfile,
	): ContributorProfile {
		const normalizedName = displayName.trim();
		if (!normalizedName) {
			return sourceProfile;
		}

		const exactProfile = this.profiles.find(
			(profile) => this.normalizeValue(profile.displayName) === this.normalizeValue(normalizedName),
		);
		if (exactProfile) {
			return exactProfile;
		}

		return this.createProfileFromParsedReviewer({
			rawModel: sourceProfile.kind === "ai" ? normalizedName : undefined,
			rawName: normalizedName,
			rawProvider: sourceProfile.provider,
			rawType: sourceProfile.reviewerType,
		});
	}

	normalizeValue(value: string): string {
		return normalizeContributorValue(value);
	}

	private toContributor(
		profile: ContributorProfile,
		raw: ParsedContributorReference,
		resolutionStatus: ReviewerResolutionStatus,
	): ReviewContributor {
		const entry = this.pending.get(profile.id);
		if (entry) {
			if (this.tentativeOwner) entry.owners.add(this.tentativeOwner);
			else entry.used = true;
		}
		return buildResolvedContributor(profile, raw, resolutionStatus);
	}

	private findUniqueProfile(
		predicate: (profile: ContributorProfile) => boolean,
		raw: ParsedContributorReference,
	): ContributorProfile | null {
		const matches = this.profiles.filter((profile) => predicate(profile) && this.isCompatibleProfile(profile, raw));
		return matches.length === 1 ? matches[0] ?? null : null;
	}

	private isCompatibleProfile(profile: ContributorProfile, raw: ParsedContributorReference): boolean {
		const seed = deriveContributorIdentitySeed(raw);
		if (profile.kind !== seed.kind) {
			return false;
		}

		if (profile.reviewerType !== seed.reviewerType) {
			const profileKind = reviewerTypeToKind(profile.reviewerType);
			const seedKind = reviewerTypeToKind(seed.reviewerType);
			if (profileKind !== seedKind) {
				return false;
			}
		}

		if (seed.provider && profile.provider && this.normalizeValue(profile.provider) !== this.normalizeValue(seed.provider)) {
			return false;
		}

		if (seed.model && profile.model && this.normalizeValue(profile.model) !== this.normalizeValue(seed.model)) {
			return false;
		}

		return true;
	}

	private createProfileFromSeed(seed: ReturnType<typeof deriveContributorIdentitySeed>): ContributorProfile {
		const now = Date.now();
		const profile: ContributorProfile = {
			id: this.createStableId(seed.displayName, seed.kind, seed.provider, seed.model),
			displayName: seed.displayName,
			kind: seed.kind,
			reviewerType: seed.reviewerType,
			aliases: [...seed.aliasCandidates],
			strengths: undefined,
			provider: seed.provider,
			model: seed.model,
			isStarred: false,
			stats: this.createEmptyStats(),
			createdAt: now,
			updatedAt: now,
		};

		this.profiles = [...this.profiles, profile];
		this.didChange = true;
		return profile;
	}

	private mergeProfileIdentity(
		profile: ContributorProfile,
		seed: ReturnType<typeof deriveContributorIdentitySeed>,
	): ContributorProfile {
		let didUpdate = false;
		const nextAliases = [...profile.aliases];
		for (const alias of seed.aliasCandidates) {
			if (nextAliases.some((item) => this.normalizeValue(item) === this.normalizeValue(alias))) {
				continue;
			}

			nextAliases.push(alias);
			didUpdate = true;
		}

		const nextProvider = profile.provider ?? seed.provider;
		if (nextProvider !== profile.provider) {
			didUpdate = true;
		}

		const nextModel = profile.model ?? seed.model;
		if (nextModel !== profile.model) {
			didUpdate = true;
		}

		// A new pass can refine an inferred role, never overwrite a manual selection.
		const nextReviewerType = profile.roles === undefined
			? this.chooseReviewerType(profile.reviewerType, seed.reviewerType)
			: profile.reviewerType;
		if (nextReviewerType !== profile.reviewerType) {
			didUpdate = true;
		}

		if (!didUpdate) {
			return profile;
		}

		profile.aliases = nextAliases;
		profile.provider = nextProvider;
		profile.model = nextModel;
		profile.reviewerType = nextReviewerType;
		profile.updatedAt = Date.now();
		this.didChange = true;
		return profile;
	}

	private normalizeProfile(profile: ContributorProfile): ContributorProfile {
		const seed = deriveContributorIdentitySeed({
			rawModel: profile.kind === "ai" ? profile.model ?? profile.displayName : undefined,
			rawName: profile.displayName,
			rawProvider: profile.provider,
			rawType: (profile as Partial<ContributorProfile> & { kind?: string; reviewerType?: string }).reviewerType
				?? (profile as Partial<ContributorProfile> & { kind?: string }).kind,
		});
		const aliases = [...new Set([...(profile.aliases ?? []), ...seed.aliasCandidates])]
			.filter((alias) => this.normalizeValue(alias) !== this.normalizeValue(seed.displayName));
		const normalized: ContributorProfile = {
			id: profile.id,
			displayName: seed.displayName,
			kind: seed.kind,
			reviewerType: seed.reviewerType,
			roles: normalizeProfileRoles(profile.roles),
			aliases,
			strengths: this.normalizeStrengths(profile.strengths ?? []),
			provider: seed.provider,
			model: seed.model,
			avatar: isContributorAvatarOverride(profile.avatar) ? profile.avatar : undefined,
			isStarred: profile.isStarred ?? false,
			stats: {
				...this.createEmptyStats(),
				...profile.stats,
			},
			createdAt: profile.createdAt ?? Date.now(),
			updatedAt: profile.updatedAt ?? profile.createdAt ?? Date.now(),
		};

		if (JSON.stringify(normalized) !== JSON.stringify({
			...profile,
			aliases: [...(profile.aliases ?? [])],
			strengths: this.normalizeStrengths(profile.strengths ?? []),
			isStarred: profile.isStarred ?? false,
			stats: {
				...this.createEmptyStats(),
				...profile.stats,
			},
		})) {
			this.didChange = true;
		}

		return normalized;
	}

	// A profile keeps the most specific role it has been given: a named role
	// over the generic "editor", and either over "author", which is what notes
	// without a role default to. A less specific role never replaces one.
	private chooseReviewerType(current: ReviewerType, incoming: ReviewerType): ReviewerType {
		const specificity = (type: ReviewerType): number => type === "author" ? 0 : type === "editor" || type === "ai-editor" ? 1 : 2;
		return specificity(incoming) > specificity(current) ? incoming : current;
	}

	private mergeStats(source?: ReviewerStats, target?: ReviewerStats): ReviewerStats {
		const sourceStats = {
			...this.createEmptyStats(),
			...source,
		};
		const targetStats = {
			...this.createEmptyStats(),
			...target,
		};

		return {
			totalSuggestions: sourceStats.totalSuggestions + targetStats.totalSuggestions,
			accepted: sourceStats.accepted + targetStats.accepted,
			pending: (sourceStats.pending ?? 0) + (targetStats.pending ?? 0),
			deferred: sourceStats.deferred + targetStats.deferred,
			rejected: sourceStats.rejected + targetStats.rejected,
			rewritten: sourceStats.rewritten + targetStats.rewritten,
			unresolved: sourceStats.unresolved + targetStats.unresolved,
			acceptedEdits: (sourceStats.acceptedEdits ?? 0) + (targetStats.acceptedEdits ?? 0),
			acceptedMoves: (sourceStats.acceptedMoves ?? 0) + (targetStats.acceptedMoves ?? 0),
		};
	}

	private mergeStrengths(source?: ContributorStrength[], target?: ContributorStrength[]): ContributorStrength[] | undefined {
		const merged = this.normalizeStrengths([...(target ?? []), ...(source ?? [])]);
		return merged.length > 0 ? merged : undefined;
	}

	private normalizeStrengths(strengths: Array<string>): ContributorStrength[] {
		return normalizeContributorStrengths(strengths);
	}

	private createStableId(displayName: string, kind: ContributorProfile["kind"], provider?: string, model?: string): string {
		const baseSource = kind === "ai" ? `${provider ?? "ai"}-${model ?? displayName}` : displayName;
		const baseId = `contributor-${kind}-${this.slugify(baseSource)}`;
		if (!this.profiles.some((profile) => profile.id === baseId)) {
			return baseId;
		}

		let counter = 2;
		while (this.profiles.some((profile) => profile.id === `${baseId}-${counter}`)) {
			counter += 1;
		}

		return `${baseId}-${counter}`;
	}

	private slugify(value: string): string {
		return contributorSlug(value);
	}

	private createEmptyStats(): ReviewerStats {
		return {
			totalSuggestions: 0,
			accepted: 0,
			pending: 0,
			deferred: 0,
			rejected: 0,
			rewritten: 0,
			unresolved: 0,
			acceptedEdits: 0,
			acceptedMoves: 0,
		};
	}
}
