import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
	collectRelatedPuppetIds,
	createLiveWorld,
	crisisStageForProgress,
	DISPUTED_CLAIMS,
	estimateIntegrationDays,
	expandPuppetCoalitions,
	LIVE_WORLD_PACES,
	normalizeLiveWorldPace,
	PEACETIME_SIDE_SENTINEL,
	resolveRootOverlord,
	UNIT_FLAG_MOBILIZING,
	UNIT_FLAG_PEACETIME,
} from "../src/live-world.js";
import {
	EVENT_SIDE_WAR_END,
	WASM_PROTOCOL_VERSION,
	WasmSimulationEngine,
} from "../src/wasm-sim-adapter.ts";

// --- 1. Pace helpers & deterministic crisis lifecycle
assert.equal(normalizeLiveWorldPace("VOLATILE"), "volatile");
assert.equal(normalizeLiveWorldPace("unknown", "calm"), "calm");
assert.equal(LIVE_WORLD_PACES.balanced.maxWars, 3);
assert.equal(crisisStageForProgress(10), "FRICTION");
assert.equal(crisisStageForProgress(45), "BUILDUP");
assert.equal(crisisStageForProgress(82), "ULTIMATUM");
assert.equal(WASM_PROTOCOL_VERSION, 3);

const W = 80;
const H = 40;
const ctrl = new Uint16Array(W * H);
const deJure = new Uint16Array(W * H);
const land = new Uint8Array(W * H);

function paintRect(x0, x1, y0, y1, owner, dj = owner) {
	for (let y = y0; y < y1; y++) {
		for (let x = x0; x < x1; x++) {
			const idx = y * W + x;
			land[idx] = 1;
			ctrl[idx] = owner;
			deJure[idx] = dj;
		}
	}
}

// Left continent: Country 1 vs Country 2 (plus allied Country 5); Right: Country 3 vs Country 4
paintRect(4, 16, 10, 26, 1);
paintRect(16, 28, 10, 26, 2);
paintRect(46, 58, 10, 26, 3);
paintRect(58, 70, 10, 26, 4);
// Revanchism claim: Country 2 holds a de jure strip of Country 1
paintRect(16, 20, 10, 20, 2, 1);

const countryMetadata = [
	{ id: 1, name: "Aurelia", code: "AU", pop: 28_000_000, color: "#c44" },
	{ id: 2, name: "Borealia", code: "BO", pop: 24_000_000, color: "#46c" },
	{ id: 3, name: "Cyrenia", code: "CY", pop: 32_000_000, color: "#4a6" },
	{ id: 4, name: "Doria", code: "DO", pop: 30_000_000, color: "#c93" },
];
const cities = [
	{
		id: 1,
		name: "Aurum",
		lat: -9,
		lng: -135,
		pop: 4_000_000,
		isCapital: true,
		ownerId: 1,
	},
	{
		id: 2,
		name: "Port Aurum",
		lat: 5,
		lng: -145,
		pop: 1_500_000,
		isCapital: false,
		ownerId: 1,
	},
	{
		id: 3,
		name: "Borea",
		lat: -9,
		lng: -80,
		pop: 3_500_000,
		isCapital: true,
		ownerId: 2,
	},
	{
		id: 4,
		name: "Cyren",
		lat: -9,
		lng: 54,
		pop: 4_200_000,
		isCapital: true,
		ownerId: 3,
	},
	{
		id: 5,
		name: "Dor",
		lat: -9,
		lng: 108,
		pop: 3_900_000,
		isCapital: true,
		ownerId: 4,
	},
];

const sparked = [];
const published = [];
let tension = 12;
const runtime = {
	MAX_SIDES: 8,
	gridWidth: W,
	gridHeight: H,
	worldWidthDeg: 360,
	worldControlMap: ctrl,
	deJureMap: deJure,
	landMask: land,
	countryMetadata,
	cities,
	sides: [[], []],
	sideColors: [
		"rgba(220,70,70,0.5)",
		"rgba(70,130,220,0.5)",
		"rgba(70,190,110,0.5)",
		"rgba(220,170,50,0.5)",
		"rgba(180,80,220,0.5)",
		"rgba(230,120,40,0.5)",
		"rgba(60,190,200,0.5)",
		"rgba(180,180,180,0.5)",
	],
	puppetOverlords: new Map(),
	gameTimeDate: { year: 2026, month: 1, day: 1 },
	simSpeed: 2,
	geopolitics: {
		get tension() {
			return tension;
		},
	},
};

