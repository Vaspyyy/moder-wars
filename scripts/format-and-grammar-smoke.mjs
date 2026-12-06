import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FLASHPOINTS } from "../src/bookmarks.js";
import { createConflictResolution } from "../src/conflict-resolution.js";
import {
	conjugateSideVerb,
	formatCompactCount,
	formatEditorialDate,
	formatHudDate,
	formatInteger,
	formatThousands,
	formatTroopMagnitude,
	formatTroopsOf,
	getDemonym,
	getSideDescriptor,
	possessiveOf,
} from "../src/format.js";
import { createGeopolitics } from "../src/geopolitics.js";
import { createNewspaper } from "../src/newspaper.js";
import { TRANSLATIONS } from "../src/translations.js";

// --- 1. src/format.js: numbers, dates, demonyms, possessives, side descriptors
assert.equal(formatThousands, formatTroopMagnitude);
assert.equal(formatTroopMagnitude(0), "0");
assert.equal(formatTroopMagnitude(420), "420");
assert.equal(formatTroopMagnitude(50_000), "50,000");
assert.equal(formatTroopMagnitude(999_400), "999,000");
assert.equal(
	formatTroopMagnitude(999_600),
	"1.0M",
	"999,600 must promote to 1.0M instead of 1000,000",
);
assert.notEqual(formatTroopMagnitude(999_600), "1000,000");
assert.equal(formatTroopMagnitude(1_000_000), "1.0M");
assert.equal(formatTroopMagnitude(1_250_000), "1.3M");
assert.equal(formatTroopMagnitude(-999_600), "-1.0M");

assert.equal(formatInteger(0), "0");
assert.equal(formatInteger(1240), "1,240");
assert.equal(formatInteger(1_000_000), "1,000,000");

for (const bad of [
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	Number.NaN,
]) {
	assert.equal(formatTroopMagnitude(bad), "0");
	assert.equal(formatInteger(bad), "0");
	assert.equal(formatCompactCount(bad), "0");
}

assert.equal(
	formatEditorialDate({ year: 2026, month: 11, day: 20 }),
	"20 NOVEMBER 2026",
);
assert.equal(
	formatEditorialDate({ year: 2026, month: 12, day: 8 }),
	"8 DECEMBER 2026",
);
assert.equal(formatEditorialDate("2026/10/21"), "21 OCTOBER 2026");
assert.equal(formatEditorialDate(null), "");

assert.equal(formatHudDate({ year: 2026, month: 12, day: 8 }), "08 DEC 2026");
assert.equal(formatHudDate({ year: 2026, month: 1, day: 5 }), "05 JAN 2026");

assert.equal(getDemonym("Russia"), "Russian");
assert.equal(getDemonym("Ukraine"), "Ukrainian");
assert.equal(getDemonym("United States"), "American");
assert.equal(getDemonym("United Kingdom"), "British");
assert.equal(getDemonym("Taiwan"), "Taiwanese");
assert.equal(getDemonym("Nonexistent Land"), null);

assert.equal(formatTroopsOf("Russia"), "Russian troops");
assert.equal(formatTroopsOf("Poland"), "Polish troops");
assert.equal(
	formatTroopsOf("Valyria"),
	"troops of Valyria",
	"unknown demonym falls back safely to 'troops of <Name>'",
);

assert.equal(possessiveOf("Germany", false), "Germany's");
assert.equal(possessiveOf("United States", false), "United States'");
assert.equal(
	possessiveOf("Canada and United States", true),
	"Canada and United States'",
);
assert.equal(
	getSideDescriptor([{ name: "Canada" }, { name: "United States" }]).possessive,
	"Canada and United States'",
);
assert.equal(possessiveOf("Allies", true), "Allies'");
assert.equal(possessiveOf("Russia and Belarus", true), "Russia and Belarus's");
assert.ok(!possessiveOf("Allies", true).includes("Allies's"));

// Side descriptors (0, 1, 2, 3+ generic, 3+ flashpoint blocNames)
const d0 = getSideDescriptor([]);
assert.equal(d0.name, "Neutral");
assert.equal(d0.isPlural, false);
assert.equal(conjugateSideVerb(d0, "declares", "declare"), "declares");

