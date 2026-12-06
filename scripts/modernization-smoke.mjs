import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const checks = [
	"admin-regions",
	"occupation-regions",
	"native-camera",
	"native-reference",
	"presentation-runtime",
	"editor-loaders",
	"editor-startup",
	"conflict-reset",
	"geography-demand",
	"scenario-codec",
	"scenario-territory",
	"ukraine-scenario",
	"modern-2026",
	"scenario-menu",
	"saved-territory",
	"peace-deal",
	"peace-conference",
	"geopolitics",
	"timelapse",
	"chronicle",
	"flashpoints",
	"army-formation",
	"formation-strength",
	"real-force-personnel",
	"worker-asset-security",
	"simulation-client",
	"simulation-engine",
	"simulation-worker",
	"simulation-speed",
	"speed-selector",
	"main-menu",
	"war-desk",
	"ui-modules",
	"ffa-setup",
	"geo-cache",
	"geo-raster",
	"load-asset-manifest",
	"performance-profiler",
	"setup-simplification",
	"surrender",
	"ui-modernization",
	"flags",
	"format-and-grammar",
	"hud-chrome",
	"map-labels-and-units",
	"live-world",
];
// Smokes run elsewhere: this runner, module-graph (below, needs a flag) and
// build-output (needs dist/, run by `npm run check` after the build).
const runSeparately = new Set([
	"modernization",
	"module-graph",
	"build-output",
]);
const unlisted = readdirSync(new URL(".", import.meta.url))
	.filter((file) => file.endsWith("-smoke.mjs"))
	.map((file) => file.slice(0, -"-smoke.mjs".length))
	.filter((name) => !checks.includes(name) && !runSeparately.has(name));
if (unlisted.length) {
	console.error(`Smoke scripts missing from the suite: ${unlisted.join(", ")}`);
	process.exit(1);
}
// Keep the focused integration suite explicit. No browser or game entry is evaluated.
for (const name of checks) {
	const result = spawnSync(process.execPath, [`scripts/${name}-smoke.mjs`], {
		stdio: "inherit",
		timeout: 120000,
	});
	if (result.status !== 0) {
		console.error(`${name} failed`, result.error ?? "");
		process.exit(result.status ?? 1);
	}
}
const graph = spawnSync(
	process.execPath,
	["--experimental-vm-modules", "scripts/module-graph-smoke.mjs"],
	{ stdio: "inherit", timeout: 30000 },
);
if (graph.status !== 0) process.exit(graph.status ?? 1);
