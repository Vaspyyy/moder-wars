import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
	initWarOverview,
	renderWarOverview,
	resetWarOverviewState,
} from "../src/war-overview.js";

const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
const syncStart = main.indexOf("function syncWarOverviewSideMember(");
const syncEnd = main.indexOf("function applyBroadSetupPosture(", syncStart);
const rowsStart = main.indexOf("function warDeskOverviewRows(", syncEnd);
const rowsEnd = main.indexOf("function updateWarOverview(", rowsStart);
assert.ok(
	syncStart >= 0 &&
		syncEnd > syncStart &&
		rowsStart > syncEnd &&
		rowsEnd > rowsStart,
);

const context = vm.createContext({
	gameMode: "CONQUEST",
	activeFlashpoint: null,
	currentWar: null,
	sides: [
		[
			{ id: 1, name: "A", color: "#c83232" },
			{ id: 2, name: "B", color: "#3498db" },
			{ id: 3, name: "C", color: "#2ecc71" },
		],
	],
	getSideDisplayName: (idx) =>
		context.sides[idx]?.length > 2 ? "the A-led Coalition" : "A and B",
	sideColors: ["#e9d58d"],
	_warOverviewSides: [
		{
			uid: "allies",
			name: "Allies",
			color: "#e9d58d",
			countries: [
				{ id: 1, name: "A", color: "#c83232" },
				{ id: 2, name: "B", color: "#3498db" },
			],
		},
	],
	units: [
		{ sovereignId: 1, health: 100, personnel: 80 },
		{ sovereignId: 2, health: 0, personnel: 50 },
	],
	livePersonnelByCountry: null,
	simulationClient: null,
	sideUids: ["allies"],
	sideSoldiers: [120],
	getLiveFormationPersonnel: (unit) => unit.personnel,
	getCountryLedger: (_, id) =>
		new Map([
			[1, { deJureTotal: 100, deJureControlBySide: { 0: 100 } }],
			[2, { deJureTotal: 300, deJureControlBySide: { 0: 150 } }],
			[3, { deJureTotal: 50, deJureControlBySide: { 0: 50 } }],
		]).get(id),
	_territoryLedgerSnapshot: {},
	countryCasualties: new Map([
		[1, 20],
		[2, 70],
		[3, 5],
	]),
	latestCountryStats: new Map([
		[
			1,
			{
				industry: 135,
				fuel: 40,
				warSupport: 60,
				doctrine: "Deep Battle",
				controlled: 100,
				units: 12,
				cities: 5,
				active: true,
			},
		],
		[
			2,
			{
				industry: 20,
				fuel: 10,
				warSupport: 20,
				doctrine: "Attrition",
				controlled: 150,
				units: 4,
				cities: 2,
				active: true,
			},
		],
		[
			3,
			{
				industry: 80,
				fuel: 50,
				warSupport: 40,
				doctrine: "Mobile",
				controlled: 50,
				units: 1,
				cities: 3,
				active: true,
			},
		],
	]),
	countryMetadata: [
		{ id: 1, name: "A", pop: 30_000_000 },
		{ id: 2, name: "B", pop: 10_000_000 },
		{ id: 3, name: "C", pop: 1_000_000 },
	],
});
vm.runInContext(
	"livePersonnelByCountry = new Map();" +
		main.slice(syncStart, syncEnd) +
		main.slice(rowsStart, rowsEnd),
	context,
);

// 1. Units fallback when livePersonnelByCountry is empty
const rows = context.warDeskOverviewRows();
assert.equal(rows.length, 3);
assert.equal(rows[0].label, "Allies");
assert.equal(rows[0].value, 120, "side manpower includes pooled reserves");
assert.equal(rows[0].secondaryValue, 90);
assert.equal(
	rows[0].detail,
	"62.5% original territory retained",
	"original territory is weighted by area",
);
assert.equal(rows[1].value, 80);
assert.equal(rows[1].industryPct, 135);
assert.equal(rows[1].industryOvercap, 35, "tracks industry > 100% overcap");
assert.equal(rows[2].value, 0, "dead formations do not contribute personnel");
assert.equal(
	rows[2].color,
	"#3498db",
	"defeated countries retain their color and losses",
);
assert.equal(
	rows[0].economy.warSupport,
	50,
	"side war support is population-weighted",
);
assert.equal(rows[0].economy.doctrine, "Deep Battle coalition");
assert.equal(rows[2].economy.doctrine, "Attrition");

