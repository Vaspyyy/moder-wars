//! Compact map grid, 4x coarse navigation grid, O(1) territory counters,
//! and deduplicated dirty-cell tracking for GPU texture sub-updates.

pub const MAX_SIDES: usize = 8;
pub const COARSE_SHIFT: usize = 2; // 4x4 fine cells per coarse cell
pub const COARSE_SIZE: usize = 1 << COARSE_SHIFT;

// Bit layout for `flags[cell]`:
//   bit 0 (0x01): land
//   bit 1 (0x02): active warzone
//   bit 2 (0x04): river
//   bits 3..7   : mountain intensity (0..31 -> 0.0..1.0)
pub const FLAG_LAND: u8 = 1 << 0;
pub const FLAG_WARZONE: u8 = 1 << 1;
pub const FLAG_RIVER: u8 = 1 << 2;
pub const MOUNTAIN_SHIFT: u8 = 3;

// Bit layout for `coarse_flags[cc]`:
//   bit 0 (0x01): has any land cell
//   bit 1 (0x02): coastal (has both land & water, or adjacent to water)
//   bit 2 (0x04): has river
//   bit 3 (0x08): has mountain
pub const CFLAG_LAND: u8 = 1 << 0;
pub const CFLAG_COAST: u8 = 1 << 1;
pub const CFLAG_RIVER: u8 = 1 << 2;
pub const CFLAG_MOUNTAIN: u8 = 1 << 3;

pub struct Grid {
    pub width: usize,
    pub height: usize,
    pub res: f32,
    pub inv_res: f32,
    pub wraps: bool,

    // Fine-resolution arrays (length = width * height)
    /// Current military/political controller country ID (0 = water/unclaimed).
    pub owner: Vec<u16>,
    /// Sovereign country ID (worldControlMap; changes on peace/capitulation).
    pub sovereign: Vec<u16>,
    /// Historical de jure country ID.
    pub de_jure: Vec<u16>,
    /// Packed land / warzone / river / mountain bitfield.
    pub flags: Vec<u8>,

    // 4x downsampled coarse grid for O(ms) flow fields, fronts, pockets & naval
    pub cw: usize,
    pub ch: usize,
    pub coarse_side: Vec<i8>,
    pub coarse_flags: Vec<u8>,
    /// Count of warzone cells per coarse cell (0 = outside active war).
    pub coarse_war_count: Vec<u8>,

    // Active war bounding box (fine coords, inclusive-exclusive)
    pub war_x0: usize,
    pub war_y0: usize,
    pub war_x1: usize,
    pub war_y1: usize,

    // Coarse war bounding box
    pub cwar_x0: usize,
    pub cwar_y0: usize,
    pub cwar_x1: usize,
    pub cwar_y1: usize,

    // Country -> side lookup (-1 = neutral/none)
    pub country_side: Vec<i8>,

    // O(1) incremental territory counters
    /// Cells where sovereign == c AND current owner's side == c's side.
    pub country_controlled: Vec<u32>,
    /// Cells where current owner == c.
    pub country_occupied: Vec<u32>,
    /// Total cells where sovereign == c.
    pub country_sovereign_cells: Vec<u32>,
    /// Total cells controlled by side s.
    pub side_cells: [u32; MAX_SIDES],

    // Deduplicated dirty cells since last drain (for incremental GPU texture upload)
    dirty_bits: Vec<u64>,
    /// Pairs of `[cell_index, new_owner as u32]` for binary transfer.
    pub dirty_pairs: Vec<u32>,
    pub dirty_bbox: [u32; 4], // [min_x, min_y, max_x, max_y]
    pub full_dirty: bool,
}

impl Grid {
    pub fn new(width: usize, height: usize, res: f32) -> Self {
        let len = width * height;
        let cw = width.div_ceil(COARSE_SIZE);
        let ch = height.div_ceil(COARSE_SIZE);
        let clen = cw * ch;
        let wraps = (width as f32) * res >= 359.5;
        Self {
            width,
            height,
            res,
            inv_res: if res > 0.0 { 1.0 / res } else { 10.0 },
            wraps,
            owner: vec![0; len],
            sovereign: vec![0; len],
            de_jure: vec![0; len],
            flags: vec![0; len],
            cw,
            ch,
            coarse_side: vec![-1; clen],
            coarse_flags: vec![0; clen],
            coarse_war_count: vec![0; clen],
            war_x0: 0,
            war_y0: 0,
            war_x1: width,
            war_y1: height,
            cwar_x0: 0,
            cwar_y0: 0,
            cwar_x1: cw,
            cwar_y1: ch,
            country_side: vec![-1; 1024],
            country_controlled: vec![0; 1024],
            country_occupied: vec![0; 1024],
            country_sovereign_cells: vec![0; 1024],
            side_cells: [0; MAX_SIDES],
            dirty_bits: vec![0; len.div_ceil(64)],
            dirty_pairs: Vec::with_capacity(4096),
            dirty_bbox: [u32::MAX, u32::MAX, 0, 0],
            full_dirty: true,
        }
    }

