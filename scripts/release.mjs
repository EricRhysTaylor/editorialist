#!/usr/bin/env node
// Release driver for the Editorialist Obsidian plugin.
//
// Two-phase flow (mirrors radial-timeline's release-script.mjs):
//
//   Phase 1 — start a release:
//     npm run release -- <patch|minor|major|x.y.z> [--notes <file>] [--title "<title>"]
//       1. Runs the full check funnel (typecheck, lint, css, compliance, audits, tests, build).
//       2. Bumps manifest.json + versions.json + package.json.
//       3. Rebuilds the production bundle, commits, tags (bare version, no "v"),
//          pushes main + tag.
//       4. Creates a DRAFT GitHub release and opens it in the browser. With
//          --notes, the draft carries those notes (and --title its name) from
//          the start; without it, an auto-generated changelog to polish by hand.
//          Notes written before the release belong on the draft at creation:
//          editing a draft afterwards gives it a new untagged-… address, and
//          the tab opened here then shows an empty page.
//
//   Phase 2 — finish the release:
//     npm run release
//       1. Detects the draft release for the current manifest version.
//       2. Dispatches .github/workflows/release-build.yml — GitHub-hosted
//          runners build main.js, attest build provenance for all three
//          assets, and upload manifest.json, main.js, styles.css to the release.
//       3. Publishes the draft (with confirmation).
//
// Requires: gh CLI authenticated, releases cut from main.

import { execFileSync, execSync } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();
const MANIFEST = path.join(ROOT, "manifest.json");
const VERSIONS = path.join(ROOT, "versions.json");
const PKG = path.join(ROOT, "package.json");
const LOCK = path.join(ROOT, "package-lock.json");
const REPO_URL = "https://github.com/EricRhysTaylor/Editorialist";

function run(command, description, { silent = false, allowFail = false } = {}) {
	closePrompts();
	if (!silent) console.log(`\n→ ${description}`);
	try {
		return execSync(command, { encoding: "utf8", stdio: silent ? "pipe" : "inherit", cwd: ROOT });
	} catch (error) {
		if (!allowFail) {
			console.error(`\n[release] Failed: ${description}`);
			console.error(error.message);
			process.exit(1);
		}
		if (!silent) console.warn(`[release] ${description} failed but continuing.`);
		return null;
	}
}

function capture(command) {
	return execSync(command, { encoding: "utf8", cwd: ROOT }).trim();
}

function parseSemver(version) {
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
	if (!match) {
		throw new Error(`Not a semver: ${version}`);
	}
	return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function bumpSemver(current, bumpType) {
	const { major, minor, patch } = parseSemver(current);
	switch (bumpType) {
		case "major":
			return `${major + 1}.0.0`;
		case "minor":
			return `${major}.${minor + 1}.0`;
		case "patch":
			return `${major}.${minor}.${patch + 1}`;
		default:
			if (/^\d+\.\d+\.\d+$/.test(bumpType)) {
				return bumpType;
			}
			throw new Error(`Invalid bump argument: ${bumpType} — use patch|minor|major|x.y.z`);
	}
}

function readJSON(file) {
	return JSON.parse(readFileSync(file, "utf8"));
}

function writeJSON(file, data) {
	writeFileSync(file, `${JSON.stringify(data, null, "\t")}\n`, "utf8");
}

// Prompts asked one after another share one reader. A terminal that sends
// Enter as a Return and then a separate line feed would otherwise hand the
// line feed to the next prompt as an empty answer: "Repair/update assets?
// n" then quit at "Start a new release?" before anything was typed. One
// reader takes the pair as a single Enter, however far apart they arrive.
// It is closed before a command runs in the terminal, so Ctrl+C reaches the
// command, and when the script ends, so it can exit.
let prompts = null;

function prompt(question) {
	prompts ??= readline.createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity });
	return new Promise((resolve) => prompts.question(question, resolve));
}

function closePrompts() {
	prompts?.close();
	prompts = null;
}

