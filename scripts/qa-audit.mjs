import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = process.cwd();
const SVG_TAGS = new Set([
	"svg",
	"g",
	"path",
	"circle",
	"ellipse",
	"line",
	"polyline",
	"polygon",
	"rect",
	"text",
	"textpath",
	"defs",
	"mask",
	"pattern",
	"lineargradient",
	"radialgradient",
	"stop",
	"symbol",
	"use",
	"clippath",
]);
// The one file that may set a raw aria-label: its three helpers are the only
// writers (setHoverLabel, setAccessibleLabel, setDotCardName).
const LABEL_WRITER_FILE = "src/ui/primitives/AccessibleLabel.ts";
const TITLE_MESSAGE = "Do not create native title tooltips. Use setAccessibleLabel for a name without hover text, or setHoverLabel for hover text.";
const LABEL_MESSAGE = "Do not set aria-label or call Obsidian's tooltip directly. Use setHoverLabel for hover text, setAccessibleLabel for a name without hover text, or setDotCardName where the dot card shows the detail.";
const FILES = collectFiles(ROOT);

let hasError = false;

for (const file of FILES) {
	const text = fs.readFileSync(file, "utf8");
	checkControlBytes(file, text);
	if (file.endsWith(".ts") && !file.endsWith(".test.ts")) checkNativeTooltips(file, text);
	const lines = text.split(/\r?\n/);

	lines.forEach((line, index) => {
		const lineNumber = index + 1;
		const safe = line.includes("// SAFE:");

		checkPattern(file, lineNumber, line, /\.innerHTML\b/, safe, "Use textContent or DOM nodes instead of innerHTML.");
		checkPattern(file, lineNumber, line, /\.className\s*=/, safe, "Use classList methods instead of assigning className.");
		checkPattern(file, lineNumber, line, /(?:\:\s*any\b|\bas any\b|<any>)/, safe, "Avoid any; use a specific type or add a same-line SAFE comment.");
		checkPattern(file, lineNumber, line, /\.openFile\(/, safe, "Use workspace.openLinkText(...) instead of openFile(), or add a same-line SAFE comment.");
		checkPattern(file, lineNumber, line, /\.setAttribute\(\s*['\"]style['\"]/, safe, "Keep styling in CSS classes instead of inline style attributes.");

		checkStyleUsage(file, lineNumber, line, safe);
		checkSvgCreation(file, lineNumber, line, safe);
	});
}

if (hasError) {
	process.exit(1);
}

console.log("QA audit passed.");

// A raw control byte (most likely a NUL that should have been the escape
// "\0") makes grep and file(1) treat the whole source file as binary, so
// every grep-driven check silently skips it. Tabs, newlines, and carriage
// returns are the only control characters a source file legitimately holds.
function checkControlBytes(file, text) {
	const match = text.match(/[\x00-\x08\x0B\x0C\x0E-\x1F]/);
	if (!match || match.index === undefined) {
		return;
	}
	const lineNumber = text.slice(0, match.index).split("\n").length;
	const code = match[0].charCodeAt(0).toString(16).padStart(2, "0");
	const line = text.split(/\r?\n/)[lineNumber - 1] ?? "";
	fail(file, lineNumber, line, `Raw control byte 0x${code} in source. Use an escape sequence such as "\\0" instead.`);
}

// Hover text has one writer, setHoverLabel, and one component that draws it
// (src/ui/primitives/HoverHelp.ts). A native title adds a second, separately
// timed browser tooltip. A raw aria-label, or Obsidian's setTooltip, is drawn
// by Obsidian's own tooltip, which looks different and cannot even out its
// lines. Only LABEL_WRITER_FILE (top of this file) may write a raw label.
function findTooltipProblems(file, text, rawLabelsAllowed = false) {
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const problems = [];
	const name = (node) => ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : "";
	const report = (node, message) => {
		const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
		problems.push({ line: line + 1, text: text.split(/\r?\n/)[line], message });
	};
	const checkTitles = (object) => {
		for (const property of object.properties) if (ts.isPropertyAssignment(property) && name(property.name) === "title") report(property, TITLE_MESSAGE);
	};
	const visit = (node) => {
		if (ts.isPropertyAssignment(node) && name(node.name) === "attr" && ts.isObjectLiteralExpression(node.initializer)) checkTitles(node.initializer);
		if (!rawLabelsAllowed) {
			// An "aria-label" key in any object: an attr object, one held in a variable, or one passed to setAttrs.
			if (ts.isPropertyAssignment(node) && name(node.name) === "aria-label") report(node, LABEL_MESSAGE);
			if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
				const left = node.left;
				const property = ts.isPropertyAccessExpression(left) ? left.name.text : ts.isElementAccessExpression(left) ? name(left.argumentExpression) : "";
				if (property === "ariaLabel") report(node, LABEL_MESSAGE);
			}
		}
		if (ts.isCallExpression(node)) {
			const method = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : "";
			const first = node.arguments[0];
			if (["setAttr", "setAttribute"].includes(method) && first && ts.isStringLiteralLike(first)) {
				if (first.text === "title") report(node, TITLE_MESSAGE);
				if (first.text === "aria-label" && !rawLabelsAllowed) report(node, LABEL_MESSAGE);
			}
			if (method === "setAttrs" && first && ts.isObjectLiteralExpression(first)) checkTitles(first);
			if (method === "setTooltip" || method === "displayTooltip") report(node, LABEL_MESSAGE);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return problems;
}

function checkNativeTooltips(file, text) {
	const allowed = path.relative(ROOT, file).split(path.sep).join("/") === LABEL_WRITER_FILE;
	for (const problem of findTooltipProblems(file, text, allowed)) fail(file, problem.line, problem.text, problem.message);
}

function checkStyleUsage(file, lineNumber, line, safe) {
	if (/\.style\.[A-Za-z_$][\w$]*\s*=/.test(line) && !safe) {
		fail(file, lineNumber, line, "Avoid inline style property assignment. Use classes or CSS variables instead.");
		return;
	}

	const setPropertyMatch = line.match(/\.style\.setProperty\(\s*(['"`])([^'"`]+)\1/);
	if (setPropertyMatch && !safe) {
		const propertyName = setPropertyMatch[2];
		if (!propertyName.startsWith("--")) {
			fail(file, lineNumber, line, "Only CSS variable setProperty(...) calls are allowed without a SAFE comment.");
		}
	}

	const removePropertyMatch = line.match(/\.style\.removeProperty\(\s*(['"`])([^'"`]+)\1/);
	if (removePropertyMatch && !safe) {
		const propertyName = removePropertyMatch[2];
		if (!propertyName.startsWith("--")) {
			fail(file, lineNumber, line, "Only CSS variable removeProperty(...) calls are allowed without a SAFE comment.");
		}
	}
}

function checkSvgCreation(file, lineNumber, line, safe) {
	const match = line.match(/createElement\(\s*(['"`])([a-z0-9:-]+)\1/);
	if (!match || safe) {
		return;
	}

	const tagName = match[2].toLowerCase();
	if (SVG_TAGS.has(tagName)) {
		fail(file, lineNumber, line, `Use createElementNS(...) for SVG tag "${tagName}".`);
	}
}

function checkPattern(file, lineNumber, line, pattern, safe, message) {
	if (pattern.test(line) && !safe) {
		fail(file, lineNumber, line, message);
	}
}

function fail(file, lineNumber, line, message) {
	hasError = true;
	console.error(`\n[qa-audit] ${path.relative(ROOT, file)}:${lineNumber}`);
	console.error(`  ${message}`);
	console.error(`  ${line.trim()}`);
}

function collectFiles(dir) {
	const results = [];
	const entries = fs.readdirSync(dir, { withFileTypes: true });

	for (const entry of entries) {
		if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") {
			continue;
		}

		const fullPath = path.join(dir, entry.name);

		if (entry.isDirectory()) {
			results.push(...collectFiles(fullPath));
			continue;
		}

		if (entry.isFile() && isAuditedSourceFile(fullPath, entry.name)) {
			results.push(fullPath);
		}
	}

	return results;
}

function isAuditedSourceFile(fullPath, fileName) {
	const relativePath = path.relative(ROOT, fullPath);
	if (relativePath === "main.js" || relativePath === path.join("scripts", "qa-audit.mjs")) {
		return false;
	}

	if (relativePath.startsWith(`scripts${path.sep}`) && fileName.endsWith(".mjs")) {
		return true;
	}

	if (relativePath.startsWith(`src${path.sep}`) && fileName.endsWith(".ts")) {
		return true;
	}

	if (fileName === "eslint.config.mjs" || fileName === "esbuild.config.mjs" || fileName === "stylelint.config.mjs") {
		return true;
	}

	return false;
}
