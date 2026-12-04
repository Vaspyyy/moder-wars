# Web Version Aggressive Performance Overhaul (Path B: Rust/WASM + WebGL2)

**Branch:** `t3/aggressive-performance-overhaul`  
**Baseline Commit:** `a2e5066`  
**Date:** 2026-12-04  
**Goal:** Eliminate simulation, transport, and rendering lag in the browser build by replacing the multi-layered legacy JS simulation and 7-canvas/PixiJS renderer with a **Rust → WebAssembly simulation core**, a **zero-copy binary worker protocol**, and a **single-shader WebGL2 map + instanced sprite renderer**.

---

## 1. Baseline Measurements (Before Overhaul)

Measured via `node scripts/profile-performance.mjs --case large --repeat 1 --warmup 100 --ticks 300 --phases --heap` on AMD Ryzen 7 5800X (Node v26.14.0):

- **Workload:** `large` — Russia vs People's Republic of China, `2400 × 1200` grid (`2.88M` cells; live web default `GRID_RES = 0.1` is `3600 × 1800` = **`6.48M` cells**, 2.25× larger), ~2,816 active armies.
- **Tick timing (60 Hz target budget = `16.67 ms`):**
  - Mean: **`109.02 ms`** (~6.5× slower than 1× real-time)
  - Median: **`81.19 ms`**
  - P95: **`249.68 ms`**
  - P99: **`320.35 ms`**
  - Worst tick: **`443.12 ms`**
  - Budget misses: **`300 / 300`** ticks
- **Memory & GC:**
  - Heap: `152.8 MiB`, ArrayBuffers: `162.4 MiB`, RSS peak: `606.4 MiB`
  - GC: **215 collections / `1,843 ms`** (5.85% of total CPU)
  - Sampled short-lived allocations over 300 ticks (**> 4.5 GiB**, ~15 MiB/tick):
    - `1,382 MiB` — `updateFormation` (`src/ground-unit.js:123`)
    - `911 MiB` — generator/iterator `.next()` (proposal pipeline)
    - `508 MiB` — `sideSummary.units.filter(...)` inside reserve loop (`src/ai-runtime.js:1296`)
    - `485 MiB` — `direction` (`src/army-navigation.js:257`)
    - `404 MiB` — `Map.set` / `Set.add`
    - `270 MiB` — `forEachUnorderedNeighborPair` (`src/tactical-grid.js:448`)
    - `270 MiB` — `allocateArmyCoverage` (`src/army-command.js:221`)
    - `247 MiB` — `performSimulationTick` (`src/simulation-tick.js:11`)
- **CPU Hotspots (Self / Inclusive):**
  - `updateFormation` (`src/ground-unit.js:123`): **18.3% self / 35.1% inclusive**
  - `updateOperationalAiTaskForces` (`src/ai-runtime.js:1033`): **4.1% self / 24.5% inclusive**
  - `army-navigation` (`beginTick` + `direction` + `executeArmyOrder`): **~16–20% combined**
  - `performSimulationTick` (`src/simulation-tick.js:11`): **6.3% self**
  - `(garbage collector)`: **5.8% self**
  - `forEachUnorderedNeighborPair` (`src/tactical-grid.js:448`): **4.0% self**
  - `territory-ledger` (`processCell` + `step` + `increment`): **~4.5% self**
  - `findEncirclementPockets` (`src/encirclement-pockets.js:10`): **1.3% self**
  - Synchronous `dispatchFrontlineWork` (`src/simulation-core.js:286`): drives the **300–443 ms** spike ticks
- **Worker → Main Thread Transport (per snapshot, before any rendering):**
  - Packing: **`10.64 ms`**
  - `postMessage`: **`1.72 ms`**
  - Delivery / structured clone: **`6.10 ms`**
  - Main-thread mirror apply: **`6.60 ms`**
  - **Total: `~25.06 ms` per snapshot** (exceeds a 60 FPS frame budget on its own).
- **Startup (`large`):**
  - Inflate `4 ms`, decode `524 ms`, deploy `253 ms`, core init `271 ms`.

---