    pub fn ensure_country_capacity(&mut self, max_id: usize) {
        let needed = max_id + 2;
        if self.country_side.len() < needed {
            self.country_side.resize(needed, -1);
            self.country_controlled.resize(needed, 0);
            self.country_occupied.resize(needed, 0);
            self.country_sovereign_cells.resize(needed, 0);
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.owner.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.owner.is_empty()
    }

    #[inline]
    pub fn is_land(&self, idx: usize) -> bool {
        idx < self.flags.len() && (self.flags[idx] & FLAG_LAND) != 0
    }

    /// True if adjacent coarse blocks `(ux, uy)` and `(nx, ny)` (step `(dx, dy)` in `{-1,0,1}`)
    /// share at least one touching pair of fine-grid land cells along their boundary.
    /// Prevents 4x downsampled coastal islands across 1-3 cell straits from posing as dry-land bridges.
    #[inline]
    pub fn coarse_pair_has_land_bridge(
        &self,
        ux: usize,
        uy: usize,
        nx: usize,
        ny: usize,
        dx: isize,
        dy: isize,
    ) -> bool {
        let w = self.width;
        let h = self.height;
        if w == 0 || h == 0 {
            return false;
        }
        let u_x0 = ux << COARSE_SHIFT;
        let u_y0 = uy << COARSE_SHIFT;
        let u_x1 = (u_x0 + COARSE_SIZE).min(w);
        let u_y1 = (u_y0 + COARSE_SIZE).min(h);
        let n_x0 = nx << COARSE_SHIFT;
        let n_y0 = ny << COARSE_SHIFT;
        let n_x1 = (n_x0 + COARSE_SIZE).min(w);
        let n_y1 = (n_y0 + COARSE_SIZE).min(h);
        if u_x0 >= u_x1 || u_y0 >= u_y1 || n_x0 >= n_x1 || n_y0 >= n_y1 {
            return false;
        }
        if dy == 0 {
            let fx_u = if dx > 0 { u_x1 - 1 } else { u_x0 };
            let fx_n = if dx > 0 { n_x0 } else { n_x1 - 1 };
            let fy_end = u_y1.min(n_y1);
            for fy in u_y0..fy_end {
                let row = fy * w;
                if (self.flags[row + fx_u] & FLAG_LAND) != 0
                    && (self.flags[row + fx_n] & FLAG_LAND) != 0
                {
                    return true;
                }
            }
            false
        } else if dx == 0 {
            let fy_u = if dy > 0 { u_y1 - 1 } else { u_y0 };
            let fy_n = if dy > 0 { n_y0 } else { n_y1 - 1 };
            let row_u = fy_u * w;
            let row_n = fy_n * w;
            let fx_end = u_x1.min(n_x1);
            for fx in u_x0..fx_end {
                if (self.flags[row_u + fx] & FLAG_LAND) != 0
                    && (self.flags[row_n + fx] & FLAG_LAND) != 0
                {
                    return true;
                }
            }
            false
        } else {
            let fx_u = if dx > 0 { u_x1 - 1 } else { u_x0 };
            let fy_u = if dy > 0 { u_y1 - 1 } else { u_y0 };
            let fx_n = if dx > 0 { n_x0 } else { n_x1 - 1 };
            let fy_n = if dy > 0 { n_y0 } else { n_y1 - 1 };
            if (self.flags[fy_u * w + fx_u] & FLAG_LAND) == 0
                || (self.flags[fy_n * w + fx_n] & FLAG_LAND) == 0
            {
                return false;
            }
            // Require at least one orthogonal flank cell at the corner to be land so units
            // don't wedge on a single-pixel water pinch.
            (self.flags[fy_u * w + fx_n] & FLAG_LAND) != 0
                || (self.flags[fy_n * w + fx_u] & FLAG_LAND) != 0
        }
    }

    #[inline]
    pub fn is_warzone(&self, idx: usize) -> bool {
        idx < self.flags.len() && (self.flags[idx] & FLAG_WARZONE) != 0
    }

    #[inline]
    pub fn is_river(&self, idx: usize) -> bool {
        idx < self.flags.len() && (self.flags[idx] & FLAG_RIVER) != 0
    }

    #[inline]
    pub fn mountain_intensity(&self, idx: usize) -> f32 {
        if idx >= self.flags.len() {
            return 0.0;
        }
        ((self.flags[idx] >> MOUNTAIN_SHIFT) as f32) * (1.0 / 31.0)
    }

    #[inline]
    pub fn side_of_country(&self, country_id: u16) -> i8 {
        let id = country_id as usize;
        if id < self.country_side.len() {
            self.country_side[id]
        } else {
            -1
        }
    }

    #[inline]
    pub fn side_at(&self, idx: usize) -> i8 {
        if idx >= self.owner.len() {
            return -1;
        }
        let cid = self.owner[idx];
        if cid == 0 {
            -1
        } else {
            self.side_of_country(cid)
        }
    }

    #[inline]
    pub fn cell_index(&self, lat: f32, lng: f32) -> Option<usize> {
        let mut wl = lng + 180.0;
        if self.wraps {
            wl = wl.rem_euclid(360.0);
        } else if wl < 0.0 || wl >= 360.0 {
            return None;
        }
        let x = (wl * self.inv_res) as isize;
        let y = ((lat + 90.0) * self.inv_res) as isize;
        if x < 0 || y < 0 {
            return None;
        }
        let ux = x as usize;
        let uy = y as usize;
        if ux >= self.width || uy >= self.height {
            return None;
        }
        Some(uy * self.width + ux)
    }

    #[inline]
    pub fn cell_center(&self, idx: usize) -> (f32, f32) {
        let x = idx % self.width;
        let y = idx / self.width;
        let lat = (y as f32 + 0.5) * self.res - 90.0;
        let lng = (x as f32 + 0.5) * self.res - 180.0;
        (lat, lng)
    }

    #[inline]
    pub fn coarse_center(&self, cc: usize) -> (f32, f32) {
        let cx = cc % self.cw;
        let cy = cc / self.cw;
        let fx = (cx * COARSE_SIZE + COARSE_SIZE / 2).min(self.width - 1);
        let fy = (cy * COARSE_SIZE + COARSE_SIZE / 2).min(self.height - 1);
        let lat = (fy as f32 + 0.5) * self.res - 90.0;
        let lng = (fx as f32 + 0.5) * self.res - 180.0;
        (lat, lng)
    }

    #[inline]
    pub fn fine_to_coarse(&self, idx: usize) -> usize {
        let x = (idx % self.width) >> COARSE_SHIFT;
        let y = (idx / self.width) >> COARSE_SHIFT;
        y * self.cw + x
    }

    #[inline]
    pub fn wrap_x(&self, x: isize) -> Option<usize> {
        if x >= 0 && (x as usize) < self.width {
            Some(x as usize)
        } else if self.wraps {
            Some(x.rem_euclid(self.width as isize) as usize)
        } else {
            None
        }
    }

    #[inline]
    pub fn wrap_cx(&self, cx: isize) -> Option<usize> {
        if cx >= 0 && (cx as usize) < self.cw {
            Some(cx as usize)
        } else if self.wraps {
            Some(cx.rem_euclid(self.cw as isize) as usize)
        } else {
            None
        }
    }

    /// Rebuild all O(1) counters, warzone flags, bounding boxes, and 4x coarse grid.
    pub fn rebuild_derived(&mut self) {
        self.country_controlled.fill(0);
        self.country_occupied.fill(0);
        self.country_sovereign_cells.fill(0);
        self.side_cells.fill(0);
        self.coarse_side.fill(-1);
        self.coarse_flags.fill(0);
        self.coarse_war_count.fill(0);

        let mut wx0 = self.width;
        let mut wy0 = self.height;
        let mut wx1 = 0usize;
        let mut wy1 = 0usize;

        let len = self.owner.len();
        for idx in 0..len {
            let f = self.flags[idx];
            if (f & FLAG_LAND) == 0 {
                continue;
            }
            let sov = self.sovereign[idx] as usize;
            let own = self.owner[idx] as usize;
            let sov_side = if sov < self.country_side.len() {
                self.country_side[sov]
            } else {
                -1
            };
            let own_side = if own < self.country_side.len() {
                self.country_side[own]
            } else {
                -1
            };

            if sov > 0 && sov < self.country_sovereign_cells.len() {
                self.country_sovereign_cells[sov] += 1;
            }
            if own > 0 && own < self.country_occupied.len() {
                self.country_occupied[own] += 1;
            }
            if sov_side >= 0 || own_side >= 0 {
                // Mark as active warzone land (including occupied land of capitulated nations)
                self.flags[idx] = f | FLAG_WARZONE;
                if sov_side >= 0 && own_side == sov_side && sov < self.country_controlled.len() {
                    self.country_controlled[sov] += 1;
                }
                let x = idx % self.width;
                let y = idx / self.width;
                if x < wx0 {
                    wx0 = x;
                }
                if x + 1 > wx1 {
                    wx1 = x + 1;
                }
                if y < wy0 {
                    wy0 = y;
                }
                if y + 1 > wy1 {
                    wy1 = y + 1;
                }
            } else {
                self.flags[idx] = f & !FLAG_WARZONE;
            }
            if own_side >= 0 && (own_side as usize) < MAX_SIDES {
                self.side_cells[own_side as usize] += 1;
            }
        }

        if wx0 < wx1 && wy0 < wy1 {
            self.war_x0 = wx0;
            self.war_y0 = wy0;
            self.war_x1 = wx1;
            self.war_y1 = wy1;
            self.cwar_x0 = wx0 >> COARSE_SHIFT;
            self.cwar_y0 = wy0 >> COARSE_SHIFT;
            self.cwar_x1 = (wx1 + COARSE_SIZE - 1) >> COARSE_SHIFT;
            self.cwar_y1 = (wy1 + COARSE_SIZE - 1) >> COARSE_SHIFT;
        } else {
            self.war_x0 = 0;
            self.war_y0 = 0;
            self.war_x1 = 0;
            self.war_y1 = 0;
            self.cwar_x0 = 0;
            self.cwar_y0 = 0;
            self.cwar_x1 = 0;
            self.cwar_y1 = 0;
        }

        // Build coarse grid
        for cy in 0..self.ch {
            for cx in 0..self.cw {
                self.recompute_coarse_cell(cx, cy);
            }
        }
        // Mark coarse cells adjacent to pure water as coastal as well
        let cw = self.cw;
        let ch = self.ch;
        for cy in 0..ch {
            for cx in 0..cw {
                let cc = cy * cw + cx;
                if (self.coarse_flags[cc] & CFLAG_LAND) == 0
                    || (self.coarse_flags[cc] & CFLAG_COAST) != 0
                {
                    continue;
                }
                let mut touches_water = false;
                for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                    let ny = cy as isize + dy;
                    if ny < 0 || ny >= ch as isize {
                        continue;
                    }
                    if let Some(nx) = self.wrap_cx(cx as isize + dx)
                        && (self.coarse_flags[ny as usize * cw + nx] & CFLAG_LAND) == 0
                    {
                        touches_water = true;
                        break;
                    }
                }
                if touches_water {
                    self.coarse_flags[cc] |= CFLAG_COAST;
                }
            }
        }
    }