// Fixed deterministic PRNG stream
let seed = 42;
const detRng = () => {
	seed = (seed * 1664525 + 1013904223) >>> 0;
	return seed / 4294967296;
};

const live = createLiveWorld(runtime, {
	rng: detRng,
	onSparkWar: (crisis) => {
		sparked.push(crisis);
		const slots = live.allocateWarSides(2);
		assert.ok(slots, "two free side slots available");
		const [sA, sB] = slots;
		while (runtime.sides.length <= Math.max(sA, sB)) runtime.sides.push([]);
		runtime.sides[sA] = [
			{ id: crisis.aggressorId, name: crisis.aggressorName },
		];
		runtime.sides[sB] = [{ id: crisis.targetId, name: crisis.targetName }];
		live.registerWar({
			sideIndices: [sA, sB],
			isAutonomous: true,
			initialCombatants: [
				{ id: crisis.aggressorId, name: crisis.aggressorName, sideIndex: sA },
				{ id: crisis.targetId, name: crisis.targetName, sideIndex: sB },
			],
			borderLat: crisis.borderLat,
			borderLng: crisis.borderLng,
		});
		return true;
	},
	onPublishNews: (item) => published.push(item),
	onBumpTension: (d) => {
		tension = Math.max(0, Math.min(100, tension + d));
	},
	onDecayTension: () => {},
});

live.seedInitialWorld({ seedOpeningCrisis: true });
assert.ok(
	live.getGarrisonCount() >= 4,
	"standing garrisons seeded for all sovereigns",
);
assert.equal(live.getCrises().length, 1, "opening border crisis seeded");
const opening = live.getCrises()[0];
assert.equal(
	opening.stage,
	"BUILDUP",
	"opening crisis begins near buildup threshold",
);

// Verify garrison GPU packing & animation movement toward the contested border
const beforePacked = new Float32Array(live.getPackedGarrisons());
const beforeU32 = new Uint32Array(beforePacked.buffer);
assert.equal(beforePacked.length, live.getGarrisonCount() * 6);
let foundMobilizing = false;
let initDist = 0;
let mobCountry = 0;
for (let i = 0; i < beforePacked.length; i += 6) {
	const bits = beforeU32[i + 4];
	const cid = bits & 0xffff;
	const side = (bits >>> 16) & 0xf;
	const flags = (bits >>> 20) & 0x7f;
	assert.equal(side, PEACETIME_SIDE_SENTINEL);
	assert.ok((flags & UNIT_FLAG_PEACETIME) !== 0);
	if ((flags & UNIT_FLAG_MOBILIZING) !== 0 && !foundMobilizing) {
		foundMobilizing = true;
		mobCountry = cid;
		initDist = Math.hypot(
			beforePacked[i + 2] - opening.borderLng,
			beforePacked[i + 3] - opening.borderLat,
		);
	}
}
assert.ok(foundMobilizing, "at least one garrison flagged as mobilizing");
for (let f = 0; f < 10; f++) live.stepAnimation(0.12);
const afterPacked = live.getPackedGarrisons();
const afterU32 = new Uint32Array(afterPacked.buffer);
for (let i = 0; i < afterPacked.length; i += 6) {
	if ((afterU32[i + 4] & 0xffff) === mobCountry) {
		const newDist = Math.hypot(
			afterPacked[i + 2] - opening.borderLng,
			afterPacked[i + 3] - opening.borderLat,
		);
		assert.ok(
			newDist < initDist,
			`mobilizing garrison should move toward border (${newDist} < ${initDist})`,
		);
		break;
	}
}

// Advance days until both pairs escalate into 2 simultaneous wars
live.setPace("volatile");
for (let d = 0; d < 120 && live.getActiveWars().length < 2; d++) {
	live.advanceDay();
}
assert.equal(
	live.getActiveWars().length,
	2,
	"two concurrent autonomous wars active",
);
assert.equal(
	live.getPackedGarrisons().length,
	0,
	"peacetime garrisons suppressed for countries actively at war",
);
assert.equal(live.getFreeSideSlots().length, 4, "4 of 8 side slots still free");

