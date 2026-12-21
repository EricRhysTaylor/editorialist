import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const CSS_FILES = collectCssFiles(ROOT);

const ALLOWED_ROOT_CLASSES = [".editorialist-", ".ert-", ".rt-", ".radial-timeline-"];

const DISALLOWED_BARE_SELECTORS = new Set([
	"button",
	"input",
	"select",
	"textarea",
	"label",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"p",
	"ul",
	"ol",
	"li",
]);

const SUSPICIOUS_GLOBAL_SELECTORS = [
	".modal",
	".menu",
	".workspace-leaf",
	".workspace-tabs",
	".view-content",
	".markdown-source-view",
	".cm-editor",
	".cm-content",
	".cm-line",
	".setting-item",
];

// What Obsidian's review scan reports by property name; see auditScannerCompatibility.
const SCANNER_PROPERTIES = [
	[/^(?:columns|column-(?:width|gap|rule|rule-color|rule-width|rule-style|count|span|fill)|break-(?:before|after|inside))$/,
		(property) => `"${property}" is flagged by Obsidian's review scan as partially supported ("multicolumn"). For a grid or flex gap, use the gap shorthand: "gap: <row> <column>".`],
	[/^text-indent$/,
		() => `"text-indent" is flagged by Obsidian's review scan as partially supported. Use padding or margin on the block instead.`],
	[/^all$/,
		() => `"all" is flagged by Obsidian's review scan. Reset the properties one by one.`],
];

let hasError = false;

for (const file of CSS_FILES) {
	const css = fs.readFileSync(file, "utf8");
	auditScannerCompatibility(file, css);
	const blocks = extractSelectorBlocks(css);

	for (const block of blocks) {
		const selectors = splitSelectors(block.selector);

		for (const selector of selectors) {
			auditSelector(file, selector.trim());
		}
	}
}

if (hasError) {
	process.exit(1);
}

console.log("CSS audit passed.");

function auditSelector(file, selector) {
	if (!selector || selector.startsWith("@")) {
		return;
	}

	const normalized = selector.replace(/\s+/g, " ").trim();

	checkBareSelector(file, normalized);
	checkSuspiciousGlobals(file, normalized);
	checkUnprefixedClasses(file, normalized);
}

function checkBareSelector(file, selector) {
	const firstToken = selector
		.replace(/::?[a-zA-Z-]+(\(.+?\))?/g, "")
		.trim()
		.split(/[\s>+~]+/)[0];

	if (!firstToken) {
		return;
	}

	if (DISALLOWED_BARE_SELECTORS.has(firstToken)) {
		fail(
			file,
			selector,
			`Bare element selector "${firstToken}" is not allowed. Scope it under an Editorialist root class.`,
		);
	}
}

function checkSuspiciousGlobals(file, selector) {
	for (const suspicious of SUSPICIOUS_GLOBAL_SELECTORS) {
		if (selector.includes(suspicious) && !hasEditorialistScope(selector)) {
			fail(
				file,
				selector,
				`Suspicious global selector "${suspicious}" must be scoped under an Editorialist root class.`,
			);
		}
	}
}

function checkUnprefixedClasses(file, selector) {
	const classMatches = selector.match(/\.[a-zA-Z0-9_-]+/g) || [];
	for (const className of classMatches) {
		if (
			className.startsWith(".editorialist-") ||
			className.startsWith(".ert-") ||
			className.startsWith(".is-") ||
			className.startsWith(".has-") ||
			className.startsWith(".rt-") ||
			className.startsWith(".radial-timeline-") ||
			className.startsWith(".mod-") ||
			className.startsWith(".theme-")
		) {
			continue;
		}

		if (SUSPICIOUS_GLOBAL_SELECTORS.includes(className)) {
			continue;
		}

		fail(
			file,
			selector,
			`Unapproved class "${className}" found. Use an approved namespace such as "editorialist-", "ert-", legacy "rt-"/"radial-timeline-", or state prefixes "is-"/"has-".`,
		);
	}
}