// How a yes/no question gets its answer. `--yes` answers "Proceed?" and
// "Finish?" yes; that is how an agent, which has no terminal, runs a stage
// Eric has already approved. Without `--yes` a terminal asks. With neither,
// the question is refused: the script must never answer yes on its own.
// Questions that `--yes` does not cover (yesAllowed false) always need a
// person at a terminal.
export function confirmDecision({ isTTY, yes, yesAllowed = true }) {
	if (yes && yesAllowed) return "yes";
	if (isTTY) return "ask";
	return "refuse";
}

async function confirm(question, { yes = false, yesAllowed = true } = {}) {
	const decision = confirmDecision({ isTTY: Boolean(process.stdin.isTTY), yes, yesAllowed });
	if (decision === "yes") {
		console.log(`${question.trim()} yes (--yes)`);
		return true;
	}
	if (decision === "refuse") {
		console.error(`\n[release] No terminal to answer: ${question.trim()}`);
		console.error(yesAllowed
			? "[release] Pass --yes to confirm. Nothing was changed."
			: "[release] This step needs a person at a terminal. Nothing was changed.");
		process.exit(1);
	}
	return /^y(es)?$/i.test((await prompt(question)).trim());
}

async function ask(question) {
	if (!process.stdin.isTTY) return "";
	return (await prompt(question)).trim();
}

function requireMainBranch() {
	const branch = capture("git rev-parse --abbrev-ref HEAD");
	if (branch !== "main") {
		console.error(`[release] Releases must be cut from 'main'. Current: '${branch}'`);
		process.exit(1);
	}
}

function fetchReleaseInfo(tag) {
	try {
		const json = capture(`gh release view ${tag} --json name,isDraft,tagName`);
		return JSON.parse(json);
	} catch {
		return null;
	}
}

function getLastReleaseTag() {
	try {
		const releases = JSON.parse(capture("gh release list --limit 1 --json tagName"));
		if (releases.length > 0) return releases[0].tagName;
	} catch {
		/* fall through to git tags */
	}
	try {
		return capture("git tag --sort=-version:refname").split("\n")[0] || null;
	} catch {
		return null;
	}
}

// --- Changelog -------------------------------------------------------------

const CATEGORIES = [
	{ title: "New Features", keywords: [/feat/i, /\badd/i, /\bnew\b/i, /implement/i, /create/i] },
	{ title: "Bug Fixes", keywords: [/fix/i, /resolve/i, /\bbug/i, /correct/i, /repair/i] },
	{ title: "Improvements", keywords: [/improve/i, /refactor/i, /perf/i, /optimi[sz]/i, /polish/i, /refine/i, /update/i] },
	{ title: "Documentation", keywords: [/docs?\b/i, /readme/i, /wiki/i] },
	{ title: "Maintenance", keywords: [/chore/i, /build/i, /\bci\b/i, /bump/i, /upgrade/i, /script/i] },
];

const OTHER_CHANGES = "Other Changes";

// Automated backup commits ("backup: auto 2026-06-11 16:44:32") and the
// version bump itself ("release: 3.4.1") carry no release-note information —
// drop them entirely.
function isNoiseCommit(message) {
	return /^backup: auto \d{4}-/.test(message) || /^release: \d+\.\d+\.\d+$/.test(message);
}

