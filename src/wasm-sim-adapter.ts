/**
 * TypeScript adapter for the Rust/WASM simulation engine (`mw_web_sim.wasm`).
 *
 * Used by `workers/war-simulation-worker.js` and Node/browser tests.
 * Transfers compact binary typed arrays between WASM linear memory and the
 * main thread with near-zero serialization overhead (< 0.2 ms/frame).
 */

export const WASM_PROTOCOL_VERSION = 3;
export const WASM_TICKS_PER_SECOND = 30;

export const CFG_MOUNTAINS = 1 << 0;
export const CFG_BOMBS_DISABLED = 1 << 1;
export const CFG_PEACE_DISABLED = 1 << 2;

export const FLAG_LAND = 1 << 0;
export const FLAG_WARZONE = 1 << 1;
export const FLAG_RIVER = 1 << 2;

export const EVENT_CAPITULATION = 1;
export const EVENT_WAR_OVER = 2;
export const EVENT_EXPLOSION = 3;
export const EVENT_TREATY_OFFER = 4;
export const EVENT_POCKET_WIPE = 5;
export const EVENT_CAPITAL_FALLEN = 6;
export const EVENT_SIDE_WAR_END = 7;

export const UNIT_KIND_INFANTRY = 0;
export const UNIT_KIND_ARMOR = 1;
export const UNIT_KIND_ARTILLERY = 2;
export const UNIT_KIND_AMPHIBIOUS = 3;
export const RENDER_PLAN_STRIDE = 8;

export const SIDE_STATS_STRIDE = 8;
export const COUNTRY_STATS_STRIDE = 12;

/** AI national doctrines, indexed by the `doctrine` country stat. */
export const DOCTRINE_NAMES = [
	"Deep Battle",
	"Attrition",
	"Expeditionary",
	"Guerrilla",
] as const;

export const WAR_PHASE_NAMES = [
	"STALEMATE",
	"ADVANCING",
	"RETREATING",
	"COLLAPSING",
] as const;

export interface WasmCountryInit {
	id: number;
	side: number;
	role?: string;
	strategy?: string;
	buff?: string;
	atkPct?: number;
	defPct?: number;
	pop?: number;
	initialCells?: number;
}

export interface WasmCityInit {
	cell: number;
	sovereignId: number;
	pop: number;
	isCapital: boolean;
}

export interface WasmBaseInit {
	lat: number;
	lng: number;
	side: number;
}

export interface WasmUnitInit {
	lat: number;
	lng: number;
	countryId: number;
	side: number;
	personnel: number;
	isAlpenjager?: boolean;
	deployTicks?: number;
}

export interface WasmSideManpowerInit {
	side: number;
	totalSoldiers: number;
	recruitable: number;
	soldiersPerUnit: number;
}

export interface WasmInitPayload {
	gridWidth: number;
	gridHeight: number;
	gridRes: number;
	seed: number;
	owner: Uint16Array;
	sovereign: Uint16Array;
	deJure: Uint16Array;
	landMask: Uint8Array;
	terrainMask: Float32Array | null;
	riverMask: Uint8Array | null;
	mountainsEnabled: boolean;
	bombsDisabled: boolean;
	peaceTreatiesDisabled: boolean;
	persistentMode?: boolean;
	dayOfYear?: number;
	warGraceTicks: number;
	maxUnitsPerSide: number;
	nominalPersonnel: number;
	unitBaseHealth: number;
	countries: WasmCountryInit[];
	hostilityMatrix: Array<[number, number, boolean]>;
	cities: WasmCityInit[];
	bases: WasmBaseInit[];
	sideManpower: WasmSideManpowerInit[];
	units: WasmUnitInit[];
	/**
	 * Engine state saved by the previous handoff of the same war, followed by
	 * `[unitCount, kind...]` for `units` (kind > 3 keeps the doctrine roll).
	 */
	continuity?: Float64Array | null;
}

