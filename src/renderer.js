import { updateBattlefieldSoundscape } from "./audio.js";
import { shouldShowCityLabel } from "./city-visibility.js";
import { CONFIG } from "./config.js";
import {
	_allianceCacheDirty,
	activeBattles,
	activeTheaterCities,
	allianceViewEnabled,
	bombs,
	borderFadeEnabled,
	cinematicMode,
	cities,
	clearAllianceCacheDirty,
	countryCasualties,
	countryMetadata,
	currentScenarioContext,
	dayNightEnabled,
	deJureMap,
	disableCountryGradient,
	dmzMask,
	dominantSideMap,
	editingCountryId,
	explosions,
	gameMode,
	gameState,
	gameTimeDate,
	getGridIndex,
	godModeActive,
	gridHeight,
	gridWidth,
	hideCurvedLabels,
	initialCombatants,
	isCustomTerrain,
	isPaused,
	landMask,
	map,
	mapMode,
	mountainsEnabled,
	preGodModeState,
	primaryOccupierMap,
	refAboveTerrain,
	referenceImageUrl,
	referenceOverlay,
	refOpacity,
	rgbaRe,
	riverMask,
	showAdminRegions,
	showBattleIndicators,
	showCountryLabels,
	showNonCapitalCities,
	showUnitsVisually,
	showWarPlans,
	sideColors,
	sides,
	simSpeed,
	terrainMask,
	units,
	viewMode,
	weatherEnabled,
	worldControlMap,
	worldHeightDeg,
	worldWidthDeg,
} from "./main.js";
import mapRuntime from "./map-runtime.ts";
import {
	clearAdminRegionDrawing,
	drawAdminRegions,
} from "./render-admin-regions.js";
import { resolveRenderFlag } from "./render-flags.js";
import { WebGLMapRenderer } from "./webgl-map-renderer.ts";

const RENDER_LAYERS = Object.freeze({
	NONE: 0,
	BACKGROUND: 1 << 0,
	STATIC: 1 << 1,
	DYNAMIC: 1 << 2,
	LABELS: 1 << 3,
	OVERLAYS: 1 << 4,
	ALL: (1 << 5) - 1,
});

function buildAllianceMaps() {
	const count = countryMetadata ? countryMetadata.length : 0;
	const keyById = new Int32Array(count + 1);
	const colorByRoot = {};
	const flagMetaByRoot = {};
	if (!countryMetadata || !count) {
		return { keyById, colorByRoot, flagMetaByRoot };
	}

	const parent = new Int32Array(count + 1);
	for (let i = 1; i <= count; i++) parent[i] = i;
	const find = (x) => {
		let r = x;
		while (parent[r] !== r) r = parent[r];
		let c = x;
		while (parent[c] !== r) {
			const next = parent[c];
			parent[c] = r;
			c = next;
		}
		return r;
	};
	const unite = (a, b) => {
		if (a <= 0 || b <= 0 || a > count || b > count) return;
		const ra = find(a);
		const rb = find(b);
		if (ra !== rb) {
			if (ra < rb) parent[rb] = ra;
			else parent[ra] = rb;
		}
	};

	for (const meta of countryMetadata) {
		if (!meta?.id) continue;
		if (meta.overlordId) unite(meta.id, meta.overlordId);
		if (Array.isArray(meta.allies)) {
			for (const allyId of meta.allies) unite(meta.id, allyId);
		}
	}

	for (const meta of countryMetadata) {
		if (!meta?.id) continue;
		const root = find(meta.id);
		keyById[meta.id] = root;
		if (!colorByRoot[root]) {
			const rootMeta = countryMetadata[root - 1] || meta;
			colorByRoot[root] = rootMeta.rgba || [150, 150, 150, 1];
			if (rootMeta.allianceFlagTempFlag || rootMeta.allianceFlagUrl) {
				flagMetaByRoot[root] = rootMeta;
			}
		}
	}
	return { keyById, colorByRoot, flagMetaByRoot };
}

function getMapFontFamily(kind = "display") {
	const useSystem =
		typeof document !== "undefined" &&
		Boolean(document.body?.classList?.contains("use-system-font"));
	if (useSystem) {
		return 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
	}
	if (kind === "ui") {
		return '"Segoe UI", system-ui, -apple-system, sans-serif';
	}
	return '"Playfair Display", Georgia, serif';
}

function boxesOverlap(a, b) {
	return (
		a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
	);
}

/**
 * Compute visual anchors and principal axes for country labels from each country's
 * largest 8-connected contiguous landmass on a strided sample grid (~2-3 ms).
 * Unwraps longitudinal coordinates across the antimeridian so multi-hemisphere or
 * overseas-territory powers (e.g. USA, France, Russia) always label their core
 * homeland rather than falling back onto a bounding-box midpoint near lng = 0°.
 */
function computeLabelAnchors(
	grid,
	occupier,
	land,
	width,
	height,
	isWar,
	res,
	maxCountryId,
) {
	if (!grid || !land || !width || !height) return [];
	const cap = Math.max(1, maxCountryId + 1);
	const step = width >= 2400 ? 3 : width >= 600 ? 2 : 1;
	const sw = Math.ceil(width / step);
	const sh = Math.ceil(height / step);
	const sampleLen = sw * sh;
	const wraps = width * res >= 359.5;

	const owners = new Uint16Array(sampleLen);
	for (let sy = 0; sy < sh; sy++) {
		const fRow = sy * step * width;
		const sRow = sy * sw;
		for (let sx = 0; sx < sw; sx++) {
			const idx = fRow + sx * step;
			if (land[idx] === 0) continue;
			let owner = grid[idx];
			if (isWar && occupier && occupier[idx] > 0) owner = occupier[idx];
			if (owner > 0 && owner < cap) owners[sRow + sx] = owner;
		}
	}

	const visited = new Uint8Array(sampleLen);
	const queue = new Int32Array(sampleLen);
	const unwrapX = new Int32Array(sampleLen);
	/** @type {Array<any>} */
	const bestByCountry = new Array(cap);
	const bestCounts = new Uint32Array(cap);
	const strideArea = step * step;

	const dirs = [
		[-1, 0],
		[1, 0],
		[0, -1],
		[0, 1],
		[-1, -1],
		[1, -1],
		[-1, 1],
		[1, 1],
	];

	for (let start = 0; start < sampleLen; start++) {
		const id = owners[start];
		if (id === 0 || visited[start]) continue;

		const sy0 = Math.floor(start / sw);
		const sx0 = start - sy0 * sw;
		visited[start] = 1;
		queue[0] = start;
		unwrapX[0] = sx0;
		let tail = 1;

		for (let head = 0; head < tail; head++) {
			const u = queue[head];
			const uy = Math.floor(u / sw);
			const ux = u - uy * sw;
			const bux = unwrapX[head];
			for (let d = 0; d < 8; d++) {
				const dx = dirs[d][0];
				const dy = dirs[d][1];
				const ny = uy + dy;
				if (ny < 0 || ny >= sh) continue;
				let nx = ux + dx;
				if (wraps) {
					if (nx < 0) nx = sw - 1;
					else if (nx >= sw) nx = 0;
				} else if (nx < 0 || nx >= sw) {
					continue;
				}
				const ni = ny * sw + nx;
				if (visited[ni] || owners[ni] !== id) continue;
				visited[ni] = 1;
				queue[tail] = ni;
				unwrapX[tail] = bux + dx;
				tail++;
			}
		}

		if (tail <= bestCounts[id]) continue;
		bestCounts[id] = tail;

		const fx0 = sx0 * step;
		const fy0 = sy0 * step;
		let sumX = 0;
		let sumY = 0;
		let sumXX = 0;
		let sumYY = 0;
		let sumXY = 0;
		let minRx = 0;
		let maxRx = 0;
		let minRy = 0;
		let maxRy = 0;

		for (let k = 0; k < tail; k++) {
			const cell = queue[k];
			const cyCell = Math.floor(cell / sw);
			const rx = unwrapX[k] * step - fx0;
			const ry = cyCell * step - fy0;
			sumX += rx;
			sumY += ry;
			sumXX += rx * rx;
			sumYY += ry * ry;
			sumXY += rx * ry;
			if (rx < minRx) minRx = rx;
			if (rx > maxRx) maxRx = rx;
			if (ry < minRy) minRy = ry;
			if (ry > maxRy) maxRy = ry;
		}

		const meanRx = sumX / tail;
		const meanRy = sumY / tail;
		const cxUnwrapped = fx0 + meanRx;
		const cy = fy0 + meanRy;

		let gx = Math.round(cxUnwrapped);
		gx = wraps
			? ((gx % width) + width) % width
			: Math.min(width - 1, Math.max(0, gx));
		let gy = Math.min(height - 1, Math.max(0, Math.round(cy)));

		const sampleIdx = gy * width + gx;
		const sampleIsOwned =
			land[sampleIdx] !== 0 &&
			(isWar && occupier && occupier[sampleIdx] > 0
				? occupier[sampleIdx]
				: grid[sampleIdx]) === id;

		if (!sampleIsOwned) {
			// Snap to the most-central interior cell inside this exact contiguous component
			// (never fall back to a global bounding-box midpoint across oceans/antimeridian).
			let bestScore = Number.POSITIVE_INFINITY;
			let bestFx = fx0;
			let bestFy = fy0;
			for (let k = 0; k < tail; k++) {
				const cell = queue[k];
				const syc = Math.floor(cell / sw);
				const sxc = cell - syc * sw;
				const rx = unwrapX[k] * step - fx0;
				const ry = syc * step - fy0;
				const dx = rx - meanRx;
				const dy = ry - meanRy;
				let interior = true;
				if (syc === 0 || syc === sh - 1) {
					interior = false;
				} else {
					const lx = sxc > 0 ? sxc - 1 : wraps ? sw - 1 : -1;
					const rxn = sxc + 1 < sw ? sxc + 1 : wraps ? 0 : -1;
					if (
						lx < 0 ||
						rxn < 0 ||
						owners[syc * sw + lx] !== id ||
						owners[syc * sw + rxn] !== id ||
						owners[(syc - 1) * sw + sxc] !== id ||
						owners[(syc + 1) * sw + sxc] !== id
					) {
						interior = false;
					}
				}
				const score = (dx * dx + dy * dy) * (interior ? 0.55 : 1.0);
				if (score < bestScore) {
					bestScore = score;
					bestFx = sxc * step;
					bestFy = syc * step;
				}
			}
			gx = Math.min(width - 1, Math.max(0, bestFx));
			gy = Math.min(height - 1, Math.max(0, bestFy));
		}

		// Second-moment principal axis in conformal (dLng*cos(lat), dLat) degree space.
		// Negate covXY because grid +y goes North while canvas +y goes South.
		const centroidLat = (cy + 0.5) * res - 90;
		const cosLat = Math.max(0.2, Math.cos((centroidLat * Math.PI) / 180));
		const sxScale = res * cosLat;
		const syScale = res;
		const varX =
			Math.max(0, sumXX / tail - meanRx * meanRx) * sxScale * sxScale;
		const varY =
			Math.max(0, sumYY / tail - meanRy * meanRy) * syScale * syScale;
		const covXY = -(sumXY / tail - meanRx * meanRy) * sxScale * syScale;

		const trace = varX + varY;
		const diff = varX - varY;
		const disc = Math.hypot(diff, 2 * covXY);
		const lambda1 = 0.5 * (trace + disc);
		const lambda2 = 0.5 * Math.max(0, trace - disc);
		const majorLenDeg = Math.max(res, 3.2 * Math.sqrt(lambda1));
		const minorLenDeg = Math.max(res, 3.2 * Math.sqrt(lambda2));
		const eccentricity = lambda2 > 1e-9 ? Math.sqrt(lambda1 / lambda2) : 4.0;
		const principalAngle = 0.5 * Math.atan2(2 * covXY, diff);
		let angleRad = 0;
		if (eccentricity >= 1.4) {
			angleRad = Math.max(-Math.PI / 4, Math.min(Math.PI / 4, principalAngle));
		}
		const delta = Math.abs(principalAngle - angleRad);
		const cosD = Math.cos(delta);
		const sinD = Math.sin(delta);
		const aSemi = Math.max(res * 0.5, majorLenDeg * 0.5);
		const bSemi = Math.max(res * 0.5, minorLenDeg * 0.5);
		const fitMajorDeg = 2 / Math.hypot(cosD / aSemi, sinD / bSemi);
		const fitMinorDeg = 2 / Math.hypot(sinD / aSemi, cosD / bSemi);

		const compMinX = Math.max(0, Math.min(width - 1, fx0 + minRx));
		const compMaxX = Math.max(0, Math.min(width - 1, fx0 + maxRx));
		const compMinY = Math.max(0, Math.min(height - 1, fy0 + minRy));
		const compMaxY = Math.max(0, Math.min(height - 1, fy0 + maxRy));

		bestByCountry[id] = {
			id,
			count: tail * strideArea,
			lat: (gy + 0.5) * res - 90,
			lng: (gx + 0.5) * res - 180,
			minLat: compMinY * res - 90,
			maxLat: (compMaxY + 1) * res - 90,
			minLng: compMinX * res - 180,
			maxLng: (compMaxX + 1) * res - 180,
			majorLenDeg,
			minorLenDeg,
			fitMajorDeg,
			fitMinorDeg,
			angleRad,
		};
	}

	const anchors = [];
	for (let id = 1; id < cap; id++) {
		if (bestByCountry[id]) anchors.push(bestByCountry[id]);
	}
	anchors.sort((a, b) => b.count - a.count || a.id - b.id);
	return anchors;
}

