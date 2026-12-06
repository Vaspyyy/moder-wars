/**
 * Major rivers as defensive lines. The packed lines come from
 * scripts/build-river-lines.mjs; rasterizing is pure so the simulation, Node
 * smokes and the profiler share it.
 */

/** Decodes packed Int16 lines into arrays of [lng, lat] in degrees. */
export function decodeRiverLines(buffer) {
	const values = new Int16Array(buffer);
	const lines = [];
	let offset = 0;
	while (offset < values.length) {
		const count = values[offset++];
		if (count < 2 || offset + count * 2 > values.length)
			throw new Error("Unexpected river line data");
		const line = new Float32Array(count * 2);
		for (let i = 0; i < line.length; i++) line[i] = values[offset++] / 100;
		lines.push(line);
	}
	return lines;
}

const defaultRiverLinesFetcher = (input, init) => fetch(input, init);
let defaultLoadedRiverLines = null;
let sharedRiverLinesLoader = null;

/** Share one decoded river lines data set and bound retries when unavailable. */
export function createRiverLinesLoader({
	fetcher = defaultRiverLinesFetcher,
	now = () => Date.now(),
	retryMs = 30_000,
	maxAttempts = 3,
	warn = (error) => console.warn("Wars run without river lines:", error),
} = {}) {
	const usesDefaultFetcher = fetcher === defaultRiverLinesFetcher;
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
							"../assets/geodata/derived/rivers-50m.bin.gz",
							import.meta.url,
						),
					),
				)
				.then(async (response) => {
					if (!response.ok) throw new Error("River lines unavailable");
					let buffer = await response.arrayBuffer();
					// Content-Encoding may already have decompressed the HTTP response.
					const bytes = new Uint8Array(buffer);
					if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
						buffer = await new Response(
							new Blob([buffer])
								.stream()
								.pipeThrough(new DecompressionStream("gzip")),
						).arrayBuffer();
					}
					data = decodeRiverLines(buffer);
					if (usesDefaultFetcher) {
						defaultLoadedRiverLines = data;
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
export function getRiverLinesLoader(options) {
	if (!sharedRiverLinesLoader) {
		sharedRiverLinesLoader = createRiverLinesLoader(options);
	}
	return sharedRiverLinesLoader;
}

/** Trigger non-blocking preload of river lines into the shared cache. */
export function preloadRiverLines(options) {
	if (defaultLoadedRiverLines) {
		return Promise.resolve(defaultLoadedRiverLines);
	}
	return (
		getRiverLinesLoader(options).load() ||
		Promise.resolve(getLoadedRiverLines())
	);
}

/** Synchronous access to already loaded/cached river lines, or null if not yet loaded. */
export function getLoadedRiverLines() {
	return sharedRiverLinesLoader?.data || defaultLoadedRiverLines || null;
}

/**
 * Marks land cells on or beside a river (4-neighbourhood), so a line holds
 * on either bank. Returns null for worlds that are not the real Earth grid.
 */
export function rasterizeRiverMask(
	lines,
	{ gridWidth, gridHeight, gridRes, landMask },
) {
	if (!lines?.length || !(gridRes > 0)) return null;
	if (
		Math.round(gridWidth * gridRes) !== 360 ||
		Math.round(gridHeight * gridRes) !== 180
	)
		return null;
	const river = new Uint8Array(gridWidth * gridHeight);
	const mark = (lng, lat) => {
		const x = Math.floor((lng + 180) / gridRes);
		const y = Math.floor((lat + 90) / gridRes);
		if (x >= 0 && x < gridWidth && y >= 0 && y < gridHeight)
			river[y * gridWidth + x] = 1;
	};
	const step = gridRes / 2;
	for (const line of lines) {
		for (let i = 2; i < line.length; i += 2) {
			const lng0 = line[i - 2];
			const lat0 = line[i - 1];
			const dLng = line[i] - lng0;
			const dLat = line[i + 1] - lat0;
			const steps = Math.max(
				1,
				Math.ceil(Math.max(Math.abs(dLng), Math.abs(dLat)) / step),
			);
			for (let s = 0; s <= steps; s++)
				mark(lng0 + (dLng * s) / steps, lat0 + (dLat * s) / steps);
		}
	}
	const mask = new Uint8Array(river.length);
	for (let y = 0; y < gridHeight; y++)
		for (let x = 0; x < gridWidth; x++) {
			const i = y * gridWidth + x;
			if (landMask && landMask[i] === 0) continue;
			if (
				river[i] ||
				(x > 0 && river[i - 1]) ||
				(x + 1 < gridWidth && river[i + 1]) ||
				(y > 0 && river[i - gridWidth]) ||
				(y + 1 < gridHeight && river[i + gridWidth])
			)
				mask[i] = 1;
		}
	return mask;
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

/**
 * Synchronously rasterize only river segments intersecting `bbox` onto a
 * `width * height` grid with 4-neighborhood bank dilation.
 *
 * @param {[number, number, number, number] | { west: number, south: number, east: number, north: number }} bbox
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|null} [landMask]
 * @param {Float32Array[]|null} [linesOverride]
 * @returns {Uint8Array|null}
 */
export function rasterizeRiversInBbox(
	bbox,
	width,
	height,
	landMask = null,
	linesOverride = null,
) {
	const lines = linesOverride ?? getLoadedRiverLines();
	const norm = normalizeBbox(bbox);
	if (
		!lines?.length ||
		!norm?.every(Number.isFinite) ||
		!(width > 0) ||
		!(height > 0)
	) {
		return null;
	}

	const [rawWest, rawSouth, rawEast, rawNorth] = norm;
	const resLng = 360 / width;
	const resLat = 180 / height;
	const south = Math.max(-90, rawSouth - resLat);
	const north = Math.min(90, rawNorth + resLat);
	if (north < south) return new Uint8Array(width * height);

	const lngIntervals =
		rawWest <= rawEast
			? [[Math.max(-180, rawWest - resLng), Math.min(180, rawEast + resLng)]]
			: [
					[Math.max(-180, rawWest - resLng), 180],
					[-180, Math.min(180, rawEast + resLng)],
				];

	const overlapsLng = (minL, maxL) => {
		for (let i = 0; i < lngIntervals.length; i++) {
			if (minL <= lngIntervals[i][1] && maxL >= lngIntervals[i][0]) return true;
		}
		return false;
	};

	const river = new Uint8Array(width * height);
	const step = Math.min(resLng, resLat) / 2;
	const mark = (lng, lat) => {
		const x = Math.floor((lng + 180) / resLng);
		const y = Math.floor((lat + 90) / resLat);
		if (x >= 0 && x < width && y >= 0 && y < height) {
			river[y * width + x] = 1;
		}
	};

	for (let li = 0; li < lines.length; li++) {
		const line = lines[li];
		for (let i = 2; i < line.length; i += 2) {
			const lng0 = line[i - 2];
			const lat0 = line[i - 1];
			const lng1 = line[i];
			const lat1 = line[i + 1];
			const segMinLat = lat0 < lat1 ? lat0 : lat1;
			const segMaxLat = lat0 > lat1 ? lat0 : lat1;
			if (segMaxLat < south || segMinLat > north) continue;
			const segMinLng = lng0 < lng1 ? lng0 : lng1;
			const segMaxLng = lng0 > lng1 ? lng0 : lng1;
			if (!overlapsLng(segMinLng, segMaxLng)) continue;

			const dLng = lng1 - lng0;
			const dLat = lat1 - lat0;
			const steps = Math.max(
				1,
				Math.ceil(Math.max(Math.abs(dLng), Math.abs(dLat)) / step),
			);
			for (let s = 0; s <= steps; s++) {
				mark(lng0 + (dLng * s) / steps, lat0 + (dLat * s) / steps);
			}
		}
	}

	const mask = new Uint8Array(river.length);
	const startY = Math.max(0, Math.floor((south + 90) / resLat));
	const endY = Math.min(height - 1, Math.ceil((north + 90) / resLat));
	for (let iv = 0; iv < lngIntervals.length; iv++) {
		const [iWest, iEast] = lngIntervals[iv];
		const startX = Math.max(0, Math.floor((iWest + 180) / resLng));
		const endX = Math.min(width - 1, Math.ceil((iEast + 180) / resLng));
		for (let y = startY; y <= endY; y++) {
			const row = y * width;
			for (let x = startX; x <= endX; x++) {
				const i = row + x;
				if (landMask && landMask[i] === 0) continue;
				if (
					river[i] ||
					(x > 0 && river[i - 1]) ||
					(x + 1 < width && river[i + 1]) ||
					(y > 0 && river[i - width]) ||
					(y + 1 < height && river[i + width])
				) {
					mask[i] = 1;
				}
			}
		}
	}
	return mask;
}

let riverRequest = null;
/** Loads the packed river lines once; resolves to null if they are unavailable. */
export function loadRiverLines() {
	if (defaultLoadedRiverLines) {
		return Promise.resolve(defaultLoadedRiverLines);
	}
	riverRequest ??= fetch(
		new URL("../assets/geodata/derived/rivers-50m.bin.gz", import.meta.url),
	)
		.then((response) => {
			if (!response.ok) throw new Error("River lines unavailable");
			return response.arrayBuffer();
		})
		.then((buffer) => {
			// Content-Encoding may already have decompressed the HTTP response.
			const bytes = new Uint8Array(buffer);
			if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return buffer;
			return new Response(
				new Blob([buffer])
					.stream()
					.pipeThrough(new DecompressionStream("gzip")),
			).arrayBuffer();
		})
		.then((buffer) => {
			const decoded = decodeRiverLines(buffer);
			defaultLoadedRiverLines = decoded;
			return decoded;
		})
		.catch((error) => {
			console.warn("Wars run without river lines:", error);
			riverRequest = null;
			return null;
		});
	return riverRequest;
}
