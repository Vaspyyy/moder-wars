import assert from "node:assert/strict";
import {
	DMZ_WIDTH,
	describeClauses,
	describeClausesSummarized,
	normalizePeaceStyle,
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
	6: "Britain",
	7: "Russia",
	8: "Finland",
};
const pops = {
	1: 83e6,
	2: 38e6,
	3: 68e6,
	4: 0.6e6,
	5: 2.8e6,
	6: 67e6,
	7: 144e6,
	8: 5.5e6,
};
const nameOf = (id) => names[id] || `#${id}`;

/** Fresh maps: every land cell is war zone; `paint(x, y)` returns the owner id. */
function world(paint, width = W, height = H) {
	const len = width * height;
	const ctrl = new Uint16Array(len);
	const land = new Uint8Array(len).fill(2);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) ctrl[y * width + x] = paint(x, y);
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
	peaceStyle: "puppets",
	isHostile: (a, b) => a !== b,
	popOf: (id) => pops[id] || 0,
};

/** Find 4-connected components of cells with `owner > 0` on `grid`. */
function connectedComponents(grid, land, w, h) {
	const len = w * h;
	const seen = new Uint8Array(len);
	const comps = [];
	const q = [];
	for (let i = 0; i < len; i++) {
		if (land[i] === 0 || grid[i] === 0 || seen[i]) continue;
		const owner = grid[i];
		seen[i] = 1;
		q.length = 0;
		q.push(i);
		for (let head = 0; head < q.length; head++) {
			const u = q[head];
			const x = u % w;
			const y = (u - x) / w;
			const nbs = [];
			if (x > 0) nbs.push(u - 1);
			if (x + 1 < w) nbs.push(u + 1);
			if (y > 0) nbs.push(u - w);
			if (y + 1 < h) nbs.push(u + w);
			for (const nb of nbs) {
				if (land[nb] !== 0 && !seen[nb] && grid[nb] === owner) {
					seen[nb] = 1;
					q.push(nb);
				}
			}
		}
		comps.push({ owner, cells: q.slice() });
	}
	return comps;
}

