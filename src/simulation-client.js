import {
	getLoadedAdminRegions,
	preloadAdminRegions,
	rasterizeAdminRegionsInBbox,
} from "./admin-regions.js";
import { runPeaceConference } from "./peace-conference.js";
import {
	getLoadedRiverLines,
	preloadRiverLines,
	rasterizeRiversInBbox,
} from "./river-lines.js";
import {
	createSimulationClock,
	LIVE_SIMULATION_CLOCK_OPTIONS,
} from "./simulation-clock.js";
import {
	COUNTRY_STATS_STRIDE,
	DOCTRINE_NAMES,
	EVENT_CAPITAL_FALLEN,
	EVENT_CAPITULATION,
	EVENT_EXPLOSION,
	EVENT_POCKET_WIPE,
	EVENT_SIDE_WAR_END,
	EVENT_TREATY_OFFER,
	EVENT_WAR_OVER,
	SIDE_STATS_STRIDE,
	WAR_PHASE_NAMES,
	WASM_PROTOCOL_VERSION,
	WASM_TICKS_PER_SECOND,
	WasmSimulationEngine,
} from "./wasm-sim-adapter.ts";

function buildCountrySideLookup(sides, maxLen = 2048) {
	const table = new Int8Array(maxLen).fill(-1);
	for (let s = 0; s < sides.length; s++) {
		const list = sides[s];
		if (!list) continue;
		for (let i = 0; i < list.length; i++) {
			const id = list[i]?.id;
			if (id > 0 && id < maxLen) table[id] = s;
		}
	}
	return table;
}

function computeDayOfYear(date) {
	if (!date) return 180;
	const month = Math.max(1, Math.min(12, Number(date.month) || 6));
	const day = Math.max(1, Math.min(31, Number(date.day) || 15));
	return Math.min(365, Math.max(1, Math.round((month - 1) * 30.4375 + day)));
}

/**
 * @param {object} runtime
 * @param {Float64Array | null} [continuity] engine state from the last handoff of this war
 */
function buildWasmInitPayload(runtime, continuity = null) {
	const len = runtime.gridWidth * runtime.gridHeight;
	const sovereign = new Uint16Array(runtime.worldControlMap.subarray(0, len));
	const owner = new Uint16Array(len);
	const occ = runtime.primaryOccupierMap;
	for (let i = 0; i < len; i++) {
		owner[i] = occ && occ[i] > 0 ? occ[i] : sovereign[i];
	}
	const deJure = runtime.deJureMap
		? new Uint16Array(runtime.deJureMap.subarray(0, len))
		: new Uint16Array(sovereign);
	const landMask = new Uint8Array(runtime.landMask.subarray(0, len));
	const terrainMask = runtime.terrainMask
		? new Float32Array(runtime.terrainMask.subarray(0, len))
		: null;
	const riverMask = runtime.riverMask
		? new Uint8Array(runtime.riverMask.subarray(0, len))
		: null;

	const countries = [];
	for (let s = 0; s < runtime.sides.length; s++) {
		const list = runtime.sides[s];
		if (!list) continue;
		for (const c of list) {
			if (!c?.id) continue;
			const meta = runtime.countryMetadata?.[c.id - 1];
			countries.push({
				id: c.id,
				side: s,
				role: c.role || "OFFENSE",
				strategy: c.strategy || "BALANCED",
				buff:
					runtime.getEffectiveBuffState?.(c) ||
					c.buffState ||
					meta?.buffState ||
					"none",
				atkPct: meta?.customAtk ?? 0,
				defPct: meta?.customDef ?? 0,
				pop: meta?.pop || c.pop || 0,
				initialCells: c.initialCells || 0,
			});
		}
	}

	const hostilityMatrix = [];
	const sideCount = runtime.sides.length;
	if (countries.length > 0) {
		for (let a = 0; a < sideCount; a++) {
			for (let b = a + 1; b < sideCount; b++) {
				const hostile =
					typeof runtime.areSidesHostile === "function"
						? Boolean(runtime.areSidesHostile(a, b))
						: true;
				hostilityMatrix.push([a, b, hostile]);
			}
		}
	}

	const cities = [];
	const srcCities =
		!runtime.liveWorldEnabled && runtime.activeTheaterCities?.length
			? runtime.activeTheaterCities
			: runtime.cities || [];
	for (const city of srcCities) {
		const cell = runtime.getGridIndex?.(city.lat, city.lng) ?? -1;
		if (cell < 0 || cell >= len) continue;
		cities.push({
			cell,
			sovereignId: sovereign[cell] || city.countryId || 0,
			pop: city.pop || 0,
			isCapital: Boolean(city.isCapital),
		});
	}

	const bases = (runtime.bases || []).map((b) => ({
		lat: b.lat,
		lng: b.lng,
		side: b.sideIndex ?? 0,
	}));

	const nominal = runtime.CONFIG?.UNIT_TO_SOLDIER_RATIO || 10_000;
	const sideManpower = [];
	for (let s = 0; s < sideCount; s++) {
		sideManpower.push({
			side: s,
			totalSoldiers: runtime.sideSoldiers?.[s] || 0,
			recruitable: runtime.sideRecruitableManpower?.[s] || 0,
			soldiersPerUnit: runtime.soldiersPerUnit?.[s] || nominal,
		});
	}

	const units = (runtime.units || []).map((u) => ({
		lat: u.lat,
		lng: u.lng,
		countryId: u.countryId || u.sovereignId || 0,
		side: u.sideIndex,
		personnel: u.personnel || nominal,
		isAlpenjager: Boolean(u.isAlpenjager),
		deployTicks: u.deployTimer || 0,
	}));

	// Resuming the same war: append `[unitCount, kind...]` so units keep their
	// doctrine roll (255 = unknown, e.g. placed in God Mode, rolls afresh).
	let resume = null;
	if (continuity?.length) {
		const srcUnits = runtime.units || [];
		resume = new Float64Array(continuity.length + 1 + srcUnits.length);
		resume.set(continuity);
		resume[continuity.length] = srcUnits.length;
		for (let i = 0; i < srcUnits.length; i++) {
			const kind = srcUnits[i]?.kind;
			resume[continuity.length + 1 + i] =
				Number.isInteger(kind) && kind >= 0 && kind <= 3 ? kind : 255;
		}
	}

	const payload = {
		gridWidth: runtime.gridWidth,
		gridHeight: runtime.gridHeight,
		gridRes: runtime.CONFIG?.GRID_RES || 0.15,
		seed: (Date.now() ^ ((runtime.simFrameCount || 0) * 2654435761)) >>> 0,
		owner,
		sovereign,
		deJure,
		landMask,
		terrainMask,
		riverMask,
		mountainsEnabled: Boolean(runtime.mountainsEnabled),
		bombsDisabled: Boolean(runtime.bombsDisabled),
		peaceTreatiesDisabled: Boolean(runtime.peaceTreatiesDisabled),
		persistentMode: Boolean(runtime.liveWorldEnabled),
		dayOfYear: computeDayOfYear(runtime.gameTimeDate),
		warGraceTicks: runtime.CONFIG?.WAR_GRACE_TICKS || 600,
		maxUnitsPerSide: runtime.CONFIG?.MAX_UNITS_PER_SIDE || 6000,
		nominalPersonnel: nominal,
		unitBaseHealth: runtime.CONFIG?.UNIT_BASE_HEALTH || 100,
		countries,
		hostilityMatrix,
		cities,
		bases,
		sideManpower,
		units,
		continuity: resume,
	};

	const transferables = [
		owner.buffer,
		sovereign.buffer,
		deJure.buffer,
		landMask.buffer,
	];
	if (terrainMask) transferables.push(terrainMask.buffer);
	if (riverMask) transferables.push(riverMask.buffer);
	if (resume) transferables.push(resume.buffer);

	return { payload, transferables };
}

