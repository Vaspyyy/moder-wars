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

/** Cells of demilitarized land kept on the loser's side of a new border. */
export const DMZ_WIDTH = 4;
/** Share of a loser's pre-war land the winners may annex when it survives. */
export const ANNEX_SHARE = 0.3;
/** Losers smaller than this (cells or people) are annexed outright once half-occupied. */
const SMALL_NATION_CELLS = 900;
const SMALL_NATION_POP = 3_000_000;
/** Minimum land for a liberated nation to be worth re-founding. */
const MIN_LIBERATED_CELLS = 40;
/** Minimum land changing hands before a demilitarized zone is drawn. */
const MIN_DMZ_GAIN = 30;

const ID_SPACE = 65536;

/**
 * @typedef {object} PeaceConferenceInput
 * @property {Uint16Array} ctrl sovereign owner per cell (current)
 * @property {Uint16Array|null} occ military holder per cell (0 = sovereign holds it)
 * @property {Uint8Array} land 0 water, 1 land, 2 war zone
 * @property {Uint16Array|null} deJure de jure (legal) owner per cell
 * @property {Uint16Array|null} prewar sovereign owner per cell when the war started
 * @property {number} gridWidth
 * @property {number} gridHeight
 * @property {Array<{id:number, side:number}>} combatants every nation that fought, incl. capitulated ones
 * @property {Set<number>} [capitulated] nations that capitulated during the war
 * @property {number} winnerSide
 * @property {number} treatyType 1 victory, 3 negotiated peace
 * @property {(a:number, b:number) => boolean} isHostile side hostility
 * @property {(id:number) => number} [popOf]
 * @property {(id:number) => boolean} [canLiberate] nations that may be re-founded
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
	const canLiberate = input.canLiberate || (() => true);
	const len = Math.min(ctrl.length, w * h);
	const finalOwner = new Uint16Array(ctrl);
	const dmz = new Uint8Array(len);
	const clauses = [];
	const result = {
		finalOwner,
		dmz,
		clauses,
		puppets: [],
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

	// Negotiated peace (or a victory without a clear winner): freeze the front line.
	if (!victory) {
		for (let i = 0; i < len; i++) {
			if (land[i] === 2) finalOwner[i] = holderAt(i);
		}
		drawDemilitarizedZones(result, input, prewar, sideOf, () => true);
		return finish(result, ctrl, land, len);
	}

	// --- Victory: per-loser fates -------------------------------------------------
	const prewarCells = new Uint32Array(ID_SPACE);
	const heldOwn = new Uint32Array(ID_SPACE);
	const present = new Uint8Array(ID_SPACE);
	const lostTo = new Map(); // loser -> Map(winner -> cells)
	for (let i = 0; i < len; i++) {
		if (land[i] === 0) continue;
		const holder = holderAt(i);
		present[ctrl[i]] = 1;
		present[holder] = 1;
		if (land[i] !== 2) continue;
		const pre = prewar[i];
		prewarCells[pre]++;
		if (holder === pre) heldOwn[pre]++;
		else if (isLoser(pre) && isWinner(holder)) {
			let m = lostTo.get(pre);
			if (!m) {
				m = new Map();
				lostTo.set(pre, m);
			}
			m.set(holder, (m.get(holder) || 0) + 1);
		}
	}

	// Distance (in cells) from the winners' pre-war land: nearest occupied land is annexed first.
	const dist = distanceFrom(
		w,
		h,
		len,
		land,
		(i) => land[i] === 2 && isWinner(prewar[i]),
	);

	const loserIds = [...new Set(combatants.map((c) => c.id))].filter(
		(id) => id > 0 && isLoser(id) && prewarCells[id] > 0,
	);
	const fate = new Map(); // loser -> { kind, lead, keep:Set|null }
	for (const loser of loserIds) {
		const total = prewarCells[loser];
		const occupiedFrac = 1 - heldOwn[loser] / total;
		const gains = lostTo.get(loser) || new Map();
		let lead = 0;
		let leadCells = -1;
		for (const [winner, cells] of gains) {
			if (cells > leadCells) {
				lead = winner;
				leadCells = cells;
			}
		}
		if (!lead) lead = strongestWinner(combatants, isWinner, popOf);
		const small = total < SMALL_NATION_CELLS || popOf(loser) < SMALL_NATION_POP;
		let kind;
		if (small && occupiedFrac >= 0.5) kind = "annex";
		else if (capitulated.has(loser) || occupiedFrac >= 0.4) kind = "puppet";
		else kind = "cede";
		fate.set(loser, { kind, lead, budget: Math.round(total * ANNEX_SHARE) });
	}

	// Pick which occupied cells each surviving loser cedes: nearest the winners first.
	const ceded = new Uint8Array(len);
	const buckets = new Map(); // loser -> array of [dist, idx]
	for (let i = 0; i < len; i++) {
		if (land[i] !== 2) continue;
		const pre = prewar[i];
		const f = fate.get(pre);
		if (!f || f.kind === "annex") continue;
		if (!isWinner(holderAt(i))) continue;
		let list = buckets.get(pre);
		if (!list) {
			list = [];
			buckets.set(pre, list);
		}
		list.push(i);
	}
	for (const [loser, list] of buckets) {
		const { budget } = fate.get(loser);
		list.sort((a, b) => dist[a] - dist[b]);
		for (let k = 0; k < list.length && k < budget; k++) ceded[list[k]] = 1;
	}

	const cededCount = new Map(); // "w|l" -> cells
	const restored = new Map(); // winner -> cells
	for (let i = 0; i < len; i++) {
		if (land[i] !== 2) continue;
		const pre = prewar[i];
		const holder = holderAt(i);
		let owner = holder;
		if (isWinner(pre)) {
			owner = pre; // victors recover all of their own land
		} else if (fate.has(pre)) {
			const f = fate.get(pre);
			if (f.kind === "annex") {
				owner = isWinner(holder) ? holder : f.lead;
			} else if (ceded[i]) {
				owner = holder;
			} else {
				owner = pre; // occupation ends, land returns to the loser
			}
		}
		// Victors reclaim their de jure land the losers still hold.
		const dj = deJure ? deJure[i] : 0;
		if (dj > 0 && dj !== owner && isLoser(owner) && isWinner(dj)) {
			owner = dj;
			restored.set(dj, (restored.get(dj) || 0) + 1);
		}
		finalOwner[i] = owner;
		if (isWinner(owner) && fate.has(pre) && owner !== pre) {
			const key = `${owner}|${pre}`;
			cededCount.set(key, (cededCount.get(key) || 0) + 1);
		}
	}

	// Liberation: lands of nations wiped off the map earlier, still held by a loser,
	// are re-founded as independent buffer states.
	if (deJure) {
		const candidate = new Uint32Array(ID_SPACE);
		for (let i = 0; i < len; i++) {
			if (land[i] !== 2) continue;
			const dj = deJure[i];
			const owner = finalOwner[i];
			if (
				dj > 0 &&
				dj !== owner &&
				!present[dj] &&
				sideOf[dj] < 0 &&
				isLoser(owner)
			) {
				candidate[dj]++;
			}
		}
		const freed = new Set();
		for (let id = 1; id < ID_SPACE; id++) {
			if (candidate[id] >= MIN_LIBERATED_CELLS && canLiberate(id))
				freed.add(id);
		}
		if (freed.size) {
			const counts = new Map();
			for (let i = 0; i < len; i++) {
				if (land[i] !== 2) continue;
				const dj = deJure[i];
				if (freed.has(dj) && isLoser(finalOwner[i])) {
					finalOwner[i] = dj;
					counts.set(dj, (counts.get(dj) || 0) + 1);
				}
			}
			for (const [id, cells] of counts) {
				result.liberated.push(id);
				clauses.push({ type: "liberate", id, cells });
			}
		}
	}

	for (const [loser, f] of fate) {
		if (f.kind === "annex") {
			clauses.push({ type: "annex", loser, winner: f.lead });
			continue;
		}
		if (f.kind === "puppet") {
			result.puppets.push([loser, f.lead]);
			clauses.push({ type: "puppet", loser, overlord: f.lead });
		}
		for (const [key, cells] of cededCount) {
			const [winner, l] = key.split("|").map(Number);
			if (l === loser && cells > 0) {
				clauses.push({ type: "cede", loser, winner, cells });
			}
		}
	}
	for (const [winner, cells] of restored) {
		clauses.push({ type: "restore", winner, cells });
	}

	const independentLoser = (id) => fate.get(id)?.kind === "cede";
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
			break;
		}
	}
	return result;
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

/** Multi-source 4-neighbour BFS over land; unreachable cells get 0x7fffffff. */
function distanceFrom(w, h, len, land, isSource) {
	const dist = new Int32Array(len).fill(0x7fffffff);
	const queue = new Int32Array(len);
	let head = 0;
	let tail = 0;
	for (let i = 0; i < len; i++) {
		if (isSource(i)) {
			dist[i] = 0;
			queue[tail++] = i;
		}
	}
	const nb = new Int32Array(4);
	while (head < tail) {
		const i = queue[head++];
		const d = dist[i] + 1;
		const count = neighbours(i, w, h, nb);
		for (let k = 0; k < count; k++) {
			const n = nb[k];
			if (land[n] !== 0 && dist[n] > d) {
				dist[n] = d;
				queue[tail++] = n;
			}
		}
	}
	return dist;
}

/** Writes the 4-neighbours of `i` into `out`; returns how many there are. */
function neighbours(i, w, h, out) {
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
		const count = neighbours(i, w, h, nb);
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
		const count = neighbours(i, w, h, nb);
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

/** Plain-language clause lines for the newspaper. */
export function describeClauses(clauses, nameOf) {
	const lines = [];
	for (const c of clauses) {
		switch (c.type) {
			case "annex":
				lines.push(`${nameOf(c.loser)} is annexed by ${nameOf(c.winner)}`);
				break;
			case "puppet":
				lines.push(
					`${nameOf(c.loser)} becomes a puppet state of ${nameOf(c.overlord)}`,
				);
				break;
			case "cede":
				lines.push(
					`${nameOf(c.loser)} cedes border provinces to ${nameOf(c.winner)}`,
				);
				break;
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