## 2. Root Causes (Why the Current Web Build Lags)

### A. Rendering Stack (Main-Thread Bottleneck)
1. **7 full-viewport DOM surfaces** with overscan padding (`5` Canvas2D surfaces in `src/renderer.js:427` + `2` separate PixiJS `WebGLRenderer` contexts in `src/atlas-gpu.ts:109`).
2. **CPU marching-squares + Pixi earcut triangulation on every frontline change:** Dirty 32×32 chunks run categorical marching-squares (`atlasQuad` in `src/render-political-cache.js:495`), build JS polygon arrays, project them (`src/atlas-scene.ts:20`), and rebuild Pixi `Graphics` meshes on CPU.
3. **Full-viewport CPU coastline mask rasterization on every camera move:** `src/atlas-gpu.ts:387` rasterizes the world `Path2D` onto an offscreen 2D canvas (`maskCanvas`) and re-uploads a multi-megapixel RGBA texture to WebGL whenever viewport/zoom changes.
4. **Heavy Canvas2D passes still run every painted frame:** All country borders & frontlines (`drawPoliticalBorders`), ocean, paper texture, admin regions, occupation hatching, cities, ships, battle icons, unit badges (`ctx.measureText` + `ctx.save/restore` per unit in `src/render-units.js:750-828`), and per-character curved Bezier labels (`src/renderer.js:1821`).
5. **Periodic full-world connected-components flood-fill on main thread:** `render-regions.js` (`getWorld`) scans the world every 1.5s during war (`src/render-terrain.js:52-74`) solely to position country labels.
6. **Hardcoded 30 Hz presentation ceiling:** `src/presentation-runtime.js:3` and `workers/war-simulation-worker.js:37` cap presentation at 30 Hz.

### B. Worker Protocol Bottleneck
1. `snapshotKeys` (`src/simulation-protocol.js:691`) recursively deep-compares and deep-clones **40+ JS object graphs** (AI plans, debug plans, task forces, frontline polylines, territory ledgers, casualty maps) every snapshot.
2. `createControlDeltaTracker` diffs and copies **6 separate full-world grids** (`worldControlMap`, `dominantSideMap`, `occupationMap`, `primaryOccupierMap`, `landMask`, `provinceMap`) tile by tile, and the main thread scans them again in `applyControlDeltas`.
3. `packPresentationUnits` / `unpackPresentationUnits` allocates 128 bytes/unit (`Float64Array`), unpacks into 2,800 JS objects (calling `delete unit[key]` on `NaN`s, deoptimizing hidden classes), and `createUnitSpatialMirror` (`src/presentation-runtime.js:39`) re-indexes them into two main-thread spatial hashes.
4. `syncControls()` (`src/simulation-client.js:409`) runs `JSON.stringify(control)` on **every animation frame** and every DOM `click`/`input`/`change`.

### C. Simulation & AI Bottleneck
1. **60 Hz tick rate** for a grand-strategy map where units move `0.003°`/tick.
2. **4 redundant spatial structures rebuilt per tick:** `unitSpatialHash`, `unitHashBySide`, `_tacticalGrid` (nested `Map<string, Map<number, Cell>>`), and `army-navigation`'s `costs` map.
3. **3 overlapping AI generations running simultaneously:**
   - Gen 1: `frontlineDirLat/Lng` (full-world 2.88M–6.48M cell BFS run synchronously in `simulation-core.js:286`), `frontSlot`, `sideCentroids`, `repulsionVector`, `isTooNearBorder` 8-sample gradient.
   - Gen 2: Legacy `_warPlan`, `_navalPlan`, `_navalSupplyPlan`, `_transportPlan`, `_coastalDefensePlan`, `_neutralGarrisonPlan`, `ai-proposals.js` 70k-node BFS.
   - Gen 3: `ai-runtime.js`, `ai-task-forces.js`, `army-command.js`, `army-navigation.js` (up to 64 JS `Map`/`Set` reverse-Dijkstra fields of 70k nodes each), `army-encirclement.js`.
