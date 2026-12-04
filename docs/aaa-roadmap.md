# Modern Wars — AAA Grand Strategy Observatory Roadmap

> **Core Identity:** Modern Wars is an **AI-only Grand Strategy War Observatory** — a living geopolitical and military simulation built to be **watched for hours** like a Hearts of Iron IV / Victoria 3 spectator showcase. Human playable nation controls are explicitly deferred to a far-future milestone.

> **Version 1.0 (2026-12-04)** ships the foundation and Phases 1–6 below. The far-future milestone is the only item left.

---

## Foundation Already Shipped (`v0.29.0`)

- **Rust/WASM Simulation Kernel (`web-sim/` → `assets/wasm/mw_web_sim.wasm`):** `1.17 ms/tick` on a 2400×1200 global grid with 2,800 units (~93× faster than the legacy JS engine), flat O(N) spatial grid, 4× coarse flow fields, and zero-copy binary worker snapshots.
- **WebGL2 Cartography Renderer (`src/webgl-map-renderer.ts`):** 3 draw calls total — bilinear anti-staircase borders, HOI4/Vic3 inner-border color falloff, topographic relief & directional mountain hillshading, deep FBM bathymetry + coastal shelf glow, dual-color frontline ribbons, diagonal occupation hatching, instanced NATO division counters, battle bubbles, and gold-star capitals.
- **Paradox Interactive Visual & Audio Identity:** Bespoke `codex/gpt-6.1-terra` oil paintings & machined brass/gunmetal UI chrome, `Playfair Display` cartography, 4-track Google Flow Music (`lyria-3.5`) Peace/War orchestral OST, and a Web Audio mastering/foley/zoom-reactive battlefield engine.

---

## Phase 1 — Massive Frontlines & Uncapped Scale *(Shipped)*

- **Remove Legacy Unit Cap Setting:** Drop the obsolete `100 / 250 / 500 / 1000` `unit-limit-select` dropdown (keep only a generous silent engine safety cap, e.g., `6,000` units/side, `12,000+` global).
- **Brigade/Battalion Granularity:** Shrink nominal soldiers per unit flag (`~500–750` men/counter) and derive formation count cleanly from real manpower + theater frontage so major wars field **hundreds to thousands of units** shoulder-to-shoulder across unbroken continental frontlines.
- **Continuous Frontline Cohesion in Rust (`web-sim/`):** Improve frontline slot assignment, ally lateral spacing/repulsion, and consolidation thresholds so units hold long defensive lines instead of clumping into single blobs.
- **Zoom-Adaptive Counter LOD (`UNIT_VERT`):** Sleek, crisp miniature flag counters when zoomed out so massive 2,000-unit fronts read as clean unbroken battle lines; full detailed NATO badges with Organization & Strength bars when zoomed in.

---

## Phase 2 — AI Operational Art, Logistics & Combined Arms *(Shipped)*

- **AI Offensive Lines & Armored Spearheads:** Each AI theater army plans visible **HOI4-style animated battleplan arrows** (main thrust, pincer arms, holding sectors) that dynamically bias the coarse flow field and visibly draw on the map.
- **Real Supply Hubs & Encirclement Pocket Wipes:**
  - Cities, capitals, and ports radiate supply along terrain/roads on the 4× coarse grid (~0.2 ms/tick in Rust).
  - Cutting a salient off from its supply network drains Organization, triggers a pulsing crimson encirclement warning, and results in a dramatic **pocket collapse** with an on-map casualty notification (`"POCKET WIPED: 48,000 captured near Plzeň"`).
- **4 Distinct Combined-Arms Archetypes (NATO Symbols):**
  - **Infantry (`×`):** Line-holding backbone; strong in cities, forests, and mountains.
  - **Armor / Mechanized (oval):** High-speed breakthrough spearheads on plains; penalized in mountains and river crossings.
  - **Artillery / MLRS (dot):** Standoff fire support softening enemy entrenchment behind the line.
  - **Naval / Amphibious (anchor):** Carrier strike groups, sea-lane escort, and contested amphibious landings.
- **Clickable Live Battle Inspector:** Clicking any active **HOI4 Battle Progress Bubble** opens a compact brass combat breakdown (attacking/defending divisions, terrain/river/supply/encirclement modifiers, live casualties).