export interface WasmControlPatch {
	mountainsEnabled?: boolean;
	bombsDisabled?: boolean;
	peaceTreatiesDisabled?: boolean;
	dayOfYear?: number;
	warGraceTicks?: number;
	maxUnitsPerSide?: number;
	countries?: Array<{
		id: number;
		role?: string;
		strategy?: string;
		buff?: string;
		atkPct?: number;
		defPct?: number;
	}>;
	hostilityMatrix?: Array<[number, number, boolean]>;
}

export interface WasmBinaryFrame {
	tick: number;
	warOver: boolean;
	fullGridSync: boolean;
	dirtyPairs: Uint32Array;
	dirtyBbox: Uint32Array;
	units: Float32Array;
	battles: Float32Array;
	bombs: Float32Array;
	explosions: Float32Array;
	plans: Float32Array;
	coarseW: number;
	coarseH: number;
	coarseOverlay: Uint8Array | null;
	sideStats: Float64Array;
	countryStats: Uint32Array;
	events: Int32Array;
	tickMs: number;
	ticksStepped: number;
}

export interface WasmHandoffState {
	tick: number;
	warOver: boolean;
	owner: Uint16Array;
	sovereign: Uint16Array;
	units: Float32Array;
	sideStats: Float64Array;
	countryStats: Uint32Array;
	events: Int32Array;
	/** Clock, side pools and war economy for resuming the same war (see `continuity`). */
	continuity: Float64Array;
}

interface WasmExports {
	mw_export_continuity?(): number;
	mw_continuity_ptr?(len: number): number;
	mw_import_continuity?(len: number): number;
	memory: WebAssembly.Memory;
	mw_world_create(w: number, h: number, res: number, seed: bigint): number;
	mw_owner_ptr(): number;
	mw_sovereign_ptr(): number;
	mw_de_jure_ptr(): number;
	mw_flags_ptr(): number;
	mw_grid_len(): number;
	mw_set_config(flags: number, warGraceTicks: number, maxUnits: number): void;
	mw_set_day_of_year?(day: number): void;
	mw_set_unit_params(nom: number, baseHealth: number): void;
	mw_set_country(
		id: number,
		side: number,
		role: number,
		strategy: number,
		buff: number,
		atkPct: number,
		defPct: number,
		pop: number,
		initialCells: number,
	): void;
	mw_set_country_runtime(
		id: number,
		role: number,
		strategy: number,
		buff: number,
		atkPct: number,
		defPct: number,
	): void;
	mw_set_hostile(a: number, b: number, hostile: number): void;
	mw_add_city(cell: number, sov: number, pop: number, isCap: number): void;
	mw_add_base(lat: number, lng: number, side: number): void;
	mw_set_side_manpower(
		side: number,
		total: number,
		recruitable: number,
		spu: number,
	): void;
	mw_spawn_unit(
		lat: number,
		lng: number,
		country: number,
		side: number,
		personnel: number,
		isAlpen: number,
		deployTicks: number,
	): number;
	mw_finalize_init(): void;
	mw_step(ticks: number): number;
	mw_apply_treaty(treatyType: number, winnerSide: number): void;
	mw_set_persistent_mode?(enabled: number): void;
	mw_settle_buf_ptr?(len: number): number;
	mw_settle_sides?(sideMask: number, len: number): number;
	mw_set_de_jure_region?(
		ownerId: number,
		oldDeJure: number,
		newDeJure: number,
	): number;
	mw_claim_uprising_cells?(rebelId: number, occupierId: number): number;
	mw_join_war?(
		countryId: number,
		side: number,
		pop: number,
		manpower: number,
	): number;
	mw_lend_lease?(
		side: number,
		manpower: number,
		equipment: number,
		fuel: number,
	): void;
	mw_launch_bomb(
		startLat: number,
		startLng: number,
		targetLat: number,
		targetLng: number,
		side: number,
	): void;
	mw_paint_cell(cellIdx: number, newOwner: number): void;
	mw_tick(): number;
	mw_war_over(): number;
	mw_render_units_ptr(): number;
	mw_render_units_len(): number;
	mw_render_battles_ptr(): number;
	mw_render_battles_len(): number;
	mw_render_bombs_ptr(): number;
	mw_render_bombs_len(): number;
	mw_render_explosions_ptr(): number;
	mw_render_explosions_len(): number;
	mw_render_plans_ptr(): number;
	mw_render_plans_len(): number;
	mw_coarse_w?(): number;
	mw_coarse_h?(): number;
	mw_coarse_overlay_ptr?(): number;
	mw_coarse_overlay_len?(): number;
	mw_coarse_overlay_dirty?(): number;
	mw_clear_coarse_overlay_dirty?(): void;
	mw_dirty_pairs_ptr(): number;
	mw_dirty_pairs_len(): number;
	mw_dirty_bbox_ptr(): number;
	mw_clear_dirty(): void;
	mw_side_stats_ptr(): number;
	mw_side_stats_len(): number;
	mw_country_stats_ptr(): number;
	mw_country_stats_len(): number;
	mw_events_ptr(): number;
	mw_events_len(): number;
	mw_clear_events(): void;
}