// --- 1. Poland capitulates after full occupation: puppet with capital/heartland protected,
//        at most 2 border/de jure regions ceded, restored claims, and liberated Lithuania.
{
	const m = world((x) => (x < 20 ? 1 : 2));
	for (let y = 0; y < H; y++) {
		for (let x = 45; x < 50; x++) m.deJure[y * W + x] = 5; // annexed long ago
	}
	for (let y = 0; y < 6; y++) {
		for (let x = 20; x < 23; x++) m.deJure[y * W + x] = 1; // contiguous German claim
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
	const polandPreDeJure = count(
		m.prewar,
		(v, i) => v === 2 && m.deJure[i] === 2,
	);
	assert.deepEqual(r.puppets, [[2, 1]], "Poland survives as a German puppet");
	const germanDeJureGain = count(
		r.finalOwner,
		(v, i) => v === 1 && m.prewar[i] === 2 && m.deJure[i] === 2,
	);
	assert.ok(
		germanDeJureGain > 0 && germanDeJureGain <= polandPreDeJure * 0.45,
		`puppet cedes at most 1-2 border regions while preserving heartland (${germanDeJureGain}/${polandPreDeJure})`,
	);
	// Capital / interior heartland around Poland's centroid (x ~ 37, y ~ 15) stays Polish.
	assert.equal(
		r.finalOwner[15 * W + 37],
		2,
		"puppet capital/heartland region remains protected",
	);
	// Annexed de jure border land sits on the German side (average X strictly west of surviving Polish heartland)
	// and forms one clean contiguous German landmass (no detached pockets).
	let gSumX = 0;
	let gCnt = 0;
	let pSumX = 0;
	let pCnt = 0;
	for (let i = 0; i < r.finalOwner.length; i++) {
		const x = i % W;
		if (m.prewar[i] !== 2 || m.deJure[i] !== 2) continue;
		if (r.finalOwner[i] === 1) {
			gSumX += x;
			gCnt++;
		}
		if (r.finalOwner[i] === 2) {
			pSumX += x;
			pCnt++;
		}
	}
	assert.ok(
		gSumX / gCnt < pSumX / pCnt,
		"annexed land is nearer Germany than surviving heartland",
	);
	const germanComps = connectedComponents(r.finalOwner, m.land, W, H).filter(
		(c) => c.owner === 1,
	);
	assert.equal(
		germanComps.length,
		1,
		"Germany remains one contiguous landmass",
	);
	assert.deepEqual(r.liberated, [5], "Lithuania is re-founded");
	assert.equal(
		count(r.finalOwner, (v) => v === 5),
		5 * H,
	);
	assert.equal(r.finalOwner[2 * W + 21], 1, "German claims return to Germany");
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
	const franceGain = count(
		r.finalOwner,
		(v, i) => v === 1 && m.prewar[i] === 3,
	);
	assert.ok(
		franceGain > 0 && franceGain <= 6 * H,
		`France cedes a coherent occupied border basin (${franceGain})`,
	);
	assert.equal(r.finalOwner[28], 1, "victors recover their own land");
	const dmzCount = count(r.dmz, (v) => v);
	assert.ok(dmzCount > 0, "DMZ drawn along the new border");
	for (let i = 0; i < r.dmz.length; i++) {
		if (r.dmz[i]) {
			assert.equal(r.finalOwner[i], 3, "the DMZ is on the loser's side");
		}
	}
	assert.equal(r.dmz[15 * W + 59], 0, "far interior remains non-DMZ");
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

// --- 5. Tier 1: Whole admin-1 regions (`regionOfCell`) + named regions in clauses
{
	const m = world((x) => (x < 20 ? 1 : 2));
	const regionOfCell = new Int32Array(W * H).fill(-1);
	const regionNames = new Map([
		[10, "Silesia"],
		[11, "Lublin"],
		[12, "Mazovia"],
		[13, "Podlasie"],
	]);
	// Partition Poland (x >= 20) into 4 clean admin-1 regions:
	// 10 (Silesia): x 20..29, 11 (Lublin): x 30..39, 12 (Mazovia, capital): x 40..49, 13 (Podlasie): x 50..59
	for (let y = 0; y < H; y++) {
		for (let x = 20; x < W; x++) {
			const rid = x < 30 ? 10 : x < 40 ? 11 : x < 50 ? 12 : 13;
			regionOfCell[y * W + x] = rid;
			m.occ[y * W + x] = 1;
		}
	}
	// Capital city placed in Mazovia (x=45, y=15)
	const gridRes = 1.0;
	const cities = [
		{
			id: 1,
			name: "Warsaw",
			ownerId: 2,
			isCapital: true,
			pop: 1_800_000,
			lat: 15.5 * gridRes - 90,
			lng: 45.5 * gridRes - 180,
		},
	];
	const r = runPeaceConference({
		...m,
		...base,
		gridRes,
		regionOfCell,
		regionNames,
		cities,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.deepEqual(r.puppets, [[2, 1]]);
	// Every admin-1 region must remain atomic (no split regions!)
	for (const rid of [10, 11, 12, 13]) {
		const owners = new Set();
		for (let i = 0; i < W * H; i++) {
			if (regionOfCell[i] === rid) owners.add(r.finalOwner[i]);
		}
		assert.equal(owners.size, 1, `admin-1 region ${rid} stays whole/atomic`);
	}
	// Capital region (Mazovia=12) and eastern heartland (Podlasie=13) stay Polish
	assert.equal(r.finalOwner[15 * W + 45], 2, "capital region protected");
	assert.equal(r.finalOwner[15 * W + 55], 2, "heartland stays contiguous");
	// At most 2 border regions ceded (Silesia=10, Lublin=11)
	const cedeClause = r.clauses.find((c) => c.type === "cede");
	assert.ok(cedeClause, "cede clause emitted");
	assert.ok(
		cedeClause.regionNames?.includes("Silesia"),
		"ceded region name recorded in clause",
	);
	assert.ok(cedeClause.regionNames.length <= 2);
	const lines = describeClauses(r.clauses, nameOf);
	assert.ok(
		lines.some((l) => /Poland cedes .*Silesia.* to Germany/.test(l)),
		"describeClauses names ceded admin-1 regions",
	);
}

// --- 6. Tier 2: Voronoi city basins with river/mountain barriers
{
	const m = world((x) => (x < 20 ? 1 : 2));
	const riverMask = new Uint8Array(W * H);
	// River along x = 32 separates western border city from capital basin
	for (let y = 0; y < H; y++) riverMask[y * W + 32] = 1;
	for (let y = 0; y < H; y++) {
		for (let x = 20; x < W; x++) m.occ[y * W + x] = 1;
	}
	const gridRes = 1.0;
	const cities = [
		{
			id: 1,
			name: "WestCity",
			ownerId: 2,
			isCapital: false,
			pop: 500_000,
			lat: 15.5 * gridRes - 90,
			lng: 25.5 * gridRes - 180,
		},
		{
			id: 2,
			name: "CentralCap",
			ownerId: 2,
			isCapital: true,
			pop: 2_000_000,
			lat: 15.5 * gridRes - 90,
			lng: 40.5 * gridRes - 180,
		},
		{
			id: 3,
			name: "EastCity",
			ownerId: 2,
			isCapital: false,
			pop: 600_000,
			lat: 15.5 * gridRes - 90,
			lng: 53.5 * gridRes - 180,
		},
	];
	const r = runPeaceConference({
		...m,
		...base,
		gridRes,
		riverMask,
		cities,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.deepEqual(r.puppets, [[2, 1]]);
	assert.equal(r.finalOwner[15 * W + 25], 1, "western city basin ceded");
	assert.equal(r.finalOwner[15 * W + 40], 2, "capital city basin protected");
	assert.equal(r.finalOwner[15 * W + 53], 2, "eastern city basin protected");
}

// --- 7. War-score bidding & coastal-hop contiguity (inland non-contiguous ally cannot leapfrog)
{
	// Layout (60x30):
	// x 0..9: Britain (6, coastal at x=9)
	// x 10..15: sea channel (land = 0)
	// x 16..45: Poland (2) divided into 3 regions: WestCoast(16..25), Mid(26..35), East(36..45)
	// x 46..59: Russia (7, land neighbor on east)
	// Far away island x 50..58 y 0..5: inland-locked? Let's test a 3rd ally France (3) separated by Germany with no sea!
	const m = world((x, y) => {
		if (x >= 10 && x < 16) return 0; // sea
		if (x < 10) return 6; // Britain
		if (x < 46) return 2; // Poland
		if (y < 15) return 7; // Russia (north-east neighbor)
		return 3; // France? Let's put France isolated in bottom-right corner separated from Poland by Russia!
	});
	for (let y = 0; y < H; y++) {
		for (let x = 10; x < 16; x++) m.land[y * W + x] = 0;
	}
	// Make Russia surround y >= 15 at x = 46..49 so France (x=50..59, y=15..29) has NO border and NO coast!
	for (let y = 15; y < H; y++) {
		for (let x = 46; x < 50; x++) {
			m.ctrl[y * W + x] = 7;
			m.prewar[y * W + x] = 7;
			m.deJure[y * W + x] = 7;
		}
	}
	// Actually keep France inland by blocking coast at y=29 as Russia too
	for (let x = 50; x < W; x++) {
		m.ctrl[(H - 1) * W + x] = 7;
		m.prewar[(H - 1) * W + x] = 7;
		m.deJure[(H - 1) * W + x] = 7;
	}
	const regionOfCell = new Int32Array(W * H).fill(-1);
	for (let y = 0; y < H; y++) {
		for (let x = 16; x < 46; x++) {
			// 4 regions -> maxPuppetRegions = 2; total=900, 45% cap=405 -> Pomerania(150) + Podolia(180) = 330 <= 405
			regionOfCell[y * W + x] = x < 21 ? 20 : x < 30 ? 21 : x < 40 ? 22 : 23;
			m.occ[y * W + x] = x < 21 ? 6 : 7; // Britain holds Pomerania across sea; Russia holds rest
		}
	}
	const r = runPeaceConference({
		...m,
		...base,
		gridRes: 1.0,
		regionOfCell,
		regionNames: new Map([
			[20, "Pomerania"],
			[21, "Greater Poland"],
			[22, "Masovia"],
			[23, "Podolia"],
		]),
		cities: [
			{
				id: 1,
				name: "Warsaw",
				ownerId: 2,
				isCapital: true,
				pop: 2_000_000,
				lat: 15.5 - 90,
				lng: 34.5 - 180,
			},
		],
		casualtiesByCountry: new Map([
			[7, 400_000],
			[6, 120_000],
			[3, 50_000],
		]),
		combatants: [
			{ id: 6, side: 0 },
			{ id: 7, side: 0 },
			{ id: 3, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	// Britain can acquire Pomerania via coastal-hop contiguity; Russia takes Podolia via land contiguity;
	// France (landlocked behind Russia, non-contiguous) receives 0 cells of Poland!
	assert.equal(
		r.finalOwner[15 * W + 19],
		6,
		"coastal victor claims region across narrow sea channel",
	);
	assert.equal(
		r.finalOwner[15 * W + 41],
		7,
		"higher war-score land neighbor claims eastern border region",
	);
	assert.equal(
		r.finalOwner[15 * W + 33],
		2,
		"capital region remains protected under Polish puppet",
	);
	assert.equal(
		count(r.finalOwner, (v, i) => v === 3 && m.prewar[i] === 2),
		0,
		"non-contiguous inland ally cannot leapfrog over Russia",
	);
}

// --- 8. cos(lat) SMALL_NATION area weighting: high-latitude ~700-cell nation vs equatorial ~700-cell nation
{
	// Grid 100x72, gridRes = 2.5 deg (so y=66..71 is lat ~75..89N with cos(lat) ~ 0.15..0.24; y=32..38 is equator cos ~ 1.0)
	const gw = 100;
	const gh = 72;
	const makeHighLatVsEq = (isHighLat) => {
		const y0 = isHighLat ? 65 : 32;
		const m = world(
			(x, y) => (y >= y0 && y < y0 + 7 && x >= 10 && x < 110 - 0 ? 8 : 7),
			gw,
			gh,
		);
		for (let i = 0; i < m.ctrl.length; i++) {
			if (m.ctrl[i] === 8) m.occ[i] = 7;
		}
		return runPeaceConference({
			...m,
			gridWidth: gw,
			gridHeight: gh,
			gridRes: 2.5,
			peaceStyle: "puppets",
			isHostile: (a, b) => a !== b,
			popOf: (id) => (id === 8 ? 2_000_000 : 144_000_000),
			combatants: [
				{ id: 7, side: 0 },
				{ id: 8, side: 1 },
			],
			capitulated: new Set([8]),
			winnerSide: 0,
			treatyType: TREATY_VICTORY,
		});
	};
	const arctic = makeHighLatVsEq(true); // 700 cells * cos(~78°) ≈ 145 < SMALL_NATION_AREA (540) -> annexed
	const equatorial = makeHighLatVsEq(false); // 700 cells * cos(0°) ≈ 700 > SMALL_NATION_AREA -> puppet
	assert.equal(
		count(arctic.finalOwner, (v) => v === 8),
		0,
		"high-latitude nation with small cos(lat)-weighted area is annexed",
	);
	assert.deepEqual(
		equatorial.puppets,
		[[8, 7]],
		"equatorial nation with identical cell count survives as puppet due to cos(lat) area",
	);
}

// --- 9. Mandatory post-settlement border-gore sanitizer (negotiated + victory, preserving prewar exclaves)
{
	const m = world((x) => (x < 30 ? 1 : 3));
	// Prewar island/exclave of France inside sea (x=4..7, y=4..7) surrounded by ocean
	for (let y = 0; y < 10; y++) {
		for (let x = 0; x < 10; x++) {
			m.land[y * W + x] = 0;
			m.ctrl[y * W + x] = 0;
			m.prewar[y * W + x] = 0;
			m.deJure[y * W + x] = 0;
		}
	}
	for (let y = 4; y < 7; y++) {
		for (let x = 4; x < 7; x++) {
			m.land[y * W + x] = 2;
			m.ctrl[y * W + x] = 3;
			m.prewar[y * W + x] = 3;
			m.deJure[y * W + x] = 3;
		}
	}
	// Occupied belt plus an enclosed 3x3 French pocket inside German occupation AND a 5-cell German fragment inside France
	for (let y = 0; y < H; y++) {
		for (let x = 30; x < 42; x++) {
			if (m.land[y * W + x]) m.occ[y * W + x] = 1;
		}
	}
	for (let y = 12; y < 15; y++) {
		for (let x = 34; x < 37; x++) m.occ[y * W + x] = 3; // enclosed 9-cell French hole inside Germany
	}
	for (let x = 48; x < 53; x++) m.occ[15 * W + x] = 1; // tiny 5-cell German fragment inside France

	const neg = runPeaceConference({
		...m,
		...base,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 3, side: 1 },
		],
		winnerSide: -1,
		treatyType: TREATY_NEGOTIATED,
	});
	// Enclosed hole absorbed by Germany, tiny German fragment absorbed by France, prewar French island preserved!
	assert.equal(
		neg.finalOwner[13 * W + 35],
		1,
		"enclosed hole absorbed into enclosing faction",
	);
	assert.equal(
		neg.finalOwner[15 * W + 50],
		3,
		"tiny disconnected warzone fragment absorbed",
	);
	assert.equal(
		neg.finalOwner[5 * W + 5],
		3,
		"genuine pre-war island/exclave preserved by sanitizer",
	);
	const comps = connectedComponents(neg.finalOwner, m.land, W, H);
	assert.equal(
		comps.filter((c) => c.owner === 1).length,
		1,
		"Germany has 1 clean contiguous component after negotiated sanitization",
	);
	assert.equal(
		comps.filter((c) => c.owner === 3).length,
		2,
		"France has mainland + prewar exclave (no stray pockets)",
	);
}

// --- 10. describeClausesSummarized: caps visible lines without silent truncation
{
	const clauses = [
		{ type: "puppet", loser: 2, overlord: 1 },
		{ type: "cede", loser: 2, winner: 1, cells: 40, regionNames: ["Silesia"] },
		{ type: "liberate", id: 5, cells: 150 },
		{ type: "restore", winner: 1, cells: 20 },
		{ type: "cede", loser: 3, winner: 1, cells: 50, regionNames: ["Alsace"] },
		{ type: "dmz", a: 1, b: 3, cells: 80 },
	];
	const summary = describeClausesSummarized(clauses, nameOf, 4);
	assert.equal(summary.lines.length, 4);
	assert.equal(summary.allLines.length, 6);
	assert.equal(summary.overflowCount, 2);
	assert.match(summary.text, /\(\+2 more clauses — see Chronicle\)$/);

	const short = describeClausesSummarized(clauses.slice(0, 3), nameOf, 4);
	assert.equal(short.overflowCount, 0);
	assert.doesNotMatch(short.text, /more clause/);
}

// --- 11. Regression: clauses must stay consistent with finalOwner after border-gore sanitization
{
	const gw = 40;
	const gh = 20;
	const len = gw * gh;
	const ctrl = new Uint16Array(len);
	const land = new Uint8Array(len).fill(0);
	const occ = new Uint16Array(len);
	const reg = new Int32Array(len).fill(-1);
	// Victor 1 on coastal block separated by 2-cell sea channel from Loser 2,
	// whose 5-cell coastal region ("CoastalSliver") is absorbed back by sanitizeBorderGore.
	for (let y = 5; y < 15; y++) {
		for (let x = 5; x < 13; x++) {
			land[y * gw + x] = 2;
			ctrl[y * gw + x] = 1;
			reg[y * gw + x] = 1;
		}
		for (let x = 15; x < 35; x++) {
			land[y * gw + x] = 2;
			ctrl[y * gw + x] = 2;
			occ[y * gw + x] = 1;
			reg[y * gw + x] = x === 15 && y < 10 ? 10 : 11;
		}
	}
	const prewar = new Uint16Array(ctrl);
	const r = runPeaceConference({
		ctrl,
		occ,
		land,
		deJure: prewar,
		prewar,
		gridWidth: gw,
		gridHeight: gh,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
		isHostile: (a, b) => a !== b,
		popOf: (id) => (id === 1 ? 80e6 : 20e6),
		regionOfCell: reg,
		regionNames: { 1: "VictorHome", 10: "CoastalSliver", 11: "Mainland" },
		cities: [
			{
				name: "Cap",
				lat: 0,
				lng: (35 / gw) * 360 - 180,
				ownerId: 2,
				pop: 2e6,
				isCapital: true,
			},
		],
	});
	const actualGained = count(
		r.finalOwner,
		(v, i) => v === 1 && prewar[i] === 2,
	);
	const cedeClauses = r.clauses.filter(
		(c) => c.type === "cede" && c.winner === 1 && c.loser === 2,
	);
	if (actualGained === 0) {
		assert.equal(
			cedeClauses.length,
			0,
			"must not emit phantom cede clause when border-gore sanitizer reverted all ceded cells",
		);
	}
}

// --- 11. Smart Balanced & Conquest peace styles (reunification, compact conquest, partial territorial wars, coalition partition)
{
	assert.equal(normalizePeaceStyle("CONQUEST"), "conquest");
	assert.equal(normalizePeaceStyle("puppets"), "puppets");
	assert.equal(normalizePeaceStyle("bogus"), "balanced");

	// 11a. Divided-nation reunification (South Korea defeats North Korea -> full annexation, 0 puppets)
	const korea = world((x) => (x < 30 ? 1 : 2));
	for (let i = 0; i < korea.ctrl.length; i++) {
		if (korea.ctrl[i] === 2) korea.occ[i] = 1;
	}
	const kRes = runPeaceConference({
		...korea,
		gridWidth: W,
		gridHeight: H,
		gridRes: 0.15,
		peaceStyle: "balanced",
		isHostile: (a, b) => a !== b,
		popOf: (id) => (id === 1 ? 51_000_000 : 26_000_000),
		isoOf: (id) => (id === 1 ? "KR" : "KP"),
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.equal(
		kRes.puppets.length,
		0,
		"NK vs SK reunification must not create a puppet",
	);
	assert.equal(
		count(kRes.finalOwner, (v) => v === 2),
		0,
		"SK outright annexes capitulated NK",
	);
	assert.ok(
		kRes.clauses.some(
			(c) => c.type === "annex" && c.winner === 1 && c.loser === 2,
		),
	);

	// 11b. Stronger power conquers compact/medium nation (Japan invades South Korea across sea, pop 51M -> annexed in balanced!)
	const jpKr = world((x) => (x < 28 ? 1 : x < 32 ? 0 : 2), 60, 20);
	for (let i = 0; i < jpKr.ctrl.length; i++) {
		if (jpKr.ctrl[i] === 0) jpKr.land[i] = 0;
		if (jpKr.ctrl[i] === 2) jpKr.occ[i] = 1;
	}
	const jpRes = runPeaceConference({
		...jpKr,
		gridWidth: 60,
		gridHeight: 20,
		gridRes: 0.15,
		peaceStyle: "balanced",
		isHostile: (a, b) => a !== b,
		popOf: (id) => (id === 1 ? 123_000_000 : 51_000_000),
		isoOf: (id) => (id === 1 ? "JP" : "KR"),
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.equal(
		jpRes.puppets.length,
		0,
		"Japan overrunning Korea annexes instead of puppetting",
	);
	assert.equal(
		count(jpRes.finalOwner, (v) => v === 2),
		0,
	);

	// 11c. Partial territorial victory (58% occupied, NOT capitulated) -> cedes occupied land, stays independent (no auto-puppet!)
	const partial = world((x) => (x < 20 ? 1 : 2));
	for (let y = 0; y < H; y++) {
		for (let x = 20; x < 43; x++) partial.occ[y * W + x] = 1;
	}
	const pRes = runPeaceConference({
		...partial,
		gridWidth: W,
		gridHeight: H,
		peaceStyle: "balanced",
		isHostile: (a, b) => a !== b,
		popOf: () => 50_000_000,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set(),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.equal(
		pRes.puppets.length,
		0,
		"non-capitulated partial victory must NOT auto-puppet",
	);
	const taken = count(
		pRes.finalOwner,
		(v, i) => v === 1 && partial.prewar[i] === 2,
	);
	assert.ok(taken > 0, "winner takes contiguous occupied border regions");
	assert.ok(
		count(pRes.finalOwner, (v) => v === 2) > 0,
		"loser survives independently",
	);

	// 11d. Conquest mode annexes giant powers outright and cleanly partitions multi-victor conquests
	const coal = world((x) => (x < 15 ? 1 : x >= 45 ? 3 : 2));
	for (let y = 0; y < H; y++) {
		for (let x = 15; x < 30; x++) coal.occ[y * W + x] = 1;
		for (let x = 30; x < 45; x++) coal.occ[y * W + x] = 3;
	}
	const cRes = runPeaceConference({
		...coal,
		gridWidth: W,
		gridHeight: H,
		peaceStyle: "conquest",
		isHostile: (a, b) => a !== b,
		popOf: () => 120_000_000,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 3, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set([2]),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	assert.equal(cRes.puppets.length, 0, "conquest style never creates puppets");
	assert.equal(
		count(cRes.finalOwner, (v) => v === 2),
		0,
		"capitulated foe fully partitioned",
	);
	assert.ok(
		count(cRes.finalOwner, (v, i) => v === 1 && coal.prewar[i] === 2) > 100 &&
			count(cRes.finalOwner, (v, i) => v === 3 && coal.prewar[i] === 2) > 100,
		"both victors keep substantial occupied regions in coalition conquest",
	);

	// 11e. Secondary claims prioritize named claimed provinces over equally occupied unclaimed provinces
	const clWorld = world((x) => (x < 16 ? 1 : 2));
	const clRegionOfCell = new Int32Array(W * H).fill(-1);
	// Split loser (x=16..59) into 4 admin regions:
	//   0: North Coast (x=16..31, y=0..15)  — occupied by 1
	//   1: Essequibo   (x=16..31, y=16..31) — occupied by 1 AND claimed by 1!
	//   2: Heartland   (x=32..59, y=0..15)  — capital, unoccupied
	//   3: South       (x=32..59, y=16..31) — unoccupied
	for (let y = 0; y < H; y++) {
		for (let x = 16; x < W; x++) {
			const idx = y * W + x;
			if (x < 32 && y < 16) {
				clRegionOfCell[idx] = 0;
				clWorld.occ[idx] = 1;
			} else if (x < 32 && y >= 16) {
				clRegionOfCell[idx] = 1;
				clWorld.occ[idx] = 1;
			} else if (x >= 32 && y < 16) {
				clRegionOfCell[idx] = 2;
			} else {
				clRegionOfCell[idx] = 3;
			}
		}
	}
	const clRegionNames = ["North Coast", "Essequibo", "Heartland", "South"];
	const clCities = [
		{ x: 46, y: 8, ownerId: 2, isCapital: true, pop: 2_000_000 },
	];
	// Without claim, pick budget ~1 region; with claim on Essequibo, Essequibo MUST be taken
	const clRes = runPeaceConference({
		...clWorld,
		gridWidth: W,
		gridHeight: H,
		peaceStyle: "balanced",
		regionOfCell: clRegionOfCell,
		regionNames: clRegionNames,
		cities: clCities,
		claims: [
			{
				claimant: 1,
				target: 2,
				regionKeywords: ["essequibo"],
				label: "Essequibo territorial claim",
			},
		],
		isHostile: (a, b) => a !== b,
		popOf: () => 50_000_000,
		combatants: [
			{ id: 1, side: 0 },
			{ id: 2, side: 1 },
		],
		capitulated: new Set(),
		winnerSide: 0,
		treatyType: TREATY_VICTORY,
	});
	const essequiboWon = count(
		clRes.finalOwner,
		(v, i) => v === 1 && clRegionOfCell[i] === 1,
	);
	assert.ok(
		essequiboWon >= 200,
		`expected claimed Essequibo province to be ceded (got ${essequiboWon} cells)`,
	);
}

console.log(
	"Peace conference: puppets with capital/heartland protection, Tier 1/2/3 regions, war-score bidding, coastal contiguity, cos(lat) weighting, border-gore sanitizer, DMZs, summarized clauses, smart balanced, conquest & secondary claims passed",
);
