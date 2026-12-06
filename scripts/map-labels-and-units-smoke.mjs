import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import "./register-types.mjs";
import {
	getCityVisibilityMinPop,
	pickPrimaryCapital,
	shouldShowCityLabel,
	shouldShowCitySquare,
} from "../src/city-visibility.js";
import { decodeScenarioBinary } from "../src/scenario-codec.js";

const { MapCamera } = await import("../src/map-camera.ts");
const { computePuppetRgba, WebGLMapRenderer } = await import(
	"../src/webgl-map-renderer.ts"
);

// --- 1. Scenario capital & Ukrainian city spelling verification (world-map-2026-v3.mwsc.gz)
{
	const compressed = readFileSync(
		new URL(
			"../assets/maps/compiled/world-map-2026-v3.mwsc.gz",
			import.meta.url,
		),
	);
	const { scenario } = decodeScenarioBinary(gunzipSync(compressed));
	const idByIso = new Map();
	for (const m of scenario.metadata) {
		if (m?.iso2 && m.id > 0 && !idByIso.has(m.iso2)) idByIso.set(m.iso2, m.id);
	}

	const expectedCapitals = [
		["AZ", 1021, "Baku"],
		["BO", 1026, "La Paz"],
		["CI", 966, "Yamoussoukro"],
		["CO", 1237, "Bogota"],
		["GE", 949, "Tbilisi"],
		["IT", 1233, "Rome"],
		["ML", 942, "Bamako"],
		["SO", 840, "Mogadishu"],
		["SY", 1088, "Damascus"],
		["TH", 1195, "Bangkok"],
		["UA", 1189, "Kyiv"],
		["ZA", 816, "Pretoria"],
	];

	for (const [iso2, canonicalId, canonicalName] of expectedCapitals) {
		const cid = idByIso.get(iso2);
		assert.ok(cid > 0, `Missing country ${iso2}`);
		const countryCities = scenario.cities.filter((c) => c.ownerId === cid);
		const capitals = countryCities.filter((c) => c.isCapital);
		assert.ok(
			capitals.length <= 1,
			`${iso2} (${cid}) has ${capitals.length} capitals`,
		);
		assert.equal(capitals.length, 1, `${iso2} has canonical primary capital`);
		assert.equal(
			capitals[0].id,
			canonicalId,
			`${iso2} primary capital id matches ${canonicalId}`,
		);
		assert.match(
			capitals[0].name,
			new RegExp(canonicalName, "i"),
			`${iso2} capital is ${canonicalName}`,
		);
		const picked = pickPrimaryCapital(countryCities);
		assert.equal(picked?.id, canonicalId);
	}

	const uaId = idByIso.get("UA");
	const uaNames = scenario.cities
		.filter((c) => c.ownerId === uaId)
		.map((c) => c.name);
	assert.ok(uaNames.includes("Lviv"), "Ukraine contains normalized Lviv");
	assert.ok(uaNames.includes("Odesa"), "Ukraine contains normalized Odesa");
	assert.ok(uaNames.includes("Kyiv"), "Ukraine contains normalized Kyiv");
	assert.ok(!uaNames.includes("Lvov"), "Lvov must be normalized to Lviv");
	assert.ok(!uaNames.includes("Odessa"), "Odessa must be normalized to Odesa");
	assert.ok(!uaNames.includes("Kiev"), "Kiev must be normalized to Kyiv");
}

// --- 2. src/city-visibility.js unit checks
assert.equal(getCityVisibilityMinPop(3), Number.POSITIVE_INFINITY);
assert.equal(getCityVisibilityMinPop(4.99), Number.POSITIVE_INFINITY);
assert.equal(getCityVisibilityMinPop(5), 800_000);
assert.equal(getCityVisibilityMinPop(5.99), 800_000);
assert.equal(getCityVisibilityMinPop(6), 150_000);
assert.equal(getCityVisibilityMinPop(6.99), 150_000);
assert.equal(getCityVisibilityMinPop(7), 0);

const testCities = [
	{ id: 1, name: "Capital", lat: 50, lng: 30, pop: 500_000, isCapital: true },
	{
		id: 2,
		name: "Megacity",
		lat: 51,
		lng: 31,
		pop: 1_200_000,
		isCapital: false,
	},
	{ id: 3, name: "Regional", lat: 52, lng: 32, pop: 250_000, isCapital: false },
	{ id: 4, name: "Town", lat: 53, lng: 33, pop: 40_000, isCapital: false },
];

