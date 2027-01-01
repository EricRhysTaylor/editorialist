# Agent Instructions — Editorialist

Applies to all coding agents (Claude Code, Codex, Gemini — AGENTS.md is a symlink to this file). Company-wide context and shared doctrine: `/Users/ericrhystaylor/Documents/Radial Timeline LLC/CLAUDE.md`.

## Master sessions and delivery

Eric works with one master conversation per provider across all three products. One lead owns each issue, coordinates scoped workers and reports back. Use the shared issue ID in each board claim. On Eric's Mac, read `~/Documents/Radial Timeline LLC/Command Center/Master Sessions.md` and check the lead's review inbox before resuming. Never register workers as masters.

- Fetch origin, check `git log HEAD..origin/main -- <affected paths>` and inspect overlapping PRs with `gh pr list` before editing or pushing.
- Start each task from `origin/main` in `~/Developer/worktrees/editorialist/<name>` or the host's required isolated worktree. Record any alternate path. Leave the main checkout untouched. Give each task one branch per affected repo, named `<provider>/YYYY-MM-DD-<topic>` with the prefix `codex`, `claude` or `gemini`. Give each file one writer at a time.
- Check the result, commit only task files and run `git push -u origin <branch>`. Verify the remote commit. Never force-push. If rejected, fetch and integrate the remote changes first. Open the PR into `main`. End its description with `Checked by:` and `Reviewed by:` lines. Report only checks and reviews that ran.
- When the round is complete, use the Control Board's `ready` command. Keep two independent outside reviews for code. Prose-only docs follow the board's exemption. The lead handles technical findings and the re-check. Keep prior feature decisions through routine fixes. Ask Eric only about three things (2026-12-30, `Command Center/Decisions/2026-12-30 Eric is asked about three things.md`): a new feature or design he hasn't asked for or approved, the yes to release, and a step that can't be undone. Settle bugs, wording and small changes to approved screens yourself, and ask once. A changed disputed version still needs the current approval required by `merge-check`.
- Once the reviews and the board's `merge-check` pass, the lead merges the task PR into `main`, which is the release queue. Eric asking for the change is his yes to it. Pictures go to him for information. Never bypass review checks. Verify the merge and a clean task worktree before removing it and deleting the merged task branch locally and remotely. For unfinished work, leave the branch, worktree, progress and next step in Command Center's Agent Runs.
- Release questions are collected on request, with no fixed approval or release times. Feature approval, merge and public release are separate steps.

Use only Obsidian Test with a copied vault and `Video/tools/capture/obsidian-bg.sh`. Never run checks in Eric's personal vaults.

## GitHub issues are inbound only — never file your own

**Do not open GitHub issues.** Not for bugs you find, not for design proposals,
not for triage notes, not "filed for triage, not a commitment to scope." The
issue tracker is where *other people* report problems and where we respond to
them. It is not our record-keeping system.

This repo is **public**. An agent-drafted ticket there publishes our internal
root-cause analysis, file paths, and unshipped design thinking to anyone
reading — and it buries real user reports under our own noise.

Where findings actually go:

- **A bug you can fix** → fix it. The analysis belongs in the PR that carries
  the fix, where it is attached to the change and disappears when merged.
- **A bug you should not fix unilaterally** → report it to Eric in the session.
  He decides whether it becomes work.
- **Design proposals and open questions** → the session, or a doc in
  `docs/`. Never an issue.
- **Cross-session state worth persisting** → the repo's running state log, not
  the tracker.

