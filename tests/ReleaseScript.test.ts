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

	it("never lets a flag answer the repair question for a published release", async () => {
		const promptFn = vi.fn();
		await expect(confirm("Repair/update assets for 3.9.0? [y/N] ", { isTTY: false, approvedVersion: "3.9.0", version: "3.9.0", yesAllowed: false, flag: "--finish", promptFn })).rejects.toThrow(/--finish 3.9.0 does not answer/);
		expect(promptFn).not.toHaveBeenCalled();
	});

	it("refuses --finish at a terminal when the release is already published, instead of offering a repair", async () => {
		// The manifest names a published 3.9.0; someone runs "npm run release -- --finish 3.8.0".
		const promptFn = vi.fn();
		await expect(confirm("Repair/update assets for 3.9.0? [y/N] ", { isTTY: true, approvedVersion: "3.8.0", version: "3.9.0", yesAllowed: false, flag: "--finish", promptFn })).rejects.toThrow(/--finish 3.8.0 does not answer/);
		await expect(confirm("Repair/update assets for 3.9.0? [y/N] ", { isTTY: true, approvedVersion: "3.9.0", version: "3.9.0", yesAllowed: false, flag: "--finish", promptFn })).rejects.toThrow(/--finish 3.9.0 does not answer/);
		expect(promptFn).not.toHaveBeenCalled();
	});

	it("still asks the repair question at a terminal when no flag was passed", async () => {
		const promptFn = vi.fn(async () => "n");
		await expect(confirm("Repair/update assets for 3.9.0? [y/N] ", { isTTY: true, version: "3.9.0", yesAllowed: false, flag: "--finish", promptFn })).resolves.toBe(false);
		expect(promptFn).toHaveBeenCalledOnce();
		expect(confirmDecision({ isTTY: false, version: "3.9.0", yesAllowed: false })).toBe("refuse");
	});
});

describe("release script: reading --yes and --finish", () => {
	it("takes phase 1's approval as --yes <version> or --yes=<version>", () => {
		expect(parseArgs(["minor", "--yes", "3.9.0", "--title", "3.9.0 — Notes"])).toMatchObject({ bump: "minor", approvedVersion: "3.9.0", finishVersion: null, title: "3.9.0 — Notes" });
		expect(parseArgs(["minor", "--yes=3.9.0"])).toMatchObject({ bump: "minor", approvedVersion: "3.9.0" });
		expect(parseArgs([])).toMatchObject({ bump: null, approvedVersion: null, finishVersion: null });
	});

	it("takes phase 2's approval as --finish <version> or --finish=<version>", () => {
		expect(parseArgs(["--finish", "3.9.0"])).toMatchObject({ bump: null, finishVersion: "3.9.0", approvedVersion: null });
		expect(parseArgs(["--finish=3.9.0"])).toMatchObject({ bump: null, finishVersion: "3.9.0" });
	});

	it("refuses --yes when finishing, so phase 1's approval never publishes", () => {
		// Replaying "npm run release -- --yes 3.9.0" after 3.9.0 is drafted.
		expect(() => parseArgs(["--yes", "3.9.0"])).toThrow(/pass --finish <version>/);
		expect(() => parseArgs(["--yes=3.9.0"])).toThrow(/pass --finish <version>/);
	});

	it("refuses --finish when starting a release", () => {
		expect(() => parseArgs(["minor", "--finish", "3.9.0"])).toThrow(/--finish applies only to finishing/);
	});

	it("refuses a flag given twice", () => {
		expect(() => parseArgs(["minor", "--yes", "3.9.0", "--yes", "3.10.0"])).toThrow(/--yes was given twice/);
		expect(() => parseArgs(["minor", "--yes=3.9.0", "--yes", "3.9.0"])).toThrow(/--yes was given twice/);
		expect(() => parseArgs(["--finish", "3.9.0", "--finish=3.9.1"])).toThrow(/--finish was given twice/);
		expect(() => parseArgs(["minor", "--title", "a", "--title", "b"])).toThrow(/--title was given twice/);
	});

	it("refuses an approval flag without a version", () => {
		expect(() => parseArgs(["minor", "--yes"])).toThrow(/--yes needs the version Eric approved/);
		expect(() => parseArgs(["minor", "--yes", "--title", "x"])).toThrow(/--yes needs the version Eric approved/);
		expect(() => parseArgs(["minor", "--yes="])).toThrow(/--yes needs the version Eric approved/);
		expect(() => parseArgs(["--finish"])).toThrow(/--finish needs the version Eric approved/);
		expect(() => parseArgs(["--finish", "minor"])).toThrow(/--finish needs the version Eric approved/);
	});

	it("names --finish when the finish question is refused or mismatched", async () => {
		await expect(confirm("Finish release 3.9.0? [y/N] ", { isTTY: false, version: "3.9.0", flag: "--finish" })).rejects.toThrow(/Pass --finish <version>/);
		await expect(confirm("Finish release 3.9.0? [y/N] ", { isTTY: false, approvedVersion: "3.8.0", version: "3.9.0", flag: "--finish" })).rejects.toThrow(/--finish 3.8.0 does not match/);
	});
});

describe("release script: which build run it watches", () => {
	it("reads the run id from the URL gh workflow run prints", () => {
		const out = "✓ Created workflow_dispatch event for release-build.yml at main\n\nhttps://github.com/EricRhysTaylor/editorialist/actions/runs/20412345678\n";
		expect(runIdFromDispatchOutput(out)).toBe(20412345678);
		expect(runIdFromDispatchOutput("✓ Created workflow_dispatch event for release-build.yml at main\n")).toBeNull();
		expect(runIdFromDispatchOutput("")).toBeNull();
	});

	const nonce = "9f3c1a7be04d2e58";
	const ours = { databaseId: 300, displayTitle: `Release build 3.9.0 ${nonce}`, event: "workflow_dispatch" };

	it("skips another operator's dry run on the same commit that appeared first, and picks its own by nonce", () => {
		const dryRun = { databaseId: 301, displayTitle: "Release build 3.9.0 ", event: "workflow_dispatch" };
		const otherScript = { databaseId: 302, displayTitle: "Release build 3.9.0 0000aaaa1111bbbb", event: "workflow_dispatch" };
		expect(pickDispatchedRun([otherScript, dryRun, ours], { nonce })).toEqual(ours);
	});

	it("finds nothing while its run has not appeared yet", () => {
		const dryRun = { databaseId: 301, displayTitle: "Release build 3.9.0 ", event: "workflow_dispatch" };
		expect(pickDispatchedRun([dryRun], { nonce })).toBeNull();
	});

	it("does not match a nonce that is only part of another word", () => {
		const longer = { databaseId: 303, displayTitle: `Release build 3.9.0 ${nonce}ff`, event: "workflow_dispatch" };
		expect(pickDispatchedRun([longer], { nonce })).toBeNull();
	});

	it("refuses to look without a nonce", () => {
		expect(() => pickDispatchedRun([ours], { nonce: "" })).toThrow(/needs the dispatch's nonce/);
	});
});

describe("release script: the build workflow carries the nonce", () => {
	it("declares an optional nonce input and puts it in the run name", () => {
		const workflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/release-build.yml"), "utf8");
		expect(workflow).toMatch(/\n {6}nonce:\n(?: {8}.*\n)*? {8}required: false\n/);
		expect(workflow).toMatch(/\nrun-name: Release build \$\{\{ inputs\.version \}\} \$\{\{ inputs\.nonce \}\}\n/);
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
