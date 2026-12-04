/**
 * "WATCH TIMELAPSE" theater: plays a recorded war on the live map with a scrubber,
 * speed controls, a ticking calendar, territory/casualty sparklines and WebM export.
 */
import { createTimelapseCursor } from "./timelapse.js";

// At 1x a whole war plays in about 20 seconds: short wars slow down, long ones speed up.
const TARGET_SECONDS = 20;
const MIN_STEPS_PER_SECOND = 4;
const MAX_STEPS_PER_SECOND = 40;
const SPEEDS = [1, 2, 4, 8];
const TREATY_HOLD_MS = 1600;

/**
 * @param {Document} doc
 * @param {object} hooks
 * @param {(view: object|null) => void} hooks.setView full map from a replay view (null = live map)
 * @param {(pairs: Uint32Array) => void} hooks.applyPairs incremental replay update
 * @param {() => void} hooks.renderNow draw the map synchronously
 * @param {(day: number) => string} hooks.formatDay
 * @param {(side: number) => string} hooks.sideColor
 * @param {() => HTMLCanvasElement[]} hooks.captureCanvases
 * @param {() => void} [hooks.onOpen]
 * @param {() => void} [hooks.onClose]
 */
export function createTimelapseTheater(doc, hooks) {
	let root = null;
	let els = null;
	let rec = null;
	let cursor = null;
	let series = null;
	let playing = false;
	let speed = 1;
	let raf = 0;
	let lastFrameMs = 0;
	let carry = 0;
	let holdUntil = 0;
	let exporting = null;
	let hoverPos = -1;

	const el = (tag, className, text) => {
		const node = doc.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	};

	function build() {
		root = el("section", "timelapse-theater");
		root.setAttribute("role", "dialog");
		root.setAttribute("aria-label", "War timelapse");
		const calendar = el("div", "tl-calendar");
		const kicker = el("span", "tl-kicker", "Timelapse");
		const date = el("strong", "tl-date", "");
		const badge = el("span", "tl-badge", "");
		calendar.append(kicker, date, badge);

		const panel = el("div", "tl-panel");
		const head = el("header", "tl-head");
		const title = el("strong", "tl-title", "");
		const close = el("button", "tl-close", "×");
		close.type = "button";
		close.title = "Close timelapse (Esc)";
		head.append(title, close);

		const controls = el("div", "tl-controls");
		const play = el("button", "tl-play", "Play");
		play.type = "button";
		const scrub = el("input", "tl-scrub");
		scrub.type = "range";
		scrub.min = "0";
		scrub.step = "1";
		scrub.setAttribute("aria-label", "Timelapse position");
		const speeds = el("div", "tl-speeds");
		speeds.setAttribute("role", "group");
		speeds.setAttribute("aria-label", "Playback speed");
		const speedButtons = SPEEDS.map((s) => {
			const b = el("button", "tl-speed", `${s}×`);
			b.type = "button";
			b.dataset.speed = String(s);
			speeds.append(b);
			return b;
		});
		const exportBtn = el("button", "tl-export", "Export video");
		exportBtn.type = "button";
		exportBtn.title = "Record the whole timelapse as a WebM video";
		controls.append(play, scrub, speeds, exportBtn);

		const charts = el("div", "tl-charts");
		const territory = chartBlock(
			"Territory held",
			"% of the war's starting land",
		);
		const casualties = chartBlock("Casualties", "dead and wounded");
		charts.append(territory.block, casualties.block);
		const tooltip = el("div", "tl-tooltip");
		tooltip.hidden = true;

		panel.append(head, controls, charts, tooltip);
		root.append(calendar, panel);
		doc.body.append(root);

		els = {
			date,
			badge,
			title,
			close,
			play,
			scrub,
			speedButtons,
			exportBtn,
			territory,
			casualties,
			tooltip,
		};
		close.addEventListener("click", () => close_());
		play.addEventListener("click", () => (playing ? pause() : resume()));
		scrub.addEventListener("input", () => {
			pause();
			seek(Number(scrub.value));
		});
		for (const b of speedButtons) {
			b.addEventListener("click", () => setSpeed(Number(b.dataset.speed)));
		}
		exportBtn.addEventListener("click", () =>
			exporting ? stopExport(true) : startExport(),
		);
		for (const chart of [territory, casualties]) {
			chart.canvas.addEventListener("pointermove", (e) => hoverChart(chart, e));
			chart.canvas.addEventListener("pointerleave", () => {
				hoverPos = -1;
				els.tooltip.hidden = true;
				drawCharts();
			});
			chart.canvas.addEventListener("click", (e) => {
				const pos = chartPosition(chart, e);
				if (pos >= 0) {
					pause();
					seek(pos);
				}
			});
		}
		doc.addEventListener("keydown", onKey);
	}

	function chartBlock(label, unit) {
		const block = el("figure", "tl-chart");
		const caption = el("figcaption", "tl-chart-caption");
		caption.append(el("b", "", label), el("span", "", ` · ${unit}`));
		const canvas = el("canvas", "tl-chart-canvas");
		const legend = el("div", "tl-legend");
		block.append(caption, canvas, legend);
		return { block, canvas, legend, label };
	}

	function onKey(e) {
		if (!rec || !root?.classList.contains("is-open")) return;
		if (e.target instanceof HTMLInputElement && e.target !== els.scrub) return;
		if (e.key === "Escape") {
			e.preventDefault();
			if (exporting) stopExport(true);
			else close_();
		} else if (e.key === " " && !exporting) {
			e.preventDefault();
			e.stopPropagation();
			if (playing) pause();
			else resume();
		} else if (
			(e.key === "ArrowRight" || e.key === "ArrowLeft") &&
			!exporting
		) {
			e.preventDefault();
			pause();
			seek(cursor.position + (e.key === "ArrowRight" ? 1 : -1));
		}
	}

	function open(recording, title) {
		if (!recording) return;
		if (!root) build();
		rec = recording;
		cursor = createTimelapseCursor(rec);
		series = cursor.series();
		els.title.textContent = title || rec.title || "War timelapse";
		els.scrub.max = String(cursor.length);
		root.classList.add("is-open");
		hooks.onOpen?.();
		setSpeed(speed);
		buildLegends();
		seek(0);
		requestAnimationFrame(() => {
			drawCharts();
			resume();
		});
	}

	function close_() {
		if (!rec) return;
		stopExport(true);
		pause();
		root?.classList.remove("is-open");
		hooks.setView(null);
		hooks.onClose?.();
		rec = null;
		cursor = null;
		series = null;
	}

	function setSpeed(s) {
		speed = SPEEDS.includes(s) ? s : 1;
		for (const b of els.speedButtons) {
			const on = Number(b.dataset.speed) === speed;
			b.classList.toggle("is-active", on);
			b.setAttribute("aria-pressed", String(on));
		}
	}

	function seek(pos) {
		if (!cursor) return;
		hooks.setView(cursor.seek(pos));
		holdUntil = 0;
		refreshUi();
		hooks.renderNow();
	}

	function resume() {
		if (!cursor) return;
		if (cursor.position >= cursor.length) seek(0);
		playing = true;
		els.play.textContent = "Pause";
		els.play.classList.add("is-playing");
		lastFrameMs = performance.now();
		carry = 0;
		cancelAnimationFrame(raf);
		raf = requestAnimationFrame(tick);
	}

	function pause() {
		playing = false;
		cancelAnimationFrame(raf);
		if (els) {
			els.play.textContent = "Play";
			els.play.classList.remove("is-playing");
		}
	}

	function tick(now) {
		if (!playing || !cursor) return;
		const dt = Math.min(250, now - lastFrameMs);
		lastFrameMs = now;
		if (now < holdUntil) {
			// Keep feeding the recording so the treaty map stays on screen in the video.
			if (exporting) {
				hooks.renderNow();
				compositeFrame();
			}
			raf = requestAnimationFrame(tick);
			return;
		}
		const rate = Math.min(
			MAX_STEPS_PER_SECOND,
			Math.max(MIN_STEPS_PER_SECOND, cursor.length / TARGET_SECONDS),
		);
		carry += (dt / 1000) * rate * speed;
		let steps = Math.floor(carry);
		carry -= steps;
		const advanced = steps > 0;
		if (advanced) {
			const batch = [];
			let full = false;
			while (steps-- > 0 && cursor.position < cursor.length) {
				const pairs = cursor.step();
				if (pairs === null) {
					full = true;
					holdUntil = now + TREATY_HOLD_MS;
					break;
				}
				batch.push(pairs);
			}
			if (full) hooks.setView(cursor.view);
			else if (batch.length) hooks.applyPairs(concat(batch));
			refreshUi();
			hooks.renderNow();
		}
		// Every animation frame goes into the recording, so the video plays smoothly.
		if (exporting) {
			if (!advanced) hooks.renderNow();
			compositeFrame();
		}
		if (
			cursor.position >= cursor.length &&
			now >= holdUntil &&
			holdUntil !== 0
		) {
			pause();
			if (exporting) stopExport(false);
			return;
		}
		if (cursor.position >= cursor.length && !rec.treaty) {
			pause();
			if (exporting) stopExport(false);
			return;
		}
		raf = requestAnimationFrame(tick);
	}

	function concat(list) {
		if (list.length === 1) return list[0];
		let n = 0;
		for (const p of list) n += p.length;
		const out = new Uint32Array(n);
		let at = 0;
		for (const p of list) {
			out.set(p, at);
			at += p.length;
		}
		return out;
	}

	function refreshUi() {
		els.scrub.value = String(cursor.position);
		els.date.textContent = hooks.formatDay(cursor.dayAt(cursor.position));
		els.badge.textContent = cursor.atTreaty
			? "Peace treaty"
			: cursor.position === 0
				? "Eve of war"
				: "";
		updateLegendValues(cursor.position);
		drawCharts();
	}

	// --- Sparklines -------------------------------------------------------------

	function sideCount() {
		return rec?.sides.length || 0;
	}

	function territoryPct(side, k) {
		const start = series.cells.reduce((sum, s) => sum + (s[0] || 0), 0) || 1;
		return ((series.cells[side][k] || 0) / start) * 100;
	}

	function valueAt(chart, side, pos) {
		const k = Math.max(0, Math.min(series.cells[0]?.length - 1, pos - 1));
		if (k < 0) return 0;
		return chart === els.territory
			? territoryPct(side, k)
			: series.casualties[side][k] || 0;
	}

	function buildLegends() {
		for (const chart of [els.territory, els.casualties]) {
			chart.legend.replaceChildren();
			for (let s = 0; s < sideCount(); s++) {
				const item = el("span", "tl-legend-item");
				const chip = el("i", "tl-chip");
				chip.style.background = hooks.sideColor(s);
				item.append(
					chip,
					el("span", "tl-legend-name", rec.sides[s].name || `Side ${s + 1}`),
				);
				item.append(el("b", "tl-legend-value", ""));
				chart.legend.append(item);
			}
		}
	}

	function formatValue(chart, v) {
		if (chart === els.territory) return `${v.toFixed(0)}%`;
		if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
		if (v >= 1e3) return `${Math.round(v / 1e3)}k`;
		return String(Math.round(v));
	}

	function updateLegendValues(pos) {
		for (const chart of [els.territory, els.casualties]) {
			const values = chart.legend.querySelectorAll(".tl-legend-value");
			values.forEach((node, s) => {
				node.textContent = formatValue(
					chart,
					valueAt(chart, s, Math.max(1, pos)),
				);
			});
		}
	}

	function sizeCanvas(canvas) {
		const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
		const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
		const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
		return dpr;
	}

	function drawCharts() {
		if (!series || !els) return;
		drawChart(els.territory, (s, k) => territoryPct(s, k));
		drawChart(els.casualties, (s, k) => series.casualties[s][k] || 0);
	}

	function drawChart(chart, valueFn) {
		const canvas = chart.canvas;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		const dpr = sizeCanvas(canvas);
		const w = canvas.width;
		const h = canvas.height;
		ctx.clearRect(0, 0, w, h);
		const n = series.cells[0]?.length || 0;
		if (!n) return;
		let max = 0;
		for (let s = 0; s < sideCount(); s++) {
			for (let k = 0; k < n; k++) max = Math.max(max, valueFn(s, k));
		}
		max = max > 0 ? max * 1.08 : 1;
		const pad = 3 * dpr;
		const x = (k) => pad + (k / Math.max(1, n - 1)) * (w - pad * 2);
		const y = (v) => h - pad - (v / max) * (h - pad * 2);
		// Recessive baseline and midline
		ctx.strokeStyle = "rgba(235, 226, 205, 0.12)";
		ctx.lineWidth = dpr;
		ctx.beginPath();
		ctx.moveTo(pad, y(0) + 0.5);
		ctx.lineTo(w - pad, y(0) + 0.5);
		ctx.moveTo(pad, y(max / 2 / 1.08) + 0.5);
		ctx.lineTo(w - pad, y(max / 2 / 1.08) + 0.5);
		ctx.stroke();
		// One 2px line per side, in that side's map colour
		ctx.lineJoin = "round";
		ctx.lineCap = "round";
		for (let s = 0; s < sideCount(); s++) {
			ctx.strokeStyle = hooks.sideColor(s);
			ctx.lineWidth = 2 * dpr;
			ctx.beginPath();
			for (let k = 0; k < n; k++) {
				const px = x(k);
				const py = y(valueFn(s, k));
				if (k === 0) ctx.moveTo(px, py);
				else ctx.lineTo(px, py);
			}
			ctx.stroke();
		}
		// Playhead (and hover guide)
		const head = Math.max(0, Math.min(n - 1, (cursor?.position || 0) - 1));
		ctx.strokeStyle = "rgba(245, 223, 159, 0.85)";
		ctx.lineWidth = 1.5 * dpr;
		ctx.beginPath();
		ctx.moveTo(x(head), pad);
		ctx.lineTo(x(head), h - pad);
		ctx.stroke();
		if (hoverPos >= 1) {
			const hk = Math.min(n - 1, hoverPos - 1);
			ctx.strokeStyle = "rgba(235, 226, 205, 0.45)";
			ctx.setLineDash([3 * dpr, 3 * dpr]);
			ctx.beginPath();
			ctx.moveTo(x(hk), pad);
			ctx.lineTo(x(hk), h - pad);
			ctx.stroke();
			ctx.setLineDash([]);
			for (let s = 0; s < sideCount(); s++) {
				ctx.fillStyle = hooks.sideColor(s);
				ctx.strokeStyle = "#0d1117";
				ctx.lineWidth = 2 * dpr;
				ctx.beginPath();
				ctx.arc(x(hk), y(valueFn(s, hk)), 4 * dpr, 0, Math.PI * 2);
				ctx.fill();
				ctx.stroke();
			}
		}
	}

	function chartPosition(chart, e) {
		const n = series?.cells[0]?.length || 0;
		if (!n) return -1;
		const rect = chart.canvas.getBoundingClientRect();
		const t = Math.max(
			0,
			Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)),
		);
		return Math.round(t * (n - 1)) + 1;
	}

	function hoverChart(chart, e) {
		const pos = chartPosition(chart, e);
		if (pos < 0) return;
		hoverPos = pos;
		const tip = els.tooltip;
		tip.replaceChildren(
			el("b", "tl-tooltip-date", hooks.formatDay(cursor.dayAt(pos))),
		);
		for (let s = 0; s < sideCount(); s++) {
			const row = el("span", "tl-tooltip-row");
			const chip = el("i", "tl-chip");
			chip.style.background = hooks.sideColor(s);
			row.append(chip, el("span", "", rec.sides[s].name || `Side ${s + 1}`));
			row.append(el("b", "", formatValue(chart, valueAt(chart, s, pos))));
			tip.append(row);
		}
		tip.hidden = false;
		const panelRect = root.querySelector(".tl-panel").getBoundingClientRect();
		const left = Math.min(
			panelRect.width - 190,
			Math.max(8, e.clientX - panelRect.left + 14),
		);
		tip.style.left = `${left}px`;
		tip.style.top = `${e.clientY - panelRect.top - 70}px`;
		drawCharts();
	}

	// --- WebM export ------------------------------------------------------------

	function startExport() {
		const canvases = hooks.captureCanvases();
		const base = canvases[0];
		if (!base || typeof MediaRecorder === "undefined") {
			els.exportBtn.textContent = "Video export unavailable";
			return;
		}
		const comp = doc.createElement("canvas");
		comp.width = base.width;
		comp.height = base.height;
		const ctx = comp.getContext("2d");
		if (!ctx || typeof comp.captureStream !== "function") return;
		const mime = [
			"video/webm;codecs=vp9",
			"video/webm;codecs=vp8",
			"video/webm",
		].find((m) => MediaRecorder.isTypeSupported?.(m));
		let recorder;
		try {
			recorder = new MediaRecorder(
				comp.captureStream(30),
				mime ? { mimeType: mime } : {},
			);
		} catch (error) {
			console.warn("Timelapse export failed to start:", error);
			return;
		}
		const chunks = [];
		recorder.ondataavailable = (e) => {
			if (e.data.size > 0) chunks.push(e.data);
		};
		exporting = { recorder, chunks, comp, ctx, canvases, cancelled: false };
		recorder.onstop = () => finishExport(chunks, exporting?.cancelled);
		root.classList.add("is-exporting");
		els.exportBtn.textContent = "Stop recording";
		recorder.start(500);
		seek(0);
		compositeFrame();
		resume();
	}

	function compositeFrame() {
		if (!exporting) return;
		const { comp, ctx, canvases } = exporting;
		if (
			comp.width !== canvases[0].width ||
			comp.height !== canvases[0].height
		) {
			comp.width = canvases[0].width;
			comp.height = canvases[0].height;
		}
		ctx.fillStyle = "#0b0e12";
		ctx.fillRect(0, 0, comp.width, comp.height);
		for (const c of canvases) ctx.drawImage(c, 0, 0, comp.width, comp.height);
		const scale = comp.height / 900;
		const pad = 26 * scale;
		ctx.fillStyle = "rgba(9, 12, 16, 0.72)";
		ctx.fillRect(pad, comp.height - pad - 84 * scale, 520 * scale, 84 * scale);
		ctx.fillStyle = "#f5df9f";
		ctx.font = `700 ${34 * scale}px "Playfair Display", Georgia, serif`;
		ctx.fillText(
			els.date.textContent,
			pad + 18 * scale,
			comp.height - pad - 40 * scale,
		);
		ctx.fillStyle = "#ebe2cd";
		ctx.font = `600 ${17 * scale}px system-ui, sans-serif`;
		const badge = els.badge.textContent ? ` · ${els.badge.textContent}` : "";
		ctx.fillText(
			`${els.title.textContent}${badge}`,
			pad + 18 * scale,
			comp.height - pad - 14 * scale,
		);
	}

	function stopExport(cancel) {
		if (!exporting) return;
		exporting.cancelled = Boolean(cancel);
		try {
			if (exporting.recorder.state !== "inactive") exporting.recorder.stop();
		} catch (_e) {}
		root?.classList.remove("is-exporting");
		if (els) els.exportBtn.textContent = "Export video";
	}

	function finishExport(chunks, cancelled) {
		exporting = null;
		if (cancelled || !chunks.length) return;
		const blob = new Blob(chunks, { type: "video/webm" });
		const url = URL.createObjectURL(blob);
		const a = doc.createElement("a");
		const slug = (els.title.textContent || "timelapse")
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "");
		a.href = url;
		a.download = `ModernWars_${slug || "timelapse"}.webm`;
		doc.body.append(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 4000);
	}

	return {
		open,
		close: close_,
		get isOpen() {
			return Boolean(rec);
		},
	};
}
