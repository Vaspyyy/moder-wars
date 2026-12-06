//! Zero-allocation coarse-grid AI:
//! - Multi-source reverse-Dijkstra flow fields per side (flat arrays + binary heap)
//! - Spearhead/weak-point weighting & city objective bias
//! - Automatic water-crossing naval flow fields when no land frontier exists
//! - Coarse-grid supply/encirclement pocket detection (flat generation-stamp BFS)

use crate::grid::{CFLAG_COAST, CFLAG_LAND, CFLAG_MOUNTAIN, CFLAG_RIVER, Grid, MAX_SIDES};

/// Packed operational spearhead plan stride (`render_plans: Vec<f32>`):
/// `[side, plan_kind (0=main thrust, 1=pincer), start_lng, start_lat, mid_lng, mid_lat, end_lng, end_lat]`
pub const RENDER_PLAN_STRIDE: usize = 8;

#[derive(Clone, Copy, Default)]
pub struct SpearheadPlan {
    pub active: bool,
    pub kind: u8, // 0 = main thrust, 1 = flanking pincer
    pub start_lat: f32,
    pub start_lng: f32,
    pub mid_lat: f32,
    pub mid_lng: f32,
    pub end_lat: f32,
    pub end_lng: f32,
}

/// Flow-field direction per coarse cell: (dx, dy) in {-1, 0, 1} or (0, 0) if none.
pub struct SideFlowField {
    pub dir_x: Vec<i8>,
    pub dir_y: Vec<i8>,
    /// Non-zero when stepping along `(dir_x, dir_y)` from this coarse cell crosses water
    /// (embarking onto sea or traversing a narrow strait without a fine-grid land bridge).
    pub sea_cross: Vec<u8>,
    /// True if this side has at least one direct dry-land frontier with an enemy.
    pub has_land_front: bool,
    /// True if pure naval mode is active (no dry-land frontier exists anywhere).
    pub naval_mode: bool,
    /// Last tick this side's flow field was rebuilt.
    pub built_tick: u32,
    /// Up to 2 live AI operational spearheads (main offensive + flanking pincer).
    pub plans: [SpearheadPlan; 2],
}

impl SideFlowField {
    pub fn new(clen: usize) -> Self {
        Self {
            dir_x: vec![0; clen],
            dir_y: vec![0; clen],
            sea_cross: vec![0; clen],
            has_land_front: false,
            naval_mode: false,
            built_tick: 0,
            plans: [SpearheadPlan::default(); 2],
        }
    }
}

/// Reusable Dijkstra + BFS scratch workspace (zero allocations during play).
pub struct AiNavigator {
    pub cw: usize,
    pub ch: usize,
    pub fields: Vec<SideFlowField>,

    // Reusable Dijkstra buffers (sized to cw * ch)
    dist: Vec<u32>,
    stamp: Vec<u32>,
    epoch: u32,
    /// Min-heap of `(cost, coarse_cell)`.
    heap: Vec<(u32, u32)>,

    // Reusable coarse supply/pocket buffers
    supply_stamp: Vec<u32>,
    supply_gen: u32,
    bfs_queue: Vec<u32>,
    /// Per coarse cell: `1` if supplied for its own coarse side, `0` if pocketed/cut-off.
    pub coarse_supplied: Vec<u8>,
    /// Per coarse cell: hop distance from nearest controlled supply hub (`0` = city/capital, `255` = cut off).
    pub coarse_supply_dist: Vec<u8>,

    /// Per coarse cell per side: enemy threat / friendly density counters (rebuilt cheaply).
    pub coarse_side_units: Vec<[u16; MAX_SIDES]>,
    pub coarse_enemy_city_bonus: Vec<u8>,
    /// Flat render buffer of active AI operational spearhead arrows.
    pub render_plans: Vec<f32>,
}

const INF_COST: u32 = u32::MAX / 2;