// Every commit since the last release, sorted into the first category whose
// keywords its subject matches, as Radial Timeline's release script does.
// A subject that matches none still appears, under Other Changes: this
// repo's subjects say what now happens ("Keep…", "Stop…"), so most land
// there, and none may be hidden.
function collectChanges(fromTag, toRef = "HEAD") {
	const sections = Object.fromEntries([...CATEGORIES.map((c) => c.title), OTHER_CHANGES].map((title) => [title, []]));
	try {
		const range = fromTag ? `${fromTag}..${toRef}` : toRef;
		const logs = capture(`git log ${range} --pretty=format:"%h|%H|%s" --no-merges`);
		if (!logs) return sections;

		for (const line of logs.split("\n")) {
			const [shortHash, fullHash, ...rest] = line.split("|");
			if (!shortHash || !fullHash || rest.length === 0) continue;
			let message = rest.join("|").trim();
			if (isNoiseCommit(message)) continue;
			if (message.endsWith(".")) message = message.slice(0, -1);
			message = message.replace(/#(\d+)/g, `[#$1](${REPO_URL}/issues/$1)`);
			const entry = `- ${message} ([${shortHash}](${REPO_URL}/commit/${fullHash}))`;

			const category = CATEGORIES.find((c) => c.keywords.some((re) => re.test(message)));
			sections[category?.title ?? OTHER_CHANGES].push(entry);
		}
	} catch (error) {
		console.error(error);
	}
	return sections;
}

// Draft release notes in the house style: short summary up top, then every
// change since the last release by category, screenshots at the bottom. The
// draft is reviewed and finalized by hand on GitHub before `npm run release`
// publishes it.
function buildReleaseNotes(fromTag) {
	const filled = Object.entries(collectChanges(fromTag)).filter(([, items]) => items.length > 0);
	const changes = filled.length > 0
		? filled.flatMap(([title, items]) => [`### ${title}`, "", ...items, ""])
		: ["No changes since the last release.", ""];
	return [
		"## Summary",
		"",
		"<!-- EDIT ME: one short paragraph on what this release is about. -->",
		"",
		"## What's Changed",
		"",
		...changes,
		"## Screenshots",
		"",
		"<!-- Drag images here while reviewing on GitHub, or delete this section. -->",
	].join("\n");
}

// --- CI build: dispatch release-build.yml and wait -------------------------
// Build + attestation + asset upload happen on GitHub-hosted runners so the
// assets carry build provenance.
//
// The script must watch the run it started, not whichever run is newest: a
// run someone else started, or an older one still going, would report the
// wrong result. The run is dispatched on main (the workflow checks out the
// tag itself), so its headSha is main's commit on GitHub at dispatch time.
// A run counts as ours when it is a workflow_dispatch run on that commit,
// created no earlier than the dispatch, and was not already listed before
// it. `since` should allow for clock difference between this Mac and
// GitHub. Two such runs means two releases started at once: that is
// reported, never guessed.
/**
 * @typedef {{ databaseId: number, headSha: string, createdAt: string, status: string, event: string }} WorkflowRun
 * @param {WorkflowRun[]} runs
 * @param {{ sha: string, since: number, knownIds?: number[] }} options
 * @returns {{ run: WorkflowRun | null, ambiguous: WorkflowRun[] }}
 */
export function pickDispatchedRun(runs, { sha, since, knownIds = [] }) {
	const known = new Set(knownIds);
	const matches = runs.filter((candidate) =>
		candidate.event === "workflow_dispatch" &&
		candidate.headSha === sha &&
		!known.has(candidate.databaseId) &&
		Date.parse(candidate.createdAt) >= since
	);
	if (matches.length > 1) return { run: null, ambiguous: matches };
	return { run: matches[0] ?? null, ambiguous: [] };
}

const RUN_LIST_FIELDS = "databaseId,headSha,createdAt,status,event";
const CLOCK_ALLOWANCE_MS = 60_000;

function listReleaseRuns() {
	return JSON.parse(capture(`gh run list --workflow release-build.yml --event workflow_dispatch --limit 20 --json ${RUN_LIST_FIELDS}`));
}

function runReleaseWorkflowAndWait(version) {
	const mainSha = capture("git ls-remote origin refs/heads/main").split(/\s+/)[0];
	if (!/^[0-9a-f]{40}$/.test(mainSha ?? "")) {
		console.error("[release] Could not read main's commit on GitHub (git ls-remote origin refs/heads/main).");
		process.exit(1);
	}
	let knownIds;
	try {
		knownIds = listReleaseRuns().map((existing) => existing.databaseId);
	} catch (error) {
		console.error("[release] Could not list release build runs before dispatching.");
		console.error(error.message);
		process.exit(1);
	}
	const since = Date.now() - CLOCK_ALLOWANCE_MS;

	run(
		`gh workflow run release-build.yml --ref main -f version=${version}`,
		"Dispatching release build workflow on GitHub"
	);

	console.log(`\n⏳ Waiting for the run on main ${mainSha.slice(0, 7)} to register...`);
	let runId = null;
	for (let attempt = 0; attempt < 10 && !runId; attempt++) {
		execSync("sleep 3");
		let runs;
		try {
			runs = listReleaseRuns();
		} catch {
			continue;
		}
		const { run: found, ambiguous } = pickDispatchedRun(runs, { sha: mainSha, since, knownIds });
		if (ambiguous.length > 0) {
			console.error(`[release] More than one release build started on ${mainSha.slice(0, 7)}: runs ${ambiguous.map((r) => r.databaseId).join(", ")}.`);
			console.error("[release] Another release may be running. Check: gh run list --workflow release-build.yml");
			process.exit(1);
		}
		if (found) runId = found.databaseId;
	}
	if (!runId) {
		console.error(`[release] The release build this script started did not appear within 30 seconds (main ${mainSha.slice(0, 7)}).`);
		console.error("[release] Check: gh run list --workflow release-build.yml");
		process.exit(1);
	}

	run(`gh run watch ${runId} --exit-status`, `Building, attesting, and uploading assets in CI (run ${runId})`);
}

// The community directory does NOT notice new releases on its own — someone
// has to hit the dashboard's "Check for new releases" endpoint, which queues
// the official review scan. Opening this URL in the default browser (where
// the Obsidian community session is logged in) performs the check.
const DIRECTORY_CHECK_RELEASE_URL =
	"https://community.obsidian.md/account/plugins/editorialist/check-release";

function queueDirectoryScan() {
	run(`open "${DIRECTORY_CHECK_RELEASE_URL}"`, "Opening the directory's check-release page to queue the review scan", {
		allowFail: true,
	});
	console.log("   (If the page asks you to log in, log in and reload it — the scan queues on page load.)");
}

// --- Phase 2: finish an existing draft/published release --------------------
// Answering "Finish release" is the decision; there is no second publish
// prompt. A draft left behind is the costly failure: main's manifest already
// names this version, so every Obsidian install/update 404s until the release
// is public (Radial Timeline 7.3.0 sat that way on 2026-09-23). Any failure
// below exits non-zero, loudly.
async function finishRelease(version, isDraft) {
	runReleaseWorkflowAndWait(version);

	if (isDraft) {
		run(`gh release edit ${version} --draft=false --latest`, "Publishing release");
		await verifyPublishedAssets(version);
		console.log(`\n🎉 Release ${version} published.`);
		console.log(`📦 ${REPO_URL}/releases/tag/${version}`);
		queueDirectoryScan();
	} else {
		await verifyPublishedAssets(version);
		console.log(`\nAssets updated for existing release ${version}.`);
		queueDirectoryScan();
	}
}

// What Obsidian actually fetches: the three assets from the public download
// URL. A draft, a missing asset, or a failed publish all show up here as a
// non-200. Retries briefly because the download CDN can lag a publish.
const RELEASE_ASSETS = ["manifest.json", "main.js", "styles.css"];

async function verifyPublishedAssets(version) {
	console.log(`\n→ Verifying the public download links for ${version}...`);
	const base = `${REPO_URL}/releases/download/${version}`;
	let failures = [];
	for (let attempt = 1; attempt <= 6; attempt++) {
		failures = [];
		for (const asset of RELEASE_ASSETS) {
			try {
				const res = await fetch(`${base}/${asset}`, { method: "HEAD", redirect: "follow" });
				if (res.status !== 200) failures.push(`${asset} → ${res.status}`);
			} catch (e) {
				failures.push(`${asset} → ${e.message}`);
			}
		}
		if (!failures.length) {
			console.log(`✅ All three assets download (200): ${RELEASE_ASSETS.join(", ")}`);
			return;
		}
		if (attempt < 6) await new Promise((r) => setTimeout(r, 10000));
	}
	console.error(`\n❌ Release ${version} is NOT downloadable: ${failures.join("; ")}`);
	console.error("   Obsidian users cannot install or update until this is fixed.");
	console.error(`   Check: gh release view ${version} (is it still a draft? are all three assets attached?)`);
	process.exit(1);
}

// --- Phase 1: start a new release -------------------------------------------
// Phase 1 options. --notes reads the release notes from a file outside the
// repo (the GitHub draft is the only copy kept), and --title names the draft.
// A relative --notes path resolves from where npm was run. --yes answers
// "Proceed?" (start) or "Finish?" (finish) yes, for a run with no terminal.
export function parseArgs(args) {
	const options = { bump: null, notesFile: null, title: null, yes: false };
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === "--yes") {
			options.yes = true;
		} else if (arg === "--notes" || arg === "--title") {
			const value = args[++index];
			if (!value || value.startsWith("--")) {
				console.error(`[release] ${arg} needs a value.`);
				process.exit(1);
			}
			if (arg === "--notes") options.notesFile = path.resolve(process.env.INIT_CWD ?? ROOT, value);
			else options.title = value.trim();
		} else if (arg.startsWith("--")) {
			console.error(`[release] Unknown option: ${arg}`);
			process.exit(1);
		} else if (options.bump) {
			console.error(`[release] Unexpected argument: ${arg}`);
			process.exit(1);
		} else {
			options.bump = arg;
		}
	}
	return options;
}