// 2. livePersonnelByCountry reading, capitulated sorting to bottom, and mid-war join sync
context.livePersonnelByCountry.set(1, 240_000);
context.livePersonnelByCountry.set(2, 0);
context.livePersonnelByCountry.set(3, 8_000);
context.latestCountryStats.set(1, {
	...context.latestCountryStats.get(1),
	active: false,
	controlled: 0,
});
context.syncWarOverviewSideMember({ id: 3, name: "C", color: "#2ecc71" }, 0);
const midWarRows = context.warDeskOverviewRows();
assert.equal(midWarRows.length, 4, "mid-war join adds country row to ledger");
assert.equal(
	midWarRows[0].label,
	"the A-led Coalition",
	"mid-war join updates coalition side name",
);
const countrySlice = midWarRows.slice(1);
assert.equal(countrySlice[0].id, 2);
assert.equal(countrySlice[1].id, 3);
assert.equal(countrySlice[1].unitCount, 1);
assert.equal(countrySlice[1].cityCount, 3);
assert.equal(
	countrySlice[1].isMajor,
	true,
	"WASM stats { units, cities } with cities >= 3 marks country as major",
);
assert.equal(countrySlice[1].value, 8_000, "reads live WASM personnel Map");
assert.equal(
	countrySlice[2].id,
	1,
	"capitulated country sorts to bottom of its side",
);
assert.equal(countrySlice[2].capitulated, true);
assert.equal(countrySlice[2].value, 240_000);

// When simulationClient has a WASM frame summary and livePersonnelByCountry is empty,
// deployed manpower stays 0 rather than falling back to stale JS `units`.
context.livePersonnelByCountry.clear();
context.simulationClient = {
	getLatestWasmFrameSummary: () => ({ unitCount: 0 }),
};
const wasmZeroRows = context.warDeskOverviewRows();
assert.equal(
	wasmZeroRows[1].value,
	0,
	"WASM frame summary with empty livePersonnelByCountry reports 0 instead of stale JS units",
);
context.simulationClient = null;

// Empty sideUids falls back to zero
context.sideUids = [];
assert.equal(context.warDeskOverviewRows()[0].value, 0);

// 3. DOM patching, incremental reuse, scroll/drawer preservation, filter, overcap, collapse tooltip
class Node {
	constructor(tag = "div") {
		this.tagName = tag.toUpperCase();
		this.children = [];
		this.attributes = {};
		this.styles = {};
		this.textContent = "";
		this.hidden = false;
		this.scrollTop = 0;
		this.replaceChildrenCalls = 0;
		this.listeners = {};
		const self = this;
		this._tokens = new Set();
		this.classList = {
			toggle(name, value) {
				const on =
					value === undefined ? !self._tokens.has(name) : Boolean(value);
				if (on) self._tokens.add(name);
				else self._tokens.delete(name);
				return on;
			},
			contains(name) {
				return self._tokens.has(name);
			},
			add(name) {
				self._tokens.add(name);
			},
			remove(name) {
				self._tokens.delete(name);
			},
		};
		this.style = {
			setProperty: (key, value) => {
				this.styles[key] = value;
			},
		};
	}
	get className() {
		return [...this._tokens].join(" ");
	}
	set className(val) {
		this._tokens = new Set(
			String(val || "")
				.split(/\s+/)
				.filter(Boolean),
		);
	}
	append(...children) {
		for (const c of children) {
			if (c && typeof c === "object") c.parentNode = this;
			this.children.push(c);
		}
	}
	insertBefore(node, ref) {
		if (node.parentNode === this) {
			const oldIdx = this.children.indexOf(node);
			if (oldIdx !== -1) this.children.splice(oldIdx, 1);
		}
		node.parentNode = this;
		if (!ref) {
			this.children.push(node);
			return;
		}
		const idx = this.children.indexOf(ref);
		if (idx === -1) this.children.push(node);
		else this.children.splice(idx, 0, node);
	}
	removeChild(child) {
		const idx = this.children.indexOf(child);
		if (idx !== -1) this.children.splice(idx, 1);
		child.parentNode = null;
	}
	remove() {
		this.parentNode?.removeChild(this);
	}
	replaceChildren(...nodes) {
		this.replaceChildrenCalls++;
		this.children = [];
		this.append(...nodes);
	}
	setAttribute(key, value) {
		this.attributes[key] = value;
	}
	addEventListener(event, handler) {
		if (!this.listeners[event]) this.listeners[event] = [];
		this.listeners[event].push(handler);
	}
	click() {
		for (const fn of this.listeners.click || []) fn({ stopPropagation() {} });
	}
}