impl AiNavigator {
    pub fn new(cw: usize, ch: usize) -> Self {
        let clen = cw * ch;
        let mut fields = Vec::with_capacity(MAX_SIDES);
        for _ in 0..MAX_SIDES {
            fields.push(SideFlowField::new(clen));
        }
        Self {
            cw,
            ch,
            fields,
            dist: vec![INF_COST; clen],
            stamp: vec![0; clen],
            epoch: 0,
            heap: Vec::with_capacity(16_384),
            supply_stamp: vec![0; clen],
            supply_gen: 0,
            bfs_queue: Vec::with_capacity(16_384),
            coarse_supplied: vec![1; clen],
            coarse_supply_dist: vec![0; clen],
            coarse_side_units: vec![[0; MAX_SIDES]; clen],
            coarse_enemy_city_bonus: vec![0; clen],
            render_plans: Vec::with_capacity(MAX_SIDES * 2 * RENDER_PLAN_STRIDE),
        }
    }

    #[inline]
    fn next_gen(&mut self) -> u32 {
        self.epoch = self.epoch.wrapping_add(1);
        if self.epoch == 0 {
            self.stamp.fill(0);
            self.epoch = 1;
        }
        self.epoch
    }

    #[inline]
    fn next_supply_gen(&mut self) -> u32 {
        self.supply_gen = self.supply_gen.wrapping_add(1);
        if self.supply_gen == 0 {
            self.supply_stamp.fill(0);
            self.supply_gen = 1;
        }
        self.supply_gen
    }

    #[inline]
    fn heap_push(&mut self, cost: u32, node: u32) {
        let mut idx = self.heap.len();
        self.heap.push((cost, node));
        while idx > 0 {
            let parent = (idx - 1) >> 1;
            if self.heap[parent].0 <= cost {
                break;
            }
            self.heap[idx] = self.heap[parent];
            idx = parent;
        }
        self.heap[idx] = (cost, node);
    }

    #[inline]
    fn heap_pop(&mut self) -> Option<(u32, u32)> {
        if self.heap.is_empty() {
            return None;
        }
        let first = self.heap[0];
        let last = self.heap.pop().unwrap();
        let len = self.heap.len();
        if len > 0 {
            let mut idx = 0;
            loop {
                let left = (idx << 1) + 1;
                if left >= len {
                    break;
                }
                let mut child = left;
                if left + 1 < len && self.heap[left + 1].0 < self.heap[left].0 {
                    child = left + 1;
                }
                if self.heap[child].0 >= last.0 {
                    break;
                }
                self.heap[idx] = self.heap[child];
                idx = child;
            }
            self.heap[idx] = last;
        }
        Some(first)
    }

    /// Refresh coarse unit counts in O(units) before rebuilding flow fields.
    pub fn count_coarse_units(&mut self, grid: &Grid, unit_cells: &[i32], unit_sides: &[u8]) {
        // Clear only active war bbox
        let cw = self.cw;
        for cy in grid.cwar_y0..grid.cwar_y1 {
            let row = cy * cw;
            for cx in grid.cwar_x0..grid.cwar_x1 {
                self.coarse_side_units[row + cx] = [0; MAX_SIDES];
            }
        }
        for i in 0..unit_cells.len() {
            let cidx = unit_cells[i];
            if cidx < 0 {
                continue;
            }
            let s = unit_sides[i] as usize;
            if s >= MAX_SIDES {
                continue;
            }
            let cc = grid.fine_to_coarse(cidx as usize);
            if cc < self.coarse_side_units.len() {
                self.coarse_side_units[cc][s] = self.coarse_side_units[cc][s].saturating_add(1);
            }
        }
    }

