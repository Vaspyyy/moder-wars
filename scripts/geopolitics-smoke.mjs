import assert from "node:assert/strict";
import {
	createGeopolitics,
	TENSION_THRESHOLDS,
	tensionLevel,
} from "../src/geopolitics.js";

// Germany (side 0) invades Poland (side 1); France, Czechia and Lithuania watch.
const countryMetadata = [
	{ id: 1, name: "Germany", pop: 83_000_000 },
	{ id: 2, name: "Poland", pop: 38_000_000 },
	{ id: 3, name: "France", pop: 68_000_000 },
	{ id: 4, name: "Czechia", pop: 10_500_000 },
	{ id: 5, name: "Lithuania", pop: 2_800_000 },
	{ id: 6, name: "Vichy Puppet", pop: 5_000_000, overlordId: 1 },
];
const runtime = {
	countryMetadata,
	gameState: "SIMULATING",
	_simTickCount: 0,
	sides: [[{ id: 1, initialCells: 1000 }], [{ id: 2, initialCells: 800 }]],
	latestCountryStats: new Map([
		[1, { controlled: 1000, occupied: 1000 }],
		[2, { controlled: 800, occupied: 800 }],
	]),
	areSidesHostile: (a, b) => a !== b,
	getSideDisplayName: (s) => (s === 0 ? "Germany" : "Poland"),
};
const adjacency = new Map([
	[1, new Set([2, 3, 4, 6])],
	[2, new Set([1, 5])],
]);
const published = [];
const aid = [];
const joins = [];
let alliancesChanged = 0;
const geo = createGeopolitics(runtime, {
	publish: (item) => published.push(item),
	lendLease: (a) => aid.push(a),
	intervene: (id, side) => {
		joins.push([id, side]);
		runtime.sides[side].push({ id, initialCells: 500 });
	},
	getAdjacency: () => adjacency,
	onAlliancesChanged: () => alliancesChanged++,
	random: () => 0.1,
});

geo.onWarStart();
assert.ok(geo.tension >= 14 && geo.tension < 30, "war start raises tension");
assert.equal(tensionLevel(10), "Calm");
assert.equal(tensionLevel(80), "World War");

// Germany rolls through Poland: occupied land drives tension upward each sim-second.
for (let sec = 1; sec <= 240; sec++) {
	runtime._simTickCount = sec * 30;
	const taken = Math.min(700, sec * 6);
	runtime.latestCountryStats.set(1, {
		controlled: 1000,
		occupied: 1000 + taken,
	});
	runtime.latestCountryStats.set(2, {
		controlled: 800 - taken,
		occupied: 800 - taken,
	});
	if (sec === 60) geo.notify("capitalFallen");
	geo.tick();
}

assert.ok(geo.tension >= TENSION_THRESHOLDS.intervention, "conquest escalates");
assert.ok(aid.length >= 1, "a neutral great power sends lend-lease");
assert.equal(aid[0].side, 1, "aid goes to the victim");
assert.ok(aid[0].manpower >= 5_000);
const llHeadline = published.find((p) => p.kind === "lend-lease");
assert.match(llHeadline.headline, /^France announces lend-lease to Poland/);
assert.ok(
	published.some((p) => p.kind === "pact"),
	"neighbours sign a pact",
);
assert.ok(alliancesChanged >= 1);
assert.ok(joins.length >= 1, "a neighbour intervenes");
assert.equal(joins[0][1], 1, "intervener joins the victim");
assert.notEqual(joins[0][0], 6, "puppets of the aggressor never intervene");
assert.notEqual(joins[0][0], 5, "only neighbours of the aggressor intervene");
assert.ok(
	published.some(
		(p) =>
			p.kind === "intervention" &&
			p.major &&
			/declares war on Germany/.test(p.headline),
	),
);
assert.ok(geo.stats().interventions <= 3);

const before = geo.tension;
geo.notify("peaceSigned");
geo.onWarEnd();
assert.ok(geo.tension < before - 30, "peace calms the world");

// A coalition war of many nations opens at crisis-level tension.
{
	const bloc = createGeopolitics({
		...runtime,
		sides: [
			Array.from({ length: 16 }, (_, i) => ({ id: 100 + i, initialCells: 10 })),
			Array.from({ length: 5 }, (_, i) => ({ id: 200 + i, initialCells: 10 })),
		],
	});
	bloc.onWarStart();
	assert.ok(bloc.tension >= 50, `bloc war starts in crisis (${bloc.tension})`);
}

console.log(
	"Geopolitics: world tension, lend-lease, defensive pacts and neighbour interventions passed",
);
