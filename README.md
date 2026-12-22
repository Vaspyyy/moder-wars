# Modern Wars

A browser-based grand strategy war simulation played on a real-world map. Choose countries or alliances, start a conflict, and follow the frontlines, manpower, casualties, and original territory retained.

## Status

**Version 1.0.** The AI-only war observatory: a Rust/WebAssembly simulation, world reactions and peace conferences, war replays and a campaign chronicle. Balance is still being tuned, so expect rough edges.

## Running

Open https://vaspyyy.github.io/moder-wars/ in a browser.

The game opens directly at the main menu with default or remembered preferences. Fullscreen is available only through an explicit menu action.

For local development, use Node 24 or newer:

```sh
npm ci --ignore-scripts
npm run dev
```

`npm run check` runs TypeScript checks (strict for the engine modules, `checkJs` for the JavaScript), Biome, the Node smoke suite, a production build, and offline asset checks. `npm run build` outputs the static site to `dist/`; `npm run preview` serves that output.

## Current Era

The scenario menu exposes two scenarios:

- **Modern World 2026** - political geography from a pinned Overture Maps release, with regions; no live frontlines
- **Ukraine 2023 · Eurasia** - approximate control on 2023-01-01 with fictional armies

## What You Can Do

- **Play** opens Flashpoints. Switch to **Custom scenarios** to start a world without a preset war. **Review forces** opens the selected flashpoint beside the map. Select a side and click countries to change the lineup. AI posture stays visible and **Advanced Setup** holds rules, manpower and date settings.
- **War Overview** shows manpower, casualties, and the percentage of original territory retained for each side and its countries. Country manpower shows deployed personnel; side manpower includes pooled reserves. Country rows are indented beneath their side totals.
- **World tension** (in the top bar) rises with conquests, fallen capitals and big encirclements. Past 40% a neutral great power sends lend-lease to the losing side, past 55% the aggressor's neighbours sign defensive pacts, and past 72% one of them may declare war and join in. **Settings → Gameplay → Disable World Reactions** turns the reactions off.
- **Front-page news:** fallen capitals, capitulations, interventions and peace treaties appear as painted front pages; smaller events arrive as telegraph wires. **Pause on Major Headlines** pauses the war on each front page.
- **Peace conferences** end wars with annexations of small nations, puppet states, capped border cessions, recovered lands, liberated buffer states and demilitarized zones (pale hatching on the map) instead of one winner taking everything. A DMZ ends when its parties fight again.
- **Replay war:** every war is recorded. After it ends, **Replay war** (top bar) plays it back on the map with speed controls, a scrubber, a ticking calendar, territory and casualty graphs, and **Export video** (WebM).
- **Campaign Chronicle** (*Command → Chronicle*) keeps every finished war of the scenario with its treaty, losses, headlines and biggest encirclement, plus a chart of the great powers' share of the world's land.
- **Flashpoints** include Eastern Front, Indo-Pacific, Korean Peninsula and Bloc War. After **Start War**, the Following panel tracks the selected conflict. Use **View front** to center the map or **World Affairs** to follow another war, inspect crises and change peace settings.
- **EDITOR** redraws borders, creates countries, manages cities, and saves or loads scenarios.
- **SETTINGS** groups preferences into Gameplay, Display, Audio, Interface, and Advanced. Benchmark and performance tuning live under Advanced.
- Expand a country with its chevron to see its troop estimate and configure buffs, allies, role and doctrine.
- The toolbar offers 1×, 2×, 3×, 5× and 10× playback. Pausing retains the selected speed. **Command** includes restart, sandbox, sound, help, fullscreen and navigation. **Layers** groups flag, alliance, weather and day/night controls.
- **God Mode** and editor tools can stage custom wars, alter borders, and test scenarios.
- Major rivers and mountain ranges act as defensive lines: formations holding them on friendly ground take less damage, and crossing a river into enemy land is slow. A country whose capital falls suffers a short morale shock on top of the lasting penalty.
- Outnumbered fronts fall back to the nearest river or mountain line behind them, and so does every front for a few seconds after a capital falls. Attackers route around enemy-held rivers and prefer pincers over frontal attacks into dug-in lines.
- Sealed encirclement pockets are shaded with a pulsing red hatch while **Show Battle Visuals** is on. Formations in a sealed pocket take mounting attrition and surrender after about five seconds at 1x; they try to break out toward friendly land while nearby formations attack the ring from outside. **Settings → Visuals → Fade Captured Land** tints newly captured cells with their previous side's colour as they change hands.

## Map Appearance

The default **Atlas (Menu Style)** view uses a blue ocean, restrained country colors, geographic coastlines, coastal shading, fine territory contours, and smaller labels. Capitals remain visible at world scale; other cities appear as you zoom in, with active theater cities retained. Country and city labels avoid overlapping their peers.

