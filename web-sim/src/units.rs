//! Struct-of-Arrays (SoA) unit store and zero-allocation flat counting-sort
//! spatial grid for O(1) combat, separation, and GPU instance-buffer packing.

use crate::grid::{Grid, MAX_SIDES};

pub const UNIT_FLAG_AT_SEA: u8 = 1 << 0;
pub const UNIT_FLAG_ENCIRCLED: u8 = 1 << 1;
pub const UNIT_FLAG_VICTORY_BOOST: u8 = 1 << 2;
pub const UNIT_FLAG_MOUNTAIN: u8 = 1 << 3;
pub const UNIT_FLAG_ALPENJAGER: u8 = 1 << 4;
pub const UNIT_FLAG_IN_BATTLE: u8 = 1 << 5;
pub const UNIT_FLAG_NAVAL_TRANSPORT: u8 = 1 << 6;
pub const UNIT_FLAG_DEAD: u8 = 1 << 7;

pub const UNIT_KIND_INFANTRY: u8 = 0;
pub const UNIT_KIND_ARMOR: u8 = 1;
pub const UNIT_KIND_ARTILLERY: u8 = 2;
pub const UNIT_KIND_AMPHIBIOUS: u8 = 3;

/// Spatial hash resolution: 1° x 1° cells -> 360 x 180 = 64,800 buckets.
pub const SPATIAL_W: usize = 360;
pub const SPATIAL_H: usize = 180;
pub const SPATIAL_LEN: usize = SPATIAL_W * SPATIAL_H;

/// 6 floats per unit in the GPU instance buffer:
/// `[prev_lng, prev_lat, curr_lng, curr_lat, packed_meta_bits, strength_ratio]`
pub const RENDER_UNIT_STRIDE: usize = 6;

pub struct Units {
    pub next_id: u32,
    pub id: Vec<u32>,
    pub lat: Vec<f32>,
    pub lng: Vec<f32>,
    pub prev_lat: Vec<f32>,
    pub prev_lng: Vec<f32>,
    pub health: Vec<f32>,
    pub max_health: Vec<f32>,
    pub personnel: Vec<u32>,
    pub personnel_cap: Vec<u32>,
    pub country: Vec<u16>,
    pub side: Vec<u8>,
    pub kind: Vec<u8>,
    pub org: Vec<f32>,
    /// Entrenchment level `0.0..=1.0`; builds while holding friendly ground, decays on movement.
    pub entrench: Vec<f32>,
    pub flags: Vec<u8>,
    pub deploy_ticks: Vec<u16>,
    pub victory_boost: Vec<u16>,
    pub encircled_ticks: Vec<u16>,
    pub last_combat_tick: Vec<u32>,
    /// Cached fine cell index computed once per tick.
    pub cell_idx: Vec<i32>,
    /// Per-tick temporary movement direction accumulators.
    pub dir_lat: Vec<f32>,
    pub dir_lng: Vec<f32>,

    // Flat counting-sort spatial grid (zero allocations per tick)
    pub cell_head: Vec<i32>,
    pub unit_next: Vec<i32>,
    pub touched_cells: Vec<u32>,

    // GPU-ready packed output buffers
    pub render_units: Vec<f32>,
    pub render_battles: Vec<f32>,
}

impl Default for Units {
    fn default() -> Self {
        Self::new()
    }
}

