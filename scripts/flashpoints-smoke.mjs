import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import "./register-types.mjs";
import {
	FLASHPOINTS,
	findFlashpoint,
	resolveFlashpointSides,
} from "../src/bookmarks.js";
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

console.log(
	`Flashpoints: ${FLASHPOINTS.length} bookmarks resolve on the 2026 map with art, theme, menu card and offline cache`,
);
