import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = import.meta.dirname;
let outputDirectory = resolve(root, "dist");
function paths(directory: string, prefix = ""): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? paths(resolve(directory, entry.name), `${prefix}${entry.name}/`)
			: [`${prefix}${entry.name}`],
	);
}
export default defineConfig({
	base: "./",
	publicDir: false,
	worker: { format: "es" },
	build: {
		target: "es2022",
		outDir: "dist",
		emptyOutDir: true,
		assetsInlineLimit: 0,
		manifest: true,
	},
	plugins: [
		{
			name: "modern-wars-static-assets",
			configResolved(config) {
				outputDirectory = resolve(config.root, config.build.outDir);
			},
			closeBundle() {
				const out = outputDirectory;
				mkdirSync(out, { recursive: true });
				cpSync(resolve(root, "assets"), resolve(out, "assets"), {
					recursive: true,
				});
				const files = paths(out).filter(
					(path) =>
						/\.(?:js|css|wasm)$/.test(path) ||
						// Fonts the bundled CSS points at (hashed, at the assets root).
						/^assets\/[^/]+\.woff2$/.test(path) ||
						// Front-page news paintings, loaded by URL from src/newspaper.js.
						/^assets\/ui\/news\/[^/]+\.webp$/.test(path) ||
						/^assets\/(?:coast-110m\.bin-|rivers-50m\.bin-|title-map-|2022-|title-bg-|loading-bg-|scenario-|crest-emblem-|tension-globe-|eastern-front-2026-|indo-pacific-2026-|korean-peninsula-2026-|bloc-war-2026-|brass-frame-corner-|panel-metal-tile-|parchment-dark-tile-)/.test(
							path,
						),
				);
				const shell = [
					"index.html",
					...files,
					"assets/atlas/coast-110m.bin.gz",
				];
				let worker = readFileSync(
					resolve(root, "workers/service-worker.js"),
					"utf8",
				);
				worker = worker.replace(
					/const APP_SHELL_PATHS\s*=\s*\[[\s\S]*?\];/,
					`const APP_SHELL_PATHS = ${JSON.stringify(shell, null, 2)};`,
				);
				writeFileSync(resolve(out, "service-worker.js"), worker);
				writeFileSync(
					resolve(out, "offline-manifest.json"),
					JSON.stringify(shell, null, 2),
				);
				for (const entry of shell)
					if (!existsSync(resolve(out, entry)))
						throw new Error(`Missing offline asset ${entry}`);
				// Worker imports are bundled separately by Vite; never cache source-only URLs.
				if (!existsSync(resolve(out, "index.html")))
					throw new Error("Missing build entry");
			},
		},
	],
});