for (const zoom of [2, 4.9, 5, 5.5, 6, 6.5, 7, 9]) {
	for (const showNonCapitals of [true, false]) {
		for (const c of testCities) {
			assert.equal(
				shouldShowCitySquare(c, zoom, { showNonCapitals }),
				shouldShowCityLabel(c, zoom, { showNonCapitals }),
				`square/label parity at zoom=${zoom}, nonCap=${showNonCapitals}, city=${c.name}`,
			);
			if (!c.isCapital && zoom < 5) {
				assert.equal(
					shouldShowCitySquare(c, zoom, { showNonCapitals }),
					false,
					"zero non-capital city squares below zoom 5",
				);
			}
		}
	}
}

assert.equal(
	pickPrimaryCapital([
		{ id: 50, name: "SmallCap", lat: 0, lng: 0, pop: 100_000, isCapital: true },
		{ id: 20, name: "BigCap", lat: 0, lng: 0, pop: 900_000, isCapital: true },
		{
			id: 1,
			name: "MegaNonCap",
			lat: 0,
			lng: 0,
			pop: 5_000_000,
			isCapital: false,
		},
	])?.id,
	20,
);
assert.equal(
	pickPrimaryCapital([
		{ id: 12, name: "TieB", lat: 0, lng: 0, pop: 500_000, isCapital: true },
		{ id: 7, name: "TieA", lat: 0, lng: 0, pop: 500_000, isCapital: true },
	])?.id,
	7,
	"tie-breaks deterministically by lowest id",
);

