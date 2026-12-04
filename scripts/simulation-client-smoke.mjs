import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./register-types.mjs";

const { createSimulationClient } = await import("../src/simulation-client.js");
const {
	attachTimelapseTreaty,
	createTimelapseCursor,
	createTimelapseRecorder,
} = await import("../src/timelapse.js");
const { WasmSimulationEngine, collectFrameTransferables } = await import(
	"../src/wasm-sim-adapter.ts"
);

const wasmBytes = readFileSync(
	new URL("../assets/wasm/mw_web_sim.wasm", import.meta.url),
);

const gridWidth = 40;
const gridHeight = 20;
const len = gridWidth * gridHeight;
const worldControlMap = new Uint16Array(len);
const primaryOccupierMap = new Uint16Array(len);
const dominantSideMap = new Int8Array(len).fill(-1);
const deJureMap = new Uint16Array(len);
const landMask = new Uint8Array(len);

for (let y = 5; y < 15; y++) {
	for (let x = 10; x < 30; x++) {
		const idx = y * gridWidth + x;
		const cid = x < 20 ? 1 : 2;
		worldControlMap[idx] = cid;
		primaryOccupierMap[idx] = cid;
		deJureMap[idx] = cid;
		landMask[idx] = 2;
		dominantSideMap[idx] = cid - 1;
	}
}
// Gamma: a neutral neighbour of Beta that will intervene mid-war.
for (let y = 5; y < 15; y++) {
	for (let x = 30; x < 35; x++) {
		const idx = y * gridWidth + x;
		worldControlMap[idx] = 3;
		deJureMap[idx] = 3;
		landMask[idx] = 1;
	}
}

let appliedFrames = 0;
const runtime = {
	gridWidth,
	gridHeight,
	CONFIG: {
		GRID_RES: 9,
		WAR_GRACE_TICKS: 600,
		MAX_UNITS_PER_SIDE: 500,
		UNIT_TO_SOLDIER_RATIO: 10_000,
		UNIT_BASE_HEALTH: 100,
	},
	worldControlMap,
	primaryOccupierMap,
	dominantSideMap,
	deJureMap,
	landMask,
	terrainMask: null,
	riverMask: null,
	mountainsEnabled: false,
	bombsDisabled: true,
	peaceTreatiesDisabled: true,
	gameState: "SIMULATING",
	isPaused: false,
	simSpeed: 5,
	simFrameCount: 0,
	_simTickCount: 0,
	sides: [
		[{ id: 1, name: "Alpha", role: "OFFENSE", strategy: "AGGRESSIVE" }],
		[{ id: 2, name: "Beta", role: "OFFENSE", strategy: "BALANCED" }],
	],
	countryMetadata: [
		{ id: 1, name: "Alpha", pop: 40_000_000 },
		{ id: 2, name: "Beta", pop: 10_000_000 },
		{ id: 3, name: "Gamma", pop: 8_000_000 },
	],
	cities: [],
	activeTheaterCities: [],
	bases: [],
	sideSoldiers: new Float64Array([200_000, 100_000]),
	sideRecruitableManpower: new Float64Array([300_000, 100_000]),
	sideCasualties: new Float64Array(2),
	soldiersPerUnit: new Float64Array([10_000, 10_000]),
	_cachedSideUnitCounts: [0, 0],
	_cachedSideSoldierEsts: [0, 0],
	_cachedSideTerritoryCounts: [0, 0],
	_cachedSideTerritoryPcts: [0, 0],
	_sideWarPhase: ["STALEMATE", "STALEMATE"],
	countryCasualties: new Map(),
	latestCountryStats: new Map(),
	units: [
		{ lat: 0, lng: -5, countryId: 1, sideIndex: 0, personnel: 20_000 },
		{ lat: 0, lng: 5, countryId: 2, sideIndex: 1, personnel: 10_000 },
	],
	areSidesHostile: (a, b) => a !== b,
	getGridIndex: (lat, lng) => {
		const x = Math.floor((lng + 180) / 9);
		const y = Math.floor((lat + 90) / 9);
		return y * gridWidth + x;
	},
	influenceLayer: {
		applyWasmFrame() {
			appliedFrames++;
		},
		clearWasmFrame() {},
	},
};