// Settle War 1: verify bilateral truce created, slots recycled, War 2 still active
const [war1, war2] = live.getActiveWars();
for (const s of war1.sideIndices) runtime.sides[s] = [];
live.unregisterWar(war1.id, {
	headline: "Treaty of Aurum",
	truceDays: 240,
	recoveryDays: 80,
});
assert.equal(live.getActiveWars().length, 1);
assert.equal(
	live.focusedWarId,
	war2.id,
	"focus shifts to remaining active war",
);
assert.equal(live.getFreeSideSlots().length, 6, "War 1 side slots recycled");
assert.ok(
	live.hasActiveTruce(
		war1.initialCombatants[0].id,
		war1.initialCombatants[1].id,
	),
	"bilateral truce active after settlement",
);
assert.ok(
	live.getPackedGarrisons().length > 0,
	"peacetime garrisons restored for settled War 1 countries while War 2 fights",
);

// mergeWithWasmUnits places peacetime garrisons before wartime WASM brigades
const fakeWasm = new Float32Array(6);
fakeWasm[0] = 10;
fakeWasm[2] = 10;
const merged = live.mergeWithWasmUnits(fakeWasm);
assert.equal(merged.length, live.getPackedGarrisons().length + 6);
assert.equal(merged[merged.length - 6], 10);

// Manual pace clears brewing crises
live.setPace("manual");
assert.equal(live.getCrises().length, 0);

// --- 2. Real compiled WASM persistent multi-war engine test
const wasmBytes = readFileSync(
	new URL("../assets/wasm/mw_web_sim.wasm", import.meta.url),
);
const engine = await WasmSimulationEngine.create(
	wasmBytes.buffer.slice(
		wasmBytes.byteOffset,
		wasmBytes.byteOffset + wasmBytes.byteLength,
	),
);
const gw = 160;
const gh = 80;
const owner = new Uint16Array(gw * gh);
const sovereign = new Uint16Array(gw * gh);
const dj = new Uint16Array(gw * gh);
const lmask = new Uint8Array(gw * gh);
function fillBox(x0, x1, y0, y1, id) {
	for (let y = y0; y < y1; y++) {
		for (let x = x0; x < x1; x++) {
			const i = y * gw + x;
			lmask[i] = 1;
			owner[i] = id;
			sovereign[i] = id;
			dj[i] = id;
		}
	}
}
fillBox(10, 26, 20, 44, 1);
fillBox(26, 42, 20, 44, 2);
fillBox(96, 112, 20, 44, 3);
fillBox(112, 128, 20, 44, 4);

engine.init({
	gridWidth: gw,
	gridHeight: gh,
	gridRes: 0.25,
	seed: 777,
	owner,
	sovereign,
	deJure: dj,
	landMask: lmask,
	terrainMask: null,
	riverMask: null,
	mountainsEnabled: false,
	bombsDisabled: true,
	peaceTreatiesDisabled: true,
	persistentMode: true,
	dayOfYear: 15,
	warGraceTicks: 5,
	maxUnitsPerSide: 200,
	nominalPersonnel: 500,
	unitBaseHealth: 100,
	countries: [],
	hostilityMatrix: [],
	cities: [
		{ cell: 32 * gw + 18, sovereignId: 1, pop: 500_000, isCapital: true },
		{ cell: 32 * gw + 34, sovereignId: 2, pop: 300_000, isCapital: true },
		{ cell: 32 * gw + 104, sovereignId: 3, pop: 500_000, isCapital: true },
		{ cell: 32 * gw + 120, sovereignId: 4, pop: 500_000, isCapital: true },
	],
	bases: [],
	sideManpower: [],
	units: [],
});

// Idle peacetime stepping
engine.step(20);
assert.equal(engine.tick, 20);
assert.equal(engine.warOver, false, "persistent WASM stays alive in peacetime");

