/**
 * Autonomous AI peace conference: turns the end of a war into a plausible settlement
 * (annexation, puppet states, border cessions, liberated buffer nations, restored
 * claims and demilitarized zones) instead of one winner swallowing every occupied cell.
 *
 * Pure: works on typed arrays and plain callbacks, so the same code runs in the
 * browser and in Node smoke tests.
 */

export const TREATY_VICTORY = 1;
export const TREATY_WHITE_PEACE = 2;
export const TREATY_NEGOTIATED = 3;

/** Supported autonomous peace-conference disposition styles. */
export const PEACE_STYLES = Object.freeze({
	balanced: "balanced",
	conquest: "conquest",
	puppets: "puppets",
});

export const PEACE_STYLE_ORDER = Object.freeze([
	"balanced",
	"conquest",
	"puppets",
]);

export const PEACE_STYLE_LABELS = Object.freeze({
	balanced: "Peace: Smart",
	conquest: "Peace: Conquest",
	puppets: "Peace: Puppets",
});

/**
 * Normalize a raw peace style setting value.
 * @param {unknown} raw
 * @param {"balanced" | "conquest" | "puppets"} [fallback]
 * @returns {"balanced" | "conquest" | "puppets"}
 */
export function normalizePeaceStyle(raw, fallback = "balanced") {
	const key = String(raw || "")
		.trim()
		.toLowerCase();
	if (key === "balanced" || key === "conquest" || key === "puppets") return key;
	return fallback;
}

/**
 * Divided-nation / historical reunification ISO-2 pairs (sorted `A:B`) where decisive
 * victory results in outright reunification/annexation rather than a puppet state.
 */
const REUNIFICATION_ISO_PAIRS = new Set([
	"CN:TW",
	"ER:ET",
	"KP:KR",
	"MD:RO",
	"RS:XK",
	"SD:SS",
]);

/**
 * @param {string} isoA
 * @param {string} isoB
 */
function isReunificationPair(isoA, isoB) {
	if (!isoA || !isoB) return false;
	const a = isoA.trim().toUpperCase();
	const b = isoB.trim().toUpperCase();
	if (!a || !b || a === b) return false;
	return REUNIFICATION_ISO_PAIRS.has(a < b ? `${a}:${b}` : `${b}:${a}`);
}

/** Deterministic 0..99 roll for varied-but-repeatable large-nation treaty outcomes. */
function deterministicFateRoll(loser, lead, total) {
	let h =
		Math.imul(loser | 0, 2654435761) ^
		Math.imul(lead | 0, 2246822519) ^
		Math.imul(total | 0, 374761393);
	h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
	return ((h ^ (h >>> 16)) >>> 0) % 100;
}

/** Cells of demilitarized land kept on the loser's side of a new border. */
export const DMZ_WIDTH = 4;
/** Share of a loser's pre-war land the winners may annex when it survives. */
export const ANNEX_SHARE = 0.3;
/** Equatorial-weighted cell threshold (cos(lat)-weighted) for small-nation outright annexation. */
const SMALL_NATION_AREA = 540;
/** True microstates below this cos(lat)-weighted area are annexed regardless of population. */
const MICROSTATE_AREA = 80;
const SMALL_NATION_POP = 3_000_000;
/** Resolution-independent physical area thresholds (km²) used on real-scale world grids. */
const SMALL_NATION_KM2 = 85_000;
const MICROSTATE_KM2 = 12_000;
const SMALL_NATION_POP_BALANCED = 10_000_000;
const COMPACT_CONQUEST_KM2 = 240_000;
const MEDIUM_PEER_KM2 = 420_000;
const LARGE_ANNEX_KM2 = 950_000;
const OVERSEAS_GIANT_KM2 = 550_000;
const KM_PER_DEG = 111.32;
/** Minimum land for a liberated nation to be worth re-founding. */
const MIN_LIBERATED_CELLS = 40;
/** Minimum land changing hands before a demilitarized zone is drawn. */
const MIN_DMZ_GAIN = 30;
/** Minimum size for disconnected post-settlement fragments unless pre-war exclaves/islands. */
const MIN_FRAGMENT_CELLS = 12;

const RIVER_BARRIER_COST = 2.6;
const MOUNTAIN_BARRIER_COST = 2.4;
const ID_SPACE = 65536;

/**
 * @typedef {object} PeaceCity
 * @property {number} [id]
 * @property {string} [name]
 * @property {number} [ownerId]
 * @property {number} [countryId]
 * @property {number} lat
 * @property {number} lng
 * @property {number} [pop]
 * @property {boolean} [isCapital]
 *
 * @typedef {object} PeaceClause
 * @property {string} type
 * @property {number} [loser]
 * @property {number} [winner]
 * @property {number} [overlord]
 * @property {number} [id]
 * @property {number} [a]
 * @property {number} [b]
 * @property {number} [cells]
 * @property {string[]} [regionNames]
 *
 * @typedef {object} PeaceConferenceInput
 * @property {Uint16Array} ctrl sovereign owner per cell (current)
 * @property {Uint16Array|null} occ military holder per cell (0 = sovereign holds it)
 * @property {Uint8Array} land 0 water, 1 land, 2 war zone
 * @property {Uint16Array|null} deJure de jure (legal) owner per cell
 * @property {Uint16Array|null} prewar sovereign owner per cell when the war started
 * @property {number} gridWidth
 * @property {number} gridHeight
 * @property {number} [gridRes]
 * @property {Array<{id:number, side:number}>} combatants every nation that fought, incl. capitulated ones
 * @property {Set<number>} [capitulated] nations that capitulated during the war
 * @property {number} winnerSide
 * @property {number} treatyType 1 victory, 2 white peace, 3 negotiated peace
 * @property {(a:number, b:number) => boolean} isHostile side hostility
 * @property {(id:number) => number} [popOf]
 * @property {(id:number) => string} [isoOf] optional ISO-2 country code lookup for reunification pairs
 * @property {"balanced" | "conquest" | "puppets"} [peaceStyle] default "balanced"
 * @property {(id:number) => boolean} [canLiberate] nations that may be re-founded
 * @property {Int32Array|Uint32Array|null} [regionOfCell] admin-1 region ID per cell (-1 if none)
 * @property {string[]|Map<number, string>|Record<number, string>|null} [regionNames]
 * @property {Uint8Array|null} [riverMask]
 * @property {Uint8Array|Float32Array|null} [mountainMask]
 * @property {PeaceCity[]|null} [cities]
 * @property {Map<number, number>|Record<number, number>|null} [casualtiesByCountry]
 * @property {Map<number, number>|Record<number, number>|null} [capitalsTakenByCountry]
 * @property {Map<number, Set<number>>|null} [seaNeighbors]
 * @property {Array<{ claimant: number, target: number, regionKeywords?: string[], label?: string }>|null} [claims]
 */

/**
 * @param {PeaceConferenceInput} input
 */
