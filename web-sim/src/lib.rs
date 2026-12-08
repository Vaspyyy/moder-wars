//! Zero-dependency C-ABI WebAssembly bindings for Modern Wars web simulation.
//!
//! Exposes direct linear-memory pointers for zero-copy binary transfer between
//! the simulation Web Worker and the WebGL2 renderer.

pub mod ai;
pub mod grid;
pub mod rng;
pub mod units;
pub mod world;

use core::alloc::Layout;
use std::alloc::{alloc as std_alloc, dealloc as std_dealloc};
use world::World;

static mut WORLD: Option<World> = None;

#[inline]
#[allow(static_mut_refs)]
fn world_ref() -> &'static World {
    unsafe { WORLD.as_ref().expect("world not initialized") }
}

#[inline]
#[allow(static_mut_refs)]
fn world_mut() -> &'static mut World {
    unsafe { WORLD.as_mut().expect("world not initialized") }
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return core::ptr::null_mut();
    }
    let layout = Layout::from_size_align(len, 8).unwrap();
    unsafe { std_alloc(layout) }
}

#[unsafe(no_mangle)]
#[allow(clippy::not_unsafe_ptr_arg_deref)]
pub extern "C" fn mw_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let layout = Layout::from_size_align(len, 8).unwrap();
    unsafe { std_dealloc(ptr, layout) }
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_world_create(width: u32, height: u32, grid_res: f32, seed: u64) -> u32 {
    let w = World::new(width as usize, height as usize, grid_res, seed);
    let len = w.grid.len() as u32;
    unsafe {
        WORLD = Some(w);
    }
    len
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_owner_ptr() -> *mut u16 {
    world_mut().grid.owner.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_sovereign_ptr() -> *mut u16 {
    world_mut().grid.sovereign.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_de_jure_ptr() -> *mut u16 {
    world_mut().grid.de_jure.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_flags_ptr() -> *mut u8 {
    world_mut().grid.flags.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_grid_len() -> u32 {
    world_ref().grid.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_config(flags: u32, war_grace_ticks: u32, max_units_per_side: u32) {
    let w = world_mut();
    w.config_flags = flags;
    w.war_grace_ticks = war_grace_ticks;
    w.max_units_per_side = max_units_per_side.max(16);
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_day_of_year(day: u32) {
    world_mut().day_of_year = (day % 366).max(1) as u16;
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_unit_params(nominal_personnel: f32, base_health: f32) {
    let w = world_mut();
    w.nominal_personnel = nominal_personnel.max(1.0);
    w.unit_base_health = base_health.max(1.0);
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_country(
    id: u16,
    side: i32,
    role: u8,
    strategy: u8,
    buff: u8,
    atk_pct: f32,
    def_pct: f32,
    pop: f64,
    initial_cells: u32,
) {
    world_mut().set_country(
        id,
        side as i8,
        role,
        strategy,
        buff,
        atk_pct,
        def_pct,
        pop,
        initial_cells,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_country_runtime(
    id: u16,
    role: u8,
    strategy: u8,
    buff: u8,
    atk_pct: f32,
    def_pct: f32,
) {
    world_mut().set_country_runtime(id, role, strategy, buff, atk_pct, def_pct);
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_hostile(a: u32, b: u32, hostile: u32) {
    world_mut().set_hostile(a as usize, b as usize, hostile != 0);
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_add_city(cell: u32, sovereign_id: u16, pop: u32, is_capital: u32) {
    world_mut().add_city(cell, sovereign_id, pop, is_capital != 0);
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_add_base(lat: f32, lng: f32, side: u8) {
    world_mut().add_base(lat, lng, side);
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_side_manpower(
    side: u32,
    total_soldiers: f64,
    recruitable: f64,
    soldiers_per_unit: f32,
) {
    world_mut().set_side_manpower(
        side as usize,
        total_soldiers,
        recruitable,
        soldiers_per_unit,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_spawn_unit(
    lat: f32,
    lng: f32,
    country_id: u16,
    side: u8,
    personnel: u32,
    is_alpenjager: u32,
    deploy_ticks: u16,
) -> u32 {
    let w = world_mut();
    let nom = w.nominal_personnel;
    let bh = w.unit_base_health;
    w.units.spawn(
        lat,
        lng,
        country_id,
        side,
        personnel,
        nom,
        bh,
        is_alpenjager != 0,
        deploy_ticks,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_finalize_init() {
    world_mut().finalize_init();
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_step(ticks: u32) -> u32 {
    world_mut().step_ticks(ticks) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_apply_treaty(treaty_type: i32, winner_side: i32) {
    world_mut().apply_treaty(treaty_type, winner_side);
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_persistent_mode(enabled: u32) {
    let w = world_mut();
    w.persistent_mode = enabled != 0;
    if w.persistent_mode {
        w.war_over = false;
    }
}

/// Resize the settle exchange buffer to `len` u32s (`[cell_idx, new_owner, ...]`) and return its ptr.
#[unsafe(no_mangle)]
pub extern "C" fn mw_settle_buf_ptr(len: u32) -> *mut u32 {
    let w = world_mut();
    if w.settle_buf.len() < len as usize {
        w.settle_buf.resize(len as usize, 0);
    }
    w.settle_buf.as_mut_ptr()
}

/// Apply the first `len` u32s of `settle_buf` and end all wars on sides in `side_mask`.
#[unsafe(no_mangle)]
pub extern "C" fn mw_settle_sides(side_mask: u32, len: u32) -> u32 {
    let w = world_mut();
    let n = (len as usize).min(w.settle_buf.len());
    let data = core::mem::take(&mut w.settle_buf);
    let disbanded = w.settle_sides((side_mask & 0xFF) as u8, &data[..n]);
    w.settle_buf = data;
    disbanded
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_lend_lease(side: u32, manpower: f64, equipment: f32, fuel: f32) {
    world_mut().lend_lease(side as usize, manpower, equipment, fuel);
}

/// Fill the continuity buffer with the current engine state; returns its length (f64s).
#[unsafe(no_mangle)]
pub extern "C" fn mw_export_continuity() -> u32 {
    let w = world_mut();
    w.continuity_buf = w.export_continuity();
    w.continuity_buf.len() as u32
}

/// Resize the continuity buffer to `len` f64s and return it for JS to fill.
#[unsafe(no_mangle)]
pub extern "C" fn mw_continuity_ptr(len: u32) -> *mut f64 {
    let w = world_mut();
    if w.continuity_buf.len() < len as usize {
        w.continuity_buf.resize(len as usize, 0.0);
    }
    w.continuity_buf.as_mut_ptr()
}

/// Restore the first `len` f64s of the continuity buffer (after `mw_finalize_init`).
#[unsafe(no_mangle)]
pub extern "C" fn mw_import_continuity(len: u32) -> u32 {
    let w = world_mut();
    let n = (len as usize).min(w.continuity_buf.len());
    let data = core::mem::take(&mut w.continuity_buf);
    let ok = w.import_continuity(&data[..n]);
    w.continuity_buf = data;
    if ok { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_join_war(country_id: u32, side: u32, pop: f64, manpower: f64) -> u32 {
    world_mut().join_war(country_id as u16, side as usize, pop, manpower)
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_tick() -> u32 {
    world_ref().tick
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_war_over() -> u32 {
    if world_ref().war_over { 1 } else { 0 }
}

// --- Zero-copy output pointers ---

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_units_ptr() -> *const f32 {
    world_ref().units.render_units.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_units_len() -> u32 {
    world_ref().units.render_units.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_battles_ptr() -> *const f32 {
    world_ref().units.render_battles.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_battles_len() -> u32 {
    world_ref().units.render_battles.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_bombs_ptr() -> *const f32 {
    world_ref().render_bombs.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_bombs_len() -> u32 {
    world_ref().render_bombs.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_explosions_ptr() -> *const f32 {
    world_ref().render_explosions.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_explosions_len() -> u32 {
    world_ref().render_explosions.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_plans_ptr() -> *const f32 {
    world_ref().ai.render_plans.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_render_plans_len() -> u32 {
    world_ref().ai.render_plans.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_coarse_w() -> u32 {
    world_ref().grid.cw as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_coarse_h() -> u32 {
    world_ref().grid.ch as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_coarse_overlay_ptr() -> *const u8 {
    world_ref().coarse_overlay.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_coarse_overlay_len() -> u32 {
    world_ref().coarse_overlay.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_coarse_overlay_dirty() -> u32 {
    if world_ref().coarse_overlay_dirty {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_clear_coarse_overlay_dirty() {
    world_mut().coarse_overlay_dirty = false;
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_dirty_pairs_ptr() -> *const u32 {
    world_ref().grid.dirty_pairs.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_dirty_pairs_len() -> u32 {
    world_ref().grid.dirty_pairs.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_dirty_bbox_ptr() -> *const u32 {
    world_ref().grid.dirty_bbox.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_clear_dirty() {
    world_mut().grid.clear_dirty();
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_side_stats_ptr() -> *const f64 {
    world_ref().side_stats_out.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_side_stats_len() -> u32 {
    world_ref().side_stats_out.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_country_stats_ptr() -> *const u32 {
    world_ref().country_stats_out.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_country_stats_len() -> u32 {
    world_ref().country_stats_out.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_events_ptr() -> *const i32 {
    world_ref().events.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_events_len() -> u32 {
    world_ref().events.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_clear_events() {
    world_mut().events.clear();
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_launch_bomb(
    start_lat: f32,
    start_lng: f32,
    target_lat: f32,
    target_lng: f32,
    side: u8,
) {
    let w = world_mut();
    w.bombs.push(world::Bomb {
        start_lat,
        start_lng,
        target_lat,
        target_lng,
        cur_lat: start_lat,
        cur_lng: start_lng,
        progress: 0.0,
        peak_alt: 1.0,
        side,
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_paint_cell(cell_idx: u32, new_owner: u16) {
    let w = world_mut();
    let idx = cell_idx as usize;
    if idx < w.grid.len() && w.grid.is_land(idx) {
        w.grid.set_owner(idx, new_owner);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_set_de_jure_region(owner_id: u16, old_de_jure: u16, new_de_jure: u16) -> u32 {
    world_mut().set_de_jure_region(owner_id, old_de_jure, new_de_jure)
}

#[unsafe(no_mangle)]
pub extern "C" fn mw_claim_uprising_cells(rebel_id: u16, occupier_id: u16) -> u32 {
    world_mut().claim_uprising_cells(rebel_id, occupier_id)
}