const d1 = getSideDescriptor([{ id: 1, name: "People's Republic of China" }]);
assert.equal(d1.name, "People's Republic of China");
assert.equal(d1.shortName, "China");
assert.equal(d1.isPlural, false);
assert.equal(d1.verbS, "s");
assert.equal(d1.pronounPossessive, "its");
assert.equal(conjugateSideVerb(d1, "declares", "declare"), "declares");

const d2 = getSideDescriptor([
	{ id: 1, name: "Russia", pop: 144e6 },
	{ id: 2, name: "Belarus", pop: 9e6 },
]);
assert.equal(d2.name, "Russia and Belarus");
assert.equal(d2.shortName, "Russia & Belarus");
assert.equal(d2.isPlural, true);
assert.equal(d2.verbS, "");
assert.equal(d2.pronounPossessive, "their");
assert.equal(conjugateSideVerb(d2, "presses", "press"), "press");

const d3Generic = getSideDescriptor([
	{ id: 1, name: "Poland", pop: 38e6 },
	{ id: 2, name: "Germany", pop: 83e6 },
	{ id: 3, name: "France", pop: 68e6 },
]);
assert.equal(d3Generic.name, "the German-led Coalition");
assert.equal(d3Generic.shortName, "Germany Coalition");
assert.equal(d3Generic.isPlural, false);
assert.equal(d3Generic.verbS, "s");
assert.equal(d3Generic.pronounPossessive, "its");
assert.doesNotMatch(d3Generic.name, /\bAllies$/);

const d3Fallback = getSideDescriptor([
	{ id: 1, name: "Wakanda", pop: 50e6 },
	{ id: 2, name: "Sokovia", pop: 10e6 },
	{ id: 3, name: "Latveria", pop: 8e6 },
]);
assert.equal(d3Fallback.name, "Wakanda and its allies");
assert.equal(d3Fallback.isPlural, true);
assert.equal(d3Fallback.verbS, "");
assert.equal(d3Fallback.pronounPossessive, "their");

for (const fp of FLASHPOINTS) {
	for (const [sideIndexStr, expectedBloc] of Object.entries(
		fp.blocNames || {},
	)) {
		const sideIndex = Number(sideIndexStr);
		const codes = fp.sides[sideIndex];
		const sideCountries = codes.map((iso2, idx) => ({
			id: idx + 1,
			iso2,
			name: iso2,
			pop: 10e6,
		}));
		const byId = getSideDescriptor(sideCountries, {
			flashpointId: fp.id,
			sideIndex,
		});
		assert.equal(byId.name, expectedBloc);
		assert.doesNotMatch(byId.name, /\bAllies$/);
		const byIso = getSideDescriptor(sideCountries);
		assert.equal(
			byIso.name,
			expectedBloc,
			`ISO composition resolves ${expectedBloc}`,
		);
	}
}

// --- 2. src/geopolitics.js & src/conflict-resolution.js: US spelling & grammar
for (const file of ["../src/geopolitics.js", "../src/conflict-resolution.js"]) {
	const src = readFileSync(new URL(file, import.meta.url), "utf8");
	assert.doesNotMatch(src, /\barmour\b/i, `${file} uses US spelling armor`);
	assert.doesNotMatch(
		src,
		/\bneighbours\b/i,
		`${file} uses US spelling neighbors`,
	);
	assert.doesNotMatch(src, /Allies's|Allies\s+declares/i);
	assert.doesNotMatch(src, /\$\{[^}]+\}\s+Allies/);
}