---

## Phase 3 — The Living Map (Hours-Long Watchability) *(Shipped)*

- **Seasonal Weather & Dynamic Terrain Shader:**
  - Calendar-driven seasonal snowline, winter attrition, *Rasputitsa* mud seasons slowing armored thrusts, and drifting atmospheric cloud shadows.
  - Optional **Day/Night Terminator** with warm illuminated city grids on the night side.
- **Visible Air War & Naval Theater:**
  - Instanced fighter/strike wings patrolling contested air zones, contrails, anti-air flak flashes over targeted cities, and sea-lane convoy/blockade lines.
- **HOI4 Bottom-Right Map Mode Dock:**
  - Instant brass toggles for **Political**, **Terrain & Elevation**, **Supply & Logistics Heatmap**, **Diplomacy & Alliances**, **Air Superiority**, and **Casualty Heatmap** (bloodiest battlefields glowing across the theater).

---

## Phase 4 — AI-Driven Economy, Production & Doctrines *(Shipped — first pass)*

*All systems run autonomously for AI nations in Rust/WASM (zero micromanagement required from the spectator), observable via the War Ledger & Nation Inspector:*

- **Compact 4-Resource War Economy:** Manpower Pool, Industrial Capacity (Factories), Fuel/Supply, and War Support.
- **Dynamic Mobilization & Equipment Attrition:** Losing industrial cities visibly reduces a nation's ability to replace armored and artillery divisions, forcing desperate late-war infantry mobilization.
- **Asymmetric National Doctrines:** AI nations adopt distinct doctrines (*Armored Deep Battle*, *Artillery & Trench Attrition*, *Expeditionary Air-Sea Power*, *Guerrilla Defense*) that visibly change how they fight on the map.
- **War Exhaustion & Collapse Dynamics:** Prolonged bloody stalemates drain War Support, triggering mutinies, coups, separatist uprisings, or AI peace overtures.

> **Shipped in the first pass:** per-nation Industry (from held & captured cities), equipment stockpile gating armor/artillery/amphibious production, Fuel burned by armor, War Support driven by casualties/territory/capital loss, four AI doctrines with distinct force mixes and combat modifiers, autonomous peace overtures, and home-front collapse. **Still open:** coups, separatist uprisings, and doctrine-specific air power.

---

## Phase 5 — Autonomous Geopolitics, News & Campaigns *(Shipped — first pass)*

- **World Tension & AI Coalitions:** A brass **World Tension Globe (`0%–100%`)** in the top corner. Aggressive conquests spike regional/global tension, prompting AI neighbors to form defensive pacts, send **Lend-Lease equipment**, or intervene militarily.
- **Painted Front-Page Newspaper Events:** Historic/emergent war headlines (*"THE FALL OF PRAGUE"*, *"ENCIRCLEMENT ON THE DNIPRO"*, *"TREATY OF BERLIN"*) with bespoke oil-painted event illustrations and telegraph audio cues (non-blocking spectator ticker or pause-on-major-event toggle).
- **Autonomous AI Peace Conferences:** Multi-nation wars resolve with plausible annexation, puppet states, liberated buffer nations, and demilitarized zones rather than flat single-winner blobbing.

> **Shipped in the first pass:**
> - **World Tension Globe** (`src/geopolitics.js`): a brass dial beside the date (Calm / Tense / Crisis / World War). Conquest speed, fallen capitals, capitulations and pocket wipes raise it; peace offers and treaties calm it.
> - **AI reactions:** above 40% a neutral great power sends lend-lease (manpower, equipment, fuel, via `World::lend_lease`); above 55% the aggressor's neutral neighbours sign defensive pacts; above 72% the biggest neighbour may declare war and join the victim's side (up to 3 per war) through the new `World::join_war` (its land joins the war zone and it musters a first wave at once). *Settings → Gameplay → Disable World Reactions* turns them off.
> - **Front pages and telegraph wires** (`src/newspaper.js`): 8 oil-painted illustrations (`assets/ui/news/`, generated with GPT image generation) for war declarations, fallen capitals, encirclements, capitulations, interventions, lend-lease, treaties and peace conferences, with a synthesized telegraph cue. *Pause on Major Headlines* pauses on front pages.
> - **Peace conferences** (`src/peace-conference.js`): small overrun nations are annexed; larger or capitulated losers survive as puppets of the lead victor, which annexes at most 30% of their land (the occupied land nearest its old border); victors recover their own and de jure land; nations wiped out in earlier wars are re-founded as independent buffer states when they were held by a loser; a 4-cell demilitarized zone (pale hatch on the map) is drawn on the loser's side of new borders after cessions and negotiated peace. A DMZ ends when its parties fight again ("troops pour into the demilitarized zone").
>
> **Still open:** a pause-free spectator ticker history panel, naval/air lend-lease visuals, multi-party conference rounds (claims negotiated between several victors), and DMZs that change AI behaviour in the next war.

