import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createMapInput } from "../src/map-input.js";
import { TRANSLATIONS } from "../src/translations.js";

const read = (rel) =>
	readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const html = read("index.html");
const css = read("styles/style.css");
const mainSrc = read("src/main.js");
const swSrc = read("workers/service-worker.js");
const pkg = JSON.parse(read("package.json"));
const pkgLock = JSON.parse(read("package-lock.json"));
const conflictSetupSrc = read("src/conflict-setup.js");
const chronicleViewSrc = read("src/chronicle-view.js");
const inspectorsSrc = read("src/inspectors.js");
const warStartSrc = read("src/war-start.js");
const sandboxControlsSrc = read("src/sandbox-controls.js");

// --- 1. Version sync across deployed web build & required credits
assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
const escapedVersion = pkg.version.replaceAll(".", "\\.");
assert.match(html, new RegExp(`<title>MW-V${escapedVersion}</title>`));
assert.match(
	swSrc,
	new RegExp(`const CACHE_VERSION = "mw-v${escapedVersion}";`),
);
assert.equal(pkgLock.version, pkg.version);
assert.equal(pkgLock.packages?.[""]?.version, pkg.version);
assert.match(html, /OpenStreetMap contributors/);
assert.match(html, /Overture Maps/);
assert.match(html, /DeepStateMap\.live/i);

// --- 2. Banned copy, legacy placeholders, dead controls, and OS emojis
assert.doesNotMatch(
	html,
	/joc-status-dot|CONNECTION STABLE|SIMULATION PAUSED|LIVE WORLD/i,
);
assert.doesNotMatch(css, /joc-status-dot/);
assert.doesNotMatch(html, /show-army-diagnostics-checkbox/);
assert.doesNotMatch(mainSrc, /showArmyDecisions/);
assert.doesNotMatch(html, /GOD BOMB|God mode|ARROWS \(BUGGY\)/i);
assert.doesNotMatch(html, /\b1936\b/);
assert.doesNotMatch(
	html,
	/CRIPPLED|WEAKENED|GOLIATH|DEITY|GODLY/,
	"banned RPG buff names must not appear in HTML",
);
assert.match(html, /id="god-mode-btn"[^>]*>Sandbox Mode</);
assert.match(html, /id="god-bomb-btn"[^>]*>AIRSTRIKE: OFF</);

// Active conflict status title & cleaned copy in src/main.js, src/war-start.js, src/sandbox-controls.js
assert.doesNotMatch(
	mainSrc,
	/Map Editor \(Alpha\)|click Inaugurate|Save settings/,
);
assert.doesNotMatch(warStartSrc, /Global Conflict Active/);
assert.doesNotMatch(sandboxControlsSrc, /Global Conflict Active/);
assert.match(warStartSrc, /getActiveConflictStatusTitle/);
assert.match(sandboxControlsSrc, /getActiveConflictStatusTitle/);

// Check BUFF_METADATA user-facing labels in src/main.js
const buffStart = mainSrc.indexOf("export const BUFF_METADATA");
const buffEnd = mainSrc.indexOf("export function cycleBuffState", buffStart);
assert.ok(buffStart >= 0 && buffEnd > buffStart);
const buffSlice = mainSrc.slice(buffStart, buffEnd);
assert.doesNotMatch(
	buffSlice,
	/label:\s*"(?:CRIPPLED|WEAKENED|GOLIATH|DEITY|GODLY)"/i,
);
assert.match(buffSlice, /label:\s*"MAJOR PENALTY"/);
assert.match(buffSlice, /label:\s*"LARGE BUFF"/);

// Check tutorial steps have zero OS emoji icons
const tutStart = mainSrc.indexOf("export const conquestTutorialSteps");
const tutEnd = mainSrc.indexOf("export function updateTutorialUI", tutStart);
assert.ok(tutStart >= 0 && tutEnd > tutStart);
const tutCtx = vm.createContext({});
vm.runInContext(
	mainSrc.slice(tutStart, tutEnd).replace(/export const /g, "var "),
	tutCtx,
);
for (const step of [
	...tutCtx.conquestTutorialSteps,
	...tutCtx.editorTutorialSteps,
]) {
	assert.equal(
		step.icon,
		"",
		`tutorial step "${step.title}" has no OS emoji icon`,
	);
	assert.doesNotMatch(
		`${step.title} ${step.content}`,
		/[\u{1F300}-\u{1FAFF}]/u,
		`tutorial step "${step.title}" contains no OS emoji`,
	);
}

