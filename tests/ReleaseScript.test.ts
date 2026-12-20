import { describe, expect, it } from "vitest";
import { confirmDecision, parseArgs, pickDispatchedRun } from "../scripts/release.mjs";

describe("release script: who answers a yes/no question", () => {
	it("refuses with no terminal and no --yes, instead of answering yes itself", () => {
		expect(confirmDecision({ isTTY: false, yes: false })).toBe("refuse");
	});

	it("answers yes with no terminal only when --yes was given", () => {
		expect(confirmDecision({ isTTY: false, yes: true })).toBe("yes");
	});

	it("asks at a terminal when --yes was not given", () => {
		expect(confirmDecision({ isTTY: true, yes: false })).toBe("ask");
	});

	it("never lets --yes answer a question it does not cover", () => {
		expect(confirmDecision({ isTTY: false, yes: true, yesAllowed: false })).toBe("refuse");
		expect(confirmDecision({ isTTY: true, yes: true, yesAllowed: false })).toBe("ask");
	});

	it("reads --yes alongside the other options", () => {
		expect(parseArgs(["minor", "--yes", "--title", "3.9.0 — Notes"])).toMatchObject({ bump: "minor", yes: true, title: "3.9.0 — Notes" });
		expect(parseArgs([])).toMatchObject({ bump: null, yes: false });
	});
});

describe("release script: which build run it watches", () => {
	const sha = "a".repeat(40);
	const otherSha = "b".repeat(40);
	const dispatchedAt = Date.parse("2026-12-20T18:00:00Z");
	const since = dispatchedAt - 60_000;

	const ours = { databaseId: 300, headSha: sha, createdAt: "2026-12-20T18:00:04Z", status: "queued", event: "workflow_dispatch" };

	it("skips a newer unfinished run on another commit and picks its own", () => {
		const someoneElses = { databaseId: 301, headSha: otherSha, createdAt: "2026-12-20T18:00:05Z", status: "in_progress", event: "workflow_dispatch" };
		expect(pickDispatchedRun([someoneElses, ours], { sha, since, knownIds: [] }).run).toEqual(ours);
	});

	it("skips a run on the same commit that already existed before the dispatch", () => {
		const earlier = { databaseId: 299, headSha: sha, createdAt: "2026-12-20T18:00:01Z", status: "in_progress", event: "workflow_dispatch" };
		expect(pickDispatchedRun([earlier, ours], { sha, since, knownIds: [299] }).run).toEqual(ours);
	});

	it("skips a run created before the dispatch", () => {
		const old = { databaseId: 250, headSha: sha, createdAt: "2026-12-20T17:30:00Z", status: "in_progress", event: "workflow_dispatch" };
		expect(pickDispatchedRun([old], { sha, since, knownIds: [] }).run).toBeNull();
	});

	it("finds nothing while its run has not appeared yet", () => {
		expect(pickDispatchedRun([], { sha, since, knownIds: [] })).toEqual({ run: null, ambiguous: [] });
	});

	it("still finds its run if it finished before the first look", () => {
		const done = { ...ours, status: "completed" };
		expect(pickDispatchedRun([done], { sha, since, knownIds: [] }).run).toEqual(done);
	});

	it("reports two new runs on its commit instead of guessing", () => {
		const twin = { ...ours, databaseId: 302 };
		const result = pickDispatchedRun([twin, ours], { sha, since, knownIds: [] });
		expect(result.run).toBeNull();
		expect(result.ambiguous.map((r) => r.databaseId)).toEqual([302, 300]);
	});
});