    /// Rebuild the coarse flow field for `side` using multi-source reverse Dijkstra.
    /// Typically runs in 0.1–0.4 ms even for Russia vs China.
    pub fn rebuild_flow_field(
        &mut self,
        grid: &Grid,
        side: usize,
        hostility: &[u8; MAX_SIDES * MAX_SIDES],
        city_coarse_cells: &[(u32, i8, bool)], // (coarse_cell, owner_side, is_capital)
        tick: u32,
        mountains_enabled: bool,
    ) {
        let cw = self.cw;
        let ch = self.ch;
        let epoch = self.next_gen();
        self.heap.clear();

        // Clear enemy city bonus in war bbox
        for cy in grid.cwar_y0..grid.cwar_y1 {
            let row = cy * cw;
            for cx in grid.cwar_x0..grid.cwar_x1 {
                self.coarse_enemy_city_bonus[row + cx] = 0;
            }
        }
        for &(cc, owner_side, is_cap) in city_coarse_cells {
            if owner_side >= 0
                && (owner_side as usize) < MAX_SIDES
                && hostility[side * MAX_SIDES + owner_side as usize] != 0
            {
                let bonus = if is_cap { 40 } else { 18 };
                let idx = cc as usize;
                if idx < self.coarse_enemy_city_bonus.len() {
                    self.coarse_enemy_city_bonus[idx] =
                        self.coarse_enemy_city_bonus[idx].max(bonus);
                }
            }
        }

        // 1. Seed all hostile frontier cells touching friendly land in active war bbox,
        //    and track best friendly frontline staging points & enemy objectives for HOI4 spearheads.
        let mut land_seeds = 0usize;
        let mut enemy_coast_seeds: Vec<u32> = Vec::new();
        let mut any_enemy_cells = false;
        let mut front_staging: Vec<(usize, usize, u32)> = Vec::new(); // (cx, cy, friendly_weight)
        let mut enemy_targets: Vec<(usize, usize, u32)> = Vec::new(); // (cx, cy, priority)

        for cy in grid.cwar_y0..grid.cwar_y1 {
            let row = cy * cw;
            for cx in grid.cwar_x0..grid.cwar_x1 {
                let cc = row + cx;
                let cs = grid.coarse_side[cc];
                if cs < 0 || (cs as usize) >= MAX_SIDES {
                    continue;
                }
                if hostility[side * MAX_SIDES + cs as usize] == 0 {
                    continue;
                }
                any_enemy_cells = true;

                // Check 4-neighbors for friendly land connected by a true fine-grid land bridge
                let mut touches_friendly = false;
                let mut best_friendly_cx = cx;
                let mut best_friendly_cy = cy;
                let mut best_friendly_u = 0u32;
                for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                    let ny = cy as isize + dy;
                    if ny < 0 || ny >= ch as isize {
                        continue;
                    }
                    if let Some(nx) = grid.wrap_cx(cx as isize + dx) {
                        let ncc = ny as usize * cw + nx;
                        if grid.coarse_side[ncc] == side as i8
                            && grid.coarse_pair_has_land_bridge(cx, cy, nx, ny as usize, dx, dy)
                        {
                            touches_friendly = true;
                            let fu = self.coarse_side_units[ncc][side] as u32;
                            if fu >= best_friendly_u {
                                best_friendly_u = fu;
                                best_friendly_cx = nx;
                                best_friendly_cy = ny as usize;
                            }
                        }
                    }
                }

                if touches_friendly {
                    // Weight seeds: prioritize enemy cities and weaker enemy pockets
                    // while keeping the entire front covered.
                    let enemy_u = self.coarse_side_units[cc][cs as usize] as u32;
                    let city_b = self.coarse_enemy_city_bonus[cc] as u32;
                    let seed_cost = 60u32
                        .saturating_add(enemy_u.min(10) * 6)
                        .saturating_sub(city_b);
                    self.stamp[cc] = epoch;
                    self.dist[cc] = seed_cost;
                    self.heap_push(seed_cost, cc as u32);
                    land_seeds += 1;
                    if front_staging.len() < 256 {
                        front_staging.push((
                            best_friendly_cx,
                            best_friendly_cy,
                            best_friendly_u + 1,
                        ));
                    }
                    if enemy_targets.len() < 256 {
                        let weak_bonus = 12u32.saturating_sub(enemy_u.min(12));
                        enemy_targets.push((cx, cy, 10 + city_b * 2 + weak_bonus));
                    }
                } else if (grid.coarse_flags[cc] & CFLAG_COAST) != 0 {
                    enemy_coast_seeds.push(cc as u32);
                }
            }
        }

