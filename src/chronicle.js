/**
 * Campaign chronicle: a persistent timeline of every finished war (sides, losses,
 * treaty terms, biggest encirclement, headlines) plus each war's snapshot of the
 * strongest nations, for power graphs across the campaign.
 *
 * Pure apart from the injected storage (localStorage in the browser).
 */

export const CHRONICLE_KEY = "mw_chronicle_v1";
export const MAX_CHRONICLE_ENTRIES = 60;

const isEntry = (e) =>
	e &&
	typeof e === "object" &&
	typeof e.id === "string" &&
	Array.isArray(e.sides);

/**
 * @param {Pick<Storage, "getItem" | "setItem"> | null} [storage]
 */
export function createChronicle(storage = globalThis.localStorage ?? null) {
	let entries = load();

	function load() {
		try {
			const raw = storage?.getItem(CHRONICLE_KEY);
			const parsed = raw ? JSON.parse(raw) : [];
			return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
		} catch (_error) {
			return [];
		}
	}

	function save() {
		try {
			storage?.setItem(CHRONICLE_KEY, JSON.stringify(entries));
		} catch (_error) {
			// Private mode or full storage: the chronicle still works for this session.
		}
	}

	return {
		get entries() {
			return entries.slice();
		},
		/** Entries of one scenario, oldest first. */
		forScenario(scenarioId) {
			return entries.filter((e) => !scenarioId || e.scenarioId === scenarioId);
		},
		add(entry) {
			if (!isEntry(entry)) return null;
			entries.push(entry);
			if (entries.length > MAX_CHRONICLE_ENTRIES) {
				entries.splice(0, entries.length - MAX_CHRONICLE_ENTRIES);
			}
			save();
			return entry;
		},
		clear(scenarioId) {
			entries = scenarioId
				? entries.filter((e) => e.scenarioId !== scenarioId)
				: [];
			save();
		},
	};
}

/**
 * Share of all land held by the strongest nations.
 * @returns {Array<{id:number, name:string, color:string, share:number}>}
 */
export function countryPower(ctrl, land, countryMetadata, top = 10) {
	const counts = new Map();
	const excluded = new Set();
	for (const meta of countryMetadata || []) {
		// Antarctica is land on the map but no power.
		if (meta?.id && (meta.iso2 === "AQ" || /antarcti/i.test(meta.name || ""))) {
			excluded.add(meta.id);
		}
	}
	let total = 0;
	for (let i = 0; i < ctrl.length; i++) {
		if (!land[i]) continue;
		const id = ctrl[i];
		if (excluded.has(id)) continue;
		total++;
		if (id > 0) counts.set(id, (counts.get(id) || 0) + 1);
	}
	return [...counts]
		.sort((a, b) => b[1] - a[1])
		.slice(0, top)
		.map(([id, cells]) => ({
			id,
			name: countryMetadata?.[id - 1]?.name || `Country ${id}`,
			color: countryMetadata?.[id - 1]?.color || "#999999",
			share: total ? Math.round((cells / total) * 10_000) / 100 : 0,
		}));
}

/**
 * One chronicle entry for a finished war.
 * @param {object} war
 */
export function buildWarEntry(war) {
	const startDay = Number(war.startDay) || 0;
	const endDay = Math.max(startDay, Number(war.endDay) || startDay);
	const sides = (war.sides || []).map((s) => ({
		name: String(s.name || ""),
		color: String(s.color || "#999999"),
		countries: (s.countries || []).map(String).slice(0, 12),
		casualties: Math.max(0, Math.round(Number(s.casualties) || 0)),
		startCells: Math.max(0, Math.round(Number(s.startCells) || 0)),
		endCells: Math.max(0, Math.round(Number(s.endCells) || 0)),
	}));
	const title =
		war.title ||
		(sides.length === 2
			? `${sides[0].name} vs ${sides[1].name}`
			: `War of ${sides.length} powers`);
	return {
		id: String(war.id || `war-${Date.now()}`),
		scenarioId: String(war.scenarioId || ""),
		scenarioName: String(war.scenarioName || ""),
		title,
		startDay,
		endDay,
		durationDays: endDay - startDay,
		sides,
		outcome: String(war.outcome || ""),
		clauses: (war.clauses || []).map(String).slice(0, 8),
		headlines: (war.headlines || []).map(String).slice(0, 6),
		biggestPocket: war.biggestPocket?.men
			? {
					men: Math.round(war.biggestPocket.men),
					place: war.biggestPocket.place ? String(war.biggestPocket.place) : "",
				}
			: null,
		peakTension: Math.round(Number(war.peakTension) || 0),
		reactions: {
			interventions: Number(war.reactions?.interventions) || 0,
			pacts: Number(war.reactions?.pacts) || 0,
			lendLease: Number(war.reactions?.lendLease) || 0,
		},
		power: (war.power || []).slice(0, 10),
		bookmark: war.bookmark ? String(war.bookmark) : "",
	};
}

/**
 * Land share over the campaign for the nations strongest after the latest war.
 * @returns {{ labels: string[], nations: Array<{id:number, name:string, color:string, values:(number|null)[]}> }}
 */
export function powerSeries(entries, top = 6) {
	const withPower = entries.filter((e) => e.power?.length);
	if (!withPower.length) return { labels: [], nations: [] };
	const latest = withPower.at(-1).power.slice(0, top);
	const nations = latest.map((n) => ({
		id: n.id,
		name: n.name,
		color: n.color,
		values: withPower.map(
			(e) => e.power.find((p) => p.id === n.id)?.share ?? null,
		),
	}));
	return {
		labels: withPower.map((_e, i) => `War ${i + 1}`),
		nations,
	};
}