export function encodeRole(role?: string | null): number {
	return String(role || "").toUpperCase() === "SUPPORT" ? 1 : 0;
}

export function encodeStrategy(strategy?: string | null): number {
	switch (String(strategy || "").toUpperCase()) {
		case "DEFENSIVE":
			return 1;
		case "AGGRESSIVE":
			return 2;
		case "BLITZ":
			return 3;
		case "TURTLE":
			return 4;
		default:
			return 0;
	}
}

export function encodeBuff(buff?: string | null): number {
	switch (String(buff || "").toLowerCase()) {
		case "buff":
		case "buffed":
			return 1;
		case "super":
		case "superbuff":
			return 2;
		case "godly":
		case "god":
			return 3;
		case "weak":
		case "weakened":
			return 4;
		case "crippled":
		case "cripple":
			return 5;
		default:
			return 0;
	}
}

let cachedModulePromise: Promise<WebAssembly.Module> | null = null;

export async function loadWasmModule(
	wasmBytes?: ArrayBuffer | Uint8Array,
): Promise<WebAssembly.Module> {
	if (wasmBytes) {
		const copy =
			wasmBytes instanceof Uint8Array
				? wasmBytes.slice().buffer
				: wasmBytes.slice(0);
		return WebAssembly.compile(copy);
	}
	if (!cachedModulePromise) {
		const url = new URL("../assets/wasm/mw_web_sim.wasm", import.meta.url);
		cachedModulePromise = fetch(url).then(async (res) => {
			if (!res.ok) {
				throw new Error(`Failed to fetch WASM sim (${res.status}): ${url}`);
			}
			const bytes = await res.arrayBuffer();
			return WebAssembly.compile(bytes);
		});
	}
	return cachedModulePromise;
}

export function collectFrameTransferables(
	frame: WasmBinaryFrame,
): Transferable[] {
	const list: Transferable[] = [
		frame.dirtyPairs.buffer,
		frame.dirtyBbox.buffer,
		frame.units.buffer,
		frame.battles.buffer,
		frame.bombs.buffer,
		frame.explosions.buffer,
		frame.plans.buffer,
		frame.sideStats.buffer,
		frame.countryStats.buffer,
		frame.events.buffer,
	];
	if (frame.coarseOverlay) {
		list.push(frame.coarseOverlay.buffer);
	}
	return list;
}

export function collectHandoffTransferables(
	handoff: WasmHandoffState,
): Transferable[] {
	return [
		handoff.owner.buffer,
		handoff.sovereign.buffer,
		handoff.units.buffer,
		handoff.sideStats.buffer,
		handoff.countryStats.buffer,
		handoff.events.buffer,
		handoff.continuity.buffer,
	];
}

export class WasmSimulationEngine {
	private ex: WasmExports;
	private configFlags = CFG_MOUNTAINS;
	private warGraceTicks = 150;
	private maxUnitsPerSide = 2800;

	private constructor(instance: WebAssembly.Instance) {
		this.ex = instance.exports as unknown as WasmExports;
	}

	static async create(
		wasmBytes?: ArrayBuffer | Uint8Array,
	): Promise<WasmSimulationEngine> {
		const mod = await loadWasmModule(wasmBytes);
		const instance = await WebAssembly.instantiate(mod, {});
		return new WasmSimulationEngine(instance);
	}