function buildControlSnapshot(runtime) {
	const liveActive =
		runtime.gameState === "SIMULATING" ||
		(Boolean(runtime.liveWorldEnabled) && runtime.gameState === "LIVE_PEACE");
	const paused = Boolean(runtime.isPaused) || !liveActive;
	const speed = runtime.simSpeed || 1;
	const dayBucket =
		Math.floor(computeDayOfYear(runtime.gameTimeDate) / 10) * 10 + 5;
	const countries = [];
	let sig = `${paused ? 1 : 0}|${speed}|${dayBucket}|${runtime.mountainsEnabled ? 1 : 0}|${runtime.bombsDisabled ? 1 : 0}|${runtime.peaceTreatiesDisabled ? 1 : 0}`;
	for (let s = 0; s < runtime.sides.length; s++) {
		const list = runtime.sides[s];
		if (!list) continue;
		for (let i = 0; i < list.length; i++) {
			const c = list[i];
			if (!c?.id) continue;
			const meta = runtime.countryMetadata?.[c.id - 1];
			const role = c.role || "OFFENSE";
			const strategy = c.strategy || "BALANCED";
			const buff =
				runtime.getEffectiveBuffState?.(c) ||
				c.buffState ||
				meta?.buffState ||
				"none";
			const atkPct = meta?.customAtk ?? 0;
			const defPct = meta?.customDef ?? 0;
			sig += `;${c.id}:${role}:${strategy}:${buff}:${atkPct}:${defPct}`;
			countries.push({ id: c.id, role, strategy, buff, atkPct, defPct });
		}
	}
	return {
		sig,
		speed,
		paused,
		patch: {
			mountainsEnabled: Boolean(runtime.mountainsEnabled),
			bombsDisabled: Boolean(runtime.bombsDisabled),
			peaceTreatiesDisabled: Boolean(runtime.peaceTreatiesDisabled),
			dayOfYear: dayBucket,
			countries,
		},
	};
}

/**
 * Non-blocking preload of admin-1 regions and river lines for peace conferences.
 * Safe to call repeatedly; returns null on custom terrain or if unavailable.
 */
export function preloadPeaceGeodata({ isCustomTerrain = false } = {}) {
	if (isCustomTerrain) return Promise.resolve(null);
	try {
		const opts = { warn: () => {} };
		const adminP = preloadAdminRegions(opts);
		const riverP = preloadRiverLines(opts);
		return Promise.all([
			adminP?.catch?.(() => null) ?? adminP,
			riverP?.catch?.(() => null) ?? riverP,
		]).catch(() => null);
	} catch (_err) {
		return Promise.resolve(null);
	}
}

/**
 * Zero-copy binary client for the Rust/WASM simulation worker.
 */
