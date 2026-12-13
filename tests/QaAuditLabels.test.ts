import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// qa-audit.mjs audits the folder it is run in. Starting it is slow, so the
// cases share two runs: one folder that must pass, one where every file must
// be reported.
const AUDIT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "qa-audit.mjs");
const fixtures: string[] = [];
function audit(files: Record<string, string>): { passed: boolean; output: string } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "editorialist-qa-"));
	fixtures.push(root);
	for (const [file, source] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(path.join(root, file), source);
	}
	const run = spawnSync(process.execPath, [AUDIT], { cwd: root, encoding: "utf8" });
	return { passed: run.status === 0, output: run.stderr + run.stdout };
}

const RAW_LABELS: Array<[string, string]> = [
	["an attr object", 'parent.createEl("button", { attr: { type: "button", "aria-label": "Move to today" } });'],
	["an attr object held in a variable", 'const attr = { "aria-label": "Move to today" }; parent.createEl("button", { attr });'],
	["setAttribute", 'button.setAttribute("aria-label", "Move to today");'],
	["setAttr with a template string", 'button.setAttr(`aria-label`, "Move to today");'],
	["setAttrs", 'button.setAttrs({ "aria-label": "Move to today" });'],
	["the ariaLabel property", 'button.ariaLabel = "Move to today";'],
	["the ariaLabel property in brackets", 'button["ariaLabel"] = "Move to today";'],
	["Obsidian's setTooltip", 'setTooltip(button, "Move to today");'],
	["a component's setTooltip", 'new ButtonComponent(row).setTooltip("Move to today");'],
	["Obsidian's displayTooltip", 'displayTooltip(button, "Move to today");'],
];
const reported = (output: string, file: string, message: string): boolean => {
	const at = output.indexOf(`[qa-audit] ${file}:`);
	return at >= 0 && output.slice(at, at + 400).includes(message);
};

describe("the source audit keeps hover text to one writer", () => {
	let good: { passed: boolean; output: string };
	let bad: { passed: boolean; output: string };
	beforeAll(() => {
		good = audit({
			"src/ui/Panel.ts": 'setHoverLabel(button, "Move to today"); setAccessibleLabel(group, "Days"); setDotCardName(dot, "Mon");\nconst name = button.getAttribute("aria-label"); const found = root.querySelector(\'[aria-label="Days"]\'); button.removeAttribute("aria-label");',
			"src/ui/primitives/AccessibleLabel.ts": 'element.setAttribute("aria-label", text);',
		});
		bad = audit({
			...Object.fromEntries(RAW_LABELS.map(([, source], index) => [`src/ui/Raw${index}.ts`, source])),
			"src/ui/primitives/DayGrid.ts": 'dot.setAttribute("aria-label", "Mon");',
			"src/ui/Title.ts": 'parent.createEl("button", { attr: { title: "Move to today" } });',
		});
	}, 60_000);
	afterAll(() => { for (const root of fixtures.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

	it("passes labels written through the helpers, labels that are only read, and the helper file itself", () => {
		expect(good.output).toContain("QA audit passed.");
		expect(good.passed).toBe(true);
	});

	it.each(RAW_LABELS.map(([how], index) => [how, index] as const))("fails on a raw label set through %s", (_how, index) => {
		expect(bad.passed).toBe(false);
		expect(reported(bad.output, `src/ui/Raw${index}.ts`, "Use setHoverLabel for hover text")).toBe(true);
	});

	it("fails on a raw label in a dot grid file too", () => {
		expect(reported(bad.output, "src/ui/primitives/DayGrid.ts", "Use setHoverLabel for hover text")).toBe(true);
	});

	it("fails on a native title", () => {
		expect(reported(bad.output, "src/ui/Title.ts", "native title")).toBe(true);
	});
});