4. **Continuous Float32 influence diffusion + 1,125-line `territory-ledger.js`:** 10+ full-world arrays (`6.48M` cells at `0.1°`), paged Float32 reads/writes, 3×3 blur queue, random 5,000-cell smoothers, and dirty-tile census rescanning.
5. **Massive per-unit JS object churn & `Math.random()` float IDs:** `String(unit.id)` everywhere, 60-key `executeGroundTarget({...})` object per unit per tick, `units.splice(i, 1)` on deaths, and `spawnSingleUnit` scanning up to 500k cells on fallback.
6. **Uncropped regional theaters:** Regional maps (e.g., Ukraine 2023) keep the full global grid dimensions.

---

## 3. Target Architecture (Path B: Rust/WASM Sim + Single-Shader WebGL2 Renderer)

### 3.1 Toolchain & Build Strategy
- Local toolchain already verified: **`rustc 1.100.1` + `cargo` + `wasm32-unknown-unknown` target installed**.
- **Zero `wasm-pack` / `wasm-bindgen` dependency:** Build a pure `cdylib` Rust crate (`web-sim/` or `wasm/sim/` in the workspace) exporting a minimal C-ABI (`#[unsafe(no_mangle)] pub extern "C" fn ...`) and direct WASM linear memory (`memory.buffer`).
  - Compiles with `cargo build --target wasm32-unknown-unknown --release` (with `opt-level = 3`, `lto = true`, `codegen-units = 1`, `panic = "abort"`).
  - Emits a single small `.wasm` file (~80–200 KB gzipped) loaded directly by `WebAssembly.instantiateStreaming` in the simulation Web Worker (and `WebAssembly.instantiate` in Node for CLI profiling/tests).
  - CI only needs `rustup target add wasm32-unknown-unknown` (fast, zero external JS bindgen version skew).
  - Vite bundles/copies the `.wasm` asset and adds it to `APP_SHELL_PATHS` in `service-worker.js`.

### 3.2 Rust/WASM Simulation Engine (`mw-web-sim`)

A clean, deterministic, zero-GC, data-oriented simulation in Rust compiled to WASM:

1. **Grid Representation (Compact + Cropped to Theater):**
   - Crop active grid to theater bounding box (e.g., Ukraine 2023 shrinks from `6.48M` cells to ~`400k` cells; global 2026 stays `3600×1800` or optional `2400×1200`).
   - Core arrays (contiguous in WASM linear memory):
     - `owner: Vec<u16>` — current political/military controller (`0` = water/unclaimed; occupies only 2 bytes/cell)
     - `de_jure: Vec<u16>` — original sovereign owner (2 bytes/cell, for liberation/peace/occupation overlay)
     - `flags: Vec<u8>` — bitfield: bit 0 = land, bit 1 = warzone, bit 2 = river, bits 3..7 = mountain intensity (0..31) (1 byte/cell!)
     - `side_of_country: [i8; MAX_COUNTRIES]` — O(1) lookup (replaces `dominantSideMap` + `countryToSideMap` Map!)
   - **Total grid footprint:** 5 bytes/cell (`~32 MB` for full `3600×1800` world vs `~160+ MB` of JS typed arrays + sparse pages).
   - **Discrete Control (Replaces Float32 Influence Diffusion):**
     - No `sideInfluenceMaps`, no `occupationMap`, no 3×3 blur queue, no random 5,000-cell smoothers.
     - Uncontested divisions within capture radius flip enemy cells directly (with optional lightweight 1-byte `capture_progress` or hysteresis counter only for contested cells if desired for smooth frontline feel).
   - **O(1) Incremental Territory & City Ledger (Replaces `territory-ledger.js`):**
     - Every cell flip `set_owner(cell, new_owner)` updates `country_cells[old] -= 1; country_cells[new] += 1; side_cells[old_side] -= 1; side_cells[new_side] += 1;` and appends `(cell_idx, new_owner)` to a `dirty_cells: Vec<u32>` delta buffer + expands a `dirty_rect` bounding box!
     - City ownership updates in O(1) via a flat `city_at_cell` index or checking the small city list (~1–2k cities) only when a city cell flips.

