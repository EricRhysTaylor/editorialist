# Agent Instructions — Editorialist

Applies to all coding agents (Claude Code, Codex — AGENTS.md is a symlink to this file). Company-wide context and shared doctrine: `/Users/ericrhystaylor/Documents/Radial Timeline LLC/CLAUDE.md`.

## Working directory

Main repo: `/Users/ericrhystaylor/Developer/editorialist` (moved out of iCloud's Documents folder on 2026-12-07)
Primary branch: `main`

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
agent, one stage at a time with Eric's yes (see "Releases and the wiki: the agent
runs them, Eric authorizes each stage" below).

The compliance script (`scripts/obsidian-compliance.mjs`) runs on every build
and `check`, so submission blockers are caught before a commit ever lands.

## Delivery policy — always commit, copy to vaults, and push

**Commit your work without being asked.** Every finished unit of work gets a
commit; do not leave changes sitting in the working tree waiting for a
"commit this" from Eric, and do not ask whether to commit. An uncommitted
working tree is the failure mode this rule exists to prevent — it loses work
and makes it impossible to see what an agent actually changed.

The rules around that:

- **Work in rounds, on a branch** (Eric, 2026-12-20; `Command Center/Decisions/2026-12-20 Work rounds, outside reviews at the release queue.md`).
  - A round is half a day or a day of work on one feature, on your own branch, such as `claude/<date>-<topic>`.
  - Push it to its own GitHub branch: `git push -u origin <branch>`.
  - No outside reviews during the round. Your own checks and the realistic check still run.
- **A round reaches `main` only with Eric's yes and clean outside reviews** (Eric, 2026-12-21; `Command Center/Decisions/2026-12-21 Finished work reviews itself, Eric gets two lists a day.md`).
  - When the round is finished, run the Control Board's `ready` in the same turn. It starts two outside reviews of the whole round: a fresh Claude `/code-review high`, and a reviewer from another provider.
  - Don't ask Eric to move it. It goes on his next list, at 10 a.m. or 5 p.m., and he says yes or no there.
  - The reviewer re-checks the fixes once. Then the round merges with a `Reviewed by:` line naming both reviewers.
  - Docs-only changes need no outside review.
- **Always deliver finished work to your branch.** After checks pass, commit and push the branch without asking. Use `npm run build`, never `build:dev`, on a branch: `build:dev` copies into Eric's vaults.
  - Once a round is merged, `main` is built into the vaults with `npm run build:dev`, as before.
  - Verify the remote commit before reporting delivery complete.
  - Never force-push or include unrelated local files.
- **Releases remain separate.** Do not run `npm run release` or `npm run backup`
  for routine delivery.

## Releases and the wiki: the agent runs them, Eric authorizes each stage

Eric's instruction, November 28, 2026: run releases the way Radial Timeline's
agents do. The agent runs every command; Eric only says yes at each stage. The
same holds for publishing the wiki. Ask each time with a dedicated question
(AskUserQuestion), never as a line inside a report, and run a stage only after
his yes to that stage.

1. **Version and notes.** Ask him to approve the version (say why it is a patch,
   minor or major release) and the draft notes, with a link he can open on his
   phone. Then run
   `npm run release -- <bump> --notes <file> --title "<title>" --yes <version>`.
   This bumps, tags, pushes and creates the GitHub draft.
2. **Publish.** Ask him to authorize publishing, with the draft's link. Then run
   `npm run release -- --finish <version>`. It builds on GitHub, attaches the
   three files, publishes and checks the downloads.

   Each stage has its own flag, the agent's answer to the script's one question
   there: `--yes <version>` for stage 1's "Proceed?", `--finish <version>` for
   stage 2's "Finish release?". Pass it only after Eric's yes to that stage,
   naming the version he approved. The script refuses a flag without a version,
   a flag given twice, a version other than the one this run would release, and
   a flag in the wrong stage (`--yes` when finishing, `--finish` when
   starting). So a rerun that computes a new version never approves it by
   itself, and stage 1's approval never publishes. Put the flag after the `--`:
   in `npm run release --finish 3.9.0`, npm takes the flag as its own. Without
   a terminal and without the flag, the script stops and changes nothing.
   `--finish` never answers "Repair/update assets?" for a release that is
   already public; that needs a person at a terminal.
3. **Wiki.** When `wiki/` changed, ask him to authorize publishing it, naming the
   pages and pictures that change. Then run `npm run publish-wiki`. It mirrors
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