---

## Phase 6 — Timelapse Replay, Chronicle & Scenarios *(Shipped — first pass)*

- **Built-in 60 FPS War Timelapse Replay:**
  - Record compact delta border frames (`dirtyPairs` + date + casualty counts, <2 MB RAM for a multi-year war).
  - Post-war **"WATCH TIMELAPSE"** theater mode with scrubber, speed controls, ticking calendar, and live territory/casualty sparklines (plus one-click WebM export).
- **Campaign Chronicle & Historical Bookmarks:**
  - Persistent timeline of every war, biggest encirclements, and nation power graphs.
  - Curated historical & modern flashpoint bookmarks (*1939 Europe*, *1962 Flashpoint*, *2026 Indo-Pacific*, *2026 Eastern Europe*) with bespoke painted artwork and dedicated Google Flow Music orchestral themes.

> **Shipped in the first pass:**
> - **Timelapse recording** (`src/timelapse.js`): run-length encoded pre-war maps plus, every 15 ticks, only the cells whose holder changed (cells that flip back inside a step cost nothing), with per-side territory and casualties. Neighbouring steps merge when the 6 MB budget is hit. Measured: a 6,700-tick Russia–China war with 3 million cell flips records into **1.4 MB** at 0.003 ms per tick (`node scripts/bench-wasm-sim.mjs --timelapse`). The post-treaty map is the last step.
> - **"Replay war" theater** (`src/timelapse-theater.js`): the map renderer draws the replay (`setReplayView`, incremental `applyDirtyCells`), with play/pause, 1×–8× speeds (a war plays in about 20 s at 1×), a scrubber, arrow keys, a ticking calendar, territory and casualty sparklines (hover readout, click to jump) and WebM export that composites map, labels and a date caption. The last 3 wars stay in memory.
> - **Campaign Chronicle** (`src/chronicle.js`, `src/chronicle-view.js`, *Command → Chronicle*): every finished war is saved in `localStorage` per scenario (sides, casualties, territory change, outcome, treaty clauses, biggest encirclement, peak tension, world reactions, front-page headlines) with a great-powers land-share chart across the campaign and "Watch timelapse" for recent wars.
> - **Flashpoints** (`src/bookmarks.js`): four painted bookmarks on the Modern World 2026 map, matched by ISO code: *Eastern Front 2026*, *Indo-Pacific 2026*, *Korean Peninsula 2026* and *Bloc War 2026* (NATO against Russia, China, North Korea and Iran). Each loads the map, lines up the sides, sets the date and camera, and opens its war with its own Google Flow Music (`lyria-3.5`) orchestral theme: *Winter Front*, *Island Chain*, *Thirty-Eighth Parallel* and *Bloc War* (`assets/audio/music/`, normalized to −14.5 LUFS like the rest of the soundtrack).
> - **Deviation:** *1939 Europe* and *1962 Flashpoint* need historical border data that the repository does not have; *Korean Peninsula 2026* and *Bloc War 2026* take their places.
>
> **Still open:** historical-border scenarios (1939, 1962), a replay of units and battles (the timelapse shows borders only), and saving timelapses across page reloads.

---

## Far-Future Milestone (Explicitly Deferred)

- **Optional Human Nation Commander Mode:** Taking direct control of a nation's battleplans, production queues, and diplomacy. Deferred until the AI-only Grand Strategy Observatory is complete and captivating on its own.
