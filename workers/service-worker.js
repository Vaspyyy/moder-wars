// Service Worker — versioned offline shell plus persistent runtime data cache

const CACHE_VERSION = "mw-v1.3.1";
const APP_SHELL_PREFIX = "mw-app-shell-";
const RUNTIME_PREFIX = "mw-runtime-";
const LEGACY_CACHE_PREFIX = "mw-cache-";
const APP_SHELL_CACHE = `${APP_SHELL_PREFIX}${CACHE_VERSION}`;
// Change this only when the runtime-cache format or policy becomes incompatible.
// Keeping it stable lets large, previously loaded assets survive patch releases.
const RUNTIME_CACHE = `${RUNTIME_PREFIX}v1`;

const APP_SHELL_PATHS = [
	"index.html",
	"src/admin-regions.js",
	"src/army-formation.js",
	"src/audio.js",
	"src/benchmark-runtime.js",
	"src/bookmarks.js",
	"src/bootstrap.js",
	"src/camera-input.ts",
	"src/chronicle-view.js",
	"src/chronicle.js",
	"src/city-visibility.js",
	"src/config.js",
	"src/conflict-diplomacy.js",
	"src/conflict-personnel.js",
	"src/conflict-presentation.js",
	"src/conflict-reset.js",
	"src/conflict-resolution.js",
	"src/conflict-setup.js",
	"src/country-actions.js",
	"src/country-diplomacy.js",
	"src/country-export.js",
	"src/country-force-data.js",
	"src/country-force-profiles.js",
	"src/country-import-menu.js",
	"src/developer-controls.js",
	"src/dialogs.js",
	"src/dom.js",
	"src/editor-commands.js",
	"src/editor-file-controls.js",
	"src/editor-tool-controls.js",
	"src/editor.js",
	"src/engine.js",
	"src/entry.js",
	"src/flag-atlas.ts",
	"src/flag-manifest.js",
	"src/flags.js",
	"src/format.js",
	"src/formation-strength.js",
	"src/front-hover.js",
	"src/geo-raster-assets.js",
	"src/geo-raster-core.js",
	"src/geo-raster.js",
	"src/geo.js",
	"src/geographic-math.js",
	"src/geography-loader.js",
	"src/geopolitics.js",
	"src/i18n.js",
	"src/influence-grid.js",
	"src/inspector-controls.js",
	"src/inspectors.js",
	"src/live-world.js",
	"src/load-profiler.js",
	"src/local-files.js",
	"src/main.js",
	"src/map-camera.ts",
	"src/map-input.js",
	"src/map-projection.ts",
	"src/map-runtime.ts",
	"src/menu-controls.js",
	"src/newspaper.js",
	"src/occupation-regions.js",
	"src/peace-conference.js",
	"src/performance-profiler.js",
	"src/performance-reports.js",
	"src/performance-runtime.js",
	"src/preferences.js",
	"src/presentation-runtime.js",
	"src/reference-controls.js",
	"src/reference-overlay.js",
	"src/render-admin-regions.js",
	"src/render-atlas.js",
	"src/render-culling.js",
	"src/render-flags.js",
	"src/renderer.js",
	"src/river-lines.js",
	"src/runtime-context.js",
	"src/sandbox-controls.js",
	"src/saved-cells.js",
	"src/scenario-codec.js",
	"src/scenario-export.js",
	"src/scenario-loader.js",
	"src/scenario-menu.js",
	"src/scenario-territory.js",
	"src/scenario-theater.js",
	"src/settings.js",
	"src/simulation-calendar.js",
	"src/simulation-client.js",
	"src/simulation-clock.js",
	"src/simulation-controls.js",
	"src/simulation-engine.js",
	"src/simulation-metrics.js",
	"src/simulation-resize.js",
	"src/simulation-state.js",
	"src/simulation-world.js",
	"src/sound-engine.ts",
	"src/surrender.js",
	"src/timelapse-theater.js",
	"src/timelapse.js",
	"src/translations.js",
	"src/observer.js",
	"src/war-overview.js",
	"src/war-start.js",
	"src/wasm-sim-adapter.ts",
	"src/webgl-map-renderer.ts",
	"src/worker-asset-url.js",
	"styles/style.css",
	"styles/observer.css",
	"assets/fonts/barlow/Barlow-Medium.woff2",
	"assets/fonts/barlow/BarlowCondensed-SemiBold.woff2",
	"assets/fonts/playfair-display/latin.woff2",
	"assets/fonts/playfair-display/latin-ext.woff2",
	"assets/fonts/playfair-display/cyrillic.woff2",
	"assets/fonts/playfair-display/vietnamese.woff2",
	"assets/images/title-map.svg",
	"assets/ui/title-bg.webp",
	"assets/ui/loading-bg.webp",
	"assets/ui/scenario-modern-2026.webp",
	"assets/ui/scenario-ukraine-2023.webp",
	"assets/ui/crest-emblem.png",
	"assets/ui/brass-frame-corner.png",
	"assets/ui/panel-metal-tile.webp",
	"assets/ui/parchment-dark-tile.webp",
	"assets/ui/tension-globe.webp",
	"assets/ui/news/war-declared.webp",
	"assets/ui/news/capital-fallen.webp",
	"assets/ui/news/encirclement.webp",
	"assets/ui/news/capitulation.webp",
	"assets/ui/news/peace-treaty.webp",
	"assets/ui/news/peace-conference.webp",
	"assets/ui/news/intervention.webp",
	"assets/ui/news/lend-lease.webp",
	"assets/ui/bookmarks/eastern-front-2026.webp",
	"assets/ui/bookmarks/indo-pacific-2026.webp",
	"assets/ui/bookmarks/korean-peninsula-2026.webp",
	"assets/ui/bookmarks/bloc-war-2026.webp",
	"assets/atlas/coast-110m.bin.gz",
	"assets/atlas/coast-50m.bin.gz",
	"assets/wasm/mw_web_sim.wasm",
	"workers/geo-parse-worker.js",
	"workers/geo-raster-worker.js",
	"workers/scenario-worker.js",
	"workers/war-simulation-worker.js",
];

