import { formatEditorialDate } from "./format.js";

/**
 * Front-page newspaper headlines and telegraph wire items for the war observatory.
 * Major stories get a painted front page; minor ones scroll in as telegraph wires.
 */

export const NEWS_IMAGES = Object.freeze({
	"war-declared": "assets/ui/news/war-declared.webp",
	"capital-fallen": "assets/ui/news/capital-fallen.webp",
	encirclement: "assets/ui/news/encirclement.webp",
	capitulation: "assets/ui/news/capitulation.webp",
	"peace-treaty": "assets/ui/news/peace-treaty.webp",
	"peace-conference": "assets/ui/news/peace-conference.webp",
	intervention: "assets/ui/news/intervention.webp",
	"lend-lease": "assets/ui/news/lend-lease.webp",
});

const DISMISS_LABELS = Object.freeze({
	"war-declared": "So it begins.",
	"capital-fallen": "To the front.",
	encirclement: "To the front.",
	capitulation: "Noted.",
	peace: "Sign the accord.",
	"peace-treaty": "Sign the accord.",
	"peace-conference": "Sign the accord.",
	intervention: "To the front.",
	"lend-lease": "Noted.",
});

const EDITION_LABELS = Object.freeze({
	"war-declared": "SPECIAL EDITION // OUTBREAK OF WAR",
	"capital-fallen": "EXTRA EDITION // CAPITAL DISPATCH",
	encirclement: "FRONT DISPATCH // FIELD REPORT",
	capitulation: "EXTRA EDITION // SURRENDER",
	peace: "EXTRA EDITION // PEACE DISPATCH",
	"peace-treaty": "EXTRA EDITION // PEACE DISPATCH",
	"peace-conference": "EXTRA EDITION // PEACE CONGRESS",
	intervention: "SPECIAL EDITION // DIPLOMATIC CABLE",
	"lend-lease": "WORLD DISPATCH // SUPPLY REPORT",
});

const MAJOR_MS = 9000;
const WIRE_MS = 5500;
const MAX_WIRES = 3;
const HISTORY_LIMIT = 40;

/**
 * @param {Document} documentRef
 * @param {object} options
 * @param {(major: boolean) => void} [options.playTelegraph]
 * @param {() => string} [options.getDateLabel]
 * @param {() => {year: number, month: number, day: number} | null} [options.getDateObj]
 * @param {(item: object) => string} [options.getEditionLabel]
 * @param {() => boolean} [options.shouldPauseOnMajor]
 * @param {() => void} [options.pauseSimulation]
 * @param {(lat: number, lng: number) => void} [options.onPan]
 */
