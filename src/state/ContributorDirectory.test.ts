import { describe, expect, it, vi } from "vitest";
import { ContributorDirectory } from "./ContributorDirectory";
import { ReviewerStatsProjector } from "../services/registry/ReviewerStatsProjector";
import { buildUnresolvedContributor, formatContributorIdentityLabel, passReviewerType } from "../core/ContributorIdentity";

describe("ContributorDirectory.resolveContributor", () => {
	it("creates a profile for a new human reviewer and resolves the same name to it afterwards", () => {
		const directory = new ContributorDirectory();
		const first = directory.resolveContributor({ rawName: "Dr. Smith", rawType: "editor" });
		expect(first.resolutionStatus).toBe("new");
		expect(first.reviewerId).toBeDefined();
		expect(first.displayName).toBe("Dr. Smith");

		const second = directory.resolveContributor({ rawName: "Dr. Smith", rawType: "editor" });
		expect(second.resolutionStatus).toBe("exact");
		expect(second.reviewerId).toBe(first.reviewerId);
		expect(directory.getProfiles()).toHaveLength(1);
	});

	it("keeps the most specific role an editor has been given, and shows each pass in its own", () => {
		const directory = new ContributorDirectory();
		directory.resolveContributor({ rawName: "Morgan Lee" });
		expect(directory.getProfiles()[0]?.reviewerType).toBe("author");
		directory.resolveContributor({ rawName: "Morgan Lee", rawType: "editor" });
		expect(directory.getProfiles()[0]?.reviewerType).toBe("editor");
		directory.resolveContributor({ rawName: "Morgan Lee", rawType: "developmental-editor" });
		const copyEdit = directory.resolveContributor({ rawName: "Morgan Lee", rawType: "copy-editor" });
		directory.resolveContributor({ rawName: "Morgan Lee" });
		expect(directory.getProfiles()[0]?.reviewerType).toBe("developmental-editor");
		expect(passReviewerType(copyEdit)).toBe("copy-editor");
		expect(formatContributorIdentityLabel(copyEdit)).toBe("Morgan Lee · Copy editor");
	});

	it("reads a moved pass as the contributor it was moved to, keeping its notes' own reference", () => {
		const directory = new ContributorDirectory();
		directory.resolveContributor({ rawName: "Morgan Lee", rawType: "developmental-editor" });
		const jo = directory.resolveContributor({ rawName: "Jo Copy", rawType: "copy-editor" });
		directory.setPassAssignments({ "batch-2": jo.reviewerId ?? "" });
		const moved = directory.resolveContributor({ rawName: "Morgan Lee", rawType: "copy-editor" }, "batch-2");
		expect(moved.reviewerId).toBe(jo.reviewerId);
		expect(moved.raw.rawName).toBe("Morgan Lee");
		expect(directory.resolveContributor({ rawName: "Morgan Lee" }, "batch-1").displayName).toBe("Morgan Lee");
		// A pass moved to a contributor since deleted reads as its notes say.
		directory.setPassAssignments({ "batch-2": "gone" });
		expect(directory.resolveContributor({ rawName: "Morgan Lee" }, "batch-2").displayName).toBe("Morgan Lee");
	});

	it("matches a profile by alias and reports it as such", () => {
		const directory = new ContributorDirectory();
		const created = directory.resolveContributor({ rawName: "Dr. Smith", rawType: "editor" });
		expect(directory.addAlias(created.reviewerId ?? "", "Smith")).not.toBeNull();

		const byAlias = directory.resolveContributor({ rawName: "Smith", rawType: "editor" });
		expect(byAlias.resolutionStatus).toBe("alias");
		expect(byAlias.reviewerId).toBe(created.reviewerId);
	});

	it("builds an unresolved contributor through the same function every other path uses", () => {
		// An AI reference with no name and no model has nothing to match on, so
		// the directory leaves it unresolved. Its id must be the one the
		// shared builder produces, or the same reviewer could be tracked under
		// two ids depending on which code path saw them.
		const directory = new ContributorDirectory();
		const raw = { rawType: "ai-editor" };
		const resolved = directory.resolveContributor(raw);
		expect(resolved.resolutionStatus).toBe("unresolved");
		expect(resolved.id).toBe(buildUnresolvedContributor(raw).id);
		expect(directory.getProfiles()).toHaveLength(0);
	});
});