	init(payload: WasmInitPayload) {
		const ex = this.ex;
		const len = ex.mw_world_create(
			payload.gridWidth,
			payload.gridHeight,
			payload.gridRes,
			BigInt(payload.seed >>> 0 || 1),
		);

		const mem = ex.memory.buffer;
		const ownerDst = new Uint16Array(mem, ex.mw_owner_ptr(), len);
		const sovDst = new Uint16Array(mem, ex.mw_sovereign_ptr(), len);
		const dejDst = new Uint16Array(mem, ex.mw_de_jure_ptr(), len);
		const flagsDst = new Uint8Array(mem, ex.mw_flags_ptr(), len);

		ownerDst.set(payload.owner.subarray(0, len));
		sovDst.set(payload.sovereign.subarray(0, len));
		dejDst.set(payload.deJure.subarray(0, len));

		const land = payload.landMask;
		const terrain = payload.terrainMask;
		const river = payload.riverMask;
		for (let i = 0; i < len; i++) {
			let f = 0;
			const l = land[i];
			if (l > 0) f |= FLAG_LAND;
			if (l === 2) f |= FLAG_WARZONE;
			if (river && river[i] > 0) f |= FLAG_RIVER;
			if (terrain) {
				const m = Math.min(15, Math.max(0, Math.round((terrain[i] || 0) * 15)));
				f |= m << 4;
			}
			flagsDst[i] = f;
		}

		this.configFlags =
			(payload.mountainsEnabled ? CFG_MOUNTAINS : 0) |
			(payload.bombsDisabled ? CFG_BOMBS_DISABLED : 0) |
			(payload.peaceTreatiesDisabled ? CFG_PEACE_DISABLED : 0);
		this.warGraceTicks = Math.max(1, Math.round(payload.warGraceTicks / 2));
		this.maxUnitsPerSide = Math.max(64, payload.maxUnitsPerSide || 2800);

		ex.mw_set_config(
			this.configFlags,
			this.warGraceTicks,
			this.maxUnitsPerSide,
		);
		if (
			typeof ex.mw_set_day_of_year === "function" &&
			payload.dayOfYear != null
		) {
			ex.mw_set_day_of_year(Math.max(1, Math.round(payload.dayOfYear)));
		}
		ex.mw_set_unit_params(
			payload.nominalPersonnel || 10_000,
			payload.unitBaseHealth || 100,
		);
		if (typeof ex.mw_set_persistent_mode === "function") {
			ex.mw_set_persistent_mode(payload.persistentMode ? 1 : 0);
		}

		for (const c of payload.countries) {
			ex.mw_set_country(
				c.id,
				c.side,
				encodeRole(c.role),
				encodeStrategy(c.strategy),
				encodeBuff(c.buff),
				c.atkPct ?? 0,
				c.defPct ?? 0,
				c.pop ?? 0,
				c.initialCells ?? 0,
			);
		}

		for (const [a, b, hostile] of payload.hostilityMatrix) {
			ex.mw_set_hostile(a, b, hostile ? 1 : 0);
		}

		for (const city of payload.cities) {
			ex.mw_add_city(
				city.cell,
				city.sovereignId,
				Math.max(0, Math.round(city.pop || 0)),
				city.isCapital ? 1 : 0,
			);
		}

		for (const base of payload.bases) {
			ex.mw_add_base(base.lat, base.lng, base.side);
		}

		for (const sm of payload.sideManpower) {
			ex.mw_set_side_manpower(
				sm.side,
				sm.totalSoldiers,
				sm.recruitable,
				sm.soldiersPerUnit,
			);
		}

		for (const u of payload.units) {
			ex.mw_spawn_unit(
				u.lat,
				u.lng,
				u.countryId,
				u.side,
				Math.max(1, Math.round(u.personnel)),
				u.isAlpenjager ? 1 : 0,
				Math.max(0, Math.round((u.deployTicks || 0) / 2)),
			);
		}

		ex.mw_finalize_init();

		// Resuming the same war after a handoff: restore its clock, pools and economy.
		const continuity = payload.continuity;
		if (
			continuity?.length &&
			typeof ex.mw_continuity_ptr === "function" &&
			typeof ex.mw_import_continuity === "function"
		) {
			const ptr = ex.mw_continuity_ptr(continuity.length);
			new Float64Array(ex.memory.buffer, ptr, continuity.length).set(
				continuity,
			);
			ex.mw_import_continuity(continuity.length);
		}
	}