2. **Units (Struct-of-Arrays + Swap-Remove + Dense Integer IDs):**
   - Separate contiguous `Vec`s (or tightly packed `#[repr(C)]` struct for unit hot fields):
     - `id: u32`, `lat: f32`, `lng: f32`, `prev_lat: f32`, `prev_lng: f32` (for GPU interpolation!), `health: f32`, `max_health: f32`, `personnel: u32`, `country: u16`, `side: u8`, `flags: u8` (at_sea, encircled, in_battle, victory_boost, alpenjager, naval_transport), `order_target: u32`, `order_type: u8`, `state_timer: u16`.
   - Swap-remove on death (O(1)).
   - **15 Hz logical tick rate** (66.7 ms/tick at 1× speed; 3× = 45 ticks/sec, 5× = 75 ticks/sec, 10× = 150 ticks/sec — trivially affordable when each tick takes **< 0.5–1.5 ms** in WASM!).
   - Smooth 60/120/144 FPS motion on screen via `lerp(prev, curr, alpha)` in the WebGL vertex shader.

3. **ONE Flat Counting-Sort Spatial Grid (Replaces All 4 JS Spatial Hashes):**
   - Fixed grid of e.g. `1° × 1°` or `0.5° × 0.5°` cells (`cell_head: Vec<i32>`, `unit_next: Vec<i32>`).
   - Rebuilt in ~0.05 ms per tick with **zero heap allocations**.
   - Used for combat target search, local force density, anti-stacking separation, and AI threat queries.

4. **Coarse-Grid AI & Flow-Field Navigation (Replaces Gen 1, Gen 2, Gen 3 JS AI):**
   - Maintain a **4× downsampled coarse grid** (`900×450` or `600×300`, updated incrementally when fine cells flip).
   - **Frontline Detection:** Incremental/coarse scan over only active-war bounding boxes (< 0.1 ms).
   - **Unified Front & Offensive AI:**
     - Split active borders into front sectors; assign divisions to cover sectors proportionally to enemy threat.
     - Identify offensive pushes / encirclement pinch points on the coarse grid; allocate spearhead task forces.
     - **Flow Fields (Multi-Source Dijkstra on Coarse Grid):** Reusable flat `Vec<u32>` distance + `Vec<u32>` parent + binary heap in Rust. Computing a full continental flow field on a `600×300` coarse grid in Rust takes **~0.2–0.5 ms** (vs ~25 ms in JS `Map`/`Set`!) and is shared by all units heading to the same front/objective.
   - **Supply / Encirclement Pockets:** Periodic flood-fill from capitals/major cities on the coarse grid using a flat `Vec<u32>` generation-stamp buffer (< 0.2 ms, zero allocations).
   - **Naval Invasions & Missiles (Optional / Simplified):** Clean coarse-grid water BFS for amphibious staging/crossing (if kept) and lightweight flat-array missile list.

5. **Deterministic PRNG & Clean Command Queue:**
   - Xoshiro/SplitMix64 PRNG in Rust (replaces `Math.random()`).
   - Main thread sends small binary commands (`DECLARE_WAR`, `SET_SPEED`, `SET_BUFF`, `SET_STRATEGY`, `PAINT_CELLS`, `APPLY_TREATY`, `PAUSE`, etc.) into WASM.

---

### 3.3 Zero-Copy Binary Worker Protocol

Replace `simulation-protocol.js`'s 40-field deep clone with a tiny binary frame transferred via `postMessage(..., [transferables])` (works everywhere including GitHub Pages without requiring COOP/COEP headers; `SharedArrayBuffer` can be an optional fast path later):

Per snapshot (at simulation tick cadence or display VSync — no 30 Hz cap!):
1. **Map Deltas (`Uint32Array`):** Packed `(cellIdx << 16)` or pairs `[cellIdx, newOwner]` for every cell that flipped since last snapshot (typically 50–2,000 cells = **0.4–16 KB**!), plus dirty bounding rect `(minX, minY, maxX, maxY)`.
   - On full reset/load/peace treaty: send full `owner: Uint16Array` (compressed or raw copy).