function runGeopoliticsScenario(aggressorCountries) {
	const published = [];
	const metadata = [
		...aggressorCountries,
		{ id: 10, name: "Ukraine", pop: 40e6 },
		{ id: 20, name: "United Kingdom", pop: 67e6 },
		{ id: 21, name: "Poland", pop: 38e6 },
		{ id: 22, name: "Romania", pop: 19e6 },
	];
	const countryMetadata = [];
	for (const m of metadata) countryMetadata[m.id - 1] = m;

	const adjacency = new Map();
	for (const agg of aggressorCountries) {
		adjacency.set(agg.id, new Set([21, 22]));
	}

	const stats = new Map();
	for (const agg of aggressorCountries) {
		stats.set(agg.id, { controlled: 500, occupied: 1500 });
	}
	stats.set(10, { controlled: 100, occupied: 100 });

	const runtime = {
		gameState: "SIMULATING",
		_simTickCount: 0,
		countryMetadata,
		sides: [
			aggressorCountries.map((c) => ({ ...c, initialCells: 500 })),
			[{ id: 10, name: "Ukraine", initialCells: 1000 }],
		],
		latestCountryStats: stats,
	};

	const geo = createGeopolitics(runtime, {
		publish: (item) => published.push(item),
		getAdjacency: () => adjacency,
		interventionsEnabled: () => true,
		reactionsEnabled: () => true,
		random: () => 0.1,
	});
	geo.onWarStart();
	// Step tension cleanly so lend-lease (>=40), pact (>=55), and intervention (>=72) all fire
	for (let i = 0; i < 3; i++) geo.notify("capitulation");
	runtime._simTickCount = 30 * 30;
	geo.tick(runtime._simTickCount);
	for (let i = 0; i < 2; i++) geo.notify("capitulation");
	runtime._simTickCount = 30 * 70;
	geo.tick(runtime._simTickCount);
	for (let i = 0; i < 2; i++) geo.notify("capitulation");
	runtime._simTickCount = 30 * 115;
	geo.tick(runtime._simTickCount);
	return published;
}

const twoCountryNews = runGeopoliticsScenario([
	{ id: 1, name: "Russia", pop: 144e6 },
	{ id: 2, name: "Belarus", pop: 9e6 },
]);
assert.ok(twoCountryNews.length >= 2, "geopolitics fires headlines");
const twoText = twoCountryNews
	.map((p) => `${p.headline} ${p.subhead || ""}`)
	.join("\n");
