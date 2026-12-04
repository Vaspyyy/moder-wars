import assert from "node:assert/strict";
import {
	attachTimelapseTreaty,
	createTimelapseCursor,
	createTimelapseRecorder,
	dateFromDay,
	dayNumber,
	decodeRuns,
	encodeRuns,
	timelapseBytes,
} from "../src/timelapse.js";

// Run-length encoding and calendar helpers round-trip.
{
	const a = new Uint16Array([1, 1, 1, 2, 2, 0, 0, 0, 0, 7]);
	const runs = encodeRuns(a);
	assert.equal(runs.values.length, 4);
	assert.deepEqual([...decodeRuns(runs)], [...a]);
	const d = { year: 2026, month: 9, day: 14 };
	assert.deepEqual(dateFromDay(dayNumber(d)), d);
}

const W = 50;
const H = 20;
const len = W * H;

/** A small war: country 1 (west) pushes into country 2 (east) column by column. */
function runWar({ budgetBytes, ticks = 600 } = {}) {
	const ctrl = new Uint16Array(len);
	const land = new Uint8Array(len).fill(2);
	for (let i = 0; i < len; i++) ctrl[i] = i % W < 25 ? 1 : 2;
	const occ = new Uint16Array(len);
	const holderAt = (i) => (occ[i] > 0 ? occ[i] : ctrl[i]);
	const recorder = createTimelapseRecorder({ intervalTicks: 10, budgetBytes });
	recorder.start({
		ctrl,
		occ,
		land,
		gridWidth: W,
		gridHeight: H,
		sides: [{ name: "West" }, { name: "East" }],
		day: dayNumber({ year: 2026, month: 1, day: 1 }),
		tick: 0,
	});
	const snapshots = []; // holder map whenever a step is emitted
	let emitted = 0;
	for (let tick = 1; tick <= ticks; tick++) {
		const pairs = [];
		const col = 25 + Math.floor(tick / 30);
		if (col < W) {
			const y = tick % H;
			const idx = y * W + col;
			occ[idx] = 1;
			pairs.push(idx, 1);
		}
		// A front-line cell flickers back and forth inside one step: no net change.
		const flicker = 5 * W + 24;
		occ[flicker] = tick % 2 ? 2 : 0;
		pairs.push(flicker, holderAt(flicker));
		recorder.record(
			{ tick, dirtyPairs: new Uint32Array(pairs) },
			holderAt,
			dayNumber({ year: 2026, month: 1, day: 1 }) + Math.floor(tick / 3),
			[1000 + tick, tick, 1000 - tick, tick * 2],
		);
		if (recorder.stepCount > emitted) {
			emitted = recorder.stepCount;
			snapshots.push(Uint16Array.from({ length: len }, (_, i) => holderAt(i)));
		}
	}
	// Peace: the east keeps its land except the conquered columns.
	const finalCtrl = new Uint16Array(len);
	for (let i = 0; i < len; i++) finalCtrl[i] = holderAt(i);
	const rec = recorder.finish({
		tick: ticks + 1,
		holderAt,
		finalCtrl,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		title: "West vs East",
	});
	return { rec, snapshots, finalCtrl, ctrl, holderAt };
}

// --- Faithful replay ----------------------------------------------------------
{
	const { rec, snapshots, finalCtrl } = runWar({ budgetBytes: 1 << 30 });
	assert.equal(rec.steps.length, snapshots.length);
	const flicker = 5 * W + 24;
	assert.ok(
		rec.steps.every(
			(s) => !s.cells.includes(flicker) || s === rec.steps.at(-1),
		),
		"cells that flip back inside a step are not stored",
	);
	const cursor = createTimelapseCursor(rec);
	assert.equal(
		cursor.length,
		rec.steps.length + 1,
		"treaty is the last position",
	);
	// Incremental stepping matches every recorded snapshot.
	for (let k = 0; k < snapshots.length; k++) {
		const pairs = cursor.step();
		assert.ok(pairs, "steps return incremental pairs");
		assert.deepEqual(cursor.view.holder, snapshots[k], `step ${k + 1}`);
	}
	// Random-access seeking (including backwards) gives the same maps.
	for (const k of [7, 2, 15, 0, snapshots.length]) {
		const view = cursor.seek(k);
		const expected = k === 0 ? null : snapshots[k - 1];
		if (expected) assert.deepEqual(view.holder, expected, `seek ${k}`);
		else assert.equal(view.holder[2 * W + 26], 2, "eve of war");
	}
	assert.equal(cursor.view.land[30], 2, "war zone hatched during the war");
	assert.equal(cursor.view.dom[0], 0);
	// Treaty position applies the post-war sovereign map and ends the war zone.
	assert.equal(cursor.step(), null, "treaty step needs a full upload");
	assert.ok(cursor.atTreaty);
	assert.deepEqual(cursor.view.ctrl, finalCtrl);
	assert.equal(cursor.view.land[30], 1);
	// Calendar and sparkline data.
	assert.ok(cursor.dayAt(cursor.length) > cursor.dayAt(0));
	const series = cursor.series();
	assert.equal(series.casualties[1].length, rec.steps.length);
	assert.ok(series.casualties[1].at(-1) > series.casualties[1][0]);
}

// --- Bounded memory: steps merge when the budget is hit, the end state is identical.
{
	const full = runWar({ budgetBytes: 1 << 30, ticks: 3000 });
	const tight = runWar({ budgetBytes: 2048, ticks: 3000 });
	assert.ok(tight.rec.steps.length < full.rec.steps.length / 2, "steps merged");
	const a = createTimelapseCursor(full.rec);
	const b = createTimelapseCursor(tight.rec);
	a.seek(full.rec.steps.length);
	b.seek(tight.rec.steps.length);
	assert.deepEqual(
		b.view.holder,
		a.view.holder,
		"merged replay ends identically",
	);
	assert.equal(tight.rec.bytes, timelapseBytes(tight.rec));
	assert.ok(tight.rec.bytes < full.rec.bytes);
}

// --- The treaty can be attached after recording ends (the conference runs later).
{
	const { rec, finalCtrl } = runWar({ budgetBytes: 1 << 30 });
	const late = { ...rec, treaty: null };
	const settled = new Uint16Array(finalCtrl);
	settled[0] = 2; // the conference hands one more cell over
	attachTimelapseTreaty(late, settled);
	const cursor = createTimelapseCursor(late);
	cursor.seek(cursor.length);
	assert.deepEqual(cursor.view.ctrl, settled);
	assert.equal(cursor.view.holder[0], 2);
}

console.log(
	"Timelapse: delta recording, flicker suppression, seek/step replay, treaty frame and bounded memory passed",
);
