import assert from "node:assert/strict";
import {
	buildWarEntry,
	CHRONICLE_KEY,
	countryPower,
	createChronicle,
	MAX_CHRONICLE_ENTRIES,
	powerSeries,
} from "../src/chronicle.js";

function memoryStorage() {
	const data = new Map();
	return {
		getItem: (k) => (data.has(k) ? data.get(k) : null),
		setItem: (k, v) => data.set(k, String(v)),
		data,
	};
}

const war = (n, scenarioId = "world_map_2026", power = []) =>
	buildWarEntry({
		id: `war-${n}`,
		scenarioId,
		startDay: 20_000 + n * 100,
		endDay: 20_000 + n * 100 + 45,
		sides: [
			{
				name: "Germany",
				color: "#556677",
				countries: ["Germany"],
				casualties: 1234.6,
				startCells: 1000,
				endCells: 1300,
			},
			{
				name: "Poland",
				color: "#bb3344",
				countries: ["Poland"],
				casualties: 9000,
				startCells: 800,
				endCells: 500,
			},
		],
		outcome: "Germany victorious",
		clauses: ["Poland cedes border provinces to Germany"],
		headlines: ["The fall of Warsaw"],
		biggestPocket: { men: 48_000, place: "Lodz" },
		peakTension: 77.4,
		reactions: { interventions: 1, pacts: 2, lendLease: 3 },
		power,
	});

// Entries are normalized for storage.
{
	const e = war(1);
	assert.equal(e.title, "Germany vs Poland");
	assert.equal(e.durationDays, 45);
	assert.equal(e.sides[0].casualties, 1235);
	assert.equal(e.peakTension, 77);
	assert.deepEqual(e.biggestPocket, { men: 48_000, place: "Lodz" });
	assert.equal(buildWarEntry({ sides: [{}, {}, {}] }).title, "War of 3 powers");
}

// Persistence, filtering, the entry cap and clearing.
{
	const storage = memoryStorage();
	const chronicle = createChronicle(storage);
	chronicle.add(war(1));
	chronicle.add(war(2, "ukraine_2023"));
	assert.equal(createChronicle(storage).entries.length, 2, "survives a reload");
	assert.equal(chronicle.forScenario("ukraine_2023").length, 1);
	for (let n = 3; n < MAX_CHRONICLE_ENTRIES + 10; n++) chronicle.add(war(n));
	assert.equal(
		chronicle.entries.length,
		MAX_CHRONICLE_ENTRIES,
		"oldest wars drop off",
	);
	assert.equal(
		chronicle.entries[0].id,
		"war-10",
		"69 added, the newest 60 kept",
	);
	chronicle.clear("world_map_2026");
	assert.equal(chronicle.entries.length, 0);
	assert.equal(
		chronicle.add({ nope: true }),
		null,
		"malformed entries are refused",
	);
}

// Broken or unavailable storage never breaks the game.
{
	const broken = memoryStorage();
	broken.data.set(CHRONICLE_KEY, "{not json");
	assert.deepEqual(createChronicle(broken).entries, []);
	const throwing = {
		getItem() {
			throw new Error("blocked");
		},
		setItem() {
			throw new Error("blocked");
		},
	};
	const chronicle = createChronicle(throwing);
	chronicle.add(war(1));
	assert.equal(chronicle.entries.length, 1, "works in memory without storage");
	assert.equal(createChronicle(null).entries.length, 0);
}

// Power snapshots and the campaign power series.
{
	const ctrl = new Uint16Array([1, 1, 1, 2, 2, 3, 0, 1]);
	const land = new Uint8Array([1, 1, 1, 1, 1, 1, 1, 0]);
	const meta = [
		{ id: 1, name: "Alpha", color: "#111111" },
		{ id: 2, name: "Beta", color: "#222222" },
		{ id: 3, name: "Gamma", color: "#333333" },
	];
	const power = countryPower(ctrl, land, meta, 2);
	assert.deepEqual(
		power.map((p) => [p.name, p.share]),
		[
			["Alpha", 42.86],
			["Beta", 28.57],
		],
		"shares of all land, strongest first, water and unowned excluded",
	);
	const entries = [
		war(1, "s", [
			{ id: 1, name: "Alpha", color: "#111", share: 30 },
			{ id: 2, name: "Beta", color: "#222", share: 20 },
		]),
		war(2, "s", []),
		war(3, "s", [
			{ id: 2, name: "Beta", color: "#222", share: 35 },
			{ id: 3, name: "Gamma", color: "#333", share: 5 },
		]),
	];
	const series = powerSeries(entries, 6);
	assert.deepEqual(
		series.labels,
		["War 1", "War 2"],
		"wars without a snapshot are skipped",
	);
	assert.deepEqual(
		series.nations.map((n) => [n.name, n.values]),
		[
			["Beta", [20, 35]],
			["Gamma", [null, 5]],
		],
		"nations ranked by the latest war; gaps where a nation was not ranked",
	);
	assert.deepEqual(powerSeries([], 6), { labels: [], nations: [] });
	const withIce = countryPower(
		new Uint16Array([4, 4, 4, 4, 1, 2]),
		new Uint8Array(6).fill(1),
		[...meta, { id: 4, name: "Antarctica", iso2: "AQ", color: "#fff" }],
		3,
	);
	assert.deepEqual(
		withIce.map((p) => [p.name, p.share]),
		[
			["Alpha", 50],
			["Beta", 50],
		],
		"Antarctica is not a great power and does not count as land",
	);
}

console.log(
	"Chronicle: entries, persistence, caps, broken storage and power series passed",
);