// Mock Worker backed by real WasmSimulationEngine
function createMockWorker() {
	let engine = null;
	const worker = {
		onmessage: null,
		onerror: null,
		terminated: false,
		terminate() {
			this.terminated = true;
		},
		postMessage(msg) {
			if (this.terminated) return;
			if (msg.type === "INIT") {
				WasmSimulationEngine.create(wasmBytes).then((eng) => {
					engine = eng;
					engine.init(msg.payload);
					worker.onmessage?.({ data: { type: "READY", epoch: msg.epoch } });
					engine.step(5);
					const frame = engine.extractFrame(false, 1.2, 5);
					collectFrameTransferables(frame);
					worker.onmessage?.({
						data: { type: "FRAME", epoch: msg.epoch, frame },
					});
				});
			} else if (msg.type === "COMMAND") {
				const cmd = msg.command || {};
				if (cmd.type === "APPLY_TREATY") {
					engine.applyTreaty(cmd.treatyType ?? 3, cmd.winnerSide ?? 0);
					const frame = engine.extractFrame(true, 0, 0);
					collectFrameTransferables(frame);
					worker.onmessage?.({
						data: { type: "FRAME", epoch: msg.epoch, frame },
					});
				} else if (cmd.type === "JOIN_WAR") {
					mustered = engine.joinWar(
						cmd.countryId,
						cmd.side,
						cmd.pop,
						cmd.manpower,
					);
					engine.step(1);
					const frame = engine.extractFrame(false, 0, 1);
					collectFrameTransferables(frame);
					worker.onmessage?.({
						data: { type: "FRAME", epoch: msg.epoch, frame },
					});
				}
			} else if (msg.type === "HANDOFF") {
				const handoff = engine.extractHandoff();
				worker.onmessage?.({
					data: {
						type: "HANDOFF",
						epoch: msg.epoch,
						requestId: msg.requestId,
						handoff,
					},
				});
			}
		},
	};
	return worker;
}

const snapshots = [];
const events = [];
let mustered = 0;
// Timelapse recording wired exactly like main.js: every frame, finished before the treaty.
const recorder = createTimelapseRecorder({ intervalTicks: 1 });
const holderAt = (i) =>
	primaryOccupierMap[i] > 0 ? primaryOccupierMap[i] : worldControlMap[i];
let recording = null;
let framesRecorded = 0;
const client = createSimulationClient(runtime, {
	workerFactory: createMockWorker,
	onSnapshot: (info) => snapshots.push(info),
	onFrame: (frame) => {
		if (!recorder.active) {
			recorder.start({
				ctrl: worldControlMap,
				occ: primaryOccupierMap,
				land: landMask,
				gridWidth,
				gridHeight,
				sides: [{ name: "Alpha" }, { name: "Beta" }],
				day: 0,
				tick: frame.tick - 1,
			});
		}
		framesRecorded++;
		recorder.record(frame, holderAt, frame.tick, [0, 0, 0, 0]);
	},
	onEvent: (type, ...args) => {
		events.push([type, ...args]);
		if (type === "prepareWarEnd") {
			recording = recorder.finish({
				tick: runtime._simTickCount + 1,
				holderAt,
				combatants: [
					{ id: 1, side: 0 },
					{ id: 2, side: 1 },
					{ id: 3, side: 0 },
				],
			});
		}
	},
});

await client.start();
await new Promise((r) => setTimeout(r, 30));
assert.ok(client.active);
assert.ok(appliedFrames >= 1, "renderer received binary WASM frame");
assert.ok(snapshots.length >= 1);
assert.equal(runtime._simTickCount, 5);

await client.edit(() => {
	assert.ok(Array.isArray(runtime.units), "handoff restored JS units for edit");
	runtime.units.push({
		lat: 0,
		lng: -10,
		countryId: 1,
		sideIndex: 0,
		personnel: 10_000,
	});
});
assert.ok(client.active, "edit resumes WASM worker cleanly");
assert.equal(
	runtime._simTickCount,
	10,
	"the resumed war keeps its clock (5 ticks, edit, 5 more)",
);

