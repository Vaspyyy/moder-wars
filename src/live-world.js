import { getCountryForceProfile } from "./country-force-profiles.js";
import { getSideDescriptor } from "./format.js";

/** Sentinel side index (4-bit max) identifying standing peacetime garrisons on GPU. */
export const PEACETIME_SIDE_SENTINEL = 15;
/** Unit flag bit (`1 << 6`) marking a peacetime standing garrison counter. */
export const UNIT_FLAG_PEACETIME = 64;
/** Unit flag bit (`1 << 2`) reused as alert/mobilizing accent for crisis buildup troops. */
export const UNIT_FLAG_MOBILIZING = 4;

/**
 * Autonomous world simulation pace presets.
 * @type {Record<string, { id: string, label: string, maxWars: number, maxCrises: number, crisisIntervalDays: number, progressPerDay: number, defuseChance: number }>}
 */
export const LIVE_WORLD_PACES = Object.freeze({
	manual: Object.freeze({
		id: "manual",
		label: "Manual Only",
		maxWars: 0,
		maxCrises: 0,
		crisisIntervalDays: Number.POSITIVE_INFINITY,
		progressPerDay: 0,
		defuseChance: 1,
	}),
	calm: Object.freeze({
		id: "calm",
		label: "Calm",
		maxWars: 1,
		maxCrises: 1,
		crisisIntervalDays: 70,
		progressPerDay: 1.5,
		defuseChance: 0.34,
	}),
	balanced: Object.freeze({
		id: "balanced",
		label: "Balanced",
		maxWars: 3,
		maxCrises: 2,
		crisisIntervalDays: 26,
		progressPerDay: 2.6,
		defuseChance: 0.22,
	}),
	volatile: Object.freeze({
		id: "volatile",
		label: "Volatile",
		maxWars: 4,
		maxCrises: 3,
		crisisIntervalDays: 11,
		progressPerDay: 4.1,
		defuseChance: 0.1,
	}),
});

/** Valid pace IDs in display order. */
export const LIVE_WORLD_PACE_ORDER = Object.freeze([
	"manual",
	"calm",
	"balanced",
	"volatile",
]);

/**
 * Resolve the direct overlord ID of `countryId` from `puppetOverlords` or `countryMetadata`.
 * @param {number} countryId
 * @param {Array<{ id?: number, overlordId?: number | null } | null> | null | undefined} countryMetadata
 * @param {Map<number, number> | null | undefined} [puppetOverlords]
 * @returns {number}
 */
export function getDirectOverlordId(
	countryId,
	countryMetadata,
	puppetOverlords = null,
) {
	const cid = countryId | 0;
	if (cid <= 0) return 0;
	const mapVal =
		puppetOverlords instanceof Map ? puppetOverlords.get(cid) || 0 : 0;
	const metaVal = countryMetadata?.[cid - 1]?.overlordId || 0;
	const ov = (mapVal || metaVal) | 0;
	return ov > 0 && ov !== cid ? ov : 0;
}

/**
 * Walk vassalage pointers transitively (cycle-safe) to find the sovereign root overlord.
 * Returns `countryId` itself if sovereign.
 * @param {number} countryId
 * @param {Array<{ id?: number, overlordId?: number | null } | null> | null | undefined} countryMetadata
 * @param {Map<number, number> | null | undefined} [puppetOverlords]
 * @returns {number}
 */
export function resolveRootOverlord(
	countryId,
	countryMetadata,
	puppetOverlords = null,
) {
	let cur = countryId | 0;
	if (cur <= 0) return 0;
	const seen = new Set([cur]);
	for (let hop = 0; hop < 32; hop++) {
		const next = getDirectOverlordId(cur, countryMetadata, puppetOverlords);
		if (next <= 0 || seen.has(next)) break;
		seen.add(next);
		cur = next;
	}
	return cur;
}

/**
 * Build a `overlordId -> directSubjectIds[]` adjacency map.
 * @param {Array<{ id?: number, overlordId?: number | null } | null> | null | undefined} countryMetadata
 * @param {Map<number, number> | null | undefined} [puppetOverlords]
 * @returns {Map<number, number[]>}
 */
function buildSubjectChildrenMap(countryMetadata, puppetOverlords = null) {
	/** @type {Map<number, number[]>} */
	const children = new Map();
	const list = Array.isArray(countryMetadata) ? countryMetadata : [];
	for (let i = 0; i < list.length; i++) {
		const m = list[i];
		if (!m) continue;
		const id = (m.id || i + 1) | 0;
		if (id <= 0) continue;
		const ov = getDirectOverlordId(id, list, puppetOverlords);
		if (ov <= 0) continue;
		let arr = children.get(ov);
		if (!arr) {
			arr = [];
			children.set(ov, arr);
		}
		arr.push(id);
	}
	if (puppetOverlords instanceof Map) {
		for (const [rawId, rawOv] of puppetOverlords.entries()) {
			const id = rawId | 0;
			const ov = rawOv | 0;
			if (id <= 0 || ov <= 0 || id === ov) continue;
			let arr = children.get(ov);
			if (!arr) {
				arr = [];
				children.set(ov, arr);
			}
			if (!arr.includes(id)) arr.push(id);
		}
	}
	return children;
}

/**
 * Collect all direct and transitive subject IDs under `rootId` (BFS, cycle-safe).
 * @param {number} rootId
 * @param {Map<number, number[]>} children
 * @returns {number[]}
 */
function collectDescendants(rootId, children) {
	const out = [];
	const seen = new Set([rootId]);
	const queue = [rootId];
	for (let head = 0; head < queue.length; head++) {
		const cur = queue[head];
		const kids = children.get(cur);
		if (!kids) continue;
		for (const kid of kids) {
			if (seen.has(kid)) continue;
			seen.add(kid);
			out.push(kid);
			queue.push(kid);
		}
	}
	return out;
}

/**
 * Expand proposed war side rosters so masters automatically call in direct/transitive
 * puppets, and attacked puppets automatically call in their sovereign master and sibling
 * puppets. Never moves a country already assigned to an opposing side or active war, so
 * explicit puppet independence wars keep loyal subjects with the master.
 *
 * @param {Array<Array<{ id: number, name?: string, color?: string, overlordId?: number | null }>>} sideLists
 * @param {{ countryMetadata?: any[], puppetOverlords?: Map<number, number> | null, sides?: any[][] }} runtime
 * @param {{ makeEntry?: (id: number) => any, ignoreActiveSides?: boolean }} [opts]
 * @returns {{ sides: any[][], added: Array<{ id: number, sideIndex: number, sponsorId: number, role: "subject" | "overlord" }> }}
 */
export function expandPuppetCoalitions(sideLists, runtime, opts = {}) {
	const metaList = Array.isArray(runtime?.countryMetadata)
		? runtime.countryMetadata
		: [];
	const ovMap =
		runtime?.puppetOverlords instanceof Map ? runtime.puppetOverlords : null;
	const expanded = (sideLists || []).map((list) =>
		Array.isArray(list) ? list.filter((c) => c?.id > 0).slice() : [],
	);
	/** @type {Array<{ id: number, sideIndex: number, sponsorId: number, role: "subject" | "overlord" }>} */
	const added = [];
	const children = buildSubjectChildrenMap(metaList, ovMap);
	if (children.size === 0) return { sides: expanded, added };

	const assigned = new Set();
	if (!opts.ignoreActiveSides && Array.isArray(runtime?.sides)) {
		for (const side of runtime.sides) {
			for (const c of side || []) {
				if (c?.id > 0) assigned.add(c.id | 0);
			}
		}
	}
	for (const list of expanded) {
		for (const c of list) assigned.add(c.id | 0);
	}

	const toEntry = (id) => {
		if (typeof opts.makeEntry === "function") {
			const e = opts.makeEntry(id);
			if (e) return e;
		}
		const m = metaList[id - 1];
		return {
			id,
			name: m?.name || `Country ${id}`,
			color: m?.color || "#888888",
			role: "OFFENSE",
			strategy: "BALANCED",
			buffState: m?.buffState || "none",
			overlordId: getDirectOverlordId(id, metaList, ovMap) || null,
		};
	};

	const tryAdd = (id, sideIdx, sponsorId, role) => {
		const cid = id | 0;
		if (cid <= 0 || assigned.has(cid)) return false;
		if (!metaList[cid - 1]) return false;
		assigned.add(cid);
		expanded[sideIdx].push(toEntry(cid));
		added.push({ id: cid, sideIndex: sideIdx, sponsorId, role });
		return true;
	};

	// Pass 1: Every listed country calls in its own direct & transitive subjects first.
	for (let s = 0; s < expanded.length; s++) {
		const seeds = expanded[s].slice();
		for (const c of seeds) {
			for (const subId of collectDescendants(c.id | 0, children)) {
				tryAdd(subId, s, c.id | 0, "subject");
			}
		}
	}

	// Pass 2: Any listed puppet whose sovereign root overlord is still neutral calls in
	// its root overlord (and remaining unassigned subjects of that overlord).
	for (let s = 0; s < expanded.length; s++) {
		const seeds = expanded[s].slice();
		for (const c of seeds) {
			const cid = c.id | 0;
			const root = resolveRootOverlord(cid, metaList, ovMap);
			if (root <= 0 || root === cid) continue;
			if (assigned.has(root)) continue;
			if (tryAdd(root, s, cid, "overlord")) {
				for (const subId of collectDescendants(root, children)) {
					tryAdd(subId, s, root, "subject");
				}
			}
		}
	}

	return { sides: expanded, added };
}

/**
 * Return neutral direct/transitive subject IDs (and neutral sovereign master + siblings if
 * `countryId` is a puppet) that should automatically enter a war alongside `countryId`.
 * @param {number} countryId
 * @param {{ countryMetadata?: any[], puppetOverlords?: Map<number, number> | null, sides?: any[][] }} runtime
 * @returns {number[]}
 */
export function collectRelatedPuppetIds(countryId, runtime) {
	const cid = countryId | 0;
	if (cid <= 0) return [];
	const { added } = expandPuppetCoalitions([[{ id: cid }]], runtime);
	return added.map((a) => a.id);
}

/**
 * Subtle rivalry weight hints on the Modern World 2026 map (`[isoA, isoB, weight, reason]`).
 * Pairs still obey all adjacency, truce, alliance, overlord, and recovery rules.
 * @type {readonly (readonly [string, string, number, string])[]}
 */
