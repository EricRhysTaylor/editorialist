// Run with node scripts/build-community-test.mjs from this checkout. Pair only
// with Radial Timeline — COMMUNITY TEST in a disposable Obsidian Test vault.
// Keep Editorialist's own ID for Studio's inbound lookup. Never install here.
import { build } from "esbuild";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const testId = "radial-timeline-community-test";
const bundle = await build({
	absWorkingDir: root,
	entryPoints: ["src/main.ts"],
	bundle: true,
	write: false,
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
	platform: "node",
	format: "cjs",
	target: "es2018",
	plugins: [{
		name: "community-test-only",
		setup(builder) {
			builder.onLoad({ filter: /\.ts$/ }, ({ path }) => {
				// Keep registry mode strings and view types intact. Redirect only
				// plugin discovery, the install link and the vault settings path.
				const contents = readFileSync(path, "utf8")
					.replaceAll('["radial-timeline"]', '["' + testId + '"]')
					.replaceAll('("radial-timeline")', '("' + testId + '")')
					.replaceAll('manifest.id === "radial-timeline"', 'manifest.id === "' + testId + '"')
					.replaceAll('RADIAL_TIMELINE_PLUGIN_ID = "radial-timeline"', 'RADIAL_TIMELINE_PLUGIN_ID = "' + testId + '"')
					.replaceAll("/plugins/radial-timeline/", "/plugins/" + testId + "/")
					.replaceAll("show-plugin?id=radial-timeline", "show-plugin?id=" + testId);
				return { contents, loader: "ts" };
			});
		},
	}],
});
const js = bundle.outputFiles[0].text;
const lookups = js.replaceAll('mode: "radial-timeline"', "");
if (/["']radial-timeline["']|\/plugins\/radial-timeline\//.test(lookups)
	|| !js.includes(testId) || !js.includes("studioThreadsV1") || !js.includes("/plugins/" + testId + "/data.json")) {
	throw new Error("Unexpected Timeline lookups. Inspect the TEST build before use.");
}
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
manifest.name = "Editorialist — COMMUNITY TEST";
manifest.description = "Fictional data only. Use with the isolated Community TEST plugin.";
const output = mkdtempSync(join(tmpdir(), "editorialist-community-test-"));
writeFileSync(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(join(output, "main.js"), js);
copyFileSync(join(root, "styles.css"), join(output, "styles.css"));
console.log("Staged only in", output);