// --- 3. WebGLMapRenderer: shared city thresholds, paused+zoom re-clustering, PALETTE_HEIGHT=5
function createWebGLHarness(initialZoom = 3) {
	const texImageCalls = [];
	const texSubImageCalls = [];
	const bufferSubDataCalls = [];
	let currentBoundVbo = null;

	const gl = {
		ARRAY_BUFFER: 0x8892,
		DYNAMIC_DRAW: 0x88e8,
		STATIC_DRAW: 0x88e4,
		TEXTURE_2D: 0x0de1,
		TEXTURE0: 0x84c0,
		TEXTURE1: 0x84c1,
		TEXTURE2: 0x84c2,
		TEXTURE3: 0x84c3,
		TEXTURE4: 0x84c4,
		TEXTURE5: 0x84c5,
		RGBA: 0x1908,
		RGBA8: 0x8058,
		RGBA32F: 0x8814,
		R8: 0x8229,
		RED: 0x1903,
		RG: 0x8227,
		RG8: 0x822b,
		R16UI: 0x8234,
		RED_INTEGER: 0x8d94,
		UNSIGNED_BYTE: 0x1401,
		UNSIGNED_SHORT: 0x1403,
		UNSIGNED_INT: 0x1405,
		FLOAT: 0x1406,
		UNPACK_ALIGNMENT: 0x0cf5,
		UNPACK_ROW_LENGTH: 0x0cf2,
		UNPACK_SKIP_PIXELS: 0x0cf4,
		UNPACK_SKIP_ROWS: 0x0cf3,
		NEAREST: 0x2600,
		LINEAR: 0x2601,
		CLAMP_TO_EDGE: 0x812f,
		REPEAT: 0x2901,
		TEXTURE_MIN_FILTER: 0x2801,
		TEXTURE_MAG_FILTER: 0x2800,
		TEXTURE_WRAP_S: 0x2802,
		TEXTURE_WRAP_T: 0x2803,
		VERTEX_SHADER: 0x8b31,
		FRAGMENT_SHADER: 0x8b30,
		COMPILE_STATUS: 0x8b81,
		LINK_STATUS: 0x8b82,
		BLEND: 0x0be2,
		SRC_ALPHA: 0x0302,
		ONE_MINUS_SRC_ALPHA: 0x0303,
		TRIANGLES: 0x0004,
		TRIANGLE_STRIP: 0x0005,
		getExtension: () => ({}),
		createShader: () => ({}),
		shaderSource() {},
		compileShader() {},
		getShaderParameter: () => true,
		getShaderInfoLog: () => "",
		createProgram: () => ({}),
		attachShader() {},
		linkProgram() {},
		getProgramParameter: () => true,
		getProgramInfoLog: () => "",
		deleteShader() {},
		useProgram() {},
		getUniformLocation: (_p, name) => ({ name }),
		createVertexArray: () => ({}),
		bindVertexArray() {},
		createBuffer: () => ({ id: Math.random() }),
		bindBuffer(_target, buf) {
			currentBoundVbo = buf;
		},
		bufferData() {},
		bufferSubData(_target, _offset, data) {
			bufferSubDataCalls.push({
				vbo: currentBoundVbo,
				floats: data.length,
				data: new Float32Array(data.buffer, data.byteOffset, data.length),
			});
		},
		enableVertexAttribArray() {},
		vertexAttribPointer() {},
		vertexAttribIPointer() {},
		vertexAttribDivisor() {},
		createTexture: () => ({ id: Math.random() }),
		activeTexture() {},
		bindTexture() {},
		texParameteri() {},
		pixelStorei() {},
		texImage2D(_t, _lvl, _intFmt, w, h) {
			texImageCalls.push({ w, h });
		},
		texSubImage2D(_t, _lvl, _x, _y, w, h, _fmt, _type, data) {
			texSubImageCalls.push({ w, h, data: data ? new Uint8Array(data) : null });
		},
		viewport() {},
		disable() {},
		enable() {},
		blendFunc() {},
		uniform1i() {},
		uniform1f() {},
		uniform2f() {},
		uniform3f() {},
		uniform4f() {},
		drawArrays() {},
		drawArraysInstanced() {},
		deleteBuffer() {},
		deleteTexture() {},
		deleteProgram() {},
		deleteVertexArray() {},
	};

	const mockBody = {
		classList: {
			tokens: new Set(),
			contains(c) {
				return this.tokens.has(c);
			},
			add(c) {
				this.tokens.add(c);
			},
			remove(c) {
				this.tokens.delete(c);
			},
		},
	};
	const origDoc = globalThis.document;
	const origWin = globalThis.window;
	const origDpr = globalThis.devicePixelRatio;
	globalThis.devicePixelRatio = 1;
	globalThis.window = { devicePixelRatio: 1 };
	globalThis.document = {
		body: mockBody,
		cookie: "",
		querySelectorAll: () => [],
		createElement: () => ({
			width: 960,
			height: 600,
			clientWidth: 960,
			clientHeight: 600,
			style: {},
			getContext(kind) {
				if (kind === "webgl2") return gl;
				return {
					clearRect() {},
					fillRect() {},
					strokeRect() {},
					drawImage() {},
					fillText() {},
					measureText: () => ({ width: 10 }),
				};
			},
		}),
	};

	const mapEl = {
		clientWidth: 960,
		clientHeight: 600,
		tabIndex: -1,
		classList: { add() {} },
		getBoundingClientRect: () => ({ left: 0, top: 0 }),
		appendChild() {},
		addEventListener() {},
		removeEventListener() {},
		focus() {},
	};
	const cam = new MapCamera(mapEl, {
		center: [50, 30],
		zoom: initialZoom,
		minZoom: 1,
		maxZoom: 10,
	});
	const renderer = new WebGLMapRenderer(cam);

	return {
		cam,
		renderer,
		texImageCalls,
		texSubImageCalls,
		bufferSubDataCalls,
		mockBody,
		cleanup() {
			globalThis.document = origDoc;
			globalThis.window = origWin;
			globalThis.devicePixelRatio = origDpr;
		},
	};
}

