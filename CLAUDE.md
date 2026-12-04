# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Modern Wars is a browser grand-strategy war simulator on a real-world map. It builds with Vite. The simulation is a Rust crate (`web-sim/`) compiled to WebAssembly; menus and most browser modules are JavaScript ES modules; the camera, projection, WebGL2 renderer, sound engine and WASM adapter (`src/*.ts`) are strict TypeScript. JSZip is an npm dependency bundled by Vite, so serving the source directory directly does not work.

## Commands

```sh
npm ci --ignore-scripts                 # install locked dependencies (Node 24+; CI uses Node 26)
npm run dev                             # Vite dev server
npm run check                           # what CI runs: tsc, Biome, the smoke suite, build, build-output check
npm run build && npm run preview        # build the static site into dist/ and serve it
npm run lint                            # Biome; it only checks the paths listed in biome.json
node scripts/<name>-smoke.mjs           # run one smoke check, e.g. node scripts/simulation-core-smoke.mjs
node --experimental-vm-modules scripts/module-graph-smoke.mjs   # module graph + offline shell check
cd web-sim && cargo test                # Rust simulation tests (CI also runs clippy -D warnings)
npm run build:wasm                      # rebuild assets/wasm/mw_web_sim.wasm after changing web-sim/ (commit it)
node scripts/bench-wasm-sim.mjs         # headless WASM simulation benchmark on the Modern World 2026 map
```

There is no test runner. "Tests" are the standalone `scripts/*-smoke.mjs` files, each a Node script that exits non-zero on failure. They exercise real simulation code (worker/core/client checks use Node worker threads) but never launch a browser, so they do not verify rendering or frame rate. `npm run smoke` runs every smoke script through `scripts/modernization-smoke.mjs`, which fails if a new `*-smoke.mjs` file is not listed there. Run the smoke scripts that cover the modules you change.

Asset maintenance scripts (only run after changing their source data): `scripts/prepare-atlas-coast.mjs 110m|50m|10m`, `scripts/build-title-backdrop.mjs`, `scripts/build-scenario-binaries.mjs`, `scripts/build-geo-rasters.mjs`, `scripts/build-flags.mjs`. The Modern World 2026 and Ukraine 2023 packages come from `scripts/build-modern-2026-scenario.mjs` and `scripts/build-ukraine-scenario.mjs` (both called by `build-scenario-binaries.mjs`), and the admin-1 overlay from `scripts/prepare-admin-regions.mjs`. These rebuilds need several GB of memory. `modern-2026-smoke.mjs` and `ukraine-scenario-smoke.mjs` check the committed packages by default and only verify that they reproduce from source with `MW_HEAVY_SMOKES=1`. `geo-raster-smoke.mjs` likewise re-rasterizes only the 110m countries by default and adds 50m and 10m with `MW_HEAVY_SMOKES=1`; CI runs that heavy mode in `geo-raster-parity.yml` only when the rasterizer, the country sources or the derived rasters change.

## Native rewrite

The web game shipped 1.0 (2026-12-04) on the Rust/WASM simulation; the native rewrite may lag behind it. `native/` holds the native PC rewrite: `native/sim` (pure Rust simulation, `cargo test`), `native/godot` (thin godot-rust bridge) and `native/game` (Godot 4.8 project, run with `godot-beta`). Read `native/README.md`, `native/docs/plan.md` and `native/docs/design.md` before working there. The old JavaScript simulation (removed from the web build; still in git history at `a2e5066`, described in `docs/army-ai.md`) is the reference, not the spec: port behavior test-first, never its structure or its smoke tests. `native/fixtures/golden/` comes from `node scripts/export-native-golden.mjs`; rerun it when the scenario packages or the decoder change (CI checks it with `--check`).

## Release and caching rules

- The game version lives in places that must match: `<title>` in `index.html`, `CACHE_VERSION` in `workers/service-worker.js`, and `version` in `package.json` and `package-lock.json`. Bump them together, once per PR, only when the PR changes the deployed web build (not for `native/`, docs, `scripts/` or CI).
- Pushes to main are checked and `dist/` is deployed to GitHub Pages by `.github/workflows/check-and-pages.yml`.
- Every module in `src/` (and other shell files) must be listed in `APP_SHELL_PATHS` in `workers/service-worker.js`. `module-graph-smoke.mjs` parses that list and fails if a reachable module is missing, so add new files there. The build rewrites the list with the emitted files.
- The root `service-worker.js` only `importScripts` the real implementation in `workers/` so it can control the whole site scope. The service worker caches aggressively; hard-refresh after source changes.
- Commit messages use conventional prefixes (`feat:`, `fix:`, `perf:`).

## Architecture

**Entry.** `index.html` loads `src/entry.js`, which imports `src/bootstrap.js` (error overlay, service worker registration) and then `src/main.js`, a large (~7k lines) module that owns UI wiring and live game state. Systems receive state through `createLiveContext` (`src/runtime-context.js`), which builds getter/setter live bindings, so they don't import `main.js`. Only `renderer.js`, `editor.js` and `engine.js` still import from `main.js` directly.

