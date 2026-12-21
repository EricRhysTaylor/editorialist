# Editorialist Code Standards

This document captures rules we enforce in the Editorialist repository. Most
rules are machine-checked; deviations need a same-line `// SAFE:` comment
explaining the exception.

Enforcement scripts live in `/scripts`:

- `qa-audit.mjs` — general DOM / TypeScript hygiene (innerHTML, `any`, style
  attributes, SVG creation, etc.).
- `obsidian-compliance.mjs` — Obsidian Community Plugin submission rules
  (manifest validity, forbidden plugin patterns).
- `css-audit.mjs` / `css-drift-check.mjs` — CSS hygiene and drift.

All three run during `npm run check`, `npm run build`, and
`npm run release:check`, so violations block a build.

---

## 1. Obsidian submission rules

These rules come from the official Obsidian guidelines
(<https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines>) and from
patterns that the review team regularly flags on submission PRs. Breaking any
of these is a build failure.

### 1.1 `manifest.json`

- `id` must be lowercase, alphanumeric + hyphens, no `obsidian-` prefix.
- `name` must not contain the word "Obsidian".
- `description` must end in a period and stay under ~250 characters.
- `authorUrl` is required. The submission bot looks for it.
- `minAppVersion` must reflect a version you actually test against. Do not
  leave it at `0.15.0` just because the sample plugin does.
- `versions.json` must contain `{ [manifest.version]: manifest.minAppVersion }`.

### 1.2 `package.json`

- `obsidian` must be in `devDependencies`, never `dependencies`.
- Pin `obsidian` to a range, never `"latest"` or `"*"`.

### 1.3 Plugin lifecycle

- **Never call `workspace.detachLeavesOfType(...)` in `onunload()`** for a view
  type you registered. Obsidian restores workspace state on reload, and
  `registerView()` already handles cleanup. Detaching here wipes the user's
  open panels.
- Use `this.register*` helpers (`registerEvent`, `registerDomEvent`,
  `registerInterval`, `register`) so Obsidian guarantees cleanup. If you must
  use a raw `addEventListener`, wire the teardown into `onunload()`.
- Do not monkey-patch internal Obsidian methods.
- Do not ship default hotkeys for commands.

### 1.4 Labels and commands

- Ribbon icon labels, command names, and setting headings **must not** contain
  the plugin name. Obsidian adds the plugin name automatically, so including
  it produces "Editorialist: Editorialist Begin" style duplication.
  Exception: the ribbon launcher reads "Open editorialist side-panel", explicitly
  requested by Eric so its hover label identifies the panel it opens.
- Command names should be descriptive verbs, not placeholders like
  "Begin" or "Start". They appear in the command palette alongside hundreds
  of other commands.
- The README command list must match the commands actually registered by
  `registerCommands()`. Reviewers check this.
- UI strings are sentence case (`obsidianmd/ui/sentence-case`). The rule fires
  only at UI call sites — `new Notice()`, `setPlaceholder()`, `createEl` text,
  `aria-label` — not at plain string constants.
- **Do not `eslint-disable` an `obsidianmd/*` rule.** The preset ships
  `eslint-comments/no-restricted-disable`, which reports the disable itself, so
  a suppression trades one problem for two. Fix the string instead.
- To keep a literal token out of the rule's reach, wrap it in backticks: the
  rule treats a backtick span as code and leaves its casing alone. This is how
  `%%query:…%%` stays lowercase in UI copy — matching what `main.ts` actually
  writes into a note. Without backticks the rule "corrects" it to
  `%%Query:…%%`, which names a marker the plugin never emits.
- Prefer naming a marker over spelling it in an `aria-label`; the `%%…%%`
  delimiters are noise when spoken.

### 1.5 DOM and rendering

- No `innerHTML`, `outerHTML`, or `insertAdjacentHTML`. Use
  `createEl` / `createDiv` / `setText` instead.
- No `element.className =` — use `classList.add/remove/toggle`.
- No inline styles via `style="..."` or `element.style.foo = "..."`.
- `element.style.setProperty("--css-var", value)` is allowed **only** for
  CSS custom properties. Hardcoding pixel/color values is not.
- SVG elements must be created with `document.createElementNS(SVG_NS, ...)`.
- Never `document.createElement(...)` for HTML. Use the `createEl` family. When
  an element must belong to the focused window's document (popout support), go
  through that document's node — e.g.
  `activeDocument.body.createDiv({ cls })` — not the global `createDiv()`,
  which always builds in the main document. `activeWindow.createDiv()` is what
  `obsidianmd/prefer-create-el` suggests, but it does not typecheck: obsidian's
  `Window` interface does not declare the `createEl` helpers.