{
	const h = createWebGLHarness(3.0);
	try {
		assert.ok(
			h.texImageCalls.some((c) => c.w === 2048 && c.h === 5),
			"palette texture allocated with PALETTE_HEIGHT = 5",
		);

		// Verify city square counts match shared visibility cutoffs across zoom levels
		for (const zoom of [4.2, 5.5, 6.5, 7.5]) {
			h.bufferSubDataCalls.length = 0;
			h.renderer.uploadFx(testCities, null, null, zoom, true, false);
			const expected = testCities.filter((c) =>
				shouldShowCitySquare(c, zoom, { showNonCapitals: true }),
			).length;
			const last = h.bufferSubDataCalls.at(-1);
			const uploadedCities = last ? last.floats / 4 : 0;
			assert.equal(
				uploadedCities,
				expected,
				`uploadFx city square count matches shouldShowCitySquare at zoom=${zoom}`,
			);
			if (zoom < 5) {
				assert.equal(
					uploadedCities,
					1,
					"only capital city square below zoom 5",
				);
			}
		}

		// Paused + zoom re-clustering using rawPackedUnits & zoom bucket
		const packed = new Float32Array(18); // 3 units of country 1, side 0 at ~50N, 30E
		const packedU32 = new Uint32Array(packed.buffer);
		const unitCoords = [
			[30.0, 50.0],
			[30.05, 50.02],
			[30.08, 50.04],
		];
		unitCoords.forEach(([lng, lat], i) => {
			const off = i * 6;
			packed[off] = lng;
			packed[off + 1] = lat;
			packed[off + 2] = lng;
			packed[off + 3] = lat;
			packedU32[off + 4] =
				(1 & 0xffff) | (0 << 16) | (0 << 20) | (0 << 27) | (4 << 29);
			packed[off + 5] = 1.0;
		});

		h.cam.setView([50, 30], 3.0);
		h.renderer.uploadUnits(packed);
		assert.equal(
			h.renderer.getUnitStackBadges().length,
			1,
			"zoom=3 clusters 3 nearby units into 1 stack badge",
		);
		assert.equal(h.renderer.getUnitStackBadges()[0].count, 3);

		// Simulate paused zoom-in WITHOUT calling uploadUnits again
		const dummyGrid = new Uint16Array(16).fill(1);
		const dummyLand = new Uint8Array(16).fill(1);
		h.renderer.uploadFullGrid(
			4,
			4,
			dummyGrid,
			null,
			dummyLand,
			null,
			null,
			true,
			null,
			null,
		);
		h.cam.setView([50, 30], 7.0);
		h.bufferSubDataCalls.length = 0;
		h.renderer.render(
			{
				gridRes: 90,
				worldWidthDeg: 360,
				isWar: true,
				flagView: false,
				mapMode: 4,
				showUnits: true,
				showBattles: false,
				showFronts: false,
				bombsDisabled: true,
			},
			1.0,
		);
		assert.equal(
			h.renderer.getUnitStackBadges().length,
			0,
			"zoom=7 while paused unclusters units without re-uploading from worker",
		);
		assert.ok(
			h.bufferSubDataCalls.some((c) => c.floats === 18),
			"all 3 individual unit instances re-uploaded on paused zoom-in",
		);

		// Zoom back out while paused -> re-clusters to +3 badge
		h.cam.setView([50, 30], 3.0);
		h.renderer.render(
			{
				gridRes: 90,
				worldWidthDeg: 360,
				isWar: true,
				flagView: false,
				mapMode: 4,
				showUnits: true,
				showBattles: false,
				showFronts: false,
				bombsDisabled: true,
			},
			1.0,
		);
		assert.equal(h.renderer.getUnitStackBadges().length, 1);
		assert.equal(h.renderer.getUnitStackBadges()[0].count, 3);

		// Diplomacy puppet hatch palette row 4 & query
		h.renderer.updatePalette(
			[
				{ id: 1, rgba: [40, 120, 200, 1] },
				{ id: 2, rgba: [200, 80, 80, 1], overlordId: 1 },
			],
			["rgba(40, 120, 200, 1)", "rgba(200, 80, 80, 1)"],
			[[{ id: 1 }], [{ id: 2 }]],
			4,
			4,
			false,
			null,
			null,
		);
		h.renderer.setDiplomacyOverlay(new Map([[2, 1]]));
		assert.equal(h.renderer.getPuppetOverlord(2), 1);
		h.texSubImageCalls.length = 0;
		h.renderer.render(
			{
				gridRes: 90,
				worldWidthDeg: 360,
				isWar: true,
				flagView: false,
				mapMode: 4,
				showUnits: false,
				showBattles: false,
				showFronts: false,
				bombsDisabled: true,
			},
			1.0,
		);
		const palUpload = h.texSubImageCalls.find((c) => c.w === 2048 && c.h === 5);
		assert.ok(palUpload, "paletteData uploads with height = 5");
		const row4Offset = (4 * 2048 + 2) * 4;
		assert.equal(
			palUpload.data[row4Offset + 3],
			255,
			"puppet country id=2 has non-zero alpha in palette row 4",
		);
	} finally {
		h.cleanup();
	}
}

const webglSource = readFileSync(
	new URL("../src/webgl-map-renderer.ts", import.meta.url),
	"utf8",
);
assert.match(
	webglSource,
	/texelFetch\(u_paletteTex,\s*ivec2\(c\.owner,\s*4\),\s*0\)/,
	"Diplomacy mode fragment shader samples palette row 4 for puppet diagonal hatch",
);

