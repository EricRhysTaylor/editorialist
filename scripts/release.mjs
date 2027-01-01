#!/usr/bin/env node
// Release driver for the Editorialist Obsidian plugin.
//
// Two-phase flow (mirrors radial-timeline's release-script.mjs):
//
//   Phase 1 — start a release:
//     npm run release -- <patch|minor|major|x.y.z> [--notes <file>] [--title "<title>"]
//       0. Stops unless Obsidian's scan of this main is on record as read
//          (scripts/check-obsidian-scan.mjs; CLAUDE.md, "The scan").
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
// With no terminal (an agent), name the version Eric approved for that stage:
// `--yes <version>` for phase 1, `--finish <version>` for phase 2. Without it
// the script stops at its question. Put the flag after npm's "--":
// `npm run release -- minor --yes 3.9.0`, `npm run release -- --finish 3.9.0`.
//
// Requires: gh CLI authenticated, releases cut from main.

import { execFileSync, execSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, unlinkSync, existsSync, realpathSync } from "node:fs";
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

// Resolves with the typed line, or null when input closes (Ctrl+D) or is
// interrupted (Ctrl+C) before an answer. Without that, a closed input left
// the question waiting forever and the script ended with exit code 0.
function prompt(question) {
	prompts ??= readline.createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity });
	const reader = prompts;
	return new Promise((resolve) => {
		const onClose = () => {
			if (prompts === reader) prompts = null;
			resolve(null);
		};
		reader.once("close", onClose);
		reader.once("SIGINT", () => reader.close());
		reader.question(question, (answer) => {
			reader.off("close", onClose);
			reader.removeAllListeners("SIGINT");
			resolve(answer);
		});
	});
}

function closePrompts() {
	prompts?.close();
	prompts = null;
}

// How a yes/no question gets its answer. Each stage has its own flag:
// `--yes <version>` answers phase 1's "Proceed?", and `--finish <version>`
// answers phase 2's "Finish release?". Each answers yes only for the version
// it names: that is how an agent, which has no terminal, runs a stage Eric
// approved for that version. A different version is refused even at a
// terminal, so a rerun that computes a new version cannot approve it by
// itself, and one stage's approval never carries into the other. Without the
// flag a terminal asks. With neither, the question is refused: the script
// never answers yes on its own. Questions no flag covers (yesAllowed false)
// always need a person at a terminal, and a flag passed for one of them is
// refused ("wrong-question"): it was given to approve something else, such as
// --finish for a draft when the release is already published.
/**
 * @typedef {{ isTTY?: boolean, approvedVersion?: string | null, version?: string | null, yesAllowed?: boolean, flag?: string }} ConfirmOptions
 * @param {ConfirmOptions} options
 * @returns {"yes" | "ask" | "refuse" | "mismatch" | "wrong-question"}
 */
export function confirmDecision({ isTTY = false, approvedVersion = null, version = null, yesAllowed = true }) {
	if (approvedVersion && !yesAllowed) return "wrong-question";
	if (approvedVersion) return approvedVersion === version ? "yes" : "mismatch";
	if (isTTY) return "ask";
	return "refuse";
}

/**
 * @param {string} question
 * @param {ConfirmOptions & { promptFn?: (question: string) => Promise<string | null> }} [options]
 * @returns {Promise<boolean>}
 */
export async function confirm(question, {
	approvedVersion = null,
	version = null,
	yesAllowed = true,
	flag = "--yes",
	isTTY = Boolean(process.stdin.isTTY),
	promptFn = prompt,
} = {}) {
	const shown = question.trim();
	const decision = confirmDecision({ isTTY, approvedVersion, version, yesAllowed });
	if (decision === "yes") {
		console.log(`${shown} yes (${flag} ${approvedVersion})`);
		return true;
	}
	if (decision === "mismatch") {
		throw new Error(`${flag} ${approvedVersion} does not match this run's version, ${version}. Nothing was changed.`);
	}
	if (decision === "wrong-question") {
		throw new Error(`${flag} ${approvedVersion} does not answer: ${shown} Run it again without ${flag}, at a terminal. Nothing was changed.`);
	}
	if (decision === "refuse") {
		throw new Error(yesAllowed
			? `No terminal to answer: ${shown} Pass ${flag} <version> to confirm. Nothing was changed.`
			: `No terminal to answer: ${shown} This step needs a person at a terminal. Nothing was changed.`);
	}
	const answer = await promptFn(question);
	if (answer === null) throw new Error(`No answer (input closed) at: ${shown} Nothing was changed.`);
	return /^y(es)?$/i.test(answer.trim());
}