	step(ticks = 1): number {
		return this.ex.mw_step(ticks);
	}

	get tick(): number {
		return this.ex.mw_tick();
	}

	get warOver(): boolean {
		return this.ex.mw_war_over() !== 0;
	}

	applyControl(patch: WasmControlPatch) {
		const ex = this.ex;
		let cfgDirty = false;
		if (patch.mountainsEnabled !== undefined) {
			this.configFlags = patch.mountainsEnabled
				? this.configFlags | CFG_MOUNTAINS
				: this.configFlags & ~CFG_MOUNTAINS;
			cfgDirty = true;
		}
		if (patch.bombsDisabled !== undefined) {
			this.configFlags = patch.bombsDisabled
				? this.configFlags | CFG_BOMBS_DISABLED
				: this.configFlags & ~CFG_BOMBS_DISABLED;
			cfgDirty = true;
		}
		if (patch.peaceTreatiesDisabled !== undefined) {
			this.configFlags = patch.peaceTreatiesDisabled
				? this.configFlags | CFG_PEACE_DISABLED
				: this.configFlags & ~CFG_PEACE_DISABLED;
			cfgDirty = true;
		}
		if (patch.warGraceTicks !== undefined) {
			this.warGraceTicks = Math.max(1, Math.round(patch.warGraceTicks / 2));
			cfgDirty = true;
		}
		if (patch.maxUnitsPerSide !== undefined) {
			this.maxUnitsPerSide = Math.max(64, patch.maxUnitsPerSide);
			cfgDirty = true;
		}
		if (cfgDirty) {
			ex.mw_set_config(
				this.configFlags,
				this.warGraceTicks,
				this.maxUnitsPerSide,
			);
		}
		if (
			patch.dayOfYear !== undefined &&
			typeof ex.mw_set_day_of_year === "function"
		) {
			ex.mw_set_day_of_year(Math.max(1, Math.round(patch.dayOfYear)));
		}
		if (patch.countries) {
			for (const c of patch.countries) {
				ex.mw_set_country_runtime(
					c.id,
					encodeRole(c.role),
					encodeStrategy(c.strategy),
					encodeBuff(c.buff),
					c.atkPct ?? 0,
					c.defPct ?? 0,
				);
			}
		}
		if (patch.hostilityMatrix) {
			for (const [a, b, hostile] of patch.hostilityMatrix) {
				ex.mw_set_hostile(a, b, hostile ? 1 : 0);
			}
		}
	}

	applyTreaty(treatyType: number, winnerSide: number) {
		this.ex.mw_apply_treaty(treatyType, winnerSide);
	}

	setPersistentMode(enabled: boolean) {
		if (typeof this.ex.mw_set_persistent_mode !== "function") return;
		this.ex.mw_set_persistent_mode(enabled ? 1 : 0);
	}

	setHostile(a: number, b: number, hostile: boolean) {
		this.ex.mw_set_hostile(
			Math.max(0, Math.round(a)),
			Math.max(0, Math.round(b)),
			hostile ? 1 : 0,
		);
	}

	/** Settle finished war sides in-place with flattened `[cell_idx, new_owner, ...]` borders. */
	settleSides(sideMask: number, ownerPairs?: Uint32Array | null): number {
		if (
			typeof this.ex.mw_settle_sides !== "function" ||
			typeof this.ex.mw_settle_buf_ptr !== "function"
		) {
			return 0;
		}
		const len = ownerPairs?.length || 0;
		if (len > 0 && ownerPairs) {
			const ptr = this.ex.mw_settle_buf_ptr(len);
			new Uint32Array(this.ex.memory.buffer, ptr, len).set(ownerPairs);
		}
		return this.ex.mw_settle_sides(sideMask & 0xff, len);
	}