// --- 4. ControlMapLayer (src/renderer.js): principal-axis sizing, \u2009 measurement,
//        occupiedBoxes cross-layer collision avoidance, use-system-font, 64px clustering, +N badges
const rendererSource = readFileSync(
	new URL("../src/renderer.js", import.meta.url),
	"utf8",
);
assert.match(
	rendererSource,
	/from "\.\/city-visibility\.js"/,
	"renderer.js imports shared city visibility helper",
);
assert.doesNotMatch(
	rendererSource,
	/bucketSize\s*=\s*8|Math\.floor\([^)]*\/\s*8\)/,
	"8x8 degree front clustering replaced by 64px screen-space clustering",
);

const anchorStart = rendererSource.indexOf("function getMapFontFamily");
const anchorEnd = rendererSource.indexOf("const ControlMapLayer =");
const layerStart = rendererSource.indexOf("const ControlMapLayer =");
const helperScript = `${rendererSource.slice(anchorStart, anchorEnd)}
var __LayerProto = ${rendererSource.slice(
	rendererSource.indexOf("{", layerStart),
	rendererSource.lastIndexOf(");"),
)};`;

function makeCanvasCtx() {
	const drawnTexts = [];
	const rects = [];
	const fontsUsed = [];
	const ctx = {
		font: "",
		textAlign: "left",
		textBaseline: "middle",
		lineJoin: "round",
		lineWidth: 1,
		fillStyle: "",
		strokeStyle: "",
		shadowColor: "",
		shadowBlur: 0,
		shadowOffsetY: 0,
		rotations: [],
		translations: [],
		save() {},
		restore() {},
		translate(x, y) {
			this.translations.push([x, y]);
		},
		rotate(a) {
			this.rotations.push(a);
		},
		measureText(text) {
			const match = /(\d+(?:\.\d+)?)px/.exec(this.font);
			const px = match ? Number(match[1]) : 12;
			// Count thin-space (\u2009) accurately so tracked text measures wider
			let units = 0;
			for (const ch of String(text)) {
				units += ch === "\u2009" ? 0.25 : 0.62;
			}
			return { width: units * px };
		},
		fillText(text, x, y) {
			fontsUsed.push(this.font);
			drawnTexts.push({
				text,
				x,
				y,
				font: this.font,
				align: this.textAlign,
				width: this.measureText(text).width,
			});
		},
		strokeText() {},
		fillRect(x, y, w, h) {
			rects.push({ x, y, w, h });
		},
		strokeRect() {},
	};
	return { ctx, drawnTexts, rects, fontsUsed };
}