const CURATED_RIVALRIES = Object.freeze([
	["RU", "UA", 4.2, "Eastern frontier dispute"],
	["IN", "PK", 3.8, "Kashmir line of control"],
	["KP", "KR", 3.8, "Demilitarized zone clash"],
	["CN", "IN", 2.9, "Himalayan border standoff"],
	["AZ", "AM", 3.2, "Caucasus corridor dispute"],
	["TR", "SY", 2.7, "Northern border security zone"],
	["IL", "LB", 3.1, "Levant border escalation"],
	["IL", "SY", 2.6, "Golan frontier friction"],
	["ET", "ER", 2.8, "Red Sea access dispute"],
	["ET", "SO", 2.6, "Horn of Africa border tension"],
	["VE", "GY", 2.9, "Essequibo territorial claim"],
	["DZ", "MA", 2.7, "Maghreb frontier standoff"],
	["SD", "SS", 2.6, "Border oilfield dispute"],
	["CD", "RW", 2.8, "Great Lakes border clashes"],
	["PL", "BY", 2.4, "Suwalki & frontier alert"],
	["RU", "EE", 2.2, "Baltic frontier probing"],
	["RU", "LV", 2.2, "Baltic border alert"],
	["RU", "FI", 2.0, "Karelian frontier exercises"],
	["RU", "GE", 2.4, "Caucasus border pressure"],
	["CN", "VN", 2.2, "Southern frontier friction"],
	["TH", "KH", 2.3, "Border temple sector dispute"],
	["SA", "YE", 2.7, "Southern peninsula clashes"],
	["GR", "TR", 2.2, "Aegean & Thrace standoff"],
	["RS", "BA", 2.3, "Balkan border crisis"],
	["IR", "IQ", 2.2, "Cross-border strikes"],
	["IR", "PK", 2.3, "Balochistan frontier dispute"],
	["AF", "PK", 2.8, "Durand Line clashes"],
	["MM", "TH", 1.9, "Frontier spillover clashes"],
	["KG", "TJ", 2.4, "Fergana Valley water dispute"],
	["AR", "CL", 1.8, "Patagonian maritime friction"],
	["CO", "VE", 2.2, "Orinoco frontier buildup"],
	["EG", "SD", 2.1, "Halaib triangle dispute"],
	["LY", "TD", 2.0, "Saharan border incursion"],
	["US", "MX", 1.6, "Rio Grande security standoff"],
]);

const RIVALRY_LOOKUP = new Map();
for (const [a, b, weight, reason] of CURATED_RIVALRIES) {
	const key = a < b ? `${a}:${b}` : `${b}:${a}`;
	RIVALRY_LOOKUP.set(key, { weight, reason });
}

/**
 * Curated secondary overlapping territorial claims (`[claimantIso, targetIso, label, regionKeywords, weight]`).
 * Keeps `deJureMap` single-owner (zero per-cell RAM cost) while letting crises, peace conferences,
 * and the Nation Dossier reflect real-world overlapping territorial claims.
 * @type {readonly (readonly [string, string, string, readonly string[], number])[]}
 */
export const DISPUTED_CLAIMS = Object.freeze([
	[
		"CN",
		"TW",
		"Taiwan reunification claim",
		["taiwan", "taipei", "kaohsiung", "taichung", "tainan"],
		3.4,
	],
	[
		"KR",
		"KP",
		"Korean reunification claim",
		["pyongyang", "hamgyong", "pyongan", "hwanghae", "kangwon"],
		3.6,
	],
	[
		"KP",
		"KR",
		"Korean reunification claim",
		["seoul", "busan", "gyeonggi", "gangwon", "gyeongsang"],
		3.6,
	],
	[
		"RU",
		"UA",
		"Donbas & Black Sea claim",
		["donetsk", "luhansk", "crimea", "zaporizhzhia", "kherson", "donbas"],
		3.5,
	],
	[
		"UA",
		"RU",
		"Crimea & Donbas claim",
		["crimea", "sevastopol", "donetsk", "luhansk"],
		3.5,
	],
	["PK", "IN", "Jammu & Kashmir claim", ["kashmir", "jammu", "ladakh"], 3.4],
	[
		"IN",
		"PK",
		"Kashmir claim",
		["kashmir", "gilgit", "baltistan", "azad"],
		3.4,
	],
	[
		"CN",
		"IN",
		"Himalayan frontier claim",
		["arunachal", "ladakh", "aksai", "sikkim"],
		2.8,
	],
	[
		"IN",
		"CN",
		"Aksai Chin frontier claim",
		["aksai", "tibet", "xinjiang"],
		2.5,
	],
	["SY", "IL", "Golan Heights claim", ["golan", "quneitra", "north"], 2.8],
	[
		"VE",
		"GY",
		"Essequibo territorial claim",
		["essequibo", "barima", "cuyuni", "potaro", "pomeroon"],
		3.2,
	],
	["AR", "GB", "Malvinas / Falklands claim", ["falkland", "malvinas"], 2.4],
	[
		"MA",
		"DZ",
		"Western Sahara & Tindouf claim",
		["tindouf", "bechar", "sahara"],
		2.6,
	],
	[
		"AZ",
		"AM",
		"Zangezur corridor claim",
		["syunik", "zangezur", "tavush", "gegharkunik"],
		2.8,
	],
	[
		"RO",
		"MD",
		"Bessarabia reunification claim",
		["moldova", "chisinau", "bessarabia", "transnistria"],
		2.5,
	],
	[
		"RS",
		"XK",
		"Kosovo historical claim",
		["kosovo", "pristina", "mitrovica"],
		3.0,
	],
	[
		"ET",
		"ER",
		"Red Sea access claim",
		["assab", "red sea", "massawa", "debub"],
		2.6,
	],
	[
		"TR",
		"GR",
		"Aegean & Thrace claim",
		["aegean", "thrace", "lesbos", "chios", "rhodes", "evros"],
		2.3,
	],
	["JP", "RU", "Northern Territories claim", ["kuril", "sakhalin"], 2.4],
	[
		"SD",
		"SS",
		"Abyei border oilfield claim",
		["abyei", "unity", "upper nile", "hegleg"],
		2.6,
	],
	["SO", "ET", "Ogaden frontier claim", ["somali", "ogaden", "jigjiga"], 2.6],
	["EG", "SD", "Halaib Triangle claim", ["halaib", "red sea"], 2.3],
	[
		"AF",
		"PK",
		"Durand Line claim",
		["khyber", "pakhtunkhwa", "balochistan", "peshawar"],
		2.6,
	],
	[
		"GT",
		"BZ",
		"Belize territorial claim",
		["belize", "cayo", "toledo", "stann"],
		2.4,
	],
]);

/** Fast ISO-pair lookup for curated directional claims (`"CLAIMANT:TARGET"`). */
const CURATED_CLAIM_LOOKUP = new Map();
for (const [
	claimantIso,
	targetIso,
	label,
	regionKeywords,
	weight,
] of DISPUTED_CLAIMS) {
	CURATED_CLAIM_LOOKUP.set(`${claimantIso}:${targetIso}`, {
		claimantIso,
		targetIso,
		label,
		regionKeywords,
		weight,
	});
}

/** Historical / linguistic reunification pairs that integrate conquered territory faster. */
const REUNIFICATION_ISO_SET = new Set([
	"CN:TW",
	"KP:KR",
	"MD:RO",
	"CY:GR",
	"CY:TR",
	"AL:XK",
	"RS:XK",
	"GB:IE",
]);

/**
 * Estimate peacetime days required to integrate a conquered `origMeta` region into `ownerMeta`
 * core territory (`~5.5–7y` reunification pairs, `~6–8y` small border strips, `~9–16y` large conquests).
 * @param {any} ownerMeta
 * @param {any} origMeta
 * @param {number} cells
 * @returns {number}
 */
export function estimateIntegrationDays(ownerMeta, origMeta, cells) {
	const count = Math.max(1, Number(cells) || 1);
	const iA = isoOf(ownerMeta);
	const iB = isoOf(origMeta);
	const pair = iA && iB ? (iA < iB ? `${iA}:${iB}` : `${iB}:${iA}`) : "";
	if (pair && REUNIFICATION_ISO_SET.has(pair)) {
		return Math.round(clamp(1950 + count * 1.2, 1950, 2600));
	}
	if (count <= 60) {
		return Math.round(2190 + count * 11);
	}
	if (count <= 220) {
		return Math.round(2850 + (count - 60) * 8.5);
	}
	return Math.round(clamp(4210 + Math.sqrt(count - 220) * 105, 4210, 5950));
}

const GENERIC_CRISIS_REASONS = Object.freeze([
	"Border demarcation dispute",
	"Frontier military exercises",
	"Trade & transit blockade",
	"Cross-border artillery exchange",
	"Contested resource zone",
	"Diplomatic expulsion crisis",
]);

/** Canonical unordered key for two country IDs. */
export function pairKey(a, b) {
	const lo = Math.min(a, b);
	const hi = Math.max(a, b);
	return `${lo}:${hi}`;
}

/** Normalize an arbitrary pace string to a known pace key. */
export function normalizeLiveWorldPace(value, fallback = "balanced") {
	const key = String(value || "")
		.trim()
		.toLowerCase();
	if (Object.hasOwn(LIVE_WORLD_PACES, key)) return key;
	return Object.hasOwn(LIVE_WORLD_PACES, fallback) ? fallback : "balanced";
}

/** Map crisis progress `0..100` to its diplomatic escalation stage. */
export function crisisStageForProgress(progress) {
	if (progress >= 75) return "ULTIMATUM";
	if (progress >= 35) return "BUILDUP";
	return "FRICTION";
}

/** Human-readable crisis stage label. */
export function crisisStageLabel(stage) {
	if (stage === "ULTIMATUM") return "Ultimatum";
	if (stage === "BUILDUP") return "Buildup";
	return "Friction";
}

function isoOf(meta) {
	const raw =
		meta?.iso2 || meta?.iso_a2 || meta?.code || meta?.countryCode || "";
	const s = String(raw).trim().toUpperCase();
	return s.length === 2 ? s : "";
}

function clamp(v, lo, hi) {
	return Math.max(lo, Math.min(hi, v));
}

function shortTagForSide(countries) {
	if (!countries?.length) return "—";
	const first = countries[0];
	const code = isoOf(first);
	if (code) return countries.length > 1 ? `${code}+` : code;
	const rawName = String(first?.name || "?")
		.replace(/\([^)]*\)/g, "")
		.trim();
	const words = rawName
		.split(/[\s-]+/)
		.map((w) => w.replace(/[^A-Za-z]/g, ""))
		.filter(
			(w) => w && !["of", "the", "and", "de", "la"].includes(w.toLowerCase()),
		);
	let tag = "";
	if (words.length >= 3) {
		tag = words
			.slice(0, 3)
			.map((w) => w[0])
			.join("")
			.toUpperCase();
	} else if (words.length === 2) {
		tag = `${words[0][0]}${words[1].slice(0, 2)}`.toUpperCase();
	} else {
		tag = (words[0] || rawName.replace(/[^A-Za-z]/g, ""))
			.slice(0, 3)
			.toUpperCase();
	}
	return countries.length > 1 ? `${tag}+` : tag || "?";
}

