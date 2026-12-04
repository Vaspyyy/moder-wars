import assert from "node:assert/strict";
import {
	ANNEX_SHARE,
	DMZ_WIDTH,
	describeClauses,
	releaseDemilitarizedZones,
	runPeaceConference,
	TREATY_NEGOTIATED,
	TREATY_VICTORY,
	TREATY_WHITE_PEACE,
} from "../src/peace-conference.js";

const W = 60;
const H = 30;
const names = {
	1: "Germany",
	2: "Poland",
	3: "France",
	4: "Luxembourg",
	5: "Lithuania",
};
const pops = { 1: 83e6, 2: 38e6, 3: 68e6, 4: 0.6e6, 5: 2.8e6 };
const nameOf = (id) => names[id] || `#${id}`;

/** Fresh maps: every land cell is war zone; `paint(x, y)` returns the owner id. */
function world(paint) {
	const len = W * H;
	const ctrl = new Uint16Array(len);
	const land = new Uint8Array(len).fill(2);
	for (let y = 0; y < H; y++) {
		for (let x = 0; x < W; x++) ctrl[y * W + x] = paint(x, y);
	}
	return {
		ctrl,
		prewar: new Uint16Array(ctrl),
		deJure: new Uint16Array(ctrl),
		occ: new Uint16Array(len),
		land,
	};
}
const count = (arr, fn) => {
	let n = 0;
	for (let i = 0; i < arr.length; i++) if (fn(arr[i], i)) n++;
	return n;
};
const base = {
	gridWidth: W,
	gridHeight: H,
	isHostile: (a, b) => a !== b,
	popOf: (id) => pops[id] || 0,
};