{
	const classTokens = new Set();
	const countryMeta = [
		{ id: 1, name: "Moldova", displayName: "Moldova" },
		{ id: 2, name: "Diagonalia", displayName: "Diagonalia" },
	];
	const cityList = [
		{
			id: 1,
			name: "Chișinău",
			lat: 47.25,
			lng: 28.85,
			pop: 700_000,
			isCapital: true,
		},
		{
			id: 2,
			name: "Balti",
			lat: 47.76,
			lng: 27.92,
			pop: 120_000,
			isCapital: false,
		},
	];
	const sandbox = vm.createContext({
		document: {
			body: {
				classList: {
					contains: (c) => classTokens.has(c),
				},
			},
		},
		shouldShowCityLabel,
		CONFIG: { UNIT_TO_SOLDIER_RATIO: 10_000 },
		countryMetadata: countryMeta,
		cities: cityList,
		activeTheaterCities: [],
		showNonCapitalCities: true,
		sideColors: ["rgba(220, 60, 60, 1)", "rgba(60, 130, 220, 1)"],
		rgbaRe: /[^,]+(?=\))/,
		units: [],
		gameState: "SIMULATING",
		initialCombatants: [],
		sides: [[], []],
		countryCasualties: new Map(),
		map: { getZoom: () => 5.5 },
		mapRuntime: { Layer: { extend: (p) => p } },
		getGridIndex: () => 0,
		worldControlMap: null,
		landMask: null,
		worldWidthDeg: 360,
		worldHeightDeg: 180,
		borderFadeEnabled: false,
		disableCountryGradient: false,
		mountainsEnabled: false,
		terrainMask: null,
		riverMask: null,
		primaryOccupierMap: null,
		dominantSideMap: null,
		dmzMask: null,
		bombs: [],
		explosions: [],
		activeBattles: [],
		showBattleIndicators: false,
		showWarPlans: false,
		showCountryLabels: true,
		showUnitsVisually: true,
		showAdminRegions: false,
		hideCurvedLabels: false,
		viewMode: "political",
		mapMode: 0,
		allianceViewEnabled: false,
		cinematicMode: false,
		isPaused: false,
		simSpeed: 1,
		isCustomTerrain: false,
		currentScenarioContext: null,
		gameMode: "CONQUEST",
		gameTimeDate: { year: 2026, month: 11, day: 20 },
		godModeActive: false,
		preGodModeState: "SELECTING_P1",
		editingCountryId: 0,
		referenceImageUrl: null,
		referenceOverlay: null,
		refAboveTerrain: false,
		refOpacity: 0.5,
		weatherEnabled: false,
		dayNightEnabled: false,
		_allianceCacheDirty: false,
		clearAllianceCacheDirty() {},
		updateBattlefieldSoundscape() {},
		clearAdminRegionDrawing() {},
		drawAdminRegions() {},
		resolveRenderFlag: () => null,
		WebGLMapRenderer,
	});
	vm.runInContext(helperScript, sandbox);

	// Test computeLabelAnchors principal-axis sizing and diagonal rotation
	const gw = 120;
	const gh = 60;
	const grid = new Uint16Array(gw * gh);
	const land = new Uint8Array(gw * gh).fill(1);
	// Diagonal elongated country #2
	for (let y = 10; y < 50; y++) {
		const cx = Math.floor(20 + (y - 10) * 1.1);
		for (let x = cx - 4; x <= cx + 4; x++) {
			grid[y * gw + x] = 2;
		}
	}
	const anchors = sandbox.computeLabelAnchors(
		grid,
		null,
		land,
		gw,
		gh,
		false,
		1.0,
		2,
	);
	assert.equal(anchors.length, 1);
	assert.ok(anchors[0].fitMajorDeg > anchors[0].fitMinorDeg);
	assert.ok(
		Math.abs(anchors[0].angleRad) > 0.2,
		`diagonal country receives rotated principal axis (${anchors[0].angleRad})`,
	);

	// Test cross-layer collision avoidance: MOLDOVA country label vs Chișinău capital label
	const width = 960;
	const height = 600;
	const project = (lat, lng) => ({
		x: 480 + (lng - 28.85) * 60,
		y: 300 - (lat - 47.0) * 60,
	});
	const occupiedBoxes = [];
	const { ctx, drawnTexts, fontsUsed } = makeCanvasCtx();
	const layerObj = {
		...sandbox.__LayerProto,
		_labelAnchors: [
			{
				id: 1,
				count: 400,
				lat: 47.0,
				lng: 28.85,
				fitMajorDeg: 4.0,
				fitMinorDeg: 2.2,
				angleRad: 0,
			},
		],
		_glRenderer: {
			getUnitStackBadges: () => [
				{
					prevLat: 48,
					prevLng: 30,
					lat: 48,
					lng: 30,
					side: 0,
					countryId: 1,
					count: 3,
					strengthSum: 3,
				},
			],
		},
		_lastInterpAlpha: 1.0,
		_wasmUnits: null,
	};

	layerObj._drawCountryLabels(ctx, project, width, height, occupiedBoxes);
	assert.equal(occupiedBoxes.length, 1, "country label claims occupiedBoxes");
	const moldovaBox = occupiedBoxes[0];
	const moldovaText = drawnTexts[0].text;
	assert.ok(
		moldovaText.includes("\u2009"),
		"large country label uses \\u2009 thin-space tracking",
	);

	layerObj._drawCityLabels(
		ctx,
		project,
		5.5,
		width,
		height,
		false,
		occupiedBoxes,
	);
	assert.equal(
		occupiedBoxes.length,
		2,
		"Chișinău places via capital fallback offset",
	);
	const chisinauBox = occupiedBoxes[1];
	const overlaps =
		moldovaBox.left < chisinauBox.right &&
		moldovaBox.right > chisinauBox.left &&
		moldovaBox.top < chisinauBox.bottom &&
		moldovaBox.bottom > chisinauBox.top;
	assert.equal(
		overlaps,
		false,
		"MOLDOVA country label and CHIȘINĂU capital label bounding boxes do not overlap",
	);
	assert.equal(
		drawnTexts.some((d) => d.text === "Balti"),
		false,
		"non-capital city below zoom 6 threshold (120k < 800k) is not drawn",
	);

	// Test +N unit stack badge rendering
	layerObj._drawUnitStackBadges(ctx, project, 3.0, width, height);
	assert.ok(
		drawnTexts.some((d) => d.text === "+3"),
		"unit stack badge renders +3 text",
	);

	// Test 64px screen-space front clustering (replaces 8x8 degree buckets)
	// Place two units across an 8° longitude boundary (lng 7.95 and 8.05) within ~6px,
	// plus a third unit 120px away.
	const frontUnits = new Float32Array(18);
	const frontU32 = new Uint32Array(frontUnits.buffer);
	const samples = [
		[7.95, 45.0, 2.0],
		[8.05, 45.0, 3.0],
		[10.5, 45.0, 1.5],
	];
	samples.forEach(([lng, lat, str], idx) => {
		const off = idx * 6;
		frontUnits[off + 2] = lng;
		frontUnits[off + 3] = lat;
		frontU32[off + 4] = 1 | (0 << 16);
		frontUnits[off + 5] = str;
	});
	layerObj._wasmUnits = frontUnits;
	const frontProject = (lat, lng) => ({
		x: 200 + (lng - 7.95) * 60,
		y: 250 - (lat - 45.0) * 60,
	});
	const beforeTexts = drawnTexts.length;
	layerObj._drawFrontSoldierCounts(
		ctx,
		frontProject,
		width,
		height,
		true,
		occupiedBoxes,
	);
	const frontDrawn = drawnTexts.slice(beforeTexts);
	assert.equal(
		frontDrawn.length,
		1,
		"units across 8° boundary within 64px cluster together; isolated single unit suppressed",
	);
	assert.equal(frontDrawn[0].text, "50K");

	// Test use-system-font toggle in ControlMapLayer
	assert.match(fontsUsed[0], /Playfair Display/);
	classTokens.add("use-system-font");
	const sysFont = sandbox.getMapFontFamily("display");
	assert.match(sysFont, /system-ui/);
	assert.doesNotMatch(sysFont, /Playfair Display/);
}