const button = new Node("button");
const body = new Node("div");
const target = new Node("div");
const summaryEl = new Node("div");
const filterBtn = new Node("button");
const root = new Node("aside");
const nodes = {
	"war-desk-toggle-btn": button,
	"war-desk-body": body,
	"war-desk": root,
	"war-desk-summary": summaryEl,
	"war-desk-filter-btn": filterBtn,
	"war-desk-overview-metrics": target,
};
const dom = {
	getElementById: (id) => nodes[id] || null,
	createElement: (tag) => new Node(tag),
	createDocumentFragment: () => new Node("fragment"),
};

const panned = [];
initWarOverview(dom, { onPanToCountry: (id) => panned.push(id) });
assert.equal(button.title, "Collapse War Desk");
button.click();
assert.equal(body.hidden, true);
assert.equal(button.attributes["aria-expanded"], "false");
assert.equal(button.title, "Expand War Desk");
assert.equal(root.classList.contains("collapsed"), true);
button.click();
assert.equal(body.hidden, false);
assert.equal(button.attributes["aria-expanded"], "true");
assert.equal(button.title, "Collapse War Desk");
assert.equal(root.classList.contains("collapsed"), false);

// Reset sideUids and build realistic 2-side + minor/capitulated rows for DOM checks
const ledgerRows = [
	{
		id: "side-0",
		sideIdx: 0,
		kind: "side",
		color: "#e9d58d",
		label: "Eastern Coalition",
		shortName: "Eastern Coalition",
		value: 300_000,
		secondaryValue: 45_000,
		detail: "80.0% original territory retained",
		territoryPct: 80,
		controlledCells: 400,
		initialCells: 500,
		economy: {
			industry: 110,
			fuel: 65,
			warSupport: 70,
			doctrine: "Deep Battle coalition",
		},
	},
	{
		id: 1,
		sideIdx: 0,
		kind: "country",
		color: "#c83232",
		name: "Alpha",
		value: 250_000,
		secondaryValue: 30_000,
		territoryPct: 90,
		controlledCells: 350,
		initialCells: 400,
		industryPct: 135,
		industryOvercap: 35,
		fuelPct: 70,
		warSupport: 75,
		doctrine: "Deep Battle",
		cityCount: 5,
		capitulated: false,
		isMajor: true,
	},
	{
		id: 2,
		sideIdx: 0,
		kind: "country",
		color: "#3498db",
		name: "Beta",
		value: 45_000,
		secondaryValue: 10_000,
		territoryPct: 0,
		controlledCells: 0,
		initialCells: 80,
		industryPct: 20,
		fuelPct: 10,
		warSupport: 20,
		doctrine: "Attrition",
		cityCount: 1,
		capitulated: true,
		isMajor: true,
	},
	{
		id: 3,
		sideIdx: 0,
		kind: "country",
		color: "#2ecc71",
		name: "MinorState",
		value: 5_000,
		secondaryValue: 5_000,
		territoryPct: 60,
		controlledCells: 50,
		initialCells: 20,
		industryPct: 80,
		fuelPct: 50,
		warSupport: 50,
		doctrine: "Defense",
		cityCount: 1,
		capitulated: false,
		isMajor: false,
	},
];

renderWarOverview(ledgerRows, dom, {
	title: "Eastern Front 2026",
	durationText: "Day 14",
});
assert.equal(
	target.replaceChildrenCalls,
	0,
	"incremental patching never clears target",
);
// target children: 1 side header + 3 countries (MinorState before capitulated Beta)
assert.equal(target.children.length, 4);
assert.match(target.children[0].className, /war-desk-side-header/);
assert.equal(target.children[0].styles["--war-accent"], "#e9d58d");
assert.equal(target.children[1].attributes["data-key"], "country:1");
assert.equal(target.children[2].attributes["data-key"], "country:3");
assert.equal(
	target.children[3].attributes["data-key"],
	"country:2",
	"capitulated country rendered at bottom of side",
);
assert.ok(target.children[3].classList.contains("is-capitulated"));

