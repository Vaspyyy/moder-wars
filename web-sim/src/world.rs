//! Top-level simulation world, tick execution, combat, capture, recruitment,
//! diplomacy/capitulation, bombs/explosions, and packed HUD/event outputs.

use crate::ai::AiNavigator;
use crate::grid::{FLAG_LAND, FLAG_WARZONE, Grid, MAX_SIDES, wrap_lng, wrap_lng_delta};
use crate::rng::Rng;
use crate::units::{
    SPATIAL_H, SPATIAL_W, UNIT_FLAG_ALPENJAGER, UNIT_FLAG_AT_SEA, UNIT_FLAG_DEAD,
    UNIT_FLAG_ENCIRCLED, UNIT_FLAG_IN_BATTLE, UNIT_FLAG_NAVAL_TRANSPORT, UNIT_KIND_AMPHIBIOUS,
    UNIT_KIND_ARMOR, UNIT_KIND_ARTILLERY, UNIT_KIND_INFANTRY, Units,
};

/// Logical tick rate: 30 Hz at 1x speed (2x step scale vs legacy 60 Hz) for smooth continuous border updates.
pub const TICKS_PER_SECOND: f32 = 30.0;
pub const STEP_SCALE: f32 = 2.0;

// Config flags bitmask
pub const CFG_MOUNTAINS: u32 = 1 << 0;
pub const CFG_BOMBS_DISABLED: u32 = 1 << 1;
pub const CFG_PEACE_DISABLED: u32 = 1 << 2;

// Event types emitted in `events: Vec<i32>` (stride = 4: [type, a, b, c])
pub const EVENT_CAPITULATION: i32 = 1; // a = country_id, b = old_side, c = winner_side
pub const EVENT_WAR_OVER: i32 = 2; // a = treaty_type (1=FULL_CAP, 2=WHITE_PEACE), b = winner_side
pub const EVENT_EXPLOSION: i32 = 3; // a = lat*1000, b = lng*1000
pub const EVENT_TREATY_OFFER: i32 = 4; // a = proposer_side, b = will_accept (0/1)
pub const EVENT_POCKET_WIPE: i32 = 5; // a = lng*100, b = lat*100, c = captured_men
pub const EVENT_CAPITAL_FALLEN: i32 = 6; // a = country_id, b = new holder country_id, c = holder side
pub const EVENT_SIDE_WAR_END: i32 = 7; // a = treaty_type (1=FULL_CAP, 2=WHITE_PEACE), b = winner_side (-1 if none), c = ended side bitmask

/// Per-side stats stride in `side_stats_out: Vec<f64>`:
/// `[units, soldiers, recruitable, casualties, controlled_cells, cities, war_phase, active]`
pub const SIDE_STATS_STRIDE: usize = 8;

/// Per-country stats stride in `country_stats_out: Vec<u32>`:
/// `[country_id, controlled_cells, occupied_cells, casualties, cities, units, active,
///   industry_pct, fuel_pct, war_support_pct, doctrine, equipment]`
pub const COUNTRY_STATS_STRIDE: usize = 12;

// National military doctrines (AI-chosen, visibly change how a nation fights)
pub const DOCTRINE_DEEP_BATTLE: u8 = 0; // armor-heavy breakthrough spearheads
pub const DOCTRINE_ATTRITION: u8 = 1; // artillery & entrenched defense
pub const DOCTRINE_EXPEDITIONARY: u8 = 2; // amphibious / air-sea power projection
pub const DOCTRINE_GUERRILLA: u8 = 3; // infantry, home-soil resilience, stubborn pockets
pub const DOCTRINE_UNASSIGNED: u8 = 255;

/// Pick a combined-arms archetype for a new brigade from a doctrine's force mix.
pub fn doctrine_pick_kind(doctrine: u8, roll: f32) -> u8 {
    // (infantry, armor, artillery) cumulative thresholds; remainder = amphibious
    let (inf, arm, art) = match doctrine {
        DOCTRINE_DEEP_BATTLE => (0.50, 0.84, 0.96),
        DOCTRINE_ATTRITION => (0.60, 0.70, 0.98),
        DOCTRINE_EXPEDITIONARY => (0.52, 0.68, 0.80),
        DOCTRINE_GUERRILLA => (0.84, 0.88, 0.98),
        _ => (0.64, 0.84, 0.96),
    };
    if roll < inf {
        UNIT_KIND_INFANTRY
    } else if roll < arm {
        UNIT_KIND_ARMOR
    } else if roll < art {
        UNIT_KIND_ARTILLERY
    } else {
        UNIT_KIND_AMPHIBIOUS
    }
}

/// Industrial equipment points consumed to field one new brigade of `kind`.
pub fn equipment_cost(kind: u8) -> f32 {
    match kind {
        UNIT_KIND_ARMOR => 3.0,
        UNIT_KIND_ARTILLERY => 2.0,
        UNIT_KIND_AMPHIBIOUS => 1.5,
        _ => 0.4,
    }
}

#[derive(Clone, Debug)]
pub struct Country {
    pub id: u16,
    pub side: i8,
    /// Last side joined in an unsettled war (-1 once settled), preventing mid-war re-entry
    /// of capitulated nations while allowing them to fight again in later wars.
    pub last_side: i8,
    pub active: bool,
    pub role: u8,     // 0 = OFFENSE, 1 = SUPPORT
    pub strategy: u8, // 0 = BALANCED, 1 = DEFENSIVE, 2 = AGGRESSIVE, 3 = BLITZ, 4 = TURTLE
    pub buff: u8,     // 0 = none, 1 = buff, 2 = super, 3 = godly, 4 = weakened, 5 = crippled
    pub atk_pct: f32,
    pub def_pct: f32,
    pub pop: f64,
    pub initial_cells: u32,
    pub casualties: u64,
    pub unit_count: u32,
    pub city_count: u32,
    pub capital_lost: bool,
    pub capital_fall_tick: u32,
    /// Cached city indices into `World::cities` belonging originally to this country.
    pub own_city_indices: Vec<u32>,
    /// Small sample of land cell indices for fallback spawning (never scans 500k cells!).
    pub spawn_cells: Vec<u32>,
    // --- War economy & doctrine (AI-only, observable in War Overview) ---
    pub doctrine: u8,
    /// Current industrial capacity as % of pre-war base (held + captured cities).
    pub industry: f32,
    pub initial_industry: f64,
    /// Stockpiled equipment points used to field armor/artillery/amphibious brigades.
    pub equipment: f32,
    /// Fuel reserves 0..100 (armor consumes, industry refines).
    pub fuel: f32,
    /// Domestic war support 0..100 (drains with losses/defeats; low = peace overtures, collapse).
    pub war_support: f32,
    pub last_casualties: u64,
}

#[derive(Clone, Debug)]
pub struct City {
    pub cell: u32,
    pub coarse_cell: u32,
    pub lat: f32,
    pub lng: f32,
    pub sovereign_id: u16,
    pub pop: u32,
    pub is_capital: bool,
}

#[derive(Clone, Debug)]
pub struct Base {
    pub lat: f32,
    pub lng: f32,
    pub side: u8,
}

#[derive(Clone, Debug)]
pub struct Bomb {
    pub start_lat: f32,
    pub start_lng: f32,
    pub target_lat: f32,
    pub target_lng: f32,
    pub cur_lat: f32,
    pub cur_lng: f32,
    pub progress: f32,
    pub peak_alt: f32,
    pub side: u8,
}

#[derive(Clone, Debug)]
pub struct Explosion {
    pub lat: f32,
    pub lng: f32,
    pub life: u8,
    pub max_radius: f32,
}

pub struct World {
    pub grid: Grid,
    pub units: Units,
    pub ai: AiNavigator,
    pub rng: Rng,

    pub tick: u32,
    pub war_over: bool,
    /// When true, the world never freezes globally on `war_over`; instead independent
    /// hostility components emit `EVENT_SIDE_WAR_END` and side slots recycle via `settle_sides`.
    pub persistent_mode: bool,
    /// Bitmask of sides whose war-end event was already emitted and awaits JS settlement.
    pub pending_settle_mask: u8,
    /// Tick when each side entered `pending_settle_mask` (allows safe re-emit if missed).
    pending_settle_tick: [u32; MAX_SIDES],
    pub config_flags: u32,
    pub war_grace_ticks: u32,
    pub max_units_per_side: u32,
    pub nominal_personnel: f32,
    pub unit_base_health: f32,

    pub side_count: usize,
    pub hostility: [u8; MAX_SIDES * MAX_SIDES],
    pub side_soldiers: [f64; MAX_SIDES],
    pub initial_side_soldiers: [f64; MAX_SIDES],
    pub side_recruitable: [f64; MAX_SIDES],
    pub side_casualties: [f64; MAX_SIDES],
    pub soldiers_per_unit: [f32; MAX_SIDES],
    pub side_unit_counts: [u32; MAX_SIDES],
    pub side_city_counts: [u32; MAX_SIDES],
    pub side_war_phase: [u8; MAX_SIDES], // 0=STALEMATE, 1=ADVANCING, 2=RETREATING, 3=COLLAPSING
    pub side_prev_cells: [u32; MAX_SIDES],
    pub last_capitulation_tick: u32,
    pub last_treaty_tick: u32,
    pub side_start_tick: [u32; MAX_SIDES],
    pub side_last_treaty_tick: [u32; MAX_SIDES],

    pub countries: Vec<Country>,
    /// Lookup from `country_id` -> index in `self.countries` (or `u16::MAX` if absent).
    pub country_slot: Vec<u16>,
    pub cities: Vec<City>,
    /// Fast lookup: is fine cell index a city? (sparse sorted or bitset)
    city_bits: Vec<u64>,
    pub bases: Vec<Base>,
    pub bombs: Vec<Bomb>,
    pub explosions: Vec<Explosion>,

    // Reusable per-tick scratch buffers
    city_coarse_scratch: Vec<(u32, i8, bool)>,
    pub render_bombs: Vec<f32>, // stride 6: [cur_lng, cur_lat, start_lng, start_lat, progress, side]
    pub render_explosions: Vec<f32>, // stride 4: [lng, lat, life_ratio, max_radius]
    pub side_stats_out: Vec<f64>,
    pub country_stats_out: Vec<u32>,
    pub events: Vec<i32>,
    pub day_of_year: u16,
    /// Accumulated casualties per 4x coarse cell for the Casualty Heatmap map mode.
    pub coarse_casualties: Vec<u32>,
    /// Interleaved RG8 buffer (`cw * ch * 2`): R = supply state, G = log casualty heat.
    pub coarse_overlay: Vec<u8>,
    pub coarse_overlay_dirty: bool,
    ai_side_cursor: usize,
    last_pocket_event_tick: u32,
    /// Per-pocket spatial accumulators so simultaneous encirclements across a theater
    /// or across concurrent wars each report their own exact personnel-weighted center.
    pocket_clusters: Vec<PocketCluster>,
    /// Recent emitted `(tick, lat, lng)` positions for local anti-spam cooldown.
    recent_pocket_emits: Vec<(u32, f32, f32)>,
    /// Exchange buffer for `export_continuity` / `import_continuity` (JS handoffs).
    pub continuity_buf: Vec<f64>,
    /// Exchange buffer for `settle_sides` `[cell_idx, new_owner_id, ...]` diffs.
    pub settle_buf: Vec<u32>,
    /// Recently flipped or vacated warzone cell indices queued for local frontline smoothing.
    recent_flipped: Vec<u32>,
    /// Per-cell anti-oscillation cooldown (remaining ticks before hostile splash may re-flip).
    cell_flip_lock: Vec<u8>,
    /// Active indices with `cell_flip_lock[idx] > 0` for O(active) per-tick decay.
    cell_flip_lock_active: Vec<u32>,
    /// Reusable symmetric per-cell capture claim buffers (zero allocations per tick).
    capture_claims: Vec<CaptureClaim>,
    capture_winners: Vec<CaptureWinner>,
    /// Reusable scratch buffers for `smooth_live_frontline`.
    smooth_candidates: Vec<u32>,
    smooth_unit_cells: Vec<(u32, i8)>,
    smooth_pending: Vec<(usize, u16)>,
    /// Per-tick precomputed symmetric combat/movement modifiers (zero allocations per tick).
    unit_dealt_mult: Vec<f32>,
    unit_taken_mult: Vec<f32>,
    unit_speed_mult: Vec<f32>,
    unit_encircled: Vec<u8>,
    unit_friendly_land: Vec<u8>,
    unit_is_super: Vec<u8>,
    unit_engagements: Vec<u8>,
}

#[derive(Clone, Copy)]
struct CaptureClaim {
    cell: u32,
    side: u8,
    direct: bool,
    owner: u16,
    weight: u32,
}

#[derive(Clone, Copy)]
struct CaptureWinner {
    cell: u32,
    side: u8,
    direct: bool,
    owner: u16,
    alive: bool,
}

#[derive(Clone, Copy)]
struct PocketCluster {
    side: u8,
    men: u32,
    weight_lat: f64,
    weight_dlng: f64,
    anchor_lng: f32,
    first_tick: u32,
    last_tick: u32,
}

impl PocketCluster {
    #[inline]
    fn center(&self) -> (f32, f32) {
        let w = (self.men.max(1)) as f64;
        let lat = (self.weight_lat / w) as f32;
        let lng = wrap_lng(self.anchor_lng + (self.weight_dlng / w) as f32);
        (lat, lng)
    }
}

/// Layout version of the continuity buffer exchanged across JS handoffs.
pub const CONTINUITY_VERSION: f64 = 1.0;
const CONTINUITY_HEADER: usize = 6;
const CONTINUITY_SIDE_FIELDS: usize = 6;
const CONTINUITY_COUNTRY_FIELDS: usize = 14;

