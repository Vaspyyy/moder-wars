import assert from "node:assert/strict";
import {
	collectCountryCells,
	createCountryExport,
} from "../src/country-export.js";
import {
	applyLanguage,
	configureLanguageUi,
	getTranslation,
	TRANSLATIONS,
} from "../src/i18n.js";
import { createMenuControls } from "../src/menu-controls.js";
import { generateScenarioSnapshot } from "../src/scenario-export.js";
import { createSettingsController } from "../src/settings.js";

const cells = collectCountryCells(
	new Uint16Array([1, 0, 2, 1, 3, 2]),
	3,
	[1, 2],
);
assert.deepEqual(cells.get(1), [
	[0, 0],
	[0, 1],
]);
assert.deepEqual(cells.get(2), [
	[2, 0],
	[2, 1],
]);
assert.equal(cells.has(3), false);
const country = createCountryExport(
	{ id: 1, name: "Test", color: "red" },
	cells.get(1),
	0.1,
);
assert.equal(country.version, "1.0");
assert.equal(country.metadata.role, "OFFENSE");
assert.equal(country.gridRes, 0.1);

const state = {
	worldControlMap: new Uint16Array([1, 0, 2]),
	landMask: new Uint8Array([1, 1, 0]),
	biomeMask: new Uint8Array([3, 0, 1]),
	terrainMask: new Float32Array([0, 0.76, 0]),
	isCustomTerrain: true,
	countryMetadata: [
		{ id: 1, name: "Alpha", savedCells: [[0, 0]], releasableBy: 2 },
		null,
		{ id: 2, name: "Beta", allies: [1] },
	],
	cities: [{ name: "City", ownerId: 1, isCapital: true, lat: 5, lng: 7 }],
	gridRes: 0.1,
	mapRes: "110m",
	imagery: "arcgis",
	gameTimeEnabled: true,
	gameTimeDate: { year: 2000, month: 2, day: 29 },
	refOpacity: 0.25,
	refAboveTerrain: true,
	referenceOverlay: {
		getBounds: () => ({
			getNorthWest: () => ({ lat: 1, lng: 2 }),
			getSouthEast: () => ({ lat: 3, lng: 4 }),
		}),
	},
};
const scenario = generateScenarioSnapshot("Round trip", state);
assert.deepEqual(scenario.mapData, [
	[0, 1, 3],
	[1, 0, 0],
]);
assert.deepEqual(scenario.mountainData, [[1, 0.76]]);
assert.equal(scenario.metadata.length, 2);
assert.equal(scenario.metadata[0].releasableBy, 2);
assert.deepEqual(scenario.startDate, state.gameTimeDate);
assert.equal(scenario.cities[0].isCapital, true);
assert.equal(scenario.refDrawAbove, true);

const cookieValues = new Map();
const controls = new Map();
const notifications = [];
const classValues = new Set();
let domLabels = [];
globalThis.document = {
	get cookie() {
		return [...cookieValues].map(([k, v]) => `${k}=${v}`).join("; ");
	},
	set cookie(value) {
		const [k, v] = value.split(";")[0].split("=");
		cookieValues.set(k, v);
	},
	getElementById: (id) => controls.get(id),
	querySelectorAll: () => domLabels,
	addEventListener() {},
	body: {
		classList: {
			toggle(name, enabled) {
				if (enabled) classValues.add(name);
				else classValues.delete(name);
			},
		},
	},
};
const makeControl = (checked = false) => {
	const tokens = new Set();
	return {
		value: "",
		checked,
		listeners: {},
		classList: {
			add(c) {
				tokens.add(c);
			},
			remove(c) {
				tokens.delete(c);
			},
			contains(c) {
				return tokens.has(c);
			},
		},
		addEventListener(type, fn) {
			this.listeners[type] = fn;
		},
	};
};
for (const id of [
	"map-res-select",
	"grid-res-select",
	"unit-limit-select",
	"show-units-visually-checkbox",
	"show-mountains-checkbox",
	"show-curved-labels-checkbox",
	"show-country-gradient-checkbox",
	"enable-invisible-buffs-checkbox",
	"enable-world-reactions-checkbox",
	"enable-bombs-checkbox",
	"enable-puppets-checkbox",
	"save-skip-checkbox",
	"preset-low-btn",
	"preset-default-btn",
]) {
	controls.set(id, makeControl());
}