// Read and check the notes before anything is bumped, committed, or pushed.
function readNotesFile(file) {
	if (!existsSync(file)) {
		console.error(`[release] Notes file not found: ${file}`);
		process.exit(1);
	}
	const notes = readFileSync(file, "utf8");
	if (!notes.trim()) {
		console.error(`[release] Notes file is empty: ${file}`);
		process.exit(1);
	}
	return notes;
}

async function startRelease(bumpArg, { notesFile = null, title = null, yes = false } = {}) {
	const manifest = readJSON(MANIFEST);
	const versions = readJSON(VERSIONS);
	const pkg = readJSON(PKG);

	const currentVersion = manifest.version;
	const targetVersion = bumpSemver(currentVersion, bumpArg);
	const minAppVersion = manifest.minAppVersion;

	console.log(`\nEditorialist release: ${currentVersion} → ${targetVersion} (minAppVersion ${minAppVersion})`);
	const providedNotes = notesFile ? readNotesFile(notesFile) : null;
	const releaseTitle = title || targetVersion;
	if (providedNotes) console.log(`Notes: ${notesFile}`);
	console.log(`Title: ${releaseTitle}`);

	if (fetchReleaseInfo(targetVersion)) {
		console.error(`[release] A release for ${targetVersion} already exists on GitHub.`);
		process.exit(1);
	}

	if (!(await confirm("\nProceed? [y/N] ", { yes }))) {
		console.log("Aborted.");
		process.exit(1);
	}

	// 1. Run the full check funnel.
	run("npm run release:check", "Running release:check (typecheck, lint, css, compliance, audit, tests, build)");

	// 2. Bump versions in all three files.
	manifest.version = targetVersion;
	writeJSON(MANIFEST, manifest);
	versions[targetVersion] = minAppVersion;
	writeJSON(VERSIONS, versions);
	pkg.version = targetVersion;
	writeJSON(PKG, pkg);
	console.log(`\n→ Synced manifest.json, versions.json, package.json to ${targetVersion}`);

	// 3. Set package-lock.json's own version and rebuild so the bundled
	// manifest pickup is correct. main.js is gitignored — CI builds the
	// release asset from the tag. The lockfile's two version lines are set
	// here, not by `npm install --package-lock-only`: that rewrites the whole
	// file by the rules of whichever npm is on this machine. For 3.6.0, npm 11
	// dropped the optional peer entries that the npm 10 in CI's Node 22
	// requires, and the release build stopped at `npm ci`.
	const lock = readJSON(LOCK);
	lock.version = targetVersion;
	lock.packages[""].version = targetVersion;
	writeJSON(LOCK, lock);
	console.log(`→ Set package-lock.json to ${targetVersion}`);
	run("node esbuild.config.mjs production", `Rebuilding production bundle for ${targetVersion}`);

	// 4. Commit, tag (bare version — no "v" prefix), push.
	run(
		"git add manifest.json versions.json package.json package-lock.json",
		"Staging version bump"
	);
	run(`git commit -m "release: ${targetVersion}"`, "Committing version bump");
	run(`git tag ${targetVersion}`, `Creating tag ${targetVersion}`);
	run("git push origin main", "Pushing main");
	run(`git push origin ${targetVersion}`, "Pushing tag");

	// 5. Create the draft with the provided notes, or the generated changelog.
	// The GitHub draft is the only copy kept: the temp file is removed, and no
	// repo-side file is ever read in place of the notes passed here. The title
	// goes to gh as an argument, not through a shell, so it may hold any text.
	let notes = providedNotes;
	if (!notes) {
		const lastTag = getLastReleaseTag();
		notes = buildReleaseNotes(lastTag === targetVersion ? null : lastTag);
	}

	const tempNotes = path.join(ROOT, ".release-notes-temp.md");
	writeFileSync(tempNotes, notes, "utf8");
	console.log("\n→ Creating draft release on GitHub");
	try {
		execFileSync("gh", ["release", "create", targetVersion, "--title", releaseTitle, "--notes-file", tempNotes, "--draft"], { stdio: "inherit", cwd: ROOT });
	} catch (error) {
		console.error("\n[release] Failed: Creating draft release on GitHub");
		console.error(error.message);
		process.exit(1);
	} finally {
		unlinkSync(tempNotes);
	}

	console.log(`\n✅ Draft release ${targetVersion} created.\n`);
	console.log("Next steps:");
	if (providedNotes) {
		console.log("  1. Review the notes on GitHub (browser is opening). Saving an edit there is fine — do not publish.");
	} else {
		console.log("  1. Edit the release notes on GitHub (browser is opening). SAVE the draft — do not publish.");
	}
	console.log("  2. Run `npm run release` (no arguments) to build/attest/upload assets in CI and publish.");
	run(`gh release view ${targetVersion} --web`, "Opening GitHub", { silent: true, allowFail: true });
}