/**
 * DOM-free coordinator for an always-live HOI4-style world simulation:
 * - Concurrent independent wars sharing `0..MAX_SIDES-1` with dynamic slot recycling
 * - Bilateral truces, post-war recovery windows, and de jure revanchism claims
 * - Multi-stage diplomatic crises (`FRICTION` -> `BUILDUP` -> `ULTIMATUM` -> `WAR`/`DEFUSED`)
 * - Lightweight standing peacetime garrisons that visibly redeploy toward contested borders
 *
 * @param {any} runtime Live application context getters
 * @param {{
 *   rng?: () => number,
 *   onSparkWar?: (crisis: any) => boolean | Promise<boolean>,
 *   onLaunchUprising?: (crisis: any) => boolean | Promise<boolean>,
 *   onIntegrateRegion?: (info: { ownerId: number, origId: number, ownerName: string, origName: string, cells: number, lat: number, lng: number }) => void,
 *   onPublishNews?: (item: any) => void,
 *   onBumpTension?: (delta: number) => void,
 *   onDecayTension?: (days: number, activeCrisisCount: number, activeWarCount: number) => void,
 *   onChange?: () => void,
 * }} [hooks]
 */
export function createLiveWorld(runtime, hooks = {}) {
	const rng = typeof hooks.rng === "function" ? hooks.rng : Math.random;
	let pace = "balanced";
	let enabled = true;
	let dayCount = 0;
	let nextWarId = 1;
	let nextCrisisId = 1;
	let lastCrisisSpawnDay = -999;
	let focusedWarId = null;

	/** @type {Map<number, any>} */
	const wars = new Map();
	/** @type {any[]} */
	let crises = [];
	/** @type {Map<string, { a: number, b: number, expiresDay: number, reason: string }>} */
	const truces = new Map();
	/** @type {Map<number, number>} */
	const recoveryUntilDay = new Map();
	/** @type {Array<{ headline: string, subhead: string, date: string, day: number }>} */
	let recentTreaties = [];
	/** @type {Map<string, { cells: number }>} */
	const revanchism = new Map();
	/** @type {Map<string, { ownerId: number, origId: number, cells: number, lat: number, lng: number }>} */
	const nonCoreHoldings = new Map();
	/** @type {Map<string, number>} */
	const integrationProgress = new Map();
	/** @type {Map<string, { claimantId: number, targetId: number, regionKeywords: string[], label: string, expiresDay: number }>} */
	const dynamicClaims = new Map();
	/** @type {Map<number, number>} */
	const cellCountCache = new Map();
	/** @type {Map<string, { lat: number, lng: number, aPoints: Array<[number, number]>, bPoints: Array<[number, number]>, sharedEdges: number }>} */
	const borderCache = new Map();
	let geographyDirty = true;
	let garrisonsDirty = true;

	/** @type {Array<{ countryId: number, baseLat: number, baseLng: number, prevLat: number, prevLng: number, curLat: number, curLng: number, targetLat: number, targetLng: number, kind: number, strength: number, isCapital: boolean, mobilizing: boolean, rank: number }>} */
	let garrisons = [];
	let packedScratch = new Float32Array(256 * 6);
	let packedU32Scratch = new Uint32Array(packedScratch.buffer);
	let combinedScratch = new Float32Array(512 * 6);

	const metaOf = (id) =>
		id > 0 ? runtime.countryMetadata?.[id - 1] || null : null;
	const nameOf = (id) => metaOf(id)?.name || `Country ${id}`;
	const maxSides = () => runtime.MAX_SIDES || 8;

	function emitChange() {
		hooks.onChange?.();
	}

	function currentScenarioIsoDate() {
		const d = runtime.gameTimeDate;
		if (!d?.year) return "2026-01-01";
		const m = String(d.month || 1).padStart(2, "0");
		const day = String(d.day || 1).padStart(2, "0");
		return `${d.year}-${m}-${day}`;
	}

	/** Estimate realistic standing + mobilizable manpower for a nation entering a war. */
	function estimateStandingManpower(countryId) {
		const meta = metaOf(countryId);
		if (!meta) return 22_000;
		const pop = Math.max(50_000, Number(meta.pop || meta.basePop || 0));
		const popCap = Math.max(20_000, pop * 0.0085);
		try {
			const profile = getCountryForceProfile(meta, currentScenarioIsoDate());
			const active = Number(profile?.activePersonnel || 0);
			const reserve = Number(profile?.reservePersonnel || 0);
			if (active > 0) {
				const raw = active * 0.85 + reserve * 0.18 + pop * 0.003;
				return Math.round(
					clamp(Math.min(raw, popCap * 1.4), 10_000, 1_400_000),
				);
			}
		} catch (_err) {
			// Fall back to population-scaled force size
		}
		return Math.round(clamp(pop * 0.007, 10_000, 1_100_000));
	}

	/** Compute active combatant country IDs across all registered wars & runtime.sides. */
	function getActiveCombatantIds() {
		const out = new Set();
		for (const side of runtime.sides || []) {
			for (const c of side || []) {
				if (c?.id > 0) out.add(c.id);
			}
		}
		for (const w of wars.values()) {
			for (const s of w.sideIndices) {
				for (const c of runtime.sides?.[s] || []) {
					if (c?.id > 0) out.add(c.id);
				}
			}
		}
		return out;
	}

	function areAlliedOrRelated(idA, idB) {
		if (idA === idB) return true;
		const mA = metaOf(idA);
		const mB = metaOf(idB);
		if (!mA || !mB) return false;
		const ovMap =
			runtime.puppetOverlords instanceof Map ? runtime.puppetOverlords : null;
		const rootA = resolveRootOverlord(idA, runtime.countryMetadata, ovMap);
		const rootB = resolveRootOverlord(idB, runtime.countryMetadata, ovMap);
		if (rootA > 0 && rootA === rootB) return true;
		if (Array.isArray(mA.allies) && mA.allies.includes(idB)) return true;
		if (Array.isArray(mB.allies) && mB.allies.includes(idA)) return true;
		return false;
	}

	function isPuppet(id) {
		const ovMap =
			runtime.puppetOverlords instanceof Map ? runtime.puppetOverlords : null;
		return getDirectOverlordId(id, runtime.countryMetadata, ovMap) > 0;
	}

	function hasActiveTruce(idA, idB) {
		const rec = truces.get(pairKey(idA, idB));
		return Boolean(rec && rec.expiresDay > dayCount);
	}

	function isInCrisis(countryId) {
		return crises.some(
			(c) => c.aggressorId === countryId || c.targetId === countryId,
		);
	}

	function markGeographyDirty() {
		geographyDirty = true;
		garrisonsDirty = true;
	}

	/**
	 * Strided single pass over `worldControlMap` to refresh country cell counts,
	 * shared-border sample points, and de jure revanchism claims. Runs only on load
	 * or after a peace treaty changes borders (~3-8 ms on a 2400x1200 grid).
	 */
	function rebuildGeographyCache() {
		geographyDirty = false;
		cellCountCache.clear();
		borderCache.clear();
		revanchism.clear();
		nonCoreHoldings.clear();

		const ctrl = runtime.worldControlMap;
		const land = runtime.landMask;
		const deJure = runtime.deJureMap;
		const w = runtime.gridWidth | 0;
		const h = runtime.gridHeight | 0;
		if (!ctrl?.length || !w || !h) return;

		const total = Math.min(ctrl.length, w * h);
		const stride = total > 800_000 ? 2 : 1;
		const stepLng = 360 / w;
		const stepLat = 180 / h;
		const wraps = (runtime.worldWidthDeg ?? 360) >= 359;

		/** @type {Map<string, { latSum: number, lngSum: number, sinSum: number, cosSum: number, count: number, aPoints: Array<[number, number]>, bPoints: Array<[number, number]>, lo: number }>} */
		const acc = new Map();
		/** @type {Map<string, { ownerId: number, origId: number, cells: number, latSum: number, sinSum: number, cosSum: number, samples: number }>} */
		const ncAcc = new Map();

		for (let y = 0; y < h; y += stride) {
			const row = y * w;
			const lat = (y + 0.5) * stepLat - 90;
			const hasDown = y + stride < h;
			for (let x = 0; x < w; x += stride) {
				const idx = row + x;
				if (land && land[idx] === 0) continue;
				const id1 = ctrl[idx];
				if (!(id1 > 0)) continue;
				const weightCells = stride * stride;
				cellCountCache.set(id1, (cellCountCache.get(id1) || 0) + weightCells);

				if (deJure?.length >= total) {
					const dj = deJure[idx];
					if (dj > 0 && dj !== id1) {
						const rKey = `${dj}:${id1}`;
						const prev = revanchism.get(rKey);
						if (prev) prev.cells += weightCells;
						else revanchism.set(rKey, { cells: weightCells });

						const ncKey = `${id1}:${dj}`;
						let nc = ncAcc.get(ncKey);
						if (!nc) {
							nc = {
								ownerId: id1,
								origId: dj,
								cells: 0,
								latSum: 0,
								sinSum: 0,
								cosSum: 0,
								samples: 0,
							};
							ncAcc.set(ncKey, nc);
						}
						const lng = (x + 0.5) * stepLng - 180;
						const rad = (lng * Math.PI) / 180;
						nc.cells += weightCells;
						nc.latSum += lat;
						nc.sinSum += Math.sin(rad);
						nc.cosSum += Math.cos(rad);
						nc.samples++;
					}
				}

				const rx = x + stride < w ? x + stride : wraps ? 0 : -1;
				const nList = [];
				if (rx >= 0) nList.push(row + rx);
				if (hasDown) nList.push((y + stride) * w + x);

				for (let ni = 0; ni < nList.length; ni++) {
					const nIdx = nList[ni];
					if (land && land[nIdx] === 0) continue;
					const id2 = ctrl[nIdx];
					if (!(id2 > 0) || id2 === id1) continue;
					const lo = id1 < id2 ? id1 : id2;
					const hi = id1 < id2 ? id2 : id1;
					const key = `${lo}:${hi}`;
					let rec = acc.get(key);
					if (!rec) {
						rec = {
							latSum: 0,
							lngSum: 0,
							sinSum: 0,
							cosSum: 0,
							count: 0,
							aPoints: [],
							bPoints: [],
							lo,
						};
						acc.set(key, rec);
					}
					const lng = (x + 0.5) * stepLng - 180;
					const rad = (lng * Math.PI) / 180;
					rec.latSum += lat;
					rec.sinSum += Math.sin(rad);
					rec.cosSum += Math.cos(rad);
					rec.count++;

					// Keep up to 16 well-distributed border sample points on each country's side.
					if (
						rec.aPoints.length < 16 &&
						(rec.count === 1 || rec.count % 5 === 0)
					) {
						const nx = nIdx % w;
						const ny = (nIdx - nx) / w;
						const nLat = (ny + 0.5) * stepLat - 90;
						const nLng = (nx + 0.5) * stepLng - 180;
						if (id1 === lo) {
							rec.aPoints.push([lat, lng]);
							rec.bPoints.push([nLat, nLng]);
						} else {
							rec.aPoints.push([nLat, nLng]);
							rec.bPoints.push([lat, lng]);
						}
					}
				}
			}
		}

		for (const [key, rec] of acc) {
			if (rec.count < 2) continue;
			const lat = rec.latSum / rec.count;
			const lng = (Math.atan2(rec.sinSum, rec.cosSum) * 180) / Math.PI;
			borderCache.set(key, {
				lat,
				lng,
				aPoints: rec.aPoints,
				bPoints: rec.bPoints,
				sharedEdges: rec.count,
			});
		}

		for (const [ncKey, nc] of ncAcc) {
			if (nc.samples <= 0) continue;
			const lat = nc.latSum / nc.samples;
			const lng = (Math.atan2(nc.sinSum, nc.cosSum) * 180) / Math.PI;
			nonCoreHoldings.set(ncKey, {
				ownerId: nc.ownerId,
				origId: nc.origId,
				cells: nc.cells,
				lat,
				lng,
			});
		}
		for (const key of integrationProgress.keys()) {
			if (!nonCoreHoldings.has(key)) integrationProgress.delete(key);
		}
	}

	/** Build an uppercase ISO-2 -> countryId lookup from current metadata. */
	function buildIsoToIdMap() {
		const map = new Map();
		const list = runtime.countryMetadata || [];
		for (let i = 0; i < list.length; i++) {
			const meta = list[i];
			if (!meta) continue;
			const code = isoOf(meta);
			if (code) map.set(code, (meta.id || i + 1) | 0);
		}
		return map;
	}

	/**
	 * Record a dynamic post-treaty territorial claim (e.g., lost border provinces) for ~15 years.
	 * @param {number} claimantId
	 * @param {number} targetId
	 * @param {string[]} [regionNames]
	 * @param {string} [label]
	 * @param {number} [durationDays]
	 */
	function recordDynamicClaim(
		claimantId,
		targetId,
		regionNames = [],
		label = "",
		durationDays = 5475,
	) {
		const cId = claimantId | 0;
		const tId = targetId | 0;
		if (!(cId > 0) || !(tId > 0) || cId === tId) return false;
		const cleanKeywords = [];
		for (const raw of Array.isArray(regionNames) ? regionNames : []) {
			const norm = String(raw || "")
				.trim()
				.toLowerCase();
			if (norm.length >= 2 && !cleanKeywords.includes(norm)) {
				cleanKeywords.push(norm);
			}
		}
		const key = `${cId}:${tId}`;
		const prev = dynamicClaims.get(key);
		const mergedKeywords = prev ? prev.regionKeywords.slice() : [];
		for (const kw of cleanKeywords) {
			if (!mergedKeywords.includes(kw)) mergedKeywords.push(kw);
		}
		const resolvedLabel =
			label ||
			(mergedKeywords.length > 0
				? `Claim on ${regionNames[0] || mergedKeywords[0]}`
				: `Territorial claim against ${nameOf(tId)}`);
		dynamicClaims.set(key, {
			claimantId: cId,
			targetId: tId,
			regionKeywords: mergedKeywords.slice(0, 12),
			label: resolvedLabel,
			expiresDay: Math.max(prev?.expiresDay || 0, dayCount + durationDays),
		});
		emitChange();
		return true;
	}

	/** Look up an active secondary claim (dynamic or curated) directed from `claimantId` -> `targetId`. */
	function findDirectionalClaim(claimantId, targetId) {
		const dyn = dynamicClaims.get(`${claimantId}:${targetId}`);
		if (dyn && dyn.expiresDay > dayCount) {
			return {
				claimant: claimantId,
				target: targetId,
				label: dyn.label,
				regionKeywords: dyn.regionKeywords,
				weight: 2.9,
				source: "dynamic",
			};
		}
		const iA = isoOf(metaOf(claimantId));
		const iB = isoOf(metaOf(targetId));
		if (iA && iB) {
			const cur = CURATED_CLAIM_LOOKUP.get(`${iA}:${iB}`);
			if (cur) {
				return {
					claimant: claimantId,
					target: targetId,
					label: cur.label,
					regionKeywords: [...cur.regionKeywords],
					weight: cur.weight,
					source: "curated",
				};
			}
		}
		return null;
	}

	/**
	 * Return all active secondary claims (curated + dynamic) resolved to live country IDs.
	 * Consumed by `runPeaceConference` and the Nation Dossier.
	 */
	function getActiveClaims() {
		const out = [];
		const seen = new Set();
		for (const dyn of dynamicClaims.values()) {
			if (dyn.expiresDay <= dayCount) continue;
			if (areAlliedOrRelated(dyn.claimantId, dyn.targetId)) continue;
			const key = `${dyn.claimantId}:${dyn.targetId}`;
			seen.add(key);
			out.push({
				claimant: dyn.claimantId,
				target: dyn.targetId,
				label: dyn.label,
				regionKeywords: dyn.regionKeywords.slice(),
				weight: 2.9,
				source: "dynamic",
			});
		}
		const isoToId = buildIsoToIdMap();
		for (const [
			claimantIso,
			targetIso,
			label,
			regionKeywords,
			weight,
		] of DISPUTED_CLAIMS) {
			const cId = isoToId.get(claimantIso) || 0;
			const tId = isoToId.get(targetIso) || 0;
			if (!(cId > 0) || !(tId > 0) || cId === tId) continue;
			if (areAlliedOrRelated(cId, tId)) continue;
			const key = `${cId}:${tId}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({
				claimant: cId,
				target: tId,
				label,
				regionKeywords: [...regionKeywords],
				weight,
				source: "curated",
			});
		}
		return out;
	}

	/** Flip all conquered cells belonging to `(ownerId, origId)` into `ownerId` de jure cores. */
	function completeIntegration(holding) {
		const { ownerId, origId, cells, lat, lng } = holding;
		const ctrl = runtime.worldControlMap;
		const deJure = runtime.deJureMap;
		const w = runtime.gridWidth | 0;
		const h = runtime.gridHeight | 0;
		const total = Math.min(ctrl?.length || 0, deJure?.length || 0, w * h);
		let flipped = 0;
		for (let i = 0; i < total; i++) {
			if (ctrl[i] === ownerId && deJure[i] === origId) {
				deJure[i] = ownerId;
				flipped++;
			}
		}
		const key = `${ownerId}:${origId}`;
		integrationProgress.delete(key);
		nonCoreHoldings.delete(key);
		revanchism.delete(`${origId}:${ownerId}`);

		// Cancel any brewing separatist crisis for this now-integrated homeland.
		crises = crises.filter(
			(c) =>
				!(c.isSeparatist && c.targetId === ownerId && c.aggressorId === origId),
		);

		const ownerName = nameOf(ownerId);
		const origName = nameOf(origId);
		hooks.onIntegrateRegion?.({
			ownerId,
			origId,
			ownerName,
			origName,
			cells: flipped || cells,
			lat,
			lng,
		});
		hooks.onPublishNews?.({
			kind: "diplomacy",
			major: false,
			lat,
			lng,
			headline: `${ownerName} integrates former ${origName} lands`,
			subhead: `Administrative integration complete; region is now ${ownerName} core territory.`,
		});
		markGeographyDirty();
	}

	/** Advance peacetime multi-year coring for all non-core conquered holdings. */
	function advanceIntegration(busy) {
		if (nonCoreHoldings.size === 0) return;
		const completed = [];
		for (const [key, holding] of nonCoreHoldings) {
			if (busy.has(holding.ownerId)) continue;
			const midUprising = crises.some(
				(c) =>
					c.isSeparatist &&
					c.targetId === holding.ownerId &&
					c.aggressorId === holding.origId,
			);
			if (midUprising) continue;
			const nextDays = (integrationProgress.get(key) || 0) + 1;
			integrationProgress.set(key, nextDays);
			const neededDays = estimateIntegrationDays(
				metaOf(holding.ownerId),
				metaOf(holding.origId),
				holding.cells,
			);
			if (nextDays >= neededDays) {
				completed.push(holding);
			}
		}
		for (const holding of completed) {
			completeIntegration(holding);
		}
	}

	/**
	 * Pick an overextended or distracted occupier holding large uncored territory of an annexed
	 * nation (`< 8` cells remaining) for a separatist / liberation crisis.
	 */
	function pickSeparatistCandidate({ force = false } = {}) {
		if (geographyDirty) rebuildGeographyCache();
		if (nonCoreHoldings.size === 0) return null;
		const busy = getActiveCombatantIds();
		const tension = Number(runtime.geopolitics?.tension || 0);

		/** @type {Map<number, number>} */
		const totalNonCoreByOwner = new Map();
		for (const h of nonCoreHoldings.values()) {
			totalNonCoreByOwner.set(
				h.ownerId,
				(totalNonCoreByOwner.get(h.ownerId) || 0) + h.cells,
			);
		}

		const candidates = [];
		for (const [key, h] of nonCoreHoldings) {
			const minCells = force ? 12 : 45;
			if (h.cells < minCells) continue;
			// Only wiped-out or nearly vanished nations launch liberation uprisings;
			// living neighbors already fight regular revanchist wars across the border.
			if ((cellCountCache.get(h.origId) || 0) >= 8) continue;
			if (busy.has(h.origId)) continue;
			if (isInCrisis(h.origId)) continue;
			if (crises.some((c) => c.isSeparatist && c.targetId === h.ownerId)) {
				continue;
			}
			if (!force && hasActiveTruce(h.origId, h.ownerId)) continue;
			if (!metaOf(h.origId)?.name || !metaOf(h.ownerId)?.name) continue;

			const neededDays = estimateIntegrationDays(
				metaOf(h.ownerId),
				metaOf(h.origId),
				h.cells,
			);
			const progressFrac = clamp(
				(integrationProgress.get(key) || 0) / Math.max(1, neededDays),
				0,
				1,
			);
			if (!force && progressFrac >= 0.82) continue;

			const ownerTotal = Math.max(1, cellCountCache.get(h.ownerId) || 1);
			const nonCoreShare =
				(totalNonCoreByOwner.get(h.ownerId) || 0) / ownerTotal;
			const occupierBusy = busy.has(h.ownerId);
			const vulnerable =
				force || occupierBusy || nonCoreShare >= 0.25 || tension >= 65;
			if (!vulnerable) continue;

			// Need capacity to start either a fresh war (2 free slots) or open a second front (1 free slot / existing enemy side).
			if (!occupierBusy && getFreeSideSlots().length < 2) {
				continue;
			}

			const weight =
				Math.sqrt(h.cells) *
				(1.15 - progressFrac) *
				(occupierBusy ? 2.4 : 1.0) *
				(1 + nonCoreShare * 1.4);
			candidates.push({
				rebelId: h.origId,
				occupierId: h.ownerId,
				cells: h.cells,
				lat: h.lat,
				lng: h.lng,
				weight,
				reason: `${nameOf(h.origId)} independence uprising`,
			});
		}

		if (!candidates.length) return null;
		let totalWeight = 0;
		for (const c of candidates) totalWeight += c.weight;
		let roll = rng() * totalWeight;
		for (const c of candidates) {
			roll -= c.weight;
			if (roll <= 0) return c;
		}
		return candidates[candidates.length - 1];
	}

	/** Spawn a brewing separatist / liberation crisis inside an overextended occupier. */
	function spawnSeparatistCrisis({
		initialProgress = 14,
		announce = true,
		force = false,
	} = {}) {
		const pick = pickSeparatistCandidate({ force });
		if (!pick) return null;
		const progress = clamp(initialProgress, 1, 95);
		const stage = crisisStageForProgress(progress);
		const crisis = {
			id: nextCrisisId++,
			aggressorId: pick.rebelId,
			targetId: pick.occupierId,
			aggressorName: nameOf(pick.rebelId),
			targetName: nameOf(pick.occupierId),
			progress,
			stage,
			lastStage: stage,
			reason: pick.reason,
			isRevanchist: true,
			isSeparatist: true,
			borderLat: pick.lat,
			borderLng: pick.lng,
			aggressorPoints: [[pick.lat, pick.lng]],
			targetPoints: [[pick.lat, pick.lng]],
			startedDay: dayCount,
			escalated: false,
		};
		crises.push(crisis);
		lastCrisisSpawnDay = dayCount;
		refreshGarrisonTargets();
		hooks.onBumpTension?.(0.9);
		if (announce) {
			hooks.onPublishNews?.({
				kind: "crisis",
				major: false,
				lat: crisis.borderLat,
				lng: crisis.borderLng,
				headline: `${crisis.aggressorName} unrest flares inside ${crisis.targetName}`,
				subhead: `Underground resistance organizes across unintegrated ${crisis.aggressorName} lands.`,
			});
		}
		emitChange();
		return crisis;
	}

	function getIntegrationStatus(ownerId) {
		if (geographyDirty) rebuildGeographyCache();
		const totalCells = cellCountCache.get(ownerId) || 0;
		const groups = [];
		let unintegratedCells = 0;
		for (const [key, h] of nonCoreHoldings) {
			if (h.ownerId !== ownerId) continue;
			const neededDays = estimateIntegrationDays(
				metaOf(ownerId),
				metaOf(h.origId),
				h.cells,
			);
			const doneDays = integrationProgress.get(key) || 0;
			const progressPct = Math.round(
				clamp((doneDays / Math.max(1, neededDays)) * 100, 0, 99),
			);
			unintegratedCells += h.cells;
			groups.push({
				origId: h.origId,
				origName: nameOf(h.origId),
				cells: h.cells,
				progressPct,
				daysRemaining: Math.max(0, neededDays - doneDays),
			});
		}
		groups.sort((a, b) => b.cells - a.cells);
		const unintegratedPct =
			totalCells > 0
				? clamp(Math.round((unintegratedCells / totalCells) * 100), 0, 100)
				: 0;
		return {
			totalCells,
			unintegratedCells,
			unintegratedPct,
			groups,
		};
	}

	function getBorderInfo(idA, idB) {
		if (geographyDirty) rebuildGeographyCache();
		const lo = Math.min(idA, idB);
		const key = pairKey(idA, idB);
		const rec = borderCache.get(key);
		if (!rec) return null;
		return idA === lo
			? {
					lat: rec.lat,
					lng: rec.lng,
					aggressorPoints: rec.aPoints,
					targetPoints: rec.bPoints,
					sharedEdges: rec.sharedEdges,
				}
			: {
					lat: rec.lat,
					lng: rec.lng,
					aggressorPoints: rec.bPoints,
					targetPoints: rec.aPoints,
					sharedEdges: rec.sharedEdges,
				};
	}

	/** Build crisp, proportional standing peacetime garrisons for every sovereign nation. */
	function rebuildGarrisons() {
		garrisonsDirty = false;
		if (geographyDirty) rebuildGeographyCache();
		const next = [];
		const metaList = runtime.countryMetadata || [];
		const cities = runtime.cities || [];

		/** @type {Map<number, any[]>} */
		const citiesByOwner = new Map();
		for (const city of cities) {
			const oid = city?.ownerId || 0;
			if (
				!(oid > 0) ||
				!Number.isFinite(city.lat) ||
				!Number.isFinite(city.lng)
			)
				continue;
			let list = citiesByOwner.get(oid);
			if (!list) {
				list = [];
				citiesByOwner.set(oid, list);
			}
			list.push(city);
		}
		for (const list of citiesByOwner.values()) {
			list.sort((a, b) => {
				if (Boolean(b.isCapital) !== Boolean(a.isCapital)) {
					return b.isCapital ? 1 : -1;
				}
				return (b.pop || 0) - (a.pop || 0);
			});
		}

		// Preserve smoothed animated positions across refreshes when the same rank exists.
		const prevByKey = new Map();
		for (const g of garrisons) {
			prevByKey.set(`${g.countryId}:${g.rank}`, g);
		}

		for (let i = 0; i < metaList.length; i++) {
			const meta = metaList[i];
			const cid = meta?.id || i + 1;
			if (!meta?.name) continue;
			const cells = cellCountCache.get(cid) || 0;
			if (cells < 4) continue;

			const pop = Math.max(0, Number(meta.pop || meta.basePop || 0));
			const manpower = estimateStandingManpower(cid);
			let count = 1;
			if (manpower >= 900_000 || pop >= 120_000_000) count = 5;
			else if (manpower >= 400_000 || pop >= 50_000_000) count = 4;
			else if (manpower >= 160_000 || pop >= 20_000_000) count = 3;
			else if (manpower >= 60_000 || pop >= 6_000_000) count = 2;

			const ownedCities = citiesByOwner.get(cid) || [];
			const selected = [];
			const minDegSq = count >= 4 ? 5.5 : 2.2;
			for (const city of ownedCities) {
				if (selected.length >= count) break;
				const tooClose =
					selected.length > 0 &&
					selected.some(
						(s) => (s.lat - city.lat) ** 2 + (s.lng - city.lng) ** 2 < minDegSq,
					);
				if (tooClose) continue;
				selected.push(city);
			}
			// Top up with remaining cities if distance filter left too few.
			if (selected.length < count) {
				for (const city of ownedCities) {
					if (selected.length >= count) break;
					if (!selected.includes(city)) selected.push(city);
				}
			}

			// Fallback to country bounds centroid if the nation has no city record.
			if (selected.length === 0) {
				const b = runtime.countryBounds?.get?.(cid);
				if (b && Number.isFinite(b.minLat) && Number.isFinite(b.maxLat)) {
					selected.push({
						lat: (b.minLat + b.maxLat) * 0.5,
						lng: (b.minLng + b.maxLng) * 0.5,
						isCapital: true,
					});
				}
			}

			for (let r = 0; r < selected.length; r++) {
				const pt = selected[r];
				// Varied NATO silhouettes: capital HQ/infantry, armored corps, artillery group.
				const kind =
					r === 0
						? 0
						: r === 1 && manpower >= 120_000
							? 1
							: r === 2 && manpower >= 220_000
								? 2
								: r === 3
									? 1
									: 0;
				const prev = prevByKey.get(`${cid}:${r}`);
				const curLat = prev ? prev.curLat : pt.lat;
				const curLng = prev ? prev.curLng : pt.lng;
				next.push({
					countryId: cid,
					baseLat: pt.lat,
					baseLng: pt.lng,
					prevLat: curLat,
					prevLng: curLng,
					curLat,
					curLng,
					targetLat: pt.lat,
					targetLng: pt.lng,
					kind,
					strength: r === 0 ? 1.0 : 0.85,
					isCapital: Boolean(pt.isCapital || r === 0),
					mobilizing: false,
					rank: r,
				});
			}
		}

		garrisons = next;
		refreshGarrisonTargets();
	}

	/** Point mobilizing nations' garrisons toward their contested crisis frontier. */
	function refreshGarrisonTargets() {
		/** @type {Map<number, { points: Array<[number, number]>, fallback: [number, number], pull: number }>} */
		const mobilization = new Map();
		for (const crisis of crises) {
			if (crisis.stage === "FRICTION" && crisis.progress < 25) continue;
			const pull =
				crisis.stage === "ULTIMATUM"
					? 0.94
					: crisis.stage === "BUILDUP"
						? 0.45 + ((crisis.progress - 35) / 40) * 0.45
						: 0.25;
			mobilization.set(crisis.aggressorId, {
				points: crisis.aggressorPoints || [],
				fallback: [crisis.borderLat, crisis.borderLng],
				pull: clamp(pull, 0.2, 0.96),
			});
			mobilization.set(crisis.targetId, {
				points: crisis.targetPoints || [],
				fallback: [crisis.borderLat, crisis.borderLng],
				pull: clamp(pull * 0.88, 0.15, 0.92),
			});
		}

		for (const g of garrisons) {
			const mob = mobilization.get(g.countryId);
			if (!mob) {
				g.targetLat = g.baseLat;
				g.targetLng = g.baseLng;
				g.mobilizing = false;
				continue;
			}
			const pts = mob.points;
			const goal =
				pts.length > 0 ? pts[(g.rank * 3) % pts.length] : mob.fallback;
			let dLng = goal[1] - g.baseLng;
			if (dLng > 180) dLng -= 360;
			else if (dLng < -180) dLng += 360;
			// Keep one subtle fraction behind the exact border seam so opposing flags sit cleanly face-to-face.
			const frac = g.rank === 0 && pts.length > 1 ? mob.pull * 0.82 : mob.pull;
			g.targetLat = g.baseLat + (goal[0] - g.baseLat) * frac;
			let lng = g.baseLng + dLng * frac;
			if (lng > 180) lng -= 360;
			else if (lng < -180) lng += 360;
			g.targetLng = lng;
			g.mobilizing = true;
		}
	}

	/** Smoothly animate standing garrisons toward their base cities or crisis frontiers. */
	function stepAnimation(dtSec) {
		if (garrisonsDirty) rebuildGarrisons();
		if (!garrisons.length) return false;
		const speed = Math.max(0.5, Number(runtime.simSpeed || 1));
		const alpha = clamp(dtSec * (0.9 + speed * 0.35), 0.02, 0.35);
		let moved = false;
		for (const g of garrisons) {
			g.prevLat = g.curLat;
			g.prevLng = g.curLng;
			const dLat = g.targetLat - g.curLat;
			let dLng = g.targetLng - g.curLng;
			if (dLng > 180) dLng -= 360;
			else if (dLng < -180) dLng += 360;
			if (Math.abs(dLat) > 0.002 || Math.abs(dLng) > 0.002) {
				g.curLat += dLat * alpha;
				g.curLng += dLng * alpha;
				if (g.curLng > 180) g.curLng -= 360;
				else if (g.curLng < -180) g.curLng += 360;
				moved = true;
			} else {
				g.curLat = g.targetLat;
				g.curLng = g.targetLng;
			}
		}
		return moved;
	}

	/**
	 * Pack peacetime garrisons (excluding active wartime countries) into the 6-float
	 * GPU instanced unit buffer layout used by `WebGLMapRenderer.uploadUnits`.
	 */
	function getPackedGarrisons(combatantIds = null) {
		if (!enabled) return new Float32Array(0);
		if (garrisonsDirty) rebuildGarrisons();
		if (!garrisons.length) return new Float32Array(0);

		const busy = combatantIds || getActiveCombatantIds();
		const needed = garrisons.length * 6;
		if (packedScratch.length < needed) {
			packedScratch = new Float32Array(Math.max(needed, 512 * 6));
			packedU32Scratch = new Uint32Array(packedScratch.buffer);
		}
		let out = 0;
		for (let i = 0; i < garrisons.length; i++) {
			const g = garrisons[i];
			if (busy.has(g.countryId)) continue;
			const flags =
				UNIT_FLAG_PEACETIME | (g.mobilizing ? UNIT_FLAG_MOBILIZING : 0);
			const bits =
				(g.countryId & 0xffff) |
				((PEACETIME_SIDE_SENTINEL & 0xf) << 16) |
				((flags & 0x7f) << 20) |
				((g.kind & 0x3) << 27) |
				((7 & 0x7) << 29);
			packedScratch[out] = g.prevLng;
			packedScratch[out + 1] = g.prevLat;
			packedScratch[out + 2] = g.curLng;
			packedScratch[out + 3] = g.curLat;
			packedU32Scratch[out + 4] = bits >>> 0;
			packedScratch[out + 5] = g.strength;
			out += 6;
		}
		return packedScratch.subarray(0, out);
	}

	/** Merge active WASM wartime units and peaceful nations' garrisons into one GPU buffer. */
	function mergeWithWasmUnits(wasmUnits, combatantIds = null) {
		const peace = getPackedGarrisons(combatantIds);
		const wLen = wasmUnits ? Math.floor(wasmUnits.length / 6) * 6 : 0;
		const pLen = peace.length;
		if (pLen === 0) return wasmUnits || new Float32Array(0);
		if (wLen === 0) return peace;
		const total = wLen + pLen;
		if (combinedScratch.length < total) {
			combinedScratch = new Float32Array(Math.max(total, 1024 * 6));
		}
		// Draw peacetime garrisons first so active wartime NATO counters sit cleanly on top.
		combinedScratch.set(peace, 0);
		combinedScratch.set(wasmUnits.subarray(0, wLen), pLen);
		return combinedScratch.subarray(0, total);
	}

	function getFreeSideSlots() {
		const used = new Set();
		const limit = maxSides();
		for (const w of wars.values()) {
			for (const s of w.sideIndices) {
				if (s >= 0 && s < limit) used.add(s);
			}
		}
		const sides = runtime.sides || [];
		for (let s = 0; s < Math.min(sides.length, limit); s++) {
			if ((sides[s]?.length || 0) > 0) used.add(s);
		}
		const free = [];
		for (let s = 0; s < limit; s++) {
			if (!used.has(s)) free.push(s);
		}
		return free;
	}

	function allocateWarSides(count = 2) {
		const free = getFreeSideSlots();
		if (free.length < count) return null;
		return free.slice(0, count);
	}

	function buildWarLabel(sideIndices, flashpointId = null) {
		const names = [];
		const tags = [];
		for (const s of sideIndices) {
			const list = runtime.sides?.[s] || [];
			if (!list.length) continue;
			const desc = getSideDescriptor(list, {
				flashpointId: flashpointId || undefined,
				sideIndex: s,
			});
			names.push(desc.shortName || desc.name);
			tags.push(shortTagForSide(list));
		}
		return {
			name: names.length >= 2 ? names.join(" vs ") : names[0] || "Conflict",
			shortLabel: tags.length >= 2 ? tags.join("–") : tags[0] || "WAR",
		};
	}

	function registerWar(info) {
		const sideIndices = [...(info.sideIndices || [])].filter(
			(s) => Number.isInteger(s) && s >= 0 && s < maxSides(),
		);
		let sideMask = 0;
		for (const s of sideIndices) sideMask |= 1 << s;
		const labels = buildWarLabel(sideIndices, info.flashpointId);
		const warId = nextWarId++;
		const initialCombatants = (info.initialCombatants || []).map((c) => ({
			id: c.id,
			name: c.name || nameOf(c.id),
			sideIndex: c.sideIndex,
		}));
		const war = {
			id: warId,
			name: info.name || labels.name,
			shortLabel: info.shortLabel || labels.shortLabel,
			sideIndices,
			sideMask,
			startDay: dayCount,
			startDate: info.startDate || currentScenarioIsoDate(),
			startTick: info.startTick ?? (runtime._simTickCount || 0),
			flashpointId: info.flashpointId || null,
			isAutonomous: Boolean(info.isAutonomous),
			colorA:
				info.colorA ||
				runtime.sideColors?.[sideIndices[0]] ||
				"rgba(210,80,70,1)",
			colorB:
				info.colorB ||
				runtime.sideColors?.[sideIndices[1]] ||
				"rgba(70,130,220,1)",
			initialCombatants,
			biggestPocket: null,
			borderLat: info.borderLat ?? null,
			borderLng: info.borderLng ?? null,
		};
		wars.set(warId, war);

		// Cancel any brewing bilateral crises involving nations that just entered this war,
		// while preserving separatist rebellions targeting a newly-distracted occupier.
		const entered = new Set(initialCombatants.map((c) => c.id));
		for (const s of sideIndices) {
			for (const c of runtime.sides?.[s] || []) {
				if (c?.id > 0) entered.add(c.id);
			}
		}
		crises = crises.filter((c) => {
			if (entered.has(c.aggressorId)) return false;
			if (entered.has(c.targetId)) return Boolean(c.isSeparatist);
			return true;
		});
		refreshGarrisonTargets();

		if (focusedWarId == null || !wars.has(focusedWarId) || !info.isAutonomous) {
			focusedWarId = warId;
		}
		emitChange();
		return war;
	}

	function findWarBySide(sideIdx) {
		for (const w of wars.values()) {
			if (w.sideIndices.includes(sideIdx)) return w;
		}
		return null;
	}

	function findWarByMask(sideMask) {
		const mask = sideMask & 0xff;
		for (const w of wars.values()) {
			if ((w.sideMask & mask) !== 0) return w;
		}
		return null;
	}

	function syncWarName(warId) {
		const w = wars.get(warId);
		if (!w) return;
		const labels = buildWarLabel(w.sideIndices, w.flashpointId);
		if (labels.name) w.name = labels.name;
		if (labels.shortLabel) w.shortLabel = labels.shortLabel;
		emitChange();
	}

	function unregisterWar(
		warId,
		{
			combatants = null,
			headline = "",
			subhead = "",
			date = "",
			truceDays = 270,
			recoveryDays = 85,
			reason = "Peace treaty",
		} = {},
	) {
		const war = wars.get(warId);
		if (!war) return null;
		wars.delete(warId);

		const list =
			Array.isArray(combatants) && combatants.length
				? combatants
				: war.initialCombatants;
		for (let i = 0; i < list.length; i++) {
			const a = list[i];
			const aId = a?.id || 0;
			const aSide = a?.side ?? a?.sideIndex ?? -1;
			if (!(aId > 0)) continue;
			recoveryUntilDay.set(
				aId,
				Math.max(recoveryUntilDay.get(aId) || 0, dayCount + recoveryDays),
			);
			for (let j = i + 1; j < list.length; j++) {
				const b = list[j];
				const bId = b?.id || 0;
				const bSide = b?.side ?? b?.sideIndex ?? -1;
				if (!(bId > 0) || bId === aId || aSide === bSide) continue;
				const key = pairKey(aId, bId);
				truces.set(key, {
					a: Math.min(aId, bId),
					b: Math.max(aId, bId),
					expiresDay: dayCount + truceDays,
					reason,
				});
			}
		}

		if (headline) {
			recentTreaties.unshift({
				headline,
				subhead,
				date: date || currentScenarioIsoDate(),
				day: dayCount,
			});
			if (recentTreaties.length > 8) recentTreaties.length = 8;
		}

		if (focusedWarId === warId) {
			const remaining = wars.values().next().value;
			focusedWarId = remaining ? remaining.id : null;
		}
		markGeographyDirty();
		emitChange();
		return war;
	}

	/** Pick a plausible pair of bordering nations for a new geopolitical crisis. */
	function pickCrisisPair() {
		if (geographyDirty) rebuildGeographyCache();
		const busy = getActiveCombatantIds();
		const candidates = [];
		const activeCenters = [];
		for (const c of crises) {
			activeCenters.push([c.borderLat, c.borderLng]);
		}
		for (const w of wars.values()) {
			if (Number.isFinite(w.borderLat) && Number.isFinite(w.borderLng)) {
				activeCenters.push([w.borderLat, w.borderLng]);
			}
		}

		for (const [key, bInfo] of borderCache) {
			if (bInfo.sharedEdges < 3) continue;
			const sep = key.indexOf(":");
			const idA = Number(key.slice(0, sep));
			const idB = Number(key.slice(sep + 1));
			if (!(idA > 0) || !(idB > 0) || idA === idB) continue;
			if (busy.has(idA) || busy.has(idB)) continue;
			if (isInCrisis(idA) || isInCrisis(idB)) continue;
			if (hasActiveTruce(idA, idB)) continue;
			if ((recoveryUntilDay.get(idA) || 0) > dayCount) continue;
			if ((recoveryUntilDay.get(idB) || 0) > dayCount) continue;
			if (areAlliedOrRelated(idA, idB)) continue;
			if (isPuppet(idA) && isPuppet(idB)) continue;

			const cellsA = cellCountCache.get(idA) || 0;
			const cellsB = cellCountCache.get(idB) || 0;
			if (cellsA < 18 || cellsB < 18) continue;

			const mA = metaOf(idA);
			const mB = metaOf(idB);
			if (!mA?.name || !mB?.name) continue;

			const strA = estimateStandingManpower(idA);
			const strB = estimateStandingManpower(idB);
			const bigger = Math.max(strA, strB);
			const smaller = Math.max(1, Math.min(strA, strB));
			const ratio = bigger / smaller;
			// Skip extreme mismatch micro-borders unless a revanchism, claim, or curated rivalry exists.
			const revAB = revanchism.get(`${idA}:${idB}`)?.cells || 0;
			const revBA = revanchism.get(`${idB}:${idA}`)?.cells || 0;
			const claimAB = findDirectionalClaim(idA, idB);
			const claimBA = findDirectionalClaim(idB, idA);
			const iA = isoOf(mA);
			const iB = isoOf(mB);
			const rKey = iA && iB ? (iA < iB ? `${iA}:${iB}` : `${iB}:${iA}`) : "";
			const curated = rKey ? RIVALRY_LOOKUP.get(rKey) : null;

			if (
				ratio > 10 &&
				!curated &&
				!claimAB &&
				!claimBA &&
				revAB < 12 &&
				revBA < 12
			) {
				continue;
			}

			let weight = 1.0;
			// Favor balanced, exciting regional contests.
			if (ratio <= 2.4) weight *= 1.85;
			else if (ratio <= 4.5) weight *= 1.25;
			else weight *= 0.55;

			// Shared frontier length helps ensure clean fighting fronts.
			weight *= clamp(Math.sqrt(bInfo.sharedEdges / 12), 0.55, 2.2);

			// Curated modern flashpoints & secondary overlapping claims feel immediately recognizable.
			let reason = "";
			let isRevanchist = false;
			let aggressorId = strA >= strB ? idA : idB;
			let targetId = aggressorId === idA ? idB : idA;

			if (curated) {
				weight *= curated.weight;
				reason = curated.reason;
			}
			// Revanchism: reclaiming lost de jure core territory after a truce expires!
			if (revAB >= 12 || revBA >= 12) {
				isRevanchist = true;
				weight *= 3.4;
				aggressorId = revAB >= revBA ? idA : idB;
				targetId = aggressorId === idA ? idB : idA;
				reason = `Revanchist claim on ${nameOf(aggressorId)} core lands`;
			} else if (claimAB || claimBA) {
				const chosenClaim =
					claimAB && claimBA
						? strA >= strB
							? claimAB
							: claimBA
						: claimAB || claimBA;
				const claimWeight = chosenClaim.weight || 2.5;
				weight *= curated
					? Math.max(1.15, claimWeight / curated.weight)
					: claimWeight;
				aggressorId = chosenClaim.claimant;
				targetId = chosenClaim.target;
				reason = chosenClaim.label;
			} else if (isPuppet(aggressorId) && !isPuppet(targetId)) {
				// Independent states initiate crises rather than isolated puppets.
				const tmp = aggressorId;
				aggressorId = targetId;
				targetId = tmp;
			}

			// Geographic spread bonus so simultaneous crises pop up on different continents.
			if (activeCenters.length > 0) {
				let minDist = Number.POSITIVE_INFINITY;
				for (const [clat, clng] of activeCenters) {
					const d = Math.hypot(bInfo.lat - clat, bInfo.lng - clng);
					if (d < minDist) minDist = d;
				}
				if (minDist < 12) weight *= 0.3;
				else if (minDist > 35) weight *= 1.45;
			}

			if (!reason) {
				reason =
					GENERIC_CRISIS_REASONS[
						(idA * 31 + idB * 17 + dayCount) % GENERIC_CRISIS_REASONS.length
					];
			}

			candidates.push({
				aggressorId,
				targetId,
				weight,
				reason,
				isRevanchist,
			});
		}

		if (!candidates.length) return null;
		let totalWeight = 0;
		for (const c of candidates) totalWeight += c.weight;
		let roll = rng() * totalWeight;
		for (const c of candidates) {
			roll -= c.weight;
			if (roll <= 0) return c;
		}
		return candidates[candidates.length - 1];
	}

	function spawnCrisis({ initialProgress = 6, announce = true } = {}) {
		const pick = pickCrisisPair();
		if (!pick) return null;
		const bInfo = getBorderInfo(pick.aggressorId, pick.targetId);
		if (!bInfo) return null;
		const progress = clamp(initialProgress, 1, 95);
		const stage = crisisStageForProgress(progress);
		const crisis = {
			id: nextCrisisId++,
			aggressorId: pick.aggressorId,
			targetId: pick.targetId,
			aggressorName: nameOf(pick.aggressorId),
			targetName: nameOf(pick.targetId),
			progress,
			stage,
			lastStage: stage,
			reason: pick.reason,
			isRevanchist: pick.isRevanchist,
			borderLat: bInfo.lat,
			borderLng: bInfo.lng,
			aggressorPoints: bInfo.aggressorPoints,
			targetPoints: bInfo.targetPoints,
			startedDay: dayCount,
			escalated: false,
		};
		crises.push(crisis);
		lastCrisisSpawnDay = dayCount;
		refreshGarrisonTargets();
		hooks.onBumpTension?.(0.6);
		if (announce) {
			hooks.onPublishNews?.({
				kind: "crisis",
				major: false,
				lat: crisis.borderLat,
				lng: crisis.borderLng,
				headline: `Tensions rise between ${crisis.aggressorName} and ${crisis.targetName}`,
				subhead: crisis.reason,
			});
		}
		emitChange();
		return crisis;
	}

	function triggerCrisisWar(crisis) {
		if (!crisis || crisis.escalated) return false;
		if (crisis.isSeparatist) {
			const occupierBusy = getActiveCombatantIds().has(crisis.targetId);
			if (!occupierBusy && getFreeSideSlots().length < 2) {
				crisis.progress = 96;
				return false;
			}
			crisis.escalated = true;
			crises = crises.filter((c) => c.id !== crisis.id);
			refreshGarrisonTargets();
			const res = hooks.onLaunchUprising?.(crisis);
			emitChange();
			return res !== false;
		}
		if (getFreeSideSlots().length < 2) {
			// Hold just below 100% until a side slot frees up.
			crisis.progress = 96;
			return false;
		}
		crisis.escalated = true;
		crises = crises.filter((c) => c.id !== crisis.id);
		refreshGarrisonTargets();
		const res = hooks.onSparkWar?.(crisis);
		emitChange();
		return res !== false;
	}

	function sparkCrisisNow(crisisId) {
		const crisis = crises.find((c) => c.id === crisisId);
		if (!crisis) return false;
		return triggerCrisisWar(crisis);
	}

	function defuseCrisisNow(crisisId, announce = true) {
		const idx = crises.findIndex((c) => c.id === crisisId);
		if (idx < 0) return false;
		const [crisis] = crises.splice(idx, 1);
		truces.set(pairKey(crisis.aggressorId, crisis.targetId), {
			a: Math.min(crisis.aggressorId, crisis.targetId),
			b: Math.max(crisis.aggressorId, crisis.targetId),
			expiresDay: dayCount + 120,
			reason: "Diplomatic de-escalation",
		});
		refreshGarrisonTargets();
		hooks.onBumpTension?.(-2.0);
		if (announce) {
			hooks.onPublishNews?.({
				kind: "diplomacy",
				major: false,
				lat: crisis.borderLat,
				lng: crisis.borderLng,
				headline: `${crisis.aggressorName} and ${crisis.targetName} pull back from border`,
				subhead: "Envoys agree to a cooling-off period after emergency talks.",
			});
		}
		emitChange();
		return true;
	}

	/** Advance the live world by one simulated calendar day. */
	function advanceDay() {
		if (!enabled) return;
		dayCount += 1;

		// Expire old truces, recovery flags, and dynamic territorial claims.
		for (const [key, rec] of truces) {
			if (rec.expiresDay <= dayCount) truces.delete(key);
		}
		for (const [cid, until] of recoveryUntilDay) {
			if (until <= dayCount) recoveryUntilDay.delete(cid);
		}
		for (const [key, rec] of dynamicClaims) {
			if (rec.expiresDay <= dayCount) dynamicClaims.delete(key);
		}

		if (geographyDirty) rebuildGeographyCache();

		const cfg = LIVE_WORLD_PACES[pace] || LIVE_WORLD_PACES.balanced;
		hooks.onDecayTension?.(1, crises.length, wars.size);

		// Remove stale crises whose countries vanished or joined a war independently,
		// and advance autonomous peacetime integration (coring) on conquered lands.
		const busy = getActiveCombatantIds();
		advanceIntegration(busy);

		let targetsDirty = false;
		const surviving = [];
		const readyToSpark = [];
		const readyToDefuse = [];
		const tension = Number(runtime.geopolitics?.tension || 0);

		for (const crisis of crises) {
			if (crisis.isSeparatist) {
				const holding = nonCoreHoldings.get(
					`${crisis.targetId}:${crisis.aggressorId}`,
				);
				if (
					crisis.escalated ||
					busy.has(crisis.aggressorId) ||
					!holding ||
					holding.cells < 10
				) {
					targetsDirty = true;
					continue;
				}
			} else if (
				crisis.escalated ||
				busy.has(crisis.aggressorId) ||
				busy.has(crisis.targetId) ||
				(cellCountCache.get(crisis.aggressorId) || 0) < 4 ||
				(cellCountCache.get(crisis.targetId) || 0) < 4
			) {
				targetsDirty = true;
				continue;
			}
			const tensionBoost = 0.85 + clamp(tension / 100, 0, 1) * 0.65;
			const jitter = 0.72 + rng() * 0.62;
			const revBoost = crisis.isSeparatist
				? busy.has(crisis.targetId)
					? 1.4
					: 1.15
				: crisis.isRevanchist
					? 1.2
					: 1.0;
			crisis.progress = clamp(
				crisis.progress + cfg.progressPerDay * tensionBoost * jitter * revBoost,
				0,
				100,
			);
			const nextStage = crisisStageForProgress(crisis.progress);
			if (nextStage !== crisis.lastStage) {
				crisis.stage = nextStage;
				crisis.lastStage = nextStage;
				targetsDirty = true;
				if (nextStage === "BUILDUP") {
					hooks.onBumpTension?.(1.0);
					hooks.onPublishNews?.({
						kind: "crisis",
						major: false,
						lat: crisis.borderLat,
						lng: crisis.borderLng,
						headline: crisis.isSeparatist
							? `Armed cells mobilize across former ${crisis.aggressorName}`
							: `${crisis.aggressorName} masses forces along ${crisis.targetName} border`,
						subhead: crisis.isSeparatist
							? `${crisis.targetName} garrisons brace for a liberation uprising.`
							: `${crisis.reason}. Neighboring garrisons move to high readiness.`,
					});
				} else if (nextStage === "ULTIMATUM") {
					hooks.onBumpTension?.(1.4);
					hooks.onPublishNews?.({
						kind: "crisis",
						major: false,
						lat: crisis.borderLat,
						lng: crisis.borderLng,
						headline: crisis.isSeparatist
							? `${crisis.aggressorName} independence uprising imminent`
							: `Ultimatum issued on the ${crisis.aggressorName}–${crisis.targetName} frontier`,
						subhead: crisis.isSeparatist
							? `Rebel militias seize rural towns across occupied ${crisis.aggressorName}.`
							: "Diplomatic channels narrow as divisions occupy staging areas.",
					});
				}
			} else if (crisis.stage !== "FRICTION") {
				targetsDirty = true;
			}

			if (crisis.progress >= 100) {
				const defuseOdds =
					cfg.defuseChance *
					(crisis.isSeparatist ? 0.6 : 1.0) *
					clamp(1.15 - tension / 110, 0.25, 1.15);
				const canLaunchSeparatist =
					crisis.isSeparatist &&
					(busy.has(crisis.targetId) ||
						(wars.size < cfg.maxWars && getFreeSideSlots().length >= 2));
				if (rng() < defuseOdds) {
					readyToDefuse.push(crisis.id);
				} else if (
					canLaunchSeparatist ||
					(wars.size < cfg.maxWars && getFreeSideSlots().length >= 2)
				) {
					readyToSpark.push(crisis);
					continue;
				} else {
					crisis.progress = 96;
				}
			}
			surviving.push(crisis);
		}
		crises = surviving;

		for (const id of readyToDefuse) {
			defuseCrisisNow(id, true);
		}
		for (const crisis of readyToSpark) {
			triggerCrisisWar(crisis);
		}

		// Spawn fresh crises (including separatist liberation unrest on overextended empires).
		if (
			cfg.maxCrises > 0 &&
			crises.length < cfg.maxCrises &&
			wars.size + crises.length < cfg.maxWars + 1
		) {
			const waitDays =
				wars.size === 0 && crises.length === 0
					? Math.min(8, cfg.crisisIntervalDays)
					: cfg.crisisIntervalDays;
			if (dayCount - lastCrisisSpawnDay >= waitDays) {
				let spawned = null;
				if (nonCoreHoldings.size > 0 && rng() < 0.35) {
					spawned = spawnSeparatistCrisis({
						initialProgress: 12 + rng() * 14,
						announce: true,
					});
				}
				if (!spawned && getFreeSideSlots().length >= 2) {
					spawned = spawnCrisis({
						initialProgress: 8 + rng() * 14,
						announce: true,
					});
				}
				if (spawned) targetsDirty = false;
			}
		}

		if (targetsDirty) refreshGarrisonTargets();
		emitChange();
	}

	/** Initialize live geography, standing garrisons, and an early opening crisis. */
	function seedInitialWorld({ seedOpeningCrisis = true } = {}) {
		markGeographyDirty();
		rebuildGeographyCache();
		rebuildGarrisons();
		const cfg = LIVE_WORLD_PACES[pace] || LIVE_WORLD_PACES.balanced;
		if (
			seedOpeningCrisis &&
			enabled &&
			cfg.maxCrises > 0 &&
			crises.length === 0 &&
			wars.size === 0 &&
			getFreeSideSlots().length >= 2
		) {
			// Start near the buildup threshold so troops visibly begin redeploying soon after load.
			spawnCrisis({ initialProgress: 36, announce: true });
		}
		emitChange();
	}

	function setPace(nextPace) {
		const normalized = normalizeLiveWorldPace(nextPace, pace);
		if (normalized === pace) return pace;
		pace = normalized;
		if (pace === "manual") {
			crises = [];
			refreshGarrisonTargets();
		} else if (
			enabled &&
			crises.length === 0 &&
			wars.size === 0 &&
			getFreeSideSlots().length >= 2
		) {
			lastCrisisSpawnDay = dayCount - 999;
		}
		emitChange();
		return pace;
	}

	function setFocusedWar(warId) {
		if (warId == null) {
			focusedWarId = null;
			emitChange();
			return;
		}
		if (wars.has(warId) && focusedWarId !== warId) {
			focusedWarId = warId;
			emitChange();
		}
	}

	function getCountryLiveInfo(countryId) {
		if (!(countryId > 0)) return null;
		if (geographyDirty) rebuildGeographyCache();
		let war = null;
		for (const w of wars.values()) {
			for (const s of w.sideIndices) {
				if ((runtime.sides?.[s] || []).some((c) => c?.id === countryId)) {
					war = w;
					break;
				}
			}
			if (war) break;
		}
		const crisis =
			crises.find(
				(c) => c.aggressorId === countryId || c.targetId === countryId,
			) || null;
		const activeTruces = [];
		for (const rec of truces.values()) {
			if (rec.expiresDay <= dayCount) continue;
			if (rec.a === countryId || rec.b === countryId) {
				const otherId = rec.a === countryId ? rec.b : rec.a;
				activeTruces.push({
					otherId,
					otherName: nameOf(otherId),
					daysLeft: rec.expiresDay - dayCount,
					reason: rec.reason,
				});
			}
		}
		const recoveringDays = Math.max(
			0,
			(recoveryUntilDay.get(countryId) || 0) - dayCount,
		);
		const standingPersonnel = estimateStandingManpower(countryId);
		const garrisonCount = garrisons.filter(
			(g) => g.countryId === countryId,
		).length;
		const integration = getIntegrationStatus(countryId);

		// Gather outbound territorial claims (lost cores + active curated/dynamic claims) & inbound claims.
		const claims = [];
		const claimedBy = [];
		const seenOut = new Set();
		const seenIn = new Set();
		for (const [rKey, rec] of revanchism) {
			if (rec.cells < 8) continue;
			const sep = rKey.indexOf(":");
			const origId = Number(rKey.slice(0, sep));
			const holderId = Number(rKey.slice(sep + 1));
			if (
				origId === countryId &&
				holderId !== countryId &&
				!seenOut.has(holderId)
			) {
				seenOut.add(holderId);
				claims.push({
					targetId: holderId,
					targetName: nameOf(holderId),
					label: `${nameOf(holderId)} (core)`,
					source: "core",
				});
			} else if (
				holderId === countryId &&
				origId !== countryId &&
				!seenIn.has(origId)
			) {
				seenIn.add(origId);
				claimedBy.push({
					claimantId: origId,
					claimantName: nameOf(origId),
					label: `${nameOf(origId)} (core)`,
					source: "core",
				});
			}
		}
		for (const c of getActiveClaims()) {
			if (
				c.claimant === countryId &&
				(cellCountCache.get(c.target) || 0) >= 4 &&
				!seenOut.has(c.target)
			) {
				seenOut.add(c.target);
				claims.push({
					targetId: c.target,
					targetName: nameOf(c.target),
					label: c.label,
					source: c.source,
				});
			} else if (
				c.target === countryId &&
				(cellCountCache.get(c.claimant) || 0) >= 4 &&
				!seenIn.has(c.claimant)
			) {
				seenIn.add(c.claimant);
				claimedBy.push({
					claimantId: c.claimant,
					claimantName: nameOf(c.claimant),
					label: c.label,
					source: c.source,
				});
			}
		}

		return {
			war,
			crisis,
			truces: activeTruces,
			recoveringDays,
			standingPersonnel,
			garrisonCount,
			unintegratedPct: integration.unintegratedPct,
			unintegratedCells: integration.unintegratedCells,
			unintegratedGroups: integration.groups,
			claims,
			claimedBy,
		};
	}

	function reset({ keepPace = true, nextPace = null } = {}) {
		if (nextPace != null) pace = normalizeLiveWorldPace(nextPace, "balanced");
		else if (!keepPace) pace = "balanced";
		dayCount = 0;
		nextWarId = 1;
		nextCrisisId = 1;
		lastCrisisSpawnDay = -999;
		focusedWarId = null;
		wars.clear();
		crises = [];
		truces.clear();
		recoveryUntilDay.clear();
		recentTreaties = [];
		revanchism.clear();
		nonCoreHoldings.clear();
		integrationProgress.clear();
		dynamicClaims.clear();
		cellCountCache.clear();
		borderCache.clear();
		garrisons = [];
		geographyDirty = true;
		garrisonsDirty = true;
		emitChange();
	}

	return {
		get enabled() {
			return enabled;
		},
		set enabled(v) {
			enabled = Boolean(v);
			emitChange();
		},
		get pace() {
			return pace;
		},
		get dayCount() {
			return dayCount;
		},
		get focusedWarId() {
			return focusedWarId;
		},
		reset,
		setPace,
		setFocusedWar,
		seedInitialWorld,
		markGeographyDirty,
		rebuildGeographyCache,
		rebuildGarrisons,
		stepAnimation,
		advanceDay,
		getFreeSideSlots,
		allocateWarSides,
		registerWar,
		unregisterWar,
		syncWarName,
		findWarBySide,
		findWarByMask,
		getActiveWars: () => Array.from(wars.values()),
		getFocusedWar: () =>
			focusedWarId != null ? wars.get(focusedWarId) || null : null,
		getCrises: () => crises.slice(),
		getTruces: () => Array.from(truces.values()),
		getRecentTreaties: () => recentTreaties.slice(),
		getGarrisonCount: () => garrisons.length,
		getPackedGarrisons,
		mergeWithWasmUnits,
		estimateStandingManpower,
		sparkCrisisNow,
		defuseCrisisNow,
		spawnCrisis,
		spawnSeparatistCrisis,
		hasActiveTruce,
		getBorderInfo,
		getCountryLiveInfo,
		getActiveClaims,
		recordDynamicClaim,
		getIntegrationStatus,
		getSummary: () => ({
			enabled,
			pace,
			paceLabel: (LIVE_WORLD_PACES[pace] || LIVE_WORLD_PACES.balanced).label,
			dayCount,
			activeWarCount: wars.size,
			activeCrisisCount: crises.length,
			activeTruceCount: truces.size,
			freeSideSlots: getFreeSideSlots().length,
			focusedWarId,
		}),
	};
}