// --- 5. src/render-admin-regions.js: use-system-font switching on real admin1 layer
{
	const origDoc = globalThis.document;
	const origFetch = globalThis.fetch;
	const origPath2D = globalThis.Path2D;
	const classTokens = new Set();
	globalThis.document = {
		cookie: "",
		body: { classList: { contains: (c) => classTokens.has(c) } },
		querySelectorAll: () => [],
	};
	globalThis.Path2D = class Path2D {
		moveTo() {}
		lineTo() {}
		closePath() {}
	};
	const gzBytes = readFileSync(
		new URL("../assets/geodata/admin1/regions.json.gz", import.meta.url),
	);
	globalThis.fetch = async () => new Response(gzBytes, { status: 200 });

	try {
		const { drawAdminRegions } = await import("../src/render-admin-regions.js");
		const layer = {};
		let resolveReady;
		const ready = new Promise((resolve) => {
			resolveReady = resolve;
		});
		const frame = {
			enabled: true,
			isCustomTerrain: false,
			currentZoom: 6.2,
			viewportKey: "ua-test",
			mapSize: { x: 960, y: 600 },
			viewBounds: {
				getWest: () => 22,
				getEast: () => 40,
				getSouth: () => 44,
				getNorth: () => 52,
			},
			project: (lat, lng) => ({
				x: 480 + (lng - 31) * 40,
				y: 300 - (lat - 48) * 40,
			}),
			ctx: null,
			onReady() {
				resolveReady();
			},
		};
		const { ctx } = makeCanvasCtx();
		ctx.setLineDash = () => {};
		ctx.stroke = () => {};
		frame.ctx = ctx;

		// First call triggers async loader; await onReady instead of a fixed timer
		drawAdminRegions.call(layer, frame);
		await ready;

		// Draw with Playfair Display
		drawAdminRegions.call(layer, frame);
		assert.match(ctx.font, /Playfair Display/);

		// Toggle use-system-font and verify admin region labels switch to system-ui
		classTokens.add("use-system-font");
		drawAdminRegions.call(layer, frame);
		assert.match(ctx.font, /system-ui/);
		assert.doesNotMatch(ctx.font, /Playfair Display/);
	} finally {
		globalThis.document = origDoc;
		globalThis.fetch = origFetch;
		globalThis.Path2D = origPath2D;
	}
}