Atlas is the only visual style. Custom terrain, resized worlds, and editing use contours from the live grid so painted land is preserved. Ownership, occupation, and hit testing continue to use the simulation grid. The native camera handles dragging and zoom; the WebGL2 map renderer draws countries, borders and units, with cached Canvas overlays for labels and flags.

Coastlines follow the selected 110m, 50m or 10m geography resolution. The small 110m asset is included in the offline shell; higher-resolution coastlines download on demand and enter the runtime cache. If geography cannot load, Atlas uses its grid coastline fallback.

During a war, soldier totals appear separately for each home country on each disconnected front. The numbers curve along the front on the troops' side, with a national flag and space between coalition members. Totals use surviving deployed land personnel across the whole front, so panning does not change them. Formations are counted once against their nearest front within six latitude-equivalent degrees; distant reserves and overseas garrisons receive local labels, with water gaps keeping islands separate.

## Custom Scenarios

Modern Wars can save and load custom scenario files and countries locally. The game has no online features: country flags ship with the game, and images, flags and soundtracks you pick stay on your device.

## Controls

- Click-and-drag to pan. Wheel and trackpad zoom ease continuously toward the cursor; reversing the wheel immediately reverses the camera.
- Click a country to inspect it and assign it during setup
- During a war, hover near a front to see both sides' troops on that stretch and which side is advancing
- Space pauses/resumes during a war; + / − changes the speed level. The speed selector also supports native radio-button arrow-key navigation.

Speeds are target multipliers: large wars may reach the CPU's simulation limit before 5× or 10×. Lowering speed immediately clears accumulated catch-up time. Live clocks keep at most 60 pending ticks, so a slow period cannot leave minutes of time queued. Each completed tick still performs the full simulation; the calendar advances only for completed ticks.

## Development Notes

- Install the locked npm dependencies and use Vite for local development.
- Deploy the production output from `dist/` through the GitHub Actions Pages workflow.
- The service worker caches aggressively. After source changes, hard-refresh the browser or bump `CACHE_VERSION`.
- The game version appears in `index.html`, `workers/service-worker.js`, `package.json` and `package-lock.json`; keep them in sync.
- Atlas coast assets contain compressed packed coordinates derived from the bundled Natural Earth data. Regenerate one with `node scripts/prepare-atlas-coast.mjs 110m` (or `50m` / `10m`). The title backdrop comes from `node scripts/build-title-backdrop.mjs`.

## Tech

- **Simulation:** a Rust crate in `web-sim/` compiled to `assets/wasm/mw_web_sim.wasm` (`npm run build:wasm`, then commit the `.wasm`). It owns the grid, units, combat, supply and encirclement, the army AI (flow fields on a 4x coarse grid), the war economy and doctrines. It runs in a resident module worker (`workers/war-simulation-worker.js`) through `src/wasm-sim-adapter.ts`, on a fixed logical clock independent of rendering. `cargo test` in `web-sim/` runs its unit tests.
- **Transport:** the worker sends binary frames (dirty ownership pairs, packed units, side and country stats, events); `src/simulation-client.js` applies them to the main-thread mirrors. A neutral country joining mid-war (`joinWar`) and lend-lease aid are worker commands.
- **Rendering:** `src/webgl-map-renderer.ts` draws the map, borders, occupation hatching, demilitarized zones, units and battle markers in WebGL2, with Canvas overlays for labels and flags.
- **Geopolitics and news:** `src/geopolitics.js` (world tension, lend-lease, pacts, interventions), `src/newspaper.js` (front pages and telegraph wires) and `src/peace-conference.js` (war settlements) are DOM-free modules wired up in `src/main.js`.
- **Replay and chronicle:** `src/timelapse.js` records each war as compact ownership deltas and `src/timelapse-theater.js` plays it back through the map renderer; `src/chronicle.js` stores finished wars in `localStorage` and `src/chronicle-view.js` shows them; `src/bookmarks.js` holds the flashpoints.
- **Data:** compiled scenarios use MWSC v3; the v2 decoder and JSON import/export remain supported. Raw reference geography is loaded only when an editing tool needs it.

## Offline Verification

Run `npm run check` for TypeScript, Biome, the Node smoke suite, a production build and the build-output checks. Individual checks use `node scripts/<name>-smoke.mjs`; the module-graph check requires `node --experimental-vm-modules scripts/module-graph-smoke.mjs`. The worker and client smokes drive the real WASM engine in Node. None of these launch a browser, so they do not verify rendering or frame rate.

## Benchmark

```sh
node scripts/bench-wasm-sim.mjs
```

Runs the WASM simulation headless on the compiled Modern World 2026 geography (large two-country war and an FFA) and prints the time per tick. `--timelapse` also records ten simulated minutes of the large war and prints the timelapse memory. Keep the machine otherwise idle for timing runs.