// Ignite two concurrent wars dynamically
engine.setHostile(0, 1, true);
assert.ok(engine.joinWar(1, 0, 1_000_000, 18_000) > 0);
assert.ok(engine.joinWar(2, 1, 600_000, 10_000) > 0);
engine.setHostile(2, 3, true);
assert.ok(engine.joinWar(3, 2, 1_000_000, 18_000) > 0);
assert.ok(engine.joinWar(4, 3, 1_000_000, 18_000) > 0);

// Overrun Country 2 via paintCells while War 2 (3 vs 4) keeps fighting
const overrun = [];
for (let y = 20; y < 44; y++) {
	for (let x = 26; x < 42; x++) {
		overrun.push(y * gw + x, 1);
	}
}
engine.paintCells(new Uint32Array(overrun));

// Step 1 tick at a time (like the Web Worker clock at 5x-10x) across 75 ticks without
// draining events between ticks; EVENT_SIDE_WAR_END must NOT be wiped by subsequent steps.
for (let t = 0; t < 75; t++) {
	engine.step(1);
}
let sideEndEvent = null;
const endFrame = engine.extractFrame(false, 0, 75);
for (let i = 0; i + 3 < endFrame.events.length; i += 4) {
	if (endFrame.events[i] === EVENT_SIDE_WAR_END) {
		sideEndEvent = {
			treatyType: endFrame.events[i + 1],
			winnerSide: endFrame.events[i + 2],
			sideMask: endFrame.events[i + 3],
		};
	}
}
assert.ok(
	sideEndEvent,
	"EVENT_SIDE_WAR_END emitted and preserved across single-tick burst",
);
assert.equal(
	sideEndEvent.sideMask,
	0b0011,
	"only War 1 sides included in mask",
);
assert.equal(sideEndEvent.winnerSide, 0, "Side 0 won War 1");
assert.equal(engine.warOver, false, "persistent world never trips warOver");

// Settle War 1 in place; War 2 keeps its units alive, slots 0 & 1 can be reused
const annexDiff = [];
for (let y = 20; y < 44; y++) {
	for (let x = 26; x < 34; x++) annexDiff.push(y * gw + x, 1);
}
const disbanded = engine.settleSides(0b0011, new Uint32Array(annexDiff));
assert.ok(disbanded > 0, "War 1 brigades disbanded");
engine.step(2);
const postFrame = engine.extractFrame(false, 0, 2);
assert.ok(
	postFrame.units.length > 0,
	"War 2 units remain active after War 1 settles",
);
engine.setHostile(0, 1, true);
assert.ok(
	engine.joinWar(2, 1, 300_000, 10_000) > 0,
	"settled former loser can join a new war on recycled slot",
);

// --- 1b. Transitive puppet auto-join & cycle-safe overlord resolution
{
	const meta = [
		{ id: 1, name: "Empire", color: "#3366cc", overlordId: null },
		{ id: 2, name: "Vassal A", color: "#cc3333", overlordId: 1 },
		{ id: 3, name: "Sub-Vassal", color: "#33cc66", overlordId: 2 },
		{ id: 4, name: "Vassal B", color: "#cccc33", overlordId: 1 },
		{ id: 5, name: "Rival", color: "#9933cc", overlordId: null },
		{ id: 6, name: "Busy Vassal", color: "#888888", overlordId: 1 },
	];
	const rt = {
		countryMetadata: meta,
		puppetOverlords: new Map([
			[2, 1],
			[3, 2],
			[4, 1],
			[6, 1],
		]),
		sides: [[], [], [{ id: 6, name: "Busy Vassal" }]],
	};
	assert.equal(resolveRootOverlord(3, meta, rt.puppetOverlords), 1);
	// Cycle guard
	const cyclic = new Map([
		[1, 2],
		[2, 1],
	]);
	assert.ok([1, 2].includes(resolveRootOverlord(1, meta, cyclic)));

	// Master declares war -> calls direct & transitive neutral puppets, leaves busy puppet alone
	const r1 = expandPuppetCoalitions([[{ id: 1 }], [{ id: 5 }]], rt);
	assert.deepEqual(
		r1.sides[0].map((c) => c.id).sort((a, b) => a - b),
		[1, 2, 3, 4],
		"master pulls in direct + transitive puppets without stealing busy combatants",
	);
	assert.deepEqual(
		r1.sides[1].map((c) => c.id),
		[5],
	);

	// Attacked puppet -> calls in root master + sibling + sub-puppet
	const r2 = expandPuppetCoalitions([[{ id: 5 }], [{ id: 2 }]], rt);
	assert.deepEqual(
		r2.sides[1].map((c) => c.id).sort((a, b) => a - b),
		[1, 2, 3, 4],
		"attacked puppet pulls in sovereign master and loyal siblings",
	);

	// Explicit independence war (Vassal A vs Empire): loyal Vassal B stays with Empire, Sub-Vassal follows Vassal A
	const r3 = expandPuppetCoalitions([[{ id: 2 }], [{ id: 1 }]], rt);
	assert.deepEqual(
		r3.sides[0].map((c) => c.id).sort((a, b) => a - b),
		[2, 3],
		"rebelling puppet only pulls its own sub-puppets",
	);
	assert.deepEqual(
		r3.sides[1].map((c) => c.id).sort((a, b) => a - b),
		[1, 4],
		"master retains loyal sibling puppets",
	);

	assert.deepEqual(
		collectRelatedPuppetIds(1, rt).sort((a, b) => a - b),
		[2, 3, 4],
	);
}