impl World {
    pub fn new(width: usize, height: usize, grid_res: f32, seed: u64) -> Self {
        let grid = Grid::new(width, height, grid_res);
        let cw = grid.cw;
        let ch = grid.ch;
        let cell_count = width * height;
        Self {
            grid,
            units: Units::new(),
            ai: AiNavigator::new(cw, ch),
            rng: Rng::new(seed),
            tick: 0,
            war_over: false,
            persistent_mode: false,
            pending_settle_mask: 0,
            pending_settle_tick: [0; MAX_SIDES],
            config_flags: CFG_MOUNTAINS,
            war_grace_ticks: 150, // 10s at 15 Hz
            max_units_per_side: 1200,
            nominal_personnel: 1000.0,
            unit_base_health: 100.0,
            side_count: 2,
            hostility: [0; MAX_SIDES * MAX_SIDES],
            side_soldiers: [0.0; MAX_SIDES],
            initial_side_soldiers: [0.0; MAX_SIDES],
            side_recruitable: [0.0; MAX_SIDES],
            side_casualties: [0.0; MAX_SIDES],
            soldiers_per_unit: [1000.0; MAX_SIDES],
            side_unit_counts: [0; MAX_SIDES],
            side_city_counts: [0; MAX_SIDES],
            side_war_phase: [0; MAX_SIDES],
            side_prev_cells: [0; MAX_SIDES],
            last_capitulation_tick: 0,
            last_treaty_tick: 0,
            side_start_tick: [0; MAX_SIDES],
            side_last_treaty_tick: [0; MAX_SIDES],
            countries: Vec::with_capacity(64),
            country_slot: vec![u16::MAX; 1024],
            cities: Vec::with_capacity(2048),
            city_bits: vec![0; cell_count.div_ceil(64)],
            bases: Vec::with_capacity(64),
            bombs: Vec::with_capacity(32),
            explosions: Vec::with_capacity(32),
            city_coarse_scratch: Vec::with_capacity(2048),
            render_bombs: Vec::with_capacity(32 * 6),
            render_explosions: Vec::with_capacity(32 * 4),
            side_stats_out: vec![0.0; MAX_SIDES * SIDE_STATS_STRIDE],
            country_stats_out: Vec::with_capacity(64 * COUNTRY_STATS_STRIDE),
            events: Vec::with_capacity(64),
            day_of_year: 180,
            coarse_casualties: vec![0; cw * ch],
            coarse_overlay: vec![0; cw * ch * 2],
            coarse_overlay_dirty: true,
            ai_side_cursor: 0,
            last_pocket_event_tick: 0,
            pocket_clusters: Vec::with_capacity(16),
            recent_pocket_emits: Vec::with_capacity(16),
            continuity_buf: Vec::new(),
            settle_buf: Vec::new(),
            recent_flipped: Vec::with_capacity(512),
            cell_flip_lock: vec![0; cell_count],
            cell_flip_lock_active: Vec::with_capacity(1024),
            capture_claims: Vec::with_capacity(2048),
            capture_winners: Vec::with_capacity(512),
            smooth_candidates: Vec::with_capacity(2048),
            smooth_unit_cells: Vec::with_capacity(4096),
            smooth_pending: Vec::with_capacity(256),
            unit_dealt_mult: Vec::with_capacity(4096),
            unit_taken_mult: Vec::with_capacity(4096),
            unit_speed_mult: Vec::with_capacity(4096),
            unit_encircled: Vec::with_capacity(4096),
            unit_friendly_land: Vec::with_capacity(4096),
            unit_is_super: Vec::with_capacity(4096),
            unit_engagements: Vec::with_capacity(4096),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_country(
        &mut self,
        id: u16,
        side: i8,
        role: u8,
        strategy: u8,
        buff: u8,
        atk_pct: f32,
        def_pct: f32,
        pop: f64,
        initial_cells: u32,
    ) {
        let uid = id as usize;
        if uid >= self.country_slot.len() {
            self.country_slot.resize(uid + 64, u16::MAX);
        }
        self.grid.ensure_country_capacity(uid);
        self.grid.country_side[uid] = side;
        if side >= 0 && (side as usize) + 1 > self.side_count {
            self.side_count = ((side as usize) + 1).min(MAX_SIDES);
        }

        let slot = self.country_slot[uid];
        if slot == u16::MAX {
            let new_slot = self.countries.len() as u16;
            self.country_slot[uid] = new_slot;
            self.countries.push(Country {
                id,
                side,
                last_side: side,
                active: side >= 0,
                role,
                strategy,
                buff,
                atk_pct,
                def_pct,
                pop,
                initial_cells,
                casualties: 0,
                unit_count: 0,
                city_count: 0,
                capital_lost: false,
                capital_fall_tick: 0,
                own_city_indices: Vec::new(),
                spawn_cells: Vec::new(),
                doctrine: DOCTRINE_UNASSIGNED,
                industry: 100.0,
                initial_industry: 0.0,
                equipment: 0.0,
                fuel: 100.0,
                war_support: 75.0,
                last_casualties: 0,
            });
        } else {
            let c = &mut self.countries[slot as usize];
            c.side = side;
            if side >= 0 {
                c.last_side = side;
            }
            c.active = side >= 0;
            c.role = role;
            c.strategy = strategy;
            c.buff = buff;
            c.atk_pct = atk_pct;
            c.def_pct = def_pct;
            c.pop = pop;
            if initial_cells > 0 {
                c.initial_cells = initial_cells;
            }
        }
    }

    pub fn set_country_runtime(
        &mut self,
        id: u16,
        role: u8,
        strategy: u8,
        buff: u8,
        atk_pct: f32,
        def_pct: f32,
    ) {
        let uid = id as usize;
        if uid < self.country_slot.len() {
            let slot = self.country_slot[uid];
            if slot != u16::MAX {
                let c = &mut self.countries[slot as usize];
                c.role = role;
                c.strategy = strategy;
                c.buff = buff;
                c.atk_pct = atk_pct;
                c.def_pct = def_pct;
            }
        }
    }

    pub fn set_hostile(&mut self, a: usize, b: usize, hostile: bool) {
        if a < MAX_SIDES && b < MAX_SIDES && a != b {
            let v = if hostile { 1 } else { 0 };
            if hostile {
                let a_was_idle = !self.side_has_any_hostile(a);
                let b_was_idle = !self.side_has_any_hostile(b);
                self.side_count = self.side_count.max(a.max(b) + 1);
                self.pending_settle_mask &= !((1u8 << a) | (1u8 << b));
                self.war_over = false;
                if a_was_idle {
                    self.side_start_tick[a] = self.tick;
                    self.side_last_treaty_tick[a] = self.tick;
                }
                if b_was_idle {
                    self.side_start_tick[b] = self.tick;
                    self.side_last_treaty_tick[b] = self.tick;
                }
                if self.soldiers_per_unit[a] <= 1.0 {
                    self.soldiers_per_unit[a] = self.nominal_personnel;
                }
                if self.soldiers_per_unit[b] <= 1.0 {
                    self.soldiers_per_unit[b] = self.nominal_personnel;
                }
            }
            self.hostility[a * MAX_SIDES + b] = v;
            self.hostility[b * MAX_SIDES + a] = v;
        }
    }

    #[inline]
    fn side_has_any_hostile(&self, s: usize) -> bool {
        if s >= MAX_SIDES {
            return false;
        }
        let row = s * MAX_SIDES;
        for other in 0..MAX_SIDES {
            if other != s && self.hostility[row + other] != 0 {
                return true;
            }
        }
        false
    }

    #[inline]
    fn has_any_hostility(&self) -> bool {
        self.hostility.iter().any(|&v| v != 0)
    }

    #[inline]
    pub fn are_hostile(&self, a: usize, b: usize) -> bool {
        a < MAX_SIDES && b < MAX_SIDES && a != b && self.hostility[a * MAX_SIDES + b] != 0
    }

    pub fn add_city(&mut self, cell: u32, sovereign_id: u16, pop: u32, is_capital: bool) {
        let idx = cell as usize;
        if idx >= self.grid.len() {
            return;
        }
        let (lat, lng) = self.grid.cell_center(idx);
        let coarse_cell = self.grid.fine_to_coarse(idx) as u32;
        let city_index = self.cities.len() as u32;
        self.cities.push(City {
            cell,
            coarse_cell,
            lat,
            lng,
            sovereign_id,
            pop,
            is_capital,
        });
        self.city_bits[idx >> 6] |= 1u64 << (idx & 63);
        let uid = sovereign_id as usize;
        if uid < self.country_slot.len() {
            let slot = self.country_slot[uid];
            if slot != u16::MAX {
                self.countries[slot as usize]
                    .own_city_indices
                    .push(city_index);
            }
        }
    }

    #[inline]
    fn is_city_cell(&self, idx: usize) -> bool {
        let word = idx >> 6;
        word < self.city_bits.len() && (self.city_bits[word] & (1u64 << (idx & 63))) != 0
    }

    pub fn add_base(&mut self, lat: f32, lng: f32, side: u8) {
        self.bases.push(Base { lat, lng, side });
    }

    pub fn set_side_manpower(
        &mut self,
        side: usize,
        total_soldiers: f64,
        recruitable: f64,
        soldiers_per_unit: f32,
    ) {
        if side < MAX_SIDES {
            self.side_soldiers[side] = total_soldiers;
            self.initial_side_soldiers[side] = total_soldiers;
            self.side_recruitable[side] = recruitable;
            self.soldiers_per_unit[side] = soldiers_per_unit.max(100.0);
        }
    }

    /// Finalize initial setup: compute derived grid counters, coarse grid,
    /// cached spawn cells, initial flow fields, and initial render buffers.
    pub fn finalize_init(&mut self) {
        self.grid.rebuild_derived();

        // Populate initial_cells if unset and collect up to 64 spawn cells per active country
        for c in &mut self.countries {
            c.spawn_cells.clear();
            let uid = c.id as usize;
            if c.initial_cells == 0 && uid < self.grid.country_sovereign_cells.len() {
                c.initial_cells = self.grid.country_sovereign_cells[uid].max(1);
            }
        }

        // Sample spawn cells across war bbox in a single fast pass
        let stride = (((self.grid.war_x1 - self.grid.war_x0)
            * (self.grid.war_y1 - self.grid.war_y0))
            / 40_000)
            .max(1);
        let mut step_counter = 0usize;
        for y in self.grid.war_y0..self.grid.war_y1 {
            let row = y * self.grid.width;
            for x in self.grid.war_x0..self.grid.war_x1 {
                step_counter += 1;
                if !step_counter.is_multiple_of(stride) {
                    continue;
                }
                let idx = row + x;
                if (self.grid.flags[idx] & FLAG_WARZONE) == 0 {
                    continue;
                }
                let cid = self.grid.sovereign[idx] as usize;
                if cid < self.country_slot.len() {
                    let slot = self.country_slot[cid];
                    if slot != u16::MAX {
                        let c = &mut self.countries[slot as usize];
                        if c.spawn_cells.len() < 64 {
                            c.spawn_cells.push(idx as u32);
                        }
                    }
                }
            }
        }

        // Attach cities to countries (in case cities were added before countries)
        for c in &mut self.countries {
            c.own_city_indices.clear();
        }
        for (ci, city) in self.cities.iter().enumerate() {
            let uid = city.sovereign_id as usize;
            if uid < self.country_slot.len() {
                let slot = self.country_slot[uid];
                if slot != u16::MAX {
                    self.countries[slot as usize]
                        .own_city_indices
                        .push(ci as u32);
                }
            }
        }

        // Assign AI national doctrines & seed the pre-war economy
        for c in &mut self.countries {
            Self::seed_doctrine_and_economy(c);
        }
        for city in &self.cities {
            let uid = city.sovereign_id as usize;
            if uid < self.country_slot.len() {
                let slot = self.country_slot[uid];
                if slot != u16::MAX {
                    self.countries[slot as usize].initial_industry +=
                        (city.pop as f64).max(50_000.0);
                }
            }
        }
        // Re-roll starting brigade archetypes to match each nation's doctrine force mix
        for i in 0..self.units.len() {
            if (self.units.flags[i] & UNIT_FLAG_ALPENJAGER) != 0 {
                continue;
            }
            let doctrine = self.country_econ(self.units.country[i]).0;
            if doctrine == DOCTRINE_UNASSIGNED {
                continue;
            }
            let h = (self.units.id[i].wrapping_mul(2_246_822_519) >> 8) & 0xffff;
            let kind = doctrine_pick_kind(doctrine, h as f32 / 65_535.0);
            self.units.set_kind(i, kind);
        }

        self.side_prev_cells = self.grid.side_cells;
        self.units.rebuild_spatial(&self.grid);
        self.refresh_cities_and_coarse_units();
        self.rebuild_all_flow_fields();
        self.pack_coarse_overlay();
        self.units.pack_render_buffer(self.nominal_personnel);
        self.pack_stats();
    }

    fn rebuild_all_flow_fields(&mut self) {
        let mountains = (self.config_flags & CFG_MOUNTAINS) != 0;
        let mut active_mask = 0u8;
        for s in 0..self.side_count.min(MAX_SIDES) {
            if self.grid.side_cells[s] > 0 {
                active_mask |= 1 << s;
                self.ai.rebuild_flow_field(
                    &self.grid,
                    s,
                    &self.hostility,
                    &self.city_coarse_scratch,
                    0,
                    mountains,
                );
            }
        }
        self.ai
            .update_supply_pockets(&self.grid, &self.city_coarse_scratch, active_mask);
    }

    /// Pick a nation's AI doctrine (stable per country) and seed its pre-war economy.
    fn seed_doctrine_and_economy(c: &mut Country) {
        {
            if c.doctrine == DOCTRINE_UNASSIGNED {
                let h = ((c.id as u32).wrapping_mul(2_654_435_761) >> 16) % 100;
                c.doctrine = match c.strategy {
                    3 => DOCTRINE_DEEP_BATTLE,
                    4 => DOCTRINE_ATTRITION,
                    1 => {
                        if c.pop < 12_000_000.0 {
                            DOCTRINE_GUERRILLA
                        } else {
                            DOCTRINE_ATTRITION
                        }
                    }
                    _ => {
                        if c.pop > 0.0 && c.pop < 6_000_000.0 {
                            if h < 50 {
                                DOCTRINE_GUERRILLA
                            } else {
                                DOCTRINE_ATTRITION
                            }
                        } else {
                            let deep_cut = if c.strategy == 2 { 60 } else { 40 };
                            if h < deep_cut {
                                DOCTRINE_DEEP_BATTLE
                            } else if h < deep_cut + 30 {
                                DOCTRINE_ATTRITION
                            } else if h < deep_cut + 48 {
                                DOCTRINE_EXPEDITIONARY
                            } else {
                                DOCTRINE_GUERRILLA
                            }
                        }
                    }
                };
            }
            c.war_support = match c.strategy {
                2 | 3 => 70.0,
                1 | 4 => 82.0,
                _ => 76.0,
            };
            c.fuel = 100.0;
            c.industry = 100.0;
            c.last_casualties = c.casualties;
            let base_prod = Self::equipment_production(c.pop, 1.0);
            c.equipment = base_prod * 45.0;
        }
    }

    /// Engine state that must survive a JS handoff (God Mode, mid-war edits): the war clock,
    /// side manpower pools and every nation's casualties and war economy. Maps and units
    /// travel through the regular handoff; unit archetypes are appended by JS on resume.
    pub fn export_continuity(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(
            CONTINUITY_HEADER
                + MAX_SIDES * CONTINUITY_SIDE_FIELDS
                + 1
                + self.countries.len() * CONTINUITY_COUNTRY_FIELDS,
        );
        out.extend_from_slice(&[
            CONTINUITY_VERSION,
            self.tick as f64,
            self.last_capitulation_tick as f64,
            self.last_treaty_tick as f64,
            self.last_pocket_event_tick as f64,
            MAX_SIDES as f64,
        ]);
        for s in 0..MAX_SIDES {
            out.extend_from_slice(&[
                self.side_soldiers[s],
                self.initial_side_soldiers[s],
                self.side_recruitable[s],
                self.side_casualties[s],
                self.side_prev_cells[s] as f64,
                self.side_war_phase[s] as f64,
            ]);
        }
        out.push(self.countries.len() as f64);
        for c in &self.countries {
            out.extend_from_slice(&[
                c.id as f64,
                c.side as f64,
                if c.active { 1.0 } else { 0.0 },
                c.casualties as f64,
                if c.capital_lost { 1.0 } else { 0.0 },
                c.capital_fall_tick as f64,
                c.doctrine as f64,
                c.industry as f64,
                c.initial_industry,
                c.equipment as f64,
                c.fuel as f64,
                c.war_support as f64,
                c.last_casualties as f64,
                c.initial_cells as f64,
            ]);
        }
        out
    }

    /// Restore `export_continuity` output after `finalize_init` of a resumed war. Optional
    /// trailing data `[unit_count, kind...]` restores unit archetypes in spawn order (a kind
    /// above 3 keeps the doctrine roll, e.g. for units added during the edit). Side membership
    /// comes from the new payload, so edits made during the handoff win. Returns false on a
    /// malformed buffer, leaving the fresh state untouched.
    pub fn import_continuity(&mut self, data: &[f64]) -> bool {
        if data.len() < CONTINUITY_HEADER || data[0] != CONTINUITY_VERSION {
            return false;
        }
        let sides = data[5] as usize;
        let mut at = CONTINUITY_HEADER;
        let sides_end = at + sides * CONTINUITY_SIDE_FIELDS;
        if data.len() <= sides_end {
            return false;
        }
        let countries = data[sides_end] as usize;
        let countries_end = sides_end + 1 + countries * CONTINUITY_COUNTRY_FIELDS;
        if data.len() < countries_end {
            return false;
        }
        self.tick = data[1] as u32;
        self.last_capitulation_tick = data[2] as u32;
        self.last_treaty_tick = data[3] as u32;
        self.last_pocket_event_tick = data[4] as u32;
        for s in 0..sides.min(MAX_SIDES) {
            let f = &data[at..at + CONTINUITY_SIDE_FIELDS];
            self.side_soldiers[s] = f[0];
            self.initial_side_soldiers[s] = f[1];
            self.side_recruitable[s] = f[2];
            self.side_casualties[s] = f[3];
            self.side_prev_cells[s] = f[4] as u32;
            self.side_war_phase[s] = f[5] as u8;
            at += CONTINUITY_SIDE_FIELDS;
        }
        at = sides_end + 1;
        for _ in 0..countries {
            let f = &data[at..at + CONTINUITY_COUNTRY_FIELDS];
            at += CONTINUITY_COUNTRY_FIELDS;
            let uid = f[0] as usize;
            if uid == 0 || uid >= self.country_slot.len() {
                continue;
            }
            let slot = self.country_slot[uid];
            if slot == u16::MAX {
                continue; // capitulated earlier or removed during the edit
            }
            let c = &mut self.countries[slot as usize];
            c.casualties = f[3] as u64;
            c.capital_lost = f[4] != 0.0;
            c.capital_fall_tick = f[5] as u32;
            c.doctrine = f[6] as u8;
            c.industry = f[7] as f32;
            c.initial_industry = f[8];
            c.equipment = f[9] as f32;
            c.fuel = f[10] as f32;
            c.war_support = f[11] as f32;
            c.last_casualties = f[12] as u64;
            if f[13] > 0.0 {
                c.initial_cells = f[13] as u32;
            }
        }
        if data.len() > countries_end && data[countries_end] as usize == self.units.len() {
            let units = data[countries_end] as usize;
            let kinds = &data[countries_end + 1..];
            for (i, &k) in kinds.iter().take(units).enumerate() {
                if i < self.units.len() && (0.0..=3.0).contains(&k) {
                    self.units.set_kind(i, k as u8);
                }
            }
        }
        self.refresh_cities_and_coarse_units();
        self.units.pack_render_buffer(self.nominal_personnel);
        self.pack_stats();
        true
    }

    /// A neutral nation enters the running war on `side` (AI intervention). Its land joins the
    /// war zone, it brings `manpower` reserves and musters a first wave of brigades at once.
    /// Returns the number of brigades mustered; 0 when it cannot join.
    pub fn join_war(&mut self, id: u16, side: usize, pop: f64, manpower: f64) -> u32 {
        if id == 0 || side >= MAX_SIDES || self.war_over {
            return 0;
        }
        let uid = id as usize;
        if uid < self.country_slot.len() {
            let slot = self.country_slot[uid];
            if slot != u16::MAX && self.countries[slot as usize].side >= 0 {
                return 0; // already fighting
            }
            if slot != u16::MAX
                && !self.countries[slot as usize].active
                && self.countries[slot as usize].last_side >= 0
            {
                return 0; // capitulated earlier in an unsettled war
            }
        }
        if self.persistent_mode
            && self.side_unit_counts[side] == 0
            && self.grid.side_cells[side] == 0
        {
            self.side_start_tick[side] = self.tick;
            self.side_last_treaty_tick[side] = self.tick;
        }
        self.pending_settle_mask &= !(1u8 << side);
        self.set_country(id, side as i8, 0, 0, 0, 0.0, 0.0, pop.max(0.0), 0);
        self.grid.rebuild_derived();
        let slot = self.country_slot[uid] as usize;
        let cells = self.grid.country_sovereign_cells[uid];
        if cells == 0 {
            self.countries[slot].active = false;
            self.countries[slot].side = -1;
            self.countries[slot].last_side = -1;
            self.grid.country_side[uid] = -1;
            self.grid.rebuild_derived();
            return 0;
        }
        self.countries[slot].initial_cells = cells;

        // Spawn cells across its territory (one strided pass over the war bbox).
        let area = (self.grid.war_x1 - self.grid.war_x0) * (self.grid.war_y1 - self.grid.war_y0);
        let stride = (area / 40_000).max(1);
        let mut spawn_cells = Vec::new();
        let mut step = 0usize;
        'scan: for y in self.grid.war_y0..self.grid.war_y1 {
            let row = y * self.grid.width;
            for x in self.grid.war_x0..self.grid.war_x1 {
                step += 1;
                if !step.is_multiple_of(stride) {
                    continue;
                }
                let idx = row + x;
                if self.grid.sovereign[idx] == id && self.grid.owner[idx] == id {
                    spawn_cells.push(idx as u32);
                    if spawn_cells.len() >= 64 {
                        break 'scan;
                    }
                }
            }
        }
        let mut own_cities = Vec::new();
        let mut industry = 0.0f64;
        for (ci, city) in self.cities.iter().enumerate() {
            if city.sovereign_id == id {
                own_cities.push(ci as u32);
                let w = (city.pop as f64).max(50_000.0);
                industry += if self.is_core_cell(city.cell as usize, id) {
                    w
                } else {
                    w * 0.5
                };
            }
        }
        own_cities.sort_by(|&a, &b| {
            let ca = &self.cities[a as usize];
            let cb = &self.cities[b as usize];
            cb.is_capital
                .cmp(&ca.is_capital)
                .then_with(|| cb.pop.cmp(&ca.pop))
        });
        {
            let c = &mut self.countries[slot];
            c.spawn_cells = spawn_cells;
            c.own_city_indices = own_cities;
            c.initial_industry = industry;
            c.industry = 100.0;
            c.fuel = 100.0;
            c.war_support = 75.0;
            c.casualties = 0;
            c.last_casualties = 0;
            c.capital_lost = false;
            c.capital_fall_tick = 0;
            c.doctrine = DOCTRINE_UNASSIGNED;
            Self::seed_doctrine_and_economy(c);
        }

        let manpower = manpower.max(0.0);
        self.side_recruitable[side] += manpower;
        self.side_soldiers[side] += manpower;
        self.initial_side_soldiers[side] += manpower;

        // First wave: staged readiness (35% deploys immediately around capital & major cities;
        // remaining 65% mobilizes via dynamic city recruitment waves).
        let spu = self.soldiers_per_unit[side].max(self.nominal_personnel);
        self.soldiers_per_unit[side] = spu;
        let room = self
            .max_units_per_side
            .saturating_sub(self.side_unit_counts[side]);
        let wave = (((manpower * 0.35) / spu as f64) as u32)
            .clamp(3, 48)
            .min(room);
        let mut positions: Vec<usize> = Vec::new();
        for &ci in &self.countries[slot].own_city_indices {
            let cell = self.cities[ci as usize].cell as usize;
            if self.grid.owner[cell] == id {
                positions.push(cell);
            }
        }
        positions.extend(self.countries[slot].spawn_cells.iter().map(|&c| c as usize));
        let doctrine = self.countries[slot].doctrine;
        let mut mustered = 0u32;
        if !positions.is_empty() {
            for k in 0..wave {
                if self.side_recruitable[side] < spu as f64 {
                    break;
                }
                let cell = positions[(k as usize * 7) % positions.len()];
                let (lat, lng) = self.grid.cell_center(cell);
                let mut kind = doctrine_pick_kind(doctrine, self.rng.next_f32());
                if self.countries[slot].equipment < equipment_cost(kind) {
                    kind = UNIT_KIND_INFANTRY;
                }
                self.countries[slot].equipment =
                    (self.countries[slot].equipment - equipment_cost(kind)).max(0.0);
                let personnel = spu.round() as u32;
                self.units.spawn_with_kind(
                    lat,
                    lng,
                    id,
                    side as u8,
                    kind,
                    personnel,
                    self.nominal_personnel,
                    self.unit_base_health,
                    false,
                    60,
                );
                self.side_recruitable[side] =
                    (self.side_recruitable[side] - personnel as f64).max(0.0);
                self.side_unit_counts[side] += 1;
                self.countries[slot].unit_count += 1;
                mustered += 1;
            }
        }

        self.side_prev_cells = self.grid.side_cells;
        self.units.rebuild_spatial(&self.grid);
        self.refresh_cities_and_coarse_units();
        self.rebuild_all_flow_fields();
        mustered
    }

    /// Pack coarse Supply (R) and log-scaled Casualty Heat (G) into `coarse_overlay` (`RG8`).
    pub fn pack_coarse_overlay(&mut self) {
        let cw = self.grid.cw;
        let ln_max = 45_000.0f32.ln();
        for cy in self.grid.cwar_y0..self.grid.cwar_y1 {
            let row = cy * cw;
            for cx in self.grid.cwar_x0..self.grid.cwar_x1 {
                let cc = row + cx;
                let out = cc * 2;
                if self.grid.coarse_war_count[cc] == 0 {
                    self.coarse_overlay[out] = 0;
                    self.coarse_overlay[out + 1] = 0;
                    continue;
                }
                let supply_r = if self.ai.coarse_supplied[cc] == 0 {
                    255u8 // cut off / encircled pocket
                } else {
                    let dist = self.ai.coarse_supply_dist[cc].min(24) as u16;
                    (240u16.saturating_sub(dist * 9)).max(24) as u8
                };
                let cas = self.coarse_casualties[cc];
                let cas_g = if cas == 0 {
                    0u8
                } else {
                    let norm = ((cas as f32 + 1.0).ln() / ln_max).clamp(0.0, 1.0);
                    (norm * 255.0).round() as u8
                };
                self.coarse_overlay[out] = supply_r;
                self.coarse_overlay[out + 1] = cas_g;
            }
        }
        self.coarse_overlay_dirty = true;
    }

    fn refresh_cities_and_coarse_units(&mut self) {
        self.side_city_counts.fill(0);
        for c in &mut self.countries {
            c.city_count = 0;
            c.capital_lost = false;
        }
        self.city_coarse_scratch.clear();
        for city in &self.cities {
            let idx = city.cell as usize;
            let holder_country = self.grid.owner[idx];
            let holder_side = self.grid.side_of_country(holder_country);
            if holder_side >= 0 && (holder_side as usize) < MAX_SIDES {
                self.side_city_counts[holder_side as usize] += 1;
                let h_uid = holder_country as usize;
                if h_uid < self.country_slot.len() {
                    let slot = self.country_slot[h_uid];
                    if slot != u16::MAX {
                        self.countries[slot as usize].city_count += 1;
                    }
                }
            }
            if city.is_capital {
                let sov_uid = city.sovereign_id as usize;
                if sov_uid < self.country_slot.len() {
                    let slot = self.country_slot[sov_uid];
                    if slot != u16::MAX {
                        let c_active = self.countries[slot as usize].active;
                        let c_side = self.countries[slot as usize].side;
                        if c_active
                            && holder_side >= 0
                            && self.are_hostile(c_side as usize, holder_side as usize)
                        {
                            let c = &mut self.countries[slot as usize];
                            if c.capital_fall_tick == 0 {
                                c.capital_fall_tick = self.tick.max(1);
                                if self.tick > 0 {
                                    self.events.extend_from_slice(&[
                                        EVENT_CAPITAL_FALLEN,
                                        city.sovereign_id as i32,
                                        holder_country as i32,
                                        holder_side as i32,
                                    ]);
                                }
                            }
                            c.capital_lost = true;
                        }
                    }
                }
            }
            self.city_coarse_scratch
                .push((city.coarse_cell, holder_side, city.is_capital));
        }
        self.ai
            .count_coarse_units(&self.grid, &self.units.cell_idx, &self.units.side);
    }

    #[inline]
    fn slot_of(&self, country_id: u16) -> Option<usize> {
        let uid = country_id as usize;
        if uid >= self.country_slot.len() {
            return None;
        }
        let slot = self.country_slot[uid];
        if slot == u16::MAX {
            None
        } else {
            Some(slot as usize)
        }
    }

    /// `(doctrine, fuel 0..100, war_support 0..100)` for a country (neutral defaults if unknown).
    #[inline]
    fn country_econ(&self, country_id: u16) -> (u8, f32, f32) {
        match self.slot_of(country_id) {
            Some(s) => {
                let c = &self.countries[s];
                (c.doctrine, c.fuel, c.war_support)
            }
            None => (DOCTRINE_UNASSIGNED, 100.0, 75.0),
        }
    }

    /// Equipment points produced per economy tick (~1 sim-second) at `industry_frac` capacity.
    #[inline]
    fn equipment_production(pop: f64, industry_frac: f32) -> f32 {
        ((pop / 1_000_000.0).max(0.25).sqrt() as f32) * 0.55 * industry_frac.max(0.0)
    }

    #[inline]
    fn country_modifiers(&self, country_id: u16) -> (f32, f32, f32, bool) {
        let uid = country_id as usize;
        if uid >= self.country_slot.len() {
            return (1.0, 1.0, 1.0, false);
        }
        let slot = self.country_slot[uid];
        if slot == u16::MAX {
            return (1.0, 1.0, 1.0, false);
        }
        let c = &self.countries[slot as usize];
        let (mut dealt, mut taken, mut speed) = match c.buff {
            1 => (2.5, 0.6, 1.3),
            2 => (10.0, 0.2, 1.8),
            3 => (40.0, 0.015, 2.2),
            4 => (0.7, 1.4, 0.7),
            5 => (0.4, 2.5, 0.7),
            _ => (1.0, 1.0, 1.0),
        };
        let atk = 1.0 + c.atk_pct * 0.01;
        let def = 1.0 + c.def_pct * 0.01;
        if atk > 0.01 {
            dealt *= atk;
        }
        if def > 0.01 {
            taken /= def;
        }
        if c.capital_lost {
            dealt *= 0.8;
            taken *= 1.15;
            speed *= 0.9;
            // Short shock right after capital falls (~300 ticks = 10s at 30 Hz)
            let since = self.tick.saturating_sub(c.capital_fall_tick);
            if since < 300 {
                let shock = 1.0 - (since as f32 / 300.0);
                dealt *= 1.0 - 0.35 * shock;
                taken *= 1.0 + 0.35 * shock;
                speed *= 1.0 - 0.15 * shock;
            }
        }
        let is_super = c.buff == 1 || c.buff == 2 || c.buff == 3;
        (dealt, taken, speed, is_super)
    }

    #[inline]
    fn apply_damage(&mut self, idx: usize, damage: f32, attacker_country: u16) {
        if damage <= 0.0 || (self.units.flags[idx] & UNIT_FLAG_DEAD) != 0 {
            return;
        }
        let prev_health = self.units.health[idx];
        if prev_health <= 0.0 {
            self.units.flags[idx] |= UNIT_FLAG_DEAD;
            return;
        }
        let eff = damage.min(prev_health);
        let next_health = (prev_health - eff).max(0.0);
        let max_h = self.units.max_health[idx].max(1.0);
        let prev_p = self.units.personnel[idx];
        let cap = self.units.personnel_cap[idx].max(prev_p);
        let next_p = ((cap as f32) * (next_health / max_h)).round().max(0.0) as u32;
        let next_p = next_p.min(prev_p);
        let loss = prev_p - next_p;

        self.units.health[idx] = next_health;
        self.units.personnel[idx] = next_p;
        if next_health <= 0.0 || next_p == 0 {
            self.units.flags[idx] |= UNIT_FLAG_DEAD;
        }

        if loss > 0 {
            let side = self.units.side[idx] as usize;
            if side < MAX_SIDES {
                self.side_casualties[side] += loss as f64;
                self.side_soldiers[side] = (self.side_soldiers[side] - loss as f64).max(0.0);
            }
            let victim_cid = self.units.country[idx] as usize;
            if victim_cid < self.country_slot.len() {
                let slot = self.country_slot[victim_cid];
                if slot != u16::MAX {
                    self.countries[slot as usize].casualties += loss as u64;
                }
            }
            let cidx = self.units.cell_idx[idx];
            if cidx >= 0 {
                if (self.units.flags[idx] & UNIT_FLAG_DEAD) != 0 && self.recent_flipped.len() < 4096
                {
                    self.recent_flipped.push(cidx as u32);
                }
                let cc = self.grid.fine_to_coarse(cidx as usize);
                if cc < self.coarse_casualties.len() {
                    self.coarse_casualties[cc] = self.coarse_casualties[cc].saturating_add(loss);
                }
            }
            let _ = attacker_country;
        }
    }

    /// Run `count` logical simulation ticks (30 Hz at 1x speed).
    /// Events accumulate until explicitly drained via `mw_clear_events()` (or `w.events.clear()`)
    /// so multi-step worker turns at high speed never drop capitulations, peace offers, or war ends.
    pub fn step_ticks(&mut self, count: u32) -> usize {
        for _ in 0..count {
            if self.war_over {
                break;
            }
            self.step_one();
        }
        // Bound explosion audio events if a caller runs many steps without draining.
        if self.events.len() > 2048 {
            let mut kept = Vec::with_capacity(512);
            for ev in self.events.as_chunks::<4>().0 {
                if ev[0] != EVENT_EXPLOSION {
                    kept.extend_from_slice(ev);
                }
            }
            self.events = kept;
        }
        self.units.pack_render_buffer(self.nominal_personnel);
        self.pack_bombs_and_explosions();
        self.pack_stats();
        self.events.len() / 4
    }

    fn step_one(&mut self) {
        self.tick += 1;
        if self.persistent_mode
            && !self.has_any_hostility()
            && self.units.is_empty()
            && self.bombs.is_empty()
            && self.explosions.is_empty()
        {
            // Peacetime fast path: keep the clock ticking with virtually zero CPU cost.
            return;
        }
        let mountains = (self.config_flags & CFG_MOUNTAINS) != 0;
        let in_grace = self.tick < self.war_grace_ticks;

        // 0. Decay active per-cell anti-oscillation cooldowns in O(recently flipped cells).
        self.decay_cell_flip_locks();
        self.capture_claims.clear();

        // 1. Rebuild flat counting-sort spatial grid & cache cell indices
        self.units.rebuild_spatial(&self.grid);

        // Count active units per side & country in one linear pass
        self.side_unit_counts.fill(0);
        for c in &mut self.countries {
            c.unit_count = 0;
        }
        let n_units = self.units.len();
        for i in 0..n_units {
            let s = self.units.side[i] as usize;
            if s < MAX_SIDES {
                self.side_unit_counts[s] += 1;
            }
            let cid = self.units.country[i] as usize;
            if cid < self.country_slot.len() {
                let slot = self.country_slot[cid];
                if slot != u16::MAX {
                    self.countries[slot as usize].unit_count += 1;
                }
            }
        }

        // 2. Staggered coarse-grid AI flow field & supply pocket updates
        let refresh_ai = self.tick.is_multiple_of(8);
        let refresh_supply = self.tick.is_multiple_of(30);
        if refresh_ai || refresh_supply {
            self.refresh_cities_and_coarse_units();
        }
        if refresh_supply {
            let mut active_mask = 0u8;
            for s in 0..self.side_count.min(MAX_SIDES) {
                if self.grid.side_cells[s] > 0 && self.side_unit_counts[s] > 0 {
                    active_mask |= 1 << s;
                }
            }
            self.ai
                .update_supply_pockets(&self.grid, &self.city_coarse_scratch, active_mask);
            self.pack_coarse_overlay();
        }
        if refresh_ai && self.side_count > 0 {
            // Rebuild one active side's flow field per 4 ticks (all sides updated smoothly)
            let sc = self.side_count.min(MAX_SIDES);
            let mut active_mask = 0u8;
            for s in 0..sc {
                if self.grid.side_cells[s] > 0 && self.side_unit_counts[s] > 0 {
                    active_mask |= 1 << s;
                }
            }
            for offset in 0..sc {
                let s = (self.ai_side_cursor + offset) % sc;
                if (active_mask & (1 << s)) != 0 {
                    self.ai.rebuild_flow_field(
                        &self.grid,
                        s,
                        &self.hostility,
                        &self.city_coarse_scratch,
                        self.tick,
                        mountains,
                    );
                    self.ai_side_cursor = (s + 1) % sc;
                    break;
                }
            }
            self.ai.pack_render_plans(active_mask);
        }

        // 3a. Precompute symmetric per-unit combat & movement modifiers so BOTH units (i and j)
        //     apply their full terrain, river, city, entrenchment, doctrine, org, and supply modifiers
        //     regardless of array index order (fixes Side 0 index-order advantage).
        self.units.render_battles.clear();
        let base_speed = 0.0024 * STEP_SCALE;
        let naval_speed = 0.024 * STEP_SCALE;
        // Slower, meatier brigade lethality: Organization breaks before manpower evaporates,
        // letting entrenchment, supply drag, terrain & mobilization waves decide campaigns.
        let combat_base = 0.7 * STEP_SCALE * 0.085;
        let engage_r_sq = 0.30f32 * 0.30;
        let detect_r_sq = 0.85f32 * 0.85;
        let repulse_r_sq = 0.24f32 * 0.24;
        let capture_radius_cells: isize = ((0.24 / self.grid.res).round() as isize).clamp(1, 3);

        self.unit_dealt_mult.resize(n_units, 1.0);
        self.unit_taken_mult.resize(n_units, 1.0);
        self.unit_speed_mult.resize(n_units, 1.0);
        self.unit_encircled.resize(n_units, 0);
        self.unit_friendly_land.resize(n_units, 0);
        self.unit_is_super.resize(n_units, 0);
        self.unit_engagements.clear();
        self.unit_engagements.resize(n_units, 0);

        for i in 0..n_units {
            if (self.units.flags[i] & UNIT_FLAG_DEAD) != 0 {
                continue;
            }
            if self.units.deploy_ticks[i] > 0 {
                self.units.deploy_ticks[i] -= 1;
                continue;
            }
            if self.units.victory_boost[i] > 0 {
                self.units.victory_boost[i] -= 1;
            }

            let lat = self.units.lat[i];
            let lng = self.units.lng[i];
            let side = self.units.side[i] as usize;
            if side >= MAX_SIDES {
                continue;
            }
            let country = self.units.country[i];
            let kind = self.units.kind[i];
            let cidx = self.units.cell_idx[i];
            let at_sea = (self.units.flags[i] & UNIT_FLAG_AT_SEA) != 0;
            let is_alpen = (self.units.flags[i] & UNIT_FLAG_ALPENJAGER) != 0;

            let (mut dealt_mult, mut taken_mult, mut speed_mult, is_super) =
                self.country_modifiers(country);

            // Combined-arms archetype modifiers (Infantry, Armor, Artillery, Amphibious)
            match kind {
                UNIT_KIND_ARMOR => {
                    speed_mult *= 1.38;
                    dealt_mult *= 1.32;
                }
                UNIT_KIND_ARTILLERY => {
                    speed_mult *= 0.80;
                    dealt_mult *= 1.16;
                    taken_mult *= 1.15;
                }
                UNIT_KIND_AMPHIBIOUS => {
                    speed_mult *= 1.06;
                    dealt_mult *= 1.12;
                }
                _ => {
                    // Infantry line-holding resilience
                    taken_mult *= 0.88;
                }
            }

            // Modest breakthrough momentum (avoids runaway chain-wipe snowballing)
            if self.units.victory_boost[i] > 0 {
                dealt_mult *= 1.10;
                speed_mult *= 1.10;
            }

            let mtn = if mountains && !at_sea && cidx >= 0 {
                self.grid.mountain_intensity(cidx as usize)
            } else {
                0.0
            };
            if mtn > 0.0 {
                let mtn_speed_pen = if kind == UNIT_KIND_ARMOR { 0.78 } else { 0.58 };
                speed_mult *= (1.0 - mtn_speed_pen * mtn).max(0.18);
                dealt_mult *= 1.0 - (if kind == UNIT_KIND_ARMOR { 0.45 } else { 0.28 }) * mtn;
                taken_mult *= 1.0
                    - (if kind == UNIT_KIND_INFANTRY {
                        0.46
                    } else {
                        0.34
                    }) * mtn;
            }
            if is_alpen {
                if mtn > 0.0 {
                    speed_mult *= 1.4;
                }
                dealt_mult *= 1.12;
                taken_mult *= 1.0 / 1.12;
            }
            let on_river = !at_sea && cidx >= 0 && self.grid.is_river(cidx as usize);
            let cell_side = if cidx >= 0 {
                self.grid.side_at(cidx as usize)
            } else {
                -1
            };
            let on_friendly_land = !at_sea && cell_side == side as i8;
            let on_sovereign_home =
                on_friendly_land && cidx >= 0 && self.grid.sovereign[cidx as usize] == country;
            let on_core_soil = !at_sea && cidx >= 0 && self.is_core_cell(cidx as usize, country);
            let on_de_jure_home =
                !at_sea && cidx >= 0 && self.grid.de_jure[cidx as usize] == country;
            let on_non_core_sovereign = on_sovereign_home && !on_core_soil;
            if on_sovereign_home && on_core_soil {
                // Full homeland defender advantage on core soil (local knowledge, prepared depots)
                taken_mult *= 0.84;
                let cid_u = country as usize;
                if cid_u < self.country_slot.len() {
                    let slot = self.country_slot[cid_u];
                    if slot != u16::MAX {
                        let initial = self.countries[slot as usize].initial_cells.max(1) as f32;
                        let controlled = self.grid.country_controlled[cid_u] as f32;
                        let retained = (controlled / initial).clamp(0.0, 1.0);
                        if retained < 0.65 {
                            // Defensive desperation surge as invaders push deep into core homeland
                            let desp = ((0.65 - retained) / 0.65).clamp(0.0, 1.0);
                            taken_mult *= 1.0 - 0.18 * desp;
                            dealt_mult *= 1.0 + 0.10 * desp;
                        }
                    }
                }
            } else if on_non_core_sovereign {
                // Unintegrated conquered territory offers weaker defender grit and no desperation surge
                taken_mult *= 0.94;
            } else if on_de_jure_home {
                // Liberating lost de jure homeland boosts morale and offensive push
                taken_mult *= 0.90;
                dealt_mult *= 1.08;
            }
            if on_river && kind != UNIT_KIND_AMPHIBIOUS {
                if on_friendly_land {
                    taken_mult *= 0.62;
                } else {
                    speed_mult *= if kind == UNIT_KIND_ARMOR { 0.56 } else { 0.66 };
                }
            }
            let on_city = !at_sea && cidx >= 0 && self.is_city_cell(cidx as usize);
            if on_city && on_friendly_land {
                taken_mult *= if kind == UNIT_KIND_INFANTRY {
                    0.62
                } else {
                    0.72
                };
            }

            // Entrenchment bonus: dug-in units absorb dramatically more punishment until displaced
            let ent = if on_friendly_land {
                self.units.entrench[i].clamp(0.0, 1.0)
            } else {
                0.0
            };
            if ent > 0.01 {
                taken_mult *= 1.0 - 0.36 * ent;
                dealt_mult *= 1.0 + 0.16 * ent;
            }

            // Seasonal weather effects (winter frost & Rasputitsa mud seasons)
            if !at_sea && lat.abs() > 43.0 {
                let hemi_day = if lat >= 0.0 {
                    self.day_of_year
                } else {
                    (self.day_of_year + 182) % 366
                };
                let is_winter = !(75..=320).contains(&hemi_day);
                let is_mud = (75..=120).contains(&hemi_day) || (280..=320).contains(&hemi_day);
                if is_winter {
                    speed_mult *= if kind == UNIT_KIND_ARMOR { 0.84 } else { 0.90 };
                } else if is_mud && lat.abs() < 64.0 {
                    speed_mult *= if kind == UNIT_KIND_ARMOR { 0.78 } else { 0.92 };
                }
            }

            // National doctrine, fuel logistics & war support modifiers
            let (doctrine, fuel, war_support) = self.country_econ(country);
            match doctrine {
                DOCTRINE_DEEP_BATTLE => {
                    if kind == UNIT_KIND_ARMOR {
                        speed_mult *= 1.12;
                        dealt_mult *= 1.10;
                    }
                }
                DOCTRINE_ATTRITION => {
                    if on_friendly_land {
                        taken_mult *= 0.82;
                    }
                    if kind == UNIT_KIND_ARTILLERY {
                        dealt_mult *= 1.18;
                    }
                    speed_mult *= 0.93;
                }
                DOCTRINE_EXPEDITIONARY => {
                    if kind == UNIT_KIND_AMPHIBIOUS {
                        dealt_mult *= 1.16;
                        speed_mult *= 1.10;
                    }
                }
                DOCTRINE_GUERRILLA if on_friendly_land => {
                    taken_mult *= 0.82;
                    dealt_mult *= 1.08;
                }
                _ => {}
            }
            if kind == UNIT_KIND_ARMOR && fuel < 25.0 {
                let f = (fuel / 25.0).clamp(0.0, 1.0);
                speed_mult *= 0.55 + 0.45 * f;
                dealt_mult *= 0.80 + 0.20 * f;
            }
            let ws_org_mult = 0.55 + 0.45 * (war_support / 100.0).clamp(0.0, 1.0);

            // Coarse supply hub distance & pocket encirclement check
            let mut encircled = false;
            let mut supply_dist: u8 = 0;
            if !at_sea && !is_super && cidx >= 0 {
                let cc = self.grid.fine_to_coarse(cidx as usize);
                if cc < self.ai.coarse_supplied.len() {
                    if self.grid.coarse_side[cc] != side as i8 {
                        // Connected to a friendly line only if an adjacent coarse block is supplied;
                        // otherwise a unit deep inside enemy territory with no corridor is encircled.
                        let cw = self.grid.cw as isize;
                        let ch = self.grid.ch as isize;
                        let bx = (cc % self.grid.cw) as isize;
                        let by = (cc / self.grid.cw) as isize;
                        let mut linked = false;
                        'link: for dy in -1..=1 {
                            let ny = by + dy;
                            if ny < 0 || ny >= ch {
                                continue;
                            }
                            for dx in -1..=1 {
                                if dx == 0 && dy == 0 {
                                    continue;
                                }
                                let nx = if self.grid.wraps {
                                    (bx + dx).rem_euclid(cw)
                                } else {
                                    let tx = bx + dx;
                                    if tx < 0 || tx >= cw {
                                        continue;
                                    }
                                    tx
                                };
                                let ncc = (ny * cw + nx) as usize;
                                if self.grid.coarse_side[ncc] == side as i8
                                    && self.ai.coarse_supplied[ncc] != 0
                                {
                                    linked = true;
                                    break 'link;
                                }
                            }
                        }
                        if linked {
                            supply_dist = 11;
                        } else {
                            encircled = true;
                            supply_dist = 255;
                        }
                    } else if self.ai.coarse_supplied[cc] == 0 {
                        encircled = true;
                        supply_dist = 255;
                    } else {
                        supply_dist = self.ai.coarse_supply_dist[cc];
                    }
                }
            }
            if encircled {
                self.units.flags[i] |= UNIT_FLAG_ENCIRCLED;
                self.units.encircled_ticks[i] = self.units.encircled_ticks[i].saturating_add(1);
                self.units.org[i] = (self.units.org[i] - 0.72).max(0.0);
                let et = self.units.encircled_ticks[i];
                dealt_mult *= 0.35;
                taken_mult *= 2.4;
                if et > 24 {
                    let guerrilla_mult = if doctrine == DOCTRINE_GUERRILLA {
                        0.5
                    } else {
                        1.0
                    };
                    let attr = (0.38 * STEP_SCALE)
                        * (1.0 + (et as f32) * 0.008)
                        * taken_mult
                        * guerrilla_mult;
                    let pre_men = self.units.personnel[i];
                    self.apply_damage(i, attr, 0);
                    if (self.units.flags[i] & UNIT_FLAG_DEAD) != 0 {
                        self.record_pocket_loss(side as u8, lat, lng, pre_men);
                        continue;
                    }
                }
                let (surrender_et, broken_et): (u16, u16) = if doctrine == DOCTRINE_GUERRILLA {
                    (960, 240)
                } else {
                    (480, 90)
                };
                if (et >= surrender_et || (self.units.org[i] <= 0.1 && et >= broken_et))
                    && !in_grace
                {
                    // Mass surrender in sealed pocket!
                    let captured_men = self.units.personnel[i];
                    let rem = self.units.health[i];
                    self.apply_damage(i, rem + 1.0, 0);
                    self.record_pocket_loss(side as u8, lat, lng, captured_men);
                    continue;
                }
            } else {
                self.units.flags[i] &= !UNIT_FLAG_ENCIRCLED;
                self.units.encircled_ticks[i] = 0;
                // Partisan logistics friction on unintegrated non-core territory slows overextended empires.
                let eff_supply_dist = if on_non_core_sovereign {
                    supply_dist.saturating_add(3)
                } else if !on_friendly_land && !on_de_jure_home {
                    supply_dist.saturating_add(2)
                } else {
                    supply_dist
                };
                // Overstretched logistics (>5 coarse hops from friendly city/hub) visibly slows deep offensives
                if eff_supply_dist > 5 {
                    let stretch = ((eff_supply_dist - 5) as f32 * 0.028).min(0.45);
                    speed_mult *= 1.0 - stretch;
                    dealt_mult *= 1.0 - stretch * 0.78;
                }
                // Recover Organization when out of combat and supplied
                if self.tick.saturating_sub(self.units.last_combat_tick[i]) > 4 {
                    let mut rec =
                        0.86 * (1.0 - (eff_supply_dist.min(24) as f32) * 0.024) * ws_org_mult;
                    if on_sovereign_home && on_core_soil {
                        rec *= 1.15;
                    } else if on_de_jure_home {
                        rec *= 1.12;
                    } else if on_non_core_sovereign {
                        rec *= 0.88;
                    }
                    if doctrine == DOCTRINE_GUERRILLA && on_friendly_land {
                        rec *= 1.3;
                    }
                    self.units.org[i] = (self.units.org[i] + rec).min(100.0);
                }
            }
            // Low Organization directly degrades fighting power & tempo (HOI4 style!)
            let org_ratio = self.units.org[i] / 100.0;
            let org_factor = 0.35 + 0.65 * org_ratio;
            dealt_mult *= org_factor;
            if self.units.org[i] < 15.0 {
                speed_mult *= 0.65;
            }

            self.unit_dealt_mult[i] = dealt_mult;
            self.unit_taken_mult[i] = taken_mult;
            self.unit_speed_mult[i] = speed_mult;
            self.unit_encircled[i] = u8::from(encircled);
            self.unit_friendly_land[i] = u8::from(on_friendly_land);
            self.unit_is_super[i] = u8::from(is_super);
        }

        // 3b. Symmetric proximity combat (with frontage width cap), separation, movement,
        //     entrenchment buildup, and territory capture.
        const CROWDING_WEIGHTS: [f32; 4] = [1.0, 0.62, 0.38, 0.25];
        for i in 0..n_units {
            if (self.units.flags[i] & UNIT_FLAG_DEAD) != 0 || self.units.deploy_ticks[i] > 0 {
                continue;
            }
            let lat = self.units.lat[i];
            let lng = self.units.lng[i];
            let side = self.units.side[i] as usize;
            if side >= MAX_SIDES {
                continue;
            }
            let country = self.units.country[i];
            let kind = self.units.kind[i];
            let cidx = self.units.cell_idx[i];
            let at_sea = (self.units.flags[i] & UNIT_FLAG_AT_SEA) != 0;
            let dealt_mult = self.unit_dealt_mult[i];
            let taken_mult = self.unit_taken_mult[i];
            let speed_mult = self.unit_speed_mult[i];
            let encircled = self.unit_encircled[i] != 0;
            let on_friendly_land = self.unit_friendly_land[i] != 0;
            let is_super = self.unit_is_super[i] != 0;

            let unit_engage_r_sq = if kind == UNIT_KIND_ARTILLERY {
                0.56f32 * 0.56
            } else {
                engage_r_sq
            };

            // Scan 3x3 spatial buckets for nearest enemy, proximity combat, and ally separation
            let (sx, sy) = Units::spatial_coords(lat, lng);
            let mut nearest_enemy: i32 = -1;
            let mut nearest_enemy_dsq = detect_r_sq;
            let mut rep_lat = 0.0f32;
            let mut rep_lng = 0.0f32;
            let mut ally_checks = 0u8;
            let mut enemy_in_engage = false;
            let mut enemy_in_melee = false;
            let melee_r_sq = 0.16f32 * 0.16;

            for dy in -1isize..=1 {
                let ny = sy as isize + dy;
                if ny < 0 || ny >= SPATIAL_H as isize {
                    continue;
                }
                for dx in -1isize..=1 {
                    let nx = ((sx as isize + dx).rem_euclid(SPATIAL_W as isize)) as usize;
                    let mut cur = self.units.cell_head[ny as usize * SPATIAL_W + nx];
                    while cur >= 0 {
                        let j = cur as usize;
                        cur = self.units.unit_next[j];
                        if j == i || (self.units.flags[j] & UNIT_FLAG_DEAD) != 0 {
                            continue;
                        }
                        let other_side = self.units.side[j] as usize;
                        let dlat = self.units.lat[j] - lat;
                        let dlng = wrap_lng_delta(self.units.lng[j] - lng);
                        let dsq = dlat * dlat + dlng * dlng;

                        if other_side == side {
                            if ally_checks < 10 && dsq < repulse_r_sq && dsq > 1e-6 {
                                ally_checks += 1;
                                let inv_d = 1.0 / dsq.sqrt();
                                rep_lat -= dlat * inv_d;
                                rep_lng -= dlng * inv_d;
                            }
                            continue;
                        }

                        if !self.are_hostile(side, other_side) {
                            continue;
                        }

                        if dsq < nearest_enemy_dsq {
                            nearest_enemy_dsq = dsq;
                            nearest_enemy = j as i32;
                        }

                        // Mutual proximity combat (Artillery fires from standoff range; melee engages close)
                        let pair_engage_r_sq = if self.units.kind[j] == UNIT_KIND_ARTILLERY {
                            unit_engage_r_sq.max(0.56f32 * 0.56)
                        } else {
                            unit_engage_r_sq
                        };
                        if dsq < pair_engage_r_sq {
                            enemy_in_engage = true;
                            if dsq < melee_r_sq && self.units.org[j] >= 12.0 {
                                enemy_in_melee = true;
                            }
                            if i < j && self.units.deploy_ticks[j] == 0 {
                                let i_is_arty = kind == UNIT_KIND_ARTILLERY;
                                let j_is_arty = self.units.kind[j] == UNIT_KIND_ARTILLERY;
                                let cap_i: u8 = if i_is_arty { 4 } else { 3 };
                                let cap_j: u8 = if j_is_arty { 4 } else { 3 };
                                let slot_i = self.unit_engagements[i];
                                let slot_j = self.unit_engagements[j];
                                if slot_i >= cap_i && slot_j >= cap_j {
                                    continue;
                                }
                                let width_i = if slot_i < cap_i {
                                    self.unit_engagements[i] = slot_i + 1;
                                    CROWDING_WEIGHTS[slot_i as usize]
                                } else {
                                    0.0
                                };
                                let width_j = if slot_j < cap_j {
                                    self.unit_engagements[j] = slot_j + 1;
                                    CROWDING_WEIGHTS[slot_j as usize]
                                } else {
                                    0.0
                                };

                                let dist = dsq.sqrt();
                                let max_r = pair_engage_r_sq.sqrt();
                                let falloff = (1.0 - dist / max_r).max(0.18);
                                let e_dealt = self.unit_dealt_mult[j];
                                let e_taken = self.unit_taken_mult[j];
                                let str_i = (self.units.personnel[i] as f32
                                    / self.nominal_personnel)
                                    .clamp(0.25, 6.0);
                                let str_j = (self.units.personnel[j] as f32
                                    / self.nominal_personnel)
                                    .clamp(0.25, 6.0);

                                // Standoff artillery deals fire-support without taking melee return fire
                                let i_retaliation =
                                    if dist > 0.32 && !i_is_arty { 0.25 } else { 1.0 };
                                let j_retaliation =
                                    if dist > 0.32 && !j_is_arty { 0.25 } else { 1.0 };

                                let dmg_to_j = combat_base
                                    * falloff
                                    * dealt_mult
                                    * e_taken
                                    * str_i.sqrt()
                                    * i_retaliation
                                    * width_i;
                                let dmg_to_i = combat_base
                                    * falloff
                                    * e_dealt
                                    * taken_mult
                                    * str_j.sqrt()
                                    * j_retaliation
                                    * width_j;

                                // Armor & Artillery inflict extra Organization shock
                                let org_shock_j = if kind == UNIT_KIND_ARMOR || i_is_arty {
                                    1.9
                                } else {
                                    1.2
                                };
                                let org_shock_i =
                                    if self.units.kind[j] == UNIT_KIND_ARMOR || j_is_arty {
                                        1.9
                                    } else {
                                        1.2
                                    };
                                if width_i > 0.0 {
                                    self.units.org[j] = (self.units.org[j]
                                        - org_shock_j * falloff * width_i)
                                        .max(0.0);
                                }
                                if width_j > 0.0 {
                                    self.units.org[i] = (self.units.org[i]
                                        - org_shock_i * falloff * width_j)
                                        .max(0.0);
                                }

                                let c_j = self.units.country[j];
                                let pre_j_men = self.units.personnel[j];
                                let pre_i_men = self.units.personnel[i];
                                if dmg_to_j > 0.0 {
                                    self.apply_damage(j, dmg_to_j, country);
                                }
                                if dmg_to_i > 0.0 {
                                    self.apply_damage(i, dmg_to_i, c_j);
                                }

                                if (self.units.flags[j] & UNIT_FLAG_DEAD) != 0
                                    && (self.units.flags[j] & UNIT_FLAG_ENCIRCLED) != 0
                                {
                                    self.record_pocket_loss(
                                        other_side as u8,
                                        self.units.lat[j],
                                        self.units.lng[j],
                                        pre_j_men,
                                    );
                                }
                                if (self.units.flags[i] & UNIT_FLAG_DEAD) != 0 && encircled {
                                    self.record_pocket_loss(side as u8, lat, lng, pre_i_men);
                                }

                                self.units.flags[i] |= UNIT_FLAG_IN_BATTLE;
                                self.units.flags[j] |= UNIT_FLAG_IN_BATTLE;
                                self.units.last_combat_tick[i] = self.tick;
                                self.units.last_combat_tick[j] = self.tick;

                                if (self.units.flags[j] & UNIT_FLAG_DEAD) != 0 {
                                    self.units.victory_boost[i] = 45;
                                }
                                if (self.units.flags[i] & UNIT_FLAG_DEAD) != 0 {
                                    self.units.victory_boost[j] = 45;
                                }

                                // Emit compact battle cluster (deduplicated coarsely)
                                if self.units.render_battles.len() < 384 * 4 {
                                    let blat = (lat + self.units.lat[j]) * 0.5;
                                    let blng = wrap_lng(lng + dlng * 0.5);
                                    let mut merged = false;
                                    let blen = self.units.render_battles.len();
                                    let mut bi = 0;
                                    while bi < blen {
                                        let ex_lng = self.units.render_battles[bi];
                                        let ex_lat = self.units.render_battles[bi + 1];
                                        let bdlat = blat - ex_lat;
                                        let bdlng = wrap_lng_delta(blng - ex_lng);
                                        if bdlat * bdlat + bdlng * bdlng < 0.25 {
                                            self.units.render_battles[bi + 2] += 1.0;
                                            merged = true;
                                            break;
                                        }
                                        bi += 4;
                                    }
                                    if !merged {
                                        self.units.render_battles.push(blng);
                                        self.units.render_battles.push(blat);
                                        self.units.render_battles.push(2.0);
                                        self.units
                                            .render_battles
                                            .push(((1u32 << side) | (1u32 << other_side)) as f32);
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (self.units.flags[i] & UNIT_FLAG_DEAD) != 0 {
                continue;
            }

            // Compute movement vector: local enemy intercept OR coarse flow field + soft separation
            let mut mv_lat = 0.0f32;
            let mut mv_lng = 0.0f32;
            let flow_wants_sea =
                cidx >= 0 && self.ai.wants_sea_crossing(&self.grid, side, cidx as usize);
            let naval_allowed = self.ai.fields[side].naval_mode
                || flow_wants_sea
                || (self.units.flags[i] & UNIT_FLAG_NAVAL_TRANSPORT) != 0;

            let mut used_local_intercept = false;
            if nearest_enemy >= 0 && !enemy_in_engage {
                let ej = nearest_enemy as usize;
                let e_lat = self.units.lat[ej];
                let e_lng = self.units.lng[ej];
                let dlat = e_lat - lat;
                let dlng = wrap_lng_delta(e_lng - lng);
                // Don't charge in a straight line into a beach if water separates us from the enemy
                // unless sea crossing is active; fall back to the Dijkstra flow field instead.
                let clear_of_water = naval_allowed
                    || (self.is_land_at(lat + dlat * 0.35, wrap_lng(lng + dlng * 0.35))
                        && self.is_land_at(lat + dlat * 0.65, wrap_lng(lng + dlng * 0.65)));
                if clear_of_water {
                    let d = (dlat * dlat + dlng * dlng).sqrt().max(1e-5);
                    mv_lat = dlat / d;
                    mv_lng = dlng / d;
                    used_local_intercept = true;
                }
            }
            if !used_local_intercept && cidx >= 0 {
                let (fl_lat, fl_lng) = self.ai.sample_direction(&self.grid, side, cidx as usize);
                mv_lat = fl_lat;
                mv_lng = fl_lng;
            }

            // Armor spearhead bias: mechanized units visibly mass along active AI offensive arrows
            if kind == UNIT_KIND_ARMOR && !enemy_in_engage {
                let (sp_lat, sp_lng) = self.ai.spearhead_bias(side, lat, lng);
                mv_lat += sp_lat * 0.42;
                mv_lng += sp_lng * 0.42;
            }

            // Blend ally separation so dense brigade fronts stay spread shoulder-to-shoulder
            if ally_checks > 0 {
                mv_lat += rep_lat * 0.36;
                mv_lng += rep_lng * 0.36;
            }

            let mag = (mv_lat * mv_lat + mv_lng * mv_lng).sqrt();
            if mag > 1e-4 {
                mv_lat /= mag;
                mv_lng /= mag;

                let mut step = if at_sea {
                    naval_speed
                        * if kind == UNIT_KIND_AMPHIBIOUS {
                            1.35
                        } else {
                            1.0
                        }
                } else {
                    // Brisk strategic rail/road redeployment behind friendly lines so mobilizing
                    // city garrisons visibly stream to the front; deliberate pace inside enemy land.
                    base_speed
                        * speed_mult
                        * if on_friendly_land {
                            if enemy_in_engage { 0.90 } else { 1.85 }
                        } else {
                            0.88
                        }
                };
                if enemy_in_engage {
                    step *= 0.25;
                }
                if encircled {
                    step *= 0.55;
                }

                // Attempt full step, then coast-slide along lat or lng if blocked.
                // If completely pinned against an indented shoreline whose forward water cell has
                // a valid Dijkstra sea route, embark across the inlet instead of freezing forever.
                let cand_lat = (lat + mv_lat * step).clamp(-84.5, 84.5);
                let cand_lng = wrap_lng(lng + mv_lng * step);
                let mut moved_to: Option<(f32, f32)> = None;
                if self.can_unit_enter(cand_lat, cand_lng, side, naval_allowed) {
                    moved_to = Some((cand_lat, cand_lng));
                } else if self.can_unit_enter(cand_lat, lng, side, naval_allowed) {
                    moved_to = Some((cand_lat, lng));
                } else if self.can_unit_enter(lat, cand_lng, side, naval_allowed) {
                    moved_to = Some((lat, cand_lng));
                } else if !naval_allowed
                    && !self.is_land_at(cand_lat, cand_lng)
                    && self
                        .grid
                        .cell_index(cand_lat, cand_lng)
                        .is_some_and(|widx| self.ai.has_flow_at(&self.grid, side, widx))
                {
                    moved_to = Some((cand_lat, cand_lng));
                }
                if let Some((nlat, nlng)) = moved_to {
                    self.units.lat[i] = nlat;
                    self.units.lng[i] = nlng;
                    if !self.is_land_at(nlat, nlng) {
                        self.units.flags[i] |= UNIT_FLAG_NAVAL_TRANSPORT;
                    } else if at_sea || (self.units.flags[i] & UNIT_FLAG_NAVAL_TRANSPORT) != 0 {
                        self.units.flags[i] &= !UNIT_FLAG_NAVAL_TRANSPORT;
                    }
                }
                self.units.dir_lat[i] = mv_lat;
                self.units.dir_lng[i] = mv_lng;
            }

            // Update unit entrenchment: holding ground on friendly land builds dig-in; moving drains it.
            if at_sea || !on_friendly_land {
                self.units.entrench[i] = (self.units.entrench[i] - 0.08).max(0.0);
            } else {
                let dlat_m = self.units.lat[i] - lat;
                let dlng_m = wrap_lng_delta(self.units.lng[i] - lng);
                let moved = (dlat_m * dlat_m + dlng_m * dlng_m).sqrt();
                if moved < base_speed * 0.55 || enemy_in_melee {
                    let (doc, _, _) = self.country_econ(country);
                    let doc_mult = if doc == DOCTRINE_ATTRITION || doc == DOCTRINE_GUERRILLA {
                        1.40
                    } else {
                        1.0
                    };
                    let kind_mult = if kind == UNIT_KIND_INFANTRY {
                        1.20
                    } else if kind == UNIT_KIND_ARMOR {
                        0.65
                    } else {
                        0.90
                    };
                    self.units.entrench[i] =
                        (self.units.entrench[i] + 0.0075 * doc_mult * kind_mult).min(1.0);
                } else {
                    self.units.entrench[i] = (self.units.entrench[i] - 0.055).max(0.0);
                }
            }

            // Territory capture claims: aggregated symmetrically after the unit loop so
            // sequential index order never creates tug-of-war flips, defending brigades hold
            // their ground, and splash radii cannot emit 1-cell spikes that strobe vs smoothing.
            let new_cidx = self
                .grid
                .cell_index(self.units.lat[i], self.units.lng[i])
                .unwrap_or(usize::MAX);
            if cidx >= 0 && new_cidx != cidx as usize && self.recent_flipped.len() < 4096 {
                self.recent_flipped.push(cidx as u32);
            }
            if new_cidx < self.grid.len()
                && self.grid.is_land(new_cidx)
                && self.grid.is_warzone(new_cidx)
            {
                let cx = (new_cidx % self.grid.width) as isize;
                let cy = (new_cidx / self.grid.width) as isize;
                let org_factor = 0.35 + self.units.org[i].clamp(0.0, 100.0) * 0.0065;
                let w_base = ((self.units.health[i].max(1.0) * org_factor)
                    * if is_super { 2.0 } else { 1.0 })
                .round()
                .max(1.0) as u32;

                // Frontline defensive hold: brigades near an enemy actively anchor their own cell
                // and 4 orthogonal friendly neighbors against opposing standoff splash.
                if nearest_enemy >= 0 || enemy_in_engage || enemy_in_melee {
                    for (dx, dy, mult) in [
                        (0isize, 0isize, 4u32),
                        (-1, 0, 2),
                        (1, 0, 2),
                        (0, -1, 2),
                        (0, 1, 2),
                    ] {
                        let ny = cy + dy;
                        if ny < 0 || ny >= self.grid.height as isize {
                            continue;
                        }
                        let Some(nx) = self.grid.wrap_x(cx + dx) else {
                            continue;
                        };
                        let nidx = ny as usize * self.grid.width + nx;
                        if (self.grid.flags[nidx] & (FLAG_LAND | FLAG_WARZONE))
                            != (FLAG_LAND | FLAG_WARZONE)
                        {
                            continue;
                        }
                        if self.grid.side_at(nidx) == side as i8 {
                            self.capture_claims.push(CaptureClaim {
                                cell: nidx as u32,
                                side: side as u8,
                                direct: dx == 0 && dy == 0,
                                owner: 0,
                                weight: w_base.saturating_mul(mult),
                            });
                        }
                    }
                }

                // Offensive capture: blocked while locked in melee; restricted to own exact cell
                // (`r = 0`) when under ranged fire or collapsing inside a pocket; full smooth
                // footprint only when advancing uncontested.
                if !enemy_in_melee {
                    let r = if enemy_in_engage || (encircled && self.units.org[i] < 25.0) {
                        0
                    } else if is_super {
                        capture_radius_cells + 1
                    } else {
                        capture_radius_cells
                    };
                    let r_sq = r * r;
                    for dy in -r..=r {
                        let ny = cy + dy;
                        if ny < 0 || ny >= self.grid.height as isize {
                            continue;
                        }
                        let row = ny as usize * self.grid.width;
                        for dx in -r..=r {
                            let d2 = dx * dx + dy * dy;
                            if d2 > r_sq {
                                continue;
                            }
                            let Some(nx) = self.grid.wrap_x(cx + dx) else {
                                continue;
                            };
                            let nidx = row + nx;
                            if (self.grid.flags[nidx] & (FLAG_LAND | FLAG_WARZONE))
                                != (FLAG_LAND | FLAG_WARZONE)
                            {
                                continue;
                            }
                            let cur_side = self.grid.side_at(nidx);
                            if cur_side >= 0 && self.are_hostile(side, cur_side as usize) {
                                let sov = self.grid.sovereign[nidx];
                                let new_owner = if self.grid.side_of_country(sov) == side as i8 {
                                    sov
                                } else {
                                    country
                                };
                                let mult = if d2 == 0 {
                                    if enemy_in_engage { 2 } else { 4 }
                                } else if d2 <= 1 {
                                    2
                                } else {
                                    1
                                };
                                self.capture_claims.push(CaptureClaim {
                                    cell: nidx as u32,
                                    side: side as u8,
                                    direct: d2 == 0,
                                    owner: new_owner,
                                    weight: w_base.saturating_mul(mult),
                                });
                            }
                        }
                    }
                }
            }
        }

        // 3b. Resolve symmetric capture claims with dominance hysteresis, flip cooldowns, and
        //     pre-commit spike pruning, then immediately run local cohesion smoothing on any
        //     flipped/vacated frontier cells so the renderer never sees transient jitter frames.
        if !self.capture_claims.is_empty() {
            self.resolve_capture_claims();
        }
        if !self.recent_flipped.is_empty() {
            self.smooth_live_frontline();
        }

        // 4. Emit per-pocket wipe callouts pinned directly at each collapsed pocket's centroid
        self.flush_pocket_wipe_clusters();

        // 5. Bombs & Explosions MUST run while spatial grid indices (`cell_head` / `unit_next`)
        //    are still exact (before `consolidate` / `purge_dead` shrink `self.units`).
        self.update_bombs_and_explosions();

        // 6. Periodic unit consolidation while spatial grid indices are still exact,
        //    then compact all dead units (including bomb casualties) in one O(N) pass.
        if self.tick.is_multiple_of(24) {
            let soft_cap = (self.max_units_per_side as usize).min(4500);
            self.units.consolidate(soft_cap, self.nominal_personnel);
        } else {
            self.units.purge_dead();
        }

        // 7. Supplied brigade reinforcement & staged wartime mobilization from cities
        if self.tick.is_multiple_of(30) {
            self.update_war_economy();
            self.reinforce_supplied_units();
            self.run_recruitment();
        }
        if self.tick.is_multiple_of(90) {
            self.tick_conscription_trickle();
        }

        // 8. Periodic capitulation, war phase & victory evaluation
        if self.tick.is_multiple_of(60) {
            self.update_war_phases();
            self.check_capitulations_and_victory();
        }
    }

    /// Record encircled casualties into the closest same-side spatial pocket cluster
    /// (radius <= 3.5 deg) weighted by manpower so unrelated pockets never average together.
    fn record_pocket_loss(&mut self, side: u8, lat: f32, lng: f32, men: u32) {
        if men == 0 {
            return;
        }
        const MERGE_RADIUS_SQ: f32 = 3.5 * 3.5;
        let mut best_idx: Option<usize> = None;
        let mut best_dsq = MERGE_RADIUS_SQ;
        for (idx, cl) in self.pocket_clusters.iter().enumerate() {
            if cl.side != side {
                continue;
            }
            let (clat, clng) = cl.center();
            let dlat = lat - clat;
            let dlng = wrap_lng_delta(lng - clng);
            let dsq = dlat * dlat + dlng * dlng;
            if dsq <= best_dsq {
                best_dsq = dsq;
                best_idx = Some(idx);
            }
        }
        let w = men as f64;
        if let Some(idx) = best_idx {
            let cl = &mut self.pocket_clusters[idx];
            cl.men = cl.men.saturating_add(men);
            cl.weight_lat += (lat as f64) * w;
            cl.weight_dlng += (wrap_lng_delta(lng - cl.anchor_lng) as f64) * w;
            cl.last_tick = self.tick;
            return;
        }
        if self.pocket_clusters.len() >= 16 {
            // Evict the oldest small cluster so active major pockets remain tracked accurately.
            if let Some((evict_idx, _)) = self
                .pocket_clusters
                .iter()
                .enumerate()
                .min_by_key(|(_, c)| (c.men >= 2_000, c.last_tick))
            {
                self.pocket_clusters.swap_remove(evict_idx);
            }
        }
        self.pocket_clusters.push(PocketCluster {
            side,
            men,
            weight_lat: (lat as f64) * w,
            weight_dlng: 0.0,
            anchor_lng: lng,
            first_tick: self.tick,
            last_tick: self.tick,
        });
    }

    fn flush_pocket_wipe_clusters(&mut self) {
        if self.pocket_clusters.is_empty() {
            return;
        }
        let tick = self.tick;
        self.recent_pocket_emits
            .retain(|&(t, _, _)| tick.saturating_sub(t) < 48);

        let mut i = 0usize;
        while i < self.pocket_clusters.len() {
            let cl = self.pocket_clusters[i];
            let idle = tick.saturating_sub(cl.last_tick);
            let age = tick.saturating_sub(cl.first_tick);
            if cl.men < 2_000 {
                if idle >= 180 {
                    self.pocket_clusters.swap_remove(i);
                } else {
                    i += 1;
                }
                continue;
            }
            let ready = idle >= 10 || age >= 40 || cl.men >= 12_000;
            if !ready {
                i += 1;
                continue;
            }
            let (clat, clng) = cl.center();
            let cooling_nearby = self.recent_pocket_emits.iter().any(|&(_, elat, elng)| {
                let dlat = clat - elat;
                let dlng = wrap_lng_delta(clng - elng);
                dlat * dlat + dlng * dlng <= 2.5 * 2.5
            });
            if cooling_nearby && idle < 60 {
                i += 1;
                continue;
            }
            self.events.extend_from_slice(&[
                EVENT_POCKET_WIPE,
                (clng * 100.0).round() as i32,
                (clat * 100.0).round() as i32,
                cl.men as i32,
            ]);
            self.last_pocket_event_tick = tick;
            self.recent_pocket_emits.push((tick, clat, clng));
            self.pocket_clusters.swap_remove(i);
        }
    }

    /// True when `idx` is core soil of `country` (or has no explicit `de_jure` owner set).
    #[inline]
    pub fn is_core_cell(&self, idx: usize, country: u16) -> bool {
        if idx >= self.grid.de_jure.len() {
            return true;
        }
        let dj = self.grid.de_jure[idx];
        dj == 0 || dj == country
    }

    /// Integrate conquered cells in WASM: update `de_jure` to `new_de_jure` wherever
    /// `sovereign == owner_id && de_jure == old_de_jure`. Returns count updated.
    pub fn set_de_jure_region(&mut self, owner_id: u16, old_de_jure: u16, new_de_jure: u16) -> u32 {
        if owner_id == 0 || old_de_jure == 0 || new_de_jure == 0 {
            return 0;
        }
        let len = self.grid.len();
        let mut updated = 0u32;
        for i in 0..len {
            if self.grid.is_land(i)
                && self.grid.sovereign[i] == owner_id
                && self.grid.de_jure[i] == old_de_jure
            {
                self.grid.de_jure[i] = new_de_jure;
                updated += 1;
            }
        }
        updated
    }

    /// Re-establish a rebel/liberated nation on its unintegrated `de_jure` heartland currently
    /// held by `occupier_id`. Flips ownership, sovereignty, and cities to `rebel_id` so the
    /// caller can immediately invoke `join_war` for the independence war.
    pub fn claim_uprising_cells(&mut self, rebel_id: u16, occupier_id: u16) -> u32 {
        if rebel_id == 0 || occupier_id == 0 || rebel_id == occupier_id {
            return 0;
        }
        let len = self.grid.len();
        let mut claimed = 0u32;
        for i in 0..len {
            if self.grid.is_land(i)
                && self.grid.sovereign[i] == occupier_id
                && self.grid.de_jure[i] == rebel_id
            {
                self.grid.sovereign[i] = rebel_id;
                self.grid.owner[i] = rebel_id;
                self.grid.flags[i] |= FLAG_WARZONE;
                claimed += 1;
            }
        }
        if claimed == 0 {
            return 0;
        }
        for city in &mut self.cities {
            let cell = city.cell as usize;
            if cell < len && self.grid.sovereign[cell] == rebel_id {
                city.sovereign_id = rebel_id;
            }
        }
        // Reset any stale capitulated slot so `join_war` accepts the reborn nation cleanly.
        let r_uid = rebel_id as usize;
        if r_uid < self.country_slot.len() {
            let slot = self.country_slot[r_uid];
            if slot != u16::MAX && self.countries[slot as usize].side < 0 {
                let c = &mut self.countries[slot as usize];
                c.active = false;
                c.last_side = -1;
            }
        }
        self.grid.rebuild_derived();
        self.grid.full_dirty = true;
        claimed
    }

    #[inline]
    fn is_land_at(&self, lat: f32, lng: f32) -> bool {
        self.grid
            .cell_index(lat, lng)
            .is_some_and(|idx| self.grid.is_land(idx))
    }

    #[inline]
    fn can_unit_enter(&self, lat: f32, lng: f32, side: usize, naval_allowed: bool) -> bool {
        let Some(idx) = self.grid.cell_index(lat, lng) else {
            return false;
        };
        if !self.grid.is_land(idx) {
            return naval_allowed;
        }
        let s = self.grid.side_at(idx);
        s == side as i8 || (s >= 0 && self.are_hostile(side, s as usize))
    }

    /// Once per sim-second: industry from held cities, equipment production, fuel logistics,
    /// war support dynamics, and autonomous peace overtures from exhausted nations.
    fn update_war_economy(&mut self) {
        let n = self.countries.len();
        if n == 0 {
            return;
        }
        let mut industry_now = vec![0.0f64; n];
        for city in &self.cities {
            let holder = self.grid.owner[city.cell as usize];
            if holder == 0 {
                continue;
            }
            if let Some(slot) = self.slot_of(holder) {
                let w = (city.pop as f64).max(50_000.0);
                let is_core = self.is_core_cell(city.cell as usize, holder);
                // Core cities produce 100%; unintegrated non-core sovereign cities run at 50%;
                // wartime occupied cities run at 78% if liberating own core, 38% if foreign.
                let mult = if city.sovereign_id == holder {
                    if is_core { 1.0 } else { 0.50 }
                } else if is_core {
                    0.78
                } else {
                    0.38
                };
                industry_now[slot] += w * mult;
            }
        }
        let mut armor_units = vec![0u32; n];
        for i in 0..self.units.len() {
            if self.units.kind[i] == UNIT_KIND_ARMOR
                && let Some(slot) = self.slot_of(self.units.country[i])
            {
                armor_units[slot] += 1;
            }
        }

        for (slot, c) in self.countries.iter_mut().enumerate() {
            if !c.active || c.side < 0 {
                continue;
            }
            let side = c.side as usize;
            let cid = c.id as usize;
            let controlled = self.grid.country_controlled.get(cid).copied().unwrap_or(0);
            let occupied = self.grid.country_occupied.get(cid).copied().unwrap_or(0);
            let initial = c.initial_cells.max(1) as f32;
            let retained = (controlled as f32 / initial).min(1.0);

            // 1. Industrial capacity (% of pre-war base; annexations can push it past 100%)
            c.industry = if c.initial_industry > 0.0 {
                ((industry_now[slot] / c.initial_industry) * 100.0).min(250.0) as f32
            } else {
                retained * 100.0
            };
            let ind_frac = (c.industry / 100.0).clamp(0.0, 2.5);

            // 2. Equipment production (capped stockpile)
            let prod = Self::equipment_production(c.pop, ind_frac);
            let cap = Self::equipment_production(c.pop, 1.0) * 120.0;
            c.equipment = (c.equipment + prod).min(cap.max(prod));

            // 3. Fuel: refined by industry, burned by armored formations
            let armor_share = armor_units[slot] as f32 / c.unit_count.max(1) as f32;
            let mut regen = 1.2 + 1.6 * ind_frac.min(1.5);
            if c.capital_lost {
                regen *= 0.7;
            }
            let burn = 0.6 + armor_share * 9.0;
            c.fuel = (c.fuel + regen - burn).clamp(0.0, 100.0);

            // 4. War support: casualties relative to population, lost homeland, defeats
            let new_cas = c.casualties.saturating_sub(c.last_casualties);
            c.last_casualties = c.casualties;
            let pop = c.pop.max(200_000.0);
            let mut drain = ((new_cas as f64 / pop) * 5_000.0) as f32;
            drain += (1.0 - retained).max(0.0) * 0.30;
            if c.capital_lost {
                drain += 0.35;
            }
            let mut gain = 0.0f32;
            match self.side_war_phase.get(side).copied().unwrap_or(0) {
                3 => drain += 0.30,
                2 => drain += 0.10,
                1 => gain += 0.12,
                _ => {}
            }
            gain += ((occupied.saturating_sub(controlled) as f32 / initial) * 0.6).min(0.25);
            // Rally-around-the-flag while the homeland is invaded but holding
            if retained > 0.6 && retained < 0.97 {
                drain *= 0.8;
            }
            if c.doctrine == DOCTRINE_GUERRILLA {
                drain *= 0.85;
            }
            let recover = if drain < 0.08 { 0.06 } else { 0.0 };
            c.war_support = (c.war_support - drain + gain + recover).clamp(0.0, 100.0);
        }

        // 5. Autonomous peace overtures from war-weary sides
        let peace_disabled = (self.config_flags & CFG_PEACE_DISABLED) != 0;
        let min_grace = self.war_grace_ticks.max(300);
        if peace_disabled {
            return;
        }
        if !self.persistent_mode
            && (self.tick < min_grace || self.tick.saturating_sub(self.last_treaty_tick) < 900)
        {
            return;
        }
        let side_limit = self.side_count.min(MAX_SIDES);
        let mut ws_sum = [0.0f64; MAX_SIDES];
        let mut ws_w = [0.0f64; MAX_SIDES];
        for c in &self.countries {
            if c.active && c.side >= 0 && (c.side as usize) < side_limit {
                let w = c.pop.max(1_000_000.0);
                ws_sum[c.side as usize] += c.war_support as f64 * w;
                ws_w[c.side as usize] += w;
            }
        }
        let side_ws = |s: usize| -> f32 {
            if ws_w[s] > 0.0 {
                (ws_sum[s] / ws_w[s]) as f32
            } else {
                100.0
            }
        };
        let mut proposer: i32 = -1;
        let mut proposer_ws = 32.0f32;
        for (s, &w) in ws_w.iter().enumerate().take(side_limit) {
            if w <= 0.0 {
                continue;
            }
            if self.persistent_mode {
                if (self.pending_settle_mask & (1u8 << s)) != 0 {
                    continue;
                }
                if self.tick.saturating_sub(self.side_start_tick[s]) < min_grace
                    || self.tick.saturating_sub(self.side_last_treaty_tick[s]) < 900
                {
                    continue;
                }
            }
            let ws = side_ws(s);
            if ws < proposer_ws {
                proposer_ws = ws;
                proposer = s as i32;
            }
        }
        if proposer < 0 {
            return;
        }
        let p = proposer as usize;
        let mut opp_ws = 0.0f32;
        let mut has_opp = false;
        for (s, &w) in ws_w.iter().enumerate().take(side_limit) {
            if s != p && w > 0.0 && self.are_hostile(p, s) {
                opp_ws = opp_ws.max(side_ws(s));
                has_opp = true;
            }
        }
        if !has_opp {
            return;
        }
        let accept = opp_ws < 58.0
            || (proposer_ws < 12.0 && self.rng.next_f32() < 0.5)
            || self.rng.next_f32() < 0.18;
        self.events.extend_from_slice(&[
            EVENT_TREATY_OFFER,
            proposer,
            if accept { 1 } else { 0 },
            proposer_ws.round() as i32,
        ]);
        self.last_treaty_tick = self.tick;
        self.side_last_treaty_tick[p] = self.tick;
        for s in 0..side_limit {
            if self.are_hostile(p, s) {
                self.side_last_treaty_tick[s] = self.tick;
            }
        }
    }

    /// Lend-lease aid from a neutral patron: reserve manpower for the side, plus equipment
    /// and fuel shared across the side's active nations.
    pub fn lend_lease(&mut self, side: usize, manpower: f64, equipment: f32, fuel: f32) {
        if side >= MAX_SIDES {
            return;
        }
        let manpower = manpower.max(0.0);
        self.side_recruitable[side] += manpower;
        self.side_soldiers[side] += manpower;
        let recipients = self
            .countries
            .iter()
            .filter(|c| c.active && c.side == side as i8)
            .count()
            .max(1) as f32;
        for c in &mut self.countries {
            if c.active && c.side == side as i8 {
                c.equipment += equipment.max(0.0) / recipients;
                c.fuel = (c.fuel + fuel.max(0.0)).min(100.0);
            }
        }
    }

    /// Gradually replenish damaged, supplied, out-of-combat brigades from their side's reserve pool.
    fn reinforce_supplied_units(&mut self) {
        let n = self.units.len();
        for i in 0..n {
            let flags = self.units.flags[i];
            if (flags & (UNIT_FLAG_DEAD | UNIT_FLAG_ENCIRCLED | UNIT_FLAG_AT_SEA)) != 0 {
                continue;
            }
            if self.units.deploy_ticks[i] > 0 {
                continue;
            }
            if self.tick.saturating_sub(self.units.last_combat_tick[i]) < 6 {
                continue;
            }
            let cur_p = self.units.personnel[i];
            let cap_p = self.units.personnel_cap[i];
            if cur_p >= cap_p || cap_p == 0 {
                continue;
            }
            let side = self.units.side[i] as usize;
            if side >= MAX_SIDES || self.side_recruitable[side] < 20.0 {
                continue;
            }
            let missing = cap_p - cur_p;
            let want = ((cap_p as f32 * 0.04).ceil() as u32).max(20).min(missing);
            let avail = self.side_recruitable[side].floor() as u32;
            let add = want.min(avail);
            if add == 0 {
                continue;
            }
            let next_p = cur_p + add;
            self.units.personnel[i] = next_p;
            let ratio = (next_p as f32 / cap_p as f32).clamp(0.0, 1.0);
            self.units.health[i] = (self.units.max_health[i] * ratio).max(self.units.health[i]);
            self.side_recruitable[side] = (self.side_recruitable[side] - add as f64).max(0.0);
        }
    }

    /// Ongoing monthly wartime conscription cohort trickle so long campaigns don't flatline at zero.
    fn tick_conscription_trickle(&mut self) {
        for c in &self.countries {
            if !c.active || c.side < 0 || c.pop <= 0.0 {
                continue;
            }
            let side = c.side as usize;
            if side >= MAX_SIDES {
                continue;
            }
            let controlled = self.grid.country_controlled[c.id as usize];
            if controlled == 0 {
                continue;
            }
            let retained = (controlled as f64 / c.initial_cells.max(1) as f64).clamp(0.1, 1.5);
            // Non-core sovereign cities contribute reduced conscription (~45%) until integrated.
            let mut held_cities = 0u32;
            let mut core_cities = 0u32;
            for &ci in &c.own_city_indices {
                let cell = self.cities[ci as usize].cell as usize;
                if cell < self.grid.len() && self.grid.owner[cell] == c.id {
                    held_cities += 1;
                    if self.is_core_cell(cell, c.id) {
                        core_cities += 1;
                    }
                }
            }
            let core_mult = if held_cities > 0 {
                0.45 + 0.55 * (core_cities as f64 / held_cities as f64)
            } else {
                1.0
            };
            let mut trickle = c.pop * 0.000012 * retained * core_mult;
            if c.capital_lost {
                trickle *= 0.45;
            }
            if trickle >= 1.0 {
                self.side_recruitable[side] += trickle;
                self.side_soldiers[side] += trickle;
            }
        }
    }

    fn run_recruitment(&mut self) {
        let n_countries = self.countries.len();
        for ci in 0..n_countries {
            if !self.countries[ci].active {
                continue;
            }
            let side = self.countries[ci].side as usize;
            if side >= MAX_SIDES {
                continue;
            }
            if self.side_unit_counts[side] >= self.max_units_per_side {
                continue;
            }
            let spu = self.soldiers_per_unit[side].max(self.nominal_personnel);
            if self.side_recruitable[side] < spu as f64 {
                continue;
            }

            let cid = self.countries[ci].id;
            let controlled = self.grid.country_controlled[cid as usize];
            let occupied = self.grid.country_occupied[cid as usize];
            let effective_cells = occupied.max(controlled);
            if effective_cells == 0 {
                continue;
            }

            let initial = self.countries[ci].initial_cells.max(1);
            let city_count = self.countries[ci].city_count;
            let cur_units = self.countries[ci].unit_count;
            let pop_cap_bonus = (self.countries[ci].pop / 350_000.0).min(450.0) as f32;
            let cap = ((effective_cells as f32 * 0.16 * (1.0 + city_count as f32 * 0.07))
                + pop_cap_bonus)
                .round() as u32;
            let cap = cap.clamp(12, self.max_units_per_side);
            if cur_units >= cap {
                continue;
            }

            // Staged mobilization from interior cities: nations ramp up from their small opening
            // readiness force into full wartime strength over weeks/months, with an emergency
            // homeland mobilization surge when losing core territory.
            let retained_frac = (controlled as f32 / initial as f32).clamp(0.0, 2.0);
            let reserves_in_units = (self.side_recruitable[side] / spu as f64) as f32;
            let reserve_urgency = (reserves_in_units / (cur_units.max(4) as f32)).clamp(0.4, 2.6);
            let homeland_surge = if retained_frac < 0.88 {
                1.0 + ((0.88 - retained_frac) * 1.15).min(0.85)
            } else {
                1.0
            };
            let mut chance = 0.095
                * (retained_frac.min(1.5) + 0.40 + city_count as f32 * 0.045)
                * reserve_urgency
                * homeland_surge;
            if self.countries[ci].capital_lost {
                chance *= 0.40;
            }
            if self.countries[ci].buff == 3 {
                chance *= 4.0;
            }
            // Weary home fronts mobilize more slowly
            chance *= 0.45 + (self.countries[ci].war_support / 100.0) * 0.70;
            let waves = if reserves_in_units > 40.0 && chance > 0.65 {
                3u32
            } else if reserves_in_units > 14.0 && chance > 0.42 {
                2u32
            } else {
                1u32
            };
            let roll_threshold = chance.min(0.62);
            for _wave in 0..waves {
                if self.side_unit_counts[side] >= self.max_units_per_side
                    || self.countries[ci].unit_count >= cap
                    || self.side_recruitable[side] < spu as f64
                {
                    break;
                }
                if self.rng.next_f32() >= roll_threshold {
                    continue;
                }

                // Pick a controlled city (preferring interior population hubs) or fallback spawn cell
                let mut spawn_pos: Option<(f32, f32, usize)> = None;
                let city_len = self.countries[ci].own_city_indices.len();
                if city_len > 0 {
                    let start = self.rng.range_usize(city_len);
                    for k in 0..city_len.min(8) {
                        let c_idx =
                            self.countries[ci].own_city_indices[(start + k) % city_len] as usize;
                        let city = &self.cities[c_idx];
                        if self.grid.side_at(city.cell as usize) == side as i8 {
                            spawn_pos = Some((city.lat, city.lng, city.cell as usize));
                            break;
                        }
                    }
                }
                if spawn_pos.is_none() {
                    let sc_len = self.countries[ci].spawn_cells.len();
                    if sc_len > 0 {
                        let start = self.rng.range_usize(sc_len);
                        for k in 0..sc_len.min(8) {
                            let cell =
                                self.countries[ci].spawn_cells[(start + k) % sc_len] as usize;
                            if self.grid.side_at(cell) == side as i8 {
                                let (lat, lng) = self.grid.cell_center(cell);
                                spawn_pos = Some((lat, lng, cell));
                                break;
                            }
                        }
                    }
                }

                if let Some((lat, lng, cell)) = spawn_pos {
                    let is_alpen =
                        self.grid.mountain_intensity(cell) > 0.35 && self.rng.next_f32() < 0.4;
                    let personnel = spu.round() as u32;
                    // Doctrine-driven force mix, gated by the nation's industrial equipment stockpile.
                    // Starved industries fall back to desperate infantry mobilization.
                    let doctrine = self.countries[ci].doctrine;
                    let roll = self.rng.next_f32();
                    let mut kind = if is_alpen {
                        UNIT_KIND_INFANTRY
                    } else {
                        doctrine_pick_kind(doctrine, roll)
                    };
                    if self.countries[ci].equipment < equipment_cost(kind) {
                        kind = UNIT_KIND_INFANTRY;
                    }
                    self.countries[ci].equipment =
                        (self.countries[ci].equipment - equipment_cost(kind)).max(0.0);
                    self.units.spawn_with_kind(
                        lat,
                        lng,
                        cid,
                        side as u8,
                        kind,
                        personnel,
                        self.nominal_personnel,
                        self.unit_base_health,
                        is_alpen,
                        75,
                    );
                    self.side_recruitable[side] =
                        (self.side_recruitable[side] - personnel as f64).max(0.0);
                    self.side_unit_counts[side] += 1;
                    self.countries[ci].unit_count += 1;
                }
            }
        }
    }

    #[inline]
    fn set_cell_lock(&mut self, idx: usize, ticks: u8) {
        if idx >= self.cell_flip_lock.len() || ticks == 0 {
            return;
        }
        let cur = self.cell_flip_lock[idx];
        if cur == 0 {
            self.cell_flip_lock_active.push(idx as u32);
        }
        if ticks > cur {
            self.cell_flip_lock[idx] = ticks;
        }
    }

    fn decay_cell_flip_locks(&mut self) {
        let mut i = 0usize;
        while i < self.cell_flip_lock_active.len() {
            let idx = self.cell_flip_lock_active[i] as usize;
            let v = self.cell_flip_lock[idx];
            if v <= 1 {
                self.cell_flip_lock[idx] = 0;
                self.cell_flip_lock_active.swap_remove(i);
            } else {
                self.cell_flip_lock[idx] = v - 1;
                i += 1;
            }
        }
    }

    /// Resolve per-tick symmetric territory capture claims without unit-index order bias.
    /// Applies defender hold hysteresis, flip cooldowns, and fixed-point pre-commit pruning
    /// of 1-cell splash spikes/dots so capture never strobes against `smooth_live_frontline`.
    fn resolve_capture_claims(&mut self) {
        const CAPTURE_LOCK_TICKS: u8 = 18;
        const DIRECT_OVERRIDE_LOCK_MAX: u8 = 10;

        self.capture_claims.sort_unstable_by_key(|c| c.cell);
        self.capture_winners.clear();

        let n = self.capture_claims.len();
        let side_limit = self.side_count.min(MAX_SIDES);
        let mut start = 0usize;
        while start < n {
            let cell = self.capture_claims[start].cell;
            let mut end = start + 1;
            while end < n && self.capture_claims[end].cell == cell {
                end += 1;
            }
            let idx = cell as usize;
            let cur_side = self.grid.side_at(idx);
            if cur_side >= 0 && (cur_side as usize) < side_limit {
                let mut side_weight = [0u32; MAX_SIDES];
                let mut side_direct = [false; MAX_SIDES];
                let mut side_owner = [0u16; MAX_SIDES];
                let mut side_owner_w = [0u32; MAX_SIDES];

                for cl in &self.capture_claims[start..end] {
                    let s = cl.side as usize;
                    if s >= side_limit {
                        continue;
                    }
                    side_weight[s] = side_weight[s].saturating_add(cl.weight);
                    if cl.direct {
                        side_direct[s] = true;
                    }
                    if cl.owner > 0
                        && (cl.weight > side_owner_w[s]
                            || (cl.weight == side_owner_w[s] && cl.owner < side_owner[s]))
                    {
                        side_owner_w[s] = cl.weight;
                        side_owner[s] = cl.owner;
                    }
                }

                let cur_s = cur_side as usize;
                let def_w = side_weight[cur_s];
                let mut best_s = cur_s;
                let mut best_w = def_w;
                let mut tie = false;
                for (s, &w) in side_weight.iter().enumerate().take(side_limit) {
                    if s == cur_s || w == 0 || !self.are_hostile(s, cur_s) || side_owner[s] == 0 {
                        continue;
                    }
                    if w > best_w {
                        best_w = w;
                        best_s = s;
                        tie = false;
                    } else if w == best_w && best_s != cur_s {
                        tie = true;
                    }
                }

                if best_s != cur_s && !tie {
                    let atk_direct = side_direct[best_s];
                    let def_direct = side_direct[cur_s];
                    // Require decisive dominance over defending units to stop ping-pong flipping.
                    let dominance_ok = if def_direct {
                        atk_direct && (best_w as u64) * 10 >= (def_w as u64) * 22
                    } else if def_w > 0 {
                        (best_w as u64) * 10 >= (def_w as u64) * 18
                    } else {
                        true
                    };
                    let lock = self.cell_flip_lock[idx];
                    let cooldown_ok = if atk_direct {
                        lock <= DIRECT_OVERRIDE_LOCK_MAX
                    } else {
                        lock == 0
                    };
                    if dominance_ok && cooldown_ok {
                        self.capture_winners.push(CaptureWinner {
                            cell,
                            side: best_s as u8,
                            direct: atk_direct,
                            owner: side_owner[best_s],
                            alive: true,
                        });
                    }
                }
            }
            start = end;
        }

        if self.capture_winners.is_empty() {
            return;
        }

        // Fixed-point pre-commit pruning: strip any non-direct splash candidate that would form
        // a detached 1-cell confetti dot or a 1-cell spike immediately reverted by smoothing.
        let w = self.grid.width;
        let h = self.grid.height;
        let war_land = FLAG_LAND | FLAG_WARZONE;
        for _pass in 0..4 {
            let mut pruned = false;
            for i in 0..self.capture_winners.len() {
                let cw = self.capture_winners[i];
                if !cw.alive || cw.direct {
                    continue;
                }
                let idx = cw.cell as usize;
                let x = (idx % w) as isize;
                let y = (idx / w) as isize;
                let is_city = (self.city_bits[idx >> 6] & (1u64 << (idx & 63))) != 0;
                let mut friendly_ortho = 0u8;
                let mut hostile_ortho = [0u8; MAX_SIDES];

                for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                    let ny = y + dy;
                    if ny < 0 || ny >= h as isize {
                        continue;
                    }
                    let Some(nx) = self.grid.wrap_x(x + dx) else {
                        continue;
                    };
                    let nidx = ny as usize * w + nx;
                    if (self.grid.flags[nidx] & war_land) != war_land {
                        continue;
                    }
                    let eff_side = match self
                        .capture_winners
                        .binary_search_by_key(&(nidx as u32), |cand| cand.cell)
                    {
                        Ok(pos) if self.capture_winners[pos].alive => {
                            self.capture_winners[pos].side as i8
                        }
                        _ => self.grid.side_at(nidx),
                    };
                    if eff_side == cw.side as i8 {
                        friendly_ortho += 1;
                    } else if eff_side >= 0
                        && (eff_side as usize) < side_limit
                        && self.are_hostile(cw.side as usize, eff_side as usize)
                    {
                        hostile_ortho[eff_side as usize] += 1;
                    }
                }

                let max_h = hostile_ortho
                    .iter()
                    .take(side_limit)
                    .copied()
                    .max()
                    .unwrap_or(0);
                let would_be_spike = if is_city {
                    friendly_ortho == 0 || max_h >= 4
                } else {
                    friendly_ortho == 0 || max_h >= 3
                };
                if would_be_spike {
                    self.capture_winners[i].alive = false;
                    pruned = true;
                }
            }
            if !pruned {
                break;
            }
        }

        for i in 0..self.capture_winners.len() {
            let cw = self.capture_winners[i];
            if !cw.alive {
                continue;
            }
            let idx = cw.cell as usize;
            if self.grid.set_owner(idx, cw.owner) {
                self.set_cell_lock(idx, CAPTURE_LOCK_TICKS);
                if self.recent_flipped.len() < 4096 {
                    self.recent_flipped.push(cw.cell);
                }
            }
        }
    }

    /// Smooths recently flipped warzone frontier cells in place (2 local passes),
    /// eliminating isolated 1-cell spikes, enclosed 1-cell holes, and diagonal checkerboards
    /// without ever flipping a cell occupied by a live post-move friendly unit.
    fn smooth_live_frontline(&mut self) {
        const SMOOTH_LOCK_TICKS: u8 = 36;
        let w = self.grid.width;
        let h = self.grid.height;
        if w < 3 || h < 3 {
            self.recent_flipped.clear();
            return;
        }
        let war_land = FLAG_LAND | FLAG_WARZONE;

        self.smooth_unit_cells.clear();
        for i in 0..self.units.len() {
            if (self.units.flags[i] & (UNIT_FLAG_DEAD | UNIT_FLAG_AT_SEA)) != 0
                || self.units.deploy_ticks[i] > 0
            {
                continue;
            }
            if let Some(cidx) = self.grid.cell_index(self.units.lat[i], self.units.lng[i]) {
                self.smooth_unit_cells
                    .push((cidx as u32, self.units.side[i] as i8));
            }
        }
        self.smooth_unit_cells.sort_unstable();
        self.smooth_unit_cells.dedup();

        self.smooth_candidates.clear();
        for &raw in &self.recent_flipped {
            let idx = raw as usize;
            let cx = (idx % w) as isize;
            let cy = (idx / w) as isize;
            for dy in -1..=1 {
                let ny = cy + dy;
                if ny < 0 || ny >= h as isize {
                    continue;
                }
                let row = ny as usize * w;
                for dx in -1..=1 {
                    let Some(nx) = self.grid.wrap_x(cx + dx) else {
                        continue;
                    };
                    let nidx = row + nx;
                    if (self.grid.flags[nidx] & war_land) == war_land {
                        self.smooth_candidates.push(nidx as u32);
                    }
                }
            }
        }
        self.recent_flipped.clear();
        if self.smooth_candidates.is_empty() {
            return;
        }
        self.smooth_candidates.sort_unstable();
        self.smooth_candidates.dedup();

        for _pass in 0..2 {
            self.smooth_pending.clear();
            for &raw in &self.smooth_candidates {
                let idx = raw as usize;
                let cur_owner = self.grid.owner[idx];
                let cur_side = self.grid.side_of_country(cur_owner);
                if cur_side < 0 {
                    continue;
                }
                // Never strip a cell that currently has a friendly unit standing inside it.
                if self
                    .smooth_unit_cells
                    .binary_search(&(raw, cur_side))
                    .is_ok()
                {
                    continue;
                }
                let x = (idx % w) as isize;
                let y = (idx / w) as isize;

                let mut friendly_ortho = 0u8;
                let mut side_ortho = [0u8; MAX_SIDES];
                let mut side_best_owner = [0u16; MAX_SIDES];
                let mut side_diag = [0u8; MAX_SIDES];

                for (dx, dy, is_ortho) in [
                    (-1, 0, true),
                    (1, 0, true),
                    (0, -1, true),
                    (0, 1, true),
                    (-1, -1, false),
                    (1, -1, false),
                    (-1, 1, false),
                    (1, 1, false),
                ] {
                    let ny = y + dy;
                    if ny < 0 || ny >= h as isize {
                        continue;
                    }
                    let Some(nx) = self.grid.wrap_x(x + dx) else {
                        continue;
                    };
                    let nidx = ny as usize * w + nx;
                    if (self.grid.flags[nidx] & war_land) != war_land {
                        continue;
                    }
                    let n_owner = self.grid.owner[nidx];
                    let n_side = self.grid.side_of_country(n_owner);
                    if n_side < 0 {
                        continue;
                    }
                    if n_side == cur_side {
                        if is_ortho {
                            friendly_ortho += 1;
                        }
                    } else if self.are_hostile(cur_side as usize, n_side as usize)
                        && (n_side as usize) < MAX_SIDES
                    {
                        let ns = n_side as usize;
                        if is_ortho {
                            side_ortho[ns] += 1;
                            if side_best_owner[ns] == 0 {
                                side_best_owner[ns] = n_owner;
                            }
                        } else {
                            side_diag[ns] += 1;
                        }
                    }
                }

                let is_city = (self.city_bits[idx >> 6] & (1u64 << (idx & 63))) != 0;
                // Flip if surrounded on >=3 orthogonal sides by one hostile side (4 for cities),
                // or an isolated 1-cell diagonal/coastal spike (0 friendly ortho, >=2 hostile ortho + >=2 diag).
                let mut best_side = usize::MAX;
                let mut best_score = 0u8;
                for s in 0..self.side_count.min(MAX_SIDES) {
                    let oc = side_ortho[s];
                    let dc = side_diag[s];
                    let qualifies = if is_city {
                        oc >= 4
                    } else {
                        oc >= 3 || (friendly_ortho == 0 && oc >= 2 && dc >= 2)
                    };
                    if qualifies {
                        let score = oc * 4 + dc;
                        if score > best_score {
                            best_score = score;
                            best_side = s;
                        }
                    }
                }
                if best_side != usize::MAX && side_best_owner[best_side] > 0 {
                    let sov = self.grid.sovereign[idx];
                    let target_owner = if self.grid.side_of_country(sov) == best_side as i8 {
                        sov
                    } else {
                        side_best_owner[best_side]
                    };
                    if target_owner != cur_owner {
                        self.smooth_pending.push((idx, target_owner));
                    }
                }
            }
            if self.smooth_pending.is_empty() {
                break;
            }
            for i in 0..self.smooth_pending.len() {
                let (idx, new_owner) = self.smooth_pending[i];
                if self.grid.set_owner(idx, new_owner) {
                    self.set_cell_lock(idx, SMOOTH_LOCK_TICKS);
                }
            }
        }
    }

    fn update_bombs_and_explosions(&mut self) {
        if (self.config_flags & CFG_BOMBS_DISABLED) != 0 {
            self.bombs.clear();
        } else {
            // Update active bombs
            let mut i = self.bombs.len();
            while i > 0 {
                i -= 1;
                let step = 0.011
                    * if self.bombs[i].progress >= 0.5 {
                        1.0 + (self.bombs[i].progress - 0.5) * 2.5
                    } else {
                        1.0
                    };
                self.bombs[i].progress += step;
                let t = self.bombs[i].progress.min(1.0);
                let alt = (core::f32::consts::PI * t).sin() * self.bombs[i].peak_alt;
                self.bombs[i].cur_lat = self.bombs[i].start_lat
                    + (self.bombs[i].target_lat - self.bombs[i].start_lat) * t
                    + alt;
                self.bombs[i].cur_lng = self.bombs[i].start_lng
                    + (self.bombs[i].target_lng - self.bombs[i].start_lng) * t;

                if self.bombs[i].progress >= 1.0 {
                    let b = self.bombs.swap_remove(i);
                    self.explosions.push(Explosion {
                        lat: b.target_lat,
                        lng: b.target_lng,
                        life: 24,
                        max_radius: 20.0,
                    });
                    self.events.extend_from_slice(&[
                        EVENT_EXPLOSION,
                        (b.target_lat * 1000.0) as i32,
                        (b.target_lng * 1000.0) as i32,
                        0,
                    ]);
                    // Area damage via spatial grid
                    let (sx, sy) = Units::spatial_coords(b.target_lat, b.target_lng);
                    for dy in -1isize..=1 {
                        let ny = sy as isize + dy;
                        if ny < 0 || ny >= SPATIAL_H as isize {
                            continue;
                        }
                        for dx in -1isize..=1 {
                            let nx = ((sx as isize + dx).rem_euclid(SPATIAL_W as isize)) as usize;
                            let mut cur = self.units.cell_head[ny as usize * SPATIAL_W + nx];
                            let unit_len = self.units.len();
                            while cur >= 0 {
                                let u = cur as usize;
                                if u >= unit_len {
                                    break;
                                }
                                cur = self.units.unit_next[u];
                                if (self.units.flags[u] & UNIT_FLAG_DEAD) != 0 {
                                    continue;
                                }
                                if !self.are_hostile(b.side as usize, self.units.side[u] as usize) {
                                    continue;
                                }
                                let dlat = self.units.lat[u] - b.target_lat;
                                let dlng = wrap_lng_delta(self.units.lng[u] - b.target_lng);
                                let dsq = dlat * dlat + dlng * dlng;
                                if dsq < 0.25 {
                                    let falloff = (1.0 - dsq.sqrt() * 2.0).max(0.2);
                                    self.apply_damage(u, 2.8 * 4.0 * falloff, 0);
                                }
                            }
                        }
                    }
                }
            }

            // Occasional AI bomb launch
            if !self.bases.is_empty() && !self.units.is_empty() && self.rng.next_f32() < 0.02 {
                let bi = self.rng.range_usize(self.bases.len());
                let base_side = self.bases[bi].side as usize;
                let ui = self.rng.range_usize(self.units.len());
                if (self.units.flags[ui] & UNIT_FLAG_DEAD) == 0
                    && self.are_hostile(base_side, self.units.side[ui] as usize)
                {
                    let b = &self.bases[bi];
                    self.bombs.push(Bomb {
                        start_lat: b.lat,
                        start_lng: b.lng,
                        target_lat: self.units.lat[ui],
                        target_lng: self.units.lng[ui],
                        cur_lat: b.lat,
                        cur_lng: b.lng,
                        progress: 0.0,
                        peak_alt: 1.5 + self.rng.next_f32() * 2.5,
                        side: base_side as u8,
                    });
                }
            }
        }

        let mut ei = self.explosions.len();
        while ei > 0 {
            ei -= 1;
            if self.explosions[ei].life <= 1 {
                self.explosions.swap_remove(ei);
            } else {
                self.explosions[ei].life -= 1;
            }
        }
    }

    fn update_war_phases(&mut self) {
        for s in 0..self.side_count.min(MAX_SIDES) {
            let cur = self.grid.side_cells[s];
            let prev = self.side_prev_cells[s].max(1);
            let delta = (cur as f32 - prev as f32) / (prev as f32);
            let mp_ratio = if self.initial_side_soldiers[s] > 0.0 {
                self.side_soldiers[s] / self.initial_side_soldiers[s]
            } else {
                1.0
            };
            self.side_war_phase[s] = if delta < -0.04 || mp_ratio < 0.1 {
                3 // COLLAPSING
            } else if delta < -0.005 {
                2 // RETREATING
            } else if delta > 0.005 {
                1 // ADVANCING
            } else {
                0 // STALEMATE
            };
            self.side_prev_cells[s] = cur;
        }
    }

    fn check_capitulations_and_victory(&mut self) {
        if !self.persistent_mode && self.tick < self.war_grace_ticks {
            return;
        }
        // Check individual country capitulation
        let mut capitulated: Vec<(usize, u16, usize)> = Vec::new();
        for (slot, c) in self.countries.iter().enumerate() {
            if !c.active || c.side < 0 {
                continue;
            }
            let side = c.side as usize;
            if self.persistent_mode
                && ((self.pending_settle_mask & (1u8 << side)) != 0
                    || self.tick.saturating_sub(self.side_start_tick[side]) < self.war_grace_ticks)
            {
                continue;
            }
            let controlled = self.grid.country_controlled[c.id as usize];
            let initial = c.initial_cells.max(1);
            let pct = (controlled as f32) / (initial as f32);
            let collapsed = (pct < 0.12 && c.unit_count == 0)
                || (pct < 0.06)
                || (c.capital_lost && pct < 0.15)
                || (c.capital_lost && pct < 0.25 && c.unit_count <= 4)
                // Home-front collapse: mutinies & government fall after total war exhaustion
                || (c.war_support < 10.0 && pct < 0.65);
            if collapsed {
                // Only capitulate if actually has an active hostile opponent
                let mut has_enemy = false;
                for other in 0..self.side_count.min(MAX_SIDES) {
                    if self.are_hostile(side, other) && self.grid.side_cells[other] > 0 {
                        has_enemy = true;
                        break;
                    }
                }
                if has_enemy {
                    capitulated.push((slot, c.id, side));
                }
            }
        }

        for (slot, cid, old_side) in capitulated {
            self.countries[slot].active = false;
            self.countries[slot].side = -1;
            self.last_capitulation_tick = self.tick;

            // Find strongest hostile winner country
            let mut winner_side = 0usize;
            let mut best_cells = 0u32;
            for other in 0..self.side_count.min(MAX_SIDES) {
                if self.are_hostile(old_side, other) && self.grid.side_cells[other] > best_cells {
                    best_cells = self.grid.side_cells[other];
                    winner_side = other;
                }
            }
            let winner_country = self
                .countries
                .iter()
                .find(|c| c.active && c.side == winner_side as i8)
                .map(|c| c.id)
                .unwrap_or(0);

            // Hand over remaining unoccupied cells of capitulated country in active war bbox
            // via multi-source BFS from hostile-side occupied neighbors (falling back to
            // `winner_country` only for isolated zero-contact components).
            // Keep `self.grid.sovereign[idx]` intact until final treaty settlement (`apply_treaty`),
            // and update `owner` BEFORE clearing `country_side[cid]` so `set_owner` updates
            // `side_cells` and `country_controlled` cleanly.
            if winner_country > 0
                && self.grid.war_x0 < self.grid.war_x1
                && self.grid.war_y0 < self.grid.war_y1
            {
                let w = self.grid.width;
                let h = self.grid.height;
                let wx0 = self.grid.war_x0;
                let wy0 = self.grid.war_y0;
                let wx1 = self.grid.war_x1;
                let wy1 = self.grid.war_y1;

                let mut seeds: Vec<(usize, u16)> = Vec::new();
                for y in wy0..wy1 {
                    let row = y * w;
                    for x in wx0..wx1 {
                        let idx = row + x;
                        if !self.grid.is_land(idx) || self.grid.owner[idx] != cid {
                            continue;
                        }
                        let mut best_occ = 0u16;
                        let mut best_is_winner_side = false;
                        for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                            let ny = y as isize + dy;
                            if ny < 0 || ny >= h as isize {
                                continue;
                            }
                            let Some(nx) = self.grid.wrap_x(x as isize + dx) else {
                                continue;
                            };
                            let nidx = ny as usize * w + nx;
                            if !self.grid.is_land(nidx) {
                                continue;
                            }
                            let n_own = self.grid.owner[nidx];
                            if n_own == 0 || n_own == cid {
                                continue;
                            }
                            let n_side = self.grid.side_of_country(n_own);
                            if n_side < 0 || !self.are_hostile(old_side, n_side as usize) {
                                continue;
                            }
                            let is_win_side = n_side == winner_side as i8;
                            if best_occ == 0
                                || (is_win_side && !best_is_winner_side)
                                || (is_win_side == best_is_winner_side && n_own < best_occ)
                            {
                                best_occ = n_own;
                                best_is_winner_side = is_win_side;
                            }
                        }
                        if best_occ > 0 {
                            seeds.push((idx, best_occ));
                        }
                    }
                }

                let mut queue: Vec<usize> = Vec::with_capacity(seeds.len() * 2);
                for (idx, occ_id) in seeds {
                    if self.grid.owner[idx] == cid && self.grid.set_owner(idx, occ_id) {
                        queue.push(idx);
                    }
                }

                let mut head = 0usize;
                while head < queue.len() {
                    let u = queue[head];
                    head += 1;
                    let occ_id = self.grid.owner[u];
                    let ux = u % w;
                    let uy = u / w;
                    for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                        let ny = uy as isize + dy;
                        if ny < 0 || ny >= h as isize {
                            continue;
                        }
                        let Some(nx) = self.grid.wrap_x(ux as isize + dx) else {
                            continue;
                        };
                        let nidx = ny as usize * w + nx;
                        if self.grid.is_land(nidx)
                            && self.grid.owner[nidx] == cid
                            && self.grid.set_owner(nidx, occ_id)
                        {
                            queue.push(nidx);
                        }
                    }
                }

                // Fallback for isolated zero-contact components (e.g. unoccupied islands)
                for y in wy0..wy1 {
                    let row = y * w;
                    for x in wx0..wx1 {
                        let idx = row + x;
                        if self.grid.is_land(idx) && self.grid.owner[idx] == cid {
                            self.grid.set_owner(idx, winner_country);
                        }
                    }
                }

                // Integrate annexed country's cities, spawn cells, and mobilizable manpower into winner
                let loser_pop = self.countries[slot].pop;
                let loser_cities = core::mem::take(&mut self.countries[slot].own_city_indices);
                let loser_spawns = core::mem::take(&mut self.countries[slot].spawn_cells);
                let w_uid = winner_country as usize;
                if w_uid < self.country_slot.len() {
                    let w_slot = self.country_slot[w_uid];
                    if w_slot != u16::MAX {
                        let winner = &mut self.countries[w_slot as usize];
                        winner.pop += loser_pop;
                        for ci in loser_cities {
                            if let Some(city) = self.cities.get_mut(ci as usize) {
                                city.sovereign_id = winner_country;
                            }
                            winner.own_city_indices.push(ci);
                        }
                        for sc in loser_spawns {
                            if winner.spawn_cells.len() < 128 {
                                winner.spawn_cells.push(sc);
                            }
                        }
                    }
                }
                if winner_side < MAX_SIDES {
                    // Add annexed nation's mobilizable manpower pool (0.6% of pop, min 2,500)
                    let annexed_manpower = (loser_pop * 0.006).max(2_500.0);
                    self.side_recruitable[winner_side] += annexed_manpower;
                    self.side_soldiers[winner_side] += annexed_manpower;
                }
            }
            self.grid.country_side[cid as usize] = -1;

            // Disband capitulated country's units
            for u in 0..self.units.len() {
                if self.units.country[u] == cid {
                    self.units.flags[u] |= UNIT_FLAG_DEAD;
                }
            }
            self.units.purge_dead();

            self.events.extend_from_slice(&[
                EVENT_CAPITULATION,
                cid as i32,
                old_side as i32,
                winner_side as i32,
            ]);
        }

        // Check global war end: any active hostile pair left?
        let mut active_sides = [false; MAX_SIDES];
        for c in &self.countries {
            if c.active && c.side >= 0 && (c.side as usize) < MAX_SIDES {
                active_sides[c.side as usize] = true;
            }
        }
        let mut hostile_pair_alive = false;
        let mut last_active_side: i32 = -1;
        let side_limit = self.side_count.min(MAX_SIDES);
        for (a, &a_active) in active_sides.iter().enumerate().take(side_limit) {
            if a_active {
                last_active_side = a as i32;
                for (b, &b_active) in active_sides.iter().enumerate().take(side_limit).skip(a + 1) {
                    if b_active && self.are_hostile(a, b) {
                        hostile_pair_alive = true;
                    }
                }
            }
        }
        if self.persistent_mode {
            // Check each connected hostility component independently so one war ending
            // never halts or interrupts concurrent wars elsewhere on the globe.
            let mut visited = 0u8;
            for start in 0..side_limit {
                if (visited & (1u8 << start)) != 0 || !self.side_has_any_hostile(start) {
                    continue;
                }
                let mut comp_mask = 0u8;
                let mut stack = [0usize; MAX_SIDES];
                let mut sp = 0usize;
                stack[sp] = start;
                sp += 1;
                visited |= 1u8 << start;
                while sp > 0 {
                    sp -= 1;
                    let cur = stack[sp];
                    comp_mask |= 1u8 << cur;
                    for nxt in 0..side_limit {
                        if (visited & (1u8 << nxt)) == 0 && self.are_hostile(cur, nxt) {
                            visited |= 1u8 << nxt;
                            stack[sp] = nxt;
                            sp += 1;
                        }
                    }
                }
                if (comp_mask & self.pending_settle_mask) == comp_mask {
                    // Self-healing safety: re-emit once if still unsettled after 180 ticks.
                    let mut stale = true;
                    for (s, &since) in self.pending_settle_tick.iter().enumerate().take(side_limit)
                    {
                        if (comp_mask & (1u8 << s)) != 0 && self.tick.saturating_sub(since) < 180 {
                            stale = false;
                            break;
                        }
                    }
                    if !stale {
                        continue;
                    }
                }
                // Wait briefly after war declaration so all sides finish spawning before victory checks.
                let mut in_startup_grace = false;
                let mut active_count = 0u32;
                let mut winner: i32 = -1;
                let mut comp_units = 0u32;
                let mut comp_recruitable = 0.0f64;
                let mut comp_hostile_alive = false;
                for s in 0..side_limit {
                    if (comp_mask & (1u8 << s)) == 0 {
                        continue;
                    }
                    if self.tick.saturating_sub(self.side_start_tick[s])
                        < self.war_grace_ticks.min(30)
                    {
                        in_startup_grace = true;
                        break;
                    }
                    if active_sides[s] {
                        active_count += 1;
                        winner = s as i32;
                        comp_units += self.side_unit_counts[s];
                        comp_recruitable += self.side_recruitable[s];
                        for (other, &other_active) in
                            active_sides.iter().enumerate().take(side_limit).skip(s + 1)
                        {
                            if (comp_mask & (1u8 << other)) != 0
                                && other_active
                                && self.are_hostile(s, other)
                            {
                                comp_hostile_alive = true;
                            }
                        }
                    }
                }
                if in_startup_grace {
                    continue;
                }
                if !comp_hostile_alive {
                    self.pending_settle_mask |= comp_mask;
                    for (s, slot) in self
                        .pending_settle_tick
                        .iter_mut()
                        .enumerate()
                        .take(side_limit)
                    {
                        if (comp_mask & (1u8 << s)) != 0 {
                            *slot = self.tick;
                        }
                    }
                    let treaty_type = if active_count >= 1 { 1 } else { 2 };
                    self.events.extend_from_slice(&[
                        EVENT_SIDE_WAR_END,
                        treaty_type,
                        winner,
                        comp_mask as i32,
                    ]);
                } else if comp_units == 0 && comp_recruitable < self.nominal_personnel as f64 {
                    self.pending_settle_mask |= comp_mask;
                    for (s, slot) in self
                        .pending_settle_tick
                        .iter_mut()
                        .enumerate()
                        .take(side_limit)
                    {
                        if (comp_mask & (1u8 << s)) != 0 {
                            *slot = self.tick;
                        }
                    }
                    self.events
                        .extend_from_slice(&[EVENT_SIDE_WAR_END, 2, -1, comp_mask as i32]);
                }
            }
            return;
        }

        if !hostile_pair_alive {
            self.war_over = true;
            self.events
                .extend_from_slice(&[EVENT_WAR_OVER, 1, last_active_side, 0]);
        } else if self.units.is_empty() {
            self.war_over = true;
            self.events.extend_from_slice(&[EVENT_WAR_OVER, 2, -1, 0]);
        }
    }

    /// Settle a finished war's sides in-place without touching any other active war.
    /// `owner_pairs` contains flattened `[cell_idx, new_owner_id, ...]` produced by the
    /// peace conference. Returns the number of disbanded units.
    pub fn settle_sides(&mut self, side_mask: u8, owner_pairs: &[u32]) -> u32 {
        if side_mask == 0 {
            return 0;
        }
        let max_cid = self.grid.country_side.len();
        let mut cleared_country = vec![false; max_cid];
        for c in &self.countries {
            let matches_active = c.side >= 0 && (side_mask & (1u8 << (c.side as usize))) != 0;
            let matches_last =
                c.last_side >= 0 && (side_mask & (1u8 << (c.last_side as usize))) != 0;
            if (matches_active || matches_last) && (c.id as usize) < cleared_country.len() {
                cleared_country[c.id as usize] = true;
            }
        }

        // Apply final peace-conference sovereign/owner borders for settled cells.
        let grid_len = self.grid.len();
        let mut k = 0usize;
        while k + 1 < owner_pairs.len() {
            let idx = owner_pairs[k] as usize;
            let new_owner = owner_pairs[k + 1] as u16;
            k += 2;
            if idx < grid_len && self.grid.is_land(idx) {
                self.grid.sovereign[idx] = new_owner;
                self.grid.set_owner(idx, new_owner);
            }
        }

        // Clear any leftover occupation on settled countries' cells (leaving other wars untouched).
        let w = self.grid.width;
        for y in self.grid.war_y0..self.grid.war_y1 {
            let row = y * w;
            for x in self.grid.war_x0..self.grid.war_x1 {
                let idx = row + x;
                if (self.grid.flags[idx] & FLAG_WARZONE) == 0 {
                    continue;
                }
                let sov = self.grid.sovereign[idx] as usize;
                let own = self.grid.owner[idx] as usize;
                let sov_cleared = sov < cleared_country.len() && cleared_country[sov];
                let own_cleared = own < cleared_country.len() && cleared_country[own];
                if !sov_cleared && !own_cleared {
                    continue;
                }
                let sov_other_war = sov < self.grid.country_side.len()
                    && self.grid.country_side[sov] >= 0
                    && (side_mask & (1u8 << (self.grid.country_side[sov] as usize))) == 0;
                if !sov_other_war && sov > 0 && own != sov {
                    self.grid.set_owner(idx, sov as u16);
                }
            }
        }

        // Reset settled country slots so they return to peace and can fight again after truces.
        for c in &mut self.countries {
            let uid = c.id as usize;
            if uid < cleared_country.len() && cleared_country[uid] {
                c.side = -1;
                c.last_side = -1;
                c.active = false;
                c.unit_count = 0;
                c.city_count = 0;
                c.casualties = 0;
                c.last_casualties = 0;
                c.capital_lost = false;
                c.capital_fall_tick = 0;
                c.war_support = 75.0;
                c.fuel = 100.0;
                c.industry = 100.0;
                c.own_city_indices.clear();
                c.spawn_cells.clear();
                self.grid.country_side[uid] = -1;
            }
        }

        // Keep city sovereignty synchronized with settled borders for future wars.
        for city in &mut self.cities {
            let cell = city.cell as usize;
            if cell < grid_len {
                let sov = self.grid.sovereign[cell];
                if sov > 0 {
                    city.sovereign_id = sov;
                }
            }
        }

        // Disband units & active bombs belonging solely to the settled sides.
        let mut disbanded = 0u32;
        for u in 0..self.units.len() {
            let s = self.units.side[u] as usize;
            if s < MAX_SIDES && (side_mask & (1u8 << s)) != 0 {
                self.units.flags[u] |= UNIT_FLAG_DEAD;
                disbanded += 1;
            }
        }
        if disbanded > 0 {
            self.units.purge_dead();
        }
        self.bombs.retain(|b| {
            let s = b.side as usize;
            s >= MAX_SIDES || (side_mask & (1u8 << s)) == 0
        });
        self.pocket_clusters.retain(|cl| {
            let s = cl.side as usize;
            s >= MAX_SIDES || (side_mask & (1u8 << s)) == 0
        });
        for &raw in &self.cell_flip_lock_active {
            self.cell_flip_lock[raw as usize] = 0;
        }
        self.cell_flip_lock_active.clear();
        self.recent_flipped.clear();

        // Recycle side slots cleanly.
        for s in 0..MAX_SIDES {
            if (side_mask & (1u8 << s)) == 0 {
                continue;
            }
            for other in 0..MAX_SIDES {
                self.hostility[s * MAX_SIDES + other] = 0;
                self.hostility[other * MAX_SIDES + s] = 0;
            }
            self.side_soldiers[s] = 0.0;
            self.initial_side_soldiers[s] = 0.0;
            self.side_recruitable[s] = 0.0;
            self.side_casualties[s] = 0.0;
            self.side_unit_counts[s] = 0;
            self.side_city_counts[s] = 0;
            self.side_war_phase[s] = 0;
            self.side_prev_cells[s] = 0;
            self.side_start_tick[s] = 0;
            self.side_last_treaty_tick[s] = 0;
            self.pending_settle_tick[s] = 0;
            self.soldiers_per_unit[s] = self.nominal_personnel;
        }
        self.pending_settle_mask &= !side_mask;
        self.war_over = false;

        self.grid.rebuild_derived();
        self.units.rebuild_spatial(&self.grid);
        self.refresh_cities_and_coarse_units();
        self.rebuild_all_flow_fields();
        self.pack_coarse_overlay();
        self.grid.full_dirty = true;
        disbanded
    }

    pub fn apply_treaty(&mut self, treaty_type: i32, winner_side: i32) {
        self.war_over = true;
        if treaty_type == 1 && winner_side >= 0 && (winner_side as usize) < MAX_SIDES {
            // Full capitulation: winner annexes all hostile land and keeps occupied gains
            let winner_country = self
                .countries
                .iter()
                .find(|c| c.active && c.side == winner_side as i8)
                .map(|c| c.id)
                .unwrap_or(0);
            for y in self.grid.war_y0..self.grid.war_y1 {
                let row = y * self.grid.width;
                for x in self.grid.war_x0..self.grid.war_x1 {
                    let idx = row + x;
                    if (self.grid.flags[idx] & FLAG_WARZONE) == 0 {
                        continue;
                    }
                    let s = self.grid.side_at(idx);
                    if winner_country > 0
                        && s >= 0
                        && self.are_hostile(winner_side as usize, s as usize)
                    {
                        self.grid.set_owner(idx, winner_country);
                        self.grid.sovereign[idx] = winner_country;
                    } else if self.grid.owner[idx] > 0 {
                        self.grid.sovereign[idx] = self.grid.owner[idx];
                    }
                }
            }
        } else if treaty_type == 2 {
            // White peace: restore pre-war sovereign borders
            for y in self.grid.war_y0..self.grid.war_y1 {
                let row = y * self.grid.width;
                for x in self.grid.war_x0..self.grid.war_x1 {
                    let idx = row + x;
                    if (self.grid.flags[idx] & FLAG_WARZONE) != 0 && self.grid.sovereign[idx] > 0 {
                        let sov = self.grid.sovereign[idx];
                        self.grid.set_owner(idx, sov);
                    }
                }
            }
        } else {
            // Peace treaty (3): freeze current occupation into permanent sovereign borders
            for y in self.grid.war_y0..self.grid.war_y1 {
                let row = y * self.grid.width;
                for x in self.grid.war_x0..self.grid.war_x1 {
                    let idx = row + x;
                    if (self.grid.flags[idx] & FLAG_WARZONE) != 0 && self.grid.owner[idx] > 0 {
                        self.grid.sovereign[idx] = self.grid.owner[idx];
                    }
                }
            }
        }
        self.grid.full_dirty = true;
        self.units.clear();
        self.events
            .extend_from_slice(&[EVENT_WAR_OVER, treaty_type, winner_side, 0]);
    }

    fn pack_bombs_and_explosions(&mut self) {
        self.render_bombs.clear();
        for b in &self.bombs {
            self.render_bombs.push(b.cur_lng);
            self.render_bombs.push(b.cur_lat);
            self.render_bombs.push(b.start_lng);
            self.render_bombs.push(b.start_lat);
            self.render_bombs.push(b.progress);
            self.render_bombs.push(b.side as f32);
        }
        self.render_explosions.clear();
        for e in &self.explosions {
            self.render_explosions.push(e.lng);
            self.render_explosions.push(e.lat);
            self.render_explosions.push((e.life as f32) / 24.0);
            self.render_explosions.push(e.max_radius);
        }
    }

    fn pack_stats(&mut self) {
        self.side_stats_out.fill(0.0);
        // Sum live personnel per side
        let mut live_pers = [0.0f64; MAX_SIDES];
        for i in 0..self.units.len() {
            let s = self.units.side[i] as usize;
            if s < MAX_SIDES {
                live_pers[s] += self.units.personnel[i] as f64;
            }
        }
        for s in 0..MAX_SIDES {
            let off = s * SIDE_STATS_STRIDE;
            self.side_stats_out[off] = self.side_unit_counts[s] as f64;
            self.side_stats_out[off + 1] = live_pers[s];
            self.side_stats_out[off + 2] = self.side_recruitable[s];
            self.side_stats_out[off + 3] = self.side_casualties[s];
            self.side_stats_out[off + 4] = self.grid.side_cells[s] as f64;
            self.side_stats_out[off + 5] = self.side_city_counts[s] as f64;
            self.side_stats_out[off + 6] = self.side_war_phase[s] as f64;
            self.side_stats_out[off + 7] = if s < self.side_count && self.grid.side_cells[s] > 0 {
                1.0
            } else {
                0.0
            };
        }

        self.country_stats_out.clear();
        self.country_stats_out
            .reserve(self.countries.len() * COUNTRY_STATS_STRIDE);
        for c in &self.countries {
            let cid = c.id as usize;
            self.country_stats_out.push(c.id as u32);
            self.country_stats_out
                .push(self.grid.country_controlled[cid]);
            self.country_stats_out.push(self.grid.country_occupied[cid]);
            self.country_stats_out
                .push(c.casualties.min(u32::MAX as u64) as u32);
            self.country_stats_out.push(c.city_count);
            self.country_stats_out.push(c.unit_count);
            self.country_stats_out.push(if c.active { 1 } else { 0 });
            self.country_stats_out
                .push(c.industry.round().max(0.0) as u32);
            self.country_stats_out.push(c.fuel.round().max(0.0) as u32);
            self.country_stats_out
                .push(c.war_support.round().max(0.0) as u32);
            self.country_stats_out.push(c.doctrine as u32);
            self.country_stats_out
                .push(c.equipment.round().max(0.0) as u32);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_two_country_world(seed: u64) -> World {
        let mut w = World::new(200, 100, 0.2, seed);
        w.war_grace_ticks = 0;
        w.set_country(1, 0, 0, 0, 0, 0.0, 0.0, 50_000_000.0, 0);
        w.set_country(2, 1, 0, 0, 0, 0.0, 0.0, 50_000_000.0, 0);
        w.set_hostile(0, 1, true);
        for y in 20..80 {
            for x in 40..100 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
                w.grid.de_jure[idx] = 1;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
            for x in 100..160 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
                w.grid.de_jure[idx] = 2;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
        }
        w.add_city(50 * 200 + 60, 1, 2_000_000, true);
        w.add_city(50 * 200 + 140, 2, 2_000_000, true);
        w.set_side_manpower(0, 500_000.0, 200_000.0, 1000.0);
        w.set_side_manpower(1, 500_000.0, 200_000.0, 1000.0);
        for i in 0..40 {
            let y = 25 + (i % 50);
            let (lat1, lng1) = w.grid.cell_center(y * 200 + 96);
            w.units
                .spawn(lat1, lng1, 1, 0, 1000, 1000.0, 100.0, false, 0);
            let (lat2, lng2) = w.grid.cell_center(y * 200 + 104);
            w.units
                .spawn(lat2, lng2, 2, 1, 1000, 1000.0, 100.0, false, 0);
        }
        w.finalize_init();
        w
    }

    #[test]
    fn deterministic_simulation_and_combat() {
        let mut a = make_two_country_world(42);
        let mut b = make_two_country_world(42);
        a.step_ticks(90);
        b.step_ticks(90);
        assert_eq!(a.grid.owner, b.grid.owner);
        assert_eq!(a.units.render_units, b.units.render_units);
        assert_eq!(a.side_casualties, b.side_casualties);
        assert!(a.side_casualties[0] > 0.0 || a.side_casualties[1] > 0.0);
        assert!(!a.grid.dirty_pairs.is_empty());
        assert!(a.coarse_casualties.iter().any(|&c| c > 0));
    }

    #[test]
    fn stronger_side_pushes_and_captures() {
        let mut w = make_two_country_world(99);
        w.set_country_runtime(1, 0, 2, 2, 0.0, 0.0); // super buff for country 1
        let start_cells = w.grid.side_cells[0];
        w.step_ticks(120);
        assert!(w.grid.side_cells[0] > start_cells);
    }

    #[test]
    fn island_war_activates_naval_crossing() {
        let mut w = World::new(200, 100, 0.2, 7);
        w.war_grace_ticks = 0;
        w.set_country(1, 0, 0, 0, 0, 0.0, 0.0, 20_000_000.0, 0);
        w.set_country(2, 1, 0, 0, 0, 0.0, 0.0, 20_000_000.0, 0);
        w.set_hostile(0, 1, true);
        // Two islands separated by a water channel (x=70..80 is water)
        for y in 40..60 {
            for x in 50..70 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
            for x in 80..100 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
        }
        w.add_city(50 * 200 + 60, 1, 1_000_000, true);
        w.add_city(50 * 200 + 90, 2, 1_000_000, true);
        let (lat, lng) = w.grid.cell_center(50 * 200 + 68);
        w.units.spawn(lat, lng, 1, 0, 5000, 1000.0, 100.0, false, 0);
        w.finalize_init();
        assert!(w.ai.fields[0].naval_mode);
        let start_lng = w.units.lng[0];
        w.step_ticks(40);
        assert!(w.units.lng[0] > start_lng);
    }

    #[test]
    fn encircled_pocket_takes_attrition() {
        let mut w = make_two_country_world(123);
        // Drop an isolated country-1 unit deep inside country-2 land far from country-1's capital
        let (lat, lng) = w.grid.cell_center(50 * 200 + 152);
        w.units.clear();
        w.units.spawn(lat, lng, 1, 0, 1000, 1000.0, 100.0, false, 0);
        w.finalize_init();
        w.step_ticks(60);
        // Unit should be marked encircled and have lost health/personnel
        assert!(w.units.is_empty() || w.units.health[0] < 100.0);
    }

    #[test]
    fn bomb_detonation_with_simultaneous_unit_deaths_does_not_panic() {
        let mut w = make_two_country_world(77);
        w.unit_base_health = 8.0;
        w.units.clear();
        // Spawn fragile opposing units right on top of each other so units die every tick
        for i in 0..80 {
            let s = (i % 2) as u8;
            let lat = ((50.0 + (i % 4) as f32 * 0.15) * 0.2) - 90.0;
            let lng = ((if s == 0 { 99.8 } else { 100.2 }) * 0.2) - 180.0;
            w.units
                .spawn(lat, lng, (s + 1) as u16, s, 80, 500.0, 8.0, false, 0);
        }
        w.finalize_init();
        let (slat, slng) = w.grid.cell_center(50 * 200 + 70);
        let (tlat, tlng) = w.grid.cell_center(50 * 200 + 100);
        for t in 0..160 {
            if t < 40 {
                w.bombs.push(Bomb {
                    start_lat: slat,
                    start_lng: slng,
                    target_lat: tlat,
                    target_lng: tlng,
                    cur_lat: slat,
                    cur_lng: slng,
                    progress: 0.0,
                    peak_alt: 2.0,
                    side: 0,
                });
            }
            w.step_ticks(1);
        }
        assert!(w.tick >= 160 || w.war_over);
    }

    #[test]
    fn capitulation_transfers_manpower_and_cities_to_winner() {
        let mut w = make_two_country_world(88);
        let start_recruitable = w.side_recruitable[0];
        let start_cities = w.countries[0].own_city_indices.len();
        let start_pop = w.countries[0].pop;
        // Disband side-1 defenders and occupy 99% of country 2 so it capitulates cleanly
        for i in 0..w.units.len() {
            if w.units.side[i] == 1 {
                w.units.flags[i] |= UNIT_FLAG_DEAD;
            }
        }
        w.units.purge_dead();
        for y in 20..80 {
            for x in 100..159 {
                w.grid.set_owner(y * 200 + x, 1);
            }
        }
        w.step_ticks(60);
        assert!(w.countries[0].pop > start_pop);
        assert!(w.countries[0].own_city_indices.len() > start_cities);
        assert!(w.side_recruitable[0] > start_recruitable);
    }

    #[test]
    fn war_economy_tracks_industry_and_exhaustion_drives_peace_offers() {
        let mut w = make_two_country_world(5);
        assert!(
            w.countries
                .iter()
                .all(|c| c.doctrine != DOCTRINE_UNASSIGNED)
        );
        // Seize country 2's only industrial city: its industry collapses, the occupier's grows.
        w.grid.set_owner(50 * 200 + 140, 1);
        w.countries[1].war_support = 10.0;
        w.tick = 1200;
        w.last_treaty_tick = 0;
        w.events.clear();
        w.refresh_cities_and_coarse_units();
        w.update_war_economy();
        assert!(w.countries[1].industry < 50.0);
        assert!(w.countries[0].industry > 100.0);
        assert!(w.countries[1].war_support < 10.0);
        assert!(
            w.events
                .chunks(4)
                .any(|e| e[0] == EVENT_TREATY_OFFER && e[1] == 1)
        );
    }

    #[test]
    fn capital_fall_emits_event_and_lend_lease_reinforces_side() {
        let mut w = make_two_country_world(11);
        w.tick = 50;
        w.events.clear();
        w.grid.set_owner(50 * 200 + 140, 1);
        w.refresh_cities_and_coarse_units();
        assert!(
            w.events
                .chunks(4)
                .any(|e| e[0] == EVENT_CAPITAL_FALLEN && e[1] == 2 && e[2] == 1 && e[3] == 0)
        );
        // Capital-fall headline fires once, not on every refresh
        w.events.clear();
        w.refresh_cities_and_coarse_units();
        assert!(!w.events.chunks(4).any(|e| e[0] == EVENT_CAPITAL_FALLEN));

        let before = w.side_recruitable[1];
        let eq_before = w.countries[1].equipment;
        w.countries[1].fuel = 10.0;
        w.lend_lease(1, 25_000.0, 40.0, 30.0);
        assert_eq!(w.side_recruitable[1], before + 25_000.0);
        assert!(w.countries[1].equipment > eq_before);
        assert_eq!(w.countries[1].fuel, 40.0);
    }

    #[test]
    fn continuity_survives_a_handoff() {
        let mut a = make_two_country_world(21);
        a.step_ticks(120);
        assert!(
            a.countries.iter().any(|c| c.casualties > 0),
            "fighting happened"
        );
        let saved = a.export_continuity();
        let kinds: Vec<f64> = (0..a.units.len()).map(|i| a.units.kind[i] as f64).collect();

        // The resumed war is a fresh world built from the handoff, like the JS client does.
        let mut b = make_two_country_world(99);
        assert_eq!(b.tick, 0);
        let mut data = saved.clone();
        data.push(kinds.len() as f64);
        data.extend_from_slice(&kinds);
        assert!(b.import_continuity(&data));
        assert_eq!(b.tick, a.tick, "the war clock continues");
        assert_eq!(b.side_recruitable, a.side_recruitable);
        assert_eq!(b.side_casualties, a.side_casualties);
        for (ca, cb) in a.countries.iter().zip(&b.countries) {
            assert_eq!(ca.casualties, cb.casualties);
            assert_eq!(ca.war_support, cb.war_support);
            assert_eq!(ca.equipment, cb.equipment);
            assert_eq!(ca.doctrine, cb.doctrine);
        }
        let n = kinds.len().min(b.units.len());
        for i in 0..n {
            assert_eq!(
                b.units.kind[i] as f64, kinds[i],
                "unit {i} keeps its archetype"
            );
        }
        b.step_ticks(10);
        assert_eq!(b.tick, a.tick + 10);

        assert!(!b.import_continuity(&[]), "malformed buffers are refused");
        assert!(
            !b.import_continuity(&[2.0, 0.0, 0.0, 0.0, 0.0, 8.0]),
            "wrong version refused"
        );
        assert!(
            !b.import_continuity(&saved[..10]),
            "truncated buffers are refused"
        );
    }

    #[test]
    fn neutral_neighbour_joins_running_war() {
        let mut w = make_two_country_world(5);
        // A neutral country west of the aggressor, outside the original war zone.
        for y in 20..80 {
            for x in 5..40 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 3;
                w.grid.sovereign[idx] = 3;
                w.grid.de_jure[idx] = 3;
                w.grid.flags[idx] = FLAG_LAND;
            }
        }
        w.add_city(50 * 200 + 20, 3, 1_500_000, true);
        w.step_ticks(20);
        let side1_before = w.grid.side_cells[1];
        let mustered = w.join_war(3, 1, 20_000_000.0, 60_000.0);
        assert!(mustered >= 3, "joiner musters a first wave, got {mustered}");
        assert!(w.grid.war_x0 <= 5, "war zone grows over the joiner");
        assert!((w.grid.flags[50 * 200 + 10] & FLAG_WARZONE) != 0);
        assert!(w.grid.side_cells[1] > side1_before);
        let slot = w.country_slot[3] as usize;
        assert!(w.countries[slot].active && w.countries[slot].side == 1);
        assert_eq!(w.countries[slot].own_city_indices.len(), 1);
        assert!(w.units.country.iter().filter(|&&c| c == 3).count() as u32 == mustered);
        assert_eq!(
            w.join_war(3, 1, 20_000_000.0, 60_000.0),
            0,
            "joins only once"
        );
        assert_eq!(
            w.join_war(9, 1, 1_000_000.0, 10_000.0),
            0,
            "landless countries can't join"
        );
        w.step_ticks(200);
    }

    #[test]
    fn capitulation_preserves_sovereign_warzone_and_flood_fills_pockets() {
        let mut w = World::new(200, 100, 0.2, 42);
        w.war_grace_ticks = 0;
        // Side 0: country 1 (winner_country, at x=10..30) and ally country 3 (at x=30..50).
        // Side 1: country 2 (mainland at x=50..90, isolated island at x=120..135),
        //         plus ally country 4 (at x=150..170) so the war stays active after 2 capitulates.
        w.set_country(1, 0, 0, 0, 0, 0.0, 0.0, 50_000_000.0, 0);
        w.set_country(3, 0, 0, 0, 0, 0.0, 0.0, 20_000_000.0, 0);
        w.set_country(2, 1, 0, 0, 0, 0.0, 0.0, 20_000_000.0, 0);
        w.set_country(4, 1, 0, 0, 0, 0.0, 0.0, 40_000_000.0, 0);
        w.set_hostile(0, 1, true);

        for y in 30..60 {
            for x in 10..30 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
            for x in 30..50 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 3;
                w.grid.sovereign[idx] = 3;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
            for x in 50..90 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
            for x in 150..170 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 4;
                w.grid.sovereign[idx] = 4;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
        }
        // Isolated zero-contact island of country 2 surrounded by water (15 cells)
        for y in 40..45 {
            for x in 120..123 {
                let idx = y * 200 + x;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
            }
        }
        w.add_city(45 * 200 + 20, 1, 1_000_000, true);
        w.add_city(45 * 200 + 40, 3, 1_000_000, true);
        w.add_city(45 * 200 + 160, 4, 1_000_000, true);
        let (lat1, lng1) = w.grid.cell_center(45 * 200 + 20);
        w.units
            .spawn(lat1, lng1, 1, 0, 1000, 1000.0, 100.0, false, 0);
        let (lat4, lng4) = w.grid.cell_center(45 * 200 + 160);
        w.units
            .spawn(lat4, lng4, 4, 1, 1000, 1000.0, 100.0, false, 0);
        w.finalize_init();

        // Ally 3 occupies x=50..88 of country 2, leaving a 60-cell unoccupied mainland
        // pocket (x=88..90) + 15-cell island = 75 / 1215 (< 8% with 0 units -> capitulates).
        for y in 30..60 {
            for x in 50..88 {
                w.grid.set_owner(y * 200 + x, 3);
            }
        }
        w.step_ticks(60);

        let slot2 = w.country_slot[2] as usize;
        assert!(!w.countries[slot2].active, "country 2 capitulated");
        assert!(!w.war_over, "country 4 keeps side 1 in the war");

        // Sovereign stays intact mid-war; mainland pocket flood-fills into local occupier 3;
        // zero-contact island falls back to winner_country (1).
        for y in 30..60 {
            for x in 50..90 {
                let idx = y * 200 + x;
                assert_eq!(w.grid.sovereign[idx], 2, "sovereign stays 2 at ({x},{y})");
                assert_eq!(
                    w.grid.owner[idx], 3,
                    "mainland pocket merges into contiguous occupier 3 at ({x},{y})"
                );
            }
        }
        for y in 40..45 {
            for x in 120..123 {
                let idx = y * 200 + x;
                assert_eq!(w.grid.sovereign[idx], 2, "island sovereign stays 2");
                assert_eq!(
                    w.grid.owner[idx], 1,
                    "zero-contact island falls back to winner_country 1"
                );
            }
        }

        // Rebuilding derived grid keeps FLAG_WARZONE on occupied cells of capitulated nations.
        w.grid.rebuild_derived();
        assert!(w.grid.is_warzone(45 * 200 + 89));
        assert!(w.grid.is_warzone(42 * 200 + 121));
        assert_eq!(w.grid.country_controlled[2], 0);
        assert_eq!(w.grid.country_sovereign_cells[2], 1215);
    }

    #[test]
    fn persistent_mode_idle_fast_path_ticks_cleanly() {
        let mut w = World::new(64, 32, 1.0, 99);
        w.persistent_mode = true;
        w.finalize_init();
        let evs = w.step_ticks(30);
        assert_eq!(w.tick, 30);
        assert!(!w.war_over);
        assert_eq!(evs, 0);
    }

    #[test]
    fn persistent_mode_runs_concurrent_wars_and_settles_independently() {
        let mut w = World::new(200, 100, 0.25, 1337);
        w.persistent_mode = true;
        w.war_grace_ticks = 5;
        w.nominal_personnel = 500.0;
        // Paint four countries: War A (1 vs 2) on left, War B (3 vs 4) on right.
        for y in 20..50 {
            for x in 10..30 {
                let idx = y * 200 + x;
                w.grid.flags[idx] = FLAG_LAND;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
            }
            for x in 30..50 {
                let idx = y * 200 + x;
                w.grid.flags[idx] = FLAG_LAND;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
            }
            for x in 110..130 {
                let idx = y * 200 + x;
                w.grid.flags[idx] = FLAG_LAND;
                w.grid.owner[idx] = 3;
                w.grid.sovereign[idx] = 3;
            }
            for x in 130..150 {
                let idx = y * 200 + x;
                w.grid.flags[idx] = FLAG_LAND;
                w.grid.owner[idx] = 4;
                w.grid.sovereign[idx] = 4;
            }
        }
        w.add_city(35 * 200 + 20, 1, 500_000, true);
        w.add_city(35 * 200 + 40, 2, 300_000, true);
        w.add_city(35 * 200 + 120, 3, 500_000, true);
        w.add_city(35 * 200 + 140, 4, 500_000, true);
        w.finalize_init();

        w.set_hostile(0, 1, true);
        assert!(w.join_war(1, 0, 1_000_000.0, 20_000.0) > 0);
        assert!(w.join_war(2, 1, 600_000.0, 10_000.0) > 0);

        w.set_hostile(2, 3, true);
        assert!(w.join_war(3, 2, 1_000_000.0, 20_000.0) > 0);
        assert!(w.join_war(4, 3, 1_000_000.0, 20_000.0) > 0);

        // Overrun country 2 in War A while War B remains balanced.
        for y in 20..50 {
            for x in 30..50 {
                w.grid.set_owner(y * 200 + x, 1);
            }
        }
        let mut war_a_ended = false;
        for _ in 0..4 {
            w.step_ticks(15);
            for ev in w.events.as_chunks::<4>().0 {
                if ev[0] == EVENT_SIDE_WAR_END {
                    assert_eq!(ev[1], 1, "full capitulation");
                    assert_eq!(ev[2], 0, "side 0 won War A");
                    assert_eq!(ev[3], 0b0011, "only sides 0 and 1 ended");
                    war_a_ended = true;
                }
            }
        }
        assert!(war_a_ended, "War A should emit EVENT_SIDE_WAR_END");
        assert!(!w.war_over, "persistent world stays alive");
        assert!(w.are_hostile(2, 3), "War B stays hostile");

        // Settle War A: country 1 annexes country 2's western half (x 30..40).
        let mut pairs = Vec::new();
        for y in 20..50 {
            for x in 30..40 {
                pairs.push((y * 200 + x) as u32);
                pairs.push(1);
            }
        }
        let war_b_units_before = w.side_unit_counts[2] + w.side_unit_counts[3];
        let disbanded = w.settle_sides(0b0011, &pairs);
        assert!(disbanded > 0, "War A units disbanded");
        assert!(!w.are_hostile(0, 1), "War A hostility cleared");
        assert!(w.are_hostile(2, 3), "War B hostility untouched");
        assert_eq!(
            w.grid.sovereign[35 * 200 + 35],
            1,
            "annexed strip kept by country 1"
        );
        assert_eq!(
            w.grid.owner[35 * 200 + 45],
            2,
            "unannexed strip restored to country 2"
        );
        assert!(!w.grid.is_warzone(35 * 200 + 20), "War A cleared warzone");
        assert!(w.grid.is_warzone(35 * 200 + 120), "War B still warzone");
        w.step_ticks(2);
        assert!(
            w.side_unit_counts[2] + w.side_unit_counts[3] >= war_b_units_before.saturating_sub(4),
            "War B units kept fighting uninterrupted"
        );

        // Recycle slots 0 & 1: previously capitulated country 2 can fight again in a later war.
        w.set_hostile(0, 1, true);
        assert!(w.join_war(2, 1, 300_000.0, 10_000.0) > 0);
        assert!(w.join_war(1, 0, 1_300_000.0, 20_000.0) > 0);
    }

    #[test]
    fn step_ticks_preserves_events_across_single_tick_worker_bursts() {
        let mut w = World::new(120, 60, 0.25, 2026);
        w.persistent_mode = true;
        w.war_grace_ticks = 5;
        w.nominal_personnel = 500.0;
        for y in 15..35 {
            for x in 10..26 {
                let idx = y * 120 + x;
                w.grid.flags[idx] = FLAG_LAND;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
            }
            for x in 26..42 {
                let idx = y * 120 + x;
                w.grid.flags[idx] = FLAG_LAND;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
            }
        }
        w.add_city(25 * 120 + 18, 1, 500_000, true);
        w.add_city(25 * 120 + 34, 2, 300_000, true);
        w.finalize_init();
        w.set_hostile(0, 1, true);
        assert!(w.join_war(1, 0, 1_000_000.0, 15_000.0) > 0);
        assert!(w.join_war(2, 1, 500_000.0, 8_000.0) > 0);
        for y in 15..35 {
            for x in 26..42 {
                w.grid.set_owner(y * 120 + x, 1);
            }
        }
        // Simulate worker calling step_ticks(1) 75 times (crossing tick 60 + 15 extra ticks)
        // WITHOUT calling events.clear() between steps.
        for _ in 0..75 {
            w.step_ticks(1);
        }
        assert!(
            w.events
                .as_chunks::<4>()
                .0
                .iter()
                .any(|e| e[0] == EVENT_SIDE_WAR_END && e[3] == 0b0011),
            "EVENT_SIDE_WAR_END must survive subsequent step_ticks(1) calls until drained"
        );
    }

    #[test]
    fn pocket_wipe_clusters_report_separate_exact_locations() {
        let mut w = World::new(120, 60, 0.25, 42);
        w.tick = 100;
        // Two distant simultaneous pockets on the same side (Chihuahua/Sonora vs Louisiana)
        w.record_pocket_loss(1, 26.2, -108.4, 1_400);
        w.record_pocket_loss(1, 26.4, -108.1, 1_200);
        w.record_pocket_loss(1, 30.1, -90.2, 2_500);
        // Also an unrelated pocket from a concurrent war on side 3 in Europe
        w.record_pocket_loss(3, 48.5, 16.3, 3_000);

        w.tick = 112; // past idle flush threshold (>= 10 ticks)
        w.flush_pocket_wipe_clusters();

        let wipes: Vec<(f32, f32, i32)> = w
            .events
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|e| e[0] == EVENT_POCKET_WIPE)
            .map(|e| (e[2] as f32 / 100.0, e[1] as f32 / 100.0, e[3]))
            .collect();
        assert_eq!(
            wipes.len(),
            3,
            "each distant pocket must emit separately: {wipes:?}"
        );
        assert!(
            wipes.iter().any(|&(lat, lng, men)| (lat - 26.3).abs() < 0.3
                && (lng - (-108.26)).abs() < 0.3
                && men == 2_600),
            "west Mexico pocket centered on actual kills: {wipes:?}"
        );
        assert!(
            wipes.iter().any(|&(lat, lng, men)| (lat - 30.1).abs() < 0.2
                && (lng - (-90.2)).abs() < 0.2
                && men == 2_500),
            "Louisiana pocket centered on actual kills: {wipes:?}"
        );
        assert!(
            wipes.iter().any(|&(lat, lng, men)| (lat - 48.5).abs() < 0.2
                && (lng - 16.3).abs() < 0.2
                && men == 3_000),
            "concurrent war pocket never averaged with Americas: {wipes:?}"
        );
    }

    #[test]
    fn narrow_coastal_strait_enables_sea_crossing_even_with_mainland_front() {
        let mut w = World::new(120, 60, 0.25, 99);
        // Mainland dry-land frontier: country 1 at x=12..24, country 2 at x=24..36, y=12..28
        for y in 12..28 {
            for x in 12..24 {
                let idx = y * 120 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
            }
            for x in 24..36 {
                let idx = y * 120 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
            }
        }
        // Separate friendly coast at x=56..58 (coarse cx=14) facing tiny hostile island at x=61..63 (coarse cx=15)
        // separated by a 3-fine-cell water strait (x=58, 59, 60).
        for y in 20..24 {
            for x in 56..58 {
                let idx = y * 120 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
            }
            for x in 61..63 {
                let idx = y * 120 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
            }
        }
        w.set_country(1, 0, 0, 0, 0, 0.0, 0.0, 1_000_000.0, 200);
        w.set_country(2, 1, 0, 0, 0, 0.0, 0.0, 1_000_000.0, 200);
        w.set_hostile(0, 1, true);
        w.add_city(20 * 120 + 16, 1, 500_000, true);
        w.add_city(20 * 120 + 30, 2, 500_000, true);
        w.finalize_init();

        assert!(
            w.grid.coarse_pair_has_land_bridge(5, 5, 6, 5, 1, 0),
            "mainland border must register as a dry-land bridge"
        );
        assert!(
            !w.grid.coarse_pair_has_land_bridge(14, 5, 15, 5, 1, 0),
            "3-cell water strait must NOT pose as a dry-land bridge"
        );

        w.rebuild_all_flow_fields();
        assert!(
            !w.ai.fields[0].naval_mode,
            "mainland front keeps pure naval_mode false"
        );
        let shore_idx = 21 * 120 + 57;
        assert!(
            w.ai.wants_sea_crossing(&w.grid, 0, shore_idx),
            "isolated shore facing hostile island across strait must allow sea crossing"
        );
        let (fl_lat, fl_lng) = w.ai.sample_direction(&w.grid, 0, shore_idx);
        assert!(
            fl_lng > 0.0 && fl_lat.abs() < 0.5,
            "shore flow vector must point east across the strait toward the island: ({fl_lat}, {fl_lng})"
        );
    }

    #[test]
    fn frontline_does_not_strobe_between_capture_and_smoothing() {
        let mut w = World::new(80, 40, 0.15, 777);
        for y in 4..36 {
            for x in 4..40 {
                let idx = y * 80 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
            }
            for x in 40..76 {
                let idx = y * 80 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
            }
        }
        w.set_country(1, 0, 0, 0, 0, 0.0, 0.0, 1_000_000.0, 1000);
        w.set_country(2, 1, 0, 0, 0, 0.0, 0.0, 1_000_000.0, 1000);
        w.set_hostile(0, 1, true);
        w.add_city(20 * 80 + 10, 1, 500_000, true);
        w.add_city(20 * 80 + 70, 2, 500_000, true);
        // Contested facing line right along x=39 vs x=40 (standoff ~0.22 deg, engaged range)
        for y in [12usize, 16, 20, 24, 28] {
            let (lat_a, lng_a) = w.grid.cell_center(y * 80 + 39);
            let (lat_b, lng_b) = w.grid.cell_center(y * 80 + 40);
            w.units
                .spawn(lat_a, lng_a, 1, 0, 1000, 1000.0, 100.0, false, 0);
            w.units
                .spawn(lat_b, lng_b, 2, 1, 1000, 1000.0, 100.0, false, 0);
        }
        // Plus an isolated brigade sitting deep inside enemy territory (like La Paz in Guatemala vs Honduras)
        let (lat_iso, lng_iso) = w.grid.cell_center(20 * 80 + 56);
        w.units
            .spawn(lat_iso, lng_iso, 1, 0, 1000, 1000.0, 100.0, false, 0);
        w.finalize_init();

        let len = w.grid.len();
        let mut prev_owner = w.grid.owner.clone();
        let mut last_flip_tick = vec![0u32; len];
        let mut flip_counts = vec![0u32; len];
        let mut rapid_reverts = 0u32;

        for t in 1..=64u32 {
            w.step_ticks(1);
            for i in 0..len {
                let now = w.grid.owner[i];
                if now != prev_owner[i] {
                    if last_flip_tick[i] > 0 && t.saturating_sub(last_flip_tick[i]) <= 12 {
                        rapid_reverts += 1;
                    }
                    last_flip_tick[i] = t;
                    flip_counts[i] += 1;
                    prev_owner[i] = now;
                }
            }
        }
        let max_flips_per_cell = flip_counts.iter().copied().max().unwrap_or(0);
        assert_eq!(
            rapid_reverts, 0,
            "no cell should strobe back and forth within 12 ticks"
        );
        assert!(
            max_flips_per_cell <= 2,
            "no single frontline cell should flip repeatedly over 64 ticks (got {max_flips_per_cell})"
        );
    }

    #[test]
    fn non_core_cities_and_uprising_de_jure_integration_work() {
        let mut w = World::new(80, 40, 0.25, 2026);
        w.persistent_mode = true;
        // Country 1 holds its own core (x=10..26) PLUS unintegrated country 3 core (x=26..42).
        for y in 10..30 {
            for x in 10..26 {
                let idx = y * 80 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
                w.grid.de_jure[idx] = 1;
            }
            for x in 26..42 {
                let idx = y * 80 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 1;
                w.grid.sovereign[idx] = 1;
                w.grid.de_jure[idx] = 3;
            }
            for x in 42..58 {
                let idx = y * 80 + x;
                w.grid.flags[idx] = FLAG_LAND | FLAG_WARZONE;
                w.grid.owner[idx] = 2;
                w.grid.sovereign[idx] = 2;
                w.grid.de_jure[idx] = 2;
            }
        }
        w.add_city(20 * 80 + 18, 1, 1_000_000, true); // core city of 1
        w.add_city(20 * 80 + 34, 1, 1_000_000, false); // non-core city (de_jure = 3)
        w.add_city(20 * 80 + 50, 2, 1_000_000, true); // core city of 2
        w.finalize_init();
        w.set_hostile(0, 1, true);
        assert!(w.join_war(1, 0, 10_000_000.0, 20_000.0) > 0);
        assert!(w.join_war(2, 1, 10_000_000.0, 20_000.0) > 0);

        let slot1 = w.slot_of(1).unwrap();
        // Effective initial industry of 1 = 1M (core) + 0.5M (non-core) = 1.5M
        assert!(
            (w.countries[slot1].initial_industry - 1_500_000.0).abs() < 1.0,
            "non-core city contributes 50% industry: got {}",
            w.countries[slot1].initial_industry
        );

        // Integrating de_jure=3 -> 1 raises industry above initial base (>130%)
        let integrated = w.set_de_jure_region(1, 3, 1);
        assert_eq!(integrated, 20 * 16);
        w.update_war_economy();
        assert!(
            w.countries[slot1].industry > 130.0,
            "integrating non-core city boosts industrial output to full capacity (got {})",
            w.countries[slot1].industry
        );

        // Re-mark a separatist core for country 4 and verify uprising cell claim + join_war
        for y in 12..24 {
            for x in 12..20 {
                w.grid.de_jure[y * 80 + x] = 4;
            }
        }
        let rebel_cells = w.claim_uprising_cells(4, 1);
        assert_eq!(rebel_cells, 12 * 8);
        w.set_hostile(2, 0, true);
        assert!(
            w.join_war(4, 2, 4_000_000.0, 12_000.0) > 0,
            "rebel nation musters brigades immediately on claimed uprising cells"
        );
    }
}