2. **Packed Unit Instance Buffer (`Float32Array`):** Exact GPU vertex-instance layout straight out of WASM memory!
   - e.g. 6 floats (24 bytes) per unit: `[prevLng, prevLat, currLng, currLat, packedCountrySideFlags, strengthRatio]`
   - 2,800 units = **67 KB** (transferred in **< 0.05 ms**, uploaded directly via `gl.bufferSubData` with **zero JS unpacking**!).
3. **Packed Battle / Explosion / Missile Buffers (`Float32Array`):** Tiny flat arrays (~1–4 KB).
4. **HUD Stats Struct (`Float64Array`):** Side soldiers, casualties, territory counts, city counts, war phase, game date (~512 bytes).
5. **Events Array:** Sparse discrete events only (`CAPITULATION`, `TREATY_OFFER`, `WAR_OVER`, `EXPLOSION_SFX`).

**Main-thread mirror deletion:**
- No main-thread `units[]` JS objects during simulation!
- No `createUnitSpatialMirror`!
- No `syncControls()` running `JSON.stringify` per frame!
- Total worker-to-main overhead drops from **`~25 ms` → `< 0.2 ms`**.

---

### 3.4 Single-Shader WebGL2 Map + Instanced Sprite Renderer

Replace PixiJS + 7 DOM canvases + CPU marching squares + CPU coastline mask with **ONE WebGL2 canvas** (+ at most **ONE lightweight Canvas2D/HTML text layer** for crisp country/city/soldier labels & optional debug overlays):

#### Pass 1 — Political Map Fullscreen Quad (`map.frag.glsl`)
One fullscreen triangle/quad draw call (`~0.2–0.5 ms` GPU time, **0 ms** CPU geometry work):
- **GPU Textures:**
  - `u_controlTex` (`RG8UI` or `RGBA8`, `W × H`): `R,G = ownerCountryId (u16)`, `B = deJureOrLandFlags`, `A = terrain/river/fade`. Updated incrementally via `gl.texSubImage2D` on the dirty bounding rect (or via dirty-cell scatter shader if sparse!).
  - `u_coastSdfTex` (`R8`, pre-baked or rasterized **once at startup** at high resolution, e.g. `4096×2048` or tile-pyramid): gives razor-sharp smooth Natural Earth coastlines in the shader with **zero per-frame `Path2D` rasterization**!
  - `u_paletteTex` (`RGBA8`, `MAX_COUNTRIES × 4` rows): row 0 = base country color (or alliance color), row 1 = occupied tint, row 2 = country side ID + flags, row 3 = country bbox (`minY, maxY`) for vertical gradient shading!
  - `u_fadeTex` (`R8`, `W × H`, optional): stores last-flip timestamp so capture-fade animation runs 100% on GPU.
  - `u_flagAtlasTex` (`RGBA8`, `2048×2048`): all 200+ country flags packed into one GPU texture atlas with UV lookup table in a 1D texture — enables **60/120 FPS Flag View right inside the map shader** too!
- **Shader Features (all in 1 pass):**
  - Web Mercator inverse projection (`uv → (lng, lat) → grid cell`) — identical to `native/game/map.gdshader`.
  - Ocean gradient + subtle lat/lng graticule lines.
  - Country fill + subtle vertical gradient + mountain darkening + atlas paper grain (procedural hash noise in shader!).
  - Screen-space crisp 1px country borders & thick war frontlines using `dFdx`/`dFdy` (no CPU border segments, no `Path2D`!).
  - Occupied territory diagonal hatching (`mod(gl_FragCoord.x + gl_FragCoord.y, 10.0)`).
  - Hover / selection country highlight via `u_hoverCountryId` / `u_selectedCountryId` uniforms (instant, zero redraw!).
  - **Camera pan/zoom:** literally updating `uniform vec4 u_camera;` — locked **60/120/144 FPS** with zero canvas resizes, zero CSS transform hacks, zero overscan padding.