Responding to issues opened by other people is expected and welcome. Opening
them is not. This rule was added after five agent-authored issues (#1–#5) were
filed on this public repo and had to be closed.

## Code standards

Before writing or refactoring code in this repo, read
[`docs/CODE-STANDARDS.md`](docs/CODE-STANDARDS.md). It codifies the rules we
enforce via the audit scripts, including all Obsidian Community Plugin
submission requirements.

Key rules that are most often violated:

- Never call `workspace.detachLeavesOfType(...)` in `onunload()`.
- Ribbon labels and command names must **not** include "Editorialist" — Obsidian
  adds the plugin name automatically.
- `obsidian` goes in `devDependencies`, never `dependencies`. Never pin to `"latest"`.
- No `innerHTML` / `outerHTML` / `insertAdjacentHTML`. Use `createEl` / `setText`.
- No inline `element.style.foo = ...`. `style.setProperty("--css-var", ...)` is
  the only exception, and only for CSS custom properties.
- Hardcoded hex colors are banned outside `ContributorBrandMarks.ts` (brand logos).
- `any` / `as any` / `@ts-expect-error` need a same-line `// SAFE:` or explanatory
  comment. Otherwise `qa-audit.mjs` fails the build.

## Build / check / release

```bash
npm run dev              # watch build
npm run check            # typecheck + lint + css + qa-audit + compliance
npm run build            # full check + portable production bundle
npm run build:dev        # full build + copy to configured local vaults
npm run deploy           # pull main (fast-forward only), then build:dev — how the Mac receives remote work
npm run release:check    # check + tests + css-drift + build
npm run release -- patch # bump, rebuild, commit, tag, PUSH, open a draft GitHub Release
npm run release -- patch --notes <file> --title "<title>"  # same, with the notes and title on the draft from the start
npm run release          # finish: CI build + asset upload + publish + download check (one y)
# With no terminal (an agent), add --yes <version> to start or --finish <version> to finish, after the --.
npm run publish-wiki     # mirror wiki/ over the public wiki, then redeploy the docs site
npm run backup           # commits everything and PUSHES main — Eric's tool, never an agent's
```

`npm run build` produces the plugin without machine-specific filesystem writes.
`npm run build:dev` then copies it to the configured local vaults and stops there.
Neither command runs the hourly auto-backup. The only scripts that push are `release`
and `backup`. `backup` is Eric's alone. `release` and `publish-wiki` are run by the
agent after Eric's one yes to the release (see "Releases and the wiki: the agent
runs them on one yes" below).

The compliance script (`scripts/obsidian-compliance.mjs`) runs on every build
and `check`, so submission blockers are caught before a commit ever lands.

## Task builds

Use `npm run build` for a portable bundle. Reserve `build:dev` and `deploy` for a separately authorized installation from merged main. Never run release or backup for routine task delivery.

## Releases and the wiki: the agent runs them on one yes

Eric's instruction, November 28, 2026: run releases the way Radial Timeline's
agents do. The agent runs every command. Since December 30, 2026 Eric is asked once, in one
release message, and that yes covers every stage below, the wiki included. The
message gives the version, the draft notes, any step that can't be undone and what
could not be tested. A fix or a correction to the notes afterwards needs no second
yes. A different version number, a new feature or a new step that can't be undone does.

**The scan, before every release** (Eric, 2026-12-31: "we must not release until all
new features in the release are checked on the main branch after you have pushed
everything up!"). Patches included:

- Merge everything the release holds into `main`, its notes and pictures too, and push.
- In Claude in Chrome, open community.obsidian.md/account/plugins/editorialist, click
  **Review branch**, paste the full 40-character commit ID of `main`, and click **Run
  preview scan**. Run the other checks meanwhile.
- When the row says **Completed**, read every line. Fix every warning, error and source
  code recommendation, also one the last release had, then scan the new `main`.
- Record what the page shows, one `--finding` for each warning or error:
  `npm run release:scan -- --commit <full commit ID> --warnings 1 --finding "The repository does not have a recognized license."`
  This writes a public status on the commit at GitHub: the count and the result, not the
  warnings themselves.
- Give Eric the count and each warning that stays in the release message.

`npm run release` stops, starting and finishing, without that record. After the scanned
commit, only the version bump and files in `docs/releases/` may come. Two warnings stay
on purpose: the license, and **Direct Filesystem Access** (Eric, 2026-12-20, "Keep it
outside"), which shows only on a published version's scan. Adding one is his decision.

1. **Version and notes.** The release message says why the version is a patch,
   minor or major release, with a link to the draft notes he can open on his
   phone. After his yes, run
   `npm run release -- <bump> --notes <file> --title "<title>" --yes <version>`.
   This bumps, tags, pushes and creates the GitHub draft.
2. **Publish.** Under the same yes, check the draft, then run
   `npm run release -- --finish <version>`. It builds on GitHub, attaches the
   three files, publishes and checks the downloads.

   Each stage has its own flag, the agent's answer to the script's one question
   there: `--yes <version>` for stage 1's "Proceed?", `--finish <version>` for
   stage 2's "Finish release?". Pass it only after Eric's yes to the release,
   naming the version he approved. The script refuses a flag without a version,
   a flag given twice, a version other than the one this run would release, and
   a flag in the wrong stage (`--yes` when finishing, `--finish` when
   starting). So a rerun that computes a new version never approves it by
   itself, and stage 1's flag never publishes. Put the flag after the `--`:
   in `npm run release --finish 3.9.0`, npm takes the flag as its own. Without
   a terminal and without the flag, the script stops and changes nothing.
   `--finish` never answers "Repair/update assets?" for a release that is
   already public; that needs a person at a terminal.
3. **Wiki.** When `wiki/` changed, name the changed pages in the release message.
   After the release, run `npm run publish-wiki`. It mirrors
   `wiki/` over the public wiki and starts the docs site's redeploy.

If a stage fails, fix the cause and ask before anything that rewrites what is
already public, such as moving a pushed tag. A draft left unpublished is the
costly failure: `main`'s manifest already names the new version, so installs and
updates from GitHub cannot find its files until the release is public.
- **`npm run check` must pass before you commit.** It is the gate that keeps
  submission blockers out of the history — see Build / check / release above.
- **One commit per coherent change**, with a message that explains *why* the
  change was made, not just what moved. Match the existing history's voice:
  an imperative subject line, then prose paragraphs.

## Visual review is required for UI changes

UI changes must be rendered, screenshotted, and visually inspected before delivery.
Typechecks, tests, and builds do not establish visual quality. Inspect populated,
empty, and relevant interaction states at normal and narrow sidebar widths, with
light and dark themes. Fix awkward spacing, weak hierarchy, clipping, poor contrast,
and default-control clutter. Use a separate test vault for interaction fixtures;
never seed or alter the author's manuscript to stage screenshots. Report what was
actually viewed and tested, and retain screenshot evidence outside the public repo
when it contains private manuscript text. If visual access is blocked, report the
blocker explicitly rather than calling the UI finished.

Every screenshot published in the wiki or in release notes gets rounded corners:
run `node scripts/round-screenshot.mjs <file.png>` on the final crop. See
`docs/engineering/WIKI-SCREENSHOTS.md` for the radius and details.

## Release artifacts

GitHub Release assets for an Obsidian release are exactly three files,
attached individually (no zip, no folder): `manifest.json`, `main.js`,
`styles.css`. Tag name is the bare version (e.g. `0.1.1`, not `v0.1.1`).

## Release notes are for writers

Release notes are read by the authors who use Editorialist, and many of them
are not technically savvy. They are not written for other programmers, and
not for Eric. Say in plain language what a writer can now do, what was broken
and now works, and what to know when upgrading.

- **No validation.** No test counts, typecheck, lint or scan results, CSS or
  QA audits, or "verified in Obsidian". Report verification to Eric in the
  session instead.
- **No implementation language.** No code identifiers, file paths, commit
  hashes, property syntax in backticks, or developer terms such as race,
  rollback, regression, scope, schema, or native tooltip.
- **Describe what the writer saw.** A bug is what went wrong on screen or in
  their notes; a fix is what happens now.
- **Fixes are relative to the last release.** List a fix only if users of the
  previous version could hit the bug. Hardening of unreleased work is not a fix.
- The notes live only in the GitHub draft that `npm run release -- <bump>`
  creates. Never commit a draft notes file to the repo. Write them in a
  scratch file outside the repo and pass it with `--notes` (and the name with
  `--title`) so the draft is created with them. Editing a draft afterwards
  gives it a new address, and the tab the script opened then shows an empty
  page.