const ControlMapLayer = mapRuntime.Layer.extend({
	onAdd: function (targetMap) {
		this._map = targetMap;
		this._disposed = false;
		this._invalidLayers = RENDER_LAYERS.ALL;
		this._gridDirty = true;
		this._paletteDirty = true;
		this._labelsDirty = true;
		this._dirtyCells = new Set();
		this._controlChangeTracking = false;
		this._hoverCountryId = -1;
		this._isCapturing = false;
		this._forceRender = false;
		this._rafId = null;

		// Live WASM frame buffers
		this._wasmUnits = null;
		this._wasmBattles = null;
		this._wasmBombs = null;
		this._wasmExplosions = null;
		this._wasmPlans = null;
		this._pocketCallouts = [];
		this._airWings = [];
		this._flakPuffs = [];
		this._lastAirSyncMs = 0;
		this._lastSnapshotMs = 0;
		this._snapshotIntervalMs = 33.3;
		this._lastInterpAlpha = 1.0;
		this._lastFadeDecayMs = 0;
		this._lastLabelRefreshMs = 0;
		this._labelAnchors = [];
		this._uploadedFlagSrcs = new Map();
		this._pendingFlagIds = new Set();
		this._allianceCache = null;
		this._countrySideMap = new Int8Array(2048).fill(-1);
		this._sideKey = "";
		this._gridSourceRef = null;
		this._gridWasWar = false;
		this._paletteKey = "";
		this._editorUnitScratch = new Float32Array(0);
		this._editorUnitView = new Uint32Array(0);

		const pane = targetMap.getPane("overlayPane");
		try {
			this._glRenderer = new WebGLMapRenderer(targetMap);
			pane.appendChild(this._glRenderer.canvas);
		} catch (err) {
			console.warn(
				"[MW] WebGL2 unavailable, falling back to overlay-only:",
				err,
			);
			this._glRenderer = null;
		}

		// Single lightweight 2D overlay canvas for labels, missile arcs, admin borders, and capture
		this._container = document.createElement("canvas");
		this._container.className = "mw-overlay-surface";
		Object.assign(this._container.style, {
			position: "absolute",
			left: "0",
			top: "0",
			width: "100%",
			height: "100%",
			pointerEvents: "none",
			zIndex: "402",
		});
		pane.appendChild(this._container);

		this._onCameraMove = () => {
			if (this._disposed) return;
			this.render();
		};
		this._onResize = () => {
			if (this._disposed) return;
			this._resizeOverlay();
			this._glRenderer?.resize();
			this.render();
		};

		targetMap.on(
			"move zoomanim moveend zoomend viewreset",
			this._onCameraMove,
			this,
		);
		targetMap.on("resize", this._onResize, this);

		this._resizeOverlay();
		this.render();
	},

	onRemove: function (targetMap) {
		this._disposed = true;
		if (this._rafId !== null) {
			cancelAnimationFrame(this._rafId);
			this._rafId = null;
		}
		targetMap.off(
			"move zoomanim moveend zoomend viewreset",
			this._onCameraMove,
			this,
		);
		targetMap.off("resize", this._onResize, this);
		clearAdminRegionDrawing(this);
		this._glRenderer?.destroy();
		this._glRenderer = null;
		this._container?.remove();
		this._container = null;
	},

	_resizeOverlay: function () {
		if (!this._container || !this._map) return;
		const size = this._map.getSize();
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const pw = Math.max(1, Math.round(size.x * dpr));
		const ph = Math.max(1, Math.round(size.y * dpr));
		if (this._container.width !== pw || this._container.height !== ph) {
			this._container.width = pw;
			this._container.height = ph;
		}
		this._dpr = dpr;
		this._cssWidth = Math.max(1, size.x);
		this._cssHeight = Math.max(1, size.y);
	},

	hasPendingZoomSettle: () => false,

	setHoverCountryId: function (id) {
		const next = id > 0 ? id : -1;
		if (this._hoverCountryId !== next) {
			this._hoverCountryId = next;
			this.requestRender(RENDER_LAYERS.DYNAMIC);
		}
	},

	setControlChangeTrackingEnabled: function (enabled) {
		this._controlChangeTracking = Boolean(enabled);
		if (!this._controlChangeTracking) this._dirtyCells.clear();
	},

	notifyControlCellsChanged: function (indices) {
		if (indices == null) {
			this._gridDirty = true;
			this._labelsDirty = true;
			this._dirtyCells.clear();
		} else if (typeof indices === "number") {
			this._dirtyCells.add(indices);
		} else {
			for (const idx of indices) this._dirtyCells.add(idx);
		}
		this._invalidLayers |= RENDER_LAYERS.STATIC | RENDER_LAYERS.DYNAMIC;
	},

	invalidate: function (layers = RENDER_LAYERS.ALL) {
		this._invalidLayers |= layers;
		if (layers & (RENDER_LAYERS.STATIC | RENDER_LAYERS.BACKGROUND)) {
			this._gridDirty = true;
			this._paletteDirty = true;
		}
		if (layers & RENDER_LAYERS.LABELS) {
			this._labelsDirty = true;
		}
	},

	invalidateUnitFlagSprites: function () {
		this._uploadedFlagSrcs.clear();
		this._glRenderer?.flagAtlas.clear();
		this._paletteDirty = true;
		this.requestRender(RENDER_LAYERS.ALL);
	},

	requestRender: function (layers = RENDER_LAYERS.ALL) {
		if (layers) this.invalidate(layers);
		if (this._disposed || this._rafId !== null) return;
		this._rafId = requestAnimationFrame(() => {
			this._rafId = null;
			if (!this._disposed) this.render();
		});
	},

	_update: function () {
		this._gridDirty = true;
		this._paletteDirty = true;
		this._labelsDirty = true;
		this._forceRender = false;
		this.render();
	},

	/**
	 * Apply a binary frame straight from the Rust/WASM worker with zero allocations.
	 */
	applyWasmFrame: function (frame) {
		const now = performance.now();
		if (this._lastSnapshotMs > 0) {
			const dt = now - this._lastSnapshotMs;
			if (dt > 5 && dt < 400) {
				this._snapshotIntervalMs = this._snapshotIntervalMs * 0.7 + dt * 0.3;
			}
		}
		this._lastSnapshotMs = now;

		this._wasmUnits = frame.units || null;
		this._wasmBattles = frame.battles || null;
		this._wasmBombs = frame.bombs || null;
		this._wasmExplosions = frame.explosions || null;
		this._wasmPlans = frame.plans || null;

		if (this._glRenderer) {
			if (frame.fullGridSync) {
				this._gridDirty = true;
				this._labelsDirty = true;
			} else if (frame.dirtyPairs?.length) {
				this._syncSideLookup();
				this._glRenderer.applyDirtyCells(
					frame.dirtyPairs,
					worldControlMap,
					this._countrySideMap,
					borderFadeEnabled,
				);
				if (now - this._lastLabelRefreshMs > 600) {
					this._labelsDirty = true;
				}
			}
			if (frame.units) {
				const liveGarrisons =
					this._liveWorld?.enabled &&
					gameMode !== "EDITOR" &&
					gameMode !== "EDITOR_TEST";
				this._glRenderer.uploadUnits(
					liveGarrisons
						? this._liveWorld.mergeWithWasmUnits(frame.units)
						: frame.units,
				);
			}
			if (
				frame.coarseOverlay?.length &&
				frame.coarseW > 0 &&
				frame.coarseH > 0
			) {
				this._glRenderer.uploadCoarseOverlay(
					frame.coarseW,
					frame.coarseH,
					frame.coarseOverlay,
				);
			}
		}
		this._invalidLayers |= RENDER_LAYERS.DYNAMIC;
	},

	clearWasmFrame: function () {
		this._wasmUnits = null;
		this._wasmBattles = null;
		this._wasmBombs = null;
		this._wasmExplosions = null;
		this._wasmPlans = null;
		this._pocketCallouts = [];
		this._airWings = [];
		this._flakPuffs = [];
		this._glRenderer?.clearCoarseOverlay?.();
		this._gridDirty = true;
		this._labelsDirty = true;
	},

	/** Attach the live-world controller so peacetime garrisons and border crises render seamlessly. */
	setLiveWorldOverlay: function (liveWorldInstance) {
		this._liveWorld = liveWorldInstance || null;
		this._invalidLayers |= RENDER_LAYERS.DYNAMIC | RENDER_LAYERS.OVERLAYS;
	},

	/** Update puppet -> overlord diplomacy map and invalidate the WebGL country palette immediately. */
	setDiplomacyOverlay: function (overlordByCountry) {
		this._diplomacyRev = (this._diplomacyRev || 0) + 1;
		this._paletteDirty = true;
		this._glRenderer?.setDiplomacyOverlay?.(overlordByCountry);
		this._invalidLayers |= RENDER_LAYERS.STATIC | RENDER_LAYERS.OVERLAYS;
	},

	/** Hit-test an active diplomatic crisis flashpoint marker near a clicked coordinate. */
	findCrisisAtLatLng: function (latlng) {
		if (!this._map || !latlng || !this._liveWorld?.enabled) return null;
		const crises = this._liveWorld.getCrises?.() || [];
		if (!crises.length) return null;
		const clickPt = this._map.latLngToContainerPoint(
			mapRuntime.latLng(latlng.lat, latlng.lng),
		);
		let best = null;
		let bestDistSq = 22 * 22;
		for (const c of crises) {
			if (!Number.isFinite(c.borderLat) || !Number.isFinite(c.borderLng))
				continue;
			const pt = this._map.latLngToContainerPoint(
				mapRuntime.latLng(c.borderLat, c.borderLng),
			);
			const d2 = (pt.x - clickPt.x) ** 2 + (pt.y - clickPt.y) ** 2;
			if (d2 <= bestDistSq) {
				bestDistSq = d2;
				best = c;
			}
		}
		return best;
	},

	addPocketWipeCallout: function (info) {
		if (!info || !Number.isFinite(info.lat) || !Number.isFinite(info.lng)) {
			return;
		}
		if (!this._pocketCallouts) this._pocketCallouts = [];
		this._pocketCallouts.push({
			lat: info.lat,
			lng: info.lng,
			capturedMen: Math.max(0, Math.round(info.capturedMen || 0)),
			bornAt: performance.now(),
		});
		if (this._pocketCallouts.length > 6) {
			this._pocketCallouts.splice(0, this._pocketCallouts.length - 6);
		}
		this.requestRender(RENDER_LAYERS.OVERLAYS);
	},

	findBattleAtLatLng: function (latlng) {
		if (!this._map || !latlng) return null;
		const clickPt = this._map.latLngToContainerPoint(
			mapRuntime.latLng(latlng.lat, latlng.lng),
		);
		const hitRadiusSq = 28 * 28;
		let best = null;
		let bestDistSq = hitRadiusSq;

		if (this._wasmBattles?.length) {
			const arr = this._wasmBattles;
			for (let i = 0; i < arr.length; i += 4) {
				const lng = arr[i];
				const lat = arr[i + 1];
				const participants = arr[i + 2];
				const sideMask = arr[i + 3];
				const pt = this._map.latLngToContainerPoint(
					mapRuntime.latLng(lat, lng),
				);
				const dx = pt.x - clickPt.x;
				const dy = pt.y - clickPt.y;
				const d2 = dx * dx + dy * dy;
				if (d2 <= bestDistSq) {
					bestDistSq = d2;
					best = { lng, lat, participants, sideMask };
				}
			}
			return best;
		}
		if (activeBattles?.length) {
			for (let i = 0; i < activeBattles.length; i++) {
				const b = activeBattles[i];
				const pt = this._map.latLngToContainerPoint(
					mapRuntime.latLng(b.lat, b.lng),
				);
				const dx = pt.x - clickPt.x;
				const dy = pt.y - clickPt.y;
				const d2 = dx * dx + dy * dy;
				if (d2 <= bestDistSq) {
					bestDistSq = d2;
					best = {
						lng: b.lng,
						lat: b.lat,
						participants: b.participants || 4,
						sideMask: 0,
					};
				}
			}
		}
		return best;
	},

	inspectBattleCluster: function (battle) {
		if (!battle) return null;
		const nom = CONFIG.UNIT_TO_SOLDIER_RATIO || 500;
		const radiusDeg = 1.15;
		const radiusSq = radiusDeg * radiusDeg;
		const sideBuckets = new Map();

		const addUnitSample = (side, cid, kind, orgPct, encircled, personnel) => {
			let bucket = sideBuckets.get(side);
			if (!bucket) {
				bucket = {
					sideIndex: side,
					color: (sideColors[side] || "rgba(210,190,140,1)").replace(
						rgbaRe,
						"1)",
					),
					divisions: 0,
					personnel: 0,
					infantry: 0,
					armor: 0,
					artillery: 0,
					amphibious: 0,
					orgSum: 0,
					encircledCount: 0,
					countryPersonnel: new Map(),
				};
				sideBuckets.set(side, bucket);
			}
			bucket.divisions++;
			bucket.personnel += personnel;
			if (kind === 1) bucket.armor++;
			else if (kind === 2) bucket.artillery++;
			else if (kind === 3) bucket.amphibious++;
			else bucket.infantry++;
			bucket.orgSum += orgPct;
			if (encircled) bucket.encircledCount++;
			if (cid > 0) {
				bucket.countryPersonnel.set(
					cid,
					(bucket.countryPersonnel.get(cid) || 0) + personnel,
				);
			}
		};

		if (this._wasmUnits?.length) {
			const f32 = this._wasmUnits;
			const u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
			for (let i = 0; i < f32.length; i += 6) {
				const lng = f32[i + 2];
				const lat = f32[i + 3];
				const dLat = lat - battle.lat;
				const dLng = lng - battle.lng;
				if (dLat * dLat + dLng * dLng > radiusSq) continue;
				const bits = u32[i + 4];
				const cid = bits & 0xffff;
				const side = (bits >>> 16) & 0xf;
				const flags = (bits >>> 20) & 0x7f;
				const kind = (bits >>> 27) & 0x3;
				const orgTier = (bits >>> 29) & 0x7;
				const orgPct = Math.round((orgTier / 7) * 100);
				const encircled = (flags & 2) !== 0;
				const personnel = Math.max(1, Math.round(f32[i + 5] * nom));
				addUnitSample(side, cid, kind, orgPct, encircled, personnel);
			}
		} else if (units?.length) {
			for (let i = 0; i < units.length; i++) {
				const u = units[i];
				const dLat = u.lat - battle.lat;
				const dLng = u.lng - battle.lng;
				if (dLat * dLat + dLng * dLng > radiusSq) continue;
				addUnitSample(
					u.sideIndex ?? 0,
					u.countryId || u.sovereignId || 0,
					u.kind ?? 0,
					u.org ?? 100,
					Boolean(u.isEncircled),
					Math.max(1, Math.round(u.personnel || nom)),
				);
			}
		}

		const engagedSides = [];
		for (const b of sideBuckets.values()) {
			let primaryCountryId = 0;
			let topPers = -1;
			for (const [cid, pers] of b.countryPersonnel.entries()) {
				if (pers > topPers) {
					topPers = pers;
					primaryCountryId = cid;
				}
			}
			const meta =
				primaryCountryId > 0 ? countryMetadata?.[primaryCountryId - 1] : null;
			engagedSides.push({
				sideIndex: b.sideIndex,
				color: b.color,
				divisions: b.divisions,
				personnel: b.personnel,
				infantry: b.infantry,
				armor: b.armor,
				artillery: b.artillery,
				amphibious: b.amphibious,
				avgOrg: b.divisions > 0 ? Math.round(b.orgSum / b.divisions) : 0,
				encircledCount: b.encircledCount,
				primaryCountryId,
				primaryCountryName:
					meta?.name || `Side ${String.fromCharCode(65 + b.sideIndex)}`,
			});
		}
		engagedSides.sort((a, b) => b.personnel - a.personnel);

		// Sample terrain, river & urban modifiers at battle epicenter
		const idx = getGridIndex(battle.lat, battle.lng);
		const isMountain = idx >= 0 && terrainMask ? terrainMask[idx] >= 1 : false;
		const isRiver = idx >= 0 && riverMask ? riverMask[idx] > 0 : false;
		let cityName = "";
		const cityList = activeTheaterCities?.length ? activeTheaterCities : cities;
		if (cityList?.length) {
			let bestCityDist = 0.45 * 0.45;
			for (let i = 0; i < cityList.length; i++) {
				const c = cityList[i];
				const dLat = c.lat - battle.lat;
				const dLng = c.lng - battle.lng;
				const d2 = dLat * dLat + dLng * dLng;
				if (d2 < bestCityDist) {
					bestCityDist = d2;
					cityName = c.name || "";
				}
			}
		}
		const hasEncirclement = engagedSides.some((s) => s.encircledCount > 0);
		return {
			lat: battle.lat,
			lng: battle.lng,
			sides: engagedSides,
			modifiers: {
				mountains: isMountain,
				river: isRiver,
				cityName,
				encirclement: hasEncirclement,
			},
		};
	},

	_syncSideLookup: function () {
		let key = "";
		for (let s = 0; s < sides.length; s++) {
			key += `${s}:`;
			const list = sides[s];
			if (list) {
				for (let i = 0; i < list.length; i++) key += `${list[i].id},`;
			}
			key += "|";
		}
		if (key === this._sideKey) return false;
		this._sideKey = key;
		this._countrySideMap.fill(-1);
		for (let s = 0; s < sides.length; s++) {
			const list = sides[s];
			if (!list) continue;
			for (let i = 0; i < list.length; i++) {
				const id = list[i]?.id;
				if (id > 0 && id < this._countrySideMap.length) {
					this._countrySideMap[id] = s;
				}
			}
		}
		this._paletteDirty = true;
		return true;
	},

	_syncFlagsToAtlas: function (isWar) {
		if (!this._glRenderer || !countryMetadata) return;
		const atlas = this._glRenderer.flagAtlas;
		const allianceFlags =
			allianceViewEnabled && this._allianceCache?.flagMetaByRoot;
		const keyById = allianceViewEnabled && this._allianceCache?.keyById;

		// During war, ensure all participating countries' flags are uploaded first;
		// in FLAG view, upload all countries' flags.
		const uploadMeta = (meta) => {
			if (!meta?.id || meta.id <= 0 || meta.id >= 2048) return;
			const root = keyById ? keyById[meta.id] : 0;
			const resolvedMeta = allianceFlags?.[root] || meta;
			const img = resolveRenderFlag(resolvedMeta, () => {
				if (!this._disposed) this.requestRender(RENDER_LAYERS.DYNAMIC);
			});
			if (!img) return;
			const srcKey =
				img instanceof HTMLImageElement
					? img.currentSrc || img.src || "img"
					: `canvas:${resolvedMeta.id}:${resolvedMeta.flagVersion || 0}`;
			if (this._uploadedFlagSrcs.get(meta.id) === srcKey) return;
			if (
				img instanceof HTMLImageElement &&
				(!img.complete || img.naturalWidth === 0)
			) {
				return;
			}
			if (atlas.upload(meta.id, img)) {
				this._uploadedFlagSrcs.set(meta.id, srcKey);
			}
		};

		if (
			viewMode === "FLAG" ||
			(this._liveWorld?.enabled &&
				showUnitsVisually &&
				gameMode !== "EDITOR" &&
				gameMode !== "EDITOR_TEST")
		) {
			for (let i = 0; i < countryMetadata.length; i++) {
				uploadMeta(countryMetadata[i]);
			}
		} else if (isWar) {
			for (let s = 0; s < sides.length; s++) {
				const list = sides[s];
				if (!list) continue;
				for (let i = 0; i < list.length; i++) {
					const meta = countryMetadata[list[i].id - 1];
					if (meta) uploadMeta(meta);
				}
			}
		} else if (units?.length) {
			for (let i = 0; i < units.length; i++) {
				const cid = units[i].countryId || units[i].sovereignId || 0;
				const meta = cid > 0 ? countryMetadata[cid - 1] : null;
				if (meta) uploadMeta(meta);
			}
		}
	},

	_syncEditorUnitsToGpu: function () {
		if (!this._glRenderer) return;
		const list = units || [];
		const n = list.length;
		if (n === 0) {
			this._glRenderer.uploadUnits(new Float32Array(0));
			return;
		}
		const needed = n * 6;
		if (this._editorUnitScratch.length < needed) {
			const buf = new ArrayBuffer(Math.max(needed, 256 * 6) * 4);
			this._editorUnitScratch = new Float32Array(buf);
			this._editorUnitView = new Uint32Array(buf);
		}
		const f32 = this._editorUnitScratch;
		const u32 = this._editorUnitView;
		for (let i = 0; i < n; i++) {
			const u = list[i];
			const off = i * 6;
			f32[off] = u.lng;
			f32[off + 1] = u.lat;
			f32[off + 2] = u.lng;
			f32[off + 3] = u.lat;
			const cid = (u.countryId || u.sovereignId || 0) & 0xffff;
			const side = (u.sideIndex ?? 0) & 0xf;
			const flags = (u.isAtSea ? 1 : 0) | (u.isEncircled ? 2 : 0);
			u32[off + 4] = cid | (side << 16) | (flags << 20);
			f32[off + 5] = 1.0;
		}
		this._glRenderer.uploadUnits(f32.subarray(0, needed));
	},

	/**
	 * Timelapse replay: draw `view` ({ ctrl, holder, land, dom, sideMap }) instead of the
	 * live maps until called with null. Units and battle markers are hidden meanwhile.
	 */
	setReplayView: function (view) {
		this._replayView = view || null;
		this._replayFullUpload = Boolean(view);
		this._gridDirty = true;
		this._labelsDirty = true;
		this.requestRender(RENDER_LAYERS.ALL);
	},

	/** Incremental replay update: `[cell, owner, ...]` pairs already applied to the view. */
	applyReplayPairs: function (pairs) {
		const view = this._replayView;
		if (!view || !pairs?.length) return;
		if (this._replayFullUpload || !this._glRenderer) {
			this._replayFullUpload = true;
			return;
		}
		this._glRenderer.applyDirtyCells(pairs, view.ctrl, view.sideMap, false);
	},

	/** Canvases that make up a frame, bottom first (for compositing a recording). */
	getCaptureCanvases: function () {
		return [this._glRenderer?.canvas, this._container].filter(Boolean);
	},

	render: function () {
		if (this._disposed || !this._map) return;
		const _r0 = window.__perf?.active ? performance.now() : 0;

		const replay = this._replayView || null;
		const isWar =
			Boolean(replay) ||
			gameState === "SIMULATING" ||
			gameState === "WAR_OVER" ||
			(godModeActive && preGodModeState === "SIMULATING");
		const usingWasmBuffers = Boolean(this._wasmUnits && isWar && !replay);

		this._syncSideLookup();

		if (_allianceCacheDirty || !this._allianceCache) {
			this._allianceCache = buildAllianceMaps();
			clearAllianceCacheDirty();
			this._paletteDirty = true;
		}

		// Sync WebGL2 map state
		if (this._glRenderer && worldControlMap && landMask && gridWidth > 0) {
			let puppetHash = 0;
			if (countryMetadata) {
				for (let i = 0; i < countryMetadata.length; i++) {
					const ov = countryMetadata[i]?.overlordId | 0;
					if (ov > 0) puppetHash = (puppetHash * 31 + (i + 1) * 2048 + ov) | 0;
				}
			}
			const paletteKey = [
				allianceViewEnabled ? 1 : 0,
				countryMetadata?.length || 0,
				this._sideKey,
				this._diplomacyRev || 0,
				puppetHash,
			].join("|");
			if (this._paletteDirty || this._paletteKey !== paletteKey) {
				this._paletteKey = paletteKey;
				this._paletteDirty = false;
				this._glRenderer.updatePalette(
					countryMetadata || [],
					sideColors,
					sides,
					gridWidth,
					gridHeight,
					allianceViewEnabled,
					this._allianceCache?.keyById || null,
					this._allianceCache?.colorByRoot || null,
				);
			}

			this._syncFlagsToAtlas(isWar);

			// Full grid upload on load / reset / mode switch; sub-rect upload for editor paint
			if (replay) {
				if (this._replayFullUpload) {
					this._replayFullUpload = false;
					this._gridDirty = true;
					this._dirtyCells.clear();
					this._glRenderer.uploadFullGrid(
						gridWidth,
						gridHeight,
						replay.ctrl,
						replay.holder,
						replay.land,
						replay.dom,
						terrainMask,
						true,
						replay.sideMap,
						null,
					);
				}
			} else if (
				this._gridDirty ||
				this._forceRender ||
				this._gridSourceRef !== worldControlMap ||
				this._gridWasWar !== isWar
			) {
				this._gridDirty = false;
				this._forceRender = false;
				this._gridSourceRef = worldControlMap;
				this._gridWasWar = isWar;
				this._dirtyCells.clear();
				this._glRenderer.uploadFullGrid(
					gridWidth,
					gridHeight,
					worldControlMap,
					isWar ? primaryOccupierMap : null,
					landMask,
					isWar ? dominantSideMap : null,
					terrainMask,
					isWar,
					this._countrySideMap,
					dmzMask?.length === gridWidth * gridHeight ? dmzMask : null,
					deJureMap?.length === gridWidth * gridHeight ? deJureMap : null,
				);
			} else if (this._dirtyCells.size > 0) {
				this._glRenderer.refreshCells(
					this._dirtyCells,
					worldControlMap,
					isWar ? primaryOccupierMap : null,
					landMask,
					isWar ? dominantSideMap : null,
					terrainMask,
					isWar,
					this._countrySideMap,
					dmzMask?.length === gridWidth * gridHeight ? dmzMask : null,
					deJureMap?.length === gridWidth * gridHeight ? deJureMap : null,
				);
				this._dirtyCells.clear();
			}

			// Decay capture flash pixels at ~30 Hz
			const now = performance.now();
			if (isWar && borderFadeEnabled && now - this._lastFadeDecayMs >= 32) {
				this._lastFadeDecayMs = now;
				this._glRenderer.decayFades(14);
			}

			// Upload non-WASM units (standing peacetime garrisons in live mode, or editor units)
			if (!usingWasmBuffers && !replay) {
				if (
					this._liveWorld?.enabled &&
					gameMode !== "EDITOR" &&
					gameMode !== "EDITOR_TEST"
				) {
					this._glRenderer.uploadUnits(this._liveWorld.getPackedGarrisons());
				} else {
					this._syncEditorUnitsToGpu();
				}
			}

			// Upload instanced cities, battles, explosions
			const zoom = this._map.getZoom();
			const cityList =
				!this._liveWorld?.enabled && isWar && activeTheaterCities?.length
					? activeTheaterCities
					: cities;
			let battlesBuf = usingWasmBuffers ? this._wasmBattles : null;
			if (!battlesBuf && activeBattles?.length && !replay) {
				battlesBuf = new Float32Array(activeBattles.length * 4);
				for (let i = 0; i < activeBattles.length; i++) {
					const b = activeBattles[i];
					battlesBuf[i * 4] = b.lng;
					battlesBuf[i * 4 + 1] = b.lat;
					battlesBuf[i * 4 + 2] = b.participants || 4;
					battlesBuf[i * 4 + 3] = 1;
				}
			}
			let explosionsBuf = usingWasmBuffers ? this._wasmExplosions : null;
			if (!explosionsBuf && explosions?.length && !replay) {
				explosionsBuf = new Float32Array(explosions.length * 4);
				for (let i = 0; i < explosions.length; i++) {
					const e = explosions[i];
					explosionsBuf[i * 4] = e.lng;
					explosionsBuf[i * 4 + 1] = e.lat;
					explosionsBuf[i * 4 + 2] = e.life ?? 0.5;
					explosionsBuf[i * 4 + 3] = e.maxRadius || 28;
				}
			}
			this._glRenderer.uploadFx(
				cityList || [],
				battlesBuf,
				explosionsBuf,
				zoom,
				showNonCapitalCities,
				showBattleIndicators && isWar,
			);

			// Smooth GPU unit interpolation between worker snapshots
			let interpAlpha = 1.0;
			if (usingWasmBuffers && !isPaused && this._lastSnapshotMs > 0) {
				const elapsed = now - this._lastSnapshotMs;
				interpAlpha = Math.max(
					0,
					Math.min(1, elapsed / Math.max(16, this._snapshotIntervalMs)),
				);
			}
			this._lastInterpAlpha = interpAlpha;

			const seasonPhase = gameTimeDate
				? (((gameTimeDate.month || 6) - 1) * 30.4375 +
						(gameTimeDate.day || 15)) /
					365.25
				: 0.45;
			const sunLon = ((((now * 0.01) % 360) + 540) % 360) - 180;

			this._glRenderer.render(
				{
					isWar,
					flagView: viewMode === "FLAG",
					mountainsEnabled,
					disableGradient: disableCountryGradient,
					borderFadeEnabled,
					showUnits: showUnitsVisually && !replay,
					editingCountryId: editingCountryId || -1,
					hoverCountryId: this._hoverCountryId,
					gridRes: CONFIG.GRID_RES,
					worldWidthDeg: worldWidthDeg || 360,
					worldHeightDeg: worldHeightDeg || 180,
					mapMode: mapMode ?? 0,
					weatherEnabled: weatherEnabled !== false,
					seasonPhase,
					dayNightEnabled: Boolean(dayNightEnabled),
					sunLon,
				},
				interpAlpha,
			);
		}

		// Update zoom- & frontline-reactive spatial battlefield audio (~8 Hz)
		const audioNow = performance.now();
		if (audioNow - (this._lastSoundscapeMs || 0) >= 120) {
			this._lastSoundscapeMs = audioNow;
			const battleCount = usingWasmBuffers
				? Math.floor((this._wasmBattles?.length || 0) / 4)
				: activeBattles?.length || 0;
			const unitCount = usingWasmBuffers
				? Math.floor((this._wasmUnits?.length || 0) / 6)
				: units?.length || 0;
			updateBattlefieldSoundscape({
				isWar,
				isPaused,
				zoom: this._map.getZoom(),
				simSpeed: simSpeed || 1,
				activeBattles: battleCount,
				unitsCount: unitCount,
			});
		}

		// Pass 2: Lightweight 2D overlay (labels, cities, missiles, admin-1, editor frame, cinematic HUD)
		this._renderOverlay(isWar, usingWasmBuffers);

		this._invalidLayers = RENDER_LAYERS.NONE;

		if (_r0) {
			window.__perf.render =
				(window.__perf.render || 0) + (performance.now() - _r0);
		}
	},

	_renderOverlay: function (isWar, usingWasmBuffers) {
		if (!this._container || !this._map) return;
		this._resizeOverlay();
		const ctx = this._container.getContext("2d");
		if (!ctx) return;
		const dpr = this._dpr || 1;
		const width = this._cssWidth;
		const height = this._cssHeight;

		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this._container.width, this._container.height);

		// In cinematic recording / capture mode, composite WebGL map directly onto _container
		if ((cinematicMode || this._isCapturing) && this._glRenderer?.canvas) {
			ctx.drawImage(
				this._glRenderer.canvas,
				0,
				0,
				this._container.width,
				this._container.height,
			);
		}

		ctx.save();
		ctx.scale(dpr, dpr);

		const project = (lat, lng) =>
			this._map.latLngToContainerPoint(mapRuntime.latLng(lat, lng));
		const zoom = this._map.getZoom();
		const mapSize = this._map.getSize();
		const viewBounds = this._map.getBounds();
		const viewportKey = `${Math.round(zoom * 100)}:${Math.round(this._map.getCenter().lat * 100)}:${Math.round(this._map.getCenter().lng * 100)}:${width}x${height}`;

		// Reference image overlay above terrain when enabled in Editor
		if (
			refAboveTerrain &&
			referenceImageUrl &&
			referenceOverlay?.image?.complete &&
			referenceOverlay?.bounds
		) {
			const sw = project(
				referenceOverlay.bounds.getSouth(),
				referenceOverlay.bounds.getWest(),
			);
			const ne = project(
				referenceOverlay.bounds.getNorth(),
				referenceOverlay.bounds.getEast(),
			);
			ctx.save();
			ctx.globalAlpha = refOpacity ?? 0.5;
			ctx.drawImage(
				referenceOverlay.image,
				sw.x,
				ne.y,
				ne.x - sw.x,
				sw.y - ne.y,
			);
			ctx.restore();
		}

		// Custom world bounds frame in Editor
		if (
			(gameMode === "EDITOR" || gameMode === "EDITOR_TEST") &&
			(worldWidthDeg < 360 || worldHeightDeg < 180)
		) {
			const hw = worldWidthDeg * 0.5;
			const hh = worldHeightDeg * 0.5;
			const tl = project(hh, -hw);
			const br = project(-hh, hw);
			ctx.save();
			ctx.strokeStyle = "rgba(232, 198, 128, 0.7)";
			ctx.lineWidth = 1.5;
			ctx.setLineDash([6, 4]);
			ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
			ctx.restore();
		}

		// Optional Admin-1 subdivision borders
		if (
			showAdminRegions &&
			!cinematicMode &&
			gameMode !== "EDITOR" &&
			gameMode !== "EDITOR_TEST" &&
			worldWidthDeg === 360 &&
			worldHeightDeg === 180
		) {
			drawAdminRegions.call(this, {
				allowedCountryCodes: currentScenarioContext?.theater?.countryCodes,
				ctx,
				project,
				viewBounds,
				currentZoom: zoom,
				viewportKey,
				mapSize,
				enabled: true,
				isWar,
				isCustomTerrain,
				onReady: () => {
					if (!this._disposed) this.requestRender(RENDER_LAYERS.OVERLAYS);
				},
			});
		}

		// Autonomous HOI4 AI Operational Spearhead & Pincer battleplan arrows
		if (isWar && showWarPlans && this._wasmPlans?.length) {
			this._drawAiSpearheads(ctx, project, width, height);
		}

		// Active missile/bomb trajectories & living Air War / Naval convoy wakes
		if (isWar) {
			this._drawNavalWakes(ctx, project, width, height, usingWasmBuffers);
			this._drawAirPatrols(ctx, project, width, height, zoom, usingWasmBuffers);
			this._drawBombs(ctx, project, usingWasmBuffers);
		}

		const occupiedBoxes = [];

		// Country name labels
		if (showCountryLabels && countryMetadata?.length && worldControlMap) {
			if (this._labelsDirty || this._labelAnchors.length === 0) {
				this._labelsDirty = false;
				this._lastLabelRefreshMs = performance.now();
				this._labelAnchors = computeLabelAnchors(
					worldControlMap,
					isWar ? primaryOccupierMap : null,
					landMask,
					gridWidth,
					gridHeight,
					isWar,
					CONFIG.GRID_RES,
					countryMetadata.length,
				);
			}
			this._drawCountryLabels(ctx, project, width, height, occupiedBoxes);
		}

		// City names when zoomed in
		if (zoom >= 5 && cities?.length) {
			this._drawCityLabels(
				ctx,
				project,
				zoom,
				width,
				height,
				isWar,
				occupiedBoxes,
				Boolean(this._liveWorld?.enabled),
			);
		}

		// Unit cluster stack badges (+N) when zoomed out
		if (showUnitsVisually && !this._replayView && this._glRenderer) {
			this._drawUnitStackBadges(ctx, project, zoom, width, height);
		}

		// Live-world brewing border crisis markers
		if (
			!this._replayView &&
			!cinematicMode &&
			gameMode !== "EDITOR" &&
			gameMode !== "EDITOR_TEST" &&
			this._liveWorld?.enabled
		) {
			this._drawCrisisMarkers(ctx, project, zoom, width, height);
		}

		// Theater frontline strength plaques when zoomed out (hide noisy 1K pills at tactical zoom)
		if (isWar && !hideCurvedLabels && zoom < 6.8) {
			this._drawFrontSoldierCounts(
				ctx,
				project,
				width,
				height,
				usingWasmBuffers,
				occupiedBoxes,
			);
		}

		// Subtle live rings around active cut-off pockets currently closing
		if (isWar && showUnitsVisually && usingWasmBuffers && !cinematicMode) {
			const hasActivePocket = this._drawActivePocketMarkers(
				ctx,
				project,
				zoom,
				width,
				height,
			);
			if (hasActivePocket && !this._disposed) {
				this.requestRender(RENDER_LAYERS.OVERLAYS);
			}
		}

		// Floating Pocket Wipe operational callouts (pinned directly to pocket ground zero)
		if (isWar && this._pocketCallouts?.length) {
			const stillAlive = this._drawPocketCallouts(ctx, project, width, height);
			if (stillAlive && !this._disposed) {
				this.requestRender(RENDER_LAYERS.OVERLAYS);
			}
		}

		// Cinematic recording casualty overlay
		if (isWar && cinematicMode) {
			this.drawCasualtiesOnCanvas(ctx);
		}

		ctx.restore();
	},

	_drawCrisisMarkers: function (ctx, project, zoom, width, height) {
		const crises = this._liveWorld?.getCrises?.();
		if (!crises?.length) return;
		const now = performance.now();
		const pulse = 0.5 + 0.5 * Math.sin(now * 0.0045);
		ctx.save();
		for (const c of crises) {
			if (!Number.isFinite(c.borderLat) || !Number.isFinite(c.borderLng))
				continue;
			const pt = project(c.borderLat, c.borderLng);
			if (pt.x < -80 || pt.x > width + 80 || pt.y < -80 || pt.y > height + 80) {
				continue;
			}
			const isUltimatum = c.stage === "ULTIMATUM";
			const isBuildup = c.stage === "BUILDUP";
			const isSeparatist = Boolean(c.isSeparatist);
			const pct = Math.max(0, Math.min(1, (c.progress || 0) / 100));
			const strokeCol = isSeparatist
				? isUltimatum
					? "rgba(244, 78, 56, 0.98)"
					: "rgba(238, 128, 58, 0.94)"
				: isUltimatum
					? "rgba(236, 98, 64, 0.95)"
					: isBuildup
						? "rgba(232, 178, 66, 0.92)"
						: "rgba(212, 184, 118, 0.78)";
			const glowCol = isSeparatist
				? `rgba(238, 92, 54, ${0.18 + pulse * 0.26})`
				: isUltimatum
					? `rgba(236, 98, 64, ${0.14 + pulse * 0.22})`
					: `rgba(232, 178, 66, ${0.1 + pulse * 0.16})`;

			// Outer pulsing tension halo
			const r = isUltimatum || isSeparatist ? 13 : 11;
			ctx.beginPath();
			ctx.arc(pt.x, pt.y, r + 4 + pulse * 5, 0, Math.PI * 2);
			ctx.fillStyle = glowCol;
			ctx.fill();

			// Dark brass circular plate
			ctx.beginPath();
			ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
			ctx.fillStyle = isSeparatist
				? "rgba(30, 14, 14, 0.92)"
				: "rgba(18, 20, 24, 0.88)";
			ctx.fill();
			ctx.lineWidth = 1.4;
			ctx.strokeStyle = isSeparatist
				? "rgba(236, 122, 72, 0.62)"
				: "rgba(196, 166, 102, 0.45)";
			ctx.stroke();

			// Escalation progress ring
			ctx.beginPath();
			ctx.arc(
				pt.x,
				pt.y,
				r - 0.5,
				-Math.PI / 2,
				-Math.PI / 2 + pct * Math.PI * 2,
			);
			ctx.lineWidth = 2.4;
			ctx.strokeStyle = strokeCol;
			ctx.stroke();

			// Crisp exclamation/rebel star glyph inside
			ctx.fillStyle = isSeparatist
				? "#ffccb8"
				: isUltimatum
					? "#ffd7cc"
					: "#f4e2b8";
			ctx.font = "700 11px 'IBM Plex Mono', monospace";
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillText(
				isSeparatist ? "*" : "!",
				pt.x,
				pt.y + (isSeparatist ? 2 : 0.5),
			);

			// Compact caption below when zoomed in, at ultimatum stage, or separatist unrest
			if (zoom >= 3.2 || isUltimatum || isSeparatist) {
				const tag = isSeparatist
					? `${c.aggressorName} Uprising ${Math.round(pct * 100)}%`
					: `${c.aggressorName}–${c.targetName} ${Math.round(pct * 100)}%`;
				ctx.font = "600 10px 'Inter', system-ui, sans-serif";
				const tw = ctx.measureText(tag).width + 10;
				const py = pt.y + r + 11;
				ctx.fillStyle = "rgba(14, 16, 20, 0.84)";
				ctx.strokeStyle = strokeCol;
				ctx.lineWidth = 1;
				ctx.beginPath();
				ctx.roundRect(pt.x - tw * 0.5, py - 8, tw, 16, 3);
				ctx.fill();
				ctx.stroke();
				ctx.fillStyle = "#efe6d0";
				ctx.fillText(tag, pt.x, py + 0.5);
			}
		}
		ctx.restore();
	},

	_drawAiSpearheads: function (ctx, project, width, height) {
		const plans = this._wasmPlans;
		if (!plans?.length) return;
		const dashOffset = -(performance.now() * 0.028) % 28;
		ctx.save();
		ctx.lineCap = "round";
		ctx.lineJoin = "round";

		for (let i = 0; i + 7 < plans.length; i += 8) {
			const side = Math.round(plans[i]);
			const kind = Math.round(plans[i + 1]);
			const p0 = project(plans[i + 3], plans[i + 2]);
			const pm = project(plans[i + 5], plans[i + 4]);
			const p1 = project(plans[i + 7], plans[i + 6]);

			// Skip arrows fully outside viewport
			const minX = Math.min(p0.x, pm.x, p1.x);
			const maxX = Math.max(p0.x, pm.x, p1.x);
			const minY = Math.min(p0.y, pm.y, p1.y);
			const maxY = Math.max(p0.y, pm.y, p1.y);
			if (maxX < -60 || minX > width + 60 || maxY < -60 || minY > height + 60) {
				continue;
			}
			const span = Math.hypot(p1.x - p0.x, p1.y - p0.y);
			if (span < 18) continue;

			const baseColor = sideColors[side] || "rgba(216, 178, 92, 1)";
			const ribbonFill = baseColor.replace(
				rgbaRe,
				kind === 0 ? "0.34)" : "0.24)",
			);
			const solidColor = baseColor.replace(rgbaRe, "0.92)");
			const ribbonW =
				kind === 0
					? Math.min(14, Math.max(7, span * 0.055))
					: Math.min(9, Math.max(5, span * 0.038));

			// Compute quadratic control point so curve passes smoothly near pm
			const ctrlX = 2 * pm.x - 0.5 * (p0.x + p1.x);
			const ctrlY = 2 * pm.y - 0.5 * (p0.y + p1.y);

			// Tangent at endpoint for crisp HOI4 spearhead arrowhead
			let tx = p1.x - ctrlX;
			let ty = p1.y - ctrlY;
			const tLen = Math.hypot(tx, ty) || 1;
			tx /= tLen;
			ty /= tLen;
			const headLen =
				kind === 0
					? Math.max(13, ribbonW * 1.45)
					: Math.max(10, ribbonW * 1.35);
			const headHalfW = kind === 0 ? ribbonW * 0.95 : ribbonW * 0.88;
			const tipBaseX = p1.x - tx * (headLen * 0.72);
			const tipBaseY = p1.y - ty * (headLen * 0.72);

			// Dark casing under-stroke for cartographic readability
			ctx.strokeStyle = "rgba(10, 12, 16, 0.52)";
			ctx.lineWidth = ribbonW + 3;
			ctx.setLineDash([]);
			ctx.beginPath();
			ctx.moveTo(p0.x, p0.y);
			ctx.quadraticCurveTo(ctrlX, ctrlY, tipBaseX, tipBaseY);
			ctx.stroke();

			// Translucent faction-colored corridor body
			ctx.strokeStyle = ribbonFill;
			ctx.lineWidth = ribbonW;
			ctx.beginPath();
			ctx.moveTo(p0.x, p0.y);
			ctx.quadraticCurveTo(ctrlX, ctrlY, tipBaseX, tipBaseY);
			ctx.stroke();

			// Animated marching brass/ivory thrust centerline
			ctx.strokeStyle =
				kind === 0 ? "rgba(248, 224, 152, 0.88)" : "rgba(232, 222, 198, 0.72)";
			ctx.lineWidth = kind === 0 ? 2.0 : 1.4;
			ctx.setLineDash(kind === 0 ? [9, 6] : [5, 5]);
			ctx.lineDashOffset = dashOffset;
			ctx.beginPath();
			ctx.moveTo(p0.x, p0.y);
			ctx.quadraticCurveTo(ctrlX, ctrlY, tipBaseX, tipBaseY);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.lineDashOffset = 0;

			// Spearhead arrowhead triangle
			const nx = -ty;
			const ny = tx;
			ctx.fillStyle = solidColor;
			ctx.strokeStyle = "rgba(12, 12, 14, 0.85)";
			ctx.lineWidth = 1.4;
			ctx.beginPath();
			ctx.moveTo(p1.x, p1.y);
			ctx.lineTo(
				p1.x - tx * headLen + nx * headHalfW,
				p1.y - ty * headLen + ny * headHalfW,
			);
			ctx.lineTo(p1.x - tx * (headLen * 0.72), p1.y - ty * (headLen * 0.72));
			ctx.lineTo(
				p1.x - tx * headLen - nx * headHalfW,
				p1.y - ty * headLen - ny * headHalfW,
			);
			ctx.closePath();
			ctx.fill();
			ctx.stroke();
		}
		ctx.restore();
	},

	_drawActivePocketMarkers: function (ctx, project, zoom, width, height) {
		const f32 = this._wasmUnits;
		if (!f32?.length) return false;
		const u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
		/** @type {Array<{ side: number, sx: number, sy: number, count: number, r: number }>} */
		const clusters = [];
		const mergeDistSq = 46 * 46;
		for (let i = 0; i + 5 < f32.length; i += 6) {
			const meta = u32[i + 4];
			const side = (meta >>> 16) & 0xf;
			if (side === 15) continue;
			const flags = meta >>> 20;
			// Require UNIT_FLAG_ENCIRCLED (2) and not UNIT_FLAG_AT_SEA (1)
			if ((flags & 2) === 0 || (flags & 1) !== 0) continue;
			const p = project(f32[i + 3], f32[i + 2]);
			if (p.x < -60 || p.x > width + 60 || p.y < -60 || p.y > height + 60) {
				continue;
			}
			let hit = null;
			for (let c = 0; c < clusters.length; c++) {
				const cl = clusters[c];
				if (cl.side !== side) continue;
				const cx = cl.sx / cl.count;
				const cy = cl.sy / cl.count;
				const dx = p.x - cx;
				const dy = p.y - cy;
				if (dx * dx + dy * dy <= mergeDistSq) {
					hit = cl;
					break;
				}
			}
			if (hit) {
				hit.sx += p.x;
				hit.sy += p.y;
				hit.count++;
				const cx = hit.sx / hit.count;
				const cy = hit.sy / hit.count;
				hit.r = Math.min(
					44,
					Math.max(hit.r, Math.hypot(p.x - cx, p.y - cy) + 12),
				);
			} else if (clusters.length < 18) {
				clusters.push({ side, sx: p.x, sy: p.y, count: 1, r: 15 });
			}
		}
		const visible = clusters.filter((c) => c.count >= 2);
		if (!visible.length) return false;
		const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.0055);
		ctx.save();
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.font = '800 8.5px "JetBrains Mono", ui-monospace, monospace';
		for (const cl of visible) {
			const cx = cl.sx / cl.count;
			const cy = cl.sy / cl.count;
			const rad = cl.r + pulse * 3;
			ctx.beginPath();
			ctx.setLineDash([4, 3]);
			ctx.strokeStyle = `rgba(232, 92, 68, ${0.52 + pulse * 0.34})`;
			ctx.lineWidth = 1.4;
			ctx.arc(cx, cy, rad, 0, Math.PI * 2);
			ctx.stroke();
			ctx.setLineDash([]);
			if (cl.count >= 3 && zoom >= 3.2) {
				const tag = `CUT OFF (${cl.count})`;
				const tw = ctx.measureText(tag).width + 10;
				const ty = cy - rad - 8;
				ctx.fillStyle = "rgba(42, 13, 14, 0.86)";
				ctx.fillRect(Math.round(cx - tw * 0.5), Math.round(ty - 7), tw, 14);
				ctx.strokeStyle = "rgba(232, 148, 86, 0.72)";
				ctx.lineWidth = 1;
				ctx.strokeRect(
					Math.round(cx - tw * 0.5) + 0.5,
					Math.round(ty - 7) + 0.5,
					tw - 1,
					13,
				);
				ctx.fillStyle = "#f9d6b2";
				ctx.fillText(tag, cx, ty + 0.5);
			}
		}
		ctx.restore();
		return true;
	},

	_drawPocketCallouts: function (ctx, project, width, height) {
		const now = performance.now();
		const durationMs = 4600;
		const kept = [];
		ctx.save();
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.font = '800 10.5px "JetBrains Mono", ui-monospace, monospace';

		for (let i = 0; i < this._pocketCallouts.length; i++) {
			const c = this._pocketCallouts[i];
			const age = now - c.bornAt;
			if (age >= durationMs) continue;
			kept.push(c);

			const p = project(c.lat, c.lng);
			if (p.x < -140 || p.x > width + 140 || p.y < -80 || p.y > height + 80) {
				continue;
			}
			const t = age / durationMs;
			const alpha =
				t < 0.08 ? t / 0.08 : t > 0.76 ? Math.max(0, (1 - t) / 0.24) : 1;
			const capturedLabel =
				c.capturedMen >= 1_000_000
					? `${(c.capturedMen / 1_000_000).toFixed(1)}M`
					: `${(c.capturedMen / 1000).toFixed(1)}K`;
			const text = `POCKET WIPED · ${capturedLabel} CAPTURED`;
			const tw = ctx.measureText(text).width + 20;
			const bh = 21;
			// Anchor tightly above the exact pocket coordinate (tiny gentle settle instead of drifting far away)
			const anchorY = p.y - 22 - Math.min(6, t * 8);
			const bx = Math.round(p.x - tw * 0.5);
			const by = Math.round(anchorY - bh * 0.5);

			ctx.globalAlpha = alpha;

			// Expanding shockwave ring pinned on pocket ground zero (p.x, p.y)
			const ringPhase = (age % 1400) / 1400;
			ctx.beginPath();
			ctx.strokeStyle = `rgba(232, 92, 68, ${(1 - ringPhase) * 0.85})`;
			ctx.lineWidth = 1.6;
			ctx.arc(p.x, p.y, 6 + ringPhase * 22, 0, Math.PI * 2);
			ctx.stroke();

			// Crisp ground-zero diamond pin
			ctx.beginPath();
			ctx.moveTo(p.x, p.y - 4.5);
			ctx.lineTo(p.x + 4.5, p.y);
			ctx.lineTo(p.x, p.y + 4.5);
			ctx.lineTo(p.x - 4.5, p.y);
			ctx.closePath();
			ctx.fillStyle = "#c83b3b";
			ctx.fill();
			ctx.strokeStyle = "#f7e7be";
			ctx.lineWidth = 1.1;
			ctx.stroke();

			// Short leader stem + downward pointer connecting badge straight to ground zero
			const badgeBottom = by + bh;
			ctx.beginPath();
			ctx.moveTo(p.x, badgeBottom);
			ctx.lineTo(p.x, p.y - 4.5);
			ctx.strokeStyle = "#e0b65c";
			ctx.lineWidth = 1.15;
			ctx.stroke();

			ctx.fillStyle = "rgba(38, 12, 14, 0.94)";
			ctx.fillRect(bx, by, tw, bh);
			ctx.strokeStyle = "#e0b65c";
			ctx.lineWidth = 1.25;
			ctx.strokeRect(bx + 0.5, by + 0.5, tw - 1, bh - 1);
			ctx.fillStyle = "#c83b3b";
			ctx.fillRect(bx + 1, by + 1, 3, bh - 2);
			ctx.fillStyle = "#f7e7be";
			ctx.fillText(text, p.x + 1, anchorY + 0.5);
		}
		ctx.restore();
		this._pocketCallouts = kept;
		return kept.length > 0;
	},

	_drawNavalWakes: function (ctx, project, width, height, usingWasmBuffers) {
		if (!usingWasmBuffers || !this._wasmUnits?.length) return;
		const f32 = this._wasmUnits;
		const u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
		const pulse = (performance.now() * 0.0025) % 1;
		ctx.save();
		ctx.lineCap = "round";
		let drawn = 0;
		for (let i = 0; i + 5 < f32.length && drawn < 120; i += 6) {
			const bits = u32[i + 4];
			const flags = (bits >>> 20) & 0x7f;
			if ((flags & 1) === 0) continue; // only units currently at sea
			const p0 = project(f32[i + 1], f32[i]);
			const p1 = project(f32[i + 3], f32[i + 2]);
			if (p1.x < -30 || p1.x > width + 30 || p1.y < -30 || p1.y > height + 30) {
				continue;
			}
			const dx = p1.x - p0.x;
			const dy = p1.y - p0.y;
			const len = Math.hypot(dx, dy);
			const dirX = len > 0.05 ? dx / len : 1;
			const dirY = len > 0.05 ? dy / len : 0;
			const nx = -dirY;
			const ny = dirX;
			const tailX = p1.x - dirX * (12 + pulse * 6);
			const tailY = p1.y - dirY * (12 + pulse * 6);

			// Twin crisp V-wake foam lines behind naval transport / amphibious craft
			ctx.strokeStyle = "rgba(186, 232, 245, 0.42)";
			ctx.lineWidth = 1.25;
			ctx.beginPath();
			ctx.moveTo(p1.x - dirX * 3, p1.y - dirY * 3);
			ctx.lineTo(tailX + nx * 5.5, tailY + ny * 5.5);
			ctx.moveTo(p1.x - dirX * 3, p1.y - dirY * 3);
			ctx.lineTo(tailX - nx * 5.5, tailY - ny * 5.5);
			ctx.stroke();
			drawn++;
		}
		ctx.restore();
	},

	_drawAirPatrols: function (
		ctx,
		project,
		width,
		height,
		zoom,
		usingWasmBuffers,
	) {
		if (!showUnitsVisually || zoom < 2.2) return;
		const now = performance.now();
		const battles = usingWasmBuffers ? this._wasmBattles : null;
		const battleCount = battles ? Math.floor(battles.length / 4) : 0;

		if (!this._airWings) this._airWings = [];
		if (!this._flakPuffs) this._flakPuffs = [];

		// Refresh air patrol squadrons over active battle hotspots every ~1.2s
		if (now - (this._lastAirSyncMs || 0) >= 1200) {
			this._lastAirSyncMs = now;
			const targetWings = Math.min(
				14,
				Math.max(0, Math.ceil(battleCount * 0.45)),
			);
			if (battleCount === 0) {
				this._airWings.length = 0;
			} else {
				if (this._airWings.length > targetWings) {
					this._airWings.length = targetWings;
				}
				while (this._airWings.length < targetWings) {
					const bi = Math.floor(Math.random() * battleCount) * 4;
					const bLng = battles[bi];
					const bLat = battles[bi + 1];
					const sideMask = Math.round(battles[bi + 3]);
					let side = 0;
					for (let s = 0; s < 8; s++) {
						if ((sideMask & (1 << s)) !== 0) {
							if (Math.random() < 0.55 || side === 0) side = s;
						}
					}
					this._airWings.push({
						lat: bLat,
						lng: bLng,
						rx: 0.55 + Math.random() * 0.85,
						ry: 0.35 + Math.random() * 0.65,
						phase: Math.random() * Math.PI * 2,
						speed:
							(Math.random() < 0.5 ? 1 : -1) *
							(0.0014 + Math.random() * 0.0012),
						side,
						bornAt: now,
						lifeMs: 11_000 + Math.random() * 8_000,
					});
				}
				for (let w = 0; w < this._airWings.length; w++) {
					const wing = this._airWings[w];
					if (now - wing.bornAt > wing.lifeMs) {
						const bi = Math.floor(Math.random() * battleCount) * 4;
						wing.lng = battles[bi];
						wing.lat = battles[bi + 1];
						wing.bornAt = now;
					}
					if (this._flakPuffs.length < 18 && Math.random() < 0.28) {
						this._flakPuffs.push({
							lat: wing.lat + (Math.random() - 0.5) * 0.5,
							lng: wing.lng + (Math.random() - 0.5) * 0.6,
							bornAt: now,
						});
					}
				}
			}
		}

		if (this._airWings.length === 0 && this._flakPuffs.length === 0) return;

		ctx.save();
		const simMult = isPaused
			? 0
			: Math.min(3.0, Math.max(0.5, (simSpeed || 1) * 0.65));

		// Draw AA flak bursts
		const aliveFlak = [];
		for (let i = 0; i < this._flakPuffs.length; i++) {
			const f = this._flakPuffs[i];
			const age = now - f.bornAt;
			if (age > 750) continue;
			aliveFlak.push(f);
			const p = project(f.lat, f.lng);
			if (p.x < -20 || p.x > width + 20 || p.y < -20 || p.y > height + 20)
				continue;
			const t = age / 750;
			const rad = 2.5 + t * 7.5;
			ctx.globalAlpha = (1 - t) * 0.72;
			ctx.strokeStyle = t < 0.25 ? "#ffd87a" : "rgba(180, 186, 194, 0.75)";
			ctx.lineWidth = 1.3;
			ctx.beginPath();
			ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
			ctx.stroke();
		}
		this._flakPuffs = aliveFlak;

		// Draw orbiting fighter/strike wings + fading twin contrails
		for (let i = 0; i < this._airWings.length; i++) {
			const w = this._airWings[i];
			if (simMult > 0) {
				w.phase += w.speed * 16.67 * simMult;
			}
			const curLng = w.lng + Math.cos(w.phase) * w.rx;
			const curLat = w.lat + Math.sin(w.phase) * w.ry;
			const p = project(curLat, curLng);
			if (p.x < -40 || p.x > width + 40 || p.y < -40 || p.y > height + 40)
				continue;

			const trailSteps = 6;
			ctx.beginPath();
			for (let k = trailSteps; k >= 0; k--) {
				const ph = w.phase - w.speed * 180 * k;
				const tp = project(
					w.lat + Math.sin(ph) * w.ry,
					w.lng + Math.cos(ph) * w.rx,
				);
				if (k === trailSteps) ctx.moveTo(tp.x, tp.y);
				else ctx.lineTo(tp.x, tp.y);
			}
			ctx.globalAlpha = 0.34;
			ctx.strokeStyle = "rgba(232, 240, 248, 0.85)";
			ctx.lineWidth = 1.3;
			ctx.stroke();

			const prevPh = w.phase - w.speed * 60;
			const pp = project(
				w.lat + Math.sin(prevPh) * w.ry,
				w.lng + Math.cos(prevPh) * w.rx,
			);
			const ang = Math.atan2(p.y - pp.y, p.x - pp.x);
			const accent = (sideColors[w.side] || "rgba(232, 198, 128, 1)").replace(
				rgbaRe,
				"1)",
			);

			ctx.save();
			ctx.translate(p.x, p.y);
			ctx.rotate(ang);
			ctx.globalAlpha = 0.92;
			ctx.fillStyle = "#e6e2d4";
			ctx.strokeStyle = "rgba(12, 14, 18, 0.88)";
			ctx.lineWidth = 1.0;
			ctx.beginPath();
			ctx.moveTo(6.5, 0);
			ctx.lineTo(-1.5, -5.5);
			ctx.lineTo(-3.2, -1.5);
			ctx.lineTo(-6.2, -3.0);
			ctx.lineTo(-5.0, 0);
			ctx.lineTo(-6.2, 3.0);
			ctx.lineTo(-3.2, 1.5);
			ctx.lineTo(-1.5, 5.5);
			ctx.closePath();
			ctx.fill();
			ctx.stroke();
			ctx.fillStyle = accent;
			ctx.fillRect(-2.5, -1.0, 5.0, 2.0);
			ctx.restore();
		}
		ctx.restore();
	},

	_drawBombs: function (ctx, project, usingWasmBuffers) {
		if (usingWasmBuffers && this._wasmBombs?.length) {
			const arr = this._wasmBombs;
			ctx.save();
			for (let i = 0; i < arr.length; i += 6) {
				const curLng = arr[i];
				const curLat = arr[i + 1];
				const startLng = arr[i + 2];
				const startLat = arr[i + 3];
				const prog = arr[i + 4];
				const p0 = project(startLat, startLng);
				const pc = project(curLat, curLng);
				const arcLift = Math.sin(Math.min(1, Math.max(0, prog)) * Math.PI) * 38;
				const cx = pc.x;
				const cy = pc.y - arcLift;

				// Glowing tactical ballistic trajectory arc
				ctx.setLineDash([4, 3]);
				ctx.strokeStyle = "rgba(229, 169, 60, 0.76)";
				ctx.lineWidth = 1.4;
				ctx.beginPath();
				ctx.moveTo(p0.x, p0.y);
				ctx.quadraticCurveTo(
					(p0.x + cx) * 0.5,
					(p0.y + cy) * 0.5 - arcLift * 0.65,
					cx,
					cy,
				);
				ctx.stroke();
				ctx.setLineDash([]);

				// Radar target diamond warhead
				ctx.fillStyle = "#f4c86a";
				ctx.strokeStyle = "#d94a4a";
				ctx.lineWidth = 1.2;
				ctx.beginPath();
				ctx.moveTo(cx, cy - 4);
				ctx.lineTo(cx + 4, cy);
				ctx.lineTo(cx, cy + 4);
				ctx.lineTo(cx - 4, cy);
				ctx.closePath();
				ctx.fill();
				ctx.stroke();
			}
			ctx.restore();
			return;
		}
		if (!bombs?.length) return;
		ctx.save();
		for (const b of bombs) {
			const p0 = project(b.startLat ?? b.lat, b.startLng ?? b.lng);
			const p1 = project(b.targetLat ?? b.lat, b.targetLng ?? b.lng);
			const prog = b.progress ?? 0.5;
			const cx = p0.x + (p1.x - p0.x) * prog;
			const cy = p0.y + (p1.y - p0.y) * prog - Math.sin(prog * Math.PI) * 35;
			ctx.setLineDash([4, 3]);
			ctx.strokeStyle = "rgba(229, 169, 60, 0.78)";
			ctx.lineWidth = 1.4;
			ctx.beginPath();
			ctx.moveTo(p0.x, p0.y);
			ctx.lineTo(cx, cy);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.fillStyle = "#f4c86a";
			ctx.beginPath();
			ctx.arc(cx, cy, 3, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.restore();
	},

	_drawCountryLabels: function (
		ctx,
		project,
		width,
		height,
		occupiedBoxes = [],
	) {
		const fontFamily = getMapFontFamily("display");
		ctx.save();
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.lineJoin = "round";

		for (let i = 0; i < this._labelAnchors.length; i++) {
			const a = this._labelAnchors[i];
			const meta = countryMetadata[a.id - 1];
			if (!meta) continue;
			const pCenter = project(a.lat, a.lng);
			if (
				pCenter.x < -120 ||
				pCenter.x > width + 120 ||
				pCenter.y < -60 ||
				pCenter.y > height + 60
			) {
				continue;
			}

			let majorPx;
			let minorPx;
			if (Number.isFinite(a.fitMajorDeg) && Number.isFinite(a.fitMinorDeg)) {
				const lat0 = Math.max(-84, a.lat - 0.5);
				const lat1 = Math.min(84, a.lat + 0.5);
				const pTop = project(lat1, a.lng);
				const pBot = project(lat0, a.lng);
				const pxPerDeg =
					Math.abs(pBot.y - pTop.y) / Math.max(0.01, lat1 - lat0);
				majorPx = a.fitMajorDeg * pxPerDeg;
				minorPx = a.fitMinorDeg * pxPerDeg;
			} else {
				const pMin = project(a.minLat, a.minLng);
				const pMax = project(a.maxLat, a.maxLng);
				const bw = Math.abs(pMax.x - pMin.x);
				const bh = Math.abs(pMax.y - pMin.y);
				majorPx = Math.max(bw, bh);
				minorPx = Math.min(bw, bh);
			}

			const maxW = majorPx * 0.72;
			const maxH = minorPx * 0.6;
			if (maxW < 18 || maxH < 9) continue;

			let fontSize = Math.min(
				34,
				maxH * 0.88,
				Math.sqrt(majorPx * minorPx) / 5.2,
			);
			if (fontSize < 8.5) continue;

			const rawLabel = String(
				meta.displayName || meta.name || "",
			).toUpperCase();
			if (!rawLabel) continue;
			let label =
				fontSize >= 13 && rawLabel.length <= 16
					? rawLabel.split("").join("\u2009")
					: rawLabel;
			ctx.font = `900 ${Math.round(fontSize * 10) / 10}px ${fontFamily}`;
			let measuredW = ctx.measureText(label).width;
			if (measuredW > maxW && measuredW > 0) {
				fontSize = fontSize * (maxW / measuredW);
				if (fontSize < 8.5) continue;
				label =
					fontSize >= 13 && rawLabel.length <= 16
						? rawLabel.split("").join("\u2009")
						: rawLabel;
				ctx.font = `900 ${Math.round(fontSize * 10) / 10}px ${fontFamily}`;
				measuredW = ctx.measureText(label).width;
				if (measuredW > maxW && measuredW > 0) {
					fontSize = fontSize * (maxW / measuredW);
				}
			}
			if (fontSize < 8.5) continue;

			const finalFontPx = Math.round(fontSize * 10) / 10;
			ctx.font = `900 ${finalFontPx}px ${fontFamily}`;
			measuredW = ctx.measureText(label).width;

			const angle = a.angleRad || 0;
			const cosA = Math.abs(Math.cos(angle));
			const sinA = Math.abs(Math.sin(angle));
			const labelH = finalFontPx * 1.15;
			const envW = measuredW * cosA + labelH * sinA + 8;
			const envH = measuredW * sinA + labelH * cosA + 6;
			const box = {
				left: pCenter.x - envW * 0.5,
				top: pCenter.y - envH * 0.5,
				right: pCenter.x + envW * 0.5,
				bottom: pCenter.y + envH * 0.5,
			};
			if (occupiedBoxes.some((o) => boxesOverlap(box, o))) continue;
			occupiedBoxes.push(box);

			// Softened Paradox map-paper serif cartographic typography
			ctx.save();
			ctx.translate(pCenter.x, pCenter.y);
			if (angle !== 0) ctx.rotate(angle);
			ctx.shadowColor = "rgba(20, 18, 15, 0.35)";
			ctx.shadowBlur = Math.max(2, finalFontPx * 0.16);
			ctx.shadowOffsetY = 1.0;
			ctx.lineWidth = Math.max(1.4, finalFontPx * 0.085);
			ctx.strokeStyle = "rgba(20, 18, 15, 0.55)";
			ctx.strokeText(label, 0, 0);
			ctx.fillStyle = "rgba(238, 229, 206, 0.90)";
			ctx.fillText(label, 0, 0);
			ctx.restore();
		}
		ctx.restore();
	},

	_drawCityLabels: (
		ctx,
		project,
		zoom,
		width,
		height,
		isWar,
		occupiedBoxes = [],
		showAllCities = false,
	) => {
		const list =
			!showAllCities && isWar && activeTheaterCities?.length
				? activeTheaterCities
				: cities;
		const displayFont = getMapFontFamily("display");
		const uiFont = getMapFontFamily("ui");
		const seenNames = new Set();
		ctx.save();
		ctx.textBaseline = "middle";
		ctx.lineJoin = "round";
		let drawn = 0;

		// Two passes: high-priority capitals place first with N/S/E/W fallback offsets,
		// then non-capitals place cleanly without overlapping country or capital labels.
		for (let pass = 0; pass < 2 && drawn < 90; pass++) {
			const wantCapital = pass === 0;
			for (let i = 0; i < list.length && drawn < 90; i++) {
				const c = list[i];
				if (Boolean(c?.isCapital) !== wantCapital) continue;
				if (
					!shouldShowCityLabel(c, zoom, {
						showNonCapitals: showNonCapitalCities,
					})
				) {
					continue;
				}
				const name = String(c.name || "").trim();
				if (!name) continue;
				const nameKey = name.toLowerCase();
				if (seenNames.has(nameKey)) continue;
				const p = project(c.lat, c.lng);
				if (p.x < 12 || p.x > width - 16 || p.y < 48 || p.y > height - 16)
					continue;

				const fontPx = c.isCapital ? 11.5 : 9.5;
				ctx.font = c.isCapital
					? `700 ${fontPx}px ${displayFont}`
					: `600 ${fontPx}px ${uiFont}`;
				const text = c.isCapital ? name.toUpperCase() : name;
				const tw = ctx.measureText(text).width;

				const candidates = c.isCapital
					? [
							{
								align: "left",
								x: p.x + 9,
								y: p.y,
								box: {
									left: p.x + 7,
									top: p.y - 7,
									right: p.x + 13 + tw,
									bottom: p.y + 7,
								},
							},
							{
								align: "center",
								x: p.x,
								y: p.y - 12,
								box: {
									left: p.x - tw * 0.5 - 3,
									top: p.y - 19,
									right: p.x + tw * 0.5 + 3,
									bottom: p.y - 5,
								},
							},
							{
								align: "center",
								x: p.x,
								y: p.y + 13,
								box: {
									left: p.x - tw * 0.5 - 3,
									top: p.y + 6,
									right: p.x + tw * 0.5 + 3,
									bottom: p.y + 20,
								},
							},
							{
								align: "right",
								x: p.x - 9,
								y: p.y,
								box: {
									left: p.x - 13 - tw,
									top: p.y - 7,
									right: p.x - 7,
									bottom: p.y + 7,
								},
							},
							{
								align: "center",
								x: p.x,
								y: p.y - 20,
								box: {
									left: p.x - tw * 0.5 - 3,
									top: p.y - 27,
									right: p.x + tw * 0.5 + 3,
									bottom: p.y - 13,
								},
							},
							{
								align: "center",
								x: p.x,
								y: p.y + 20,
								box: {
									left: p.x - tw * 0.5 - 3,
									top: p.y + 13,
									right: p.x + tw * 0.5 + 3,
									bottom: p.y + 27,
								},
							},
						]
					: [
							{
								align: "left",
								x: p.x + 9,
								y: p.y,
								box: {
									left: p.x + 7,
									top: p.y - 7,
									right: p.x + 13 + tw,
									bottom: p.y + 7,
								},
							},
						];

				let chosen = null;
				for (let k = 0; k < candidates.length; k++) {
					const cand = candidates[k];
					const b = cand.box;
					if (
						b.left < 8 ||
						b.right > width - 8 ||
						b.top < 46 ||
						b.bottom > height - 10
					) {
						continue;
					}
					if (!occupiedBoxes.some((o) => boxesOverlap(b, o))) {
						chosen = cand;
						break;
					}
				}
				if (!chosen) continue;

				seenNames.add(nameKey);
				occupiedBoxes.push(chosen.box);

				ctx.textAlign = chosen.align;
				ctx.shadowColor = "rgba(20, 18, 15, 0.30)";
				ctx.shadowBlur = 2;
				ctx.shadowOffsetY = 1;
				ctx.lineWidth = 2.0;
				ctx.strokeStyle = "rgba(20, 18, 15, 0.58)";
				ctx.strokeText(text, chosen.x, chosen.y);
				ctx.fillStyle = c.isCapital ? "#f0cf7b" : "rgba(225, 218, 202, 0.88)";
				ctx.fillText(text, chosen.x, chosen.y);
				drawn++;
			}
		}
		ctx.restore();
	},

	_drawUnitStackBadges: function (ctx, project, zoom, width, height) {
		const badges = this._glRenderer?.getUnitStackBadges?.();
		if (!badges?.length) return;
		const alpha = this._lastInterpAlpha ?? 1.0;
		const zoomScale = Math.min(2.35, Math.max(0.5, 1.24 ** (zoom - 3.2)));
		const halfW = 14.0 * zoomScale * 0.5;
		const halfH = 9.6 * zoomScale * 0.5;
		const placedBadges = [];

		ctx.save();
		ctx.font = '800 9px "JetBrains Mono", ui-monospace, monospace';
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";

		for (let i = 0; i < badges.length; i++) {
			const b = badges[i];
			if (b.count <= 1) continue;
			let dlng = b.lng - b.prevLng;
			if (dlng > 180) dlng -= 360;
			else if (dlng < -180) dlng += 360;
			const lng = b.prevLng + dlng * alpha;
			const lat = b.prevLat + (b.lat - b.prevLat) * alpha;
			const p = project(lat, lng);
			if (p.x < -32 || p.x > width + 32 || p.y < -32 || p.y > height + 32) {
				continue;
			}
			const text = `+${b.count}`;
			const tw = ctx.measureText(text).width;
			const pillW = Math.max(15, Math.ceil(tw + 6));
			const pillH = 11;
			const x = Math.round(p.x + halfW - 4);
			const y = Math.round(p.y - halfH - 5);
			const box = {
				left: x - 1,
				top: y - 1,
				right: x + pillW + 1,
				bottom: y + pillH + 1,
			};
			if (placedBadges.some((o) => boxesOverlap(box, o))) continue;
			placedBadges.push(box);

			const accent = (sideColors[b.side] || "rgba(216, 178, 92, 1)").replace(
				rgbaRe,
				"0.92)",
			);
			ctx.fillStyle = "rgba(14, 16, 20, 0.94)";
			ctx.fillRect(x, y, pillW, pillH);
			ctx.strokeStyle = accent;
			ctx.lineWidth = 1;
			ctx.strokeRect(x + 0.5, y + 0.5, pillW - 1, pillH - 1);
			ctx.fillStyle = "#f7eed6";
			ctx.fillText(text, x + pillW * 0.5, y + pillH * 0.5 + 0.5);
		}
		ctx.restore();
	},

	_drawFrontSoldierCounts: function (
		ctx,
		project,
		width,
		height,
		usingWasmBuffers,
		occupiedBoxes = [],
	) {
		const CLUSTER_RADIUS_PX = 64;
		const CLUSTER_RADIUS_SQ = CLUSTER_RADIUS_PX * CLUSTER_RADIUS_PX;
		const clusters = [];
		const cellMap = new Map();
		const nom = CONFIG.UNIT_TO_SOLDIER_RATIO || 10_000;

		const addSample = (lat, lng, side, personnel) => {
			const p = project(lat, lng);
			if (p.x < -80 || p.x > width + 80 || p.y < -40 || p.y > height + 80) {
				return;
			}
			const gx = Math.floor(p.x / CLUSTER_RADIUS_PX);
			const gy = Math.floor(p.y / CLUSTER_RADIUS_PX);
			let matched = null;
			let bestD2 = CLUSTER_RADIUS_SQ;
			for (let dy = -1; dy <= 1; dy++) {
				for (let dx = -1; dx <= 1; dx++) {
					const key = `${side}:${gx + dx}:${gy + dy}`;
					const bucket = cellMap.get(key);
					if (!bucket) continue;
					for (let k = 0; k < bucket.length; k++) {
						const cl = bucket[k];
						const rx = p.x - cl.cx;
						const ry = p.y - cl.cy;
						const d2 = rx * rx + ry * ry;
						if (d2 <= bestD2) {
							bestD2 = d2;
							matched = cl;
						}
					}
				}
			}
			if (matched) {
				matched.personnel += personnel;
				matched.xSum += p.x;
				matched.ySum += p.y;
				matched.count++;
				matched.cx = matched.xSum / matched.count;
				matched.cy = matched.ySum / matched.count;
			} else {
				const cl = {
					side,
					personnel,
					xSum: p.x,
					ySum: p.y,
					cx: p.x,
					cy: p.y,
					count: 1,
				};
				clusters.push(cl);
				const key = `${side}:${gx}:${gy}`;
				let bucket = cellMap.get(key);
				if (!bucket) {
					bucket = [];
					cellMap.set(key, bucket);
				}
				bucket.push(cl);
			}
		};

		if (usingWasmBuffers && this._wasmUnits?.length) {
			const f32 = this._wasmUnits;
			const u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
			for (let i = 0; i < f32.length; i += 6) {
				const lng = f32[i + 2];
				const lat = f32[i + 3];
				const bits = u32[i + 4];
				const side = (bits >>> 16) & 0xf;
				const str = f32[i + 5];
				addSample(lat, lng, side, str * nom);
			}
		} else if (units?.length) {
			for (let i = 0; i < units.length; i++) {
				const u = units[i];
				addSample(u.lat, u.lng, u.sideIndex, u.personnel || nom);
			}
		}

		if (clusters.length === 0) return;

		ctx.save();
		ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
		ctx.textAlign = "left";
		ctx.textBaseline = "middle";
		for (let i = 0; i < clusters.length; i++) {
			const cl = clusters[i];
			if (cl.count < 2 || cl.personnel < 5000) continue;
			const text =
				cl.personnel >= 1_000_000
					? `${(cl.personnel / 1_000_000).toFixed(1)}M`
					: `${Math.round(cl.personnel / 1000)}K`;
			const tw = ctx.measureText(text).width + 14;
			const baseX = Math.round(cl.cx - tw * 0.5);
			const candidates = [Math.round(cl.cy - 24), Math.round(cl.cy + 12)];
			let chosenY = null;
			let chosenBox = null;
			for (let k = 0; k < candidates.length; k++) {
				const cy = candidates[k];
				if (
					baseX < 10 ||
					baseX + tw > width - 10 ||
					cy < 52 ||
					cy + 16 > height - 16
				) {
					continue;
				}
				const box = {
					left: baseX - 2,
					top: cy - 2,
					right: baseX + tw + 2,
					bottom: cy + 18,
				};
				if (!occupiedBoxes.some((o) => boxesOverlap(box, o))) {
					chosenY = cy;
					chosenBox = box;
					break;
				}
			}
			if (chosenY === null || !chosenBox) continue;
			occupiedBoxes.push(chosenBox);

			const color = (sideColors[cl.side] || "rgba(200,200,200,1)").replace(
				rgbaRe,
				"1)",
			);
			// HOI4 beveled brass-and-steel army-group strength plaque
			ctx.fillStyle = "rgba(18, 20, 23, 0.92)";
			ctx.fillRect(baseX, chosenY, tw, 16);
			ctx.strokeStyle = "rgba(200, 162, 83, 0.65)";
			ctx.lineWidth = 1;
			ctx.strokeRect(baseX + 0.5, chosenY + 0.5, tw - 1, 15);
			ctx.fillStyle = color;
			ctx.fillRect(baseX + 1, chosenY + 1, 3, 14);
			ctx.fillStyle = "#f2ead8";
			ctx.fillText(text, baseX + 7, chosenY + 8.5);
		}
		ctx.restore();
	},

	formatSoldiers: (n) => Math.floor(Math.max(0, n)).toLocaleString(),

	drawCasualtiesOnCanvas: function (ctx) {
		if (gameState !== "SIMULATING" && gameState !== "WAR_OVER") return;
		const boxWidth = 160;
		const entryHeight = 25;
		const drawSidePanel = (sIdx, x, y) => {
			const entries = initialCombatants.filter((c) => c.sideIndex === sIdx);
			if (sides[sIdx]) {
				sides[sIdx].forEach((c) => {
					if (!entries.some((e) => e.id === c.id)) {
						entries.push({ id: c.id, name: c.name, sideIndex: sIdx });
					}
				});
			}
			if (entries.length === 0) return 0;

			const totalHeight = 30 + entries.length * entryHeight;
			const sideColor = sideColors[sIdx].replace(rgbaRe, "1)");

			ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
			ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
			ctx.lineWidth = 1;
			ctx.beginPath();
			if (typeof ctx.roundRect === "function") {
				ctx.roundRect(x, y, boxWidth, totalHeight, 8);
			} else {
				ctx.rect(x, y, boxWidth, totalHeight);
			}
			ctx.fill();
			ctx.stroke();

			ctx.fillStyle = "#fff";
			ctx.font = '900 12px "Segoe UI", Arial';
			ctx.textAlign = "center";
			ctx.fillText(
				`SIDE ${String.fromCharCode(65 + sIdx)}`,
				x + boxWidth / 2,
				y + 20,
			);

			entries.forEach((c, i) => {
				const casualties = countryCasualties.get(c.id) || 0;
				const formatted = this.formatSoldiers(casualties);
				const isDefeated = !sides
					.flat()
					.some((active) => active && active.id === c.id);
				const isPrimary = i === 0 && !isDefeated;
				const itemY = y + 45 + i * entryHeight;

				ctx.save();
				if (isDefeated) ctx.globalAlpha = 0.45;
				const meta = countryMetadata[c.id - 1];
				const flag = meta?.tempFlag;
				if (flag?.complete && flag.naturalWidth > 0) {
					const fw = isPrimary ? 28 : 20;
					const fh = isPrimary ? 16 : 12;
					ctx.drawImage(flag, x + 10, itemY - fh / 2 - 2, fw, fh);
				}
				ctx.fillStyle = sideColor;
				ctx.font = `900 ${isPrimary ? "16px" : "11px"} monospace`;
				ctx.textAlign = "left";
				ctx.fillText(formatted, x + 45, itemY);
				ctx.restore();
			});
			return totalHeight;
		};

		const mapSize = map.getSize();
		const startY = mapSize.y * 0.15;
		const startX = mapSize.x * 0.05;
		let panelY = startY;
		for (let si = 0; si < sides.length; si++) {
			if (!sides[si] || sides[si].length === 0) continue;
			const h = drawSidePanel(si, startX, panelY);
			panelY += h + 15;
		}
	},
});

export { ControlMapLayer, computeLabelAnchors, RENDER_LAYERS };