#### Pass 2 — Instanced Units, Flags, Cities, Battles, Missiles (`sprites.vert/frag.glsl`)
- **Single instanced draw call** (`gl.drawArraysInstanced`) consuming the `Float32Array` unit buffer directly from the worker!
- Vertex shader interpolates `mix(a_prevPos, a_currPos, u_interpAlpha)` in Mercator space, computes screen-constant marker size, and looks up the country's flag UV rect in `u_flagAtlasTex`.
- Renders flag + border + strength bar + mountain/encircled/star/battle indicators in **1–2 instanced draw calls** (< 0.3 ms for 3,000+ units).

#### Pass 3 — Lightweight Labels & UI Overlay (1 Canvas2D or SDF Text)
- Country names, city names, front soldier counts, and optional war-plan/editor overlays live on a single transparent overlay canvas (or SDF text pass).
- **Kill `render-regions.js`'s 1.5s full-world flood-fill:**
  - Compute initial country label curves/anchors once at scenario load (or inside WASM on load + only recompute the ~2–10 countries whose territory changed by >5% on a throttled background timer in WASM!).
  - Only redraw the label overlay when camera stops moving (or transform it smoothly during drag/zoom and crisp-redraw on settle, or render labels in WebGL MSDF for 120 FPS zero-redraw panning).
- Remove the **30 Hz presentation throttle** (`presentation-runtime.js`) so the browser renders at native display refresh (60 / 120 / 144 Hz).

---

## 4. The Demolition List (Old Systems to Rip Out)

| Category | Files / Systems to Remove or Gut | Replaced By |
| --- | --- | --- |
| **Rendering & PixiJS** | `pixi.js` npm dependency, `src/atlas-gpu.ts`, `src/atlas-scene.ts`, `src/render-political-cache.js`, `src/render-terrain.js`, `src/render-regions.js`, `src/render-flags.js` (per-unit canvas sprite cache), `src/render-pockets.js`, `src/border-fade.js` (CPU Path2D fades), `src/render-budget.ts` (7-surface overscan budget), dead non-atlas branches in `src/renderer.js` & `src/render-units.js` | `src/webgl-map-renderer.ts` (single WebGL2 map shader + instanced unit/icon renderer + packed flag atlas) + thin label overlay |
| **JS Simulation & AI** | `src/simulation-tick.js`, `src/ground-unit.js`, `src/ground-movement.js`, `src/frontline-core.js`, `workers/simulation-worker.js`, `src/influence-grid.js`, `src/influence-runtime.js`, `src/territory-ledger.js`, `src/territory-runtime.js`, `src/tactical-grid.js`, `src/encirclement-pockets.js`, `src/mop-up.js`, `src/defensive-lines.js`, `src/army-command.js`, `src/army-navigation.js`, `src/army-encirclement.js`, `src/ai-runtime.js`, `src/ai-proposals.js`, `src/ai-planning.js`, `src/ai-plan-execution.js`, `src/ai-task-forces.js`, `src/simulation-jobs.js`, `src/simulation-phase-wheel.js` | `web-sim/` Rust crate compiled to `assets/wasm/mw_web_sim.wasm` + thin worker host `workers/war-simulation-worker.js` |
| **Worker Protocol & Mirrors** | `src/simulation-protocol.js` (40-field deep clone + 6-grid tile differ + JS unit unpacker), `createUnitSpatialMirror` in `src/presentation-runtime.js`, per-frame `JSON.stringify` in `src/simulation-client.js`, 30 Hz paint cap | Binary delta + GPU instance-buffer transfer (`src/wasm-bridge.ts`) + event-driven command queue |
| **God-Object Plumbing** | `optimizePropertyAccess(state)` prototype hack, `src/simulation-core.js` mega-state merger, redundant `countryToSideMap`/city rebuilds per tick | Clean typed WASM bridge + slim UI state store |

*(Note: Scenario loading/decoding (`scenario-codec.js`), Map Editor (`editor*.js`), Diplomacy/Setup UI, i18n, audio, and `map-camera.ts`/`camera-input.ts` remain — adapted to feed the new renderer and WASM sim!)*

---

## 5. Phased Execution Plan

