import { localFlagUrl } from "./flags.js";

/**
 * @typedef {object} WarOverviewCallbacks
 * @property {(countryId: number) => void} [onPanToCountry]
 */

/**
 * @typedef {object} LedgerState
 * @property {Map<string, any>} rowHandles
 * @property {Set<string>} openDrawers
 * @property {Set<string>} collapsedSides
 * @property {boolean} majorOnly
 * @property {string[]} lastOrder
 * @property {any} summaryHandle
 * @property {any} lastInput
 * @property {any} lastOptions
 * @property {(countryId: number) => void | null} onPanToCountry
 */

/** @type {WeakMap<object, LedgerState>} */
const ledgerStateByTarget = new WeakMap();
/** @type {WeakMap<object, WarOverviewCallbacks>} */
const pendingCallbacksByDoc = new WeakMap();
/** @type {WeakSet<object>} */
const boundButtons = new WeakSet();

/** Format manpower and casualty totals compactly for single-line ledger cells. */
export function formatCompactNumber(value) {
	const num = Math.max(0, Math.round(Number(value) || 0));
	if (num >= 999_500) {
		const millions = num / 1_000_000;
		return `${millions >= 10 ? millions.toFixed(1) : millions.toFixed(2)}M`;
	}
	if (num >= 1_000) {
		const thousands = num / 1_000;
		return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1)}K`;
	}
	return num.toLocaleString("en-US");
}

function getOrCreateState(target, doc) {
	let state = ledgerStateByTarget.get(target);
	if (!state) {
		const pending = doc ? pendingCallbacksByDoc.get(doc) : null;
		state = {
			rowHandles: new Map(),
			openDrawers: new Set(),
			collapsedSides: new Set(),
			majorOnly: false,
			lastOrder: [],
			summaryHandle: null,
			lastInput: [],
			lastOptions: {},
			onPanToCountry: pending?.onPanToCountry || null,
		};
		ledgerStateByTarget.set(target, state);
	}
	return state;
}

function setText(el, text, cache, key) {
	const next = text == null ? "" : String(text);
	if (cache[key] !== next) {
		cache[key] = next;
		el.textContent = next;
	}
}

function setAttr(el, attr, value, cache, key) {
	const next = value == null ? "" : String(value);
	if (cache[key] !== next) {
		cache[key] = next;
		if (typeof el.setAttribute === "function") {
			el.setAttribute(attr, next);
		}
	}
}

function setProp(el, prop, value, cache, key) {
	if (cache[key] !== value) {
		cache[key] = value;
		el[prop] = value;
	}
}

function setWidth(el, pct, cache, key) {
	const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
	const next = `${clamped.toFixed(1).replace(/\.0$/, "")}%`;
	if (cache[key] !== next) {
		cache[key] = next;
		if (el.style) el.style.width = next;
	}
}

function setAccent(el, color, cache, key) {
	const normalized = color ? String(color).replace(/[\d.]+\)$/, "1)") : "";
	if (cache[key] !== normalized) {
		cache[key] = normalized;
		if (normalized && el.style?.setProperty) {
			el.style.setProperty("--war-accent", normalized);
		}
	}
}

function toggleClass(el, className, enabled, cache, key) {
	const flag = Boolean(enabled);
	if (cache[key] === flag) return;
	cache[key] = flag;
	if (el.classList && typeof el.classList.toggle === "function") {
		el.classList.toggle(className, flag);
		return;
	}
	const parts = String(el.className || "")
		.split(/\s+/)
		.filter(Boolean);
	const has = parts.includes(className);
	if (flag && !has) parts.push(className);
	else if (!flag && has) parts.splice(parts.indexOf(className), 1);
	el.className = parts.join(" ");
}

function createEl(doc, tag, className, text) {
	const el = doc.createElement(tag);
	if (className) el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

function removeFromParent(parent, child) {
	if (!child) return;
	if (typeof child.remove === "function") {
		child.remove();
		return;
	}
	if (parent && typeof parent.removeChild === "function") {
		parent.removeChild(child);
		return;
	}
	if (parent && Array.isArray(parent.children)) {
		const idx = parent.children.indexOf(child);
		if (idx !== -1) parent.children.splice(idx, 1);
	}
}

function syncOrder(parent, desiredElements) {
	const children = parent.children;
	const sameOrder =
		children &&
		children.length === desiredElements.length &&
		desiredElements.every((el, i) => children[i] === el);
	if (sameOrder) return false;

	if (typeof parent.insertBefore === "function") {
		for (let i = 0; i < desiredElements.length; i++) {
			const el = desiredElements[i];
			const current = parent.children[i] || null;
			if (current !== el) {
				parent.insertBefore(el, current);
			}
		}
		while (parent.children.length > desiredElements.length) {
			removeFromParent(parent, parent.children[parent.children.length - 1]);
		}
		return true;
	}

	if (Array.isArray(parent.children)) {
		parent.children.length = 0;
		parent.children.push(...desiredElements);
		return true;
	}
	return false;
}

function parseHeldPct(row) {
	if (Number.isFinite(row.territoryPct)) return Math.max(0, row.territoryPct);
	if (row.initialCells > 0 && Number.isFinite(row.controlledCells)) {
		return Math.max(0, (row.controlledCells / row.initialCells) * 100);
	}
	if (typeof row.detail === "string") {
		const match = /([\d.]+)%/.exec(row.detail);
		if (match) return Math.max(0, Number(match[1]) || 0);
	}
	return null;
}

function resolveFlagUrl(row) {
	if (row.flagUrl) return row.flagUrl;
	if (row.flagCode) return localFlagUrl(row.flagCode);
	return null;
}

function formatDuration(days) {
	const totalDays = Math.max(0, Math.floor(Number(days) || 0));
	if (totalDays >= 365) {
		const years = Math.floor(totalDays / 365);
		const months = Math.floor((totalDays % 365) / 30);
		return `${years}y ${months}m`;
	}
	if (totalDays >= 30) {
		const months = Math.floor(totalDays / 30);
		const rem = totalDays % 30;
		return `${months}m ${rem}d`;
	}
	return `Day ${Math.max(1, totalDays)}`;
}

function isCapitulatedRow(row) {
	return Boolean(row.capitulated || row.isCapitulated || row.active === false);
}

function isMajorCountry(row, sideTotalManpower, sideMaxManpower, sideCount) {
	if (typeof row.isMajor === "boolean") return row.isMajor;
	if (Number.isFinite(row.coalitionShare)) return row.coalitionShare >= 0.05;
	if (sideCount <= 2) return true;
	if ((row.cityCount || 0) >= 3) return true;
	const manpower = Math.max(0, Number(row.value) || 0);
	if (sideTotalManpower > 0 && manpower / sideTotalManpower >= 0.05)
		return true;
	if (sideMaxManpower > 0 && manpower >= sideMaxManpower * 0.15) return true;
	return false;
}

function resolveDocAndOptions(documentRefOrOptions, maybeOptions) {
	const isDoc =
		documentRefOrOptions &&
		typeof documentRefOrOptions.getElementById === "function";
	const doc = isDoc
		? documentRefOrOptions
		: documentRefOrOptions?.documentRef ||
			(typeof document !== "undefined" ? document : null);
	const opts = isDoc ? maybeOptions || {} : documentRefOrOptions || {};
	return { doc, opts };
}

function syncExternalFilterButton(doc, state, onToggle) {
	const externalFilterBtn = doc.getElementById("war-desk-filter-btn");
	if (!externalFilterBtn) return false;
	if (!boundButtons.has(externalFilterBtn)) {
		boundButtons.add(externalFilterBtn);
		externalFilterBtn.addEventListener("click", onToggle);
	}
	externalFilterBtn.textContent = state.majorOnly ? "Major" : "All";
	externalFilterBtn.setAttribute?.("aria-pressed", String(state.majorOnly));
	externalFilterBtn.title = state.majorOnly
		? "Showing major belligerents (click for all)"
		: "Showing all belligerents (click for major)";
	externalFilterBtn.classList?.toggle("is-active", state.majorOnly);
	return true;
}

/**
 * Configure optional callbacks (e.g. `onPanToCountry(countryId)`) for the War Overview.
 * @param {WarOverviewCallbacks} callbacks
 * @param {Document} [documentRef]
 */
export function setWarOverviewCallbacks(callbacks, documentRef = document) {
	if (!documentRef) return;
	pendingCallbacksByDoc.set(documentRef, {
		onPanToCountry: callbacks?.onPanToCountry || null,
	});
	const target = documentRef.getElementById("war-desk-overview-metrics");
	if (target) {
		const state = getOrCreateState(target, documentRef);
		state.onPanToCountry = callbacks?.onPanToCountry || null;
	}
}

/**
 * Clear persistent ledger UI state (open drawers, collapsed sides, filter, handles).
 * @param {Document} [documentRef]
 */
export function resetWarOverviewState(documentRef = document) {
	if (!documentRef) return;
	const target = documentRef.getElementById("war-desk-overview-metrics");
	if (!target) return;
	const state = ledgerStateByTarget.get(target);
	if (!state) return;
	for (const handle of state.rowHandles.values()) {
		removeFromParent(target, handle.el);
	}
	state.rowHandles.clear();
	state.openDrawers.clear();
	state.collapsedSides.clear();
	state.majorOnly = false;
	state.lastOrder = [];
	state.lastInput = [];
	if (state.summaryHandle?.el && state.summaryHandle.isExternal) {
		state.summaryHandle.el.hidden = true;
	}
}

/**
 * Bind collapse and optional filter controls on the War Desk panel.
 * @param {Document | { documentRef?: Document, onPanToCountry?: (countryId: number) => void }} [documentRefOrOptions]
 * @param {{ onPanToCountry?: (countryId: number) => void }} [maybeOptions]
 */
export function initWarOverview(
	documentRefOrOptions = document,
	maybeOptions = {},
) {
	const { doc, opts } = resolveDocAndOptions(
		documentRefOrOptions,
		maybeOptions,
	);
	if (!doc) return;

	if (opts?.onPanToCountry) {
		setWarOverviewCallbacks({ onPanToCountry: opts.onPanToCountry }, doc);
	}

	const button = doc.getElementById("war-desk-toggle-btn");
	const body = doc.getElementById("war-desk-body");
	if (button && body) {
		const syncToggleUi = () => {
			const collapsed = Boolean(body.hidden);
			doc.getElementById("war-desk")?.classList?.toggle("collapsed", collapsed);
			const label = collapsed ? "Expand War Desk" : "Collapse War Desk";
			button.title = label;
			button.setAttribute("aria-label", label);
			button.textContent = collapsed ? "+" : "−";
			button.setAttribute("aria-expanded", String(!collapsed));
		};
		syncToggleUi();
		if (!boundButtons.has(button)) {
			boundButtons.add(button);
			button.addEventListener("click", () => {
				body.hidden = !body.hidden;
				syncToggleUi();
			});
		}
	}

	const target = doc.getElementById("war-desk-overview-metrics");
	if (target) {
		const state = getOrCreateState(target, doc);
		syncExternalFilterButton(doc, state, () => {
			state.majorOnly = !state.majorOnly;
			renderWarOverview(state.lastInput, doc, state.lastOptions);
		});
	}
}

function createSummaryHandle(doc, existingEl, state, onToggleFilter) {
	const isExternal = Boolean(existingEl);
	const el = existingEl || createEl(doc, "div", "war-desk-summary");
	if (isExternal && el.children?.length) {
		// Clear only on initial hydration of an empty/placeholder external container.
		if (typeof el.replaceChildren === "function") el.replaceChildren();
		else if (Array.isArray(el.children)) el.children.length = 0;
	}

	const top = createEl(doc, "div", "war-desk-summary-top");
	const titleEl = createEl(
		doc,
		"span",
		"war-desk-summary-title",
		"War Overview",
	);
	const metaEl = createEl(doc, "div", "war-desk-summary-meta");
	const durationEl = createEl(doc, "span", "war-desk-duration", "");
	const filterBtn = createEl(doc, "button", "war-desk-filter-btn", "All");
	filterBtn.type = "button";
	filterBtn.addEventListener("click", onToggleFilter);

	metaEl.append(durationEl, filterBtn);
	top.append(titleEl, metaEl);

	const balanceWrap = createEl(doc, "div", "war-desk-balance");
	const balanceLabels = createEl(doc, "div", "war-desk-balance-labels");
	const leftLabelEl = createEl(doc, "small", "war-desk-balance-label--a", "");
	const rightLabelEl = createEl(doc, "small", "war-desk-balance-label--b", "");
	balanceLabels.append(leftLabelEl, rightLabelEl);

	const trackEl = createEl(doc, "div", "war-desk-balance-track");
	const fillAEl = createEl(
		doc,
		"span",
		"war-desk-balance-fill war-desk-balance-fill--a",
	);
	const fillBEl = createEl(
		doc,
		"span",
		"war-desk-balance-fill war-desk-balance-fill--b",
	);
	trackEl.append(fillAEl, fillBEl);
	balanceWrap.append(balanceLabels, trackEl);

	el.append(top, balanceWrap);
	return {
		kind: "summary",
		isExternal,
		el,
		titleEl,
		durationEl,
		filterBtn,
		leftLabelEl,
		rightLabelEl,
		fillAEl,
		fillBEl,
		cache: {},
		state,
	};
}

function patchSummaryHandle(handle, summary, state, hasExternalFilter) {
	const { cache } = handle;
	setProp(handle.el, "hidden", false, cache, "hidden");
	setText(handle.titleEl, summary.title || "Active Conflict", cache, "title");
	setText(handle.durationEl, summary.durationText || "", cache, "duration");
	setProp(
		handle.durationEl,
		"hidden",
		!summary.durationText,
		cache,
		"durationHidden",
	);

	setProp(handle.filterBtn, "hidden", hasExternalFilter, cache, "filterHidden");
	if (!hasExternalFilter) {
		setText(
			handle.filterBtn,
			state.majorOnly ? "Major" : "All",
			cache,
			"filterText",
		);
		setAttr(
			handle.filterBtn,
			"aria-pressed",
			String(state.majorOnly),
			cache,
			"filterPressed",
		);
		setProp(
			handle.filterBtn,
			"title",
			state.majorOnly
				? "Showing major belligerents (click for all)"
				: "Showing all belligerents (click for major)",
			cache,
			"filterTitle",
		);
		toggleClass(
			handle.filterBtn,
			"is-active",
			state.majorOnly,
			cache,
			"filterActive",
		);
	}

	const pctA = Math.max(0, Math.min(100, summary.pctA));
	const pctB = Math.max(0, Math.min(100, 100 - pctA));
	setWidth(handle.fillAEl, pctA, cache, "widthA");
	setWidth(handle.fillBEl, pctB, cache, "widthB");
	if (summary.colorA && cache.colorA !== summary.colorA) {
		cache.colorA = summary.colorA;
		if (handle.fillAEl.style)
			handle.fillAEl.style.backgroundColor = summary.colorA;
	}
	if (summary.colorB && cache.colorB !== summary.colorB) {
		cache.colorB = summary.colorB;
		if (handle.fillBEl.style)
			handle.fillBEl.style.backgroundColor = summary.colorB;
	}
	setText(handle.leftLabelEl, summary.leftText, cache, "leftText");
	setText(handle.rightLabelEl, summary.rightText, cache, "rightText");
}

function createSideHandle(doc, sideKey, onToggleSide) {
	const el = createEl(doc, "div", "war-desk-side-header war-desk-metric");
	setAttr(el, "data-key", `side:${sideKey}`, {}, "dk");

	const toggleBtn = createEl(doc, "button", "war-desk-side-toggle");
	toggleBtn.type = "button";
	toggleBtn.addEventListener("click", () => onToggleSide(sideKey));

	const chevronEl = createEl(doc, "span", "war-desk-side-chevron", "▾");
	const nameEl = createEl(doc, "span", "war-desk-side-name", "");
	const statsEl = createEl(doc, "span", "war-desk-side-stats");
	const menEl = createEl(doc, "span", "war-desk-side-men", "");
	const lossesEl = createEl(doc, "span", "war-desk-side-losses", "");
	const heldEl = createEl(doc, "span", "war-desk-side-held", "");
	statsEl.append(menEl, lossesEl, heldEl);

	toggleBtn.append(chevronEl, nameEl, statsEl);
	el.append(toggleBtn);

	return {
		kind: "side",
		sideKey,
		el,
		toggleBtn,
		chevronEl,
		nameEl,
		menEl,
		lossesEl,
		heldEl,
		cache: {},
	};
}

function patchSideHandle(handle, side, isCollapsed, hasChildren) {
	const { cache } = handle;
	setAccent(handle.el, side.color, cache, "accent");
	toggleClass(handle.el, "is-collapsed", isCollapsed, cache, "collapsed");
	setAttr(
		handle.toggleBtn,
		"aria-expanded",
		String(!isCollapsed),
		cache,
		"expanded",
	);
	setProp(handle.chevronEl, "hidden", !hasChildren, cache, "chevronHidden");
	setText(handle.chevronEl, isCollapsed ? "▸" : "▾", cache, "chevron");
	setText(handle.nameEl, side.label || side.name || "", cache, "name");
	setText(handle.menEl, formatCompactNumber(side.value), cache, "men");
	setText(
		handle.lossesEl,
		formatCompactNumber(side.secondaryValue),
		cache,
		"losses",
	);
	const heldPct = parseHeldPct(side);
	setText(
		handle.heldEl,
		heldPct != null ? `${heldPct.toFixed(1)}%` : "—",
		cache,
		"held",
	);
}

function createGaugeHandle(doc, className, labelText) {
	const el = createEl(doc, "div", `war-desk-gauge ${className}`);
	const labelEl = createEl(doc, "small", "", labelText);
	const trackEl = createEl(doc, "i", "war-desk-gauge-track");
	const fillEl = createEl(doc, "b", "war-desk-gauge-fill");
	trackEl.append(fillEl);
	const valueEl = createEl(doc, "strong", "", "0%");
	el.append(labelEl, trackEl, valueEl);
	return { el, fillEl, valueEl, cache: {} };
}

function patchGauge(gauge, raw, warn, danger, allowOvercap = false) {
	const finite = Number.isFinite(raw);
	setProp(gauge.el, "hidden", !finite, gauge.cache, "hidden");
	if (!finite) return;
	const value = Math.max(0, Math.round(raw));
	const overcap = allowOvercap && value > 100;
	setWidth(gauge.fillEl, Math.min(100, value), gauge.cache, "width");
	setText(gauge.valueEl, `${value}%`, gauge.cache, "valueText");
	toggleClass(
		gauge.el,
		"is-danger",
		!overcap && value < danger,
		gauge.cache,
		"danger",
	);
	toggleClass(
		gauge.el,
		"is-warn",
		!overcap && value >= danger && value < warn,
		gauge.cache,
		"warn",
	);
	if (allowOvercap) {
		toggleClass(gauge.el, "is-overcap", overcap, gauge.cache, "overcap");
		const tip = overcap
			? `+${Math.round(raw - 100)}% from captured cities`
			: "";
		setProp(gauge.el, "title", tip, gauge.cache, "title");
		setProp(gauge.valueEl, "title", tip, gauge.cache, "valTitle");
	}
}

function createCountryHandle(doc, countryKey, onToggleDrawer, onPan) {
	const el = createEl(
		doc,
		"div",
		"war-desk-country war-desk-metric war-desk-metric--country",
	);
	setAttr(el, "data-key", `country:${countryKey}`, {}, "dk");

	const rowBtn = createEl(doc, "button", "war-desk-row");
	rowBtn.type = "button";
	rowBtn.addEventListener("click", () => onToggleDrawer(countryKey));

	const flagSlot = createEl(doc, "span", "war-desk-row-flag");
	const flagImg = createEl(doc, "img", "war-desk-flag");
	flagImg.alt = "";
	flagImg.loading = "lazy";
	const flagPip = createEl(doc, "span", "war-desk-flag-pip");
	flagSlot.append(flagImg, flagPip);

	const nameEl = createEl(doc, "span", "war-desk-row-name", "");
	const menEl = createEl(doc, "span", "war-desk-row-men", "");
	const lossesEl = createEl(doc, "span", "war-desk-row-losses", "");
	const heldEl = createEl(doc, "span", "war-desk-row-held", "");
	const chevronEl = createEl(doc, "span", "war-desk-row-chevron", "▸");
	rowBtn.append(flagSlot, nameEl, menEl, lossesEl, heldEl, chevronEl);

	const barEl = createEl(doc, "div", "war-desk-row-bar");
	const barFillEl = createEl(doc, "span", "war-desk-row-bar-fill");
	barEl.append(barFillEl);

	const drawerEl = createEl(doc, "div", "war-desk-drawer");
	const econEl = createEl(doc, "div", "war-desk-econ");
	const doctrineEl = createEl(doc, "em", "war-desk-doctrine", "");
	const industryGauge = createGaugeHandle(
		doc,
		"war-desk-gauge--industry",
		"Industry",
	);
	const fuelGauge = createGaugeHandle(doc, "war-desk-gauge--fuel", "Fuel");
	const supportGauge = createGaugeHandle(
		doc,
		"war-desk-gauge--support",
		"War Support",
	);
	econEl.append(doctrineEl, industryGauge.el, fuelGauge.el, supportGauge.el);

	const panBtn = createEl(doc, "button", "war-desk-pan-btn", "Pan to Capital");
	panBtn.type = "button";
	const handle = {
		kind: "country",
		countryKey,
		countryId: null,
		el,
		rowBtn,
		flagImg,
		flagPip,
		nameEl,
		menEl,
		lossesEl,
		heldEl,
		chevronEl,
		barFillEl,
		drawerEl,
		econEl,
		doctrineEl,
		industryGauge,
		fuelGauge,
		supportGauge,
		panBtn,
		cache: {},
	};

	panBtn.addEventListener("click", (event) => {
		event?.stopPropagation?.();
		if (handle.countryId != null) onPan(handle.countryId);
	});

	drawerEl.append(econEl, panBtn);
	el.append(rowBtn, barEl, drawerEl);
	return handle;
}

function patchCountryHandle(
	handle,
	country,
	isSideCollapsed,
	isDrawerOpen,
	hasPanCallback,
) {
	const { cache } = handle;
	const numericId = Number.isFinite(country.id)
		? country.id
		: Number.isFinite(country.countryId)
			? country.countryId
			: null;
	handle.countryId = numericId;

	setProp(handle.el, "hidden", isSideCollapsed, cache, "sideCollapsed");
	setAccent(handle.el, country.color, cache, "accent");

	const capitulated = isCapitulatedRow(country);
	toggleClass(handle.el, "is-capitulated", capitulated, cache, "capitulated");
	toggleClass(handle.el, "is-drawer-open", isDrawerOpen, cache, "drawerOpen");

	setAttr(
		handle.rowBtn,
		"aria-expanded",
		String(isDrawerOpen),
		cache,
		"rowExpanded",
	);

	const flagUrl = resolveFlagUrl(country);
	setProp(handle.flagImg, "hidden", !flagUrl, cache, "noFlag");
	setProp(handle.flagPip, "hidden", Boolean(flagUrl), cache, "hasFlag");
	if (flagUrl && cache.flagUrl !== flagUrl) {
		cache.flagUrl = flagUrl;
		handle.flagImg.src = flagUrl;
	}
	if (!flagUrl && country.color && cache.pipColor !== country.color) {
		cache.pipColor = country.color;
		if (handle.flagPip.style) {
			handle.flagPip.style.backgroundColor = country.color;
		}
	}

	const displayName = country.name || country.label || "";
	setText(handle.nameEl, displayName, cache, "name");
	setText(handle.menEl, formatCompactNumber(country.value), cache, "men");
	setText(
		handle.lossesEl,
		formatCompactNumber(country.secondaryValue),
		cache,
		"losses",
	);

	const heldPct = parseHeldPct(country);
	setText(
		handle.heldEl,
		heldPct != null ? `${heldPct.toFixed(1)}%` : "—",
		cache,
		"held",
	);
	setText(handle.chevronEl, isDrawerOpen ? "▾" : "▸", cache, "chevron");

	const economy = country.economy || {
		doctrine: country.doctrine,
		industry: country.industryPct ?? country.industry,
		fuel: country.fuelPct ?? country.fuel,
		warSupport: country.warSupport,
	};
	const industryRaw = economy?.industry;
	const fuelRaw = economy?.fuel;
	const supportRaw = economy?.warSupport;
	const doctrine = economy?.doctrine || "";

	const barPct = Number.isFinite(supportRaw)
		? supportRaw
		: heldPct != null
			? heldPct
			: 100;
	setWidth(handle.barFillEl, Math.min(100, barPct), cache, "barWidth");
	toggleClass(handle.barFillEl, "is-danger", barPct < 25, cache, "barDanger");
	toggleClass(
		handle.barFillEl,
		"is-warn",
		barPct >= 25 && barPct < 50,
		cache,
		"barWarn",
	);

	const overcap = Number.isFinite(industryRaw) && Math.round(industryRaw) > 100;
	toggleClass(handle.el, "is-overcap", overcap, cache, "overcap");

	setProp(handle.drawerEl, "hidden", !isDrawerOpen, cache, "drawerHidden");

	const hasAnyEcon =
		Boolean(doctrine) ||
		Number.isFinite(industryRaw) ||
		Number.isFinite(fuelRaw) ||
		Number.isFinite(supportRaw);
	setProp(handle.econEl, "hidden", !hasAnyEcon, cache, "econHidden");
	setProp(handle.doctrineEl, "hidden", !doctrine, cache, "docHidden");
	if (doctrine) setText(handle.doctrineEl, doctrine, cache, "doctrine");

	patchGauge(handle.industryGauge, industryRaw, 60, 30, true);
	patchGauge(handle.fuelGauge, fuelRaw, 35, 15, false);
	patchGauge(handle.supportGauge, supportRaw, 50, 25, false);

	const canPan = numericId != null && hasPanCallback;
	setProp(handle.panBtn, "hidden", !canPan, cache, "panHidden");
}

function buildSummaryData(sideGroups, explicitSummary, opts) {
	const sideA = sideGroups[0]?.side || null;
	const sideB = sideGroups[1]?.side || null;
	const valA = Math.max(0, Number(sideA?.value) || 0);
	const valB = Math.max(0, Number(sideB?.value) || 0);
	const total = valA + valB;
	const pctA = Number.isFinite(explicitSummary?.balancePct)
		? explicitSummary.balancePct
		: total > 0
			? Math.round((valA / total) * 100)
			: 50;

	const durationText =
		explicitSummary?.durationText ||
		explicitSummary?.duration ||
		opts?.durationText ||
		opts?.duration ||
		(Number.isFinite(explicitSummary?.durationDays)
			? formatDuration(explicitSummary.durationDays)
			: Number.isFinite(opts?.durationDays)
				? formatDuration(opts.durationDays)
				: "");

	return {
		title: explicitSummary?.title || opts?.title || "Active Conflict",
		durationText,
		pctA,
		colorA: sideA?.color || "#d24b4b",
		colorB: sideB?.color || "#4b8bd2",
		leftText: sideA
			? `${sideA.shortName || sideA.label || "Side A"} ${pctA}%`
			: "",
		rightText: sideB
			? `${100 - pctA}% ${sideB.shortName || sideB.label || "Side B"}`
			: "",
	};
}

/**
 * Incrementally patch the War Overview ledger DOM in place.
 * Preserves scroll position, hover state, CSS bar transitions, and open drawers.
 *
 * @param {any[] | { rows?: any[], summary?: any, title?: string, durationText?: string, onPanToCountry?: (countryId: number) => void }} inputRows
 * @param {Document | { documentRef?: Document, title?: string, durationText?: string, onPanToCountry?: (countryId: number) => void }} [documentRefOrOptions]
 * @param {{ title?: string, durationText?: string, onPanToCountry?: (countryId: number) => void }} [maybeOptions]
 */
export function renderWarOverview(
	inputRows,
	documentRefOrOptions = document,
	maybeOptions = {},
) {
	const { doc, opts } = resolveDocAndOptions(
		documentRefOrOptions,
		maybeOptions,
	);
	if (!doc) return;
	const target = doc.getElementById("war-desk-overview-metrics");
	if (!target) return;

	const state = getOrCreateState(target, doc);
	const body = doc.getElementById("war-desk-body");
	const prevScrollTop =
		body && typeof body.scrollTop === "number" ? body.scrollTop : null;

	const rawRows = Array.isArray(inputRows)
		? inputRows
		: Array.isArray(inputRows?.rows)
			? inputRows.rows
			: [];
	const inlineSummary =
		(!Array.isArray(inputRows) && inputRows?.summary) ||
		rawRows.find((r) => r?.kind === "summary") ||
		null;
	const mergedOpts = !Array.isArray(inputRows)
		? { ...inputRows, ...opts }
		: opts;

	if (typeof mergedOpts?.onPanToCountry === "function") {
		state.onPanToCountry = mergedOpts.onPanToCountry;
	}

	state.lastInput = inputRows;
	state.lastOptions = opts;

	const reRender = () => {
		renderWarOverview(state.lastInput, doc, state.lastOptions);
	};

	const hasExternalFilter = syncExternalFilterButton(doc, state, () => {
		state.majorOnly = !state.majorOnly;
		reRender();
	});

	/** @type {Array<{ key: string, side: any, countries: any[] }>} */
	const sideGroups = [];
	let currentGroup = null;
	let fallbackSideIdx = 0;

	for (const row of rawRows) {
		if (!row || row.kind === "summary") continue;
		if (row.kind === "side") {
			const sideKey =
				row.id != null
					? String(row.id)
					: row.sideIdx != null
						? String(row.sideIdx)
						: String(fallbackSideIdx);
			fallbackSideIdx++;
			currentGroup = { key: sideKey, side: row, countries: [] };
			sideGroups.push(currentGroup);
		} else if (row.kind === "country") {
			if (!currentGroup) {
				const sideKey =
					row.sideIdx != null ? String(row.sideIdx) : String(fallbackSideIdx++);
				currentGroup = {
					key: sideKey,
					side: {
						kind: "side",
						label: `Side ${Number(sideKey) + 1}`,
						value: 0,
						secondaryValue: 0,
					},
					countries: [],
				};
				sideGroups.push(currentGroup);
			}
			currentGroup.countries.push(row);
		}
	}

	if (sideGroups.length === 0) {
		for (const handle of state.rowHandles.values()) {
			removeFromParent(target, handle.el);
		}
		state.rowHandles.clear();
		state.lastOrder = [];
		const extSummary = doc.getElementById("war-desk-summary");
		if (extSummary && state.summaryHandle?.isExternal) {
			extSummary.hidden = true;
		}
		return;
	}

	const externalSummaryEl = doc.getElementById("war-desk-summary");
	const useExternalSummary = Boolean(
		externalSummaryEl && externalSummaryEl !== target,
	);
	const summaryData = buildSummaryData(sideGroups, inlineSummary, mergedOpts);

	const desiredKeys = new Set();
	const desiredEntries = [];

	if (useExternalSummary) {
		if (!state.summaryHandle || state.summaryHandle.el !== externalSummaryEl) {
			state.summaryHandle = createSummaryHandle(
				doc,
				externalSummaryEl,
				state,
				() => {
					state.majorOnly = !state.majorOnly;
					reRender();
				},
			);
		}
		patchSummaryHandle(
			state.summaryHandle,
			summaryData,
			state,
			hasExternalFilter,
		);
	} else {
		const summaryKey = "summary";
		desiredKeys.add(summaryKey);
		desiredEntries.push({
			key: summaryKey,
			type: "summary",
			data: summaryData,
		});
	}

	const onToggleSide = (sideKey) => {
		if (state.collapsedSides.has(sideKey)) state.collapsedSides.delete(sideKey);
		else state.collapsedSides.add(sideKey);
		reRender();
	};

	const onToggleDrawer = (countryKey) => {
		if (state.openDrawers.has(countryKey)) state.openDrawers.delete(countryKey);
		else state.openDrawers.add(countryKey);
		reRender();
	};

	const onPan = (countryId) => {
		state.onPanToCountry?.(countryId);
	};

	for (const group of sideGroups) {
		const sideRowKey = `side:${group.key}`;
		const isSideCollapsed = state.collapsedSides.has(group.key);

		const sideTotalManpower = group.countries.reduce(
			(sum, c) => sum + Math.max(0, Number(c.value) || 0),
			0,
		);
		const sideMaxManpower = group.countries.reduce(
			(max, c) => Math.max(max, Math.max(0, Number(c.value) || 0)),
			0,
		);

		const sortedCountries = group.countries
			.map((country, idx) => ({
				country,
				idx,
				capitulated: isCapitulatedRow(country),
			}))
			.sort((a, b) => {
				if (a.capitulated !== b.capitulated) return a.capitulated ? 1 : -1;
				const scoreA = a.country.controlledCells ?? a.country.value ?? 0;
				const scoreB = b.country.controlledCells ?? b.country.value ?? 0;
				if (scoreB !== scoreA) return scoreB - scoreA;
				return a.idx - b.idx;
			})
			.map((entry) => entry.country)
			.filter(
				(country) =>
					!state.majorOnly ||
					isMajorCountry(
						country,
						sideTotalManpower,
						sideMaxManpower,
						group.countries.length,
					),
			);

		desiredKeys.add(sideRowKey);
		desiredEntries.push({
			key: sideRowKey,
			type: "side",
			sideKey: group.key,
			data: group.side,
			isSideCollapsed,
			hasChildren: sortedCountries.length > 0,
		});

		for (let i = 0; i < sortedCountries.length; i++) {
			const country = sortedCountries[i];
			const countryKey =
				country.id != null
					? String(country.id)
					: country.countryId != null
						? String(country.countryId)
						: `${group.key}:${country.label || country.name || i}`;
			const rowKey = `country:${countryKey}`;
			desiredKeys.add(rowKey);
			desiredEntries.push({
				key: rowKey,
				type: "country",
				countryKey,
				data: country,
				isSideCollapsed,
				isDrawerOpen: state.openDrawers.has(countryKey),
			});
		}
	}

	// Remove handles no longer present
	for (const [key, handle] of state.rowHandles.entries()) {
		if (!desiredKeys.has(key)) {
			removeFromParent(target, handle.el);
			state.rowHandles.delete(key);
		}
	}

	const desiredElements = [];
	const desiredOrder = [];
	const hasPanCallback = typeof state.onPanToCountry === "function";

	for (const entry of desiredEntries) {
		let handle = state.rowHandles.get(entry.key);
		if (entry.type === "summary") {
			if (!handle) {
				handle = createSummaryHandle(doc, null, state, () => {
					state.majorOnly = !state.majorOnly;
					reRender();
				});
				state.rowHandles.set(entry.key, handle);
			}
			patchSummaryHandle(handle, entry.data, state, hasExternalFilter);
		} else if (entry.type === "side") {
			if (!handle) {
				handle = createSideHandle(doc, entry.sideKey, onToggleSide);
				state.rowHandles.set(entry.key, handle);
			}
			patchSideHandle(
				handle,
				entry.data,
				entry.isSideCollapsed,
				entry.hasChildren,
			);
		} else {
			if (!handle) {
				handle = createCountryHandle(
					doc,
					entry.countryKey,
					onToggleDrawer,
					onPan,
				);
				state.rowHandles.set(entry.key, handle);
			}
			patchCountryHandle(
				handle,
				entry.data,
				entry.isSideCollapsed,
				entry.isDrawerOpen,
				hasPanCallback,
			);
		}
		desiredElements.push(handle.el);
		desiredOrder.push(entry.key);
	}

	const orderChanged =
		desiredOrder.length !== state.lastOrder.length ||
		desiredOrder.some((key, idx) => state.lastOrder[idx] !== key) ||
		target.children?.length !== desiredElements.length;

	if (orderChanged) {
		syncOrder(target, desiredElements);
		state.lastOrder = desiredOrder;
	}

	if (
		body &&
		prevScrollTop !== null &&
		typeof body.scrollTop === "number" &&
		body.scrollTop !== prevScrollTop
	) {
		body.scrollTop = prevScrollTop;
	}
}