// Obsidian's community review scan reports these as only partially
// supported. They were cleared for 3.0.1 (and before it in 455a92b), then
// crept back twice through new styling, because nothing local caught them.
//   - any text-decoration-* longhand (color, style, thickness, line, …)
//   - a multi-value text-decoration shorthand such as `underline wavy red`;
//     a single keyword (`line-through`, `underline`, `none`) is fine
//   - the :has() selector
// Use a single-keyword shorthand, or a border-bottom for styled underlines.
//
// The scan of 3.8.0 reported two more, cleared on 2026-12-20:
//   - column-gap, which the scan files under "multicolumn" along with
//     columns, the other column-* properties and break-before/after/inside,
//     even on a grid or a flex row. The gap shorthand is not reported.
//   - the all property (the scan's disallowed-property list)
// text-indent is here too: it was tried as part of the replacement for "all"
// and is reported as "css-text-indent".
// The scan's messages are those of stylelint-no-unsupported-browser-features.
// Run against Chrome 128, that plugin reports the same lines the scan did.
function auditScannerCompatibility(file, css) {
	const source = blankNonCode(css);
	const lineOf = (index) => source.slice(0, index).split("\n").length;
	// CSS reads property names and :has() in any letter case.
	for (const match of source.matchAll(/(^|[;{\s])(text-decoration-[a-z-]+)\s*:/gi)) {
		failAt(file, lineOf(match.index), `"${match[2].toLowerCase()}" is flagged by Obsidian's review scan as partially supported. Use a single-keyword text-decoration, or a border-bottom for a styled underline.`);
	}
	for (const match of source.matchAll(/(^|[;{\s])text-decoration\s*:\s*([^;}]+)/gi)) {
		const value = match[2].trim().replace(/\s*!important$/i, "");
		if (/\s/.test(value.replace(/\([^)]*\)/g, ""))) {
			failAt(file, lineOf(match.index), `Multi-value "text-decoration: ${value}" is flagged by Obsidian's review scan. Keep the shorthand to one keyword.`);
		}
	}
	for (const match of source.matchAll(/:has\(/gi)) {
		failAt(file, lineOf(match.index), `":has()" is flagged by Obsidian's review scan. Toggle a class from code instead.`);
	}
	// A declaration starts a block, or follows another declaration or a nested
	// block, so a selector such as "a:hover" or a value such as
	// "transition: all" is never read as one.
	for (const match of source.matchAll(/([;{}]\s*)([a-z-]+)\s*:/gi)) {
		const property = match[2].toLowerCase();
		const message = SCANNER_PROPERTIES.find(([pattern]) => pattern.test(property))?.[1];
		if (message) failAt(file, lineOf(match.index + match[1].length), message(property));
	}
}

// The stylesheet with every comment, the inside of every string and the
// inside of every unquoted url() turned to spaces. What is left is selectors,
// property names and plain values, each at its own line and column, so text
// such as `content: "; all: unset"` or a data: address is never read as CSS.
function blankNonCode(css) {
	const out = css.split("");
	const blank = (from, to) => {
		for (let at = from; at < to; at++) if (out[at] !== "\n") out[at] = " ";
	};
	let at = 0;
	while (at < css.length) {
		const char = css[at];
		if (char === "/" && css[at + 1] === "*") {
			const close = css.indexOf("*/", at + 2);
			const end = close < 0 ? css.length : close + 2;
			blank(at, end);
			at = end;
		} else if (char === '"' || char === "'") {
			// A string ends at its quote, or at a line end it does not escape.
			let end = at + 1;
			while (end < css.length && css[end] !== char && css[end] !== "\n") end += css[end] === "\\" ? 2 : 1;
			blank(at + 1, Math.min(end, css.length));
			at = Math.min(end, css.length) + 1;
		} else if (css.slice(at, at + 4).toLowerCase() === "url(" && !/[\w-]/.test(css[at - 1] ?? "")) {
			let start = at + 4;
			while (/\s/.test(css[start] ?? "")) start++;
			// A quoted address is a string; the branch above blanks it.
			if (css[start] === '"' || css[start] === "'") { at = start; continue; }
			let end = start;
			while (end < css.length && css[end] !== ")") end += css[end] === "\\" ? 2 : 1;
			blank(start, Math.min(end, css.length));
			at = Math.min(end, css.length) + 1;
		} else {
			at++;
		}
	}
	return out.join("");
}

function failAt(file, line, message) {
	hasError = true;
	console.error(`\n[css-audit] ${path.relative(ROOT, file)}:${line}`);
	console.error(`  Error: ${message}`);
}

function hasEditorialistScope(selector) {
	return ALLOWED_ROOT_CLASSES.some((prefix) => selector.includes(prefix));
}

function fail(file, selector, message) {
	hasError = true;
	console.error(`\n[css-audit] ${path.relative(ROOT, file)}`);
	console.error(`  Selector: ${selector}`);
	console.error(`  Error: ${message}`);
}

function collectCssFiles(dir) {
	const results = [];
	const entries = fs.readdirSync(dir, { withFileTypes: true });

	for (const entry of entries) {
		if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") {
			continue;
		}

		const fullPath = path.join(dir, entry.name);

		if (entry.isDirectory()) {
			results.push(...collectCssFiles(fullPath));
			continue;
		}

		if (entry.isFile() && entry.name.endsWith(".css")) {
			results.push(fullPath);
		}
	}

	return results;
}

function extractSelectorBlocks(css) {
	const results = [];
	const regex = /([^{}]+)\{/g;
	let match;

	while ((match = regex.exec(css)) !== null) {
		const selector = match[1]?.trim();

		if (
			!selector ||
			selector.startsWith("@") ||
			selector.includes("from") ||
			selector.includes("to") ||
			/^\d+%/.test(selector)
		) {
			continue;
		}

		results.push({ selector });
	}

	return results;
}

function splitSelectors(selectorGroup) {
	return selectorGroup
		.split(",")
		.map((selector) => selector.trim())
		.filter(Boolean);
}