// Check industry > 100% overcap highlight + tooltip on Alpha, plus fractional rounding consistency
const alphaRow = target.children[1];
const alphaIndGauge = alphaRow.children[2].children[0].children[1];
assert.ok(alphaIndGauge.classList.contains("is-overcap"));
assert.equal(alphaIndGauge.title, "+35% from captured cities");

// 100.4 rounds to 100% (not overcap) vs 100.6 rounds to 101% (overcap)
renderWarOverview(
	ledgerRows.map((r) => (r.id === 1 ? { ...r, industryPct: 100.4 } : r)),
	dom,
	{ title: "Eastern Front 2026", durationText: "Day 14" },
);
assert.equal(alphaIndGauge.children[2].textContent, "100%");
assert.equal(alphaIndGauge.classList.contains("is-overcap"), false);

renderWarOverview(
	ledgerRows.map((r) => (r.id === 1 ? { ...r, industryPct: 100.6 } : r)),
	dom,
	{ title: "Eastern Front 2026", durationText: "Day 14" },
);
assert.equal(alphaIndGauge.children[2].textContent, "101%");
assert.equal(alphaIndGauge.classList.contains("is-overcap"), true);

// Open Alpha's drawer, collapse scrollTop, then re-render 10 Hz updates
alphaRow.children[0].click(); // rowBtn toggles drawer
assert.ok(alphaRow.classList.contains("is-drawer-open"));
body.scrollTop = 142;

const updatedRows = ledgerRows.map((r) =>
	r.id === 1 ? { ...r, value: 248_000, secondaryValue: 31_500 } : r,
);
renderWarOverview(updatedRows, dom, {
	title: "Eastern Front 2026",
	durationText: "Day 15",
});
assert.equal(
	target.replaceChildrenCalls,
	0,
	"10 Hz update uses zero replaceChildren",
);
assert.equal(target.children[1], alphaRow, "DOM handle instance is reused");
assert.ok(
	alphaRow.classList.contains("is-drawer-open"),
	"open drawer persists across updates",
);
assert.equal(body.scrollTop, 142, "scrollTop is preserved across updates");

// Pan button callback
const panBtn = alphaRow.children[2].children[1];
panBtn.click();
assert.deepEqual(panned, [1]);

// Major / All filter toggles MinorState visibility
assert.equal(filterBtn.textContent, "All");
filterBtn.click();
assert.equal(filterBtn.textContent, "Major");
assert.equal(
	target.children.some((c) => c.attributes["data-key"] === "country:3"),
	false,
	"Major filter hides minor participants",
);
filterBtn.click();
assert.equal(filterBtn.textContent, "All");
assert.equal(
	target.children.some((c) => c.attributes["data-key"] === "country:3"),
	true,
);

// Side collapse hides member rows and persists across re-render
target.children[0].children[0].click(); // side toggleBtn
assert.ok(target.children[0].classList.contains("is-collapsed"));
assert.equal(target.children[1].hidden, true);
renderWarOverview(updatedRows, dom, {
	title: "Eastern Front 2026",
	durationText: "Day 16",
});
assert.ok(target.children[0].classList.contains("is-collapsed"));
assert.equal(target.children[1].hidden, true);

// Empty updates clear stale handles without breaking
renderWarOverview([], dom);
assert.equal(target.children.length, 0);
resetWarOverviewState(dom);

// 4. Verify src/war-start.js flex display & src/simulation-client.js mid-war War Overview sync
const warStartSrc = readFileSync(
	new URL("../src/war-start.js", import.meta.url),
	"utf8",
);
assert.match(
	warStartSrc,
	/warDeskEl\.style\.display\s*=\s*"flex"/,
	"war-start sets #war-desk display to flex",
);
const simClientSrc = readFileSync(
	new URL("../src/simulation-client.js", import.meta.url),
	"utf8",
);
assert.match(
	simClientSrc,
	/syncWarOverviewSideMember/,
	"simulation-client syncs mid-war joiners to War Overview",
);

console.log(
	"War overview accounting, live WASM manpower, incremental DOM patching, overcap, filter, and collapse checks passed",
);
