import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirm, confirmDecision, isEntryPoint, parseArgs, pickDispatchedRun, runIdFromDispatchOutput } from "../scripts/release.mjs";

const temps: string[] = [];
afterEach(() => {
	for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
	vi.restoreAllMocks();
});

function quiet() {
	vi.spyOn(console, "log").mockImplementation(() => undefined);
}

describe("release script: who answers a yes/no question", () => {
	it("refuses with no terminal and no --yes, instead of answering yes itself", async () => {
		const promptFn = vi.fn();
		await expect(confirm("Proceed? [y/N] ", { isTTY: false, version: "3.9.0", promptFn })).rejects.toThrow(/Pass --yes <version>/);
		expect(promptFn).not.toHaveBeenCalled();
	});

	it("answers yes with no terminal only when --yes names this run's version", async () => {
		quiet();
		const promptFn = vi.fn();
		await expect(confirm("Proceed? [y/N] ", { isTTY: false, approvedVersion: "3.9.0", version: "3.9.0", promptFn })).resolves.toBe(true);
		expect(promptFn).not.toHaveBeenCalled();
	});

	it("refuses --yes for a different version, even at a terminal", async () => {
		const promptFn = vi.fn();
		// A rerun after a local 3.9.0 bump computes 3.10.0 for "minor".
		await expect(confirm("Proceed? [y/N] ", { isTTY: true, approvedVersion: "3.9.0", version: "3.10.0", promptFn })).rejects.toThrow(/does not match/);
		expect(promptFn).not.toHaveBeenCalled();
	});

	it("asks at a terminal when --yes was not given, and takes only y or yes", async () => {
		await expect(confirm("Proceed? [y/N] ", { isTTY: true, version: "3.9.0", promptFn: async () => "y" })).resolves.toBe(true);
		await expect(confirm("Proceed? [y/N] ", { isTTY: true, version: "3.9.0", promptFn: async () => "n" })).resolves.toBe(false);
		await expect(confirm("Proceed? [y/N] ", { isTTY: true, version: "3.9.0", promptFn: async () => "" })).resolves.toBe(false);
	});

	it("stops with an error, never a quiet exit, when input closes at a question", async () => {
		await expect(confirm("Finish release 3.9.0? [y/N] ", { isTTY: true, version: "3.9.0", promptFn: async () => null })).rejects.toThrow(/input closed/);
	});

	it("never lets --yes answer the repair question for a published release", async () => {
		const promptFn = vi.fn();
		await expect(confirm("Repair/update assets for 3.9.0? [y/N] ", { isTTY: false, approvedVersion: "3.9.0", version: "3.9.0", yesAllowed: false, promptFn })).rejects.toThrow(/needs a person at a terminal/);
		expect(promptFn).not.toHaveBeenCalled();
		expect(confirmDecision({ isTTY: true, approvedVersion: "3.9.0", version: "3.9.0", yesAllowed: false })).toBe("ask");
	});
});

describe("release script: reading --yes", () => {
	it("takes the approved version as --yes <version> or --yes=<version>", () => {
		expect(parseArgs(["minor", "--yes", "3.9.0", "--title", "3.9.0 — Notes"])).toMatchObject({ bump: "minor", approvedVersion: "3.9.0", title: "3.9.0 — Notes" });
		expect(parseArgs(["--yes=3.9.0"])).toMatchObject({ bump: null, approvedVersion: "3.9.0" });
		expect(parseArgs([])).toMatchObject({ bump: null, approvedVersion: null });
	});

	it("refuses a bare --yes, or one followed by something other than a version", () => {
		expect(() => parseArgs(["--yes"])).toThrow(/needs the version Eric approved/);
		expect(() => parseArgs(["--yes", "minor"])).toThrow(/needs the version Eric approved/);
		expect(() => parseArgs(["minor", "--yes", "--title", "x"])).toThrow(/needs the version Eric approved/);
		expect(() => parseArgs(["--yes="])).toThrow(/needs the version Eric approved/);
	});
});

