/**
 * Autonomous geopolitics for the AI-only war observatory: a world tension
 * meter driven by conquest and atrocity-scale events, plus neutral powers that
 * react to it with defensive pacts, lend-lease aid and military intervention.
 *
 * The module never touches the DOM; `hooks` connect it to the simulation and UI.
 */

import {
	conjugateSideVerb,
	formatThousands,
	getSideDescriptor,
} from "./format.js";

export { formatThousands };

const TICKS_PER_SECOND = 30;

export const TENSION_LEVELS = Object.freeze([
	{ min: 0, label: "Calm" },
	{ min: 25, label: "Tense" },
	{ min: 50, label: "Crisis" },
	{ min: 75, label: "World War" },
]);

export const TENSION_THRESHOLDS = Object.freeze({
	lendLease: 40,
	pact: 55,
	intervention: 72,
});

export function tensionLevel(tension) {
	let label = TENSION_LEVELS[0].label;
	for (const level of TENSION_LEVELS) {
		if (tension >= level.min) label = level.label;
	}
	return label;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * @param {object} runtime live game state (sides, countryMetadata, latestCountryStats, ...)
 * @param {object} hooks
 * @param {(item: object) => void} [hooks.publish] newspaper headline sink
 * @param {(aid: {side:number, manpower:number, equipment:number, fuel:number}) => void} [hooks.lendLease]
 * @param {(countryId: number, sideIdx: number) => boolean | void} [hooks.intervene] false = could not join
 * @param {() => Map<number, Set<number>>} [hooks.getAdjacency]
 * @param {() => void} [hooks.onAlliancesChanged]
 * @param {() => boolean} [hooks.interventionsEnabled]
 * @param {() => boolean} [hooks.reactionsEnabled] lend-lease and pacts
 * @param {() => number} [hooks.random]
 */
export function createGeopolitics(runtime, hooks = {}) {
	const random = hooks.random || Math.random;
	let tension = 0;
	let active = false;
	let lastEvalTick = 0;
	let prevGains = 0;
	let theaterCells = 1;
	let nextLendLeaseTick = 0;
	let nextPactTick = 0;
	let nextInterventionTick = 0;
	let interventions = 0;
	let pacts = 0;
	let lendLeaseCount = 0;
	let patronId = 0;
	const listeners = new Set();

	const meta = (id) => runtime.countryMetadata?.[id - 1] || null;
	const nameOf = (id) => meta(id)?.name || `Country ${id}`;
	const popOf = (id) => meta(id)?.pop || meta(id)?.basePop || 0;

	function emitChange() {
		for (const fn of listeners) fn(tension);
	}

	function bump(amount) {
		const before = tension;
		tension = clamp(tension + amount, 0, 100);
		if (Math.round(before) !== Math.round(tension)) emitChange();
	}

	function combatantIds() {
		const ids = new Set();
		for (const list of runtime.sides || []) {
			for (const c of list || []) if (c?.id) ids.add(c.id);
		}
		return ids;
	}

	function sideDescriptor(sideIdx) {
		if (typeof runtime.getSideDescriptor === "function") {
			return runtime.getSideDescriptor(sideIdx);
		}
		const sideList = (runtime.sides?.[sideIdx] || [])
			.filter((c) => c?.id)
			.map((c) => ({
				...(meta(c.id) || {}),
				...c,
				name: c.name || nameOf(c.id),
			}));
		const desc = sideList.length
			? getSideDescriptor(sideList, {
					flashpointId: runtime.activeFlashpointId || undefined,
					sideIndex: sideIdx,
				})
			: null;
		if (typeof runtime.getSideDisplayName === "function") {
			const custom = runtime.getSideDisplayName(sideIdx);
			if (desc && custom === desc.name) return desc;
			if (custom) {
				const isPlural = /\band\b|\bAllies\b|\bForces\b/i.test(custom);
				return {
					name: custom,
					shortName: custom,
					isPlural,
					possessive:
						isPlural && /s$/i.test(custom) ? `${custom}'` : `${custom}'s`,
					verbS: isPlural ? "" : "s",
					pronounPossessive: isPlural ? "their" : "its",
				};
			}
		}
		if (desc) return desc;
		const lead = leadCountry(sideIdx);
		const fallbackName = lead
			? nameOf(lead)
			: `Side ${String.fromCharCode(65 + sideIdx)}`;
		return getSideDescriptor([{ id: lead, name: fallbackName }]);
	}

	function sideDisplayName(sideIdx) {
		return sideDescriptor(sideIdx).name;
	}

	function leadCountry(sideIdx) {
		let best = 0;
		let bestPop = -1;
		for (const c of runtime.sides?.[sideIdx] || []) {
			if (!c?.id) continue;
			const pop = popOf(c.id);
			if (pop > bestPop) {
				bestPop = pop;
				best = c.id;
			}
		}
		return best;
	}

	function sideLedger(sideIdx) {
		let gains = 0;
		let losses = 0;
		for (const c of runtime.sides?.[sideIdx] || []) {
			if (!c?.id) continue;
			const stats = runtime.latestCountryStats?.get(c.id);
			if (!stats) continue;
			const initial = c.initialCells || stats.controlled || 0;
			gains += Math.max(0, (stats.occupied || 0) - (stats.controlled || 0));
			losses += Math.max(0, initial - (stats.controlled || 0));
		}
		return { gains, losses };
	}

	function hostile(a, b) {
		if (a === b) return false;
		return typeof runtime.areSidesHostile === "function"
			? runtime.areSidesHostile(a, b)
			: true;
	}

	/** Neutral = not fighting, not a puppet of a combatant, and has people to mobilize. */
	function isNeutralCandidate(id, combatants, aggressorIds) {
		if (!id || combatants.has(id)) return false;
		const m = meta(id);
		if (!m || !(popOf(id) > 0)) return false;
		if (m.overlordId && combatants.has(m.overlordId)) return false;
		if (Array.isArray(m.allies) && m.allies.some((a) => aggressorIds.has(a))) {
			return false;
		}
		return true;
	}

	function onWarStart() {
		active = true;
		const sideCount = (runtime.sides || []).filter((s) => s?.length).length;
		// Coalition wars start hotter: every extra nation drawn in raises the baseline.
		const nations = combatantIds().size;
		const baseline =
			14 + sideCount * 4 + Math.min(34, Math.max(0, nations - 2) * 2);
		tension = clamp(Math.max(tension * 0.5, baseline), 0, 100);
		theaterCells = 0;
		for (const list of runtime.sides || []) {
			for (const c of list || []) theaterCells += c?.initialCells || 0;
		}
		theaterCells = Math.max(1, theaterCells);
		prevGains = 0;
		interventions = 0;
		pacts = 0;
		lendLeaseCount = 0;
		patronId = 0;
		const now = runtime._simTickCount || 0;
		lastEvalTick = now;
		nextLendLeaseTick = now + TICKS_PER_SECOND * 25;
		nextPactTick = now + TICKS_PER_SECOND * 35;
		nextInterventionTick = now + TICKS_PER_SECOND * 60;
		emitChange();
	}

	function onWarEnd() {
		if (!active) return;
		active = false;
		bump(-22);
	}

	/** Domain events raise (or calm) world tension. */
	function notify(kind, info = {}) {
		switch (kind) {
			case "capitulation":
				bump(10);
				break;
			case "capitalFallen":
				bump(6);
				break;
			case "pocketWipe":
				bump(1 + Math.min(4, (info.capturedMen || 0) / 15_000));
				break;
			case "peaceOffer":
				bump(-1.5);
				break;
			case "peaceSigned":
				bump(-18);
				break;
			default:
				break;
		}
	}

	function pickPatron(combatants, aggressorIds) {
		if (patronId && isNeutralCandidate(patronId, combatants, aggressorIds)) {
			return patronId;
		}
		let best = 0;
		let bestPop = 15_000_000;
		for (const m of runtime.countryMetadata || []) {
			if (!m?.id || !isNeutralCandidate(m.id, combatants, aggressorIds)) {
				continue;
			}
			const pop = popOf(m.id);
			if (pop > bestPop) {
				bestPop = pop;
				best = m.id;
			}
		}
		patronId = best;
		return best;
	}

	function neutralNeighbors(aggressorIds, combatants) {
		const adjacency = hooks.getAdjacency?.();
		const found = new Set();
		if (!adjacency) return [];
		for (const id of aggressorIds) {
			for (const n of adjacency.get(id) || []) {
				if (isNeutralCandidate(n, combatants, aggressorIds)) found.add(n);
			}
		}
		return [...found].sort((a, b) => popOf(b) - popOf(a));
	}

	function allyPair(a, b) {
		const ma = meta(a);
		const mb = meta(b);
		if (!ma || !mb) return false;
		if (ma.allies?.includes(b)) return false;
		ma.allies = Array.from(new Set([...(ma.allies || []), b]));
		mb.allies = Array.from(new Set([...(mb.allies || []), a]));
		ma._mwPact = true;
		mb._mwPact = true;
		hooks.onAlliancesChanged?.();
		return true;
	}

	function tryLendLease(victimSide, aggressorSide, combatants, aggressorIds) {
		const patron = pickPatron(combatants, aggressorIds);
		if (!patron) return false;
		const pop = popOf(patron);
		const manpower = Math.round(clamp(pop * 0.0006, 5_000, 120_000));
		const equipment = Math.round(30 + (pop / 10_000_000) * 10);
		const fuel = 25;
		hooks.lendLease?.({ side: victimSide, manpower, equipment, fuel });
		lendLeaseCount++;
		const victim = sideDisplayName(victimSide);
		const aggressorDesc = sideDescriptor(aggressorSide);
		const pressVerb = conjugateSideVerb(aggressorDesc, "presses", "press");
		hooks.publish?.({
			kind: "lend-lease",
			image: "lend-lease",
			major: lendLeaseCount === 1,
			headline: `${nameOf(patron)} announces lend-lease to ${victim}`,
			subhead: `${formatThousands(manpower)} volunteers, armor and fuel shipments head for the front as ${aggressorDesc.name} ${pressVerb} ${aggressorDesc.pronounPossessive} offensive.`,
		});
		return true;
	}

	function tryPact(victimSide, aggressorSide, combatants, aggressorIds) {
		const neighbors = neutralNeighbors(aggressorIds, combatants);
		let a = 0;
		let b = 0;
		for (let i = 0; i < neighbors.length && !b; i++) {
			for (let j = i + 1; j < neighbors.length; j++) {
				if (!meta(neighbors[i])?.allies?.includes(neighbors[j])) {
					a = neighbors[i];
					b = neighbors[j];
					break;
				}
			}
		}
		if (!a && neighbors.length) {
			a = neighbors[0];
			b = leadCountry(victimSide);
		}
		if (!a || !b || !allyPair(a, b)) return false;
		pacts++;
		const aggressorDesc = sideDescriptor(aggressorSide);
		hooks.publish?.({
			kind: "pact",
			image: "peace-treaty",
			major: false,
			headline: `${nameOf(a)} and ${nameOf(b)} sign a defensive pact`,
			subhead: `Alarmed by ${aggressorDesc.possessive} advance, neighbors close ranks.`,
		});
		return true;
	}

	function tryIntervention(
		victimSide,
		aggressorSide,
		combatants,
		aggressorIds,
	) {
		if (hooks.interventionsEnabled && !hooks.interventionsEnabled()) {
			return false;
		}
		const candidates = neutralNeighbors(aggressorIds, combatants).filter(
			(id) => popOf(id) >= 3_000_000,
		);
		if (!candidates.length) return false;
		candidates.sort(
			(x, y) =>
				popOf(y) * (meta(y)?._mwPact ? 2 : 1) -
				popOf(x) * (meta(x)?._mwPact ? 2 : 1),
		);
		if (random() > 0.55) return false;
		const joiner = candidates[0];
		if (hooks.intervene && hooks.intervene(joiner, victimSide) === false) {
			return false;
		}
		interventions++;
		bump(5);
		hooks.publish?.({
			kind: "intervention",
			image: "intervention",
			major: true,
			headline: `${nameOf(joiner)} declares war on ${sideDisplayName(aggressorSide)}`,
			subhead: `${nameOf(joiner)} enters the war alongside ${sideDisplayName(victimSide)}. "We cannot stand idle while our neighbors fall," its government declares.`,
		});
		return true;
	}

	/** Call on every simulation snapshot; evaluates once per simulated second. */
	function tick(simTick = runtime._simTickCount || 0) {
		if (!active || runtime.gameState !== "SIMULATING") return;
		if (simTick - lastEvalTick < TICKS_PER_SECOND) return;
		const dtSec = (simTick - lastEvalTick) / TICKS_PER_SECOND;
		lastEvalTick = simTick;

		const sideCount = (runtime.sides || []).length;
		const ledgers = [];
		let totalGains = 0;
		for (let s = 0; s < sideCount; s++) {
			const l = sideLedger(s);
			ledgers.push(l);
			totalGains += l.gains;
		}
		const delta = Math.max(0, totalGains - prevGains);
		prevGains = totalGains;
		bump((delta / theaterCells) * 140 - 0.05 * dtSec);

		// Aggressor = biggest conqueror; victim = the hostile side bleeding the most land.
		let aggressorSide = -1;
		let bestGain = theaterCells * 0.01;
		for (let s = 0; s < sideCount; s++) {
			if (ledgers[s].gains > bestGain && runtime.sides[s]?.length) {
				bestGain = ledgers[s].gains;
				aggressorSide = s;
			}
		}
		if (aggressorSide < 0) return;
		let victimSide = -1;
		let worstLoss = 0;
		for (let s = 0; s < sideCount; s++) {
			if (!runtime.sides[s]?.length || !hostile(aggressorSide, s)) continue;
			if (ledgers[s].losses > worstLoss) {
				worstLoss = ledgers[s].losses;
				victimSide = s;
			}
		}
		if (victimSide < 0) return;

		if (hooks.reactionsEnabled && !hooks.reactionsEnabled()) return;
		const combatants = combatantIds();
		const aggressorIds = new Set(
			(runtime.sides[aggressorSide] || []).map((c) => c?.id).filter(Boolean),
		);

		if (
			tension >= TENSION_THRESHOLDS.intervention &&
			simTick >= nextInterventionTick &&
			interventions < 3
		) {
			nextInterventionTick = simTick + TICKS_PER_SECOND * 30;
			if (
				tryIntervention(victimSide, aggressorSide, combatants, aggressorIds)
			) {
				nextInterventionTick = simTick + TICKS_PER_SECOND * 90;
				return;
			}
		}
		if (
			tension >= TENSION_THRESHOLDS.pact &&
			simTick >= nextPactTick &&
			pacts < 3
		) {
			nextPactTick = simTick + TICKS_PER_SECOND * 60;
			if (tryPact(victimSide, aggressorSide, combatants, aggressorIds)) return;
		}
		if (
			tension >= TENSION_THRESHOLDS.lendLease &&
			simTick >= nextLendLeaseTick
		) {
			nextLendLeaseTick = simTick + TICKS_PER_SECOND * 45;
			tryLendLease(victimSide, aggressorSide, combatants, aggressorIds);
		}
	}

	function decayPeacetime(days = 1, activeCrises = 0, activeWars = 0) {
		if (activeWars > 0 || !(days > 0)) return;
		const floor = clamp(4 + activeCrises * 6, 0, 32);
		if (tension > floor) {
			bump(-Math.min(tension - floor, 0.14 * days));
		} else if (activeCrises > 0 && tension < floor) {
			bump(Math.min(floor - tension, 0.08 * days));
		}
	}

	return {
		tick,
		bump,
		decayPeacetime,
		notify,
		onWarStart,
		onWarEnd,
		get tension() {
			return tension;
		},
		get level() {
			return tensionLevel(tension);
		},
		get active() {
			return active;
		},
		subscribe(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		/** Back to a calm world (scenario reload or reset). */
		reset() {
			active = false;
			tension = 0;
			prevGains = 0;
			interventions = 0;
			pacts = 0;
			lendLeaseCount = 0;
			patronId = 0;
			emitChange();
		},
		stats() {
			return { interventions, pacts, lendLease: lendLeaseCount };
		},
	};
}
