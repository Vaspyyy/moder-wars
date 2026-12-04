/**
 * War timelapse: records a war as compact ownership deltas and plays it back.
 *
 * Recording keeps run-length encoded pre-war maps plus, every few simulated ticks,
 * only the cells whose holder changed since the previous step (net of cells that
 * flipped back). When the steps outgrow the memory budget, neighbouring steps are
 * merged and the step interval doubles, so a war of any length stays bounded.
 *
 * Pure: no DOM, so it runs in Node smoke tests.
 */

const DEFAULT_INTERVAL_TICKS = 15; // half a simulated second at 30 ticks/s
const DEFAULT_BUDGET_BYTES = 6 * 1024 * 1024;

/** Run-length encode a typed array into `{ values, lengths, size }`. */
export function encodeRuns(array) {
	const values = [];
	const lengths = [];
	let i = 0;
	while (i < array.length) {
		const v = array[i];
		let j = i + 1;
		while (j < array.length && array[j] === v) j++;
		values.push(v);
		lengths.push(j - i);
		i = j;
	}
	const Ctor = array.constructor;
	return {
		values: new Ctor(values),
		lengths: new Uint32Array(lengths),
		size: array.length,
	};
}

/**
 * Decode `encodeRuns` output into a new array of `Ctor`.
 * @param {{ values: ArrayLike<number>, lengths: Uint32Array, size: number }} runs
 * @param {any} [Ctor] typed array constructor
 */
export function decodeRuns(runs, Ctor = Uint16Array) {
	const out = new Ctor(runs.size);
	let at = 0;
	for (let r = 0; r < runs.values.length; r++) {
		out.fill(runs.values[r], at, at + runs.lengths[r]);
		at += runs.lengths[r];
	}
	return out;
}

const runsBytes = (runs) =>
	runs ? runs.values.byteLength + runs.lengths.byteLength : 0;

/** Days since 1970-01-01 for a `{year, month, day}` game date. */
export function dayNumber(date) {
	if (!date) return 0;
	return Math.floor(
		Date.UTC(
			Number(date.year) || 2026,
			(Number(date.month) || 1) - 1,
			Number(date.day) || 1,
		) / 86_400_000,
	);
}

/** `{year, month, day}` for a day number. */
export function dateFromDay(day) {
	const d = new Date(day * 86_400_000);
	return {
		year: d.getUTCFullYear(),
		month: d.getUTCMonth() + 1,
		day: d.getUTCDate(),
	};
}

/**
 * @param {object} [options]
 * @param {number} [options.intervalTicks]
 * @param {number} [options.budgetBytes] cap for the recorded steps
 */
