/**
 * Campaign Chronicle overlay: a land-share power chart across the campaign and a
 * timeline of every finished war with its treaty, losses, headlines and timelapse.
 */
import { powerSeries } from "./chronicle.js";
import { showConfirm } from "./dialogs.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * @param {Document} doc
 * @param {object} hooks
 * @param {() => object[]} hooks.getEntries chronicle entries, oldest first
 * @param {(day: number) => string} hooks.formatDay
 * @param {(id: string) => boolean} hooks.hasTimelapse
 * @param {(id: string) => void} hooks.watchTimelapse
 * @param {() => void} hooks.clear
 */
export function createChronicleView(doc, hooks) {
	let root = null;
	let body = null;

	const el = (tag, className, text) => {
		const node = doc.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	};
	const svg = (tag, attrs = {}) => {
		const node = doc.createElementNS(SVG_NS, tag);
		for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
		return node;
	};

	function build() {
		root = el("div", "chronicle-overlay");
		root.setAttribute("role", "dialog");
		root.setAttribute("aria-label", "Campaign chronicle");
		const panel = el("section", "chronicle-panel pdx-ornate-panel");
		const head = el("header", "chronicle-head");
		head.append(el("h2", "chronicle-title", "Campaign Chronicle"));
		const clear = el("button", "mini-btn chronicle-clear", "Clear");
		clear.type = "button";
		clear.title = "Forget the chronicle of this scenario";
		clear.addEventListener("click", async () => {
			const confirmed = await showConfirm(
				"Clear the chronicle for this scenario?",
				{
					title: "Clear Chronicle",
					okLabel: "Clear",
					cancelLabel: "Cancel",
					danger: true,
				},
			);
			if (!confirmed) return;
			hooks.clear();
			render();
		});
		const close = el("button", "chronicle-close hud-close-btn", "×");
		close.type = "button";
		close.title = "Close (Esc)";
		close.addEventListener("click", () => hide());
		head.append(clear, close);
		body = el("div", "chronicle-body");
		panel.append(head, body);
		root.append(panel);
		root.addEventListener("click", (e) => {
			if (e.target === root) hide();
		});
		doc.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && root.classList.contains("is-open")) hide();
		});
		doc.body.append(root);
	}

	function show() {
		if (!root) build();
		render();
		root.classList.add("is-open");
	}

	function hide() {
		root?.classList.remove("is-open");
	}

	function render() {
		const entries = hooks.getEntries();
		body.replaceChildren();
		if (!entries.length) {
			body.append(
				el(
					"p",
					"chronicle-empty",
					"No wars recorded yet. Every finished war appears here with its treaty, losses, headlines and a timelapse replay.",
				),
			);
			return;
		}
		body.append(powerChart(entries));
		const list = el("ol", "chronicle-timeline");
		for (let i = entries.length - 1; i >= 0; i--)
			list.append(warCard(entries[i], i + 1));
		body.append(list);
	}

	// --- Power chart --------------------------------------------------------------

	function powerChart(entries) {
		const { labels, nations } = powerSeries(entries, 6);
		const figure = el("figure", "chronicle-power");
		const caption = el("figcaption", "chronicle-power-caption");
		caption.append(
			el("b", "", "Great powers"),
			el("span", "", " · share of all land after each war"),
		);
		figure.append(caption);
		if (!labels.length) return figure;
		const W = 640;
		const H = 200;
		const padL = 38;
		const padR = 112;
		const padT = 12;
		const padB = 26;
		let max = 0;
		for (const n of nations)
			for (const v of n.values) if (v != null) max = Math.max(max, v);
		const niceMax = Math.max(5, Math.ceil((max * 1.1) / 5) * 5);
		const x = (i) =>
			labels.length === 1
				? padL + (W - padL - padR) / 2
				: padL + (i / (labels.length - 1)) * (W - padL - padR);
		const y = (v) => H - padB - (v / niceMax) * (H - padT - padB);
		const chart = svg("svg", {
			viewBox: `0 0 ${W} ${H}`,
			class: "chronicle-power-svg",
			role: "img",
			"aria-label": `Land share of the ${nations.length} strongest nations over ${labels.length} wars`,
		});
		// Recessive grid: three gridlines with tick labels in text ink
		for (const t of [0, niceMax / 2, niceMax]) {
			chart.append(
				svg("line", {
					x1: padL,
					x2: W - padR,
					y1: y(t),
					y2: y(t),
					class: "cp-grid",
				}),
			);
			const label = svg("text", {
				x: padL - 6,
				y: y(t) + 4,
				class: "cp-tick",
				"text-anchor": "end",
			});
			label.textContent = `${t % 1 ? t.toFixed(1) : t}%`;
			chart.append(label);
		}
		const step = Math.max(1, Math.ceil(labels.length / 8));
		labels.forEach((l, i) => {
			if (i % step && i !== labels.length - 1) return;
			const t = svg("text", {
				x: x(i),
				y: H - 8,
				class: "cp-tick",
				"text-anchor": "middle",
			});
			t.textContent = l.replace("War ", "#");
			chart.append(t);
		});
		// One 2px line per nation in its map colour; ≥8px markers with a surface ring
		const labelYs = [];
		nations.forEach((n, ni) => {
			let d = "";
			n.values.forEach((v, i) => {
				if (v == null) return;
				d += `${d && n.values[i - 1] != null ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
			});
			chart.append(svg("path", { d, class: "cp-line", stroke: n.color }));
			n.values.forEach((v, i) => {
				if (v == null) return;
				chart.append(
					svg("circle", {
						cx: x(i),
						cy: y(v),
						r: 4,
						class: "cp-dot",
						fill: n.color,
					}),
				);
			});
			// Direct end labels for the top four, nudged apart; the legend covers the rest
			let lastIdx = n.values.length - 1;
			while (lastIdx >= 0 && n.values[lastIdx] == null) lastIdx--;
			if (ni < 4 && lastIdx >= 0) {
				let ly = y(n.values[lastIdx]) + 4;
				for (const other of labelYs)
					if (Math.abs(other - ly) < 13) ly = other + 13;
				labelYs.push(ly);
				const t = svg("text", { x: x(lastIdx) + 10, y: ly, class: "cp-label" });
				t.textContent = n.name;
				chart.append(t);
			}
		});
		// Hover: crosshair + tooltip with every nation's share at that war
		const guide = svg("line", {
			y1: padT,
			y2: H - padB,
			class: "cp-guide",
			visibility: "hidden",
		});
		chart.append(guide);
		const hit = svg("rect", {
			x: padL - 12,
			y: 0,
			width: W - padL - padR + 24,
			height: H,
			fill: "transparent",
		});
		chart.append(hit);
		const tooltip = el("div", "chronicle-tooltip");
		tooltip.hidden = true;
		hit.addEventListener("pointermove", (e) => {
			const rect = chart.getBoundingClientRect();
			const sx = ((e.clientX - rect.left) / rect.width) * W;
			let best = 0;
			for (let i = 1; i < labels.length; i++) {
				if (Math.abs(x(i) - sx) < Math.abs(x(best) - sx)) best = i;
			}
			guide.setAttribute("x1", String(x(best)));
			guide.setAttribute("x2", String(x(best)));
			guide.setAttribute("visibility", "visible");
			tooltip.replaceChildren(
				el(
					"b",
					"",
					`${labels[best]} · ${entries.filter((en) => en.power?.length)[best]?.title || ""}`,
				),
			);
			for (const n of nations) {
				const v = n.values[best];
				const row = el("span", "chronicle-tooltip-row");
				const chip = el("i", "chronicle-chip");
				chip.style.background = n.color;
				row.append(
					chip,
					el("span", "", n.name),
					el("b", "", v == null ? "–" : `${v.toFixed(1)}%`),
				);
				tooltip.append(row);
			}
			tooltip.hidden = false;
			const fr = figure.getBoundingClientRect();
			tooltip.style.left = `${Math.min(fr.width - 220, Math.max(0, e.clientX - fr.left + 12))}px`;
			tooltip.style.top = `${Math.max(0, e.clientY - fr.top - 40)}px`;
		});
		hit.addEventListener("pointerleave", () => {
			guide.setAttribute("visibility", "hidden");
			tooltip.hidden = true;
		});
		const legend = el("div", "chronicle-legend");
		for (const n of nations) {
			const item = el("span", "chronicle-legend-item");
			const chip = el("i", "chronicle-chip");
			chip.style.background = n.color;
			item.append(chip, el("span", "", n.name));
			legend.append(item);
		}
		figure.append(chart, legend, tooltip);
		return figure;
	}

	// --- War cards --------------------------------------------------------------

	function warCard(entry, number) {
		const card = el("li", "chronicle-war");
		const head = el("header", "chronicle-war-head");
		head.append(el("span", "chronicle-war-number", `War ${number}`));
		head.append(el("h3", "chronicle-war-title", entry.title));
		const days = entry.durationDays;
		const span = `${hooks.formatDay(entry.startDay)} – ${hooks.formatDay(entry.endDay)} · ${days >= 365 ? `${(days / 365).toFixed(1)} years` : `${days} days`}`;
		head.append(el("span", "chronicle-war-dates", span));
		card.append(head);
		if (entry.outcome)
			card.append(el("p", "chronicle-war-outcome", entry.outcome));

		const table = el("table", "chronicle-sides");
		const thead = el("thead");
		const hr = el("tr");
		for (const h of ["Side", "Casualties", "Territory"])
			hr.append(el("th", "", h));
		thead.append(hr);
		const tbody = el("tbody");
		for (const s of entry.sides) {
			const tr = el("tr");
			const name = el("td", "chronicle-side-name");
			const chip = el("i", "chronicle-chip");
			chip.style.background = s.color;
			name.append(chip, el("span", "", s.name));
			if (s.countries.length > 1) name.title = s.countries.join(", ");
			const change = s.startCells
				? Math.round(((s.endCells - s.startCells) / s.startCells) * 100)
				: 0;
			tr.append(
				name,
				el("td", "", s.casualties.toLocaleString("en-US")),
				el(
					"td",
					change > 0 ? "is-gain" : change < 0 ? "is-loss" : "",
					`${change > 0 ? "+" : ""}${change}%`,
				),
			);
			tbody.append(tr);
		}
		table.append(thead, tbody);
		card.append(table);

		if (entry.clauses.length) {
			const ul = el("ul", "chronicle-clauses");
			for (const c of entry.clauses) ul.append(el("li", "", c));
			card.append(ul);
		}
		const facts = [];
		if (entry.biggestPocket) {
			facts.push(
				`Biggest encirclement: ${entry.biggestPocket.men.toLocaleString("en-US")} captured${entry.biggestPocket.place ? ` near ${entry.biggestPocket.place}` : ""}`,
			);
		}
		if (entry.peakTension)
			facts.push(`Peak world tension ${entry.peakTension}%`);
		const r = entry.reactions;
		if (r.interventions || r.pacts || r.lendLease) {
			facts.push(
				[
					r.interventions
						? `${r.interventions} intervention${r.interventions > 1 ? "s" : ""}`
						: "",
					r.pacts ? `${r.pacts} pact${r.pacts > 1 ? "s" : ""}` : "",
					r.lendLease
						? `${r.lendLease} lend-lease shipment${r.lendLease > 1 ? "s" : ""}`
						: "",
				]
					.filter(Boolean)
					.join(", "),
			);
		}
		if (facts.length)
			card.append(el("p", "chronicle-facts", facts.join(" · ")));
		if (entry.headlines.length) {
			const news = el("div", "chronicle-headlines");
			for (const h of entry.headlines.slice(0, 3))
				news.append(el("span", "chronicle-headline", h));
			card.append(news);
		}
		if (hooks.hasTimelapse(entry.id)) {
			const watch = el("button", "chronicle-watch", "▶ Watch timelapse");
			watch.type = "button";
			watch.addEventListener("click", () => {
				hide();
				hooks.watchTimelapse(entry.id);
			});
			card.append(watch);
		}
		return card;
	}

	return {
		show,
		hide,
		get isOpen() {
			return Boolean(root?.classList.contains("is-open"));
		},
	};
}