// Gamma intervenes on Alpha's side: its land joins the war zone and it musters at once.
assert.equal(client.joinWar(3, 0, 60_000), true);
await new Promise((r) => setTimeout(r, 30));
assert.ok(mustered >= 3, `Gamma mustered a first wave (${mustered})`);
assert.ok(runtime.sides[0].some((c) => c.id === 3));
assert.equal(landMask[10 * gridWidth + 32], 2, "Gamma's land is war zone");
assert.ok(
	(runtime.latestCountryStats.get(3)?.units || 0) >= 3,
	"Gamma's brigades show up in the stats frame",
);
assert.equal(client.joinWar(3, 0, 60_000), false, "a country joins only once");

// Simulate Alpha occupying a 6x6 block of Beta's territory, then signing a Peace Treaty
const alphaBefore = worldControlMap.reduce((n, v) => n + (v === 1 ? 1 : 0), 0);
for (let y = 7; y < 13; y++) {
	for (let x = 20; x < 26; x++) {
		const idx = y * gridWidth + x;
		primaryOccupierMap[idx] = 1;
		dominantSideMap[idx] = 0;
	}
}
client.command({
	type: "APPLY_TREATY",
	treatyType: "PEACE_TREATY",
	winnerSideIdx: 0,
});
await new Promise((r) => setTimeout(r, 30));
assert.equal(runtime.gameState, "WAR_OVER", "peace treaty ends war");
const alphaAfter = worldControlMap.reduce((n, v) => n + (v === 1 ? 1 : 0), 0);
assert.ok(
	alphaAfter > alphaBefore,
	`peace treaty must commit occupied territory into worldControlMap (${alphaBefore} -> ${alphaAfter})`,
);
assert.equal(
	landMask.includes(2),
	false,
	"peace treaty clears warzone landMask flags back to peacetime",
);
const settlement = events.find((e) => e[0] === "presentPeaceSettlement")?.[1]
	?.settlement;
assert.ok(settlement, "the peace conference reports its settlement");
assert.ok(
	settlement.clauses.some((c) => c.type === "dmz" && c.a === 1 && c.b === 2),
	"a demilitarized zone is drawn on Beta's side of the new border",
);
assert.equal(settlement.dmz[10 * gridWidth + 27], 1);
assert.equal(settlement.dmz[10 * gridWidth + 22], 0);

// The war was recorded frame by frame and replays to the exact post-treaty map.
assert.ok(
	framesRecorded >= 3,
	`frames reached the recorder (${framesRecorded})`,
);
assert.ok(recording, "the recording finished before the treaty redrew the map");
attachTimelapseTreaty(recording, worldControlMap);
const replay = createTimelapseCursor(recording);
replay.seek(replay.length);
assert.deepEqual(
	replay.view.ctrl,
	worldControlMap,
	"replay ends on the treaty map",
);
assert.ok(recording.bytes > 0 && recording.bytes < 64 * 1024);

client.stop();
assert.equal(client.active, false);

// A fresh client on a new war: edits resume the clock, a full stop starts over.
for (let y = 5; y < 15; y++) {
	for (let x = 10; x < 30; x++) landMask[y * gridWidth + x] = 2;
}
runtime.gameState = "SIMULATING";
const second = createSimulationClient(runtime, {
	workerFactory: createMockWorker,
});
await second.start();
assert.equal(runtime._simTickCount, 5, "a new war starts at its first ticks");
await second.edit(() => {});
assert.equal(runtime._simTickCount, 10, "an edit resumes the same war");
await second.edit(() => {});
assert.equal(runtime._simTickCount, 15, "every edit keeps counting");
await second.suspend();
second.stop();
await second.start();
assert.equal(
	runtime._simTickCount,
	5,
	"after a full stop the next war does not inherit the old clock",
);
second.stop();
console.log("WASM simulation client smoke passed");