Each milestone leaves the game runnable, testable, and measurably faster.

### Milestone 0 — Scaffolding & Benchmarks
- Add `web-sim/` Rust crate (`cdylib`, `wasm32-unknown-unknown`) + npm build script (`npm run build:wasm`).
- Wire `.wasm` loading in Vite (`vite.config.ts`) and `workers/service-worker.js`.
- Add a fast headless Node benchmark (`scripts/bench-wasm-sim.mjs`) comparing old JS (`109 ms/tick`) vs new WASM sim on the exact `large` Russia vs China and `ffa` workloads.

### Milestone 1 — Single-Shader WebGL2 Map Renderer (Biggest Immediate UX Win)
- Build `src/webgl-map-renderer.ts` + GLSL shaders (`map.vert/frag`, `sprites.vert/frag`):
  - Upload `worldControlMap` / `primaryOccupierMap` / `landMask` / `terrainMask` / `deJureMap` into a WebGL2 texture.
  - Pre-bake coastline mask/SDF from `coast-110m/50m/10m.bin.gz` once per resolution.
  - Pack country flags into a single WebGL2 texture atlas (`flag-atlas.ts`).
  - Render ocean, countries, gradients, mountains, crisp 1px borders, frontlines, occupation hatching, capture fades, selection/hover highlight, and Flag View in **1 shader pass**.
  - Render units, flags, ships, cities, bases, explosions, missiles, and battle markers in **instanced WebGL2 draw calls**.
- Wire to `map-camera.ts` for native 60/120/144 FPS pan & zoom; drop `pixi.js`, `atlas-gpu.ts`, `atlas-scene.ts`, `render-political-cache.js`, `render-terrain.js`, `render-regions.js`, and 5 of the 7 DOM canvases.
- Keep a single lightweight label/overlay canvas for country names, city labels, soldier counts, and editor tools.
- **Target:** Pan/zoom locked at display refresh rate (60/120+ FPS), map update `< 1 ms`.

### Milestone 2 — Rust/WASM Core Simulation Kernel (`web-sim/`)
- Implement the core simulation in Rust (`web-sim/src/`):
  - Compact grid (`owner: u16`, `de_jure: u16`, `flags: u8`, `side_of_country`), cropped to theater bbox.
  - Discrete control capture + O(1) incremental country/side cell & city counters + dirty-cell delta buffer.
  - SoA units + flat counting-sort spatial grid + combat, attrition, mountain/river modifiers, buffs, manpower, casualties, recruitment, capitulation, treaties, bombs/explosions.
  - 15 Hz tick rate with `prev_pos` + `curr_pos` for smooth GPU interpolation.
- Implement unit tests in `cargo test` (determinism, combat, capture, capitulation, manpower conservation, perf soak).
- **Target:** `large` workload (2,800 units, 2400×1200) **< 1.0 ms/tick** in WASM (>100× speedup over `109 ms`).

### Milestone 3 — Coarse-Grid AI, Frontlines, Encirclement & Naval (`web-sim/src/ai.rs`)
- Build the 4× downsampled coarse grid (`~600×300` or `900×450`) maintained incrementally from fine-grid flips.
- Implement coarse frontline extraction + sector allocation + spearhead/pincer offensives + flat-array multi-source Dijkstra flow fields.
- Implement coarse flood-fill supply/encirclement pockets (trapped attrition + surrender + pocket visualization coordinates).
- Implement coarse water-crossing naval invasions (for island/overseas wars like UK/US/Japan).
- **Target:** Full AI-vs-AI `large` + global `ffa` soak stays **< 1.5 ms/tick mean, < 5 ms P99** (down from `109 ms mean / 443 ms worst`).

### Milestone 4 — Zero-Copy Binary Worker Bridge & Main-Thread Integration
- Rewrite `workers/war-simulation-worker.js` to instantiate `mw_web_sim.wasm` and run the fixed-step clock.
- Replace `simulation-protocol.js` + `simulation-client.js` deep clones with binary delta + GPU instance buffer transfer (`< 0.2 ms/frame`).
- Feed transferred unit `Float32Array` directly into WebGL2 instanced vertex buffer and dirty cell deltas directly into `gl.texSubImage2D`.
- Remove 30 Hz paint cap in `presentation-runtime.js` and per-frame `JSON.stringify` in `syncControls()`.
- Wire editor handoff / god mode / buff sliders / peace treaties / quick restart cleanly via binary commands & full-grid sync on pause/edit.