export function createSimulationClient(
	runtime,
	{
		workerFactory = () =>
			new Worker(
				new URL("../workers/war-simulation-worker.js", import.meta.url),
				{ type: "module" },
			),
		onEvent = /** @type {(type: string, ...args: any[]) => void} */ (() => {}),
		onSnapshot = /** @type {(info?: { fullOwner?: boolean }) => void} */ (
			() => {}
		),
		/** Every applied binary frame, after the mirrors are updated (timelapse recording). */
		onFrame = /** @type {(frame: any) => void} */ (() => {}),
	} = {},
) {
	let worker = null;
	let localEngine = null;
	let localClock = null;
	let localTimer = null;
	let epoch = 0;
	let active = false;
	let ready = null;
	let handoff = null;
	let handoffPromise = null;
	let queue = Promise.resolve();
	let nextRequest = 0;
	let pendingEdits = 0;
	let editGeneration = 0;
	/** Engine state saved by the last handoff, used by the next start() of the same war. */
	let resumeContinuity = null;
	let presentationRevision = 0;
	let pendingPresentationWorkMs = 0;
	let controlSig = "";
	let countrySideLookup = new Int8Array(2048).fill(-1);
	let latestWasmFrameSummary = null;
	const capitalsTakenByCountry = new Map();

	const now = () => globalThis.performance?.now?.() ?? Date.now();

	function updateLivePersonnel(packedUnits, nominalPersonnel) {
		const personnelMap =
			runtime.livePersonnelByCountry instanceof Map
				? runtime.livePersonnelByCountry
				: null;
		if (personnelMap) personnelMap.clear();
		const targetMap = personnelMap || new Map();
		let unitCount = 0;
		if (packedUnits?.length >= 6) {
			unitCount = Math.floor(packedUnits.length / 6);
			const u32 = new Uint32Array(
				packedUnits.buffer,
				packedUnits.byteOffset,
				packedUnits.length,
			);
			for (let i = 0; i + 5 < packedUnits.length; i += 6) {
				const bits = u32[i + 4];
				const countryId = bits & 0xffff;
				const strengthMult = packedUnits[i + 5];
				if (
					countryId > 0 &&
					Number.isFinite(strengthMult) &&
					strengthMult > 0
				) {
					targetMap.set(
						countryId,
						(targetMap.get(countryId) || 0) + strengthMult * nominalPersonnel,
					);
				}
			}
		}
		return { unitCount, personnelByCountry: targetMap };
	}

	function refreshSideLookup() {
		countrySideLookup = buildCountrySideLookup(runtime.sides || []);
	}

	function applyStatsFromArrays(sideStats, countryStats) {
		const sideCount = runtime.sides.length;
		let totalCells = 0;
		const sideCells = new Array(sideCount).fill(0);
		const sideCities = new Array(sideCount).fill(0);

		for (let s = 0; s < sideCount; s++) {
			const off = s * SIDE_STATS_STRIDE;
			if (off + SIDE_STATS_STRIDE > sideStats.length) break;
			const unitsCount = sideStats[off];
			const soldiers = sideStats[off + 1];
			const recruitable = sideStats[off + 2];
			const casualties = sideStats[off + 3];
			const cells = sideStats[off + 4];
			const citiesCount = sideStats[off + 5];
			const phaseIdx = Math.round(sideStats[off + 6]);

			if (runtime._cachedSideUnitCounts)
				runtime._cachedSideUnitCounts[s] = Math.round(unitsCount);
			if (runtime._cachedSideSoldierEsts)
				runtime._cachedSideSoldierEsts[s] = soldiers;
			if (runtime.sideSoldiers) runtime.sideSoldiers[s] = soldiers;
			if (runtime.sideRecruitableManpower)
				runtime.sideRecruitableManpower[s] = recruitable;
			if (runtime.sideCasualties) runtime.sideCasualties[s] = casualties;
			if (runtime._sideWarPhase) {
				runtime._sideWarPhase[s] = WAR_PHASE_NAMES[phaseIdx] || "STALEMATE";
			}
			sideCells[s] = cells;
			sideCities[s] = Math.round(citiesCount);
			totalCells += cells;
		}

		if (runtime._cachedSideTerritoryCounts) {
			for (let s = 0; s < sideCount; s++) {
				runtime._cachedSideTerritoryCounts[s] = sideCells[s];
			}
		}
		if (runtime._cachedSideTerritoryPcts) {
			const denom = Math.max(1, totalCells);
			for (let s = 0; s < sideCount; s++) {
				runtime._cachedSideTerritoryPcts[s] = Math.round(
					(sideCells[s] / denom) * 100,
				);
			}
		}

		// Mirror city counts and country retention onto ledger snapshot for War Overview
		if (!runtime._territoryLedgerSnapshot) {
			runtime._territoryLedgerSnapshot = { sides: [], countries: new Map() };
		}
		const ledgerSides = runtime._territoryLedgerSnapshot.sides || [];
		for (let s = 0; s < sideCount; s++) {
			ledgerSides[s] = {
				sideIndex: s,
				cellsControlled: sideCells[s],
				citiesControlled: sideCities[s],
			};
		}
		runtime._territoryLedgerSnapshot.sides = ledgerSides;
		if (!(runtime._territoryLedgerSnapshot.countries instanceof Map)) {
			runtime._territoryLedgerSnapshot.countries = new Map();
		}
		const ledgerCountries = runtime._territoryLedgerSnapshot.countries;

		// Build initialCells lookup from active sides
		const initialByCid = new Map();
		for (let s = 0; s < sideCount; s++) {
			for (const c of runtime.sides[s] || []) {
				if (c?.id && c.initialCells > 0) initialByCid.set(c.id, c.initialCells);
			}
		}

		// Update per-country stats, casualties & territory retention
		for (
			let off = 0;
			off + COUNTRY_STATS_STRIDE <= countryStats.length;
			off += COUNTRY_STATS_STRIDE
		) {
			const cid = countryStats[off];
			const controlled = countryStats[off + 1];
			const occupied = countryStats[off + 2];
			const casualties = countryStats[off + 3];
			const citiesCount = countryStats[off + 4];
			const unitCount = countryStats[off + 5];
			const isActive = countryStats[off + 6] !== 0;
			const industry = countryStats[off + 7] ?? 100;
			const fuel = countryStats[off + 8] ?? 100;
			const warSupport = countryStats[off + 9] ?? 75;
			const doctrineIdx = countryStats[off + 10] ?? 255;
			const equipment = countryStats[off + 11] ?? 0;

			runtime.countryCasualties?.set(cid, casualties);
			runtime.latestCountryStats?.set(cid, {
				controlled,
				occupied,
				casualties,
				cities: citiesCount,
				units: unitCount,
				active: isActive,
				industry,
				fuel,
				warSupport,
				doctrine: DOCTRINE_NAMES[doctrineIdx] || null,
				equipment,
			});

			const prev = ledgerCountries.get(cid);
			const deJureTotal =
				initialByCid.get(cid) || prev?.deJureTotal || controlled || 0;
			const retained = Math.min(deJureTotal, Math.max(0, controlled));
			const sIdx = cid < countrySideLookup.length ? countrySideLookup[cid] : -1;
			const bySide = prev?.deJureControlBySide || {};
			if (sIdx >= 0) bySide[sIdx] = retained;
			ledgerCountries.set(cid, {
				deJureTotal,
				deJureControlBySide: bySide,
			});
		}
	}

	function syncPopulationsFromControlMap() {
		const ctrl = runtime.worldControlMap;
		const dej = runtime.deJureMap;
		const land = runtime.landMask;
		const metaList = runtime.countryMetadata;
		if (!ctrl?.length || !dej?.length || !metaList?.length) return;

		const maxId = metaList.length + 1;
		const deJureTotals = new Int32Array(maxId);
		/** @type {Map<number, Map<number, number>>} */
		const heldByOwner = new Map();

		for (let i = 0; i < metaList.length; i++) {
			const m = metaList[i];
			if (m && m.basePop == null && m.pop != null) {
				m.basePop = m.pop;
			}
		}

		for (let i = 0; i < ctrl.length; i++) {
			if (land && land[i] === 0) continue;
			const d = dej[i];
			const o = ctrl[i];
			if (d <= 0 || d >= maxId) continue;
			deJureTotals[d]++;
			if (o > 0 && o < maxId) {
				let byDeJure = heldByOwner.get(o);
				if (!byDeJure) {
					byDeJure = new Map();
					heldByOwner.set(o, byDeJure);
				}
				byDeJure.set(d, (byDeJure.get(d) || 0) + 1);
			}
		}

		for (let i = 0; i < metaList.length; i++) {
			const m = metaList[i];
			if (!m) continue;
			const byDeJure = heldByOwner.get(m.id);
			if (!byDeJure || byDeJure.size === 0) {
				if (m.basePop != null) m.pop = 0;
				continue;
			}
			let totalPop = 0;
			for (const [d, held] of byDeJure.entries()) {
				const dTotal = deJureTotals[d];
				if (dTotal <= 0) continue;
				const dMeta = metaList[d - 1];
				const dPop = dMeta?.basePop ?? dMeta?.pop ?? 0;
				if (dPop > 0) totalPop += dPop * Math.min(1, held / dTotal);
			}
			if (totalPop > 0 || m.basePop != null) {
				m.pop = Math.round(totalPop);
			}
		}
	}

	function syncCitiesOwnershipFromControlMap() {
		const cities = runtime.cities;
		const ctrl = runtime.worldControlMap;
		if (!cities?.length || !ctrl?.length || !runtime.getGridIndex) return;
		for (let i = 0; i < cities.length; i++) {
			const city = cities[i];
			if (!city) continue;
			const idx = runtime.getGridIndex(city.lat, city.lng);
			if (idx >= 0 && idx < ctrl.length && ctrl[idx] > 0) {
				city.ownerId = ctrl[idx];
			}
		}
	}

	function smoothWarzoneBorders(warZone) {
		const ctrl = runtime.worldControlMap;
		const land = runtime.landMask;
		const w = runtime.gridWidth;
		const h = runtime.gridHeight;
		if (!ctrl?.length || !land?.length || !(w > 2 && h > 2)) return;
		let maxId = 0;
		for (let i = 0; i < ctrl.length; i++) {
			if (ctrl[i] > maxId) maxId = ctrl[i];
		}
		if (maxId <= 0) return;
		const freq = new Uint16Array(maxId + 1);
		const activeIds = new Uint32Array(9);
		const temp = new Uint16Array(ctrl.length);

		for (let pass = 0; pass < 3; pass++) {
			temp.set(ctrl);
			for (let y = 1; y < h - 1; y++) {
				const row = y * w;
				for (let x = 1; x < w - 1; x++) {
					const idx = row + x;
					if (warZone[idx] === 0 || land[idx] === 0) continue;
					let activeCount = 0;
					let maxFreq = 0;
					let winner = ctrl[idx];
					for (let dy = -1; dy <= 1; dy++) {
						const rOff = dy * w;
						for (let dx = -1; dx <= 1; dx++) {
							const owner = ctrl[idx + rOff + dx];
							if (owner > 0 && owner <= maxId) {
								if (freq[owner] === 0) activeIds[activeCount++] = owner;
								const next = ++freq[owner];
								if (next > maxFreq) {
									maxFreq = next;
									winner = owner;
								}
							}
						}
					}
					if (maxFreq >= 6) temp[idx] = winner;
					for (let k = 0; k < activeCount; k++) freq[activeIds[k]] = 0;
				}
			}
			ctrl.set(temp);
		}
	}

	function commitCapitulationBorders(countryId, winnerSide) {
		const ctrl = runtime.worldControlMap;
		const occ = runtime.primaryOccupierMap || runtime.worldOccupierMap;
		const dom = runtime.dominantSideMap;
		const land = runtime.landMask;
		if (!ctrl?.length || !land?.length || !occ?.length || countryId <= 0)
			return;

		const w = runtime.gridWidth || 0;
		const h = runtime.gridHeight || 0;
		const len = ctrl.length;
		const oldSide =
			countryId < countrySideLookup.length ? countrySideLookup[countryId] : -1;
		const fallbackWinnerId =
			runtime.sides?.[winnerSide]?.find((c) => c?.id && c.id !== countryId)
				?.id || 0;

		const isHostileHolder = (nId) => {
			if (!(nId > 0) || nId === countryId) return false;
			const nSide =
				nId < countrySideLookup.length ? countrySideLookup[nId] : -1;
			if (nSide < 0) return false;
			if (oldSide >= 0) {
				return typeof runtime.areSidesHostile === "function"
					? Boolean(runtime.areSidesHostile(oldSide, nSide))
					: nSide !== oldSide;
			}
			if (winnerSide >= 0) {
				return (
					nSide === winnerSide ||
					(typeof runtime.areSidesHostile === "function"
						? !runtime.areSidesHostile(winnerSide, nSide)
						: false)
				);
			}
			return true;
		};

		const heldByVictim = [];
		for (let i = 0; i < len; i++) {
			if (land[i] === 0) continue;
			const holder = occ[i] > 0 ? occ[i] : ctrl[i];
			if (holder === countryId) heldByVictim.push(i);
		}
		if (heldByVictim.length === 0) return;

		if (w > 0 && h > 0 && w * h <= len) {
			const seeds = [];
			for (let k = 0; k < heldByVictim.length; k++) {
				const idx = heldByVictim[k];
				const x = idx % w;
				const y = (idx - x) / w;
				let bestOcc = 0;
				let bestIsWinnerSide = false;
				const neighbors = [
					y > 0 ? idx - w : -1,
					y + 1 < h ? idx + w : -1,
					x === 0 ? idx + w - 1 : idx - 1,
					x + 1 === w ? idx - w + 1 : idx + 1,
				];
				for (let n = 0; n < 4; n++) {
					const nIdx = neighbors[n];
					if (nIdx < 0 || land[nIdx] === 0) continue;
					const nHolder = occ[nIdx] > 0 ? occ[nIdx] : ctrl[nIdx];
					if (!isHostileHolder(nHolder)) continue;
					const nSide =
						nHolder < countrySideLookup.length
							? countrySideLookup[nHolder]
							: -1;
					const isWinSide = nSide === winnerSide;
					if (
						bestOcc === 0 ||
						(isWinSide && !bestIsWinnerSide) ||
						(isWinSide === bestIsWinnerSide && nHolder < bestOcc)
					) {
						bestOcc = nHolder;
						bestIsWinnerSide = isWinSide;
					}
				}
				if (bestOcc > 0) seeds.push(idx, bestOcc);
			}

			const queue = [];
			for (let k = 0; k < seeds.length; k += 2) {
				const idx = seeds[k];
				const occId = seeds[k + 1];
				const cur = occ[idx] > 0 ? occ[idx] : ctrl[idx];
				if (cur !== countryId) continue;
				occ[idx] = occId;
				if (dom) {
					dom[idx] =
						occId < countrySideLookup.length
							? countrySideLookup[occId]
							: winnerSide;
				}
				queue.push(idx);
			}

			let head = 0;
			while (head < queue.length) {
				const u = queue[head++];
				const occId = occ[u];
				const occSide = dom ? dom[u] : winnerSide;
				const ux = u % w;
				const uy = (u - ux) / w;
				const neighbors = [
					uy > 0 ? u - w : -1,
					uy + 1 < h ? u + w : -1,
					ux === 0 ? u + w - 1 : u - 1,
					ux + 1 === w ? u - w + 1 : u + 1,
				];
				for (let n = 0; n < 4; n++) {
					const nIdx = neighbors[n];
					if (nIdx < 0 || land[nIdx] === 0) continue;
					const cur = occ[nIdx] > 0 ? occ[nIdx] : ctrl[nIdx];
					if (cur !== countryId) continue;
					occ[nIdx] = occId;
					if (dom) dom[nIdx] = occSide;
					queue.push(nIdx);
				}
			}
		}

		// Isolated zero-contact components fall back to winner occupation without mutating sovereign control
		if (fallbackWinnerId > 0) {
			for (let k = 0; k < heldByVictim.length; k++) {
				const idx = heldByVictim[k];
				const cur = occ[idx] > 0 ? occ[idx] : ctrl[idx];
				if (cur === countryId) {
					occ[idx] = fallbackWinnerId;
					if (dom) dom[idx] = winnerSide;
				}
			}
		}

		runtime.countryLabelAnchors?.clear?.();
		runtime.adjacencyCache = null;
		runtime.influenceLayer?.invalidate?.(runtime.RENDER_LAYERS?.ALL ?? 31);
	}

	/** Every nation that fought this war (or `sideMask` subset), capitulated ones included. */
	function warCombatants(sideMask = null) {
		const inMask = (s) =>
			sideMask == null || (s >= 0 && (sideMask & (1 << s)) !== 0);
		const bySide = new Map();
		for (const c of runtime.initialCombatants || []) {
			if (c?.id > 0 && c.sideIndex >= 0 && inMask(c.sideIndex)) {
				bySide.set(c.id, c.sideIndex);
			}
		}
		const current = new Set();
		(runtime.sides || []).forEach((list, s) => {
			if (!inMask(s)) return;
			for (const c of list || []) {
				if (!(c?.id > 0)) continue;
				bySide.set(c.id, s);
				current.add(c.id);
			}
		});
		const combatants = [];
		const capitulated = new Set();
		for (const [id, side] of bySide) {
			combatants.push({ id, side });
			if (!current.has(id)) capitulated.add(id);
		}
		return { combatants, capitulated };
	}

	/**
	 * Ends the war on the map (or a single independent war identified by `sideMask`).
	 * Victories and negotiated peace go through the AI peace conference (annexation,
	 * puppets, cessions, liberation, DMZs); white peace leaves sovereign borders untouched.
	 * Returns `{ settlement, ownerPairs }` when `returnDiff` is true, else `settlement` (or null).
	 */
	function commitTreatyBorders(
		treatyType,
		winnerSide,
		{ sideMask = null, keepWasmFrame = false, returnDiff = false } = {},
	) {
		const ctrl = runtime.worldControlMap;
		const occ = runtime.primaryOccupierMap;
		const dom = runtime.dominantSideMap;
		const land = runtime.landMask;
		if (!ctrl?.length || !land?.length) {
			return returnDiff
				? { settlement: null, ownerPairs: new Uint32Array(0) }
				: null;
		}

		const isWhitePeace = treatyType === 2;
		const { combatants, capitulated } = warCombatants(sideMask);
		const scopedCombatantIds = new Set(
			combatants.map((c) => c.id).filter((id) => id > 0),
		);
		const cellInScope = (i) => {
			if (land[i] !== 2) return false;
			if (sideMask == null) return true;
			const cid = ctrl[i];
			const oid = occ ? occ[i] : 0;
			if (scopedCombatantIds.has(cid)) return true;
			if (oid > 0 && scopedCombatantIds.has(oid)) {
				const sovSide = countrySideLookup[cid] ?? -1;
				if (sovSide < 0 || (sideMask & (1 << sovSide)) !== 0) return true;
			}
			const d = dom ? dom[i] : -1;
			if (d >= 0 && (sideMask & (1 << d)) !== 0) {
				const sovSide = countrySideLookup[cid] ?? -1;
				if (sovSide < 0 || (sideMask & (1 << sovSide)) !== 0) return true;
			}
			return false;
		};
		let settlement = null;
		if (!isWhitePeace && combatants.length > 0) {
			const w = runtime.gridWidth;
			const h = runtime.gridHeight;
			const len = Math.min(ctrl.length, w * h);
			const prewar =
				sideMask == null &&
				runtime.initialWorldControlMapSnapshot?.length >= len
					? runtime.initialWorldControlMapSnapshot
					: null;
			const ownerSource = prewar || ctrl;
			const combatantIds = scopedCombatantIds;

			let minX = w;
			let maxX = -1;
			let minY = h;
			let maxY = -1;
			const scopedLand = sideMask != null ? new Uint8Array(land.length) : land;
			if (sideMask != null) {
				for (let i = 0; i < len; i++) {
					if (land[i] === 0) continue;
					scopedLand[i] = cellInScope(i) ? 2 : 1;
				}
			}
			for (let i = 0; i < len; i++) {
				if (scopedLand[i] === 0) continue;
				if (scopedLand[i] !== 2 && !combatantIds.has(ownerSource[i])) continue;
				const x = i % w;
				const y = (i - x) / w;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}

			let regionOfCell = null;
			let regionNames = null;
			let riverMask =
				runtime.riverMask?.length >= len ? runtime.riverMask : null;
			let mountainMask = null;

			if (maxX >= minX && maxY >= minY && w > 0 && h > 0) {
				const resLng = 360 / w;
				const resLat = 180 / h;
				/** @type {[number, number, number, number]} */
				const warBbox = [
					Math.max(-180, minX * resLng - 180 - resLng),
					Math.max(-90, minY * resLat - 90 - resLat),
					Math.min(180, (maxX + 1) * resLng - 180 + resLng),
					Math.min(90, (maxY + 1) * resLat - 90 + resLat),
				];

				if (!runtime.isCustomTerrain) {
					if (getLoadedAdminRegions()?.length) {
						const rasterized = rasterizeAdminRegionsInBbox(
							warBbox,
							ownerSource,
							w,
							h,
							combatantIds,
						);
						if (rasterized) {
							regionOfCell = rasterized.regionOfCell;
							regionNames = rasterized.regionNames;
						}
					}
					if (!riverMask && getLoadedRiverLines()?.length) {
						riverMask = rasterizeRiversInBbox(warBbox, w, h, land);
					}
				}

				if (runtime.terrainMask?.length >= len) {
					mountainMask = new Uint8Array(len);
					const t = runtime.terrainMask;
					for (let y = minY; y <= maxY; y++) {
						const row = y * w;
						for (let x = minX; x <= maxX; x++) {
							const idx = row + x;
							if (land[idx] !== 0 && t[idx] > 0.35) mountainMask[idx] = 1;
						}
					}
				}
			}

			const cities = runtime.cities?.length
				? runtime.cities
				: runtime.activeTheaterCities?.length
					? runtime.activeTheaterCities
					: null;

			settlement = runPeaceConference({
				ctrl,
				occ: occ || null,
				land: scopedLand,
				deJure: runtime.deJureMap || null,
				prewar,
				gridWidth: w,
				gridHeight: h,
				gridRes: runtime.CONFIG?.GRID_RES,
				combatants,
				capitulated,
				winnerSide,
				treatyType: treatyType === 1 ? 1 : 3,
				isHostile: (a, b) =>
					typeof runtime.areSidesHostile === "function"
						? Boolean(runtime.areSidesHostile(a, b))
						: a !== b,
				popOf: (id) => {
					const meta = runtime.countryMetadata?.[id - 1];
					return meta?.pop || meta?.basePop || 0;
				},
				isoOf: (id) => runtime.countryMetadata?.[id - 1]?.iso2 || "",
				peaceStyle: runtime.peaceStyle || "balanced",
				claims: runtime.liveWorld?.getActiveClaims?.() || null,
				canLiberate: (id) => Boolean(runtime.countryMetadata?.[id - 1]?.name),
				regionOfCell,
				regionNames,
				riverMask,
				mountainMask,
				cities,
				casualtiesByCountry: runtime.countryCasualties || null,
				capitalsTakenByCountry,
			});

			let puppetOverlords =
				runtime.puppetOverlords instanceof Map ? runtime.puppetOverlords : null;
			if (!puppetOverlords) {
				puppetOverlords = new Map();
				try {
					runtime.puppetOverlords = puppetOverlords;
				} catch (_err) {
					// Ignore if runtime exposes a read-only getter
				}
			}
			for (const [puppetId, overlordId] of settlement.puppets || []) {
				if (puppetId > 0 && overlordId > 0) {
					puppetOverlords.set(puppetId, overlordId);
					const meta = runtime.countryMetadata?.[puppetId - 1];
					if (meta) meta.overlordId = overlordId;
				}
			}
			for (const libId of settlement.liberated || []) {
				puppetOverlords.delete(libId);
				const meta = runtime.countryMetadata?.[libId - 1];
				if (meta) meta.overlordId = null;
			}
			runtime.influenceLayer?.setDiplomacyOverlay?.(puppetOverlords);
			runtime.influenceLayer?._glRenderer?.setDiplomacyOverlay?.(
				puppetOverlords,
			);
		}
		const warZone = new Uint8Array(ctrl.length);
		const preCommitOwners = returnDiff ? new Uint16Array(ctrl.length) : null;
		const warIndices = returnDiff ? [] : null;
		for (let i = 0; i < ctrl.length; i++) {
			if (!cellInScope(i)) continue;
			warZone[i] = 1;
			if (preCommitOwners) {
				preCommitOwners[i] = ctrl[i];
				warIndices.push(i);
			}
			if (settlement) ctrl[i] = settlement.finalOwner[i];
			land[i] = 1;
			if (occ) occ[i] = 0;
			if (dom) dom[i] = -1;
			runtime.clearCellInfluence?.(i);
		}

		if (!isWhitePeace) {
			smoothWarzoneBorders(warZone);
		}
		let ownerPairs = null;
		if (returnDiff) {
			const changed = [];
			for (let k = 0; k < warIndices.length; k++) {
				const idx = warIndices[k];
				if (ctrl[idx] !== preCommitOwners[idx]) {
					changed.push(idx, ctrl[idx]);
				}
			}
			ownerPairs = new Uint32Array(changed);
		}
		syncCitiesOwnershipFromControlMap();
		syncPopulationsFromControlMap();
		runtime.countryLabelAnchors?.clear?.();
		runtime.adjacencyCache = null;
		runtime.generateProvinces?.();
		runtime.recalculateAllBounds?.(true);
		if (!keepWasmFrame) {
			runtime.influenceLayer?.clearWasmFrame?.();
		}
		runtime.influenceLayer?.invalidate?.(runtime.RENDER_LAYERS?.ALL ?? 31);
		if (returnDiff) {
			return { settlement, ownerPairs };
		}
		return settlement;
	}

	/** Settle one independent war in-place while keeping other concurrent wars ticking. */
	function settleWarSides(sideMask, treatyType = 3, winnerSide = -1) {
		const mask = sideMask & 0xff;
		if (!mask) return null;
		const { combatants } = warCombatants(mask);
		const settledIds = new Set(combatants.map((c) => c.id));
		let remainingSides = 0;
		for (let s = 0; s < (runtime.sides || []).length; s++) {
			if ((mask & (1 << s)) === 0 && (runtime.sides[s]?.length || 0) > 0) {
				remainingSides++;
			}
		}
		const keepWasmFrame = remainingSides > 0;
		const { settlement, ownerPairs } = commitTreatyBorders(
			treatyType,
			winnerSide,
			{ sideMask: mask, keepWasmFrame, returnDiff: true },
		);

		for (const cid of settledIds) {
			capitalsTakenByCountry.delete(cid);
		}
		if (Array.isArray(runtime.initialCombatants)) {
			runtime.initialCombatants = runtime.initialCombatants.filter(
				(c) => !(c?.sideIndex >= 0 && (mask & (1 << c.sideIndex)) !== 0),
			);
		}
		for (let s = 0; s < (runtime.sides || []).length; s++) {
			if ((mask & (1 << s)) !== 0) {
				runtime.sides[s] = [];
				if (runtime.sideSoldiers) runtime.sideSoldiers[s] = 0;
				if (runtime.initialSideSoldiers) runtime.initialSideSoldiers[s] = 0;
				if (runtime.sideRecruitableManpower)
					runtime.sideRecruitableManpower[s] = 0;
				if (runtime.sideCasualties) runtime.sideCasualties[s] = 0;
				if (runtime._cachedSideUnitCounts) runtime._cachedSideUnitCounts[s] = 0;
				if (runtime._cachedSideSoldierEsts)
					runtime._cachedSideSoldierEsts[s] = 0;
				if (runtime.hostilityMatrix && runtime.MAX_SIDES) {
					const maxS = runtime.MAX_SIDES;
					for (let o = 0; o < maxS; o++) {
						runtime.hostilityMatrix[s * maxS + o] = 0;
						runtime.hostilityMatrix[o * maxS + s] = 0;
					}
				}
			}
		}
		refreshSideLookup();
		if (active) {
			command(
				{ type: "SETTLE_SIDES", sideMask: mask, ownerPairs },
				ownerPairs?.buffer ? [ownerPairs.buffer] : undefined,
			);
		}
		return { settlement, combatants, remainingSides };
	}

	function dispatchEvents(events) {
		if (!events || events.length === 0) return;
		for (let i = 0; i + 3 < events.length; i += 4) {
			const type = events[i];
			const a = events[i + 1];
			const b = events[i + 2];
			const c = events[i + 3];
			if (type === EVENT_EXPLOSION) {
				onEvent("playExplosionSound", a, b);
			} else if (type === EVENT_CAPITULATION) {
				const countryId = a;
				const oldSide = b;
				const winnerSide = c;
				commitCapitulationBorders(countryId, winnerSide);
				const meta = runtime.countryMetadata?.[countryId - 1];
				const sideList = runtime.sides?.[oldSide];
				if (sideList) {
					const idx = sideList.findIndex((item) => item?.id === countryId);
					if (idx !== -1) {
						const removed = sideList.splice(idx, 1)[0];
						if (removed) removed.isCapitulated = true;
					}
				}
				refreshSideLookup();
				onEvent("presentCapitulation", {
					id: countryId,
					name: meta?.name || `Country ${countryId}`,
					sideIndex: oldSide,
					winnerSide,
				});
				onEvent("onConflictMapChanged");
			} else if (type === EVENT_TREATY_OFFER) {
				onEvent("showTreatyOffer", a, b !== 0);
			} else if (type === EVENT_CAPITAL_FALLEN) {
				if (b > 0) {
					capitalsTakenByCountry.set(
						b,
						(capitalsTakenByCountry.get(b) || 0) + 1,
					);
				}
				const meta = runtime.countryMetadata?.[a - 1];
				const holderMeta = runtime.countryMetadata?.[b - 1];
				onEvent("presentCapitalFallen", {
					countryId: a,
					countryName: meta?.name || `Country ${a}`,
					holderId: b,
					holderName: holderMeta?.name || "the enemy",
					holderSide: c,
				});
			} else if (type === EVENT_POCKET_WIPE) {
				onEvent("presentPocketWipe", {
					lng: a / 100,
					lat: b / 100,
					capturedMen: Math.max(0, c),
				});
			} else if (type === EVENT_SIDE_WAR_END) {
				const treatyType = a;
				const winnerSide = b;
				const sideMask = c & 0xff;
				onEvent("onSideWarEnd", { treatyType, winnerSide, sideMask });
			} else if (type === EVENT_WAR_OVER) {
				const treatyType = a;
				const winnerSide = b;
				// Last look at the war map before the treaty rewrites it.
				onEvent("prepareWarEnd", { treatyType, winnerSide });
				const settlement = commitTreatyBorders(treatyType, winnerSide);
				if (settlement) {
					onEvent("presentPeaceSettlement", {
						settlement,
						puppets: settlement.puppets,
						treatyType,
						winnerSide,
					});
				}
				runtime.gameState = "WAR_OVER";
				runtime.isPaused = true;
				const winnerName =
					typeof runtime.getSideDisplayName === "function"
						? runtime.getSideDisplayName(winnerSide)
						: `Side ${String.fromCharCode(65 + Math.max(0, winnerSide))}`;
				onEvent("presentTreatyStart");
				onEvent("presentTreatyNotice", {
					winnerName,
					loserNames: "",
					isTotalCapitulation: treatyType === 1,
					isNegotiatedPeace: treatyType === 3,
				});
				onEvent("onConflictMapChanged");
				onEvent("presentTreatyFinished");
			}
		}
	}

	function applyBinaryFrame(frame) {
		const startedAt = now();
		try {
			const prevTick = runtime._simTickCount || 0;
			const nextTick = frame.tick;
			const deltaTicks = Math.max(0, nextTick - prevTick);
			runtime._simTickCount = nextTick;
			runtime.simFrameCount = nextTick * 2;

			if (deltaTicks > 0 && typeof runtime.tickGameTime === "function") {
				// Each WASM tick is 1/30th second of sim time (2 legacy ticks)
				runtime.tickGameTime(
					(deltaTicks * (1000 / WASM_TICKS_PER_SECOND)) /
						Math.max(runtime.simSpeed || 1, 0.01),
				);
			}

			// Apply incremental cell ownership changes to main-thread mirrors
			const dirty = frame.dirtyPairs;
			const occ = runtime.primaryOccupierMap;
			const dom = runtime.dominantSideMap;
			if (dirty?.length && occ && dom) {
				for (let i = 0; i + 1 < dirty.length; i += 2) {
					const idx = dirty[i];
					const newOwner = dirty[i + 1];
					if (idx < occ.length) {
						occ[idx] = newOwner;
						dom[idx] =
							newOwner < countrySideLookup.length
								? countrySideLookup[newOwner]
								: -1;
					}
				}
			}

			applyStatsFromArrays(frame.sideStats, frame.countryStats);
			const nominalPersonnel = runtime.CONFIG?.UNIT_TO_SOLDIER_RATIO || 500;
			const { unitCount, personnelByCountry } = updateLivePersonnel(
				frame.units,
				nominalPersonnel,
			);
			latestWasmFrameSummary = {
				tick: frame.tick,
				unitCount,
				packedUnits: frame.units || null,
				nominalPersonnel,
				personnelByCountry,
			};
			onFrame(frame);

			// Update perf history if active
			if (runtime.perf?.active && frame.ticksStepped > 0) {
				const avgTickMs = frame.tickMs / frame.ticksStepped;
				runtime.perf._history?.push(avgTickMs);
				const limit = runtime.PERF_TICK_HISTORY_LIMIT || 300;
				if (runtime.perf._history?.length > limit) {
					runtime.perf._history.splice(0, runtime.perf._history.length - limit);
				}
			}

			// Push binary buffers straight to WebGL2 renderer (zero JS unit allocation!)
			runtime.influenceLayer?.applyWasmFrame?.(frame);

			dispatchEvents(frame.events);

			presentationRevision++;
			onSnapshot({ fullOwner: false });
		} finally {
			pendingPresentationWorkMs += Math.max(0, now() - startedAt);
		}
	}

	function applyHandoffState(state) {
		const startedAt = now();
		try {
			const len = Math.min(state.owner.length, runtime.worldControlMap.length);
			runtime.worldControlMap.set(state.sovereign.subarray(0, len));
			if (runtime.primaryOccupierMap) {
				runtime.primaryOccupierMap.set(state.owner.subarray(0, len));
			}
			if (runtime.dominantSideMap) {
				for (let i = 0; i < len; i++) {
					const ownerId = state.owner[i];
					runtime.dominantSideMap[i] =
						ownerId < countrySideLookup.length
							? countrySideLookup[ownerId]
							: -1;
				}
			}

			// Unpack live units back into JS array for editor / diplomacy / god mode
			const nom = runtime.CONFIG?.UNIT_TO_SOLDIER_RATIO || 10_000;
			const f32 = state.units;
			const u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
			const restoredUnits = [];
			for (let i = 0; i + 5 < f32.length; i += 6) {
				const lng = f32[i + 2];
				const lat = f32[i + 3];
				const bits = u32[i + 4];
				const countryId = bits & 0xffff;
				const sideIndex = (bits >>> 16) & 0xf;
				const flags = (bits >>> 20) & 0x7f;
				const kind = (bits >>> 27) & 3;
				const str = f32[i + 5];
				restoredUnits.push({
					id: i / 6 + 1,
					lat,
					lng,
					countryId,
					sideIndex,
					personnel: Math.max(1, Math.round(str * nom)),
					isAtSea: (flags & 1) !== 0,
					isEncircled: (flags & 2) !== 0,
					isAlpenjager: (flags & 8) !== 0,
					kind,
				});
			}
			runtime.units = restoredUnits;
			// The next start() of this same war resumes from here.
			resumeContinuity = state.continuity?.length ? state.continuity : null;
			runtime._simTickCount = state.tick;
			runtime.simFrameCount = state.tick * 2;
			applyStatsFromArrays(state.sideStats, state.countryStats);
			const { unitCount, personnelByCountry } = updateLivePersonnel(
				state.units,
				nom,
			);
			latestWasmFrameSummary = {
				tick: state.tick,
				unitCount,
				packedUnits: state.units || null,
				nominalPersonnel: nom,
				personnelByCountry,
			};
			runtime.influenceLayer?.clearWasmFrame?.();
			dispatchEvents(state.events);
			onEvent("onPoliticalMapChanged");
			presentationRevision++;
			onSnapshot({ fullOwner: true });
		} finally {
			pendingPresentationWorkMs += Math.max(0, now() - startedAt);
		}
	}

	function stop({ invalidateEdits = true } = {}) {
		if (invalidateEdits) {
			editGeneration++;
			// A full stop ends this war: the next start() is a new one.
			resumeContinuity = null;
			capitalsTakenByCountry.clear();
			latestWasmFrameSummary = null;
			if (runtime.livePersonnelByCountry instanceof Map) {
				runtime.livePersonnelByCountry.clear();
			}
		}
		active = false;
		epoch++;
		worker?.terminate();
		worker = null;
		clearTimeout(localTimer);
		localTimer = null;
		localEngine = null;
		localClock = null;
		controlSig = "";
		runtime.influenceLayer?.clearWasmFrame?.();
		if (ready) {
			ready.reject(new Error("Simulation stopped before readiness"));
			ready = null;
		}
		if (handoff) {
			handoff.reject(new Error("Simulation stopped during handoff"));
			handoff = null;
		}
	}

	async function startLocal(payload) {
		const created = await WasmSimulationEngine.create();
		created.init(payload);
		localEngine = created;
		localClock = createSimulationClock(
			() => {
				if (!localEngine || localEngine.warOver) return false;
				localEngine.step(1);
				return !localEngine.warOver;
			},
			{
				...LIVE_SIMULATION_CLOCK_OPTIONS,
				ticksPerSecond: WASM_TICKS_PER_SECOND,
				maxTicksPerTurn: 6,
				maxTurnMs: 12,
				speed: runtime.simSpeed || 1,
				paused: Boolean(runtime.isPaused),
			},
		);
		applyBinaryFrame(localEngine.extractFrame(true, 0, 0));
		const turn = () => {
			if (!active || !localEngine || !localClock) return;
			try {
				const t0 = now();
				const res = localClock.pump(t0);
				if (res.ticks > 0) {
					const tickMs = now() - t0;
					applyBinaryFrame(localEngine.extractFrame(false, tickMs, res.ticks));
				}
			} catch (err) {
				active = false;
				console.error("Local WASM simulation failed:", err);
			}
			if (active && !localEngine.warOver) {
				localTimer = setTimeout(turn, 16);
			}
		};
		localTimer = setTimeout(turn, 16);
	}

	async function start() {
		stop({ invalidateEdits: false });
		const generation = epoch;
		refreshSideLookup();
		const continuity = resumeContinuity;
		resumeContinuity = null;
		if (!continuity) capitalsTakenByCountry.clear();
		if (!runtime.isCustomTerrain) {
			preloadPeaceGeodata({ isCustomTerrain: false });
		}
		const { payload, transferables } = buildWasmInitPayload(
			runtime,
			continuity,
		);
		controlSig = "";
		active = true;

		try {
			worker = workerFactory();
			await new Promise((resolve, reject) => {
				const timeout = setTimeout(
					() =>
						ready?.reject(
							new Error("WASM simulation worker did not initialize"),
						),
					8000,
				);
				ready = {
					resolve: () => {
						clearTimeout(timeout);
						ready = null;
						resolve();
					},
					reject: (err) => {
						clearTimeout(timeout);
						ready = null;
						reject(err);
					},
				};
				worker.onmessage = ({ data }) => {
					if (data.epoch !== epoch) return;
					if (data.type === "READY") {
						ready?.resolve();
					} else if (data.type === "FRAME") {
						try {
							applyBinaryFrame(data.frame);
						} finally {
							worker?.postMessage({ type: "ACK", epoch });
						}
					} else if (data.type === "HANDOFF") {
						if (!handoff || data.requestId !== handoff.requestId) return;
						applyHandoffState(data.handoff);
						handoff.resolve();
						handoff = null;
					} else if (data.type === "ERROR") {
						console.error("WASM simulation worker failed:", data.message);
						if (ready) ready.reject(new Error(data.message));
						else {
							active = false;
							runtime.isPaused = true;
							runtime.updateSpeedControls?.();
							runtime.influenceLayer?.clearWasmFrame?.();
							if (runtime.statusText) {
								runtime.statusText.innerText =
									"Simulation paused (engine error — check console)";
							}
							worker?.terminate();
							worker = null;
							handoff?.reject(new Error(data.message));
							handoff = null;
						}
					}
				};
				worker.onerror = (err) => {
					if (ready) ready.reject(err);
					else {
						active = false;
						runtime.isPaused = true;
						runtime.updateSpeedControls?.();
						runtime.influenceLayer?.clearWasmFrame?.();
						if (runtime.statusText) {
							runtime.statusText.innerText =
								"Simulation paused (worker error — check console)";
						}
						worker?.terminate();
						worker = null;
						handoff?.reject(err);
						handoff = null;
						console.error("WASM simulation worker error:", err);
					}
				};
				worker.postMessage(
					{
						type: "INIT",
						epoch,
						version: WASM_PROTOCOL_VERSION,
						speed: runtime.simSpeed || 1,
						paused: Boolean(runtime.isPaused),
						payload,
					},
					transferables,
				);
			});
		} catch (err) {
			if (generation !== epoch) return;
			worker?.terminate();
			worker = null;
			console.warn(
				"Falling back to local WASM simulation:",
				err?.message || err,
			);
			const fresh = buildWasmInitPayload(runtime, continuity);
			await startLocal(fresh.payload);
		}
	}

	async function suspend() {
		if (handoffPromise) return handoffPromise;
		if (!active) {
			if (!handoff) {
				worker?.terminate();
				worker = null;
			}
			return;
		}
		syncControls();
		active = false;
		clearTimeout(localTimer);
		localTimer = null;
		if (localEngine) {
			applyHandoffState(localEngine.extractHandoff());
			localEngine = null;
			localClock = null;
			return;
		}
		if (worker) {
			const pending = new Promise((resolve, reject) => {
				const requestId = ++nextRequest;
				handoff = { resolve, reject, requestId };
				worker.postMessage({ type: "HANDOFF", epoch, requestId });
			});
			handoffPromise = pending
				.then(() => {
					worker?.terminate();
					worker = null;
				})
				.finally(() => {
					handoffPromise = null;
				});
			return handoffPromise;
		}
	}

	function edit(mutation) {
		if (!active && !handoff && pendingEdits === 0) return mutation();
		pendingEdits++;
		const queuedGeneration = editGeneration;
		const result = queue.then(async () => {
			if (queuedGeneration !== editGeneration)
				throw new Error("Simulation edit cancelled by reset");
			const wasActive = active;
			const generation = epoch;
			await suspend();
			if (queuedGeneration !== editGeneration)
				throw new Error("Simulation edit cancelled by reset");
			try {
				return await mutation();
			} finally {
				if (
					wasActive &&
					generation === epoch &&
					runtime.gameState === "SIMULATING" &&
					!runtime.godModeActive
				) {
					await start();
				}
			}
		});
		result
			.finally(() => {
				pendingEdits--;
			})
			.catch(() => {});
		queue = result.catch(() => {});
		return result;
	}

	/**
	 * A neutral nation enters the running war on `sideIdx` (AI intervention). Its land joins
	 * the war zone here and in the simulation, which musters its first brigades at once.
	 */
	function joinWar(countryId, sideIdx, manpower) {
		if (!active || !(countryId > 0) || !(sideIdx >= 0)) return false;
		if ((countrySideLookup[countryId] ?? -1) >= 0) return false;
		const meta = runtime.countryMetadata?.[countryId - 1];
		const ctrl = runtime.worldControlMap;
		const land = runtime.landMask;
		if (!meta || !ctrl?.length || !land?.length) return false;
		let cells = 0;
		for (let i = 0; i < ctrl.length; i++) {
			if (ctrl[i] !== countryId || land[i] === 0) continue;
			cells++;
			land[i] = 2;
		}
		if (!cells) return false;
		if (!runtime.isCustomTerrain) {
			preloadPeaceGeodata({ isCustomTerrain: false });
		}
		if (!runtime.sides[sideIdx]) runtime.sides[sideIdx] = [];
		const initialIndustry =
			runtime.latestCountryStats?.get(countryId)?.industry ?? 100;
		if (!runtime.sides[sideIdx].some((c) => c?.id === countryId)) {
			runtime.sides[sideIdx].push({
				id: countryId,
				name: meta.name,
				color: meta.color,
				role: "OFFENSE",
				strategy: "BALANCED",
				buffState: meta.buffState || "none",
				overlordId: meta.overlordId || null,
				initialCells: cells,
				initialIndustry,
				joinedMidWar: true,
			});
		}
		if (
			runtime.initialCombatants &&
			!runtime.initialCombatants.some((c) => c?.id === countryId)
		) {
			runtime.initialCombatants.push({
				id: countryId,
				name: meta.name,
				sideIndex: sideIdx,
			});
		}
		refreshSideLookup();
		const overviewMember = {
			id: countryId,
			name: meta.name,
			color: meta.color,
			initialIndustry,
		};
		if (typeof runtime.syncWarOverviewSideMember === "function") {
			runtime.syncWarOverviewSideMember(overviewMember, sideIdx);
		} else if (
			Array.isArray(runtime._warOverviewSides) &&
			runtime._warOverviewSides.length > 0
		) {
			const sideUid = runtime.sideUids?.[sideIdx];
			let sideEntry =
				(sideUid &&
					runtime._warOverviewSides.find((entry) => entry?.uid === sideUid)) ||
				runtime._warOverviewSides[sideIdx];
			if (!sideEntry) {
				sideEntry = {
					uid: sideUid,
					name: runtime.getSideDisplayName?.(sideIdx) || meta.name,
					color: runtime.sideColors?.[sideIdx] || meta.color,
					countries: [],
				};
				runtime._warOverviewSides[sideIdx] = sideEntry;
			}
			if (!Array.isArray(sideEntry.countries)) sideEntry.countries = [];
			if (!sideEntry.countries.some((c) => c?.id === countryId)) {
				sideEntry.countries.push(overviewMember);
			}
			const updatedName = runtime.getSideDisplayName?.(sideIdx);
			if (updatedName) sideEntry.name = updatedName;
		}
		command({
			type: "JOIN_WAR",
			countryId,
			side: sideIdx,
			pop: meta.pop || meta.basePop || 0,
			manpower: Math.max(0, manpower || 0),
		});
		runtime.adjacencyCache = null;
		runtime.recalculateAllBounds?.(true);
		runtime.updateSidesUI?.();
		if (runtime._warOverviewSides?.length > 0) {
			runtime.updateWarOverview?.(true);
		}
		runtime.influenceLayer?.invalidate?.(runtime.RENDER_LAYERS?.ALL ?? 31);
		return true;
	}

	function setHostile(a, b, hostile = true) {
		if (!active) return false;
		const maxS = runtime.MAX_SIDES || 8;
		if (a < 0 || b < 0 || a >= maxS || b >= maxS || a === b) return false;
		if (runtime.hostilityMatrix) {
			const v = hostile ? 1 : 0;
			runtime.hostilityMatrix[a * maxS + b] = v;
			runtime.hostilityMatrix[b * maxS + a] = v;
		}
		command({ type: "SET_HOSTILE", a, b, hostile: Boolean(hostile) });
		return true;
	}

	function command(cmd, transferables) {
		if (!active || !cmd) return;
		let normalized = cmd;
		if (cmd.type === "APPLY_TREATY") {
			const tStr = String(cmd.treatyType || "").toUpperCase();
			const treatyCode =
				tStr === "WHITE_PEACE" ? 2 : tStr === "PEACE_TREATY" ? 3 : 1;
			normalized = {
				type: "APPLY_TREATY",
				treatyType: treatyCode,
				winnerSide: cmd.winnerSideIdx ?? 0,
			};
		}
		if (worker) {
			if (Array.isArray(transferables) && transferables.length > 0) {
				worker.postMessage(
					{ type: "COMMAND", epoch, command: normalized },
					transferables,
				);
			} else {
				worker.postMessage({ type: "COMMAND", epoch, command: normalized });
			}
		} else if (localEngine) {
			if (normalized.type === "APPLY_TREATY") {
				localEngine.applyTreaty(normalized.treatyType, normalized.winnerSide);
				applyBinaryFrame(localEngine.extractFrame(true, 0, 0));
			} else if (normalized.type === "LAUNCH_BOMB") {
				localEngine.launchBomb(
					normalized.startLat,
					normalized.startLng,
					normalized.targetLat,
					normalized.targetLng,
					normalized.side,
				);
			} else if (normalized.type === "LEND_LEASE") {
				localEngine.lendLease(
					normalized.side ?? 0,
					normalized.manpower ?? 0,
					normalized.equipment ?? 0,
					normalized.fuel ?? 0,
				);
			} else if (normalized.type === "JOIN_WAR") {
				localEngine.joinWar(
					normalized.countryId ?? 0,
					normalized.side ?? 0,
					normalized.pop ?? 0,
					normalized.manpower ?? 0,
				);
			} else if (normalized.type === "SET_HOSTILE") {
				localEngine.setHostile(
					normalized.a ?? 0,
					normalized.b ?? 0,
					normalized.hostile !== false,
				);
			} else if (normalized.type === "SET_PERSISTENT_MODE") {
				localEngine.setPersistentMode(Boolean(normalized.enabled));
			} else if (normalized.type === "SETTLE_SIDES") {
				localEngine.settleSides(
					normalized.sideMask ?? 0,
					normalized.ownerPairs || null,
				);
				applyBinaryFrame(localEngine.extractFrame(true, 0, 0));
			} else if (normalized.type === "SET_DE_JURE_REGION") {
				localEngine.setDeJureRegion(
					normalized.ownerId ?? 0,
					normalized.oldDeJure ?? 0,
					normalized.newDeJure ?? 0,
				);
			} else if (normalized.type === "CLAIM_UPRISING_CELLS") {
				localEngine.claimUprisingCells(
					normalized.rebelId ?? 0,
					normalized.occupierId ?? 0,
				);
				applyBinaryFrame(localEngine.extractFrame(true, 0, 0));
			}
		}
	}

	function syncControls() {
		if (!active) return;
		const snap = buildControlSnapshot(runtime);
		if (snap.sig === controlSig) return;
		controlSig = snap.sig;
		if (worker) {
			worker.postMessage({
				type: "CONTROL",
				epoch,
				speed: snap.speed,
				paused: snap.paused,
				patch: snap.patch,
			});
		} else if (localEngine && localClock) {
			localEngine.applyControl(snap.patch);
			localClock.configure({
				speed: snap.speed,
				paused: snap.paused,
			});
		}
	}

	if (globalThis.document?.addEventListener) {
		for (const event of ["input", "change", "click"]) {
			document.addEventListener(event, syncControls);
		}
	}

	function setDeJureRegion(ownerId, oldDeJure, newDeJure) {
		if (!active || !(ownerId > 0) || !(oldDeJure > 0) || !(newDeJure > 0)) {
			return false;
		}
		command({ type: "SET_DE_JURE_REGION", ownerId, oldDeJure, newDeJure });
		return true;
	}

	function claimUprisingCells(rebelId, occupierId) {
		if (
			!active ||
			!(rebelId > 0) ||
			!(occupierId > 0) ||
			rebelId === occupierId
		) {
			return false;
		}
		command({ type: "CLAIM_UPRISING_CELLS", rebelId, occupierId });
		return true;
	}

	return {
		start,
		stop,
		suspend,
		edit,
		command,
		joinWar,
		setHostile,
		setDeJureRegion,
		claimUprisingCells,
		settleWarSides,
		syncControls,
		preloadPeaceGeodata: () =>
			preloadPeaceGeodata({
				isCustomTerrain: Boolean(runtime.isCustomTerrain),
			}),
		getLatestWasmFrameSummary() {
			return latestWasmFrameSummary;
		},
		get active() {
			return active;
		},
		get ownsState() {
			return Boolean(worker || localEngine);
		},
		get presentationRevision() {
			return presentationRevision;
		},
		get pendingPresentationWorkMs() {
			return pendingPresentationWorkMs;
		},
		consumePresentationWork() {
			const elapsed = pendingPresentationWorkMs;
			pendingPresentationWorkMs = 0;
			return elapsed;
		},
	};
}