describe("contributor roles", () => {
	it("distinguishes an older profile from an explicitly blank one after saving and reimporting", () => {
		const directory = new ContributorDirectory();
		const original = directory.createProfileFromParsedReviewer({ rawName: "Morgan Lee", rawType: "copy-editor" });
		expect(formatContributorIdentityLabel(original)).toBe("Morgan Lee · Copy editor");
		directory.updateProfile(original.id, { displayName: "Morgan Lee", reviewerType: "copy-editor", strengths: [], roles: [] });
		directory.setProfiles(JSON.parse(JSON.stringify(directory.getProfiles())) as ReturnType<typeof directory.getProfiles>);
		const pass = directory.resolveContributor({ rawName: "Morgan Lee", rawType: "line-editor" });
		expect(formatContributorIdentityLabel(pass)).toBe("Morgan Lee · Line editor");
		expect(formatContributorIdentityLabel(directory.getProfiles()[0]!)).toBe("Morgan Lee");
		expect(directory.getProfiles()[0]?.roles).toEqual([]);
	});

	it("round-trips multiple roles, isolates snapshots and combines roles on merge", () => {
		const directory = new ContributorDirectory();
		const original = directory.createProfileFromParsedReviewer({ rawName: "Morgan Lee", rawType: "copy-editor" });
		directory.updateProfile(original.id, { displayName: "Morgan Lee", reviewerType: "copy-editor", strengths: [], roles: ["line-editor", "copy-editor", "line-editor"] });
		directory.setProfiles(directory.getProfiles());
		directory.getProfiles()[0]?.roles?.pop();
		expect(formatContributorIdentityLabel(directory.getProfiles()[0]!)).toBe("Morgan Lee · Line editor · Copy editor");
		const other = directory.createProfileFromParsedReviewer({ rawName: "M. Lee", rawType: "beta-reader" });
		expect(directory.mergeProfiles(other.id, original.id)?.roles).toEqual(["line-editor", "copy-editor", "beta-reader"]);
	});
});

describe("merging contributor roles", () => {
	it("keeps inferred roles open to more specific passes after merging a duplicate without a role", () => {
		const directory = new ContributorDirectory();
		const target = directory.createProfileFromParsedReviewer({ rawName: "Morgan Lee", rawType: "editor" });
		const source = directory.createProfileFromParsedReviewer({ rawName: "M. Lee" });
		const merged = directory.mergeProfiles(source.id, target.id);
		expect(merged?.reviewerType).toBe("editor");
		expect(merged?.roles).toBeUndefined();
		directory.setProfiles(directory.getProfiles());
		directory.resolveContributor({ rawName: "M. Lee", rawType: "developmental-editor" });
		expect(directory.getProfiles()[0]?.reviewerType).toBe("developmental-editor");
	});

	it("keeps chosen roles without adding Author from a duplicate with no role", () => {
		const directory = new ContributorDirectory();
		const target = directory.createProfileFromParsedReviewer({ rawName: "Morgan Lee" });
		const source = directory.createProfileFromParsedReviewer({ rawName: "M. Lee", rawType: "copy-editor" });
		directory.updateProfile(source.id, { displayName: "M. Lee", reviewerType: "copy-editor", strengths: [], roles: ["line-editor", "copy-editor"] });
		const merged = directory.mergeProfiles(source.id, target.id);
		expect(merged?.roles).toEqual(["line-editor", "copy-editor"]);
		expect(merged?.reviewerType).toBe("copy-editor");
	});
});