export function runPeaceConference(input) {
	const {
		ctrl,
		occ,
		land,
		deJure,
		gridWidth: w,
		gridHeight: h,
		combatants,
		winnerSide,
		treatyType,
		isHostile,
	} = input;
	const prewar = input.prewar?.length === ctrl.length ? input.prewar : ctrl;
	const capitulated = input.capitulated || new Set();
	const popOf = input.popOf || (() => 0);
	const isoOf = input.isoOf || (() => "");
	const peaceStyle = normalizePeaceStyle(input.peaceStyle, "balanced");
	const canLiberate = input.canLiberate || (() => true);
	const regionOfCell =
		input.regionOfCell?.length >= Math.min(ctrl.length, w * h)
			? input.regionOfCell
			: null;
	const regionNames = input.regionNames || null;
	const riverMask =
		input.riverMask?.length >= Math.min(ctrl.length, w * h)
			? input.riverMask
			: null;
	const mountainMask =
		input.mountainMask?.length >= Math.min(ctrl.length, w * h)
			? input.mountainMask
			: null;
	const cities = Array.isArray(input.cities) ? input.cities : null;
	const casualtiesByCountry = input.casualtiesByCountry || null;
	const capitalsTakenByCountry = input.capitalsTakenByCountry || null;
	const seaNeighbors = input.seaNeighbors || null;
	/** @type {Map<string, { keywords: string[] }>} */
	const claimsByPair = new Map();
	if (Array.isArray(input.claims)) {
		for (const cl of input.claims) {
			const claimant = cl?.claimant | 0;
			const target = cl?.target | 0;
			if (!(claimant > 0) || !(target > 0) || claimant === target) continue;
			const key = `${claimant}:${target}`;
			let rec = claimsByPair.get(key);
			if (!rec) {
				rec = { keywords: [] };
				claimsByPair.set(key, rec);
			}
			for (const raw of Array.isArray(cl.regionKeywords)
				? cl.regionKeywords
				: []) {
				const kw = String(raw || "")
					.trim()
					.toLowerCase();
				if (kw.length >= 2 && !rec.keywords.includes(kw)) {
					rec.keywords.push(kw);
				}
			}
		}
	}
	const regionMatchesClaim = (regName, claimant, target) => {
		if (!regName) return false;
		const rec = claimsByPair.get(`${claimant}:${target}`);
		if (!rec || rec.keywords.length === 0) return false;
		const norm = String(regName).toLowerCase();
		return rec.keywords.some((kw) => norm.includes(kw));
	};

	const len = Math.min(ctrl.length, w * h);
	const finalOwner = new Uint16Array(ctrl);
	const dmz = new Uint8Array(len);
	/** @type {PeaceClause[]} */
	const clauses = [];
	const result = {
		finalOwner,
		dmz,
		clauses,
		/** @type {Array<[number, number]>} */
		puppets: [],
		/** @type {number[]} */
		liberated: [],
		changed: false,
	};
	if (treatyType === TREATY_WHITE_PEACE) {
		for (let i = 0; i < len; i++) {
			if (land[i] === 2) finalOwner[i] = prewar[i];
		}
		return result;
	}

	const sideOf = new Int8Array(ID_SPACE).fill(-1);
	for (const c of combatants) {
		if (c?.id > 0 && c.id < ID_SPACE && c.side >= 0) sideOf[c.id] = c.side;
	}
	const victory = treatyType === TREATY_VICTORY && winnerSide >= 0;
	const isWinner = (id) => {
		const s = sideOf[id];
		if (s < 0 || !victory) return false;
		return s === winnerSide || !isHostile(s, winnerSide);
	};
	const isLoser = (id) => {
		const s = sideOf[id];
		return s >= 0 && victory && s !== winnerSide && isHostile(s, winnerSide);
	};
	const holderAt = (i) => {
		const o = occ ? occ[i] : 0;
		return o > 0 ? o : ctrl[i];
	};

	const resLng = input.gridRes > 0 ? input.gridRes : 360 / Math.max(1, w);
	const resLat = input.gridRes > 0 ? input.gridRes : 180 / Math.max(1, h);
	const cosLatAtY = new Float32Array(h);
	for (let y = 0; y < h; y++) {
		const latDeg = (y + 0.5) * resLat - 90;
		cosLatAtY[y] = Math.max(0.15, Math.cos((latDeg * Math.PI) / 180));
	}

	// Negotiated peace (or a victory without a clear winner): freeze the front line,
	// sanitize border gore, and draw DMZs.
	if (!victory) {
		for (let i = 0; i < len; i++) {
			if (land[i] === 2) finalOwner[i] = holderAt(i);
		}
		sanitizeBorderGore(finalOwner, prewar, land, w, h, len, isWinner);
		drawDemilitarizedZones(result, input, prewar, sideOf, () => true);
		return finish(result, ctrl, land, len);
	}

	// --- Victory: stats & war-score calculation ---------------------------------
	const prewarCells = new Uint32Array(ID_SPACE);
	const prewarArea = new Float64Array(ID_SPACE);
	const prewarKm2 = new Float64Array(ID_SPACE);
	const heldOwn = new Uint32Array(ID_SPACE);
	const deJureWinnerCells = new Uint32Array(ID_SPACE);
	const present = new Uint8Array(ID_SPACE);
	/** @type {Set<string>} */
	const landBorderPairs = new Set();
	/** @type {Map<number, number>} */
	const winnerOccWeighted = new Map();
	/** @type {Map<number, number[]>} */
	const loserCellsMap = new Map();
	/** @type {Map<number, Map<number, number>>} */
	const lostTo = new Map();
	const coastalCountry = new Uint8Array(ID_SPACE);
	const nb4 = new Int32Array(4);
	const isRealScaleGrid = resLat <= 0.55 && resLng <= 0.55;
	const cellBaseKm2 = resLat * KM_PER_DEG * (resLng * KM_PER_DEG);

	for (let i = 0; i < len; i++) {
		if (land[i] === 0) continue;
		const holder = holderAt(i);
		present[ctrl[i]] = 1;
		present[holder] = 1;
		const x = i % w;
		const y = (i - x) / w;
		const wArea = cosLatAtY[y];

		if (prewar[i] > 0 && prewar[i] < ID_SPACE) {
			const cCount = neighbours4(i, w, h, nb4);
			const pId = prewar[i];
			for (let k = 0; k < cCount; k++) {
				const ni = nb4[k];
				if (land[ni] === 0) {
					coastalCountry[pId] = 1;
				} else {
					const np = prewar[ni];
					if (
						np > 0 &&
						np !== pId &&
						((isLoser(pId) && isWinner(np)) || (isWinner(pId) && isLoser(np)))
					) {
						const lo = pId < np ? pId : np;
						const hi = pId < np ? np : pId;
						landBorderPairs.add(`${lo}:${hi}`);
					}
				}
			}
		}

		if (land[i] !== 2) continue;
		const pre = prewar[i];
		prewarCells[pre]++;
		prewarArea[pre] += wArea;
		prewarKm2[pre] += cellBaseKm2 * wArea;
		if (deJure && isLoser(pre) && isWinner(deJure[i])) {
			deJureWinnerCells[pre]++;
		}
		if (holder === pre) heldOwn[pre]++;
		else if (isLoser(pre) && isWinner(holder)) {
			let m = lostTo.get(pre);
			if (!m) {
				m = new Map();
				lostTo.set(pre, m);
			}
			m.set(holder, (m.get(holder) || 0) + 1);
			winnerOccWeighted.set(
				holder,
				(winnerOccWeighted.get(holder) || 0) + wArea,
			);
		}
		if (isLoser(pre)) {
			let arr = loserCellsMap.get(pre);
			if (!arr) {
				arr = [];
				loserCellsMap.set(pre, arr);
			}
			arr.push(i);
		}
	}

	const victorIds = [...new Set(combatants.map((c) => c.id))].filter(
		(id) =>
			id > 0 &&
			isWinner(id) &&
			(prewarCells[id] > 0 || (winnerOccWeighted.get(id) || 0) > 0),
	);

	// Count enemy capitals physically held by each victor when cities are provided
	const capitalsHeldBy = new Map();
	if (cities) {
		for (const city of cities) {
			if (!city?.isCapital) continue;
			const ci = latLngToCell(city.lat, city.lng, w, h, resLat, resLng);
			if (ci < 0 || ci >= len || land[ci] !== 2) continue;
			const sov = prewar[ci] || city.ownerId || city.countryId || 0;
			if (!isLoser(sov)) continue;
			const hId = holderAt(ci);
			if (isWinner(hId)) {
				capitalsHeldBy.set(hId, (capitalsHeldBy.get(hId) || 0) + 1);
			}
		}
	}

	/** @type {Map<number, number>} */
	const warScore = new Map();
	for (const v of victorIds) {
		const occW = winnerOccWeighted.get(v) || 0;
		const cas = getNumericFromMapOrRecord(casualtiesByCountry, v);
		const capsTaken = Math.max(
			capitalsHeldBy.get(v) || 0,
			getNumericFromMapOrRecord(capitalsTakenByCountry, v),
		);
		const popBonus = Math.log10(Math.max(1, popOf(v) || 1_000_000)) * 4;
		const score = Math.max(
			1,
			occW * 1.2 +
				Math.sqrt(Math.max(0, cas)) * 0.15 +
				capsTaken * 250 +
				popBonus,
		);
		warScore.set(v, score);
	}
	victorIds.sort(
		(a, b) => (warScore.get(b) || 0) - (warScore.get(a) || 0) || a - b,
	);

	const loserIds = [...new Set(combatants.map((c) => c.id))].filter(
		(id) => id > 0 && isLoser(id) && prewarCells[id] > 0,
	);

	// Scratch buffers shared across all losers for fast O(N_loser) local indexing
	const scratchLocal = new Int32Array(len).fill(-1);
	const waterStamp = new Uint32Array(len);
	let waterEpoch = 1;

	// Partition each defeated nation into whole admin-1 regions (Tier 1),
	// Voronoi city basins (Tier 2), or deterministic geodesic+barrier basins (Tier 3).
	const fate = new Map(); // loser -> { kind, lead, budget, total, regions, cededRegions, cededCells }
	for (const loser of loserIds) {
		const total = prewarCells[loser];
		const weightedArea = prewarArea[loser];
		const occupiedFrac = 1 - heldOwn[loser] / Math.max(1, total);
		const gains = lostTo.get(loser) || new Map();
		let lead = 0;
		let leadScore = -1;
		for (const [winner, cells] of gains) {
			const sc = cells * 1.0 + (warScore.get(winner) || 0) * 0.1;
			if (sc > leadScore || (sc === leadScore && winner < lead)) {
				lead = winner;
				leadScore = sc;
			}
		}
		if (!lead)
			lead = victorIds[0] || strongestWinner(combatants, isWinner, popOf);

		const pop = popOf(loser);
		const leadPop = popOf(lead);
		const areaKm2 = prewarKm2[loser];
		const isCap = capitulated.has(loser);
		const classicSmall =
			weightedArea < MICROSTATE_AREA ||
			(weightedArea < SMALL_NATION_AREA &&
				(pop <= 0 || pop < SMALL_NATION_POP));
		const realSmall =
			isRealScaleGrid &&
			(areaKm2 < MICROSTATE_KM2 ||
				(areaKm2 < SMALL_NATION_KM2 &&
					(pop <= 0 || pop < SMALL_NATION_POP_BALANCED)));
		const small =
			peaceStyle === "puppets" ? classicSmall : classicSmall || realSmall;

		const loserIso = isoOf(loser);
		const leadIso = isoOf(lead);
		const coreClaimFrac = deJureWinnerCells[loser] / Math.max(1, total);
		const hasSecondaryClaim = victorIds.some((v) =>
			claimsByPair.has(`${v}:${loser}`),
		);
		const isReunification =
			coreClaimFrac >= 0.3 ||
			isReunificationPair(loserIso, leadIso) ||
			victorIds.some((v) => isReunificationPair(loserIso, isoOf(v)));
		const borderKey = loser < lead ? `${loser}:${lead}` : `${lead}:${loser}`;
		const sharesLandBorder = landBorderPairs.has(borderKey);
		const leadCells = prewarCells[lead] || 0;
		const leadIsLarger =
			leadCells >= total * 1.25 ||
			(leadPop > 0 && pop > 0 && leadPop >= pop * 1.4);

		let kind;
		let budgetShare = ANNEX_SHARE;
		if (peaceStyle === "puppets") {
			if (small && occupiedFrac >= 0.5) kind = "annex";
			else if (isCap || occupiedFrac >= 0.4) kind = "puppet";
			else kind = "cede";
		} else if (peaceStyle === "conquest") {
			if (isCap || occupiedFrac >= 0.72) {
				kind = "annex";
			} else {
				kind = "cede";
				budgetShare = Math.max(0.45, Math.min(0.95, occupiedFrac * 1.05));
			}
		} else {
			// "balanced": smart context-aware fates — reunifications and compact conquests annex,
			// partial wars cede occupied land without auto-puppetting, and large capitulated
			// powers split naturally across heavy border cessions, annexation, and puppets (~15-25%).
			const decisive = isCap || occupiedFrac >= 0.82;
			if (isReunification && (isCap || occupiedFrac >= 0.65)) {
				kind = "annex";
			} else if (small && occupiedFrac >= 0.5) {
				kind = "annex";
			} else if (
				decisive &&
				isRealScaleGrid &&
				areaKm2 <= COMPACT_CONQUEST_KM2 &&
				leadIsLarger
			) {
				kind = "annex";
			} else if (decisive) {
				const roll = deterministicFateRoll(loser, lead, total);
				const overseasGiant =
					!sharesLandBorder &&
					(!isRealScaleGrid || areaKm2 > OVERSEAS_GIANT_KM2) &&
					(pop === 0 || pop > 25_000_000);
				if (overseasGiant) {
					if (roll < 65) {
						kind = "puppet";
					} else {
						kind = "cede";
						budgetShare = Math.max(0.5, Math.min(0.75, occupiedFrac * 0.78));
					}
				} else if (isRealScaleGrid && areaKm2 <= MEDIUM_PEER_KM2) {
					if (roll < 60) {
						kind = "annex";
					} else if (roll < 85) {
						kind = "cede";
						budgetShare = Math.max(0.55, Math.min(0.82, occupiedFrac * 0.82));
					} else {
						kind = "puppet";
					}
				} else if (
					roll < 25 &&
					(!isRealScaleGrid || areaKm2 <= LARGE_ANNEX_KM2) &&
					leadCells >= total * 0.6
				) {
					kind = "annex";
				} else if (roll < 78) {
					kind = "cede";
					budgetShare = Math.max(0.48, Math.min(0.75, occupiedFrac * 0.78));
				} else {
					kind = "puppet";
				}
			} else {
				// Partial non-capitulation victory: redraw borders around occupied regions; stay independent.
				kind = "cede";
				budgetShare = Math.max(ANNEX_SHARE, Math.min(0.72, occupiedFrac * 0.9));
			}
			if (hasSecondaryClaim && kind === "cede") {
				budgetShare = Math.min(0.88, budgetShare + 0.15);
			}
		}

		const cells = loserCellsMap.get(loser) || [];
		// Detect multi-victor coalition conquest so a large annexed country is cleanly partitioned
		// along regional boundaries instead of handed wholesale to a single ally.
		const totalOccupiedByWinners = Math.max(1, total - (heldOwn[loser] || 0));
		let significantOccupiers = 0;
		for (const [, occCnt] of gains) {
			if (occCnt >= totalOccupiedByWinners * 0.2) significantOccupiers++;
		}
		const multiVictorAnnex =
			kind === "annex" &&
			!small &&
			victorIds.length > 1 &&
			significantOccupiers >= 2;
		const regions =
			kind === "annex" && !multiVictorAnnex
				? []
				: partitionCountryRegions(loser, cells, {
						w,
						h,
						len,
						resLat,
						resLng,
						cosLatAtY,
						land,
						deJure,
						holderAt,
						isWinner,
						regionOfCell,
						regionNames,
						riverMask,
						mountainMask,
						cities,
						scratchLocal,
					});

		fate.set(loser, {
			kind,
			lead,
			small,
			multiVictorAnnex,
			occupiedFrac,
			budget: Math.round(total * budgetShare),
			total,
			cells,
			regions,
			cededRegions: 0,
			cededCells: 0,
		});
	}

	// Build working `currentOwner` starting from prewar borders for victors and losers.
	const currentOwner = new Uint16Array(ctrl);
	for (let i = 0; i < len; i++) {
		if (land[i] !== 2) continue;
		const pre = prewar[i];
		if (isWinner(pre)) currentOwner[i] = pre;
		else if (fate.has(pre)) currentOwner[i] = pre;
		else currentOwner[i] = holderAt(i);
	}

	const coastalCache = new Map(); // countryId -> boolean
	const hasCoast = (cid) => {
		if (coastalCache.has(cid)) return coastalCache.get(cid);
		let ok = coastalCountry[cid] === 1;
		if (!ok) {
			for (let i = 0; i < len; i++) {
				if (land[i] !== 0 && currentOwner[i] === cid) {
					const c = neighbours4(i, w, h, nb4);
					for (let k = 0; k < c; k++) {
						if (land[nb4[k]] === 0) {
							ok = true;
							break;
						}
					}
					if (ok) break;
				}
			}
		}
		coastalCache.set(cid, ok);
		return ok;
	};

	const maxCoastalHop = Math.max(8, Math.min(24, Math.round(w * 0.03)));
	const waterQueue = new Int32Array(Math.min(len, 16384));
	const waterDist = new Int16Array(Math.min(len, 16384));

	/**
	 * Check contiguity between a set of cells and victor `v` on `currentOwner`.
	 * Returns `{ land: boolean, coastal: boolean }`.
	 */
	const checkContiguity = (cells, loserId, v) => {
		const coastWaterSeeds = [];
		for (let idx = 0; idx < cells.length; idx++) {
			const c = cells[idx];
			const nCount = neighbours4(c, w, h, nb4);
			for (let k = 0; k < nCount; k++) {
				const n = nb4[k];
				if (land[n] !== 0) {
					if (currentOwner[n] === v) {
						return { land: true, coastal: true };
					}
				} else {
					coastWaterSeeds.push(n);
				}
			}
		}
		if (!coastWaterSeeds.length || !hasCoast(v)) {
			return { land: false, coastal: false };
		}
		if (seaNeighbors?.get(v)?.has(loserId)) {
			return { land: false, coastal: true };
		}

		// Bounded multi-source water BFS from region's coast to any coast held by `v`
		waterEpoch++;
		if (waterEpoch >= 0x7fffffff) {
			waterStamp.fill(0);
			waterEpoch = 1;
		}
		let head = 0;
		let tail = 0;
		for (let i = 0; i < coastWaterSeeds.length; i++) {
			const wn = coastWaterSeeds[i];
			if (waterStamp[wn] === waterEpoch) continue;
			waterStamp[wn] = waterEpoch;
			if (tail < waterQueue.length) {
				waterQueue[tail] = wn;
				waterDist[tail] = 1;
				tail++;
			}
		}
		while (head < tail) {
			const curr = waterQueue[head];
			const d = waterDist[head];
			head++;
			const nCount = neighbours4(curr, w, h, nb4);
			for (let k = 0; k < nCount; k++) {
				const n = nb4[k];
				if (land[n] !== 0) {
					if (currentOwner[n] === v) {
						return { land: false, coastal: true };
					}
					continue;
				}
				if (d >= maxCoastalHop || waterStamp[n] === waterEpoch) continue;
				waterStamp[n] = waterEpoch;
				if (tail < waterQueue.length) {
					waterQueue[tail] = n;
					waterDist[tail] = d + 1;
					tail++;
				}
			}
		}
		return { land: false, coastal: false };
	};

	// --- Step 2: Award annexed nations cleanly (single victor, or regional partition for coalitions)
	const annexedLosers = loserIds
		.filter((id) => fate.get(id)?.kind === "annex")
		.sort((a, b) => a - b);
	for (const loser of annexedLosers) {
		const f = fate.get(loser);
		if (f.multiVictorAnnex && f.regions.length > 1) {
			const awardedCounts = new Map();
			for (const reg of f.regions) {
				let bestV = 0;
				let bestOcc = -1;
				for (const [v, cnt] of reg.occByWinner) {
					if (
						cnt > bestOcc ||
						(cnt === bestOcc &&
							(warScore.get(v) || 0) > (warScore.get(bestV) || 0))
					) {
						bestV = v;
						bestOcc = cnt;
					}
				}
				if (!bestV) bestV = f.lead;
				reg.claimedBy = bestV;
				for (const ci of reg.cells) currentOwner[ci] = bestV;
				awardedCounts.set(
					bestV,
					(awardedCounts.get(bestV) || 0) + reg.cells.length,
				);
				coastalCache.delete(bestV);
			}
			let topWinner = f.lead;
			let topCnt = -1;
			for (const [v, cnt] of awardedCounts) {
				if (cnt > topCnt) {
					topCnt = cnt;
					topWinner = v;
				}
			}
			f.lead = topWinner;
			continue;
		}
		let bestVictor = 0;
		let bestTier = -1; // 2 = land-contiguous, 1 = coastal-contiguous, 0 = non-contiguous
		let bestScore = -1;
		for (const v of victorIds) {
			const contig = checkContiguity(f.cells, loser, v);
			const tier = contig.land ? 2 : contig.coastal ? 1 : 0;
			const occCells = lostTo.get(loser)?.get(v) || 0;
			const occBonus = occCells > 0 ? 1 : 0;
			const reunifBonus = isReunificationPair(isoOf(loser), isoOf(v)) ? 500 : 0;
			const sc =
				(warScore.get(v) || 0) + occBonus * 50 + occCells * 0.2 + reunifBonus;
			if (tier > bestTier || (tier === bestTier && sc > bestScore)) {
				bestTier = tier;
				bestScore = sc;
				bestVictor = v;
			}
		}
		if (!bestVictor) bestVictor = f.lead;
		for (const i of f.cells) currentOwner[i] = bestVictor;
		f.lead = bestVictor;
		coastalCache.delete(bestVictor);
	}

	// --- Step 3: Priority 1 — Victors reclaim own lost/de jure core regions first
	if (deJure) {
		for (const loser of loserIds) {
			const f = fate.get(loser);
			if (!f || f.kind === "annex") continue;
			for (const reg of f.regions) {
				if (reg.claimedBy) continue;
				let bestV = 0;
				let bestCnt = 0;
				for (const [v, cnt] of reg.deJureByWinner) {
					if (
						cnt > bestCnt ||
						(cnt === bestCnt &&
							(warScore.get(v) || 0) > (warScore.get(bestV) || 0))
					) {
						bestV = v;
						bestCnt = cnt;
					}
				}
				if (
					bestV > 0 &&
					bestCnt >= reg.cells.length * 0.45 &&
					(!reg.isCapital || bestCnt >= reg.cells.length * 0.8)
				) {
					reg.claimedBy = bestV;
					reg.restoredBy = bestV;
					for (const ci of reg.cells) currentOwner[ci] = bestV;
					coastalCache.delete(bestV);
				}
			}
			// Reclaim smaller contiguous de jure border patches inside unceded regions
			for (const reg of f.regions) {
				if (reg.claimedBy) continue;
				for (const ci of reg.cells) {
					const dj = deJure[ci];
					if (dj > 0 && isWinner(dj)) {
						currentOwner[ci] = dj;
					}
				}
			}
		}
	}

	// --- Step 4: Priority 2 — Turn-based war-score bidding (D'Hondt proportional turns)
	const bidsWon = new Map();
	for (const v of victorIds) bidsWon.set(v, 0);
	const passed = new Set();

	while (passed.size < victorIds.length) {
		// Select active victor with highest D'Hondt quotient: warScore / (1 + bidsWon)
		let turnVictor = 0;
		let bestQuotient = -1;
		for (const v of victorIds) {
			if (passed.has(v)) continue;
			const q = (warScore.get(v) || 1) / (1 + (bidsWon.get(v) || 0));
			if (q > bestQuotient || (q === bestQuotient && v < turnVictor)) {
				bestQuotient = q;
				turnVictor = v;
			}
		}
		if (!turnVictor) break;

		let bestCandidate = null;
		let bestBidScore = -Infinity;

		for (const loser of loserIds) {
			const f = fate.get(loser);
			if (!f || f.kind === "annex") continue;
			const regionCount = f.regions.length;
			const maxPuppetRegions =
				peaceStyle === "puppets"
					? regionCount <= 1
						? 0
						: regionCount <= 3
							? 1
							: 2
					: regionCount <= 1
						? 0
						: Math.min(4, Math.max(2, Math.floor(regionCount * 0.42)));
			const puppetMaxShare = peaceStyle === "puppets" ? 0.45 : 0.52;
			if (f.kind === "puppet" && f.cededRegions >= maxPuppetRegions) continue;

			for (const reg of f.regions) {
				if (reg.claimedBy) continue;
				const matchesClaim = regionMatchesClaim(reg.name, turnVictor, loser);
				const hasPairClaim = claimsByPair.has(`${turnVictor}:${loser}`);

				if (f.kind === "puppet") {
					if (reg.isCapital) continue;
					if (
						f.cededRegions > 0 &&
						f.cededCells + reg.cells.length > f.total * puppetMaxShare
					) {
						continue;
					}
					if (reg.cells.length > f.total * puppetMaxShare) continue;
					if (!keepsPuppetHeartlandContiguous(f.regions, reg.index)) continue;
				} else if (f.kind === "cede") {
					const winnerOccFrac =
						reg.totalWinnerOcc / Math.max(1, reg.cells.length);
					let minOcc = peaceStyle === "conquest" ? 0.4 : 0.5;
					if (matchesClaim) minOcc = Math.min(minOcc, 0.35);
					if (winnerOccFrac < minOcc) continue;
					// Keep the surviving state's capital unless winners overwhelmingly hold territory
					if (
						reg.isCapital &&
						f.regions.filter((r) => !r.claimedBy).length > 1 &&
						(peaceStyle === "puppets" || f.occupiedFrac < 0.7)
					) {
						continue;
					}
					if (
						f.cededCells > 0 &&
						f.cededCells + reg.cells.length > f.budget * 1.15
					) {
						continue;
					}
					if (
						f.cededCells === 0 &&
						reg.cells.length > Math.max(f.budget * 1.25, f.total * 0.45)
					) {
						continue;
					}
				}

				const contig = checkContiguity(reg.cells, loser, turnVictor);
				if (!contig.land && !contig.coastal) continue;

				const occShare =
					(reg.occByWinner.get(turnVictor) || 0) /
					Math.max(1, reg.cells.length);
				const djShare =
					(reg.deJureByWinner.get(turnVictor) || 0) /
					Math.max(1, reg.cells.length);

				if (f.kind === "cede" && occShare <= 0 && !contig.land) continue;
				if (
					f.kind === "puppet" &&
					!contig.land &&
					djShare <= 0 &&
					occShare <= 0
				) {
					continue;
				}

				// Compute perimeter compactness & natural river/mountain border quality
				const metrics = evaluateRegionGeometry(
					reg.cells,
					turnVictor,
					loser,
					currentOwner,
					land,
					riverMask,
					mountainMask,
					w,
					h,
				);
				const deltaPerimeter =
					metrics.outerEdges - 2 * metrics.sharedEdgesWithVictor;
				const compactness =
					-3.0 * (deltaPerimeter / Math.max(1, reg.cells.length)) +
					2.0 *
						(metrics.sharedEdgesWithVictor / Math.max(1, metrics.outerEdges));

				const bidScore =
					occShare * 4.5 +
					djShare * 6.0 +
					(matchesClaim ? 18.0 : 0.0) +
					(hasPairClaim ? 2.2 : 0.0) +
					metrics.naturalLoserBorderFrac * 2.5 -
					(occShare < 0.25 ? metrics.crossedBarrierFrac * 1.2 : 0) +
					compactness +
					(contig.land ? 1.2 : 0.0);

				if (
					bidScore > bestBidScore ||
					(bidScore === bestBidScore &&
						bestCandidate &&
						(loser < bestCandidate.loser ||
							(loser === bestCandidate.loser &&
								reg.index < bestCandidate.reg.index)))
				) {
					bestBidScore = bidScore;
					bestCandidate = { loser, f, reg };
				}
			}
		}

		if (!bestCandidate) {
			passed.add(turnVictor);
			continue;
		}

		const { f, reg } = bestCandidate;
		reg.claimedBy = turnVictor;
		f.cededRegions++;
		f.cededCells += reg.cells.length;
		for (const ci of reg.cells) currentOwner[ci] = turnVictor;
		bidsWon.set(turnVictor, (bidsWon.get(turnVictor) || 0) + 1);
		coastalCache.delete(turnVictor);
	}

	// --- Step 4b: Partial border-strip fallback for non-capitulated `cede` losers
	// whose occupied front didn't cover 50% of any single partitioned region.
	const distFromWinners = distanceFromGeodesic(
		w,
		h,
		len,
		land,
		cosLatAtY,
		riverMask,
		mountainMask,
		(i) => land[i] === 2 && isWinner(prewar[i]),
	);
	for (const loser of loserIds) {
		const f = fate.get(loser);
		if (!f || f.kind !== "cede" || f.cededCells > 0) continue;
		const occupiedCells = [];
		for (const ci of f.cells) {
			if (currentOwner[ci] === loser && isWinner(holderAt(ci))) {
				occupiedCells.push(ci);
			}
		}
		if (!occupiedCells.length) continue;
		occupiedCells.sort(
			(a, b) => distFromWinners[a] - distFromWinners[b] || a - b,
		);
		const cap = Math.min(occupiedCells.length, f.budget);
		for (let k = 0; k < cap; k++) {
			const ci = occupiedCells[k];
			const winner = holderAt(ci);
			currentOwner[ci] = winner;
			f.cededCells++;
		}
	}

	// --- Step 5: Liberation of wiped-out de jure nations held by surviving losers
	if (deJure) {
		const candidate = new Uint32Array(ID_SPACE);
		for (let i = 0; i < len; i++) {
			if (land[i] !== 2) continue;
			const dj = deJure[i];
			const own = currentOwner[i];
			if (
				dj > 0 &&
				dj !== own &&
				!present[dj] &&
				sideOf[dj] < 0 &&
				isLoser(own)
			) {
				candidate[dj]++;
			}
		}
		const freed = new Set();
		for (let id = 1; id < ID_SPACE; id++) {
			if (candidate[id] >= MIN_LIBERATED_CELLS && canLiberate(id)) {
				freed.add(id);
			}
		}
		if (freed.size) {
			for (let i = 0; i < len; i++) {
				if (land[i] !== 2) continue;
				const dj = deJure[i];
				if (freed.has(dj) && isLoser(currentOwner[i])) {
					currentOwner[i] = dj;
				}
			}
		}
	}

	// --- Step 6: Commit to `finalOwner` and run mandatory border-gore sanitizer
	for (let i = 0; i < len; i++) {
		if (land[i] === 2) finalOwner[i] = currentOwner[i];
	}
	sanitizeBorderGore(finalOwner, prewar, land, w, h, len, isWinner);

	// Reconcile all counts, ceded regions, restored cells, puppets, and liberated states
	// directly against post-sanitizer `finalOwner` vs `prewar`.
	const finalCounts = new Uint32Array(ID_SPACE);
	for (let i = 0; i < len; i++) {
		if (land[i] !== 0 && finalOwner[i] < ID_SPACE) {
			finalCounts[finalOwner[i]]++;
		}
	}

	const restoredCellMask = new Uint8Array(len);
	for (const loser of loserIds) {
		const f = fate.get(loser);
		if (!f) continue;
		for (const reg of f.regions) {
			if (reg.restoredBy > 0) {
				for (const ci of reg.cells) restoredCellMask[ci] = 1;
			}
		}
	}

	const actualCededCount = new Map(); // "winner|loser" -> cells
	const actualRestored = new Map(); // winner -> cells
	for (let i = 0; i < len; i++) {
		if (land[i] !== 2) continue;
		const pre = prewar[i];
		const now = finalOwner[i];
		if (now === pre || !isLoser(pre) || !isWinner(now)) continue;
		const dj = deJure ? deJure[i] : 0;
		if (dj === now || restoredCellMask[i]) {
			actualRestored.set(now, (actualRestored.get(now) || 0) + 1);
		} else {
			const key = `${now}|${pre}`;
			actualCededCount.set(key, (actualCededCount.get(key) || 0) + 1);
		}
	}

	const actualCededRegionsByPair = new Map(); // "winner|loser" -> string[]
	for (const loser of loserIds) {
		const f = fate.get(loser);
		if (!f || f.kind === "annex") continue;
		for (const reg of f.regions) {
			if (!reg.claimedBy || reg.restoredBy || !reg.name) continue;
			let kept = 0;
			for (const ci of reg.cells) {
				if (finalOwner[ci] === reg.claimedBy) kept++;
			}
			if (kept > 0) {
				const key = `${reg.claimedBy}|${loser}`;
				if ((actualCededCount.get(key) || 0) > 0) {
					let list = actualCededRegionsByPair.get(key);
					if (!list) {
						list = [];
						actualCededRegionsByPair.set(key, list);
					}
					if (!list.includes(reg.name)) list.push(reg.name);
				}
			}
		}
	}

	if (deJure) {
		const libCounts = new Map();
		for (let i = 0; i < len; i++) {
			if (land[i] !== 2) continue;
			const id = finalOwner[i];
			if (id > 0 && !present[id] && sideOf[id] < 0) {
				libCounts.set(id, (libCounts.get(id) || 0) + 1);
			}
		}
		for (const [id, cells] of libCounts) {
			result.liberated.push(id);
			clauses.push({ type: "liberate", id, cells });
		}
	}

	for (const loser of loserIds) {
		const f = fate.get(loser);
		if (!f) continue;
		if (f.kind === "annex" || finalCounts[loser] === 0) {
			// Find primary annexer if sanitizer absorbed a tiny remnant
			let winner = f.lead;
			if (finalCounts[loser] === 0 && f.kind !== "annex") {
				let bestGain = -1;
				for (const [key, cnt] of actualCededCount) {
					const [wId, lId] = key.split("|").map(Number);
					if (lId === loser && cnt > bestGain) {
						bestGain = cnt;
						winner = wId;
					}
				}
			}
			clauses.push({ type: "annex", loser, winner });
			continue;
		}
		if (f.kind === "puppet") {
			const overlord = pickPuppetOverlord(
				loser,
				f,
				victorIds,
				warScore,
				lostTo,
				checkContiguity,
			);
			result.puppets.push([loser, overlord]);
			clauses.push({ type: "puppet", loser, overlord });
		}
		for (const [key, cells] of actualCededCount) {
			const [winner, l] = key.split("|").map(Number);
			if (l === loser && cells > 0) {
				const rNames = actualCededRegionsByPair.get(key);
				const clause = { type: "cede", loser, winner, cells };
				if (rNames?.length) clause.regionNames = rNames;
				clauses.push(clause);
			}
		}
	}
	for (const [winner, cells] of actualRestored) {
		if (cells > 0) clauses.push({ type: "restore", winner, cells });
	}

	const independentLoser = (id) =>
		fate.get(id)?.kind === "cede" && finalCounts[id] > 0;
	drawDemilitarizedZones(result, input, prewar, sideOf, (a, b) => {
		return (
			(isWinner(a) && independentLoser(b)) ||
			(isWinner(b) && independentLoser(a))
		);
	});
	return finish(result, ctrl, land, len);
}