export function createTimelapseRecorder(options = {}) {
	const budgetBytes = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
	let interval = options.intervalTicks ?? DEFAULT_INTERVAL_TICKS;
	let recording = null;
	let recorded = null; // holder per cell as of the last emitted step
	let pending = null; // cells touched since the last step
	let pendingMark = null;
	let pendingCount = 0;
	let lastEmitTick = 0;
	let stepBytes = 0;
	let latestSides = null;
	let latestDay = 0;

	function start({ ctrl, occ, land, gridWidth, gridHeight, sides, day, tick }) {
		const len = Math.min(ctrl.length, gridWidth * gridHeight);
		const holder = new Uint16Array(len);
		for (let i = 0; i < len; i++) {
			const o = occ ? occ[i] : 0;
			holder[i] = o > 0 ? o : ctrl[i];
		}
		const zone = new Uint8Array(len);
		for (let i = 0; i < len; i++) zone[i] = land[i];
		recording = {
			gridWidth,
			gridHeight,
			startDay: day || 0,
			endDay: day || 0,
			startTick: tick || 0,
			sides: (sides || []).map((s) => ({ name: s.name, color: s.color })),
			sovereign: encodeRuns(ctrl.subarray(0, len)),
			holder: encodeRuns(holder),
			land: encodeRuns(zone),
			steps: [],
			treaty: null,
			combatants: [],
		};
		recorded = holder;
		pending = new Int32Array(Math.min(len, 1 << 20));
		pendingMark = new Uint8Array(len);
		pendingCount = 0;
		lastEmitTick = tick || 0;
		stepBytes = 0;
		latestSides = null;
		latestDay = day || 0;
	}

	function touch(idx) {
		if (pendingMark[idx]) return;
		pendingMark[idx] = 1;
		if (pendingCount === pending.length) {
			const grown = new Int32Array(
				Math.min(recorded.length, pending.length * 2),
			);
			grown.set(pending);
			pending = grown;
		}
		pending[pendingCount++] = idx;
	}

	/**
	 * Feed one simulation frame.
	 * @param {{tick:number, dirtyPairs?:Uint32Array}} frame
	 * @param {(idx:number) => number} holderAt current holder of a cell (main-thread mirror)
	 * @param {number} day current game day number
	 * @param {Float32Array|number[]} sideStats per side `[cells, casualties]`
	 */
	function record(frame, holderAt, day, sideStats) {
		if (!recording || !frame) return;
		const dirty = frame.dirtyPairs;
		if (dirty?.length) {
			for (let p = 0; p + 1 < dirty.length; p += 2) {
				const idx = dirty[p];
				if (idx < recorded.length) touch(idx);
			}
		}
		latestDay = day || latestDay;
		if (sideStats) latestSides = Float32Array.from(sideStats);
		if (frame.tick - lastEmitTick >= interval) emit(frame.tick, holderAt);
	}

	function emit(tick, holderAt) {
		const cells = [];
		const owners = [];
		for (let k = 0; k < pendingCount; k++) {
			const idx = pending[k];
			pendingMark[idx] = 0;
			const now = holderAt(idx);
			if (now !== recorded[idx]) {
				cells.push(idx);
				owners.push(now);
				recorded[idx] = now;
			}
		}
		pendingCount = 0;
		lastEmitTick = tick;
		const step = {
			tick,
			day: latestDay,
			cells: new Uint32Array(cells),
			owners: new Uint16Array(owners),
			sides: latestSides || new Float32Array(0),
		};
		recording.steps.push(step);
		recording.endDay = latestDay;
		stepBytes +=
			step.cells.byteLength +
			step.owners.byteLength +
			step.sides.byteLength +
			24;
		if (stepBytes > budgetBytes && recording.steps.length > 8) compact();
	}

	/** Merge neighbouring steps (later owner wins) and double the interval. */
	function compact() {
		const merged = [];
		const steps = recording.steps;
		for (let k = 0; k < steps.length; k += 2) {
			const a = steps[k];
			const b = steps[k + 1];
			if (!b) {
				merged.push(a);
				continue;
			}
			const owner = new Map();
			for (let i = 0; i < a.cells.length; i++)
				owner.set(a.cells[i], a.owners[i]);
			for (let i = 0; i < b.cells.length; i++)
				owner.set(b.cells[i], b.owners[i]);
			const cells = new Uint32Array(owner.size);
			const owners = new Uint16Array(owner.size);
			let n = 0;
			for (const [cell, o] of owner) {
				cells[n] = cell;
				owners[n++] = o;
			}
			merged.push({ tick: b.tick, day: b.day, cells, owners, sides: b.sides });
		}
		recording.steps = merged;
		interval *= 2;
		stepBytes = 0;
		for (const s of merged) {
			stepBytes +=
				s.cells.byteLength + s.owners.byteLength + s.sides.byteLength + 24;
		}
	}

	/**
	 * End the recording. `finalCtrl` is the sovereign map after the peace treaty;
	 * `combatants` maps every fighting nation to its side for colouring the replay.
	 * @param {{ tick?: number, holderAt?: (idx: number) => number, finalCtrl?: Uint16Array,
	 *   combatants?: Array<{id: number, side: number}>, title?: string }} [options]
	 */
	function finish({ tick, holderAt, finalCtrl, combatants, title } = {}) {
		if (!recording) return null;
		if (pendingCount && holderAt) emit(tick ?? lastEmitTick + 1, holderAt);
		if (finalCtrl) {
			const sovereign = decodeRuns(recording.sovereign);
			const cells = [];
			const owners = [];
			for (let i = 0; i < sovereign.length && i < finalCtrl.length; i++) {
				if (finalCtrl[i] !== sovereign[i] || finalCtrl[i] !== recorded[i]) {
					cells.push(i);
					owners.push(finalCtrl[i]);
				}
			}
			recording.treaty = {
				cells: new Uint32Array(cells),
				owners: new Uint16Array(owners),
			};
		}
		recording.combatants = (combatants || []).map((c) => ({
			id: c.id,
			side: c.side,
		}));
		recording.title = title || "";
		const done = recording;
		done.bytes = timelapseBytes(done);
		recording = null;
		recorded = null;
		pending = null;
		pendingMark = null;
		return done;
	}

	return {
		start,
		record,
		finish,
		cancel() {
			recording = null;
			recorded = null;
			pending = null;
			pendingMark = null;
		},
		get active() {
			return Boolean(recording);
		},
		get intervalTicks() {
			return interval;
		},
		get stepCount() {
			return recording?.steps.length || 0;
		},
		get bytes() {
			return recording ? stepBytes + timelapseBaseBytes(recording) : 0;
		},
	};
}

function timelapseBaseBytes(rec) {
	return runsBytes(rec.sovereign) + runsBytes(rec.holder) + runsBytes(rec.land);
}

/**
 * Attach the post-war map (after the peace conference) as the recording's last
 * position: every cell whose final owner differs from its last recorded holder or
 * its pre-war sovereign.
 */
export function attachTimelapseTreaty(rec, finalCtrl) {
	if (!rec || !finalCtrl) return rec;
	const sovereign = decodeRuns(rec.sovereign);
	const holder = decodeRuns(rec.holder);
	for (const s of rec.steps) {
		for (let i = 0; i < s.cells.length; i++) holder[s.cells[i]] = s.owners[i];
	}
	const cells = [];
	const owners = [];
	const len = Math.min(sovereign.length, finalCtrl.length);
	for (let i = 0; i < len; i++) {
		if (finalCtrl[i] !== sovereign[i] || finalCtrl[i] !== holder[i]) {
			cells.push(i);
			owners.push(finalCtrl[i]);
		}
	}
	rec.treaty = {
		cells: new Uint32Array(cells),
		owners: new Uint16Array(owners),
	};
	rec.bytes = timelapseBytes(rec);
	return rec;
}

