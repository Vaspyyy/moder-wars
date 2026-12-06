/** Validate the compact, read-only administrative geography independently of game ownership. */
export function decodeAdminRegions(data) {
	if (data?.version !== 1 || !Array.isArray(data.regions))
		throw new Error("Unsupported administrative region data");
	const point = (value) =>
		Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
	for (const region of data.regions) {
		if (
			typeof region.id !== "string" ||
			typeof region.names?.en !== "string" ||
			!point(region.anchor) ||
			!Array.isArray(region.bbox) ||
			region.bbox.length !== 4 ||
			!region.bbox.every(Number.isFinite) ||
			!Array.isArray(region.rings) ||
			region.rings.some(
				(ring) =>
					!Array.isArray(ring) ||
					ring.length < 6 ||
					ring.length % 2 ||
					!ring.every(Number.isFinite),
			)
		)
			throw new Error(`Invalid administrative region: ${region.id}`);
	}
	return data.regions;
}

const defaultAdminRegionsFetcher = (input, init) => fetch(input, init);
let defaultLoadedAdminRegions = null;
let sharedAdminRegionsLoader = null;

/** Share one decoded data set and bound retries when optional geography is unavailable. */
export function createAdminRegionsLoader({
	fetcher = defaultAdminRegionsFetcher,
	now = () => Date.now(),
	retryMs = 30_000,
	maxAttempts = 3,
	warn = (error) =>
		console.warn("Administrative boundaries unavailable:", error),
} = {}) {
	const usesDefaultFetcher = fetcher === defaultAdminRegionsFetcher;
	let data = null;
	let pending = null;
	let attempts = 0;
	let retryAt = -Infinity;
	return {
		get data() {
			return data;
		},
		load() {
			if (pending) return pending;
			if (data || attempts >= maxAttempts || now() < retryAt) return null;
			attempts++;
			pending = Promise.resolve()
				.then(() =>
					fetcher(
						new URL(
							"../assets/geodata/admin1/regions.json.gz",
							import.meta.url,
						),
					),
				)
				.then(async (response) => {
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					let buffer = await response.arrayBuffer();
					const bytes = new Uint8Array(buffer);
					// A server may already have decoded the gzip content encoding.
					if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
						buffer = await new Response(
							new Blob([buffer])
								.stream()
								.pipeThrough(new DecompressionStream("gzip")),
						).arrayBuffer();
					}
					data = decodeAdminRegions(
						JSON.parse(new TextDecoder().decode(buffer)),
					);
					if (usesDefaultFetcher) {
						defaultLoadedAdminRegions = data;
					}
					return data;
				})
				.catch((error) => {
					retryAt = now() + retryMs;
					warn(error);
					return null;
				})
				.finally(() => {
					pending = null;
				});
			return pending;
		},
	};
}

/** Shared singleton loader for non-blocking background preloading. */
export function getAdminRegionsLoader(options) {
	if (!sharedAdminRegionsLoader) {
		sharedAdminRegionsLoader = createAdminRegionsLoader(options);
	}
	return sharedAdminRegionsLoader;
}

/** Trigger non-blocking preload of admin-1 regions into the shared cache. */
export function preloadAdminRegions(options) {
	if (defaultLoadedAdminRegions) {
		return Promise.resolve(defaultLoadedAdminRegions);
	}
	return (
		getAdminRegionsLoader(options).load() ||
		Promise.resolve(getLoadedAdminRegions())
	);
}

/** Synchronous access to already loaded/cached admin-1 regions, or null if not yet loaded. */
export function getLoadedAdminRegions() {
	return sharedAdminRegionsLoader?.data || defaultLoadedAdminRegions || null;
}

function normalizeBbox(bbox) {
	if (Array.isArray(bbox) && bbox.length >= 4) {
		return [Number(bbox[0]), Number(bbox[1]), Number(bbox[2]), Number(bbox[3])];
	}
	if (bbox && typeof bbox === "object") {
		const west = bbox.west ?? bbox.minLng;
		const south = bbox.south ?? bbox.minLat;
		const east = bbox.east ?? bbox.maxLng;
		const north = bbox.north ?? bbox.maxLat;
		return [Number(west), Number(south), Number(east), Number(north)];
	}
	return null;
}