// --- 3. De jure expansion: autonomous coring, separatist uprisings, secondary claims, WASM bindings
{
	assert.ok(DISPUTED_CLAIMS.length >= 16, "curated disputed claims populated");
	const reuDays = estimateIntegrationDays({ iso2: "KR" }, { iso2: "KP" }, 80);
	const normalDays = estimateIntegrationDays(
		{ iso2: "DE" },
		{ iso2: "FR" },
		80,
	);
	assert.ok(
		reuDays < normalDays,
		"reunification pairs integrate faster than normal conquests",
	);

	const gw2 = 40;
	const gh2 = 20;
	const ctrl2 = new Uint16Array(gw2 * gh2);
	const dj2 = new Uint16Array(gw2 * gh2);
	const land2 = new Uint8Array(gw2 * gh2);
	// Empire (1, VE) owns its own homeland + conquered Annexed (2, GY) heartland (60 cells),
	// plus Rival (3, BR) sits next door so Empire can fight a war while holding uncored lands.
	for (let y = 2; y < 12; y++) {
		for (let x = 2; x < 12; x++) {
			const i = y * gw2 + x;
			land2[i] = 1;
			ctrl2[i] = 1;
			dj2[i] = 1;
		}
		for (let x = 12; x < 18; x++) {
			const i = y * gw2 + x;
			land2[i] = 1;
			ctrl2[i] = 1;
			dj2[i] = 2; // 60 uncored cells of annexed nation 2
		}
		for (let x = 20; x < 30; x++) {
			const i = y * gw2 + x;
			land2[i] = 1;
			ctrl2[i] = 3;
			dj2[i] = 3;
		}
	}

	const rt2 = {
		MAX_SIDES: 8,
		gridWidth: gw2,
		gridHeight: gh2,
		worldWidthDeg: 360,
		worldControlMap: ctrl2,
		deJureMap: dj2,
		landMask: land2,
		cities: [],
		countryMetadata: [
			{ id: 1, name: "Venezuela", iso2: "VE", pop: 30_000_000, color: "#c44" },
			{ id: 2, name: "Guyana", iso2: "GY", pop: 800_000, color: "#4c4" },
			{ id: 3, name: "Brazil", iso2: "BR", pop: 210_000_000, color: "#48c" },
		],
		sides: [[], [], [], [], [], [], [], []],
		sideColors: [],
		geopolitics: { tension: 72 },
		gameTimeDate: { year: 2026, month: 6, day: 1 },
	};

	const integrated = [];
	const launchedUprisings = [];
	const lw2 = createLiveWorld(rt2, {
		rng: () => 0.45,
		onIntegrateRegion: (ev) => integrated.push(ev),
		onLaunchUprising: (cr) => {
			launchedUprisings.push(cr);
			return true;
		},
	});
	lw2.setPace("manual");
	lw2.rebuildGeographyCache();

	// Secondary curated + dynamic claims show up in getActiveClaims & getCountryLiveInfo
	const activeClaims = lw2.getActiveClaims();
	assert.ok(
		activeClaims.some((c) => c.claimant === 1 && c.target === 2),
		"curated VE->GY Essequibo claim resolved to live IDs",
	);
	lw2.recordDynamicClaim(3, 1, ["Bolivar"], "Post-treaty Bolivar claim");
	const info3 = lw2.getCountryLiveInfo(3);
	assert.ok(
		info3.claims.some((c) => c.targetId === 1 && c.source === "dynamic"),
		"dynamic claim appears in Nation Dossier info",
	);

	// Unintegrated readout shows 38% (60/160) non-core land belonging to Guyana
	const preInfo1 = lw2.getCountryLiveInfo(1);
	assert.equal(preInfo1.unintegratedCells, 60);
	assert.equal(preInfo1.unintegratedPct, 38);
	assert.equal(preInfo1.unintegratedGroups[0].origId, 2);

	// Separatist crisis spawns & survives even while occupier (1) is fighting Rival (3)
	lw2.setPace("volatile");
	rt2.sides[0] = [{ id: 1, name: "Venezuela" }];
	rt2.sides[1] = [{ id: 3, name: "Brazil" }];
	lw2.registerWar({
		sideIndices: [0, 1],
		initialCombatants: [
			{ id: 1, sideIndex: 0 },
			{ id: 3, sideIndex: 1 },
		],
	});

	// While at war, integration pauses (0 progress gained across 30 days)
	const sep = lw2.spawnSeparatistCrisis({
		initialProgress: 70,
		announce: false,
	});
	assert.ok(
		sep?.isSeparatist,
		"separatist crisis spawned against distracted occupier",
	);
	assert.equal(sep.aggressorId, 2, "annexed nation 2 is the rebel aggressor");
	assert.equal(sep.targetId, 1, "occupier 1 is the target");

	for (let d = 0; d < 25; d++) lw2.advanceDay();
	assert.equal(
		launchedUprisings.length,
		1,
		"separatist crisis escalates to uprising even while occupier is fighting another war",
	);
	assert.equal(
		lw2.getIntegrationStatus(1).groups[0].progressPct,
		0,
		"integration pauses while occupier is at war or mid-uprising",
	);

	// Now return occupier to peace and advance full integration window
	rt2.sides[0] = [];
	rt2.sides[1] = [];
	for (const w of lw2.getActiveWars()) lw2.unregisterWar(w.id);
	lw2.setPace("manual");
	const needed = estimateIntegrationDays(
		rt2.countryMetadata[0],
		rt2.countryMetadata[1],
		60,
	);
	for (let d = 0; d < needed + 5; d++) lw2.advanceDay();
	assert.equal(
		integrated.length,
		1,
		"peacetime integration completes and fires hook",
	);
	assert.equal(integrated[0].ownerId, 1);
	assert.equal(integrated[0].origId, 2);
	assert.equal(
		lw2.getCountryLiveInfo(1).unintegratedCells,
		0,
		"all former Guyana cells are now Venezuela de jure cores",
	);

	// Verify live WASM setDeJureRegion & claimUprisingCells bindings on the compiled binary
	const flippedDj = engine.setDeJureRegion(1, 2, 1);
	assert.ok(
		flippedDj > 0,
		"WASM setDeJureRegion flipped annexed cells to core",
	);
	// Flip remaining cells back to de_jure=2 via fresh check: annex 3's cells under 4 or test uprising on 2
	// Country 1 currently holds [26..34) with de_jure=1 after setDeJureRegion; flip de_jure back to 2 and trigger uprising!
	const reverted = engine.setDeJureRegion(1, 1, 2);
	assert.ok(reverted > 0);
	const reclaimed = engine.claimUprisingCells(2, 1);
	assert.ok(
		reclaimed > 0,
		"WASM claimUprisingCells returned de_jure heartland to rebel",
	);
}

console.log(
	"Live world & persistent multi-war WASM smoke passed (2 concurrent wars, puppet auto-join, crisis buildup, garrisons, in-place settlement, de jure coring, separatist uprisings, secondary claims)",
);