### Settings tab rendering

Obsidian 1.13 and later index declarative settings search destinations that open
the existing tabbed dashboard at its relevant section. The dashboard continues
to own validation, persistence, and its asynchronous refresh. On Obsidian
1.8.7 through 1.12, the existing imperative `display()` path remains in use.
Keep the search destinations aligned with the dashboard as controls change,
and test both native search navigation and the older compatibility path.

### Tooltip policy

- Tooltips add an explanation, consequence, interaction instruction or hidden detail. Do not repeat a visible button label or an obvious icon action.
- Do not create native `title` attributes. They produce a second, independently timed browser tooltip. `qa-audit.mjs` enforces this for DOM attribute creation and setters.
- Visible button/link text and wrapping form labels supply their own accessible names. For icon-only controls or contextual names without hover, use `setAccessibleLabel` from `src/ui/primitives/AccessibleLabel.ts`; it uses a hidden, referenced label in the control's own document.
- Hover text has one writer: `setHoverLabel` from the same file. It sets the `aria-label` screen readers announce and hands the text to Editorialist's own hover component, `src/ui/primitives/HoverHelp.ts`. That component draws a short text as a centred hint with even lines, and a paragraph, a list or a named text (a short first paragraph over a blank line) as a left-aligned card. It uses Obsidian's tooltip variables, so it follows the author's theme. Keep state attributes such as `aria-expanded` and `aria-pressed` independent of the name.
- A dot, a day or a mark whose detail the dot card (`DotPopover.ts`) shows gets its screen-reader name from `setDotCardName`, also in that file. Nothing draws that name on screen.
- Do not set `aria-label` or call `setTooltip` or `displayTooltip` directly: Obsidian would draw that text with its own tooltip, which looks different and leaves one-word last lines. `qa-audit.mjs` fails on all three outside `AccessibleLabel.ts` (`tests/QaAuditLabels.test.ts`).
- Text that Obsidian draws itself (a ribbon icon's name, a command's name) stays Obsidian's.

### 1.6 Styling

- All colors come from Obsidian CSS variables (`--background-primary`,
  `--text-normal`, etc.). Hardcoded hex is banned, with one specific exception:
  **trademarked brand marks** (OpenAI / Anthropic / Gemini / Grok logos in
  `ContributorBrandMarks.ts`) may use their official brand colors. Any new
  exception must be documented at the top of the file with a brand/trademark
  justification.
- Prefer `color-mix(in srgb, var(--obsidian-var) x%, transparent)` for
  translucent surfaces so the result still tracks the theme.
- No CSS that Obsidian's review scan reports as partially supported:
  `text-decoration-*` longhands, a multi-value `text-decoration` shorthand
  (`underline wavy <color>`), or `:has()`. Use a single-keyword
  `text-decoration`, a `border-bottom` for a styled underline, and a class
  toggled from code instead of `:has()`. `css-audit.mjs` fails on all three.
- The same scan reports `column-gap` as "multicolumn", even on a grid or a flex
  row, along with `columns`, the other `column-*` properties and
  `break-before`/`break-after`/`break-inside`. Write the gap shorthand instead:
  `gap: <row> <column>` (`gap: normal 2px` sets only the column gap). It also
  reports `text-indent`, and the `all` property: reset a button's properties
  one by one, as `.editorialist-project__editor-link` does. `css-audit.mjs`
  fails on each of these (`tests/CssAuditScanner.test.ts`).
- To run the scan's two CSS checks yourself, lint `styles.css` with
  `stylelint-no-unsupported-browser-features` set to `chrome 128`, plus
  `property-disallowed-list: ["all"]`. On 3.8.0 that reports the same three
  lines the scan did. The plugin is not a dependency of this repo.

### 1.7 Vault and filesystem access

- Prefer the Vault API (`app.vault.read`, `app.vault.modify`, `getAbstractFileByPath`, etc.).
- `app.vault.adapter` is allowed **only** when the target lives outside the
  Markdown-indexed vault — e.g. reading another plugin's `data.json` under
  `${vault.configDir}/plugins/...`. Document the reason with a one-line
  comment at the call site.
- Never hardcode absolute filesystem paths. Use `normalizePath` and vault
  APIs.

### 1.8 Network and telemetry

- No network requests without explicit user action.
- Use `requestUrl()` from `obsidian` for any HTTP call that might hit CORS.
- No analytics or telemetry, opt-in or otherwise, ship in this repo.

### 1.9 TypeScript hygiene

- No `any` / `as any` / `<any>` without a same-line `// SAFE:` comment
  explaining why.