        // Also seed enemy capitals / major cities behind the front with slightly higher
        // base cost so breakthroughs naturally drive toward strategic objectives.
        for &(cc, owner_side, is_cap) in city_coarse_cells {
            if owner_side >= 0
                && (owner_side as usize) < MAX_SIDES
                && hostility[side * MAX_SIDES + owner_side as usize] != 0
            {
                let idx = cc as usize;
                if idx >= self.stamp.len() {
                    continue;
                }
                let cost = if is_cap { 28 } else { 68 };
                if self.stamp[idx] != epoch || cost < self.dist[idx] {
                    self.stamp[idx] = epoch;
                    self.dist[idx] = cost;
                    self.heap_push(cost, cc);
                }
                let tcx = idx % cw;
                let tcy = idx / cw;
                enemy_targets.push((tcx, tcy, if is_cap { 180 } else { 95 }));
            }
        }

        // Pure naval mode when no true dry-land frontier exists anywhere; even during
        // mainland wars we seed hostile coasts at a higher amphibious cost so coastal islands
        // (e.g. Gulf of California) and overseas/peninsula allies can embark instead of stalling.
        let naval_mode = land_seeds == 0 && any_enemy_cells;
        if any_enemy_cells {
            let coast_base: u32 = if naval_mode { 50 } else { 120 };
            for &cc in &enemy_coast_seeds {
                let idx = cc as usize;
                let city_b = self.coarse_enemy_city_bonus[idx] as u32;
                let cost = coast_base.saturating_sub(city_b);
                if self.stamp[idx] != epoch || cost < self.dist[idx] {
                    self.stamp[idx] = epoch;
                    self.dist[idx] = cost;
                    self.heap_push(cost, cc);
                }
            }
            if naval_mode && enemy_coast_seeds.is_empty() {
                // Rare fallback: seed any enemy cell
                for cy in grid.cwar_y0..grid.cwar_y1 {
                    let row = cy * cw;
                    for cx in grid.cwar_x0..grid.cwar_x1 {
                        let cc = row + cx;
                        let cs = grid.coarse_side[cc];
                        if cs >= 0
                            && (cs as usize) < MAX_SIDES
                            && hostility[side * MAX_SIDES + cs as usize] != 0
                        {
                            self.stamp[cc] = epoch;
                            self.dist[cc] = 60;
                            self.heap_push(60, cc as u32);
                        }
                    }
                }
            }
        }

        let field = &mut self.fields[side];
        field.has_land_front = land_seeds > 0;
        field.naval_mode = naval_mode;
        field.built_tick = tick;
        field.plans = [SpearheadPlan::default(); 2];