async function main() {
	if (!existsSync(MANIFEST) || !existsSync(VERSIONS) || !existsSync(PKG)) {
		console.error("[release] Missing manifest.json, versions.json, or package.json.");
		process.exit(1);
	}
	requireMainBranch();
	run("gh auth status", "Checking gh CLI authentication", { silent: true });

	const options = parseArgs(process.argv.slice(2));
	const bumpArg = options.bump;
	const currentVersion = readJSON(MANIFEST).version;

	if (!bumpArg && (options.notesFile || options.title)) {
		console.error("[release] --notes and --title apply only when starting a release: npm run release -- <patch|minor|major|x.y.z> --notes <file>");
		process.exit(1);
	}

	if (!bumpArg) {
		// Finish phase: look for an existing release of the current version.
		const release = fetchReleaseInfo(currentVersion);
		if (!release) {
			console.error(`[release] No GitHub release found for ${currentVersion}.`);
			console.error("Usage:");
			console.error("  npm run release -- <patch|minor|major|x.y.z> [--notes <file>] [--title \"<title>\"]   # start a release");
			console.error("  npm run release                                 # finish the draft for the current version");
			process.exit(1);
		}
		if (release.isDraft) {
			console.log(`Found DRAFT release ${currentVersion}.`);
			if (await confirm(`\nFinish release ${currentVersion}? (CI build → attest → upload → publish) [y/N] `, { yes: options.yes })) {
				await finishRelease(currentVersion, true);
			}
		} else {
			console.log(`Found PUBLISHED release ${currentVersion}.`);
			// --yes was given to finish a draft; it never re-uploads the
			// assets of a release that is already public.
			if (await confirm(`\nRepair/update assets for ${currentVersion}? [y/N] `, { yes: options.yes, yesAllowed: false })) {
				await finishRelease(currentVersion, false);
				return;
			}
			// "No" rolls into starting the next release rather than quitting.
			const bump = await ask(`\nStart a new release from ${currentVersion}? Enter patch, minor, major, or x.y.z (blank to quit): `);
			if (bump) {
				await startRelease(bump);
			} else {
				console.log("Nothing to do.");
			}
		}
		return;
	}

	await startRelease(bumpArg, options);
}

// Run only as a script, so tests can import the decision functions above.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().finally(closePrompts).catch((err) => {
		console.error(`\n[release] ${err.message}`);
		process.exit(1);
	});
}