	lendLease(side: number, manpower: number, equipment: number, fuel: number) {
		if (typeof this.ex.mw_lend_lease !== "function") return;
		this.ex.mw_lend_lease(
			Math.max(0, Math.round(side)),
			Math.max(0, manpower || 0),
			Math.max(0, equipment || 0),
			Math.max(0, fuel || 0),
		);
	}

	/** A neutral nation enters the running war; returns the brigades it musters at once. */
	joinWar(countryId: number, side: number, pop: number, manpower: number) {
		if (typeof this.ex.mw_join_war !== "function") return 0;
		return this.ex.mw_join_war(
			Math.max(0, Math.round(countryId)),
			Math.max(0, Math.round(side)),
			Math.max(0, pop || 0),
			Math.max(0, manpower || 0),
		);
	}

	launchBomb(
		startLat: number,
		startLng: number,
		targetLat: number,
		targetLng: number,
		side: number,
	) {
		this.ex.mw_launch_bomb(startLat, startLng, targetLat, targetLng, side);
	}

	paintCells(pairs: Uint32Array) {
		for (let i = 0; i < pairs.length; i += 2) {
			this.ex.mw_paint_cell(pairs[i], pairs[i + 1]);
		}
	}

	/** Integrate conquered cells in WASM (`de_jure` flips from `oldDeJure` to `newDeJure`). */
	setDeJureRegion(ownerId: number, oldDeJure: number, newDeJure: number) {
		if (typeof this.ex.mw_set_de_jure_region !== "function") return 0;
		return this.ex.mw_set_de_jure_region(
			Math.max(0, Math.round(ownerId)),
			Math.max(0, Math.round(oldDeJure)),
			Math.max(0, Math.round(newDeJure)),
		);
	}

	/** Transfer unintegrated `de_jure` cells from `occupierId` back to `rebelId` for an uprising. */
	claimUprisingCells(rebelId: number, occupierId: number) {
		if (typeof this.ex.mw_claim_uprising_cells !== "function") return 0;
		return this.ex.mw_claim_uprising_cells(
			Math.max(0, Math.round(rebelId)),
			Math.max(0, Math.round(occupierId)),
		);
	}

	spawnUnit(u: WasmUnitInit) {
		this.ex.mw_spawn_unit(
			u.lat,
			u.lng,
			u.countryId,
			u.side,
			Math.max(1, Math.round(u.personnel)),
			u.isAlpenjager ? 1 : 0,
			Math.max(0, Math.round((u.deployTicks || 0) / 4)),
		);
	}