// Test backward-compatible mw_disable_* / mw_hide_* cookie migration into positive checkboxes
cookieValues.set("mw_disable_units_visually", "true");
cookieValues.set("mw_disable_country_gradient", "true");
cookieValues.set("mw_disable_mountains", "true");
cookieValues.set("mw_hide_curved_labels", "true");
cookieValues.set("mw_disable_invis_buffs", "false");
const migratedNotifications = [];
const settings = createSettingsController((...args) => {
	notifications.push(args);
	migratedNotifications.push(args);
});
settings.wire();
settings.restore();
assert.equal(
	controls.get("show-units-visually-checkbox").checked,
	false,
	"legacy mw_disable_units_visually=true migrates to show=false",
);
assert.equal(
	controls.get("show-country-gradient-checkbox").checked,
	false,
	"legacy mw_disable_country_gradient=true migrates to show=false",
);
assert.equal(
	controls.get("show-mountains-checkbox").checked,
	false,
	"legacy mw_disable_mountains=true migrates to show=false",
);
assert.equal(
	controls.get("show-curved-labels-checkbox").checked,
	false,
	"legacy mw_hide_curved_labels=true migrates to show=false",
);
assert.equal(
	controls.get("enable-invisible-buffs-checkbox").checked,
	true,
	"legacy mw_disable_invis_buffs=false migrates to enable=true",
);
assert.equal(cookieValues.get("mw_show_units_visually"), "false");
assert.equal(cookieValues.get("mw_show_country_gradient"), "false");
assert.equal(cookieValues.get("mw_show_mountains"), "false");
assert.equal(cookieValues.get("mw_show_curved_labels"), "false");
assert.equal(cookieValues.get("mw_enable_invis_buffs"), "true");

// Apply, save, restore, and change events on positive IDs
settings.apply({
	"grid-res-select": "0.1",
	"show-country-gradient-checkbox": true,
	"enable-invisible-buffs-checkbox": false,
});
assert.equal(controls.get("grid-res-select").value, "0.1");
assert.equal(controls.get("show-country-gradient-checkbox").checked, true);
assert.equal(controls.get("enable-invisible-buffs-checkbox").checked, false);
settings.save();
assert.equal(
	cookieValues.get("mw_disable_country_gradient"),
	"false",
	"saving positive show=true writes inverted legacy cookie false",
);
settings.apply({
	"grid-res-select": "0.15",
	"show-country-gradient-checkbox": false,
});
settings.restore();
assert.equal(controls.get("grid-res-select").value, "0.1");
assert.equal(controls.get("show-country-gradient-checkbox").checked, true);
controls.get("grid-res-select").value = "0.2";
controls.get("grid-res-select").listeners.change();
assert.equal(cookieValues.get("mw_grid_res"), "0.2");
assert(
	notifications.some(
		([id, value]) =>
			id === "disable-auto-fullscreen-checkbox" && value === false,
	),
);

// Preset Low & Default buttons drive positive settings IDs via createMenuControls
const presetLowBtn = controls.get("preset-low-btn");
const presetDefaultBtn = controls.get("preset-default-btn");
const menuControls = createMenuControls({
	settingsController: settings,
	presetLowBtn,
	presetDefaultBtn,
});
menuControls.bindPresetLowBtnClick();
menuControls.bindPresetDefaultBtnClick();
presetLowBtn.listeners.click();
assert.equal(controls.get("map-res-select").value, "110m");
assert.equal(controls.get("grid-res-select").value, "0.15");
assert.equal(controls.get("show-country-gradient-checkbox").checked, false);
assert.equal(controls.get("show-mountains-checkbox").checked, false);
assert.equal(presetLowBtn.classList.contains("is-active"), true);
presetDefaultBtn.listeners.click();
assert.equal(controls.get("map-res-select").value, "50m");
assert.equal(controls.get("grid-res-select").value, "0.1");
assert.equal(controls.get("show-country-gradient-checkbox").checked, true);
assert.equal(controls.get("show-mountains-checkbox").checked, true);
assert.equal(presetDefaultBtn.classList.contains("is-active"), true);

let refreshes = 0;
const metadata = [{ name: "Germany" }];
domLabels = [{ getAttribute: () => "MODERN_WARS", innerText: "" }];
configureLanguageUi({
	countryMetadata: () => metadata,
	refreshSides: () => refreshes++,
});
applyLanguage("de");
assert.equal(domLabels[0].innerText, TRANSLATIONS.de.MODERN_WARS);
assert.equal(
	metadata[0].displayName,
	getTranslation("Germany", "de", "NATIONS"),
);
assert.equal(refreshes, 1);
applyLanguage("unknown");
assert.equal(domLabels[0].innerText, TRANSLATIONS.en.MODERN_WARS);

let audioContexts = 0;
globalThis.window = {
	AudioContext: class {
		constructor() {
			audioContexts++;
			this.state = "running";
		}
	},
};
const audio = await import("../src/audio.js");
assert.equal(audioContexts, 1);
audio.setCustomTrack("test-track");
assert.equal(audio.customTrackUrl, "test-track");
audio.setSecretSounds(false);
assert.equal(audio.useSecretSounds, false);
audio.stopBackgroundMusic();
assert.equal(audio.bgMusicSource, null);
console.log("UI module smoke checks passed.");