function finish(result, ctrl, land, len) {
	for (let i = 0; i < len; i++) {
		if (land[i] === 2 && result.finalOwner[i] !== ctrl[i]) {
			result.changed = true;
			return result;
		}
	}
	if (
		result.puppets.length > 0 ||
		result.liberated.length > 0 ||
		result.clauses.some((c) => c.type === "dmz")
	) {
		result.changed = true;
	}
	return result;
}

function getNumericFromMapOrRecord(src, key) {
	if (!src) return 0;
	if (src instanceof Map) return Number(src.get(key)) || 0;
	return Number(src[key]) || 0;
}

function lookupRegionName(regionNames, rid) {
	if (!regionNames || rid < 0) return null;
	const raw =
		regionNames instanceof Map ? regionNames.get(rid) : regionNames[rid];
	return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function latLngToCell(lat, lng, w, h, resLat, resLng) {
	if (!Number.isFinite(lat) || !Number.isFinite(lng)) return -1;
	const x = Math.max(0, Math.min(w - 1, Math.floor((lng + 180) / resLng)));
	const y = Math.max(0, Math.min(h - 1, Math.floor((lat + 90) / resLat)));
	return y * w + x;
}

function strongestWinner(combatants, isWinner, popOf) {
	let best = 0;
	let bestPop = -1;
	for (const c of combatants) {
		if (!c?.id || !isWinner(c.id)) continue;
		const pop = popOf(c.id) || 0;
		if (pop > bestPop) {
			bestPop = pop;
			best = c.id;
		}
	}
	return best;
}

function pickPuppetOverlord(
	loser,
	fateEntry,
	victorIds,
	warScore,
	lostTo,
	checkContiguity,
) {
	const occMap = lostTo.get(loser) || new Map();
	let best = 0;
	let bestScore = -1;
	for (const v of victorIds) {
		const occ = occMap.get(v) || 0;
		const contig = checkContiguity(fateEntry.cells, loser, v);
		if (occ === 0 && !contig.land && !contig.coastal) continue;
		const sc =
			(warScore.get(v) || 0) +
			occ * 1.5 +
			(contig.land ? 120 : contig.coastal ? 40 : 0);
		if (sc > bestScore || (sc === bestScore && v < best)) {
			bestScore = sc;
			best = v;
		}
	}
	return best || fateEntry.lead || victorIds[0] || 0;
}

/**
 * Verify that removing `candidateIdx` from `regions` does not split the puppet's
 * mainland heartland (all unceded regions currently in the same region-component as
 * the capital region remain connected to the capital region).
 */
function keepsPuppetHeartlandContiguous(regions, candidateIdx) {
	const cap = regions.find((r) => r.isCapital);
	if (!cap) return true;
	if (cap.index === candidateIdx) return false;

	// Connected component of unceded regions reachable from `cap` BEFORE removing candidate
	const reachableBefore = new Set();
	const qBefore = [cap.index];
	reachableBefore.add(cap.index);
	for (let h = 0; h < qBefore.length; h++) {
		const r = regions[qBefore[h]];
		for (const nb of r.adj) {
			if (!regions[nb].claimedBy && !reachableBefore.has(nb)) {
				reachableBefore.add(nb);
				qBefore.push(nb);
			}
		}
	}
	if (!reachableBefore.has(candidateIdx)) return true;

	// Connected component reachable from `cap` AFTER removing candidate
	const expectedAfter = reachableBefore.size - 1;
	if (expectedAfter <= 1) return true;
	const reachableAfter = new Set([cap.index]);
	const qAfter = [cap.index];
	for (let h = 0; h < qAfter.length; h++) {
		const r = regions[qAfter[h]];
		for (const nb of r.adj) {
			if (
				nb !== candidateIdx &&
				!regions[nb].claimedBy &&
				!reachableAfter.has(nb)
			) {
				reachableAfter.add(nb);
				qAfter.push(nb);
			}
		}
	}
	return reachableAfter.size === expectedAfter;
}

function evaluateRegionGeometry(
	cells,
	victorId,
	loserId,
	currentOwner,
	land,
	riverMask,
	mountainMask,
	w,
	h,
) {
	const nb4 = new Int32Array(4);
	let outerEdges = 0;
	let sharedEdgesWithVictor = 0;
	let loserBorderEdges = 0;
	let naturalLoserBorderEdges = 0;
	let crossedBarrierEdges = 0;

	for (let idx = 0; idx < cells.length; idx++) {
		const c = cells[idx];
		const cOwner = currentOwner[c];
		const isBarrierCell =
			Boolean(riverMask?.[c]) || (mountainMask ? mountainMask[c] > 0 : false);
		const count = neighbours4(c, w, h, nb4);
		// Map-boundary edges contribute to outer perimeter
		outerEdges += 4 - count;
		for (let k = 0; k < count; k++) {
			const n = nb4[k];
			if (land[n] === 0) {
				outerEdges++;
				continue;
			}
			const nOwner = currentOwner[n];
			if (nOwner === cOwner) continue;
			outerEdges++;
			const nBarrier =
				Boolean(riverMask?.[n]) || (mountainMask ? mountainMask[n] > 0 : false);
			const edgeOnBarrier = isBarrierCell || nBarrier;
			if (nOwner === victorId) {
				sharedEdgesWithVictor++;
				if (edgeOnBarrier) crossedBarrierEdges++;
			} else if (nOwner === loserId) {
				loserBorderEdges++;
				if (edgeOnBarrier) naturalLoserBorderEdges++;
			}
		}
	}

	return {
		outerEdges,
		sharedEdgesWithVictor,
		naturalLoserBorderFrac:
			loserBorderEdges > 0 ? naturalLoserBorderEdges / loserBorderEdges : 0,
		crossedBarrierFrac:
			sharedEdgesWithVictor > 0
				? crossedBarrierEdges / sharedEdgesWithVictor
				: 0,
	};
}

/**
 * Partition a defeated country's warzone cells into coherent regions:
 * Tier 1: Whole admin-1 regions from `regionOfCell`
 * Tier 2: Voronoi city basins weighted by geodesic + river/mountain barriers
 * Tier 3: Deterministic k = clamp(round(N/180), 2, 8) farthest-point geodesic+barrier basins
 */
function partitionCountryRegions(loser, cells, ctx) {
	const n = cells.length;
	if (n === 0) return [];
	const {
		w,
		h,
		resLat,
		resLng,
		cosLatAtY,
		land,
		deJure,
		holderAt,
		isWinner,
		regionOfCell,
		regionNames,
		riverMask,
		mountainMask,
		cities,
		scratchLocal,
	} = ctx;

	for (let k = 0; k < n; k++) scratchLocal[cells[k]] = k;

	const cellBucket = new Int32Array(n).fill(-1);
	/** @type {Array<string|null>} */
	const bucketNames = [];
	let usedTier1 = false;

	// --- Tier 1: Admin-1 regions ---
	if (regionOfCell) {
		const rawGroups = new Map(); // rid -> local indices
		const unmapped = [];
		for (let k = 0; k < n; k++) {
			const rid = regionOfCell[cells[k]] | 0;
			if (rid >= 0) {
				let g = rawGroups.get(rid);
				if (!g) {
					g = [];
					rawGroups.set(rid, g);
				}
				g.push(k);
			} else {
				unmapped.push(k);
			}
		}
		if (rawGroups.size >= 1) {
			// Assign each valid rid a bucket index
			const ridList = [...rawGroups.keys()].sort((a, b) => a - b);
			const ridToBucket = new Map();
			for (let b = 0; b < ridList.length; b++) {
				const rid = ridList[b];
				ridToBucket.set(rid, b);
				bucketNames.push(lookupRegionName(regionNames, rid));
				for (const lk of rawGroups.get(rid)) cellBucket[lk] = b;
			}
			// Fill any -1 coastal/border cells from adjacent mapped admin-1 cells
			if (unmapped.length > 0) {
				const seeds = [];
				for (let k = 0; k < n; k++) {
					if (cellBucket[k] >= 0)
						seeds.push({ localIdx: k, label: cellBucket[k] });
				}
				runLocalDijkstraPartition(
					cells,
					scratchLocal,
					seeds,
					cellBucket,
					w,
					h,
					cosLatAtY,
					riverMask,
					mountainMask,
				);
			}
			// Merge tiny < 4-cell boundary slivers into an adjacent larger admin-1 bucket
			const counts = new Int32Array(ridList.length);
			for (let k = 0; k < n; k++)
				if (cellBucket[k] >= 0) counts[cellBucket[k]]++;
			const nb4 = new Int32Array(4);
			for (let k = 0; k < n; k++) {
				const b = cellBucket[k];
				if (b < 0 || counts[b] >= 4) continue;
				const ci = cells[k];
				const cnt = neighbours4(ci, w, h, nb4);
				let bestNb = -1;
				let bestSize = 3;
				for (let j = 0; j < cnt; j++) {
					const nl = scratchLocal[nb4[j]];
					if (nl < 0) continue;
					const nbB = cellBucket[nl];
					if (nbB >= 0 && nbB !== b && counts[nbB] > bestSize) {
						bestSize = counts[nbB];
						bestNb = nbB;
					}
				}
				if (bestNb >= 0) cellBucket[k] = bestNb;
			}
			const activeBuckets = new Set(cellBucket);
			activeBuckets.delete(-1);
			if (activeBuckets.size >= 2) usedTier1 = true;
		}
	}

	// Collect cities inside this country for Tier 2 and capital identification
	const countryCities = [];
	if (cities) {
		for (const city of cities) {
			if (!city) continue;
			const ci = latLngToCell(city.lat, city.lng, w, h, resLat, resLng);
			if (ci < 0 || ci >= land.length) continue;
			let lk = scratchLocal[ci];
			if (lk < 0 && (city.ownerId === loser || city.countryId === loser)) {
				lk = findNearestLocalCell(ci, cells, w, cosLatAtY, 9);
			}
			if (lk >= 0) {
				countryCities.push({
					localIdx: lk,
					cell: cells[lk],
					pop: city.pop || 0,
					isCapital: Boolean(city.isCapital),
					name: city.name || null,
				});
			}
		}
		countryCities.sort(
			(a, b) =>
				Number(b.isCapital) - Number(a.isCapital) ||
				b.pop - a.pop ||
				a.cell - b.cell,
		);
	}

	// --- Tier 2: Voronoi city-basin fallback ---
	if (!usedTier1) {
		cellBucket.fill(-1);
		bucketNames.length = 0;

		const citySeeds = [];
		for (const c of countryCities) {
			const cx = c.cell % w;
			const cy = (c.cell - cx) / w;
			const tooClose = citySeeds.some((s) => {
				const sx = cells[s.localIdx] % w;
				const sy = (cells[s.localIdx] - sx) / w;
				const dx = (cx - sx) * cosLatAtY[cy];
				const dy = cy - sy;
				return dx * dx + dy * dy < 4.0;
			});
			if (!tooClose) citySeeds.push(c);
		}

		if (citySeeds.length >= 2) {
			const seeds = citySeeds.map((c, idx) => {
				bucketNames.push(null);
				return { localIdx: c.localIdx, label: idx };
			});
			runLocalDijkstraPartition(
				cells,
				scratchLocal,
				seeds,
				cellBucket,
				w,
				h,
				cosLatAtY,
				riverMask,
				mountainMask,
			);
		} else {
			// --- Tier 3: Deterministic farthest-point geodesic + barrier basins ---
			const kCount = n < 2 ? 1 : Math.max(2, Math.min(8, Math.round(n / 180)));
			const seeds = pickFarthestPointSeeds(cells, kCount, w, cosLatAtY);
			for (let s = 0; s < seeds.length; s++) bucketNames.push(null);
			runLocalDijkstraPartition(
				cells,
				scratchLocal,
				seeds.map((localIdx, label) => ({ localIdx, label })),
				cellBucket,
				w,
				h,
				cosLatAtY,
				riverMask,
				mountainMask,
			);
		}
	}

	// Compact non-empty buckets into clean 0..R-1 region objects
	const bucketToRegionIdx = new Map();
	/** @type {Array<{index:number, id:number, name:string|null, cells:number[], area:number, adj:Set<number>, occByWinner:Map<number,number>, totalWinnerOcc:number, deJureByWinner:Map<number,number>, isCapital:boolean, claimedBy:number, restoredBy:number}>} */
	const regions = [];
	for (let k = 0; k < n; k++) {
		const b = cellBucket[k];
		let rIdx = bucketToRegionIdx.get(b);
		if (rIdx === undefined) {
			rIdx = regions.length;
			bucketToRegionIdx.set(b, rIdx);
			regions.push({
				index: rIdx,
				id: rIdx,
				name: b >= 0 ? bucketNames[b] || null : null,
				cells: [],
				area: 0,
				adj: new Set(),
				occByWinner: new Map(),
				totalWinnerOcc: 0,
				deJureByWinner: new Map(),
				isCapital: false,
				claimedBy: 0,
				restoredBy: 0,
			});
		}
		const reg = regions[rIdx];
		const ci = cells[k];
		reg.cells.push(ci);
		const y = Math.floor(ci / w);
		reg.area += cosLatAtY[y];
		const holder = holderAt(ci);
		if (isWinner(holder)) {
			reg.totalWinnerOcc++;
			reg.occByWinner.set(holder, (reg.occByWinner.get(holder) || 0) + 1);
		}
		if (deJure) {
			const dj = deJure[ci];
			if (dj > 0 && isWinner(dj)) {
				reg.deJureByWinner.set(dj, (reg.deJureByWinner.get(dj) || 0) + 1);
			}
		}
	}

	// Build region adjacency graph
	const nb4 = new Int32Array(4);
	for (let k = 0; k < n; k++) {
		const rA = bucketToRegionIdx.get(cellBucket[k]);
		const ci = cells[k];
		const cnt = neighbours4(ci, w, h, nb4);
		for (let j = 0; j < cnt; j++) {
			const nl = scratchLocal[nb4[j]];
			if (nl < 0) continue;
			const rB = bucketToRegionIdx.get(cellBucket[nl]);
			if (rB !== undefined && rB !== rA) {
				regions[rA].adj.add(rB);
			}
		}
	}

	// Identify capital region (capital city if known, else geographic interior centroid)
	let capLocalIdx = -1;
	if (countryCities.length > 0) {
		capLocalIdx = countryCities[0].localIdx;
	} else {
		let sumX = 0;
		let sumY = 0;
		for (let k = 0; k < n; k++) {
			const ci = cells[k];
			sumX += ci % w;
			sumY += Math.floor(ci / w);
		}
		const mx = sumX / n;
		const my = sumY / n;
		let bestD = Infinity;
		for (let k = 0; k < n; k++) {
			const ci = cells[k];
			const x = ci % w;
			const y = Math.floor(ci / w);
			const dx = (x - mx) * cosLatAtY[y];
			const dy = y - my;
			const d = dx * dx + dy * dy;
			if (d < bestD) {
				bestD = d;
				capLocalIdx = k;
			}
		}
	}
	if (capLocalIdx >= 0) {
		const capRegion = bucketToRegionIdx.get(cellBucket[capLocalIdx]);
		if (capRegion !== undefined && regions[capRegion]) {
			regions[capRegion].isCapital = true;
		}
	}

	for (let k = 0; k < n; k++) scratchLocal[cells[k]] = -1;
	return regions;
}

function findNearestLocalCell(targetCell, cells, w, cosLatAtY, maxDistSq) {
	const tx = targetCell % w;
	const ty = Math.floor(targetCell / w);
	let bestK = -1;
	let bestD = maxDistSq;
	for (let k = 0; k < cells.length; k++) {
		const ci = cells[k];
		const x = ci % w;
		const y = Math.floor(ci / w);
		const dx = (x - tx) * cosLatAtY[y];
		const dy = y - ty;
		const d = dx * dx + dy * dy;
		if (d < bestD) {
			bestD = d;
			bestK = k;
		}
	}
	return bestK;
}

function pickFarthestPointSeeds(cells, kCount, w, cosLatAtY) {
	const n = cells.length;
	if (n === 0 || kCount <= 0) return [];
	if (n <= kCount) return cells.map((_, i) => i);

	const stride = Math.max(1, Math.floor(n / 4096));
	const candidates = [];
	let sumX = 0;
	let sumY = 0;
	for (let k = 0; k < n; k += stride) {
		const ci = cells[k];
		const x = ci % w;
		const y = Math.floor(ci / w);
		sumX += x;
		sumY += y;
		candidates.push({ localIdx: k, x, y, cLat: cosLatAtY[y] });
	}
	const mx = sumX / candidates.length;
	const my = sumY / candidates.length;

	// Seed 0: farthest candidate from country centroid (avoids row-major bias)
	let first = 0;
	let firstD = -1;
	for (let i = 0; i < candidates.length; i++) {
		const c = candidates[i];
		const dx = (c.x - mx) * c.cLat;
		const dy = c.y - my;
		const d = dx * dx + dy * dy;
		if (d > firstD) {
			firstD = d;
			first = i;
		}
	}

	const chosen = [candidates[first]];
	const minDist = new Float64Array(candidates.length).fill(Infinity);
	for (let s = 1; s < kCount; s++) {
		const prev = chosen[chosen.length - 1];
		let bestIdx = -1;
		let bestD = -1;
		for (let i = 0; i < candidates.length; i++) {
			const c = candidates[i];
			const dx = (c.x - prev.x) * (0.5 * (c.cLat + prev.cLat));
			const dy = c.y - prev.y;
			const d = dx * dx + dy * dy;
			if (d < minDist[i]) minDist[i] = d;
			if (minDist[i] > bestD) {
				bestD = minDist[i];
				bestIdx = i;
			}
		}
		if (bestIdx < 0 || bestD <= 0) break;
		chosen.push(candidates[bestIdx]);
	}
	return chosen.map((c) => c.localIdx);
}

/**
 * Multi-source 8-neighbour geodesic + barrier-weighted Dijkstra partition inside `cells`.
 */
function runLocalDijkstraPartition(
	cells,
	scratchLocal,
	seeds,
	outBucket,
	w,
	h,
	cosLatAtY,
	riverMask,
	mountainMask,
) {
	const n = cells.length;
	const dist = new Float64Array(n).fill(Infinity);
	const heapCost = [];
	const heapNode = [];

	const push = (cost, node) => {
		let idx = heapNode.length;
		heapCost.push(cost);
		heapNode.push(node);
		while (idx > 0) {
			const p = (idx - 1) >> 1;
			if (heapCost[p] <= cost) break;
			heapCost[idx] = heapCost[p];
			heapNode[idx] = heapNode[p];
			idx = p;
		}
		heapCost[idx] = cost;
		heapNode[idx] = node;
	};
	const pop = () => {
		const topCost = heapCost[0];
		const topNode = heapNode[0];
		const lastCost = heapCost.pop();
		const lastNode = heapNode.pop();
		if (heapNode.length > 0) {
			let idx = 0;
			const len = heapNode.length;
			while (true) {
				const l = (idx << 1) + 1;
				if (l >= len) break;
				let c = l;
				if (l + 1 < len && heapCost[l + 1] < heapCost[l]) c = l + 1;
				if (heapCost[c] >= lastCost) break;
				heapCost[idx] = heapCost[c];
				heapNode[idx] = heapNode[c];
				idx = c;
			}
			heapCost[idx] = lastCost;
			heapNode[idx] = lastNode;
		}
		return [topCost, topNode];
	};

	for (const s of seeds) {
		if (s.localIdx >= 0 && s.localIdx < n) {
			dist[s.localIdx] = 0;
			outBucket[s.localIdx] = s.label;
			push(0, s.localIdx);
		}
	}

	const DIRS = [
		[-1, 0],
		[1, 0],
		[0, -1],
		[0, 1],
		[-1, -1],
		[1, -1],
		[-1, 1],
		[1, 1],
	];

	while (heapNode.length > 0) {
		const [uCost, u] = pop();
		if (uCost > dist[u]) continue;
		const uCell = cells[u];
		const ux = uCell % w;
		const uy = (uCell - ux) / w;
		const uCos = cosLatAtY[uy];
		const uLabel = outBucket[u];

		for (let d = 0; d < 8; d++) {
			const nx = ux + DIRS[d][0];
			const ny = uy + DIRS[d][1];
			if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
			const nCell = ny * w + nx;
			const nl = scratchLocal[nCell];
			if (nl < 0) continue;

			const dx = DIRS[d][0] !== 0 ? 0.5 * (uCos + cosLatAtY[ny]) : 0;
			const dy = DIRS[d][1] !== 0 ? 1.0 : 0;
			let step = dx > 0 && dy > 0 ? Math.hypot(dx, dy) : dx + dy;
			if (riverMask?.[nCell]) step += RIVER_BARRIER_COST;
			if (mountainMask && mountainMask[nCell] > 0) {
				const mv = mountainMask[nCell] > 1 ? 1 : mountainMask[nCell];
				step += MOUNTAIN_BARRIER_COST * mv;
			}
			const nCost = uCost + step;
			if (
				nCost < dist[nl] - 1e-9 ||
				(Math.abs(nCost - dist[nl]) <= 1e-9 && uLabel < outBucket[nl])
			) {
				dist[nl] = nCost;
				outBucket[nl] = uLabel;
				push(nCost, nl);
			}
		}
	}

	// Assign any disconnected islands inside `cells` to nearest geodesic seed
	for (let k = 0; k < n; k++) {
		if (outBucket[k] >= 0) continue;
		const ci = cells[k];
		const x = ci % w;
		const y = Math.floor(ci / w);
		const cy = cosLatAtY[y];
		let bestLabel = seeds[0]?.label ?? 0;
		let bestD = Infinity;
		for (const s of seeds) {
			const sci = cells[s.localIdx];
			const sx = sci % w;
			const sy = Math.floor(sci / w);
			const dx = (x - sx) * (0.5 * (cy + cosLatAtY[sy]));
			const dy = y - sy;
			const d = dx * dx + dy * dy;
			if (d < bestD || (d === bestD && s.label < bestLabel)) {
				bestD = d;
				bestLabel = s.label;
			}
		}
		outBucket[k] = bestLabel;
	}
}

/**
 * Multi-source geodesic + barrier Dijkstra across all land cells.
 */
function distanceFromGeodesic(
	w,
	h,
	len,
	land,
	cosLatAtY,
	riverMask,
	mountainMask,
	isSource,
) {
	const dist = new Float64Array(len).fill(Infinity);
	const heapCost = [];
	const heapNode = [];

	const push = (cost, node) => {
		let idx = heapNode.length;
		heapCost.push(cost);
		heapNode.push(node);
		while (idx > 0) {
			const p = (idx - 1) >> 1;
			if (heapCost[p] <= cost) break;
			heapCost[idx] = heapCost[p];
			heapNode[idx] = heapNode[p];
			idx = p;
		}
		heapCost[idx] = cost;
		heapNode[idx] = node;
	};
	const pop = () => {
		const topCost = heapCost[0];
		const topNode = heapNode[0];
		const lastCost = heapCost.pop();
		const lastNode = heapNode.pop();
		if (heapNode.length > 0) {
			let idx = 0;
			const size = heapNode.length;
			while (true) {
				const l = (idx << 1) + 1;
				if (l >= size) break;
				let c = l;
				if (l + 1 < size && heapCost[l + 1] < heapCost[l]) c = l + 1;
				if (heapCost[c] >= lastCost) break;
				heapCost[idx] = heapCost[c];
				heapNode[idx] = heapNode[c];
				idx = c;
			}
			heapCost[idx] = lastCost;
			heapNode[idx] = lastNode;
		}
		return [topCost, topNode];
	};

	for (let i = 0; i < len; i++) {
		if (isSource(i)) {
			dist[i] = 0;
			push(0, i);
		}
	}

	const DIRS = [
		[-1, 0],
		[1, 0],
		[0, -1],
		[0, 1],
		[-1, -1],
		[1, -1],
		[-1, 1],
		[1, 1],
	];

	while (heapNode.length > 0) {
		const [uCost, u] = pop();
		if (uCost > dist[u]) continue;
		const ux = u % w;
		const uy = (u - ux) / w;
		const uCos = cosLatAtY[uy];
		for (let d = 0; d < 8; d++) {
			const nx = ux + DIRS[d][0];
			const ny = uy + DIRS[d][1];
			if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
			const nCell = ny * w + nx;
			if (land[nCell] === 0) continue;
			const dx = DIRS[d][0] !== 0 ? 0.5 * (uCos + cosLatAtY[ny]) : 0;
			const dy = DIRS[d][1] !== 0 ? 1.0 : 0;
			let step = dx > 0 && dy > 0 ? Math.hypot(dx, dy) : dx + dy;
			if (riverMask?.[nCell]) step += RIVER_BARRIER_COST;
			if (mountainMask && mountainMask[nCell] > 0) {
				const mv = mountainMask[nCell] > 1 ? 1 : mountainMask[nCell];
				step += MOUNTAIN_BARRIER_COST * mv;
			}
			const nCost = uCost + step;
			if (nCost < dist[nCell] - 1e-9) {
				dist[nCell] = nCost;
				push(nCost, nCell);
			}
		}
	}
	return dist;
}

/**
 * Mandatory post-settlement border-gore sanitizer for both victory and negotiated peace:
 * 1) Absorbs disconnected warzone fragments (< MIN_FRAGMENT_CELLS) that were NOT already
 *    pre-war exclaves/islands into their majority surrounding neighbor.
 * 2) Absorbs enclosed single-faction holes (not touching water or matching pre-war exclaves)
 *    into the enclosing faction.
 */
function sanitizeBorderGore(finalOwner, prewar, land, w, h, len, isWinner) {
	// Precompute prewar connected components to distinguish true prewar exclaves/islands
	const preCompOf = new Int32Array(len).fill(-1);
	const queue = new Int32Array(len);
	const nb4 = new Int32Array(4);
	const preCompSizes = [];
	const preCompOwner = [];

	for (let i = 0; i < len; i++) {
		if (land[i] === 0 || prewar[i] === 0 || preCompOf[i] >= 0) continue;
		const own = prewar[i];
		const cid = preCompSizes.length;
		let head = 0;
		let tail = 0;
		preCompOf[i] = cid;
		queue[tail++] = i;
		while (head < tail) {
			const u = queue[head++];
			const count = neighbours4(u, w, h, nb4);
			for (let k = 0; k < count; k++) {
				const n = nb4[k];
				if (land[n] !== 0 && preCompOf[n] < 0 && prewar[n] === own) {
					preCompOf[n] = cid;
					queue[tail++] = n;
				}
			}
		}
		preCompSizes.push(tail);
		preCompOwner.push(own);
	}

	const isPrewarExclaveOrHomeland = (compCells, owner) => {
		let matched = 0;
		/** @type {Map<number, number>} */
		const pwCounts = new Map();
		for (let k = 0; k < compCells.length; k++) {
			const idx = compCells[k];
			if (prewar[idx] === owner) {
				matched++;
				const pwId = preCompOf[idx];
				if (pwId >= 0) pwCounts.set(pwId, (pwCounts.get(pwId) || 0) + 1);
			}
		}
		if (matched === 0) return false;
		let maxPwId = -1;
		let maxPwMatch = 0;
		for (const [pwId, cnt] of pwCounts) {
			if (cnt > maxPwMatch) {
				maxPwMatch = cnt;
				maxPwId = pwId;
			}
		}
		if (maxPwId < 0) return false;
		const pwSize = preCompSizes[maxPwId];
		// Preserved if it is a pre-war exclave/island OR contains >= 50% of its pre-war homeland
		return (
			preCompOwner[maxPwId] === owner &&
			(maxPwMatch >= pwSize * 0.5 || pwSize < MIN_FRAGMENT_CELLS)
		);
	};

	const compOf = new Int32Array(len);
	for (let pass = 0; pass < 2; pass++) {
		compOf.fill(-1);
		let changedAny = false;
		/** @type {Array<{owner:number, cells:number[], touchesWarzone:boolean}>} */
		const components = [];

		for (let i = 0; i < len; i++) {
			if (land[i] === 0 || finalOwner[i] === 0 || compOf[i] >= 0) continue;
			const own = finalOwner[i];
			const cid = components.length;
			let head = 0;
			let tail = 0;
			let touchesWarzone = false;
			compOf[i] = cid;
			queue[tail++] = i;
			while (head < tail) {
				const u = queue[head++];
				if (land[u] === 2) touchesWarzone = true;
				const count = neighbours4(u, w, h, nb4);
				for (let k = 0; k < count; k++) {
					const n = nb4[k];
					if (land[n] !== 0 && compOf[n] < 0 && finalOwner[n] === own) {
						compOf[n] = cid;
						queue[tail++] = n;
					}
				}
			}
			const cells = new Array(tail);
			for (let k = 0; k < tail; k++) cells[k] = queue[k];
			components.push({ owner: own, cells, touchesWarzone });
		}

		for (const comp of components) {
			if (!comp.touchesWarzone) continue;
			if (isPrewarExclaveOrHomeland(comp.cells, comp.owner)) continue;

			const neighborCounts = new Map();
			let maxNeighborCompSize = 0;
			let touchesWater = false;
			for (let k = 0; k < comp.cells.length; k++) {
				const u = comp.cells[k];
				const count = neighbours4(u, w, h, nb4);
				for (let j = 0; j < count; j++) {
					const n = nb4[j];
					if (land[n] === 0) {
						touchesWater = true;
						continue;
					}
					const nOwn = finalOwner[n];
					if (nOwn > 0 && nOwn !== comp.owner) {
						neighborCounts.set(nOwn, (neighborCounts.get(nOwn) || 0) + 1);
						const nCid = compOf[n];
						if (
							nCid >= 0 &&
							components[nCid].cells.length > maxNeighborCompSize
						) {
							maxNeighborCompSize = components[nCid].cells.length;
						}
					}
				}
			}
			if (neighborCounts.size === 0) continue;

			// Case A: Small disconnected fragment (< MIN_FRAGMENT_CELLS)
			const isTinyFragment = comp.cells.length < MIN_FRAGMENT_CELLS;
			// Case B: Enclosed single-faction hole (small pocket surrounded by 1 larger foreign component, no ocean)
			const isEnclosedHole =
				!touchesWater &&
				neighborCounts.size === 1 &&
				comp.cells.length <= 200 &&
				comp.cells.length < maxNeighborCompSize * 0.25;

			if (!isTinyFragment && !isEnclosedHole) continue;

			let targetOwner = 0;
			let targetScore = -1;
			for (const [nOwn, edges] of neighborCounts) {
				if (
					edges > targetScore ||
					(edges === targetScore &&
						((isWinner(nOwn) && !isWinner(targetOwner)) ||
							(isWinner(nOwn) === isWinner(targetOwner) && nOwn < targetOwner)))
				) {
					targetScore = edges;
					targetOwner = nOwn;
				}
			}
			if (targetOwner > 0) {
				for (let k = 0; k < comp.cells.length; k++) {
					const u = comp.cells[k];
					if (land[u] === 2) finalOwner[u] = targetOwner;
				}
				changedAny = true;
			}
		}

		if (!changedAny) break;
	}
}

/** Writes the 4-neighbours of `i` into `out`; returns how many there are. */
function neighbours4(i, w, h, out) {
	const x = i % w;
	const y = (i - x) / w;
	let n = 0;
	if (x > 0) out[n++] = i - 1;
	if (x + 1 < w) out[n++] = i + 1;
	if (y > 0) out[n++] = i - w;
	if (y + 1 < h) out[n++] = i + w;
	return n;
}

/**
 * Marks a band of DMZ_WIDTH cells on the loser's side of every new border between
 * `a` and `b` where `qualifies(a, b)` and at least MIN_DMZ_GAIN cells changed hands.
 */
function drawDemilitarizedZones(result, input, prewar, sideOf, qualifies) {
	const { land, gridWidth: w, gridHeight: h } = input;
	const { finalOwner, dmz, clauses } = result;
	const len = dmz.length;
	const gain = new Map(); // "gainer|loser" -> cells
	for (let i = 0; i < len; i++) {
		if (land[i] !== 2) continue;
		const pre = prewar[i];
		const now = finalOwner[i];
		if (pre === now || sideOf[pre] < 0 || sideOf[now] < 0) continue;
		const key = `${now}|${pre}`;
		gain.set(key, (gain.get(key) || 0) + 1);
	}
	const pairs = new Set();
	for (const [key, cells] of gain) {
		if (cells < MIN_DMZ_GAIN) continue;
		const [gainer, loser] = key.split("|").map(Number);
		if (qualifies(gainer, loser)) pairs.add(`${gainer}|${loser}`);
	}
	if (!pairs.size) return;
	const depth = new Int8Array(len).fill(-1);
	const queue = new Int32Array(len);
	const pairOf = new Int32Array(len);
	const pairList = [...pairs];
	const nb = new Int32Array(4);
	let tail = 0;
	for (let i = 0; i < len; i++) {
		if (land[i] !== 2) continue;
		const own = finalOwner[i];
		const count = neighbours4(i, w, h, nb);
		for (let k = 0; k < count; k++) {
			const n = nb[k];
			if (finalOwner[n] === own) continue;
			const p = pairList.indexOf(`${finalOwner[n]}|${own}`);
			if (p >= 0) {
				depth[i] = 0;
				pairOf[i] = p;
				queue[tail++] = i;
				break;
			}
		}
	}
	let head = 0;
	while (head < tail) {
		const i = queue[head++];
		dmz[i] = 1;
		if (depth[i] + 1 >= DMZ_WIDTH) continue;
		const own = finalOwner[i];
		const count = neighbours4(i, w, h, nb);
		for (let k = 0; k < count; k++) {
			const n = nb[k];
			if (depth[n] >= 0 || land[n] !== 2) continue;
			if (finalOwner[n] !== own) continue;
			depth[n] = depth[i] + 1;
			pairOf[n] = pairOf[i];
			queue[tail++] = n;
		}
	}
	const cellsPerPair = new Uint32Array(pairList.length);
	for (let i = 0; i < len; i++) if (dmz[i]) cellsPerPair[pairOf[i]]++;
	pairList.forEach((key, p) => {
		const [a, b] = key.split("|").map(Number);
		if (cellsPerPair[p])
			clauses.push({ type: "dmz", a, b, cells: cellsPerPair[p] });
	});
}

/**
 * A new war starts: demilitarized land owned by any combatant is re-militarized.
 * Returns the DMZ treaties broken by two of its parties fighting on opposite sides.
 *
 * @param {Uint8Array|null} dmzMask
 * @param {Uint16Array} ctrl
 * @param {Array<{a:number, b:number}>} treaties
 * @param {(id:number) => number} sideOf current side of a country, -1 if neutral
 * @param {(a:number, b:number) => boolean} isHostile
 */
export function releaseDemilitarizedZones(
	dmzMask,
	ctrl,
	treaties,
	sideOf,
	isHostile,
) {
	const broken = [];
	const kept = [];
	for (const t of treaties || []) {
		const sa = sideOf(t.a);
		const sb = sideOf(t.b);
		if (sa >= 0 && sb >= 0 && sa !== sb && isHostile(sa, sb)) broken.push(t);
		else kept.push(t);
	}
	let cleared = 0;
	if (dmzMask) {
		for (let i = 0; i < dmzMask.length; i++) {
			if (dmzMask[i] && sideOf(ctrl[i]) >= 0) {
				dmzMask[i] = 0;
				cleared++;
			}
		}
	}
	return { broken, kept, cleared };
}

/** Plain-language clause lines for the newspaper and Chronicle. */
export function describeClauses(clauses, nameOf) {
	const lines = [];
	for (const c of clauses || []) {
		switch (c.type) {
			case "annex":
				lines.push(`${nameOf(c.loser)} is annexed by ${nameOf(c.winner)}`);
				break;
			case "puppet":
				lines.push(
					`${nameOf(c.loser)} becomes a puppet state of ${nameOf(c.overlord)}`,
				);
				break;
			case "cede": {
				const rNames = Array.isArray(c.regionNames)
					? c.regionNames.filter(Boolean)
					: [];
				if (rNames.length === 1) {
					lines.push(
						`${nameOf(c.loser)} cedes ${rNames[0]} to ${nameOf(c.winner)}`,
					);
				} else if (rNames.length === 2) {
					lines.push(
						`${nameOf(c.loser)} cedes ${rNames[0]} and ${rNames[1]} to ${nameOf(c.winner)}`,
					);
				} else if (rNames.length === 3) {
					lines.push(
						`${nameOf(c.loser)} cedes ${rNames[0]}, ${rNames[1]}, and ${rNames[2]} to ${nameOf(c.winner)}`,
					);
				} else if (rNames.length > 3) {
					lines.push(
						`${nameOf(c.loser)} cedes ${rNames[0]}, ${rNames[1]}, and ${rNames.length - 2} other regions to ${nameOf(c.winner)}`,
					);
				} else {
					lines.push(
						`${nameOf(c.loser)} cedes border provinces to ${nameOf(c.winner)}`,
					);
				}
				break;
			}
			case "liberate":
				lines.push(
					`${nameOf(c.id)} is restored as an independent buffer state`,
				);
				break;
			case "restore":
				lines.push(`${nameOf(c.winner)} recovers its lost lands`);
				break;
			case "dmz":
				lines.push(
					`A demilitarized zone separates ${nameOf(c.a)} and ${nameOf(c.b)}`,
				);
				break;
			default:
				break;
		}
	}
	return lines;
}

/**
 * Summarizes clauses for HUD/newspaper headlines without silent truncation.
 * @param {PeaceClause[]} clauses
 * @param {(id:number) => string} nameOf
 * @param {number} [maxLines=4]
 */
export function describeClausesSummarized(clauses, nameOf, maxLines = 4) {
	const allLines = describeClauses(clauses || [], nameOf);
	const limit = Math.max(1, Math.floor(maxLines || 4));
	const lines = allLines.slice(0, limit);
	const overflowCount = Math.max(0, allLines.length - lines.length);
	const suffix =
		overflowCount > 0
			? ` (+${overflowCount} more ${overflowCount === 1 ? "clause" : "clauses"} — see Chronicle)`
			: "";
	const text = lines.length ? `${lines.join(". ")}.${suffix}` : "";
	return { lines, allLines, overflowCount, text };
}