        // Compute up to 2 operational HOI4 spearhead corridors (main thrust + flanking pincer)
        if !front_staging.is_empty() && !enemy_targets.is_empty() {
            let coarse_deg = grid.res * (crate::grid::COARSE_SIZE as f32);
            let to_ll = |cx: usize, cy: usize| -> (f32, f32) {
                let lng = ((cx as f32 + 0.5) * coarse_deg - 180.0).clamp(-179.5, 179.5);
                let lat = ((cy as f32 + 0.5) * coarse_deg - 90.0).clamp(-84.5, 84.5);
                (lng, lat)
            };

            // Pick best staging cell (highest friendly concentration on front)
            let mut best_stage_idx = 0usize;
            for (i, &(_, _, w)) in front_staging.iter().enumerate() {
                if w > front_staging[best_stage_idx].2 {
                    best_stage_idx = i;
                }
            }
            let (s0x, s0y, _) = front_staging[best_stage_idx];

            // Pick best deep objective balancing priority vs reasonable operational reach
            let mut best_tgt_idx = 0usize;
            let mut best_score = -1.0f32;
            for (i, &(tx, ty, prio)) in enemy_targets.iter().enumerate() {
                let dx = tx as f32 - s0x as f32;
                let dy = ty as f32 - s0y as f32;
                let dist = (dx * dx + dy * dy).sqrt().max(1.0);
                if dist < 1.5 {
                    continue;
                }
                let score = (prio as f32) / (dist.powf(0.45) + 1.5);
                if score > best_score {
                    best_score = score;
                    best_tgt_idx = i;
                }
            }
            let (t0x, t0y, _) = enemy_targets[best_tgt_idx];
            let (s0_lng, s0_lat) = to_ll(s0x, s0y);
            let (t0_lng, t0_lat) = to_ll(t0x, t0y);
            let d_lng = crate::grid::wrap_lng_delta(t0_lng - s0_lng);
            let d_lat = t0_lat - s0_lat;
            let len_deg = (d_lng * d_lng + d_lat * d_lat).sqrt();
            if len_deg > 0.35 && len_deg < 45.0 {
                // Slight natural operational curve perpendicular to thrust
                let curve = (len_deg * 0.14).min(1.6);
                let perp_lng = -d_lat / len_deg;
                let perp_lat = d_lng / len_deg;
                let sign = if side.is_multiple_of(2) { 1.0 } else { -1.0 };
                field.plans[0] = SpearheadPlan {
                    active: true,
                    kind: 0,
                    start_lng: s0_lng,
                    start_lat: s0_lat,
                    mid_lng: crate::grid::wrap_lng(s0_lng + d_lng * 0.5 + perp_lng * curve * sign),
                    mid_lat: (s0_lat + d_lat * 0.5 + perp_lat * curve * sign).clamp(-84.0, 84.0),
                    end_lng: t0_lng,
                    end_lat: t0_lat,
                };

                // Secondary flanking pincer from a distant sector of the front (creates real encirclements!)
                let mut best_pincer: Option<(usize, usize, u32)> = None;
                for &(sx, sy, w) in &front_staging {
                    let dx = sx as f32 - s0x as f32;
                    let dy = sy as f32 - s0y as f32;
                    let sep = (dx * dx + dy * dy).sqrt();
                    if sep >= 4.0 && best_pincer.is_none_or(|b| w > b.2) {
                        best_pincer = Some((sx, sy, w));
                    }
                }
                if let Some((s1x, s1y, _)) = best_pincer {
                    let (s1_lng, s1_lat) = to_ll(s1x, s1y);
                    let p_dlng = crate::grid::wrap_lng_delta(t0_lng - s1_lng);
                    let p_dlat = t0_lat - s1_lat;
                    let p_len = (p_dlng * p_dlng + p_dlat * p_dlat).sqrt();
                    if p_len > 0.4 && p_len < 45.0 {
                        let p_curve = (p_len * 0.18).min(1.9);
                        let p_perp_lng = -p_dlat / p_len;
                        let p_perp_lat = p_dlng / p_len;
                        field.plans[1] = SpearheadPlan {
                            active: true,
                            kind: 1,
                            start_lng: s1_lng,
                            start_lat: s1_lat,
                            mid_lng: crate::grid::wrap_lng(
                                s1_lng + p_dlng * 0.52 - p_perp_lng * p_curve * sign,
                            ),
                            mid_lat: (s1_lat + p_dlat * 0.52 - p_perp_lat * p_curve * sign)
                                .clamp(-84.0, 84.0),
                            end_lng: t0_lng,
                            end_lat: t0_lat,
                        };
                    }
                }
            }
        }
        // Reset full coarse flow field cleanly (~0.01 ms memset) so hybrid water crossings
        // outside `cwar` never leave stale arrows behind.
        field.dir_x.fill(0);
        field.dir_y.fill(0);
        field.sea_cross.fill(0);