assert.match(twoText, /\barmor\b/);
assert.match(twoText, /\bneighbors\b/);
assert.match(twoText, /Russia and Belarus press their offensive/);
assert.doesNotMatch(twoText, /Allies's|Allies declares|Russia Allies/);

const coalitionNews = runGeopoliticsScenario([
	{ id: 1, name: "Germany", pop: 83e6 },
	{ id: 2, name: "France", pop: 68e6 },
	{ id: 3, name: "Italy", pop: 59e6 },
]);
const coalText = coalitionNews
	.map((p) => `${p.headline} ${p.subhead || ""}`)
	.join("\n");
assert.match(coalText, /the German-led Coalition presses its offensive/);
assert.doesNotMatch(coalText, /Allies's|Allies declares|Germany Allies/);

// conflict-resolution applyTreaty side naming
const treatyNotices = [];
const crRuntime = {
	gameState: "SIMULATING",
	invalidateWarLifecycleTimers() {},
	presentTreatyStart() {},
	presentTreatyNotice(notice) {
		treatyNotices.push(notice);
	},
	presentTreatyFinished() {},
	onConflictMapChanged() {},
	generateProvinces() {},
	clearCellInfluence() {},
	selectMajorityOwnerTransfers: () => new Map(),
	areSidesHostile: (a, b) => a !== b,
	activeFlashpointId: "bloc-war-2026",
	sides: [
		[
			{ id: 1, name: "United States", iso2: "US" },
			{ id: 2, name: "Canada", iso2: "CA" },
			{ id: 3, name: "United Kingdom", iso2: "GB" },
		],
		[
			{ id: 4, name: "Russia", iso2: "RU" },
			{ id: 5, name: "Belarus", iso2: "BY" },
		],
	],
	countryMetadata: [
		{ id: 1, name: "United States" },
		{ id: 2, name: "Canada" },
		{ id: 3, name: "United Kingdom" },
		{ id: 4, name: "Russia" },
		{ id: 5, name: "Belarus" },
	],
	gridWidth: 4,
	gridHeight: 4,
	worldControlMap: new Uint16Array(16).fill(1),
	primaryOccupierMap: new Uint16Array(16),
	dominantSideMap: new Int8Array(16).fill(0),
	deJureMap: new Uint16Array(16).fill(1),
	landMask: new Uint8Array(16).fill(2),
};
const cr = createConflictResolution(crRuntime);
cr.applyTreaty("PEACE_TREATY", 0);
assert.equal(treatyNotices.length, 1);
assert.equal(treatyNotices[0].winnerName, "NATO");
assert.equal(treatyNotices[0].loserNames, "Russia and Belarus");
assert.doesNotMatch(
	`${treatyNotices[0].winnerName} ${treatyNotices[0].loserNames}`,
	/\bAllies\b/,
);

// --- 3. src/newspaper.js: masthead date, pause auto-dismiss, edition bar, flavor dismiss, archive
class MockElement {
	constructor(tag, className = "", text = "") {
		this.tagName = tag.toUpperCase();
		this.textContent = text;
		this.children = [];
		this.dataset = {};
		this.attrs = {};
		this.listeners = {};
		this.removed = false;
		const self = this;
		this._tokens = new Set();
		this.classList = {
			add(c) {
				self._tokens.add(c);
			},
			remove(c) {
				self._tokens.delete(c);
			},
			contains(c) {
				return self._tokens.has(c);
			},
		};
		this.className = className;
	}
	get className() {
		return [...this._tokens].join(" ");
	}
	set className(value) {
		this._tokens = new Set(
			String(value || "")
				.split(/\s+/)
				.filter(Boolean),
		);
	}
	append(...nodes) {
		for (const n of nodes) this.children.push(n);
	}
	prepend(...nodes) {
		this.children.unshift(...nodes);
	}
	replaceChildren(...nodes) {
		this.children = [...nodes];
	}
	remove() {
		this.removed = true;
	}
	setAttribute(k, v) {
		this.attrs[k] = String(v);
	}
	addEventListener(type, fn) {
		if (!this.listeners[type]) this.listeners[type] = [];
		this.listeners[type].push(fn);
	}
	click() {
		for (const fn of this.listeners.click || []) fn({ target: this });
	}
	querySelector(sel) {
		const cls = sel.startsWith(".") ? sel.slice(1) : null;
		const walk = (node) => {
			for (const c of node.children) {
				if (cls && c.classList?.contains(cls)) return c;
				const hit = walk(c);
				if (hit) return hit;
			}
			return null;
		};
		return walk(this);
	}
	querySelectorAll(sel) {
		const cls = sel.startsWith(".") ? sel.slice(1) : null;
		const out = [];
		const walk = (node) => {
			for (const c of node.children) {
				if (cls && c.classList?.contains(cls)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
}

function withMockTimers(fn) {
	const origSet = globalThis.setTimeout;
	const origClear = globalThis.clearTimeout;
	let nextId = 1;
	const scheduled = [];
	globalThis.setTimeout = (cb, delay) => {
		const entry = { id: nextId++, cb, delay, cleared: false };
		scheduled.push(entry);
		return entry.id;
	};
	globalThis.clearTimeout = (id) => {
		const entry = scheduled.find((s) => s.id === id);
		if (entry) entry.cleared = true;
	};
	try {
		return fn(scheduled);
	} finally {
		globalThis.setTimeout = origSet;
		globalThis.clearTimeout = origClear;
	}
}

{
	const stack = new MockElement("div");
	const body = new MockElement("body");
	const archiveBtn = new MockElement("button");
	const docListeners = {};
	const mockDoc = {
		body,
		createElement: (tag) => new MockElement(tag),
		getElementById: (id) => {
			if (id === "newspaper-stack") return stack;
			if (id === "news-archive-btn") return archiveBtn;
			return (
				body.children.find((c) => c.id === id) ||
				stack.children.find((c) => c.id === id) ||
				null
			);
		},
		addEventListener: (type, fn) => {
			if (!docListeners[type]) docListeners[type] = [];
			docListeners[type].push(fn);
		},
	};

	let pauseOnMajor = true;
	let pauseCalls = 0;

	withMockTimers((scheduled) => {
		const paper = createNewspaper(mockDoc, {
			getDateObj: () => ({ year: 2026, month: 11, day: 20 }),
			shouldPauseOnMajor: () => pauseOnMajor,
			pauseSimulation: () => {
				pauseCalls++;
			},
		});

		paper.publish({
			kind: "war-declared",
			major: true,
			headline: "WAR IN EASTERN EUROPE",
			subhead: "Frontlines erupt across the border.",
		});

		assert.equal(pauseCalls, 1, "major headline pauses simulation");
		assert.equal(
			scheduled.some((t) => t.delay === 9000),
			false,
			"MAJOR_MS auto-dismiss disabled when shouldPauseOnMajor() is true",
		);

		const card = stack.children[0];
		assert.ok(card, "major card rendered");
		assert.equal(
			card.querySelector(".news-masthead-date")?.textContent,
			"20 NOVEMBER 2026",
		);
		assert.equal(
			card.querySelector(".news-edition-label")?.textContent,
			"SPECIAL EDITION // OUTBREAK OF WAR",
		);
		assert.equal(
			card.querySelector(".news-edition-issue")?.textContent,
			"NO. 001",
		);
		const dismissBtn = card.querySelector(".news-dismiss-btn");
		assert.equal(dismissBtn?.textContent, "So it begins.");

		// Flavor dismiss button removes the card
		dismissBtn.click();
		assert.ok(card.classList.contains("is-leaving"));
		const leaveTimer = scheduled.find((t) => t.delay === 320);
		assert.ok(leaveTimer);
		leaveTimer.cb();
		assert.equal(card.removed, true);

		// When pauseOnMajor is false, MAJOR_MS auto-dismiss timer IS scheduled
		pauseOnMajor = false;
		scheduled.length = 0;
		paper.publish({
			kind: "peace-treaty",
			major: true,
			headline: "TREATY SIGNED",
		});
		assert.ok(
			scheduled.some((t) => t.delay === 9000),
			"MAJOR_MS auto-dismiss active when shouldPauseOnMajor() is false",
		);
		assert.equal(
			stack.children[0].querySelector(".news-dismiss-btn")?.textContent,
			"Sign the accord.",
		);

		// Telegraph wire also enters history
		paper.publish({
			kind: "pact",
			major: false,
			headline: "Poland and Lithuania sign a defensive pact",
		});
		assert.equal(paper.history.length, 3);
		assert.equal(
			paper.history[0].headline,
			"Poland and Lithuania sign a defensive pact",
		);

		// Archive viewer opens, displays entries, and closes on Escape
		archiveBtn.click();
		assert.equal(paper.isArchiveOpen, true);
		const overlay = mockDoc.getElementById("news-archive-overlay");
		assert.ok(overlay?.classList.contains("is-open"));
		const rows = overlay.querySelectorAll(".news-archive-entry");
		assert.equal(rows.length, 3);

		for (const fn of docListeners.keydown || []) fn({ key: "Escape" });
		assert.equal(paper.isArchiveOpen, false);

		// Regression: dismiss(cardA) -> clear() -> publish(cardB) within 320ms transition race
		pauseOnMajor = true;
		scheduled.length = 0;
		paper.publish({
			kind: "war-declared",
			major: true,
			headline: "CARD A",
		});
		const cardA = stack.children[0];
		cardA.querySelector(".news-dismiss-btn").click();
		const staleTimer = scheduled.find((t) => t.delay === 320);
		assert.ok(staleTimer, "dismiss schedules 320ms transition timer");
		paper.clear();
		assert.equal(
			staleTimer.cleared,
			true,
			"clear() cancels pending 320ms dismiss timers",
		);
		paper.publish({
			kind: "capital-fallen",
			major: true,
			headline: "CARD B",
		});
		const cardB = stack.children[0];
		assert.equal(cardB.querySelector(".news-headline")?.textContent, "CARD B");
		// Even if a stale timer callback were invoked, cardB stays intact
		staleTimer.cb();
		assert.equal(stack.children[0], cardB);
		assert.equal(cardB.removed, false);
	});
}

// --- 4. src/translations.js: banned legacy / arcade / dev copy must stay removed
const forbiddenPatterns = [
	/CONNECTION STABLE/i,
	/SIMULATION PAUSED/i,
	/ARROWS \(BUGGY\)/i,
	/GOD BOMB/i,
	/God mode/i,
	/SHOW_ARMY_DIAGNOSTICS/,
	/\b1936\b/,
];

function checkTranslationsObject(obj, path = "TRANSLATIONS") {
	for (const [k, v] of Object.entries(obj)) {
		const cur = `${path}.${k}`;
		for (const re of forbiddenPatterns) {
			assert.doesNotMatch(k, re, `Forbidden key ${cur}`);
		}
		if (typeof v === "string") {
			for (const re of forbiddenPatterns) {
				assert.doesNotMatch(
					v,
					re,
					`Forbidden translation string at ${cur}: ${v}`,
				);
			}
		} else if (v && typeof v === "object") {
			checkTranslationsObject(v, cur);
		}
	}
}
checkTranslationsObject(TRANSLATIONS);

console.log(
	"Format, coalition grammar, newspaper, geopolitics, and translations smoke checks passed",
);