- No `@ts-ignore`. `@ts-expect-error` is allowed **only** with a comment on
  the same line explaining what Obsidian API is missing.
- No `console.log` in `src/`. `console.error` / `console.warn` are allowed
  for genuine error paths.
- No `var`. Use `const` or `let`.

---

## 2. Release process

All of these rules are enforced by `scripts/obsidian-compliance.mjs`, which
runs as part of `npm run build`, `npm run check`, and `npm run release:check`.
If the compliance check fails, the build fails — fix the underlying issue
before retrying.

The release funnel:

```bash
# Sanity funnel — run as often as you like while developing.
npm run check              # typecheck + lint + css + qa-audit + compliance
npm run build              # full check + portable production bundle
npm run build:dev          # build + explicit local vault delivery

# Full pre-release gate.
npm run release:check      # check + test + css-drift + build

# Phase 1: bump version, sync manifest+versions+package.json, rebuild,
# commit, tag (bare version), push main and the tag, and open a DRAFT
# GitHub Release with the generated changelog.
npm run release -- patch   # or: minor | major | x.y.z
npm run release -- minor --notes <file> --title "<title>" --yes 3.9.0  # an agent

# Phase 2: build, attest, and upload the three assets in CI, then ask
# before publishing the draft.
npm run release
npm run release -- --finish 3.9.0                                      # an agent
```

`scripts/release.mjs` is two-phase. Phase 1 commits, tags, and pushes, then
creates the GitHub Release as a **draft** and opens it in the browser. Pass
`--notes <file>` (and `--title "<title>"`) to create the draft with finished
notes; otherwise it starts from a generated changelog that is edited there.
The draft is saved, not published. Phase 2 dispatches the CI build, watches
the run that dispatch created, waits for the assets, and publishes.
Publishing is the only step that makes a release public, and it always asks
first.

Phase 2 watches the run whose URL `gh workflow run` prints. If gh prints no
URL, it finds the run by name: each dispatch passes a random `nonce` input,
and the workflow's `run-name` is "Release build <version> <nonce>". It never
watches just the newest run.

The agent runs both phases, each after Eric's approval of that stage (see
CLAUDE.md, "Releases and the wiki"). An agent has no terminal, so each phase's
question takes its own flag, naming the version Eric approved: `--yes
<version>` answers phase 1's "Proceed?", and `--finish <version>` answers
phase 2's "Finish release?". The script refuses:

- a flag without a version, or a flag given twice;
- a version other than the one this run would release (phase 1: the computed
  target; phase 2: the manifest's version);
- a flag in the wrong phase: `--yes` when finishing, `--finish` when starting;
- a run with no terminal and no flag.

It changes nothing when it refuses. `--finish` never answers "Repair/update
assets?" for a release that is already public.

Put the flag after npm's `--`. In `npm run release --finish 3.9.0`, npm takes
`--finish` as its own option and the script never sees it.

Phase 1 does push: it is the one sanctioned push in the repo's workflow.

### 2.1 GitHub Release requirements

The Obsidian community plugin updater fetches three files from the GitHub
Release matching the manifest version:

- `manifest.json`
- `main.js`
- `styles.css`

They must be attached as individual release assets — not zipped, not inside
a folder. The release tag must be the bare version string (e.g. `0.1.1`,
**not** `v0.1.1`).

### 2.2 First-time submission

For the initial community-plugin submission only, open a PR to
<https://github.com/obsidianmd/obsidian-releases> adding this plugin to
`community-plugins.json`. Subsequent releases only require a new GitHub
Release on this repo — the Obsidian updater picks them up automatically.

## Obsidian scanner parity (added 2026-06-11)

The community directory's automated review runs MORE than the public
`eslint-plugin-obsidianmd` preset: typed deprecation detection against current
`obsidian` typings, a ban on `eslint-disable` directives for `no-console`, and
CSS feature checks. To keep local scans equivalent:

- `npm run lint:obsidian:report` includes typed deprecation detection.
- `tsconfig.json` must explicitly include the library declarations for every
  built-in in use, including ES2022 for `Array.at`; verify without ambient Node
  types when investigating scanner-only unsafe-value findings.
- `npm run build` must succeed in a clean checkout without the author’s local
  vault folders. Copying to configured vaults belongs in `npm run build:dev`.
- Weekly (or before any release): `npm install -D obsidian@latest eslint-plugin-obsidianmd@latest`
  then run the report. Stale typings hide new deprecations — that is how
  `setActiveLeaf` slipped through 1.0.0.
- Never add `eslint-disable` for `no-console`; the config allows
  `console.warn`/`console.error` for diagnostic surfaces.