impl Units {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            id: Vec::with_capacity(4096),
            lat: Vec::with_capacity(4096),
            lng: Vec::with_capacity(4096),
            prev_lat: Vec::with_capacity(4096),
            prev_lng: Vec::with_capacity(4096),
            health: Vec::with_capacity(4096),
            max_health: Vec::with_capacity(4096),
            personnel: Vec::with_capacity(4096),
            personnel_cap: Vec::with_capacity(4096),
            country: Vec::with_capacity(4096),
            side: Vec::with_capacity(4096),
            kind: Vec::with_capacity(4096),
            org: Vec::with_capacity(4096),
            entrench: Vec::with_capacity(4096),
            flags: Vec::with_capacity(4096),
            deploy_ticks: Vec::with_capacity(4096),
            victory_boost: Vec::with_capacity(4096),
            encircled_ticks: Vec::with_capacity(4096),
            last_combat_tick: Vec::with_capacity(4096),
            cell_idx: Vec::with_capacity(4096),
            dir_lat: Vec::with_capacity(4096),
            dir_lng: Vec::with_capacity(4096),
            cell_head: vec![-1; SPATIAL_LEN],
            unit_next: Vec::with_capacity(4096),
            touched_cells: Vec::with_capacity(2048),
            render_units: Vec::with_capacity(4096 * RENDER_UNIT_STRIDE),
            render_battles: Vec::with_capacity(256 * 4),
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.id.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.id.is_empty()
    }

    pub fn clear(&mut self) {
        self.id.clear();
        self.lat.clear();
        self.lng.clear();
        self.prev_lat.clear();
        self.prev_lng.clear();
        self.health.clear();
        self.max_health.clear();
        self.personnel.clear();
        self.personnel_cap.clear();
        self.country.clear();
        self.side.clear();
        self.kind.clear();
        self.org.clear();
        self.entrench.clear();
        self.flags.clear();
        self.deploy_ticks.clear();
        self.victory_boost.clear();
        self.encircled_ticks.clear();
        self.last_combat_tick.clear();
        self.cell_idx.clear();
        self.dir_lat.clear();
        self.dir_lng.clear();
        self.unit_next.clear();
        self.render_units.clear();
        self.render_battles.clear();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn(
        &mut self,
        lat: f32,
        lng: f32,
        country: u16,
        side: u8,
        personnel: u32,
        nominal_personnel: f32,
        base_health: f32,
        is_alpenjager: bool,
        deploy_ticks: u16,
    ) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        // Deterministic combined-arms mix: 64% Infantry, 20% Armor, 12% Artillery, 4% Amphibious
        // (Alpenjäger mountain specialists always deploy as Infantry).
        let kind = if is_alpenjager {
            UNIT_KIND_INFANTRY
        } else {
            let bucket = (id.wrapping_mul(2654435761) >> 24) % 100;
            if bucket < 64 {
                UNIT_KIND_INFANTRY
            } else if bucket < 84 {
                UNIT_KIND_ARMOR
            } else if bucket < 96 {
                UNIT_KIND_ARTILLERY
            } else {
                UNIT_KIND_AMPHIBIOUS
            }
        };
        self.spawn_with_kind(
            lat,
            lng,
            country,
            side,
            kind,
            personnel,
            nominal_personnel,
            base_health,
            is_alpenjager,
            deploy_ticks,
        )
    }

    pub fn kind_hp_mult(kind: u8) -> f32 {
        match kind {
            UNIT_KIND_ARMOR => 1.22,
            UNIT_KIND_ARTILLERY => 0.88,
            UNIT_KIND_AMPHIBIOUS => 1.08,
            _ => 1.0,
        }
    }

    /// Re-assign a unit's combined-arms archetype, rescaling health for the new hull/HP multiplier.
    pub fn set_kind(&mut self, i: usize, kind: u8) {
        let old = self.kind[i];
        let new_kind = kind & 3;
        if old == new_kind {
            return;
        }
        let ratio = Self::kind_hp_mult(new_kind) / Self::kind_hp_mult(old);
        self.health[i] *= ratio;
        self.max_health[i] *= ratio;
        self.kind[i] = new_kind;
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn_with_kind(
        &mut self,
        lat: f32,
        lng: f32,
        country: u16,
        side: u8,
        kind: u8,
        personnel: u32,
        nominal_personnel: f32,
        base_health: f32,
        is_alpenjager: bool,
        deploy_ticks: u16,
    ) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let strength = (personnel as f32 / nominal_personnel.max(1.0)).max(0.1);
        let mtn_mult = if is_alpenjager { 1.25 } else { 1.0 };
        let kind_hp_mult = Self::kind_hp_mult(kind);
        let mh = base_health * strength * mtn_mult * kind_hp_mult;
        self.id.push(id);
        self.lat.push(lat);
        self.lng.push(lng);
        self.prev_lat.push(lat);
        self.prev_lng.push(lng);
        self.health.push(mh);
        self.max_health.push(mh);
        self.personnel.push(personnel);
        self.personnel_cap.push(personnel);
        self.country.push(country);
        self.side.push(side);
        self.kind.push(kind & 3);
        self.org.push(100.0);
        self.entrench.push(0.0);
        self.flags.push(if is_alpenjager {
            UNIT_FLAG_ALPENJAGER
        } else {
            0
        });
        self.deploy_ticks.push(deploy_ticks);
        self.victory_boost.push(0);
        self.encircled_ticks.push(0);
        self.last_combat_tick.push(0);
        self.cell_idx.push(-1);
        self.dir_lat.push(0.0);
        self.dir_lng.push(0.0);
        self.unit_next.push(-1);
        id
    }

    #[inline]
    pub fn swap_remove(&mut self, i: usize) {
        self.id.swap_remove(i);
        self.lat.swap_remove(i);
        self.lng.swap_remove(i);
        self.prev_lat.swap_remove(i);
        self.prev_lng.swap_remove(i);
        self.health.swap_remove(i);
        self.max_health.swap_remove(i);
        self.personnel.swap_remove(i);
        self.personnel_cap.swap_remove(i);
        self.country.swap_remove(i);
        self.side.swap_remove(i);
        self.kind.swap_remove(i);
        self.org.swap_remove(i);
        self.entrench.swap_remove(i);
        self.flags.swap_remove(i);
        self.deploy_ticks.swap_remove(i);
        self.victory_boost.swap_remove(i);
        self.encircled_ticks.swap_remove(i);
        self.last_combat_tick.swap_remove(i);
        self.cell_idx.swap_remove(i);
        self.dir_lat.swap_remove(i);
        self.dir_lng.swap_remove(i);
        self.unit_next.swap_remove(i);
    }

    /// Compact dead units in O(N) using swap-remove from back to front.
    pub fn purge_dead(&mut self) {
        let mut i = self.id.len();
        while i > 0 {
            i -= 1;
            if (self.flags[i] & UNIT_FLAG_DEAD) != 0
                || self.health[i] <= 0.0
                || self.personnel[i] == 0
            {
                self.swap_remove(i);
            }
        }
    }

    #[inline]
    pub fn spatial_coords(lat: f32, lng: f32) -> (usize, usize) {
        let sx = ((lng + 180.0).rem_euclid(360.0) as usize).min(SPATIAL_W - 1);
        let sy = ((lat + 90.0).clamp(0.0, 179.999) as usize).min(SPATIAL_H - 1);
        (sx, sy)
    }

    /// Rebuild flat spatial grid and cache each unit's fine grid index.
    pub fn rebuild_spatial(&mut self, grid: &Grid) {
        for &cell in &self.touched_cells {
            self.cell_head[cell as usize] = -1;
        }
        self.touched_cells.clear();
        let n = self.id.len();
        self.unit_next.resize(n, -1);

        for i in 0..n {
            let lat = self.lat[i];
            let lng = self.lng[i];
            self.prev_lat[i] = lat;
            self.prev_lng[i] = lng;
            self.dir_lat[i] = 0.0;
            self.dir_lng[i] = 0.0;

            let cidx = grid.cell_index(lat, lng).map(|v| v as i32).unwrap_or(-1);
            self.cell_idx[i] = cidx;

            let mut f =
                self.flags[i] & !(UNIT_FLAG_AT_SEA | UNIT_FLAG_MOUNTAIN | UNIT_FLAG_IN_BATTLE);
            if cidx < 0 || !grid.is_land(cidx as usize) {
                f |= UNIT_FLAG_AT_SEA;
            } else if grid.mountain_intensity(cidx as usize) > 0.15 {
                f |= UNIT_FLAG_MOUNTAIN;
            }
            if self.victory_boost[i] > 0 {
                f |= UNIT_FLAG_VICTORY_BOOST;
            } else {
                f &= !UNIT_FLAG_VICTORY_BOOST;
            }
            self.flags[i] = f;

            let (sx, sy) = Self::spatial_coords(lat, lng);
            let bucket = sy * SPATIAL_W + sx;
            let prev_head = self.cell_head[bucket];
            if prev_head < 0 {
                self.touched_cells.push(bucket as u32);
            }
            self.unit_next[i] = prev_head;
            self.cell_head[bucket] = i as i32;
        }
    }

    /// Pack all live units into a flat `Float32Array` ready for direct GPU upload.
    pub fn pack_render_buffer(&mut self, nominal_personnel: f32) {
        let n = self.id.len();
        self.render_units.clear();
        self.render_units.reserve(n * RENDER_UNIT_STRIDE);
        let inv_nom = 1.0 / nominal_personnel.max(1.0);
        for i in 0..n {
            let country = self.country[i] as u32;
            let side = (self.side[i] as u32) & 0x0F;
            let vis_flags = (self.flags[i] as u32) & 0x7F;
            let kind = (self.kind[i] as u32) & 0x03;
            let org_tier = ((self.org[i].clamp(0.0, 100.0) * 0.07).round() as u32).min(7);
            let packed_bits: u32 = (country & 0xFFFF)
                | (side << 16)
                | (vis_flags << 20)
                | (kind << 27)
                | (org_tier << 29);
            let strength_mult = (self.personnel[i] as f32) * inv_nom;
            self.render_units.push(self.prev_lng[i]);
            self.render_units.push(self.prev_lat[i]);
            self.render_units.push(self.lng[i]);
            self.render_units.push(self.lat[i]);
            self.render_units.push(f32::from_bits(packed_bits));
            self.render_units.push(strength_mult);
        }
    }

    /// Consolidate overlapping friendly units of the same country when a side
    /// has too many markers, preserving total personnel and health.
    pub fn consolidate(&mut self, soft_limit_per_side: usize, nominal_personnel: f32) {
        let mut side_counts = [0usize; MAX_SIDES];
        for &s in &self.side {
            if (s as usize) < MAX_SIDES {
                side_counts[s as usize] += 1;
            }
        }
        let mut any_over = false;
        for &c in &side_counts {
            if c > soft_limit_per_side {
                any_over = true;
                break;
            }
        }
        if !any_over {
            self.purge_dead();
            return;
        }

        let max_personnel = (nominal_personnel * 8.0) as u32;
        let merge_dist_sq = 0.22f32 * 0.22;
        let n = self.id.len();
        for i in 0..n {
            if (self.flags[i] & UNIT_FLAG_DEAD) != 0 {
                continue;
            }
            let s = self.side[i] as usize;
            if s >= MAX_SIDES || side_counts[s] <= soft_limit_per_side {
                continue;
            }
            if self.personnel[i] >= max_personnel || self.deploy_ticks[i] > 0 {
                continue;
            }
            let (sx, sy) = Self::spatial_coords(self.lat[i], self.lng[i]);
            let mut cur = self.cell_head[sy * SPATIAL_W + sx];
            while cur >= 0 {
                let j = cur as usize;
                cur = self.unit_next[j];
                if j <= i || (self.flags[j] & UNIT_FLAG_DEAD) != 0 {
                    continue;
                }
                if self.country[j] != self.country[i]
                    || self.kind[j] != self.kind[i]
                    || self.deploy_ticks[j] > 0
                    || self.personnel[j] >= max_personnel
                {
                    continue;
                }
                let dlat = self.lat[i] - self.lat[j];
                let dlng = crate::grid::wrap_lng_delta(self.lng[i] - self.lng[j]);
                if dlat * dlat + dlng * dlng > merge_dist_sq {
                    continue;
                }
                let room = max_personnel.saturating_sub(self.personnel[i]);
                if room == 0 {
                    break;
                }
                let move_p = room.min(self.personnel[j]);
                let move_cap = room.min(self.personnel_cap[j]);
                let move_h = if self.personnel[j] > 0 {
                    self.health[j] * (move_p as f32 / self.personnel[j] as f32)
                } else {
                    0.0
                };
                let total_p = (self.personnel[i] + move_p).max(1) as f32;
                self.org[i] = (self.org[i] * self.personnel[i] as f32
                    + self.org[j] * move_p as f32)
                    / total_p;
                self.entrench[i] = (self.entrench[i] * self.personnel[i] as f32
                    + self.entrench[j] * move_p as f32)
                    / total_p;
                self.personnel[i] += move_p;
                self.personnel_cap[i] += move_cap;
                self.health[i] += move_h;
                self.max_health[i] += move_h;

                self.personnel[j] -= move_p;
                self.personnel_cap[j] = self.personnel_cap[j].saturating_sub(move_cap);
                self.health[j] -= move_h;
                if self.personnel[j] == 0 || self.health[j] <= 0.1 {
                    self.flags[j] |= UNIT_FLAG_DEAD;
                    side_counts[s] = side_counts[s].saturating_sub(1);
                }
                if side_counts[s] <= soft_limit_per_side {
                    break;
                }
            }
        }
        self.purge_dead();
    }
}