// --- 3. Top bar, chrome, controls, and reset consolidation
assert.match(css, /:root\s*\{[\s\S]*?color-scheme:\s*dark;/);
assert.match(
	css,
	/\.status-panel\s*\{[\s\S]*?grid-template-columns:\s*1fr\s+auto\s+1fr;/,
);
assert.match(
	css,
	/\.tension-globe\s*\{[\s\S]*?border-radius:\s*2px;[\s\S]*?cursor:\s*default;/,
);
assert.match(
	css,
	/\.game-date-display\.is-paused::after[\s\S]*?content:\s*"PAUSED";/,
);
assert.match(
	html,
	/id="minimize-status-btn"[\s\S]*?<svg[^>]*class="hud-minimize-chevron"/,
);
assert.doesNotMatch(html, /id="reset-btn"/);

const hudMenuMatch =
	/<details class="hud-menu" id="hud-menu">([\s\S]*?)<\/details>/.exec(html);
assert.ok(hudMenuMatch, "#hud-menu exists");
assert.match(hudMenuMatch[1], /id="quick-restart-btn"/);
assert.match(hudMenuMatch[1], /id="restart-scenario-btn"/);

// view-mode-btn & alliance-view-checkbox live in #map-mode-dock (not #game-status)
const gameStatusMatch =
	/<div class="status-panel[^"]*" id="game-status">([\s\S]*?)<\/details>\s*<button[^>]*id="minimize-status-btn"/.exec(
		html,
	);
assert.ok(gameStatusMatch);
assert.doesNotMatch(
	gameStatusMatch[1],
	/id="view-mode-btn"|id="alliance-view-checkbox"/,
);

const dockMatch = /<nav id="map-mode-dock"([\s\S]*?)<\/nav>/.exec(html);
assert.ok(dockMatch, "#map-mode-dock exists");
const dockHtml = dockMatch[1];
assert.match(dockHtml, /id="view-mode-btn"/);
assert.match(dockHtml, /id="alliance-view-checkbox"/);
assert.match(dockHtml, /id="toggle-weather-btn"[\s\S]*?>W<\/span>[\s\S]*?<svg/);
assert.match(
	dockHtml,
	/id="toggle-daynight-btn"[\s\S]*?>N<\/span>[\s\S]*?<svg/,
);
assert.doesNotMatch(dockHtml, />CAS<|>WTH<|☁|☾/);

// --- 4. Layout collisions, hoisted #treaty-alert, leaderboard, news-close, battle-inspector, SIDE B, chronicle
// #treaty-alert is NOT nested inside #stats-panel
const statsIdx = html.indexOf('id="stats-panel"');
const treatyIdx = html.indexOf('id="treaty-alert"');
assert.ok(statsIdx > 0 && treatyIdx > 0 && treatyIdx < statsIdx);
assert.match(
	css,
	/\.war-desk\s*\{[\s\S]*?top:\s*66px;[\s\S]*?left:\s*14px;[\s\S]*?display:\s*flex;/,
);
assert.match(
	css,
	/\.map-mode-dock\s*\{[\s\S]*?right:\s*16px;[\s\S]*?bottom:\s*16px;/,
);
assert.match(
	css,
	/\.hud-footer\s*\{[\s\S]*?left:\s*14px;[\s\S]*?right:\s*auto;[\s\S]*?bottom:\s*14px;/,
);
assert.match(css, /#editor-toolbox\.status-panel\s*\{\s*top:\s*var\(--bar\);/);
assert.match(
	css,
	/#country-inspector,\s*#city-inspector\s*\{[\s\S]*?top:\s*calc\(var\(--bar\) \+ 10px\);[\s\S]*?right:\s*14px;/,
);

// A live world uses the left slot for instructions while choosing peace terms.
const toggle = { hidden: false };
const hud = vm.createContext({
	document: {
		getElementById: (id) => (id === "affairs-toggle" ? toggle : null),
	},
	gameState: "SIMULATING",
	liveWorldEnabled: true,
	simulationClient: { syncControls() {} },
});
vm.runInContext(
	mainSrc.match(/function setGameState\(val\) \{[^}]*\}/)[0],
	hud,
);
for (const state of ["PEACE_SELECT_1", "PEACE_SELECT_2", "SIMULATING"]) {
	hud.setGameState(state);
	assert.equal(toggle.hidden, state.startsWith("PEACE_SELECT_"), state);
}
assert.match(css, /\.news-masthead\s*\{[\s\S]*?padding:\s*0\s+36px\s+5px\s+0;/);
assert.match(css, /\.news-close\s*\{[\s\S]*?opacity:\s*0\.78;/);

// Leaderboard 5-column header alignment
const lbHeader = /<div class="leaderboard-header[^"]*">([\s\S]*?)<\/div>/.exec(
	html,
);
assert.ok(lbHeader);
assert.equal((lbHeader[1].match(/<span\b/g) || []).length, 5);
assert.match(lbHeader[1], />Area \/ Share %</);

// Battle inspector DIV retention above 1M, no duplicate URBAN: <CITY> chip when locEl exists, no anchor emoji
const battleStart = mainSrc.indexOf("function renderBattleInspector(");
const battleEnd = mainSrc.indexOf(
	'document\n\t.getElementById("battle-inspector-close-btn")',
	battleStart,
);
const battleSrc = mainSrc.slice(
	battleStart,
	battleEnd > battleStart ? battleEnd : battleStart + 3500,
);
assert.match(
	battleSrc,
	/\$\{\(s\.personnel \/ 1_000_000\)\.toFixed\(2\)\}M · \$\{s\.divisions\} DIV/,
);
assert.match(battleSrc, /locEl\s*\?\s*"URBAN TERRAIN"/);
assert.doesNotMatch(battleSrc, /⚓/);

// SIDE B header readable ivory contrast
assert.match(conflictSetupSrc, /sideHeader\.style\.color\s*=\s*"#f3efe2"/);
// Chronicle uses showConfirm, never globalThis.confirm
assert.match(chronicleViewSrc, /\bshowConfirm\(/);
assert.doesNotMatch(chronicleViewSrc, /globalThis\.confirm|window\.confirm/);
assert.doesNotMatch(inspectorsSrc, /CRIPPLED|WEAKENED|GOLIATH|DEITY|GODLY/);

// #language-select hides incomplete stub locales (e.g. zh, uk, hi, ar)
const langSelectMatch =
	/<select id="language-select">([\s\S]*?)<\/select>/.exec(html);
assert.ok(langSelectMatch);
const optionCodes = [...langSelectMatch[1].matchAll(/value="([^"]+)"/g)].map(
	(m) => m[1],
);
assert.deepEqual(optionCodes, ["en", "es", "fr", "de", "pt", "ru", "ja"]);
for (const code of optionCodes) {
	assert.ok(
		Object.hasOwn(TRANSLATIONS, code),
		`language ${code} exists in TRANSLATIONS`,
	);
}

// --- 5. #map-hover-tooltip + getCountryHoverInfo puppet hover wiring
assert.match(html, /id="map-hover-tooltip"[^>]*hidden/);
{
	const handlers = {};
	const tooltip = { hidden: true, textContent: "", style: {} };
	const coordsDisplay = { textContent: "" };
	const hoverIds = [];
	const origDoc = globalThis.document;
	const origRaf = globalThis.requestAnimationFrame;
	const origWin = globalThis.window;
	globalThis.document = {
		getElementById: (id) => (id === "map-hover-tooltip" ? tooltip : null),
	};
	globalThis.window = { innerWidth: 1280, innerHeight: 800 };
	globalThis.requestAnimationFrame = (cb) => {
		cb();
		return 1;
	};
	try {
		const mapInput = createMapInput({
			map: {
				on(ev, fn) {
					handlers[ev] = fn;
				},
				off() {},
			},
			coordsDisplay,
			mapMode: 4,
			influenceLayer: {
				setHoverCountryId(id) {
					hoverIds.push(id);
				},
			},
			getCountryHoverInfo: () => ({
				countryId: 2,
				name: "Poland",
				overlordId: 1,
				overlordName: "Germany",
			}),
		});
		mapInput.bindMapCoordinatesMousemove();
		handlers.mousemove({
			latlng: { lat: 52.2, lng: 21.0 },
			originalEvent: { clientX: 400, clientY: 300 },
		});
		assert.deepEqual(hoverIds, [2]);
		assert.equal(tooltip.hidden, false);
		assert.equal(tooltip.textContent, "Poland (Puppet of Germany)");
		handlers.mouseout();
		assert.equal(tooltip.hidden, true);
	} finally {
		globalThis.document = origDoc;
		globalThis.requestAnimationFrame = origRaf;
		globalThis.window = origWin;
	}
}

console.log(
	"HUD chrome, layout non-overlap, version sync, banned copy, and puppet tooltip smoke checks passed",
);
