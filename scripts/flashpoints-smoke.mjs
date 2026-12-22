import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import "./register-types.mjs";
import {
	FLASHPOINTS,
	findFlashpoint,
	resolveFlashpointSides,
} from "../src/bookmarks.js";
import { captureBriefing } from "../src/menu-controls.js";
import { observerForces } from "../src/observer.js";
import { decodeScenarioBinary } from "../src/scenario-codec.js";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

// Every flashpoint's countries exist on the real Modern World 2026 map.
const raw = gunzipSync(
	readFileSync(new URL("assets/maps/compiled/world-map-2026-v3.mwsc.gz", root)),
);
const { scenario } = decodeScenarioBinary(raw, {
	targetWidth: 720,
	targetHeight: 360,
	targetGridRes: 0.5,
});
const index = read("index.html");
const serviceWorker = read("workers/service-worker.js");
const audio = read("src/audio.js");
const ids = new Set();
// The scenario loader indexes metadata by country ID, not file order.
const metadata = [];
for (const country of scenario.metadata) metadata[country.id - 1] = country;
for (const fp of FLASHPOINTS) {
	assert.ok(!ids.has(fp.id), `unique id ${fp.id}`);
	ids.add(fp.id);
	assert.equal(findFlashpoint(fp.id), fp);
	const { sides, missing } = resolveFlashpointSides(fp, scenario.metadata);
	assert.deepEqual(missing, [], `${fp.title}: every country is on the map`);
	assert.ok(
		sides.length >= 2 && sides.every((s) => s.length),
		`${fp.title}: two sides`,
	);
	const all = sides.flat().map((m) => m.id);
	assert.equal(
		new Set(all).size,
		all.length,
		`${fp.title}: nobody fights itself`,
	);
	// Recycled world slots need not match the order of the two briefing sides.
	const war = { sideIndices: [3, 1], flashpointId: fp.id };
	const world = [[], sides[1], [], sides[0]];
	const rows = observerForces(war, [150, 450], world, metadata);
	assert.deepEqual(
		rows.map((row) => row.share),
		[0.25, 0.75],
	);
	assert.deepEqual(
		rows.map((row) => row.flag),
		sides.map((side) => side[0].flagUrl),
	);
	if (fp.id === "eastern-front-2026")
		assert.deepEqual(
			rows.map((row) => row.label),
			["Russia & Belarus", "Eastern Coalition"],
		);
	assert.deepEqual(
		observerForces(war, [0, 0], world, metadata).map((row) => row.share),
		[0, 0],
	);
	// Assets and wiring line up.
	assert.ok(existsSync(new URL(fp.art, root)), `${fp.title}: artwork exists`);
	assert.ok(existsSync(new URL(fp.theme, root)), `${fp.title}: theme exists`);
	assert.ok(
		audio.includes(`"${fp.theme}"`),
		`${fp.title}: theme is listed in audio.js`,
	);
	assert.ok(
		serviceWorker.includes(`"${fp.art}"`),
		`${fp.title}: artwork works offline`,
	);
	assert.ok(
		index.includes(`data-flashpoint="${fp.id}"`),
		`${fp.title}: menu card`,
	);
	assert.ok(
		index.includes(`src="${fp.art}"`),
		`${fp.title}: card shows its art`,
	);
	const [[s, w], [n, e]] = fp.bounds;
	assert.ok(
		s < n && w < e && s >= -90 && n <= 90,
		`${fp.title}: camera bounds`,
	);
	assert.ok(fp.date.year >= 2026 && fp.date.month >= 1 && fp.date.month <= 12);
}
assert.equal(index.match(/data-flashpoint="/g)?.length, FLASHPOINTS.length);
assert.equal(findFlashpoint("nope"), null);
assert.deepEqual(
	resolveFlashpointSides({ sides: [["ZZ"], ["RU"]] }, scenario.metadata)
		.missing,
	["ZZ"],
	"unknown codes are reported, not fatal",
);

// Discarding a draft restores both the live rule and the visible checkbox.
const peace = { type: "checkbox", checked: false };
let camera = [[20, 0], 3];
const runtime = {
	map: {
		getCenter: () => camera[0],
		getZoom: () => camera[1],
		setView: (...view) => {
			camera = view;
		},
	},
	setupPanel: {
		querySelectorAll: (selector) =>
			selector.includes("#no-peace-checkbox") ? [peace] : [],
	},
	peaceTreatiesDisabled: false,
	randomWarMode: false,
	updateRandomWarButton() {},
};
const discard = captureBriefing(runtime);
peace.checked = runtime.peaceTreatiesDisabled = true;
camera = [[50, 30], 6];
discard();
assert.equal(peace.checked, false);
assert.equal(runtime.peaceTreatiesDisabled, false);
assert.deepEqual(camera, [[20, 0], 3]);

console.log(
	`Flashpoints: ${FLASHPOINTS.length} bookmarks resolve on the 2026 map with art, theme, menu card and offline cache`,
);