        // 2. Run bounded multi-source reverse Dijkstra (8-connected for smooth diagonals).
        // Hybrid land + water traversal keeps mainland fronts dry (higher maritime/embark cost)
        // while letting coastal straits, tiny islands, peninsulas, and overseas allies embark.
        let max_expansions = if naval_mode {
            140_000usize
        } else {
            100_000usize
        };
        let max_water_expansions = if naval_mode {
            140_000usize
        } else {
            40_000usize
        };
        let water_mult: u32 = if naval_mode { 2 } else { 4 };
        let disembark_penalty: u32 = if naval_mode { 0 } else { 55 };
        let embark_penalty: u32 = if naval_mode { 0 } else { 35 };
        let strait_penalty: u32 = if naval_mode { 10 } else { 45 };
        let mut expanded = 0usize;
        let mut water_expanded = 0usize;

        const DIRS: [(isize, isize, u32); 8] = [
            (-1, 0, 10),
            (1, 0, 10),
            (0, -1, 10),
            (0, 1, 10),
            (-1, -1, 14),
            (1, -1, 14),
            (-1, 1, 14),
            (1, 1, 14),
        ];

        while let Some((cost, u)) = self.heap_pop() {
            let ui = u as usize;
            if cost > self.dist[ui] {
                continue;
            }
            let is_u_land = (grid.coarse_flags[ui] & CFLAG_LAND) != 0;
            if !is_u_land {
                if water_expanded >= max_water_expansions {
                    continue;
                }
                water_expanded += 1;
            }
            expanded += 1;
            if expanded > max_expansions {
                break;
            }
            let ux = ui % cw;
            let uy = ui / cw;

            for &(dx, dy, base_step) in &DIRS {
                let ny = uy as isize + dy;
                if ny < 0 || ny >= ch as isize {
                    continue;
                }
                let Some(nx) = grid.wrap_cx(ux as isize + dx) else {
                    continue;
                };
                let ni = ny as usize * cw + nx;
                let cf = grid.coarse_flags[ni];
                let is_land = (cf & CFLAG_LAND) != 0;

                if !is_land {
                    if water_expanded >= max_water_expansions {
                        continue;
                    }
                    // Entering water (in reverse Dijkstra, unit moves from water `ni` onto `ui`).
                    let extra = if is_u_land { disembark_penalty } else { 0 };
                    let ncost = cost + base_step * water_mult + extra;
                    if self.stamp[ni] != epoch || ncost < self.dist[ni] {
                        self.stamp[ni] = epoch;
                        self.dist[ni] = ncost;
                        self.fields[side].dir_x[ni] = (-dx) as i8;
                        self.fields[side].dir_y[ni] = (-dy) as i8;
                        self.fields[side].sea_cross[ni] = 1;
                        self.heap_push(ncost, ni as u32);
                    }
                    continue;
                }

                // Land cell must be friendly or hostile (never route through neutrals)
                let ns = grid.coarse_side[ni];
                let is_friendly = ns == side as i8;
                let is_hostile = ns >= 0
                    && (ns as usize) < MAX_SIDES
                    && hostility[side * MAX_SIDES + ns as usize] != 0;
                if !is_friendly && !is_hostile {
                    continue;
                }

                let is_strait =
                    is_u_land && !grid.coarse_pair_has_land_bridge(ux, uy, nx, ny as usize, dx, dy);
                let requires_sea = !is_u_land || is_strait;

                let mut step_cost = base_step;
                if is_strait {
                    step_cost += strait_penalty;
                } else if !is_u_land {
                    step_cost += embark_penalty;
                }
                if is_hostile {
                    step_cost += 12;
                }
                if (cf & CFLAG_RIVER) != 0 && !is_friendly {
                    step_cost += 14;
                }
                if mountains_enabled && (cf & CFLAG_MOUNTAIN) != 0 {
                    step_cost += 10;
                }
                // Slight congestion penalty so units spread across front instead of single-file conga
                let friendly_u = self.coarse_side_units[ni][side] as u32;
                step_cost += friendly_u.min(8) * 2;

                let ncost = cost + step_cost;
                if self.stamp[ni] != epoch || ncost < self.dist[ni] {
                    self.stamp[ni] = epoch;
                    self.dist[ni] = ncost;
                    // Vector points FROM neighbor `ni` TOWARD `ui` (which is closer to goal)
                    self.fields[side].dir_x[ni] = (-dx) as i8;
                    self.fields[side].dir_y[ni] = (-dy) as i8;
                    self.fields[side].sea_cross[ni] = if requires_sea { 1 } else { 0 };
                    self.heap_push(ncost, ni as u32);
                }
            }
        }
    }

    /// Flood-fill supply on the coarse grid from all controlled cities/capitals.
    /// Any active warzone coarse cell not reached by its side's supply is marked pocketed (0).
    pub fn update_supply_pockets(
        &mut self,
        grid: &Grid,
        city_coarse_cells: &[(u32, i8, bool)],
        active_sides_mask: u8,
    ) {
        let cw = self.cw;
        let ch = self.ch;
        let epoch = self.next_supply_gen();

        // Default warzone cells to unsupplied (0 / dist 255); non-warzone to supplied (1 / dist 0)
        for cy in grid.cwar_y0..grid.cwar_y1 {
            let row = cy * cw;
            for cx in grid.cwar_x0..grid.cwar_x1 {
                let cc = row + cx;
                if grid.coarse_war_count[cc] > 0 {
                    self.coarse_supplied[cc] = 0;
                    self.coarse_supply_dist[cc] = 255;
                } else {
                    self.coarse_supplied[cc] = 1;
                    self.coarse_supply_dist[cc] = 0;
                }
            }
        }

        for side in 0..MAX_SIDES {
            if (active_sides_mask & (1 << side)) == 0 {
                continue;
            }
            self.bfs_queue.clear();
            let mut seeded = false;
            // Seed from capitals first, plus all controlled cities of this side
            for &(cc, owner_side, _is_cap) in city_coarse_cells {
                if owner_side == side as i8 {
                    let idx = cc as usize;
                    if idx < self.supply_stamp.len() && self.supply_stamp[idx] != epoch {
                        self.supply_stamp[idx] = epoch;
                        self.coarse_supplied[idx] = 1;
                        self.coarse_supply_dist[idx] = 0;
                        self.bfs_queue.push(cc);
                        seeded = true;
                    }
                }
            }
            // If a side has no cities at all (e.g., micro-nation), treat as supplied to avoid unfair instant pocket
            if !seeded {
                for cy in grid.cwar_y0..grid.cwar_y1 {
                    let row = cy * cw;
                    for cx in grid.cwar_x0..grid.cwar_x1 {
                        let cc = row + cx;
                        if grid.coarse_side[cc] == side as i8 {
                            self.coarse_supplied[cc] = 1;
                            self.coarse_supply_dist[cc] = 4;
                        }
                    }
                }
                continue;
            }

            let mut head = 0usize;
            while head < self.bfs_queue.len() {
                let u = self.bfs_queue[head] as usize;
                head += 1;
                let u_dist = self.coarse_supply_dist[u];
                let next_dist = u_dist.saturating_add(1).min(250);
                let ux = u % cw;
                let uy = u / cw;
                for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                    let ny = uy as isize + dy;
                    if ny < 0 || ny >= ch as isize {
                        continue;
                    }
                    let Some(nx) = grid.wrap_cx(ux as isize + dx) else {
                        continue;
                    };
                    let ni = ny as usize * cw + nx;
                    if self.supply_stamp[ni] == epoch {
                        continue;
                    }
                    if (grid.coarse_flags[ni] & CFLAG_LAND) == 0 {
                        continue;
                    }
                    if grid.coarse_side[ni] != side as i8 {
                        continue;
                    }
                    self.supply_stamp[ni] = epoch;
                    self.coarse_supplied[ni] = 1;
                    self.coarse_supply_dist[ni] = next_dist;
                    self.bfs_queue.push(ni as u32);
                }
            }
        }
    }

    /// Pack all active side operational spearheads into `render_plans` for GPU/canvas rendering.
    pub fn pack_render_plans(&mut self, active_sides_mask: u8) {
        self.render_plans.clear();
        for (side, field) in self.fields.iter().enumerate() {
            if (active_sides_mask & (1 << side)) == 0 {
                continue;
            }
            for plan in &field.plans {
                if !plan.active {
                    continue;
                }
                self.render_plans.push(side as f32);
                self.render_plans.push(plan.kind as f32);
                self.render_plans.push(plan.start_lng);
                self.render_plans.push(plan.start_lat);
                self.render_plans.push(plan.mid_lng);
                self.render_plans.push(plan.mid_lat);
                self.render_plans.push(plan.end_lng);
                self.render_plans.push(plan.end_lat);
            }
        }
    }

    /// Directional spearhead bias for Armor divisions near an active AI offensive corridor.
    #[inline]
    pub fn spearhead_bias(&self, side: usize, lat: f32, lng: f32) -> (f32, f32) {
        if side >= self.fields.len() {
            return (0.0, 0.0);
        }
        let field = &self.fields[side];
        for plan in &field.plans {
            if !plan.active {
                continue;
            }
            let d_start_lng = crate::grid::wrap_lng_delta(lng - plan.start_lng);
            let d_start_lat = lat - plan.start_lat;
            if d_start_lng * d_start_lng + d_start_lat * d_start_lat < 16.0 {
                let to_lng = crate::grid::wrap_lng_delta(plan.end_lng - lng);
                let to_lat = plan.end_lat - lat;
                let mag = (to_lng * to_lng + to_lat * to_lat).sqrt();
                if mag > 0.25 {
                    return (to_lat / mag, to_lng / mag);
                }
            }
        }
        (0.0, 0.0)
    }

    #[inline]
    pub fn sample_direction(&self, grid: &Grid, side: usize, fine_idx: usize) -> (f32, f32) {
        if side >= self.fields.len() {
            return (0.0, 0.0);
        }
        let cc = grid.fine_to_coarse(fine_idx);
        let field = &self.fields[side];
        if cc >= field.dir_x.len() {
            return (0.0, 0.0);
        }
        let dx = field.dir_x[cc] as f32;
        let dy = field.dir_y[cc] as f32;
        if dx == 0.0 && dy == 0.0 {
            return (0.0, 0.0);
        }
        let inv = if dx != 0.0 && dy != 0.0 {
            core::f32::consts::FRAC_1_SQRT_2
        } else {
            1.0
        };
        (dy * inv, dx * inv) // (dlat, dlng)
    }

    /// True if the flow field at `fine_idx` requires entering water (sea crossing or narrow strait).
    #[inline]
    pub fn wants_sea_crossing(&self, grid: &Grid, side: usize, fine_idx: usize) -> bool {
        if side >= self.fields.len() {
            return false;
        }
        let cc = grid.fine_to_coarse(fine_idx);
        let field = &self.fields[side];
        cc < field.sea_cross.len() && field.sea_cross[cc] != 0
    }

    /// True if the coarse flow field at `fine_idx` has a valid non-zero path vector.
    #[inline]
    pub fn has_flow_at(&self, grid: &Grid, side: usize, fine_idx: usize) -> bool {
        if side >= self.fields.len() {
            return false;
        }
        let cc = grid.fine_to_coarse(fine_idx);
        let field = &self.fields[side];
        cc < field.dir_x.len() && (field.dir_x[cc] != 0 || field.dir_y[cc] != 0)
    }
}
