import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./register-types.mjs";

const { WASM_PROTOCOL_VERSION, WasmSimulationEngine } = await import(
	"../src/wasm-sim-adapter.ts"
);

const wasmBytes = readFileSync(
	new URL("../assets/wasm/mw_web_sim.wasm", import.meta.url),
);

function createTinyPayload() {
	const gridRes = 0.2;
	const gridWidth = 200;
	const gridHeight = 100;
	const len = gridWidth * gridHeight;
	const owner = new Uint16Array(len);
	const sovereign = new Uint16Array(len);
	const deJure = new Uint16Array(len);
	const landMask = new Uint8Array(len);

	// 60x30 continent split at x = 100
	for (let y = 35; y < 65; y++) {
		for (let x = 70; x < 130; x++) {
			const idx = y * gridWidth + x;
			const cid = x < 100 ? 1 : 2;
			owner[idx] = cid;
			sovereign[idx] = cid;
			deJure[idx] = cid;
			landMask[idx] = 2;
		}
	}
	const cellCenter = (x, y) => ({
		lat: (y + 0.5) * gridRes - 90,
		lng: (x + 0.5) * gridRes - 180,
	});
	const cap1 = cellCenter(80, 50);
	const cap2 = cellCenter(120, 50);

	return {
		gridWidth,
		gridHeight,
		gridRes,
		seed: 4242,
		owner,
		sovereign,
		deJure,
		landMask,
		terrainMask: null,
		riverMask: null,
		mountainsEnabled: false,
		bombsDisabled: false,
		peaceTreatiesDisabled: true,
		warGraceTicks: 0,
		maxUnitsPerSide: 500,
		nominalPersonnel: 10_000,
		unitBaseHealth: 100,
		countries: [
			{
				id: 1,
				side: 0,
				role: "OFFENSE",
				strategy: "AGGRESSIVE",
				buff: "super",
				pop: 50_000_000,
				initialCells: 900,
			},
			{
				id: 2,
				side: 1,
				role: "OFFENSE",
				strategy: "BALANCED",
				buff: "none",
				pop: 15_000_000,
				initialCells: 900,
			},
		],
		hostilityMatrix: [[0, 1, true]],
		cities: [
			{
				cell: 50 * gridWidth + 80,
				sovereignId: 1,
				pop: 5_000_000,
				isCapital: true,
			},
			{
				cell: 50 * gridWidth + 120,
				sovereignId: 2,
				pop: 2_000_000,
				isCapital: true,
			},
		],
		bases: [
			{ lat: cap1.lat, lng: cap1.lng, side: 0 },
			{ lat: cap2.lat, lng: cap2.lng, side: 1 },
		],
		sideManpower: [
			{
				side: 0,
				totalSoldiers: 300_000,
				recruitable: 500_000,
				soldiersPerUnit: 10_000,
			},
			{
				side: 1,
				totalSoldiers: 100_000,
				recruitable: 150_000,
				soldiersPerUnit: 10_000,
			},
		],
		units: [
			...Array.from({ length: 16 }, (_, i) => {
				const p = cellCenter(99, 42 + i);
				return {
					lat: p.lat,
					lng: p.lng,
					countryId: 1,
					side: 0,
					personnel: 15_000,
				};
			}),
			...Array.from({ length: 8 }, (_, i) => {
				const p = cellCenter(101, 45 + i);
				return {
					lat: p.lat,
					lng: p.lng,
					countryId: 2,
					side: 1,
					personnel: 10_000,
				};
			}),
		],
	};
}

// 1. Direct WASM engine determinism + combat + capture check
const engA = await WasmSimulationEngine.create(wasmBytes);
const engB = await WasmSimulationEngine.create(wasmBytes);
engA.init(createTinyPayload());
engB.init(createTinyPayload());
engA.step(60);
engB.step(60);
const frameA = engA.extractFrame(false, 1, 60);
const frameB = engB.extractFrame(false, 1, 60);
assert.equal(frameA.tick, 60);
assert.deepEqual(frameA.units, frameB.units, "WASM sim must be deterministic");
assert.ok(frameA.units.length > 0, "live units packed for GPU");
assert.ok(frameA.dirtyPairs.length > 0, "combat must capture territory");

// 2. Exercise the worker module (either source or production dist bundle via MW_WORKER_URL)
const workerUrl =
	process.env.MW_WORKER_URL ||
	new URL("../workers/war-simulation-worker.js", import.meta.url).href;

const messages = [];
const prevSelf = globalThis.self;
let readyResolve;
let frameResolve;
let handoffResolve;
const readyP = new Promise((r) => {
	readyResolve = r;
});
const frameP = new Promise((r) => {
	frameResolve = r;
});
const handoffP = new Promise((r) => {
	handoffResolve = r;
});

globalThis.self = /** @type {any} */ ({
	onmessage: null,
	postMessage(msg) {
		messages.push(msg);
		if (msg.type === "READY") readyResolve(msg);
		else if (msg.type === "FRAME" && msg.frame.tick >= 2) frameResolve(msg);
		else if (msg.type === "HANDOFF") handoffResolve(msg);
		else if (msg.type === "ERROR") {
			throw new Error(`Worker error: ${msg.message}`);
		}
		if (msg.type === "FRAME") {
			// ACK immediately so worker can continue publishing
			queueMicrotask(() => {
				globalThis.self.onmessage?.({
					data: { type: "ACK", epoch: msg.epoch },
				});
			});
		}
	},
});

try {
	await import(workerUrl);
	assert.equal(typeof globalThis.self.onmessage, "function");

	await globalThis.self.onmessage({
		data: {
			type: "INIT",
			epoch: 1,
			version: WASM_PROTOCOL_VERSION,
			speed: 20,
			paused: false,
			wasmBytes: wasmBytes.buffer.slice(
				wasmBytes.byteOffset,
				wasmBytes.byteOffset + wasmBytes.byteLength,
			),
			payload: createTinyPayload(),
		},
	});
	await readyP;
	const liveFrame = await frameP;
	assert.ok(liveFrame.frame.tick >= 2, "worker advances WASM simulation ticks");
	assert.ok(liveFrame.frame.units instanceof Float32Array);
	assert.ok(liveFrame.frame.sideStats instanceof Float64Array);

	// Launch a bomb and request handoff
	await globalThis.self.onmessage({
		data: {
			type: "COMMAND",
			epoch: 1,
			command: {
				type: "LAUNCH_BOMB",
				startLat: 0,
				startLng: -40,
				targetLat: 0,
				targetLng: 30,
				side: 0,
			},
		},
	});
	await globalThis.self.onmessage({
		data: { type: "HANDOFF", epoch: 1, requestId: 99 },
	});
	const handoff = await handoffP;
	assert.equal(handoff.requestId, 99);
	assert.ok(handoff.handoff.owner instanceof Uint16Array);
	assert.ok(handoff.handoff.sovereign instanceof Uint16Array);
	assert.equal(handoff.handoff.owner.length, 200 * 100);
} finally {
	globalThis.self = prevSelf;
}

console.log(
	`WASM simulation worker smoke passed (${workerUrl.includes("/dist/") ? "dist" : "source"}, ${frameA.dirtyPairs.length / 2} captured cells)`,
);
process.exit(0);