    pub fn recompute_coarse_cell(&mut self, cx: usize, cy: usize) {
        let fx0 = cx << COARSE_SHIFT;
        let fy0 = cy << COARSE_SHIFT;
        let fx1 = (fx0 + COARSE_SIZE).min(self.width);
        let fy1 = (fy0 + COARSE_SIZE).min(self.height);
        let mut land = 0u8;
        let mut water = 0u8;
        let mut war = 0u8;
        let mut river = false;
        let mut mtn = false;
        let mut side_counts = [0u8; MAX_SIDES];

        for fy in fy0..fy1 {
            let row = fy * self.width;
            for fx in fx0..fx1 {
                let idx = row + fx;
                let f = self.flags[idx];
                if (f & FLAG_LAND) == 0 {
                    water += 1;
                    continue;
                }
                land += 1;
                if (f & FLAG_WARZONE) != 0 {
                    war += 1;
                }
                if (f & FLAG_RIVER) != 0 {
                    river = true;
                }
                if (f >> MOUNTAIN_SHIFT) >= 6 {
                    mtn = true;
                }
                let s = self.side_at(idx);
                if s >= 0 && (s as usize) < MAX_SIDES {
                    side_counts[s as usize] += 1;
                }
            }
        }

        let mut best_side: i8 = -1;
        let mut best_count = 0u8;
        for (s, &c) in side_counts.iter().enumerate() {
            if c > best_count {
                best_count = c;
                best_side = s as i8;
            }
        }

        let cc = cy * self.cw + cx;
        let mut cf = 0u8;
        if land > 0 {
            cf |= CFLAG_LAND;
            if water > 0 {
                cf |= CFLAG_COAST;
            }
        }
        if river {
            cf |= CFLAG_RIVER;
        }
        if mtn {
            cf |= CFLAG_MOUNTAIN;
        }
        self.coarse_side[cc] = best_side;
        self.coarse_flags[cc] = cf;
        self.coarse_war_count[cc] = war;
    }