// --- 1. Poland capitulates after full occupation: puppet, border annexation, restored
//        claims and a liberated Lithuanian buffer state.
{
	const m = world((x) => (x < 20 ? 1 : 2));
	for (let y = 0; y < H; y++) {
		for (let x = 45; x < 50; x++) m.deJure[y * W + x] = 5; // annexed long ago
	}
	for (let y = 0; y < 5; y++) {
		for (let x = 40; x < 42; x++) m.deJure[y * W + x] = 1; // German claim
	}
	// Capitulation already handed Poland's land to Germany mid-war.
	for (let i = 0; i < m.ctrl.length; i++) {
		if (m.ctrl[i] === 2) {
			m.ctrl[i] = 1;
			m.occ[i] = 1;
		}
	}
	const r = runPeaceConference({
		...m,
		...base,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	const polandPre = count(m.prewar, (v) => v === 2);
	assert.deepEqual(r.puppets, [[2, 1]], "Poland survives as a German puppet");
	const germanGain = count(
		r.finalOwner,
		(v, i) => v === 1 && m.prewar[i] === 2,
	);
	assert.ok(
		germanGain <= Math.round(polandPre * ANNEX_SHARE) + 10,
		`annexation capped (${germanGain})`,
	);
	assert.ok(germanGain >= polandPre * 0.2, "Germany keeps a border belt");
	// The belt hugs the old border: every annexed cell is west of every returned one.
	let maxGermanX = 0;
	let minPolishX = W;
	for (let i = 0; i < r.finalOwner.length; i++) {
		const x = i % W;
		if (m.prewar[i] !== 2 || m.deJure[i] !== 2) continue;
		if (r.finalOwner[i] === 1) maxGermanX = Math.max(maxGermanX, x);
		if (r.finalOwner[i] === 2) minPolishX = Math.min(minPolishX, x);
	}
	assert.ok(maxGermanX < minPolishX, "annexed land is nearest Germany");
	assert.deepEqual(r.liberated, [5], "Lithuania is re-founded");
	assert.equal(
		count(r.finalOwner, (v) => v === 5),
		5 * H,
	);
	assert.equal(r.finalOwner[2 * W + 41], 1, "German claims return to Germany");
	assert.equal(
		count(r.dmz, (v) => v),
		0,
		"no DMZ along a puppet's border",
	);
	const lines = describeClauses(r.clauses, nameOf);
	assert.ok(lines.includes("Poland becomes a puppet state of Germany"));
	assert.ok(
		lines.includes("Lithuania is restored as an independent buffer state"),
	);
	assert.ok(lines.includes("Germany recovers its lost lands"));
	assert.ok(r.changed);
}

// --- 2. France loses a border strip but fights on: cession plus a demilitarized zone.
{
	const m = world((x) => (x < 30 ? 1 : 3));
	for (let y = 0; y < H; y++) {
		for (let x = 30; x < 36; x++) m.occ[y * W + x] = 1; // 20% of France occupied
	}
	// France holds a small German salient that must go back.
	for (let y = 0; y < 3; y++) m.occ[y * W + 28] = 3;
	const r = runPeaceConference({
		...m,
		...base,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 3, side: 1 },
		],
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.equal(r.puppets.length, 0, "France stays independent");
	assert.equal(
		count(r.finalOwner, (v, i) => v === 1 && m.prewar[i] === 3),
		6 * H,
	);
	assert.equal(r.finalOwner[28], 1, "victors recover their own land");
	for (let y = 0; y < H; y++) {
		for (let x = 36; x < 36 + DMZ_WIDTH; x++) {
			assert.equal(r.dmz[y * W + x], 1, `DMZ at ${x},${y}`);
		}
		assert.equal(r.dmz[y * W + 36 + DMZ_WIDTH], 0);
		assert.equal(r.dmz[y * W + 35], 0, "the DMZ is on the loser's side");
	}
	const lines = describeClauses(r.clauses, nameOf);
	assert.ok(lines.includes("France cedes border provinces to Germany"));
	assert.ok(
		lines.includes("A demilitarized zone separates Germany and France"),
	);
}

// --- 3. A small, overrun nation is annexed outright.
{
	const m = world((x, y) => (x >= 25 && x < 30 && y >= 10 && y < 15 ? 4 : 1));
	for (let i = 0; i < m.ctrl.length; i++) if (m.ctrl[i] === 4) m.occ[i] = 1;
	const r = runPeaceConference({
		...m,
		...base,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 4, side: 1 },
		],
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.equal(
		count(r.finalOwner, (v) => v === 4),
		0,
	);
	assert.deepEqual(describeClauses(r.clauses, nameOf), [
		"Luxembourg is annexed by Germany",
	]);
}

// --- 4. Negotiated peace freezes the front and still demilitarizes it; white peace restores.
{
	const m = world((x) => (x < 30 ? 1 : 3));
	for (let y = 0; y < H; y++) {
		for (let x = 30; x < 34; x++) m.occ[y * W + x] = 1;
	}
	const input = {
		...m,
		...base,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 3, side: 1 },
		],
		winnerSide: -1,
	};
	const r = runPeaceConference({ ...input, treatyType: TREATY_NEGOTIATED });
	assert.equal(
		count(r.finalOwner, (v, i) => v === 1 && m.prewar[i] === 3),
		4 * H,
	);
	assert.ok(count(r.dmz, (v) => v) >= DMZ_WIDTH * H);
	const white = runPeaceConference({
		...input,
		treatyType: TREATY_WHITE_PEACE,
	});
	assert.equal(
		count(white.finalOwner, (v, i) => v !== m.prewar[i]),
		0,
	);

	// The next war re-militarizes combatants' DMZ land and reports broken treaties.
	const mask = new Uint8Array(r.dmz);
	const treaties = [{ a: 1, b: 3 }];
	const released = releaseDemilitarizedZones(
		mask,
		r.finalOwner,
		treaties,
		(id) => (id === 1 ? 0 : id === 3 ? 1 : -1),
		(a, b) => a !== b,
	);
	assert.equal(released.broken.length, 1);
	assert.equal(
		count(mask, (v) => v),
		0,
	);
	const quiet = releaseDemilitarizedZones(
		new Uint8Array(r.dmz),
		r.finalOwner,
		treaties,
		() => -1,
		() => true,
	);
	assert.equal(quiet.broken.length, 0, "a war elsewhere keeps the DMZ");
	assert.equal(quiet.cleared, 0);
}

console.log(
	"Peace conference: puppets, capped annexation, cessions, liberation, restored claims, DMZs and white peace passed",
);