export function createNewspaper(documentRef, options = {}) {
	const stack = documentRef?.getElementById?.("newspaper-stack") || null;
	const majorQueue = [];
	let majorShowing = null;
	let activeMajorTimer = null;
	const pendingDismissTimers = new Set();
	const pendingWireTimers = new Set();
	let issueCounter = 0;
	const history = [];

	let archiveOverlay = null;
	let archiveBody = null;

	const el = (tag, className, text) => {
		const node = documentRef.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	};

	function resolveEditorialDate(item) {
		const raw =
			item?.dateObj ||
			options.getDateObj?.() ||
			item?.dateLabel ||
			options.getDateLabel?.() ||
			"";
		if (!raw) return "";
		return formatEditorialDate(raw) || (typeof raw === "string" ? raw : "");
	}

	function dismiss(node, onGone) {
		if (!node || node.dataset?.leaving === "1") return;
		if (node.dataset) node.dataset.leaving = "1";
		node.classList?.add("is-leaving");
		const timerId = setTimeout(() => {
			pendingDismissTimers.delete(timerId);
			node.remove?.();
			onGone?.();
		}, 320);
		pendingDismissTimers.add(timerId);
	}

	function showNextMajor() {
		if (majorShowing || !majorQueue.length || !stack) return;
		const item = majorQueue.shift();
		const card = el("article", "news-card");

		const masthead = el("header", "news-masthead");
		masthead.append(
			el("span", "news-masthead-title", "The War Observer"),
			el("time", "news-masthead-date", item.dateLabel || ""),
		);
		card.append(masthead);

		const editionBar = el("div", "news-edition-bar");
		const editionText =
			item.edition ||
			options.getEditionLabel?.(item) ||
			EDITION_LABELS[item.kind] ||
			"WORLD DISPATCH // LATE EDITION";
		editionBar.append(
			el("span", "news-edition-label", editionText),
			el(
				"span",
				"news-edition-issue",
				`NO. ${String(item.issueNumber || 1).padStart(3, "0")}`,
			),
		);
		card.append(editionBar);

		const src = item.image ? NEWS_IMAGES[item.image] : null;
		if (src) {
			const img = el("img", "news-photo");
			img.alt = "";
			img.decoding = "async";
			img.src = src;
			img.addEventListener?.("error", () => img.remove?.(), { once: true });
			card.append(img);
		}

		card.append(el("h2", "news-headline", item.headline));
		if (item.subhead) card.append(el("p", "news-subhead", item.subhead));

		const finish = () => {
			if (majorShowing !== card) return;
			majorShowing = null;
			activeMajorTimer = null;
			showNextMajor();
		};
		const handleDismiss = () => {
			if (activeMajorTimer !== null) {
				clearTimeout(activeMajorTimer);
				activeMajorTimer = null;
			}
			dismiss(card, finish);
		};

		const close = el("button", "news-close hud-close-btn", "\u00d7");
		close.type = "button";
		close.title = "Dismiss";
		close.setAttribute?.("aria-label", "Dismiss");
		close.addEventListener?.("click", handleDismiss);
		card.append(close);

		const actions = el("div", "news-actions");
		const dismissLabel =
			item.dismissLabel || DISMISS_LABELS[item.kind] || "Noted.";
		const dismissBtn = el("button", "news-dismiss-btn", dismissLabel);
		dismissBtn.type = "button";
		dismissBtn.addEventListener?.("click", handleDismiss);
		actions.append(dismissBtn);
		card.append(actions);

		const expand = el("button", "news-expand", "↗");
		expand.type = "button";
		expand.setAttribute?.("aria-label", "Read full dispatch");
		expand.addEventListener?.("click", () => {
			card.classList.add("expanded");
			if (activeMajorTimer !== null) clearTimeout(activeMajorTimer);
			activeMajorTimer = null;
			dismissBtn.focus();
		});
		card.append(expand);

		majorShowing = card;
		stack.prepend(card);

		if (!options.shouldPauseOnMajor?.()) {
			activeMajorTimer = setTimeout(() => dismiss(card, finish), MAJOR_MS);
		}
	}

	function showWire(item) {
		if (!stack) return;
		const wire = el("div", "news-wire");
		const hasCoords = Number.isFinite(item?.lat) && Number.isFinite(item?.lng);
		wire.setAttribute?.(
			"title",
			hasCoords ? "Click to jump to border (dismisses)" : "Click to dismiss",
		);
		wire.append(
			el("b", "news-wire-tag", "Telegraph"),
			el("span", "news-wire-text", item.headline),
		);
		wire.addEventListener?.("click", () => {
			if (hasCoords) options.onPan?.(item.lat, item.lng);
			dismiss(wire);
		});
		stack.append(wire);
		const allWires = Array.from(stack.querySelectorAll?.(".news-wire") || []);
		const liveWires = allWires.filter(
			(w) => !w.classList?.contains?.("is-leaving"),
		);
		while (liveWires.length > MAX_WIRES) {
			const oldest = liveWires.shift();
			if (oldest) dismiss(oldest);
		}
		const wireTimer = setTimeout(() => {
			pendingWireTimers.delete(wireTimer);
			dismiss(wire);
		}, WIRE_MS);
		pendingWireTimers.add(wireTimer);
	}

	function ensureArchiveDom() {
		if (archiveOverlay) return true;
		if (!documentRef?.createElement) return false;
		const existing = documentRef.getElementById?.("news-archive-overlay");
		if (existing) {
			archiveOverlay = existing;
			archiveBody =
				existing.querySelector?.(".news-archive-body") ||
				documentRef.getElementById?.("news-archive-body") ||
				null;
			const closeExisting = existing.querySelector?.(".news-archive-close");
			closeExisting?.addEventListener?.("click", closeArchive);
			return Boolean(archiveBody);
		}
		if (!documentRef.body?.append) return false;

		archiveOverlay = el("div", "news-archive-overlay");
		archiveOverlay.id = "news-archive-overlay";
		archiveOverlay.setAttribute?.("role", "dialog");
		archiveOverlay.setAttribute?.("aria-label", "Dispatch archive");

		const panel = el("section", "news-archive-panel pdx-ornate-panel");
		const head = el("header", "news-archive-head");
		head.append(
			el("h2", "news-archive-title", "The War Observer — Dispatch Archive"),
		);
		const closeBtn = el("button", "news-archive-close hud-close-btn", "\u00d7");
		closeBtn.type = "button";
		closeBtn.title = "Close (Esc)";
		closeBtn.setAttribute?.("aria-label", "Close archive");
		closeBtn.addEventListener?.("click", closeArchive);
		head.append(closeBtn);

		archiveBody = el("div", "news-archive-body");
		panel.append(head, archiveBody);
		archiveOverlay.append(panel);
		archiveOverlay.addEventListener?.("click", (e) => {
			if (e.target === archiveOverlay) closeArchive();
		});
		documentRef.addEventListener?.("keydown", (e) => {
			if (
				e.key === "Escape" &&
				archiveOverlay?.classList?.contains("is-open")
			) {
				closeArchive();
			}
		});
		documentRef.body.append(archiveOverlay);
		return true;
	}

	function renderArchive() {
		if (!archiveBody) return;
		archiveBody.replaceChildren?.();
		if (!history.length) {
			archiveBody.append?.(
				el(
					"p",
					"news-archive-empty",
					"No dispatches recorded yet. Front-page editions and telegraph wires appear here during a war.",
				),
			);
			return;
		}
		const list = el("ol", "news-archive-list");
		for (const item of history) {
			const row = el(
				"li",
				`news-archive-entry${item.major ? " is-major" : ""}`,
			);
			const meta = el("div", "news-archive-meta");
			meta.append(
				el("span", "news-archive-tag", item.major ? "FRONT PAGE" : "TELEGRAPH"),
				el("time", "news-archive-date", item.dateLabel || ""),
			);
			row.append(meta);
			row.append(el("h3", "news-archive-headline", item.headline));
			if (item.subhead) {
				row.append(el("p", "news-archive-subhead", item.subhead));
			}
			list.append(row);
		}
		archiveBody.append?.(list);
	}

	function openArchive() {
		if (!ensureArchiveDom()) return;
		renderArchive();
		archiveOverlay?.classList?.add("is-open");
	}

	function closeArchive() {
		archiveOverlay?.classList?.remove("is-open");
	}

	function toggleArchive() {
		if (archiveOverlay?.classList?.contains("is-open")) {
			closeArchive();
		} else {
			openArchive();
		}
	}

	const archiveTrigger = documentRef?.getElementById?.("news-archive-btn");
	archiveTrigger?.addEventListener?.("click", toggleArchive);

	/**
	 * @param {{headline: string, subhead?: string, image?: string, major?: boolean, kind?: string, edition?: string, dismissLabel?: string, dateObj?: {year: number, month: number, day: number}, dateLabel?: string, lat?: number, lng?: number}} item
	 */
	function publish(item) {
		if (!item?.headline) return;
		issueCounter += 1;
		const entry = {
			...item,
			issueNumber: issueCounter,
			dateLabel: resolveEditorialDate(item),
			at: Date.now(),
		};
		history.unshift(entry);
		if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT;
		options.playTelegraph?.(Boolean(item.major));
		if (item.major) {
			if (options.shouldPauseOnMajor?.()) options.pauseSimulation?.();
			majorQueue.push(entry);
			if (majorQueue.length > 4) majorQueue.splice(0, majorQueue.length - 4);
			showNextMajor();
		} else {
			showWire(entry);
		}
		if (archiveOverlay?.classList?.contains("is-open")) {
			renderArchive();
		}
	}

	function clear() {
		if (activeMajorTimer !== null) {
			clearTimeout(activeMajorTimer);
			activeMajorTimer = null;
		}
		for (const timerId of pendingDismissTimers) {
			clearTimeout(timerId);
		}
		pendingDismissTimers.clear();
		for (const timerId of pendingWireTimers) {
			clearTimeout(timerId);
		}
		pendingWireTimers.clear();
		majorQueue.length = 0;
		majorShowing = null;
		stack?.replaceChildren?.();
	}

	return {
		publish,
		clear,
		openArchive,
		closeArchive,
		toggleArchive,
		renderArchive,
		get isArchiveOpen() {
			return Boolean(archiveOverlay?.classList?.contains("is-open"));
		},
		get history() {
			return history.slice();
		},
	};
}