async function ask(question) {
	if (!process.stdin.isTTY) return "";
	const answer = await prompt(question);
	if (answer === null) throw new Error(`No answer (input closed) at: ${question.trim()} Nothing was changed.`);
	return answer.trim();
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
// wrong result. `gh workflow run` prints the URL of the run it created, and
// that run is the one watched.
//
// Only if no URL is printed does the script look the run up. Each dispatch
// passes a random nonce, and the workflow puts it in the run's name
// ("Release build 3.9.0 <nonce>"), so the run is found by that name alone:
// no other run, a dry run on the same commit included, carries it.
export function runIdFromDispatchOutput(text) {
	const match = /\/actions\/runs\/(\d+)/.exec(text ?? "");
	return match ? Number(match[1]) : null;
}

/**
 * @typedef {{ databaseId: number, displayTitle: string, event: string }} WorkflowRun
 * @param {WorkflowRun[]} runs
 * @param {{ nonce: string }} options
 * @returns {WorkflowRun | null}
 */
export function pickDispatchedRun(runs, { nonce }) {
	if (!nonce) throw new Error("pickDispatchedRun needs the dispatch's nonce.");
	return runs.find((candidate) =>
		candidate.event === "workflow_dispatch" &&
		(candidate.displayTitle ?? "").split(/\s+/).includes(nonce)
	) ?? null;
}

function listReleaseRuns() {
	return JSON.parse(capture("gh run list --workflow release-build.yml --event workflow_dispatch --limit 20 --json databaseId,displayTitle,event"));
}

function runReleaseWorkflowAndWait(version) {
	const nonce = randomBytes(8).toString("hex");

	closePrompts();
	console.log("\n→ Dispatching release build workflow on GitHub");
	// gh may print the run URL on either stream, so both are read and shown.
	const dispatch = spawnSync("gh", ["workflow", "run", "release-build.yml", "--ref", "main", "-f", `version=${version}`, "-f", `nonce=${nonce}`], {
		encoding: "utf8",
		cwd: ROOT,
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (dispatch.stdout) process.stdout.write(dispatch.stdout);
	if (dispatch.stderr) process.stderr.write(dispatch.stderr);
	if (dispatch.error || dispatch.status !== 0) {
		throw new Error(`Dispatching the release build failed. ${dispatch.error?.message ?? `gh exited ${dispatch.status}`}`);
	}

	let runId = runIdFromDispatchOutput(`${dispatch.stdout ?? ""}\n${dispatch.stderr ?? ""}`);
	if (runId) {
		console.log(`→ Watching run ${runId}, the one this dispatch created.`);
	} else {
		console.log(`\n⏳ gh printed no run URL. Waiting for the run named "Release build ${version} ${nonce}" to register...`);
		for (let attempt = 0; attempt < 10 && !runId; attempt++) {
			execSync("sleep 3");
			let runs;
			try {
				runs = listReleaseRuns();
			} catch {
				continue;
			}
			runId = pickDispatchedRun(runs, { nonce })?.databaseId ?? null;
		}
		if (!runId) {
			throw new Error(`The release build this script started ("Release build ${version} ${nonce}") did not appear within 30 seconds. Check: gh run list --workflow release-build.yml`);
		}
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
	// The tag is what goes out, and main may have moved since. Repairing a
	// public release rebuilds the same tag, so there is nothing new to scan.
	if (isDraft) run(`node scripts/check-obsidian-scan.mjs --release ${version}`, `Checking that Obsidian's scan of ${version} was read`);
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
// A relative --notes path resolves from where npm was run.
//
// Approval flags, for a run with no terminal; each names the version Eric
// approved for that stage, as --flag <version> or --flag=<version>:
//   --yes <version>     phase 1 only: answers "Proceed?"
//   --finish <version>  phase 2 only: answers "Finish release?"
// A flag without a version, a flag given twice, or a flag used in the other
// phase is refused, so one stage's approval never starts the next.
const VERSION_FLAGS = { "--yes": "approvedVersion", "--finish": "finishVersion" };

export function parseArgs(args) {
	const options = { bump: null, notesFile: null, title: null, approvedVersion: null, finishVersion: null };
	const seen = new Set();
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, null];
		if (name.startsWith("--")) {
			if (seen.has(name)) throw new Error(`${name} was given twice. Nothing was changed.`);
			seen.add(name);
		}
		if (name in VERSION_FLAGS) {
			const value = inline ?? args[++index];
			if (!value || !/^\d+\.\d+\.\d+$/.test(value)) {
				throw new Error(`${name} needs the version Eric approved, for example ${name} 3.9.0. Nothing was changed.`);
			}
			options[VERSION_FLAGS[name]] = value;
		} else if (name === "--notes" || name === "--title") {
			const value = inline ?? args[++index];
			if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
			if (name === "--notes") options.notesFile = path.resolve(process.env.INIT_CWD ?? ROOT, value);
			else options.title = value.trim();
		} else if (name.startsWith("--")) {
			throw new Error(`Unknown option: ${name}`);
		} else if (options.bump) {
			throw new Error(`Unexpected argument: ${arg}`);
		} else {
			options.bump = arg;
		}
	}
	if (options.bump && options.finishVersion) {
		throw new Error("--finish applies only to finishing a draft: npm run release -- --finish <version>. Nothing was changed.");
	}
	if (!options.bump && options.approvedVersion) {
		throw new Error("--yes approves starting a release only. To finish the draft, pass --finish <version>: npm run release -- --finish <version>. Nothing was changed.");
	}
	if (!options.bump && (options.notesFile || options.title)) {
		throw new Error("--notes and --title apply only when starting a release: npm run release -- <patch|minor|major|x.y.z> --notes <file>");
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

async function startRelease(bumpArg, { notesFile = null, title = null, approvedVersion = null } = {}) {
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

	if (!(await confirm("\nProceed? [y/N] ", { approvedVersion, version: targetVersion }))) {
		console.log("Aborted.");
		process.exit(1);
	}

	// 1. Obsidian's scan of this exact main, read with nothing left to fix,
	// then the full check funnel.
	run("node scripts/check-obsidian-scan.mjs", "Checking that Obsidian's scan of main was read");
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
	const options = parseArgs(process.argv.slice(2));
	if (!existsSync(MANIFEST) || !existsSync(VERSIONS) || !existsSync(PKG)) {
		console.error("[release] Missing manifest.json, versions.json, or package.json.");
		process.exit(1);
	}
	requireMainBranch();
	run("gh auth status", "Checking gh CLI authentication", { silent: true });

	const bumpArg = options.bump;
	const currentVersion = readJSON(MANIFEST).version;

	if (!bumpArg) {
		// Finish phase: look for an existing release of the current version.
		const release = fetchReleaseInfo(currentVersion);
		if (!release) {
			console.error(`[release] No GitHub release found for ${currentVersion}.`);
			console.error("Usage:");
			console.error("  npm run release -- <patch|minor|major|x.y.z> [--notes <file>] [--title \"<title>\"] [--yes <version>]  # start a release");
			console.error("  npm run release [-- --finish <version>]         # finish the draft for the current version");
			process.exit(1);
		}
		if (release.isDraft) {
			console.log(`Found DRAFT release ${currentVersion}.`);
			if (!(await confirm(`\nFinish release ${currentVersion}? (CI build → attest → upload → publish) [y/N] `, { approvedVersion: options.finishVersion, version: currentVersion, flag: "--finish" }))) {
				console.log("Aborted.");
				process.exit(1);
			}
			await finishRelease(currentVersion, true);
		} else {
			console.log(`Found PUBLISHED release ${currentVersion}.`);
			// --finish approves finishing a draft. Here the release is already
			// public, so confirm() refuses any --finish, whatever version it
			// names, before the repair question is asked.
			if (await confirm(`\nRepair/update assets for ${currentVersion}? [y/N] `, { approvedVersion: options.finishVersion, version: currentVersion, yesAllowed: false, flag: "--finish" })) {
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
// Real paths are compared, so a symlinked or /tmp path to this file still
// runs the release rather than ending silently with exit code 0.
export function isEntryPoint(argvPath, moduleUrl) {
	if (!argvPath) return false;
	try {
		return realpathSync(argvPath) === realpathSync(fileURLToPath(moduleUrl));
	} catch {
		return false;
	}
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
	main().finally(closePrompts).catch((err) => {
		console.error(`\n[release] ${err.message}`);
		process.exit(1);
	});
}