	extractFrame(
		fullGridSync = false,
		tickMs = 0,
		ticksStepped = 0,
	): WasmBinaryFrame {
		const ex = this.ex;
		const mem = ex.memory.buffer;

		const dirtyLen = ex.mw_dirty_pairs_len();
		const dirtyPairs = dirtyLen
			? new Uint32Array(mem, ex.mw_dirty_pairs_ptr(), dirtyLen).slice()
			: new Uint32Array(0);
		const dirtyBbox = new Uint32Array(mem, ex.mw_dirty_bbox_ptr(), 4).slice();

		const unitsLen = ex.mw_render_units_len();
		const units = unitsLen
			? new Float32Array(mem, ex.mw_render_units_ptr(), unitsLen).slice()
			: new Float32Array(0);

		const battlesLen = ex.mw_render_battles_len();
		const battles = battlesLen
			? new Float32Array(mem, ex.mw_render_battles_ptr(), battlesLen).slice()
			: new Float32Array(0);

		const bombsLen = ex.mw_render_bombs_len();
		const bombs = bombsLen
			? new Float32Array(mem, ex.mw_render_bombs_ptr(), bombsLen).slice()
			: new Float32Array(0);

		const expLen = ex.mw_render_explosions_len();
		const explosions = expLen
			? new Float32Array(mem, ex.mw_render_explosions_ptr(), expLen).slice()
			: new Float32Array(0);

		const plansLen =
			typeof ex.mw_render_plans_len === "function"
				? ex.mw_render_plans_len()
				: 0;
		const plans = plansLen
			? new Float32Array(mem, ex.mw_render_plans_ptr(), plansLen).slice()
			: new Float32Array(0);

		const coarseW = typeof ex.mw_coarse_w === "function" ? ex.mw_coarse_w() : 0;
		const coarseH = typeof ex.mw_coarse_h === "function" ? ex.mw_coarse_h() : 0;
		let coarseOverlay: Uint8Array | null = null;
		if (
			coarseW > 0 &&
			coarseH > 0 &&
			typeof ex.mw_coarse_overlay_dirty === "function" &&
			typeof ex.mw_coarse_overlay_ptr === "function" &&
			typeof ex.mw_coarse_overlay_len === "function" &&
			(fullGridSync || ex.mw_coarse_overlay_dirty() !== 0)
		) {
			const ovLen = ex.mw_coarse_overlay_len();
			if (ovLen > 0) {
				coarseOverlay = new Uint8Array(
					mem,
					ex.mw_coarse_overlay_ptr(),
					ovLen,
				).slice();
			}
			ex.mw_clear_coarse_overlay_dirty?.();
		}

		const sideLen = ex.mw_side_stats_len();
		const sideStats = sideLen
			? new Float64Array(mem, ex.mw_side_stats_ptr(), sideLen).slice()
			: new Float64Array(0);

		const ctryLen = ex.mw_country_stats_len();
		const countryStats = ctryLen
			? new Uint32Array(mem, ex.mw_country_stats_ptr(), ctryLen).slice()
			: new Uint32Array(0);

		const evLen = ex.mw_events_len();
		const events = evLen
			? new Int32Array(mem, ex.mw_events_ptr(), evLen).slice()
			: new Int32Array(0);

		ex.mw_clear_dirty();
		ex.mw_clear_events();

		return {
			tick: ex.mw_tick(),
			warOver: ex.mw_war_over() !== 0,
			fullGridSync,
			dirtyPairs,
			dirtyBbox,
			units,
			battles,
			bombs,
			explosions,
			plans,
			coarseW,
			coarseH,
			coarseOverlay,
			sideStats,
			countryStats,
			events,
			tickMs,
			ticksStepped,
		};
	}

	extractHandoff(): WasmHandoffState {
		const ex = this.ex;
		const mem = ex.memory.buffer;
		const len = ex.mw_grid_len();
		const owner = new Uint16Array(mem, ex.mw_owner_ptr(), len).slice();
		const sovereign = new Uint16Array(mem, ex.mw_sovereign_ptr(), len).slice();
		const unitsLen = ex.mw_render_units_len();
		const units = unitsLen
			? new Float32Array(mem, ex.mw_render_units_ptr(), unitsLen).slice()
			: new Float32Array(0);
		const sideLen = ex.mw_side_stats_len();
		const sideStats = sideLen
			? new Float64Array(mem, ex.mw_side_stats_ptr(), sideLen).slice()
			: new Float64Array(0);
		const ctryLen = ex.mw_country_stats_len();
		const countryStats = ctryLen
			? new Uint32Array(mem, ex.mw_country_stats_ptr(), ctryLen).slice()
			: new Uint32Array(0);
		const evLen = ex.mw_events_len();
		const events = evLen
			? new Int32Array(mem, ex.mw_events_ptr(), evLen).slice()
			: new Int32Array(0);
		let continuity = new Float64Array(0);
		if (
			typeof ex.mw_export_continuity === "function" &&
			typeof ex.mw_continuity_ptr === "function"
		) {
			const n = ex.mw_export_continuity();
			const ptr = ex.mw_continuity_ptr(n);
			continuity = new Float64Array(ex.memory.buffer, ptr, n).slice();
		}
		ex.mw_clear_dirty();
		ex.mw_clear_events();
		return {
			tick: ex.mw_tick(),
			warOver: ex.mw_war_over() !== 0,
			owner,
			sovereign,
			units,
			sideStats,
			countryStats,
			events,
			continuity,
		};
	}
}