describe("tentative contributor changes", () => {
	it("discards new and updated profiles from the work", async () => {
		const directory = new ContributorDirectory();
		const existing = directory.resolveContributor({ rawName: "M. Lee", rawType: "copy-editor" });
		directory.consumeDidChange();
		const before = directory.getProfiles();
		const { value, discard } = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			directory.addAlias(existing.id, "Morgan");
			return "batch";
		});
		expect(value).toBe("batch");
		expect(directory.getProfiles()).toHaveLength(2);
		discard();
		expect(directory.getProfiles()).toEqual(before);
		// A save may have written the tentative profile, so the next save must run.
		expect(directory.consumeDidChange()).toBe(true);
	});

	it("keeps a contributor edit made while the work was waiting", async () => {
		const directory = new ContributorDirectory();
		const existing = directory.resolveContributor({ rawName: "M. Lee", rawType: "copy-editor" });
		let release!: () => void;
		const waiting = new Promise<void>(resolve => { release = resolve; });
		const pending = directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			await waiting;
			return 1;
		});
		// The author edits a contributor while the work waits.
		directory.addAlias(existing.id, "Morgan");
		release();
		const { discard } = await pending;
		discard();
		expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["M. Lee"]);
		expect(directory.getProfileById(existing.id)?.aliases).toContain("Morgan");
	});

	it("does not undo a profile that was edited after the work changed it", async () => {
		const directory = new ContributorDirectory();
		const { discard } = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			return 1;
		});
		const june = directory.getProfiles()[0]!;
		directory.addAlias(june.id, "J.");
		discard();
		expect(directory.getProfileById(june.id)?.aliases).toContain("J.");
	});

	it("keeps a new profile that another import relied on before the discard", async () => {
		const directory = new ContributorDirectory();
		const { discard } = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			return 1;
		});
		// A second import of June's notes succeeds while the first send waits.
		directory.resolveContributor({ rawName: "June", rawType: "author" });
		discard();
		expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["June"]);
	});

	it("keeps a new profile that an overlapping inspection also resolved", async () => {
		const directory = new ContributorDirectory();
		const first = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			return 1;
		});
		// A second Studio send for June is inspected while the first one waits.
		const second = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			return 2;
		});
		first.discard();
		expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["June"]);
		// The last send relying on June is cancelled too, so June goes.
		second.discard();
		expect(directory.getProfiles()).toEqual([]);
	});

	it("keeps a new profile when an overlapping inspection is kept", async () => {
		const directory = new ContributorDirectory();
		const first = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			return 1;
		});
		const second = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			return 2;
		});
		second.keep();
		first.discard();
		expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["June"]);
	});

	it("still takes a refused send's contributor back after the statistics are rebuilt", async () => {
		vi.useFakeTimers({ now: 1_000 });
		try {
			const directory = new ContributorDirectory();
			const existing = directory.resolveContributor({ rawName: "M. Lee", rawType: "copy-editor" });
			const { discard } = await directory.tentatively(async () => {
				directory.resolveContributor({ rawName: "June", rawType: "author" });
				directory.addAlias(existing.id, "Morgan");
				return 1;
			});
			vi.setSystemTime(2_000);
			const signal = { reviewerId: existing.id, status: "accepted", operation: "edit" };
			// SAFE: the projector reads only these fields of a signal.
			new ReviewerStatsProjector(directory).rebuildFromSignals({ one: signal } as never);
			discard();
			expect(directory.getProfiles().map(profile => profile.displayName)).toEqual(["M. Lee"]);
			expect(directory.getProfileById(existing.id)?.aliases).not.toContain("Morgan");
			// The rebuilt statistics stay.
			expect(directory.getStats(existing.id)?.accepted).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps a new contributor who has decisions by the time of the discard", async () => {
		const directory = new ContributorDirectory();
		const { discard } = await directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			return 1;
		});
		const june = directory.getProfiles()[0]!;
		directory.setStats(june.id, { ...directory.getStats(june.id)!, totalSuggestions: 1, accepted: 1 });
		discard();
		expect(directory.getProfiles()).toHaveLength(1);
	});

	it("discards at once when the work throws", async () => {
		const directory = new ContributorDirectory();
		await expect(directory.tentatively(async () => {
			directory.resolveContributor({ rawName: "June", rawType: "author" });
			throw new Error("failed");
		})).rejects.toThrow("failed");
		expect(directory.getProfiles()).toEqual([]);
	});
});