**Simulation ownership.** The simulation is the Rust crate `web-sim/` (`world.rs` grid, combat, supply, encirclement, war economy, doctrines, capitulation and treaties; `ai.rs` coarse flow fields and supply pockets; `units.rs` unit storage). It is built to `assets/wasm/mw_web_sim.wasm` and runs in a resident module worker (`workers/war-simulation-worker.js`) through `src/wasm-sim-adapter.ts`, on a fixed logical clock (`simulation-clock.js`) independent of rendering. Live clocks cap pending catch-up ticks at 60. The JavaScript army AI and tick modules were removed in this overhaul; `docs/army-ai.md` describes them as reference for the native port.
- `src/simulation-client.js` is the main-thread side. It builds the WASM init payload from the main-thread maps at war start, applies binary frames (dirty ownership pairs, packed units, side and country stats, events) to the mirrors, and sends commands (`APPLY_TREATY`, `LEND_LEASE`, `JOIN_WAR`, bombs). Editing needs an acknowledged handoff (`edit`). Bump `WASM_PROTOCOL_VERSION` when the wire format changes.
- Between wars the main-thread maps (`worldControlMap`, `deJureMap`, `landMask`) are the truth; each war re-initializes the WASM world from them.

**Presentation.** `presentation-runtime.js` paints snapshots at up to 30 Hz. `renderer.js` orchestrates rendering: `webgl-map-renderer.ts` draws the map, borders, occupation hatching, DMZ hatching, units and battle markers in WebGL2, under cached `render-*.js` Canvas overlays (labels, flags, admin regions). There is no Leaflet: `map-camera.ts` and `map-projection.ts` own the bounded Mercator camera, `camera-input.ts` owns drag, wheel, touch and keyboard input, and `map-runtime.ts` wires them together.

**Geopolitics, news and peace.** `geopolitics.js` keeps world tension and makes neutral nations react (lend-lease, defensive pacts, interventions through `simulationClient.joinWar`). `newspaper.js` shows painted front pages (`assets/ui/news/`) and telegraph wires. `peace-conference.js` turns a war's end into a settlement (annexation, puppets, capped cessions, liberated buffer states, DMZs); `simulation-client.js` runs it in `commitTreatyBorders`. All three are DOM-free and wired up in `main.js`. The roadmap is `docs/aaa-roadmap.md`.

**Replay, chronicle and flashpoints.** `timelapse.js` records each war from `simulationClient`'s `onFrame` as run-length encoded pre-war maps plus net ownership deltas (bounded budget), finished on the `prepareWarEnd` event before the treaty rewrites the map; `timelapse-theater.js` replays it through `renderer.js` `setReplayView`/`applyReplayPairs`. `chronicle.js` keeps finished wars in `localStorage` (`chronicle-view.js` draws them); `bookmarks.js` lists the flashpoints (countries by `iso2`).

**Data.** Scenarios are compiled to MWSC v3 binaries (`assets/maps/compiled/*.mwsc.gz`) by `scenario-codec.js`. The v2 decoder and JSON import/export are still supported. Decoding runs in `workers/scenario-worker.js`. Geography is Natural Earth GeoJSON at 110m/50m/10m with derived rasters (`assets/geodata/derived/*.mwr`) and packed coastlines (`assets/atlas/`). Raw reference geography is loaded only when an editing tool needs it. Influence grids use lazy Float32 pages (`influence-grid.js`). Starting army size uses dated World Bank active-personnel observations (`country-force-profiles.js`, generated `country-force-data.js`, sources in `assets/data/forces/README.md`); population still sets the reserve pool.
- Regional theaters (`scenario-theater.js`) keep global cell coordinates but mask excluded countries, land and cities and constrain the camera; theater metadata survives export, load and restart. Masking does not shrink the grids.
- Sovereignty (`deJureMap`, `sovereigntyOverrides` in `scenario-territory.js`) is separate from military control (`worldControlMap`). Keep `sovereigntyOverrides` and `historicalSource` through load, export and restart, and update the scenario context through `setCurrentScenarioContext`.
- `occupation-regions.js` and `render-occupation.js` outline and hatch occupied territory within `historicalSource.territoryOwnerIds`. `admin-regions.js` and `render-admin-regions.js` lazily load Natural Earth admin-1 borders (`assets/geodata/admin1/`) as a reference overlay on Earth maps, not as simulation provinces.
- Source data, licenses and required attributions are in `assets/scenarios/*/README.md`, `assets/geodata/admin1/README.md` and `docs/GEOGRAPHIC-DATA.md`. The DeepState and OpenStreetMap/Overture credits shown under the scenario cards are license requirements: keep them visible.

**Other subsystems.** Editor (`editor*.js`), i18n (`i18n.js`, `translations.js`), preferences/settings, and in-game performance profiling (`performance-*.js`).

## Known state and performance

- The scenario menu exposes Modern World 2026 (political geography from a pinned Overture release, no live frontlines; also the Modern Day card in the Choose Era menu) and Ukraine 2023 · Eurasia (approximate 2023-01-01 control, fictional armies). Both were ported from the Bald1nh0/moder-wars fork. The compiled 2022 Modern Day package remains for the benchmark and country import, but is not offered in the menus. Its source JSON is the build input for the 2026, Ukraine and title-backdrop builds and lives gzipped in `source-data/` (read it with `scripts/source-data.mjs`); it is not under `assets/`, so it never deploys. The old WW1/WW2 eras were removed.
- The game has no online features. Player-chosen images load as data URLs and the custom soundtrack is kept in Cache Storage (`src/local-files.js`). Do not add network backends.
- Flags are bundled in `assets/flags/` (rebuild with `scripts/build-flags.mjs`); `src/flags.js` maps flagcdn.com and old WebSim blob links in loaded data to the local files. Use `localFlagUrl(code)` for new flag lookups instead of remote URLs.
- Performance: the WASM simulation runs the large benchmark war (about 2,800 units on a 2400x1200 grid) at roughly 1.3 ms per tick; see `docs/web-performance-overhaul.md`. Measure with `scripts/bench-wasm-sim.mjs` before and after simulation changes.