// The worker-lib `self` type does not know it is a service worker.
const serviceWorker = /** @type {ServiceWorkerGlobalScope} */ (
	/** @type {unknown} */ (self)
);

// Resolve against the registration scope instead of the origin root. This keeps
// installs working both locally and under a GitHub Pages project subpath.
const scopeUrl = new URL(serviceWorker.registration.scope);
const scopedUrl = (path) => new URL(path, scopeUrl).href;
const APP_SHELL_URLS = APP_SHELL_PATHS.map(scopedUrl);
const APP_SHELL_URL_SET = new Set(APP_SHELL_URLS);
const OFFLINE_SHELL_URL = scopedUrl("index.html");

function cacheable(response) {
	return response?.ok && response.type !== "opaque";
}

async function fetchAndCache(request, cacheName, cacheKey = request) {
	const response = await fetch(request);
	if (cacheable(response)) {
		const cache = await caches.open(cacheName);
		await cache.put(cacheKey, response.clone());
	}
	return response;
}

async function networkFirstNavigation(request) {
	try {
		// Always recheck HTML so a newly deployed worker/version can be discovered.
		return await fetchAndCache(request, APP_SHELL_CACHE, OFFLINE_SHELL_URL);
	} catch (_error) {
		return (
			(await caches.match(OFFLINE_SHELL_URL)) ||
			new Response("", { status: 504, statusText: "Offline" })
		);
	}
}

async function cacheFirstVersioned(request) {
	const cached = await caches.match(request, { cacheName: APP_SHELL_CACHE });
	if (cached) return cached;

	try {
		return await fetchAndCache(request, APP_SHELL_CACHE);
	} catch (_error) {
		return new Response("", { status: 504, statusText: "Offline" });
	}
}

async function staleWhileRevalidate(event) {
	const { request } = event;
	const cache = await caches.open(RUNTIME_CACHE);
	const cached = await cache.match(request);
	const refresh = fetch(request);
	const update = refresh.then(async (response) => {
		if (cacheable(response)) await cache.put(request, response.clone());
	});
	event.waitUntil(update.catch(() => undefined));

	if (cached) {
		// Serve warm scenarios/geodata immediately, but refresh them in the
		// background so the stable cache cannot remain stale indefinitely.
		return cached;
	}

	try {
		return await refresh;
	} catch (_error) {
		return new Response("", { status: 504, statusText: "Offline" });
	}
}

async function cacheFirstRuntime(request) {
	const cache = await caches.open(RUNTIME_CACHE);
	const cached = await cache.match(request);
	if (cached) return cached;
	try {
		return await fetchAndCache(request, RUNTIME_CACHE);
	} catch (_error) {
		return new Response("", { status: 504, statusText: "Offline" });
	}
}

serviceWorker.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(APP_SHELL_CACHE)
			.then((cache) => cache.addAll(APP_SHELL_URLS))
			.then(() => serviceWorker.skipWaiting()),
	);
});

serviceWorker.addEventListener("activate", (event) => {
	const currentCaches = new Set([APP_SHELL_CACHE, RUNTIME_CACHE]);
	const isModernWarsCache = (name) =>
		name.startsWith(APP_SHELL_PREFIX) ||
		name.startsWith(RUNTIME_PREFIX) ||
		name.startsWith(LEGACY_CACHE_PREFIX);

	event.waitUntil(
		caches
			.keys()
			.then((names) =>
				Promise.all(
					names
						.filter(
							(name) => isModernWarsCache(name) && !currentCaches.has(name),
						)
						.map((name) => caches.delete(name)),
				),
			)
			.then(() => serviceWorker.clients.claim()),
	);
});

serviceWorker.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET" || request.headers.has("range")) return;

	const url = new URL(request.url);
	if (url.origin !== scopeUrl.origin) return;

	if (request.mode === "navigate") {
		event.respondWith(networkFirstNavigation(request));
		return;
	}

	if (APP_SHELL_URL_SET.has(url.href)) {
		event.respondWith(cacheFirstVersioned(request));
		return;
	}

	// Versioned compiled scenarios are immutable. A cache hit must not trigger a
	// multi-megabyte background re-download on every rematch.
	if (
		/-v\d+\.mwsc\.gz$/.test(url.pathname) ||
		(url.pathname.endsWith(".mwr") && url.searchParams.has("rev"))
	) {
		event.respondWith(cacheFirstRuntime(request));
		return;
	}

	// Scenarios, geodata, images, audio, and other same-origin resources are
	// cached only after use and retained across normal patch releases.
	event.respondWith(staleWhileRevalidate(event));
});