### Milestone 5 — Demolition, Smoke Suite & CI Cleanup
- Delete all dead JS simulation, AI, influence, ledger, PixiJS, and chunk-cache modules listed in Section 4.
- Update `workers/service-worker.js`, `package.json` (remove `pixi.js`), `vite.config.ts`, `.github/workflows/check-and-pages.yml` (add WASM build step).
- Replace obsolete internal-implementation smoke tests with behavioral smoke tests against the WASM engine + WebGL2 renderer unit tests.
- Re-run full benchmarks + browser FPS verification and record Before/After numbers.

---

## 6. Success Metrics

| Metric (`large` Russia vs China) | Baseline (JS + 7 Canvases) | Target (WASM + WebGL2) |
| --- | --- | --- |
| Mean sim tick | `109.0 ms` (60 Hz target) | **`< 1.5 ms`** (15 Hz target) |
| P95 / Worst sim tick | `250 ms` / `443 ms` | **`< 4 ms` / `< 8 ms`** |
| Worker snapshot overhead | `25.1 ms` | **`< 0.3 ms`** |
| GC allocations (300 ticks) | `> 4.5 GiB` (`1,843 ms` GC) | **`< 5 MiB`** (~0 ms GC) |
| Browser pan/zoom & live war FPS | Choppy 10–30 FPS (30 Hz cap) | **Locked 60 / 120 FPS** |
| Max comfortable sim speed | `< 1×` (lags behind real time) | **10×+ real time effortlessly** |

---

## 7. Implemented Results & Verification (v0.29.0)

All milestones (0–5) of Path B are complete and verified.

### Measured Performance (`scripts/bench-wasm-sim.mjs` on `world-map-2026-v3.mwsc.gz`)

| Metric | JS Baseline (`large`, 2400×1200) | Rust/WASM (`large`, 2400×1200) | Rust/WASM (`large FULL`, 3600×1800) | Improvement (`2400×1200`) |
| --- | --- | --- | --- | --- |
| **Mean sim tick** | `109.02 ms` | **`1.170 ms`** | `2.123 ms` | **93× faster** |
| **Median (P50) sim tick** | `81.19 ms` | **`0.754 ms`** | `1.198 ms` | **108× faster** |
| **P95 sim tick** | `249.68 ms` | **`2.369 ms`** | `5.344 ms` | **105× faster** |
| **Worst (Max) sim tick** | `443.12 ms` | **`3.912 ms`** | `6.273 ms` | **113× faster** |
| **Snapshot / frame extract** | `25.06 ms` | **`0.013 ms`** | `0.018 ms` | **~1,900× faster** |
| **Regional (France vs Germany)** | — | **`0.340 ms` mean** (`0.007 ms` extract) | — | — |
| **FFA 4-way (1,600 units)** | — | **`1.083 ms` mean** (`0.012 ms` extract) | — | — |
| **Worker JS bundle** | `> 195 KB` JS | **`9.99 KB` JS + `91.2 KiB` WASM (`36.7 KiB` gzip)** | — | **Zero-GC linear memory** |
| **Main bundle (`dist/assets/index-*.js`)** | PixiJS + 20K lines JS sim | **`586 KB` (`196 KB` gzip)** (`pixi.js` removed) | — | **37 legacy modules deleted** |

### Verification Commands Passed
- `cd web-sim && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` — **4/4 Rust tests passing, 0 warnings**.
- `npm run check` — **0 TypeScript errors, 0 Biome errors/warnings, 37 smoke tests + module-graph smoke passing, Vite production build in 264 ms, production `dist/` WASM worker smoke passing**.
- `node scripts/export-native-golden.mjs --check` — **native golden fixtures up to date**.