describe("release script: which build run it watches", () => {
	it("reads the run id from the URL gh workflow run prints", () => {
		const out = "✓ Created workflow_dispatch event for release-build.yml at main\n\nhttps://github.com/EricRhysTaylor/editorialist/actions/runs/20412345678\n";
		expect(runIdFromDispatchOutput(out)).toBe(20412345678);
		expect(runIdFromDispatchOutput("✓ Created workflow_dispatch event for release-build.yml at main\n")).toBeNull();
		expect(runIdFromDispatchOutput("")).toBeNull();
	});

	const sha = "a".repeat(40);
	const movedSha = "c".repeat(40);
	const otherSha = "b".repeat(40);
	const dispatchedAt = Date.parse("2026-12-20T18:00:00Z");
	const since = dispatchedAt - 10 * 60_000;

	const ours = { databaseId: 300, headSha: sha, createdAt: "2026-12-20T18:00:04Z", status: "queued", event: "workflow_dispatch" };

	it("skips a newer unfinished run on another commit and picks its own", () => {
		const someoneElses = { databaseId: 301, headSha: otherSha, createdAt: "2026-12-20T18:00:05Z", status: "in_progress", event: "workflow_dispatch" };
		expect(pickDispatchedRun([someoneElses, ours], { shas: [sha], since, knownIds: [] }).run).toEqual(ours);
	});

	it("accepts main's commit read before or after the dispatch", () => {
		const onMoved = { ...ours, headSha: movedSha };
		expect(pickDispatchedRun([onMoved], { shas: [sha, movedSha], since, knownIds: [] }).run).toEqual(onMoved);
	});

	it("still finds its run when this Mac's clock is a few minutes ahead of GitHub's", () => {
		const earlyStamp = { ...ours, createdAt: "2026-12-20T17:57:00Z" };
		expect(pickDispatchedRun([earlyStamp], { shas: [sha], since, knownIds: [] }).run).toEqual(earlyStamp);
	});

	it("skips a run on the same commit that already existed before the dispatch", () => {
		const earlier = { databaseId: 299, headSha: sha, createdAt: "2026-12-20T18:00:01Z", status: "in_progress", event: "workflow_dispatch" };
		expect(pickDispatchedRun([earlier, ours], { shas: [sha], since, knownIds: [299] }).run).toEqual(ours);
	});

	it("skips a run created long before the dispatch", () => {
		const old = { databaseId: 250, headSha: sha, createdAt: "2026-12-20T17:30:00Z", status: "in_progress", event: "workflow_dispatch" };
		expect(pickDispatchedRun([old], { shas: [sha], since, knownIds: [] }).run).toBeNull();
	});

	it("still finds its run if it finished before the first look", () => {
		const done = { ...ours, status: "completed" };
		expect(pickDispatchedRun([done], { shas: [sha], since, knownIds: [] }).run).toEqual(done);
	});

	it("reports two new runs on its commit instead of guessing", () => {
		const twin = { ...ours, databaseId: 302 };
		const result = pickDispatchedRun([twin, ours], { shas: [sha], since, knownIds: [] });
		expect(result.run).toBeNull();
		expect(result.ambiguous.map((r) => r.databaseId)).toEqual([302, 300]);
	});
});

describe("release script: running as a script", () => {
	it("recognises itself through a symlinked path", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "editorialist-release-"));
		temps.push(dir);
		const real = path.resolve(__dirname, "../scripts/release.mjs");
		const link = path.join(dir, "release.mjs");
		fs.symlinkSync(real, link);
		expect(isEntryPoint(link, pathToFileURL(real).href)).toBe(true);
		expect(isEntryPoint(path.join(dir, "missing.mjs"), pathToFileURL(real).href)).toBe(false);
		expect(isEntryPoint(undefined, pathToFileURL(real).href)).toBe(false);
	});
});
