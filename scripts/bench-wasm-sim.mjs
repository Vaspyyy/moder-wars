/**
 * Standalone benchmark for the Rust/WASM simulation engine (`mw_web_sim.wasm`)
 * using real compiled scenario geography (`world-map-2026-v3.mwsc.gz`).
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import "./register-types.mjs";
import { decodeScenarioBinary } from "../src/scenario-codec.js";

const { WasmSimulationEngine } = await import("../src/wasm-sim-adapter.ts");
const { createTimelapseRecorder } = await import("../src/timelapse.js");

const wasmBytes = readFileSync(
	new URL("../assets/wasm/mw_web_sim.wasm", import.meta.url),
);
const rawBytes = gunzipSync(
	readFileSync(
		new URL(
			"../assets/maps/compiled/world-map-2026-v3.mwsc.gz",
			import.meta.url,
		),
	),
);

async function benchCase(
	name,
	sidePatterns,
	gridWidth,
	gridHeight,
	unitCount,
	timelapseTicks = 0,
) {
	const gridRes = 360 / gridWidth;
	const decoded = decodeScenarioBinary(rawBytes, {
		targetWidth: gridWidth,
		targetHeight: gridHeight,
		targetGridRes: gridRes,
	});
	const { scenario } = decoded;
	const len = gridWidth * gridHeight;
	const owner = new Uint16Array(decoded.worldControl);
	const sovereign = new Uint16Array(owner);
	const deJure = new Uint16Array(decoded.deJure || owner);
	const landMask = new Uint8Array(decoded.land);

	const findCountryByName = (pattern) => {
		const re = new RegExp(pattern, "i");
		return (scenario.metadata || []).find((m) => m && re.test(m.name));
	};

	const countries = [];
	const sideIds = sidePatterns.map(() => new Set());
	const sideByCid = new Int8Array(2048).fill(-1);
	for (let s = 0; s < sidePatterns.length; s++) {
		for (const pat of sidePatterns[s]) {
			const meta = findCountryByName(pat);
			if (!meta) continue;
			sideIds[s].add(meta.id);
			sideByCid[meta.id] = s;
			countries.push({
				id: meta.id,
				side: s,
				role: "OFFENSE",
				strategy: "AGGRESSIVE",
				buff: "none",
				pop: meta.pop || 50_000_000,
				initialCells: 0,
			});
		}
	}

	const cellsByCountry = new Map();
	for (let i = 0; i < len; i++) {
		const cid = owner[i];
		if (cid > 0 && sideByCid[cid] >= 0) {
			landMask[i] = 2;
			let list = cellsByCountry.get(cid);
			if (!list) {
				list = [];
				cellsByCountry.set(cid, list);
			}
			list.push(i);
		} else if (landMask[i] > 0) {
			landMask[i] = 1;
		}
	}

	const units = [];
	const perCountry = Math.max(20, Math.floor(unitCount / countries.length));
	for (const c of countries) {
		const cells = cellsByCountry.get(c.id) || [];
		if (!cells.length) continue;
		const stride = Math.max(1, Math.floor(cells.length / perCountry));
		for (let k = 0; k < perCountry; k++) {
			const idx = cells[(k * stride) % cells.length];
			const x = idx % gridWidth;
			const y = (idx - x) / gridWidth;
			units.push({
				lat: (y + 0.5) * gridRes - 90,
				lng: (x + 0.5) * gridRes - 180,
				countryId: c.id,
				side: c.side,
				personnel: 10_000,
			});
		}
	}

	const hostilityMatrix = [];
	for (let a = 0; a < sidePatterns.length; a++) {
		for (let b = a + 1; b < sidePatterns.length; b++) {
			hostilityMatrix.push([a, b, true]);
		}
	}

	const cities = [];
	for (const city of scenario.cities || []) {
		const x = Math.min(
			gridWidth - 1,
			Math.max(0, Math.floor((city.lng + 180) / gridRes)),
		);
		const y = Math.min(
			gridHeight - 1,
			Math.max(0, Math.floor((city.lat + 90) / gridRes)),
		);
		const cell = y * gridWidth + x;
		if (sideByCid[owner[cell]] >= 0) {
			cities.push({
				cell,
				sovereignId: owner[cell],
				pop: city.pop || 100_000,
				isCapital: Boolean(city.isCapital),
			});
		}
	}

	const eng = await WasmSimulationEngine.create(wasmBytes);
	const tInit0 = performance.now();
	eng.init({
		gridWidth,
		gridHeight,
		gridRes,
		seed: 1337,
		owner,
		sovereign,
		deJure,
		landMask,
		terrainMask: null,
		riverMask: null,
		mountainsEnabled: true,
		bombsDisabled: false,
		peaceTreatiesDisabled: true,
		warGraceTicks: 0,
		maxUnitsPerSide: 2800,
		nominalPersonnel: 10_000,
		unitBaseHealth: 100,
		countries,
		hostilityMatrix,
		cities,
		bases: [],
		sideManpower: sidePatterns.map((_, s) => ({
			side: s,
			totalSoldiers: 3_000_000,
			recruitable: 2_000_000,
			soldiersPerUnit: 10_000,
		})),
		units,
	});
	const initMs = performance.now() - tInit0;

	// Warmup
	eng.step(30);
	eng.extractFrame();

	// Measure 120 ticks + binary frame extraction
	const samples = [];
	const extractSamples = [];
	let totalDirty = 0;
	for (let t = 0; t < 120; t++) {
		const s0 = performance.now();
		eng.step(1);
		const s1 = performance.now();
		const frame = eng.extractFrame();
		const s2 = performance.now();
		samples.push(s1 - s0);
		extractSamples.push(s2 - s1);
		totalDirty += frame.dirtyPairs.length / 2;
	}
	samples.sort((a, b) => a - b);
	extractSamples.sort((a, b) => a - b);
	const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
	const extMean =
		extractSamples.reduce((a, b) => a + b, 0) / extractSamples.length;
	const p50 = samples[Math.floor(samples.length * 0.5)];
	const p95 = samples[Math.floor(samples.length * 0.95)];
	const max = samples[samples.length - 1];

	console.log(
		`${name.padEnd(26)} c=${countries.length} u=${String(units.length).padStart(4)}  init=${initMs.toFixed(1)}ms  simMean=${mean.toFixed(3)}ms  p50=${p50.toFixed(3)}ms  p95=${p95.toFixed(3)}ms  max=${max.toFixed(3)}ms  extract=${extMean.toFixed(3)}ms  captured=${totalDirty}  over=${eng.warOver}`,
	);
	if (timelapseTicks > 0) {
		// Record a long stretch of the war as the timelapse recorder would in the game.
		const occ = new Uint16Array(len);
		const holderAt = (i) => (occ[i] > 0 ? occ[i] : sovereign[i]);
		const recorder = createTimelapseRecorder();
		recorder.start({
			ctrl: sovereign,
			occ,
			land: landMask,
			gridWidth,
			gridHeight,
			sides: sidePatterns.map((p) => ({ name: p.join("+") })),
			day: 0,
			tick: 150,
		});
		let flips = 0;
		const t0 = performance.now();
		let recordMs = 0;
		for (let t = 0; t < timelapseTicks && !eng.warOver; t++) {
			eng.step(1);
			const frame = eng.extractFrame();
			const d = frame.dirtyPairs;
			for (let p = 0; p + 1 < d.length; p += 2) occ[d[p]] = d[p + 1];
			flips += d.length / 2;
			const r0 = performance.now();
			recorder.record(frame, holderAt, Math.floor(frame.tick / 30), [0, 0]);
			recordMs += performance.now() - r0;
		}
		const rec = recorder.finish({ tick: timelapseTicks + 151, holderAt });
		console.log(
			`${"  timelapse".padEnd(26)} ticks=${timelapseTicks} flips=${flips} steps=${rec.steps.length} interval=${recorder.intervalTicks} memory=${(rec.bytes / 1024).toFixed(0)}KiB  record=${(recordMs / timelapseTicks).toFixed(3)}ms/tick  total=${((performance.now() - t0) / 1000).toFixed(1)}s`,
		);
	}
}

console.log(
	`WASM binary size: ${(wasmBytes.byteLength / 1024).toFixed(1)} KiB`,
);
await benchCase(
	"regional (2400x1200)",
	[["France"], ["Germany"]],
	2400,
	1200,
	600,
);
await benchCase("large (2400x1200)", [["Russia"], ["China"]], 2400, 1200, 2800);
await benchCase(
	"ffa 4-way (2400x1200)",
	[["France"], ["Germany"], ["Poland"], ["Italy"]],
	2400,
	1200,
	1600,
);
await benchCase(
	"large FULL (3600x1800)",
	[["Russia"], ["China"]],
	3600,
	1800,
	2800,
);
if (process.argv.includes("--timelapse")) {
	// 18,000 ticks is ten minutes of simulation at 1x.
	await benchCase(
		"timelapse (2400x1200)",
		[["Russia"], ["China"]],
		2400,
		1200,
		2800,
		18_000,
	);
}