    /// Flip military owner of a single cell in O(1), updating all counters,
    /// coarse block, and dirty-cell delta buffer.
    #[inline]
    pub fn set_owner(&mut self, idx: usize, new_owner: u16) -> bool {
        let old_owner = self.owner[idx];
        if old_owner == new_owner {
            return false;
        }
        let old_side = self.side_of_country(old_owner);
        let new_side = self.side_of_country(new_owner);
        let sov = self.sovereign[idx] as usize;
        let sov_side = if sov < self.country_side.len() {
            self.country_side[sov]
        } else {
            -1
        };

        if (old_owner as usize) < self.country_occupied.len() && old_owner > 0 {
            self.country_occupied[old_owner as usize] =
                self.country_occupied[old_owner as usize].saturating_sub(1);
        }
        if (new_owner as usize) < self.country_occupied.len() && new_owner > 0 {
            self.country_occupied[new_owner as usize] += 1;
        }

        if old_side != new_side {
            if old_side >= 0 && (old_side as usize) < MAX_SIDES {
                self.side_cells[old_side as usize] =
                    self.side_cells[old_side as usize].saturating_sub(1);
            }
            if new_side >= 0 && (new_side as usize) < MAX_SIDES {
                self.side_cells[new_side as usize] += 1;
            }
            if sov_side >= 0 && sov < self.country_controlled.len() {
                if old_side == sov_side {
                    self.country_controlled[sov] = self.country_controlled[sov].saturating_sub(1);
                }
                if new_side == sov_side {
                    self.country_controlled[sov] += 1;
                }
            }
        }

        self.owner[idx] = new_owner;

        // Mark dirty for incremental GPU upload
        let word = idx >> 6;
        let bit = 1u64 << (idx & 63);
        if (self.dirty_bits[word] & bit) == 0 {
            self.dirty_bits[word] |= bit;
            self.dirty_pairs.push(idx as u32);
            self.dirty_pairs.push(new_owner as u32);
        } else {
            // Update already-queued pair or append; GPU upload applies in order so append is O(1)
            self.dirty_pairs.push(idx as u32);
            self.dirty_pairs.push(new_owner as u32);
        }

        let x = idx % self.width;
        let y = idx / self.width;
        let ux = x as u32;
        let uy = y as u32;
        if ux < self.dirty_bbox[0] {
            self.dirty_bbox[0] = ux;
        }
        if uy < self.dirty_bbox[1] {
            self.dirty_bbox[1] = uy;
        }
        if ux + 1 > self.dirty_bbox[2] {
            self.dirty_bbox[2] = ux + 1;
        }
        if uy + 1 > self.dirty_bbox[3] {
            self.dirty_bbox[3] = uy + 1;
        }

        // Keep coarse cell in sync when side changed
        if old_side != new_side {
            let cx = x >> COARSE_SHIFT;
            let cy = y >> COARSE_SHIFT;
            let prev_coast = self.coarse_flags[cy * self.cw + cx] & CFLAG_COAST;
            self.recompute_coarse_cell(cx, cy);
            self.coarse_flags[cy * self.cw + cx] |= prev_coast;
        }
        true
    }

    pub fn clear_dirty(&mut self) {
        for chunk in self.dirty_pairs.as_chunks::<2>().0 {
            let idx = chunk[0] as usize;
            self.dirty_bits[idx >> 6] = 0;
        }
        self.dirty_pairs.clear();
        self.dirty_bbox = [u32::MAX, u32::MAX, 0, 0];
        self.full_dirty = false;
    }
}

#[inline]
pub fn wrap_lng_delta(mut d: f32) -> f32 {
    if d > 180.0 {
        d -= 360.0;
    } else if d < -180.0 {
        d += 360.0;
    }
    d
}

#[inline]
pub fn wrap_lng(mut lng: f32) -> f32 {
    if lng >= 180.0 {
        lng -= 360.0;
    } else if lng < -180.0 {
        lng += 360.0;
    }
    lng
}