/** Memory held by a finished recording, in bytes. */
export function timelapseBytes(rec) {
	let bytes = timelapseBaseBytes(rec);
	for (const s of rec.steps) {
		bytes += s.cells.byteLength + s.owners.byteLength + s.sides.byteLength + 24;
	}
	if (rec.treaty)
		bytes += rec.treaty.cells.byteLength + rec.treaty.owners.byteLength;
	return bytes;
}

/**
 * Playback state over a finished recording. Position 0 is the eve of war, positions
 * 1..steps.length are the recorded steps, and the last position is the treaty map.
 */
export function createTimelapseCursor(rec) {
	const sovereignStart = decodeRuns(rec.sovereign);
	const holderStart = decodeRuns(rec.holder);
	const landStart = decodeRuns(rec.land, Uint8Array);
	const sideOf = new Int8Array(65536).fill(-1);
	for (const c of rec.combatants || []) {
		if (c.id > 0 && c.id < 65536 && c.side >= 0) sideOf[c.id] = c.side;
	}
	const len = sovereignStart.length;
	const view = {
		ctrl: new Uint16Array(sovereignStart),
		holder: new Uint16Array(holderStart),
		land: new Uint8Array(len),
		dom: new Int8Array(len),
		sideMap: sideOf,
	};
	const zone = new Uint8Array(len);
	for (let i = 0; i < len; i++) zone[i] = landStart[i];
	// Every cell that ever changed hands belongs to the war zone in the replay.
	for (const s of rec.steps) for (const c of s.cells) zone[c] = 2;
	const last = rec.steps.length + (rec.treaty ? 1 : 0);
	let position = 0;

	function refreshDerived() {
		for (let i = 0; i < len; i++) {
			const z = zone[i];
			view.land[i] = z === 2 && position <= rec.steps.length ? 2 : z ? 1 : 0;
			view.dom[i] = view.land[i] === 2 ? sideOf[view.holder[i]] : -1;
		}
	}

	function reset() {
		view.ctrl.set(sovereignStart);
		view.holder.set(holderStart);
		position = 0;
	}

	function applyStep(k) {
		const s = rec.steps[k];
		for (let i = 0; i < s.cells.length; i++)
			view.holder[s.cells[i]] = s.owners[i];
	}

	function applyTreaty() {
		const t = rec.treaty;
		if (!t) return;
		for (let i = 0; i < t.cells.length; i++) {
			view.ctrl[t.cells[i]] = t.owners[i];
			view.holder[t.cells[i]] = t.owners[i];
		}
	}

	/** Jump anywhere; returns the full view (callers re-upload the whole map). */
	function seek(target) {
		const to = Math.max(0, Math.min(last, Math.round(target)));
		if (to < position) reset();
		while (position < to) {
			if (position < rec.steps.length) applyStep(position);
			else applyTreaty();
			position++;
		}
		refreshDerived();
		return view;
	}

	/**
	 * Advance one position; returns `[cell, owner, ...]` pairs for an incremental
	 * map update, or null when the map must be re-uploaded (treaty step).
	 */
	function step() {
		if (position >= last) return null;
		if (position < rec.steps.length) {
			const s = rec.steps[position];
			applyStep(position);
			position++;
			const pairs = new Uint32Array(s.cells.length * 2);
			for (let i = 0; i < s.cells.length; i++) {
				pairs[i * 2] = s.cells[i];
				pairs[i * 2 + 1] = s.owners[i];
				view.dom[s.cells[i]] = sideOf[s.owners[i]];
			}
			return pairs;
		}
		applyTreaty();
		position++;
		refreshDerived();
		return null;
	}

	/** Game day shown at a position. */
	function dayAt(pos) {
		if (pos <= 0) return rec.startDay;
		const k = Math.min(rec.steps.length, pos) - 1;
		return k >= 0 ? rec.steps[k].day || rec.endDay : rec.endDay;
	}

	/** Per-side series `{ cells: number[][], casualties: number[][] }` for sparklines. */
	function series() {
		const sideCount = rec.sides.length;
		const cells = Array.from({ length: sideCount }, () => []);
		const casualties = Array.from({ length: sideCount }, () => []);
		for (const s of rec.steps) {
			for (let side = 0; side < sideCount; side++) {
				cells[side].push(s.sides[side * 2] ?? 0);
				casualties[side].push(s.sides[side * 2 + 1] ?? 0);
			}
		}
		return { cells, casualties };
	}

	refreshDerived();
	return {
		view,
		seek,
		step,
		dayAt,
		series,
		get position() {
			return position;
		},
		get length() {
			return last;
		},
		get atTreaty() {
			return Boolean(rec.treaty) && position === last;
		},
	};
}