// --- 9. Antimeridian / overseas label anchor regression (never label France as USA!)
{
	const rendererSrc = readFileSync(
		new URL("../src/renderer.js", import.meta.url),
		"utf8",
	);
	const fnStart = rendererSrc.indexOf("function computeLabelAnchors(");
	const fnEnd = rendererSrc.indexOf("\nconst ControlMapLayer =", fnStart);
	assert.ok(fnStart >= 0 && fnEnd > fnStart, "found computeLabelAnchors");
	const computeLabelAnchors = vm.runInNewContext(
		`(${rendererSrc.slice(fnStart, fnEnd)})`,
	);

	const W = 360;
	const H = 180;
	const res = 1.0;
	const grid = new Uint16Array(W * H);
	const land = new Uint8Array(W * H);
	// Country 1 (USA-like): big homeland at x=55..110 (lng -125..-70), y=120..142 (lat +30..+52)
	// plus tiny overseas/Aleutian cells at x=0..2 (lng -180) and x=358..359 (lng +179)
	for (let y = 120; y < 142; y++) {
		for (let x = 55; x < 110; x++) {
			grid[y * W + x] = 1;
			land[y * W + x] = 1;
		}
	}
	for (let y = 138; y < 141; y++) {
		for (const x of [0, 1, 358, 359]) {
			grid[y * W + x] = 1;
			land[y * W + x] = 1;
		}
	}
	// Extra remote overseas cell in East Asia pulling global centroid off homeland (C-shape/gap)
	for (let y = 125; y < 130; y++) {
		for (let x = 310; x < 340; x++) {
			grid[y * W + x] = 1;
			land[y * W + x] = 1;
		}
	}
	// Country 2 (France-like): right on prime meridian x=176..186 (lng -4..+6), y=132..142 (lat +42..+52)
	for (let y = 132; y < 142; y++) {
		for (let x = 176; x < 186; x++) {
			grid[y * W + x] = 2;
			land[y * W + x] = 1;
		}
	}
	// Country 3 (concave C-shape): centroid falls in empty water; must snap onto owned land
	for (let y = 40; y < 70; y++) {
		for (let x = 200; x < 204; x++) {
			grid[y * W + x] = 3;
			land[y * W + x] = 1;
		}
	}
	for (let x = 200; x < 224; x++) {
		for (const y of [40, 41, 42, 67, 68, 69]) {
			grid[y * W + x] = 3;
			land[y * W + x] = 1;
		}
	}

	const anchors = computeLabelAnchors(grid, null, land, W, H, false, res, 4);
	const a1 = anchors.find((a) => a.id === 1);
	const a2 = anchors.find((a) => a.id === 2);
	const a3 = anchors.find((a) => a.id === 3);
	assert.ok(a1 && a2 && a3, "all three countries anchored");
	assert.ok(
		a1.lng >= -125 && a1.lng <= -70 && a1.lat >= 30 && a1.lat <= 52,
		`multi-hemisphere USA anchor must stay on homeland, got (${a1.lat}, ${a1.lng})`,
	);
	assert.ok(
		Math.abs(a2.lng) <= 6 && a2.lat >= 42 && a2.lat <= 52,
		`France anchor must stay on France, got (${a2.lat}, ${a2.lng})`,
	);
	const c3x = Math.floor(a3.lng + 180);
	const c3y = Math.floor(a3.lat + 90);
	assert.equal(
		grid[c3y * W + c3x],
		3,
		`concave country anchor must snap onto an owned cell, got (${a3.lat}, ${a3.lng})`,
	);

	// Puppet tint stays tightly aligned with master while shifting slightly across sibling IDs
	const master = [44, 96, 178, 1];
	const puppet = [210, 40, 40, 1];
	const t1 = computePuppetRgba(puppet, master, 10);
	const t2 = computePuppetRgba(puppet, master, 11);
	assert.ok(
		t1[2] > t1[0] + 60,
		`puppet of blue master must stay strongly blue, got ${t1}`,
	);
	assert.notDeepEqual(t1, t2, "adjacent puppets get subtle shade separation");
}

console.log(
	"Map labels, shared city visibility, WebGL clustering, puppet palette, and system font smoke checks passed",
);
