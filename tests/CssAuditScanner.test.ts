import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Obsidian's review scan of 3.8.0 warned about column-gap ("multicolumn") and
// the all property. css-audit.mjs now fails on what the scan reports, so the
// warnings cannot come back through new styling. It audits the folder it is
// run in; the cases share one passing folder and one failing folder.
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const AUDIT = path.join(REPO, "scripts", "css-audit.mjs");
const fixtures: string[] = [];
function audit(cwd: string): { passed: boolean; output: string } {
	const run = spawnSync(process.execPath, [AUDIT], { cwd, encoding: "utf8" });
	return { passed: run.status === 0, output: run.stderr + run.stdout };
}
function fixture(files: Record<string, string>): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "editorialist-css-"));
	fixtures.push(root);
	for (const [file, source] of Object.entries(files)) fs.writeFileSync(path.join(root, file), source);
	return root;
}

// Line 3 of each file holds the declaration the scan reports.
const rule = (declaration: string): string => `.editorialist-a {\n\tdisplay: grid;\n\t${declaration}\n}\n`;
const REPORTED: Array<[string, string]> = [
	["column-gap: 2px;", "multicolumn"],
	["column-gap: normal;", "multicolumn"],
	["columns: 2;", "multicolumn"],
	["column-count: 2;", "multicolumn"],
	["column-rule: 1px solid;", "multicolumn"],
	["break-inside: avoid;", "multicolumn"],
	["text-indent: 1em;", "text-indent"],
	["all: unset;", '"all" is flagged'],
	// CSS reads a property name in any letter case, so the audit must too.
	["Column-Gap: 2px;", '"column-gap" is flagged'],
	["ALL: unset;", '"all" is flagged'],
	["BREAK-INSIDE: avoid;", '"break-inside" is flagged'],
	["Text-Decoration-Color: red;", '"text-decoration-color" is flagged'],
];

// Text that only looks like a declaration: inside a string or an address.
// Each file must pass.
const NOT_CSS: Array<[string, string]> = [
	["quoted.css", '.editorialist-c::before {\n\tcontent: "; all: unset";\n}\n'],
	["single-quoted.css", ".editorialist-c::before {\n\tcontent: '; column-gap: 2px';\n}\n"],
	["escaped-quote.css", '.editorialist-c::before {\n\tcontent: "a \\" ; all: unset";\n}\n'],
	["address.css", ".editorialist-c {\n\tbackground: url(data:image/svg+xml;all:unset);\n}\n"],
	["quoted-address.css", '.editorialist-c {\n\tbackground: url("x.svg?a;column-gap:2px");\n}\n'],
	["has-in-text.css", '.editorialist-c::before {\n\tcontent: ":has(";\n}\n'],
];

describe("the stylesheet audit refuses what Obsidian's review scan reports", () => {
	let good: { passed: boolean; output: string };
	let bad: { passed: boolean; output: string };
	beforeAll(() => {
		good = audit(fixture({
			// The gap shorthand, grid columns, "all" as a value or inside a
			// name, and a state selector are all fine.
			"styles.css": [
				".editorialist-a {\n\tdisplay: grid;\n\tgrid-template-columns: 20px auto;\n\tgrid-column: 1 / -1;\n\tgap: normal 2px;\n\trow-gap: 8px;\n}",
				".editorialist-b {\n\t--all: 1;\n\ttransition: all 0.2s;\n\tflex-direction: column;\n}",
				".editorialist-b:hover {\n\tgap: 3px normal;\n}",
				"/* column-gap: 2px; all: unset; */",
			].join("\n\n") + "\n",
			...Object.fromEntries(NOT_CSS),
		}));
		bad = audit(fixture({
			...Object.fromEntries(REPORTED.map(([declaration], index) => [`bad${index}.css`, rule(declaration)])),
			"oneline.css": ".editorialist-a { display: grid; column-gap: 2px }\n",
			"sole.css": ".editorialist-a { column-gap: 2px }\n",
			"nested.css": ".editorialist-a {\n\t.editorialist-b { display: grid }\n\tall: unset;\n}\n",
			"after-text.css": '.editorialist-a::before {\n\tcontent: "a \\" b";\n\tall: unset;\n}\n',
			"after-address.css": ".editorialist-a {\n\tbackground: url( data:image/png;base64,AAAA );\n\tall: unset;\n}\n",
		}));
	}, 60_000);
	afterAll(() => { for (const root of fixtures.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

	it("passes the gap shorthand, grid columns and the word all used as a value", () => {
		expect(good.output).toContain("CSS audit passed.");
		expect(good.passed).toBe(true);
	});

	it.each(REPORTED.map(([declaration, message], index) => [declaration, message, index] as const))("fails on %s", (_declaration, message, index) => {
		expect(bad.passed).toBe(false);
		const at = bad.output.indexOf(`[css-audit] bad${index}.css:3\n`);
		expect(at).toBeGreaterThanOrEqual(0);
		expect(bad.output.slice(at, at + 300)).toContain(message);
	});

	it("fails on a reported declaration that shares its line with others", () => {
		expect(bad.output).toContain("[css-audit] oneline.css:1\n");
	});

	it("fails on a reported declaration that is alone in its block, with no semicolon", () => {
		expect(bad.output).toContain("[css-audit] sole.css:1\n");
	});

	it("fails on a reported declaration that follows a nested block", () => {
		expect(bad.output).toContain("[css-audit] nested.css:3\n");
	});

	it("still reads the declaration after a string or an address", () => {
		expect(bad.output).toContain("[css-audit] after-text.css:3\n");
		expect(bad.output).toContain("[css-audit] after-address.css:3\n");
	});

	it.each(NOT_CSS.map(([file]) => file))("passes text that only looks like a declaration: %s", (file) => {
		expect(good.output).not.toContain(`[css-audit] ${file}:`);
	});

	it("passes the plugin's own stylesheet", () => {
		const own = audit(REPO);
		expect(own.output).toContain("CSS audit passed.");
		expect(own.passed).toBe(true);
	}, 60_000);
});