function buildTargetOwnerMask(targetOwners) {
	if (!targetOwners) return null;
	let maxId = 0;
	for (const id of targetOwners) {
		if (id > maxId && id < 65536) maxId = id;
	}
	if (maxId <= 0) return new Uint8Array(1);
	const mask = new Uint8Array(maxId + 1);
	for (const id of targetOwners) {
		if (id > 0 && id <= maxId) mask[id] = 1;
	}
	return mask;
}

/**
 * Synchronously rasterize only admin-1 regions intersecting `bbox` onto a
 * `width * height` grid. Optionally restricts writes to cells whose owner
 * in `worldControl` is positive (and in `targetOwners`, if supplied).
 *
 * @param {[number, number, number, number] | { west: number, south: number, east: number, north: number }} bbox
 * @param {Uint16Array|Int32Array|Uint32Array|null} worldControl
 * @param {number} width
 * @param {number} height
 * @param {Iterable<number>|null} [targetOwners]
 * @param {Array<any>|null} [regionsOverride]
 * @returns {{ regionOfCell: Int32Array, regionNames: string[] } | null}
 */
export function rasterizeAdminRegionsInBbox(
	bbox,
	worldControl,
	width,
	height,
	targetOwners = null,
	regionsOverride = null,
) {
	const regions = regionsOverride ?? getLoadedAdminRegions();
	const norm = normalizeBbox(bbox);
	if (
		!regions?.length ||
		!norm?.every(Number.isFinite) ||
		!(width > 0) ||
		!(height > 0)
	) {
		return null;
	}

	const [rawWest, rawSouth, rawEast, rawNorth] = norm;
	const south = Math.max(-90, rawSouth);
	const north = Math.min(90, rawNorth);
	if (north < south) {
		return {
			regionOfCell: new Int32Array(width * height).fill(-1),
			regionNames: [],
		};
	}

	const lngIntervals =
		rawWest <= rawEast
			? [[Math.max(-180, rawWest), Math.min(180, rawEast)]]
			: [
					[Math.max(-180, rawWest), 180],
					[-180, Math.min(180, rawEast)],
				];

	const resLng = 360 / width;
	const resLat = 180 / height;
	const len = width * height;
	const regionOfCell = new Int32Array(len).fill(-1);
	/** @type {string[]} */
	const regionNames = [];
	const targetMask = buildTargetOwnerMask(targetOwners);

	const startY = Math.max(0, Math.floor((south + 90) / resLat));
	const endY = Math.min(height - 1, Math.ceil((north + 90) / resLat));

	const rowMinX = new Int32Array(height).fill(width);
	const rowMaxX = new Int32Array(height).fill(-1);
	for (let iv = 0; iv < lngIntervals.length; iv++) {
		const [iWest, iEast] = lngIntervals[iv];
		const ix0 = Math.max(0, Math.floor((iWest + 180) / resLng));
		const ix1 = Math.min(width - 1, Math.ceil((iEast + 180) / resLng));
		if (ix1 < ix0) continue;
		if (!worldControl) {
			for (let y = startY; y <= endY; y++) {
				if (ix0 < rowMinX[y]) rowMinX[y] = ix0;
				if (ix1 > rowMaxX[y]) rowMaxX[y] = ix1;
			}
		} else {
			for (let y = startY; y <= endY; y++) {
				const row = y * width;
				for (let x = ix0; x <= ix1; x++) {
					const owner = worldControl[row + x];
					if (
						owner > 0 &&
						(!targetMask || (owner < targetMask.length && targetMask[owner]))
					) {
						if (x < rowMinX[y]) rowMinX[y] = x;
						if (x > rowMaxX[y]) rowMaxX[y] = x;
					}
				}
			}
		}
	}

	/** @type {number[]} */
	const crossings = [];
	for (let ri = 0; ri < regions.length; ri++) {
		const region = regions[ri];
		const [rw, rs, re, rn] = region.bbox;
		if (rn < south || rs > north) continue;
		let overlapsLng = false;
		for (let iv = 0; iv < lngIntervals.length; iv++) {
			if (rw <= lngIntervals[iv][1] && re >= lngIntervals[iv][0]) {
				overlapsLng = true;
				break;
			}
		}
		if (!overlapsLng) continue;

		const rStartY = Math.max(startY, Math.floor((rs + 90) / resLat));
		const rEndY = Math.min(endY, Math.ceil((rn + 90) / resLat));
		let rid = -1;

		for (let y = rStartY; y <= rEndY; y++) {
			const minX = rowMinX[y];
			const maxX = rowMaxX[y];
			if (minX > maxX) continue;
			const minLng = minX * resLng - 180;
			const maxLng = (maxX + 1) * resLng - 180;
			if (re < minLng || rw > maxLng) continue;

			const lat = y * resLat - 90 + resLat * 0.5;
			crossings.length = 0;
			const rings = region.rings;
			for (let r = 0; r < rings.length; r++) {
				const ring = rings[r];
				const m = ring.length;
				for (let k = 0; k + 3 < m; k += 2) {
					const xi = ring[k];
					const yi = ring[k + 1];
					const xj = ring[k + 2];
					const yj = ring[k + 3];
					if (yi > lat !== yj > lat) {
						crossings.push(((xj - xi) * (lat - yi)) / (yj - yi) + xi);
					}
				}
				if (m >= 6 && (ring[0] !== ring[m - 2] || ring[1] !== ring[m - 1])) {
					const xi = ring[m - 2];
					const yi = ring[m - 1];
					const xj = ring[0];
					const yj = ring[1];
					if (yi > lat !== yj > lat) {
						crossings.push(((xj - xi) * (lat - yi)) / (yj - yi) + xi);
					}
				}
			}
			if (crossings.length < 2) continue;
			if (crossings.length > 2) {
				crossings.sort((a, b) => a - b);
			} else if (crossings[0] > crossings[1]) {
				const tmp = crossings[0];
				crossings[0] = crossings[1];
				crossings[1] = tmp;
			}

			const row = y * width;
			for (let k = 0; k + 1 < crossings.length; k += 2) {
				const left = crossings[k];
				const right = crossings[k + 1];
				if (right <= minLng || left >= maxLng) continue;
				const cLeft = left > minLng ? left : minLng;
				const cRight = right < maxLng ? right : maxLng;
				const x0 = Math.max(minX, Math.ceil((cLeft + 180) / resLng - 0.5));
				const x1 = Math.min(maxX + 1, Math.ceil((cRight + 180) / resLng - 0.5));
				for (let x = x0; x < x1; x++) {
					const idx = row + x;
					if (regionOfCell[idx] >= 0) continue;
					if (worldControl) {
						const owner = worldControl[idx];
						if (
							owner <= 0 ||
							(targetMask && (owner >= targetMask.length || !targetMask[owner]))
						) {
							continue;
						}
					}
					if (rid < 0) {
						rid = regionNames.length;
						regionNames.push(region.names?.en || region.names?.uk || region.id);
					}
					regionOfCell[idx] = rid;
				}
			}
		}
	}

	return { regionOfCell, regionNames };
}

/** Longitude intervals can cross the antimeridian; wide source bounds remain conservative. */
export function intersectsAdminBounds(bbox, viewBounds) {
	const [west, south, east, north] = bbox;
	if (south > viewBounds.getNorth() || north < viewBounds.getSouth())
		return false;
	const viewWest = viewBounds.getWest();
	const viewEast = viewBounds.getEast();
	if (viewEast - viewWest >= 360) return true;
	const intervals = (left, right) =>
		left <= right
			? [[left, right]]
			: [
					[left, 180],
					[-180, right],
				];
	return intervals(west, east).some(([left, right]) =>
		intervals(viewWest, viewEast).some(([a, b]) => left <= b && right >= a),
	);
}
