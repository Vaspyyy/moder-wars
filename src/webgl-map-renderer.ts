/**
 * Single-canvas WebGL2 renderer for Modern Wars web edition.
 *
 * Replaces PixiJS (2 WebGL contexts), CPU marching-squares chunks, CPU coastline
 * mask rasterization, and 5 of the 7 DOM surfaces with:
 *   Pass 1: Fullscreen-triangle political map fragment shader (ocean, graticule,
 *           countries, vertical gradients, mountain shading, crisp 1px borders,
 *           thick war frontlines, occupation hatching, capture fades, Flag View).
 *   Pass 2: Single instanced draw call for all units/flags/ships with GPU
 *           interpolation between previous and current simulation positions.
 *   Pass 3: Single instanced draw call for battles, explosions, cities & missiles.
 */

import { shouldShowCitySquare } from "./city-visibility.js";
import { FlagAtlas, MAX_COUNTRIES } from "./flag-atlas.ts";
import type { MapCamera } from "./map-camera.ts";

function atlasColor(r: number, g: number, b: number): [number, number, number] {
	// Paradox grand-strategy (HOI4 / Victoria 3) cartographic grading:
	// rich painted pigments with controlled luminance so inner-border falloff,
	// topographic relief, and Playfair ivory labels sing with depth.
	const gray = r * 0.2126 + g * 0.7152 + b * 0.0722;
	const mr = r * 0.72 + gray * 0.2 + 10;
	const mg = g * 0.7 + gray * 0.22 + 10;
	const mb = b * 0.68 + gray * 0.24 + 12;
	return [
		Math.round(Math.min(198, Math.max(42, mr * 0.9))),
		Math.round(Math.min(196, Math.max(44, mg * 0.9))),
		Math.round(Math.min(198, Math.max(46, mb * 0.9))),
	];
}

function must<T>(value: T | null, label: string): T {
	if (!value) throw new Error(`Failed to allocate WebGL2 ${label}`);
	return value;
}

const PALETTE_HEIGHT = 5; // row 0: base, row 1: occupied/side, row 2: bounds, row 3: selection/flags, row 4: puppet overlord color

const MAP_VERT = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
	vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
	v_uv = pos * 0.5 + 0.5;
	gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const MAP_FRAG = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_gridTex;     // RGBA8: R=owner_lo, G=owner_hi(bits0-6)|nonCore(bit7), B=flags(bits0-1 land, bits2-5 side+1, bit6 DMZ, bit7 occupied), A=mountain
uniform sampler2D u_paletteTex;  // RGBA8: 2048x4
uniform sampler2D u_flagAtlas;   // RGBA8: 2048x2048 packed flags
uniform sampler2D u_flagRects;   // RGBA32F: 2048x1 (u0, v0, uw, vh)
uniform sampler2D u_fadeTex;     // R8: capture fade intensity (0..1)
uniform sampler2D u_coarseTex;   // RG8: R=supply quality/cutoff, G=log casualty heat

uniform vec4 u_camera;           // (tx, ty, scale, zoom)
uniform vec2 u_viewport;         // (cssWidth, cssHeight)
uniform vec4 u_gridInfo;         // (gridWidth, gridHeight, gridRes, worldWraps)
uniform vec4 u_options;          // (isWar, flagView, mountainsEnabled, disableGradient)
uniform vec4 u_highlights;       // (editingCountryId, hoverCountryId, borderFadeEnabled, timeSec)
uniform vec4 u_worldSpan;        // (minLng, minLat, spanLng, spanLat)
uniform vec4 u_atmosphere;       // (mapMode, weatherEnabled, seasonPhase01, dayNightEnabled)
uniform float u_sunLon;          // solar sub-point longitude in degrees (-180..180)

const float PI = 3.14159265359;

vec2 screenToMercator(vec2 px) {
	vec2 w0 = (px - u_camera.xy) / u_camera.z;
	return w0 / 256.0;
}

vec2 mercatorToLatLng(vec2 m) {
	float lng = m.x * 360.0 - 180.0;
	float y = PI * (1.0 - 2.0 * m.y);
	float lat = degrees(atan(sinh(y)));
	return vec2(lng, lat);
}

float hash21(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	float a = hash21(i);
	float b = hash21(i + vec2(1.0, 0.0));
	float c = hash21(i + vec2(0.0, 1.0));
	float d = hash21(i + vec2(1.0, 1.0));
	return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// 3-octave FBM for rich cartographic ocean bathymetry & topographic land texture
float fbm(vec2 p) {
	float v = 0.0;
	v += 0.55 * valueNoise(p);
	v += 0.30 * valueNoise(p * 2.13 + vec2(17.1, 31.7));
	v += 0.15 * valueNoise(p * 4.41 + vec2(53.4, 11.2));
	return v;
}

struct CellData {
	int owner;
	int land;
	int side;     // -1 = neutral, 0..7 = side
	bool occupied;
	bool nonCore; // true when sovereign owner != de jure core
	float mtn;
};

CellData fetchCell(ivec2 p, ivec2 gsize, bool wraps) {
	if (wraps) {
		p.x = ((p.x % gsize.x) + gsize.x) % gsize.x;
	}
	if (p.x < 0 || p.x >= gsize.x || p.y < 0 || p.y >= gsize.y) {
		return CellData(0, 0, -1, false, false, 0.0);
	}
	vec4 t = texelFetch(u_gridTex, p, 0);
	int lo = int(round(t.r * 255.0));
	int hi = int(round(t.g * 255.0));
	int b = int(round(t.b * 255.0));
	int owner = lo + (hi & 127) * 256;
	bool nonCore = (hi & 128) != 0;
	int land = b & 3;
	int side = ((b >> 2) & 15) - 1;
	bool occupied = (b & 128) != 0;
	return CellData(owner, land, side, occupied, nonCore, t.a);
}

int cellKey(CellData c) {
	if (c.land == 0) return -1;
	// Group solely by military owner so a nation's core territory and its own
	// adjacent occupied cells merge weight along the frontline (no pinched arches).
	return c.owner;
}

// Smooth 2x2 bilinear dominance sampling: eliminates pixelated staircases at every zoom!
CellData sampleSmoothCell(vec2 gc, ivec2 gsize, bool wraps, out float smoothMtn, out vec2 mtnSlope) {
	vec2 shifted = gc - 0.5;
	ivec2 p0 = ivec2(floor(shifted));
	vec2 f = fract(shifted);

	CellData c00 = fetchCell(p0, gsize, wraps);
	CellData c10 = fetchCell(p0 + ivec2(1, 0), gsize, wraps);
	CellData c01 = fetchCell(p0 + ivec2(0, 1), gsize, wraps);
	CellData c11 = fetchCell(p0 + ivec2(1, 1), gsize, wraps);

	float m0 = mix(c00.mtn, c10.mtn, f.x);
	float m1 = mix(c01.mtn, c11.mtn, f.x);
	smoothMtn = mix(m0, m1, f.y);
	mtnSlope = vec2(
		mix(c10.mtn - c00.mtn, c11.mtn - c01.mtn, f.y),
		mix(c01.mtn - c00.mtn, c11.mtn - c10.mtn, f.x)
	);

	int k00 = cellKey(c00);
	int k10 = cellKey(c10);
	int k01 = cellKey(c01);
	int k11 = cellKey(c11);

	float w00 = (1.0 - f.x) * (1.0 - f.y);
	float w10 = f.x * (1.0 - f.y);
	float w01 = (1.0 - f.x) * f.y;
	float w11 = f.x * f.y;

	if (k00 == k10 && k00 == k01 && k00 == k11) {
		if (c00.occupied != c10.occupied || c00.occupied != c01.occupied || c00.occupied != c11.occupied) {
			float occW =
				(c00.occupied ? w00 : 0.0) +
				(c10.occupied ? w10 : 0.0) +
				(c01.occupied ? w01 : 0.0) +
				(c11.occupied ? w11 : 0.0);
			c00.occupied = occW >= 0.5;
		}
		if (c00.nonCore != c10.nonCore || c00.nonCore != c01.nonCore || c00.nonCore != c11.nonCore) {
			float ncW =
				(c00.nonCore ? w00 : 0.0) +
				(c10.nonCore ? w10 : 0.0) +
				(c01.nonCore ? w01 : 0.0) +
				(c11.nonCore ? w11 : 0.0);
			c00.nonCore = ncW >= 0.5;
		}
		return c00;
	}

	float s00 = w00 + (k10 == k00 ? w10 : 0.0) + (k01 == k00 ? w01 : 0.0) + (k11 == k00 ? w11 : 0.0);
	float s10 = w10 + (k00 == k10 ? w00 : 0.0) + (k01 == k10 ? w01 : 0.0) + (k11 == k10 ? w11 : 0.0);
	float s01 = w01 + (k00 == k01 ? w00 : 0.0) + (k10 == k01 ? w10 : 0.0) + (k11 == k01 ? w11 : 0.0);
	float s11 = w11 + (k00 == k11 ? w00 : 0.0) + (k10 == k11 ? w10 : 0.0) + (k01 == k11 ? w01 : 0.0);

	// Break diagonal 2x2 checkerboard saddle pinches cleanly instead of forming X-bowties.
	if (k00 == k11 && k10 == k01 && k00 != k10 && k00 > 0 && k10 > 0) {
		if (k00 > k10) {
			s00 += 0.14;
			s11 += 0.14;
		} else {
			s10 += 0.14;
			s01 += 0.14;
		}
	}

	CellData best = c00;
	int bestK = k00;
	float bestS = s00;
	if (s10 > bestS) { best = c10; bestK = k10; bestS = s10; }
	if (s01 > bestS) { best = c01; bestK = k01; bestS = s01; }
	if (s11 > bestS) { best = c11; bestK = k11; }

	// Compute smooth occupied & nonCore flags strictly among corners matching the winning owner.
	if (best.land > 0) {
		float occW = 0.0;
		float ncW = 0.0;
		float ownW = 0.0;
		if (k00 == bestK) { ownW += w00; if (c00.occupied) occW += w00; if (c00.nonCore) ncW += w00; }
		if (k10 == bestK) { ownW += w10; if (c10.occupied) occW += w10; if (c10.nonCore) ncW += w10; }
		if (k01 == bestK) { ownW += w01; if (c01.occupied) occW += w01; if (c01.nonCore) ncW += w01; }
		if (k11 == bestK) { ownW += w11; if (c11.occupied) occW += w11; if (c11.nonCore) ncW += w11; }
		best.occupied = occW > ownW * 0.5;
		best.nonCore = ncW > ownW * 0.5;
	}
	return best;
}

// Fast smooth owner/land/side lookup so border rims & frontline ribbons hug the exact smooth curve.
ivec3 sampleSmoothMeta(vec2 gc, ivec2 gsize, bool wraps) {
	vec2 shifted = gc - 0.5;
	ivec2 p0 = ivec2(floor(shifted));
	vec2 f = fract(shifted);

	CellData c00 = fetchCell(p0, gsize, wraps);
	CellData c10 = fetchCell(p0 + ivec2(1, 0), gsize, wraps);
	CellData c01 = fetchCell(p0 + ivec2(0, 1), gsize, wraps);
	CellData c11 = fetchCell(p0 + ivec2(1, 1), gsize, wraps);

	int k00 = cellKey(c00);
	int k10 = cellKey(c10);
	int k01 = cellKey(c01);
	int k11 = cellKey(c11);
	if (k00 == k10 && k00 == k01 && k00 == k11) {
		return ivec3(c00.owner, c00.land, c00.side);
	}

	float w00 = (1.0 - f.x) * (1.0 - f.y);
	float w10 = f.x * (1.0 - f.y);
	float w01 = (1.0 - f.x) * f.y;
	float w11 = f.x * f.y;

	float s00 = w00 + (k10 == k00 ? w10 : 0.0) + (k01 == k00 ? w01 : 0.0) + (k11 == k00 ? w11 : 0.0);
	float s10 = w10 + (k00 == k10 ? w00 : 0.0) + (k01 == k10 ? w01 : 0.0) + (k11 == k10 ? w11 : 0.0);
	float s01 = w01 + (k00 == k01 ? w00 : 0.0) + (k10 == k01 ? w10 : 0.0) + (k11 == k01 ? w11 : 0.0);
	float s11 = w11 + (k00 == k11 ? w00 : 0.0) + (k10 == k11 ? w10 : 0.0) + (k01 == k11 ? w01 : 0.0);

	if (k00 == k11 && k10 == k01 && k00 != k10 && k00 > 0 && k10 > 0) {
		if (k00 > k10) {
			s00 += 0.14;
			s11 += 0.14;
		} else {
			s10 += 0.14;
			s01 += 0.14;
		}
	}

	CellData best = c00;
	float bestS = s00;
	if (s10 > bestS) { best = c10; bestS = s10; }
	if (s01 > bestS) { best = c01; bestS = s01; }
	if (s11 > bestS) { best = c11; }
	return ivec3(best.owner, best.land, best.side);
}

// Fast 1-tap owner/land lookup for soft multi-ring inner-border & coastal glow
CellData sampleFast(vec2 gc, ivec2 gsize, bool wraps) {
	return fetchCell(ivec2(floor(gc)), gsize, wraps);
}

vec3 oceanColor(vec2 vUv, vec2 ll, float zoom) {
	// Victoria 3 / HOI4 rich cartographic deep bathymetry ocean
	vec3 deepC = vec3(0.055, 0.105, 0.148);
	vec3 midC = vec3(0.088, 0.162, 0.215);
	vec3 poleC = vec3(0.048, 0.090, 0.132);
	float latNorm = clamp((ll.y + 85.0) / 170.0, 0.0, 1.0);
	vec3 col = latNorm < 0.5
		? mix(poleC, midC, latNorm * 2.0)
		: mix(midC, deepC, (latNorm - 0.5) * 2.0);

	// Subtle procedural bathymetric currents & archival sea texture
	float seaNoise = fbm(ll * 0.16 + vec2(3.1, 7.4));
	float fineSea = valueNoise(ll * 1.45);
	col *= mix(0.88, 1.12, seaNoise);
	col += (fineSea - 0.5) * 0.014;

	// Subtle antique cartographic graticule lines
	float spacing = zoom < 3.5 ? 30.0 : (zoom < 5.8 ? 10.0 : 5.0);
	vec2 dLL = max(abs(dFdx(ll)), abs(dFdy(ll)));
	vec2 gridDist = abs(fract(ll / spacing + 0.5) - 0.5) * spacing;
	vec2 line = 1.0 - smoothstep(vec2(0.0), dLL * 1.1, gridDist);
	float grat = max(line.x, line.y);
	col = mix(col, vec3(0.76, 0.68, 0.52), grat * 0.075);

	// Subtle vignette around screen edges like HOI4 war-room lighting
	vec2 vigUv = vUv - 0.5;
	float vig = 1.0 - dot(vigUv, vigUv) * 0.42;
	return col * vig;
}

vec3 applyLivingAtmosphere(vec3 col, vec2 ll, float smoothMtn, float topoNoise, bool isLand, int mapMode) {
	float timeSec = u_highlights.w;
	bool weatherOn = u_atmosphere.y > 0.5;
	float seasonPhase = u_atmosphere.z;
	bool dayNightOn = u_atmosphere.w > 0.5;

	// 1. Seasonal snowline & winter frost (Political & Terrain modes)
	if (weatherOn && isLand && (mapMode == 0 || mapMode == 1)) {
		float winterWave = cos(seasonPhase * 6.2831853); // +1 Jan (N winter), -1 Jul (S winter)
		float northLine = 58.0 - winterWave * 14.5 - smoothMtn * 24.0 + (topoNoise - 0.5) * 9.0;
		float southLine = 56.0 + winterWave * 11.5 - smoothMtn * 24.0 + (topoNoise - 0.5) * 9.0;
		float snowN = smoothstep(northLine - 5.5, northLine + 6.5, ll.y);
		float snowS = smoothstep(southLine - 5.5, southLine + 6.5, -ll.y);
		float alpineSnow = smoothstep(0.62, 0.88, smoothMtn);
		float snow = clamp(max(max(snowN, snowS), alpineSnow * 0.75), 0.0, 1.0);
		float snowStrength = mapMode == 1 ? 0.68 : 0.34;
		col = mix(col, vec3(0.86, 0.90, 0.94), snow * snowStrength);
	}

	// 2. Slow-drifting atmospheric cloud shadows & faint high-altitude haze
	if (weatherOn && (mapMode == 0 || mapMode == 1)) {
		vec2 wind1 = vec2(timeSec * 0.055, timeSec * 0.012);
		vec2 wind2 = vec2(timeSec * 0.028, -timeSec * 0.016);
		float c1 = fbm(ll * 0.095 - wind1);
		float c2 = valueNoise(ll * 0.22 - wind2 + vec2(9.2, 4.1));
		float cloud = smoothstep(0.56, 0.84, c1 * 0.72 + c2 * 0.28);
		col *= (1.0 - cloud * 0.14);
		col = mix(col, vec3(0.84, 0.88, 0.92), cloud * 0.055);
	}

	// 3. Optional real astronomical Day / Night Terminator with golden dusk band
	if (dayNightOn) {
		float decl = radians(-23.44 * cos(seasonPhase * 6.2831853));
		float latR = radians(clamp(ll.y, -85.0, 85.0));
		float dLonR = radians(ll.x - u_sunLon);
		float sunDot = sin(latR) * sin(decl) + cos(latR) * cos(decl) * cos(dLonR);
		float nightMix = 1.0 - smoothstep(-0.14, 0.16, sunDot);
		float duskBand = exp(-pow((sunDot + 0.01) * 9.5, 2.0));
		col = mix(col, col * vec3(0.38, 0.44, 0.58), nightMix);
		col += vec3(0.14, 0.07, 0.03) * duskBand * (isLand ? 0.85 : 0.55);
	}

	return col;
}

void main() {
	vec2 px = vec2(v_uv.x * u_viewport.x, (1.0 - v_uv.y) * u_viewport.y);
	vec2 merc = screenToMercator(px);
	vec2 ll = mercatorToLatLng(merc);
	ivec2 gsize = ivec2(u_gridInfo.xy);
	bool wraps = u_gridInfo.w > 0.5;

	if (
		merc.y < 0.0 ||
		merc.y > 1.0 ||
		(!wraps &&
			(ll.x < u_worldSpan.x ||
				ll.x > u_worldSpan.x + u_worldSpan.z ||
				ll.y < u_worldSpan.y ||
				ll.y > u_worldSpan.y + u_worldSpan.w))
	) {
		outColor = vec4(oceanColor(v_uv, ll, u_camera.w), 1.0);
		return;
	}

	vec2 gc = vec2(
		(ll.x + 180.0) / u_gridInfo.z,
		(ll.y + 90.0) / u_gridInfo.z
	);
	vec2 dgcX = dFdx(gc);
	vec2 dgcY = dFdy(gc);

	float smoothMtn = 0.0;
	vec2 mtnSlope = vec2(0.0);
	float _tmpM = 0.0;
	vec2 _tmpS = vec2(0.0);

	CellData c = sampleSmoothCell(gc, gsize, wraps, smoothMtn, mtnSlope);
	CellData cx = sampleSmoothCell(gc + dgcX, gsize, wraps, _tmpM, _tmpS);
	CellData cy = sampleSmoothCell(gc + dgcY, gsize, wraps, _tmpM, _tmpS);

	bool isWar = u_options.x > 0.5;
	bool flagView = u_options.y > 0.5;
	bool mtnOn = u_options.z > 0.5;
	bool noGrad = u_options.w > 0.5;
	int editId = int(u_highlights.x);
	int hoverId = int(u_highlights.y);
	int mapMode = int(round(u_atmosphere.x));

	vec3 col;
	if (c.land == 0) {
		col = oceanColor(v_uv, ll, u_camera.w);
		// Multi-ring shallow coastal turquoise shelf glow (Victoria 3 / HOI4 ocean style)
		float shelf = 0.0;
		for (int k = 0; k < 8; k++) {
			float ang = float(k) * 0.78539816;
			vec2 dir = vec2(cos(ang), sin(ang));
			vec2 o1 = dir.x * dgcX * 2.5 + dir.y * dgcY * 2.5;
			vec2 o2 = dir.x * dgcX * 7.5 + dir.y * dgcY * 7.5;
			if (sampleFast(gc + o1, gsize, wraps).land > 0) shelf += 0.14;
			if (sampleFast(gc + o2, gsize, wraps).land > 0) shelf += 0.06;
		}
		shelf = clamp(shelf, 0.0, 1.0);
		if (shelf > 0.01) {
			col = mix(col, vec3(0.20, 0.42, 0.48), shelf * 0.55);
		}
		// Crisp coastal shoreline foam/shadow
		if (cx.land > 0 || cy.land > 0) {
			col = mix(col, vec3(0.46, 0.66, 0.68), 0.38);
		}
		col = applyLivingAtmosphere(col, ll, 0.0, 0.5, false, mapMode);
		outColor = vec4(col, 1.0);
		return;
	}

	// Procedural topographic terrain base (warm olive-slate plains & rocky highlands)
	float topoNoise = fbm(ll * 0.48 + vec2(11.3, 5.7));
	float microGrain = valueNoise(ll * 4.2);
	vec3 terrainBase = mix(
		vec3(0.145, 0.155, 0.135),
		vec3(0.215, 0.210, 0.175),
		topoNoise
	);
	// Subtle topographic contour lines on highlands
	float contourElev = smoothMtn * 6.0 + topoNoise * 1.6;
	float contourLine = 1.0 - smoothstep(0.0, 0.06, abs(fract(contourElev) - 0.5));
	terrainBase *= (1.0 - contourLine * 0.065);

	// HOI4 / Victoria 3 signature: inner-border painted color band + smooth frontline ribbon
	float innerRim = 0.0;
	float hostileRibbon = 0.0;
	for (int k = 0; k < 8; k++) {
		float ang = float(k) * 0.78539816;
		vec2 dir = vec2(cos(ang), sin(ang));
		vec2 o1 = dir.x * dgcX * 2.6 + dir.y * dgcY * 2.6;
		ivec3 n1 = sampleSmoothMeta(gc + o1, gsize, wraps);
		if (n1.y == 0 || n1.x != c.owner) innerRim += 0.15;
		if (isWar && c.side >= 0 && n1.z >= 0 && n1.z != c.side) {
			hostileRibbon += 0.22;
		}
		if ((k & 1) == 0) {
			vec2 o2 = dir.x * dgcX * 6.8 + dir.y * dgcY * 6.8;
			ivec3 n2 = sampleSmoothMeta(gc + o2, gsize, wraps);
			if (n2.y == 0 || n2.x != c.owner) innerRim += 0.13;
			if (isWar && c.side >= 0 && n2.z >= 0 && n2.z != c.side) {
				hostileRibbon += 0.08;
			}
		}
	}
	innerRim = clamp(innerRim, 0.0, 1.0);
	hostileRibbon = clamp(hostileRibbon, 0.0, 1.0);

	if (c.owner <= 0 || c.owner >= 2048) {
		col = terrainBase;
	} else {
		vec4 baseP = texelFetch(u_paletteTex, ivec2(c.owner, 0), 0);
		vec4 occP = texelFetch(u_paletteTex, ivec2(c.owner, 1), 0);
		vec4 bnd = texelFetch(u_paletteTex, ivec2(c.owner, 2), 0);
		vec4 selP = texelFetch(u_paletteTex, ivec2(c.owner, 3), 0);

		vec3 nationCol = baseP.rgb;

		if (flagView) {
			vec4 frect = texelFetch(u_flagRects, ivec2(c.owner, 0), 0);
			if (frect.z > 0.0) {
				vec2 gnorm = gc / vec2(gsize);
				vec2 span = max(vec2(0.0005), bnd.zw - bnd.xy);
				vec2 localUv = clamp((gnorm - bnd.xy) / span, 0.0, 1.0);
				localUv.y = 1.0 - localUv.y;
				vec2 atlasUv = frect.xy + localUv * frect.zw;
				vec4 fcol = texture(u_flagAtlas, atlasUv);
				col = mix(terrainBase, fcol.rgb * 0.90, fcol.a * 0.85);
			} else {
				col = mix(terrainBase, nationCol, 0.72);
			}
		} else {
			// HOI4 / Victoria 3 painted border falloff into textured topographic interior!
			float fillOpacity = noGrad ? 0.82 : mix(0.56, 0.94, innerRim);
			col = mix(terrainBase, nationCol, fillOpacity);
			// Subtle luminous painted rim inside borders
			col = mix(col, nationCol * 1.18, innerRim * 0.38);
		}

		// Refined HOI4 / Victoria 3 occupation shading: subtle fine diagonal hatching
		// over muted occupier tint so terrain, labels & division counters stay crisp.
		if (isWar && c.occupied) {
			vec3 sideAccent = (c.side >= 0 && c.side < 8)
				? texelFetch(u_paletteTex, ivec2(2040 + c.side, 1), 0).rgb
				: occP.rgb;
			vec3 occTint = mix(col * 0.88, sideAccent, 0.18);
			float diag = mod(gl_FragCoord.x + gl_FragCoord.y, 10.0);
			float lightLine = smoothstep(0.0, 0.9, diag) * (1.0 - smoothstep(1.5, 2.4, diag));
			float darkLine = smoothstep(4.6, 5.4, diag) * (1.0 - smoothstep(6.0, 6.8, diag));
			vec3 hatchHi = mix(occP.rgb, sideAccent, 0.42);
			col = mix(occTint, hatchHi, lightLine * 0.28);
			col *= (1.0 - darkLine * 0.16);
		}

		// Warm burnished-gold capture pulse
		if (isWar && u_highlights.z > 0.5) {
			ivec2 fp = ivec2(floor(gc));
			if (wraps) fp.x = ((fp.x % gsize.x) + gsize.x) % gsize.x;
			if (fp.x >= 0 && fp.x < gsize.x && fp.y >= 0 && fp.y < gsize.y) {
				float fade = texelFetch(u_fadeTex, fp, 0).r;
				if (fade > 0.01) {
					col = mix(col, vec3(0.95, 0.78, 0.36), fade * 0.55);
				}
			}
		}

		// Demilitarized zones from peace conferences: a pale cream dashed hatch, in peace and war
		{
			ivec2 dp = ivec2(floor(gc));
			if (wraps) dp.x = ((dp.x % gsize.x) + gsize.x) % gsize.x;
			if (dp.x >= 0 && dp.x < gsize.x && dp.y >= 0 && dp.y < gsize.y) {
				int db = int(round(texelFetch(u_gridTex, dp, 0).b * 255.0));
				if ((db & 64) != 0 && (db & 3) != 0) {
					float d1 = mod(gl_FragCoord.x - gl_FragCoord.y, 9.0);
					float dash = smoothstep(0.0, 1.0, d1) * (1.0 - smoothstep(1.8, 2.8, d1));
					col = mix(col, vec3(0.93, 0.89, 0.76), 0.12 + dash * 0.45);
				}
			}
		}

		// Setup selection gilded wash
		int selSide = int(round(selP.r * 255.0)) - 1;
		if (!isWar && selSide >= 0) {
			vec4 sideCol = texelFetch(u_paletteTex, ivec2(2040 + selSide, 1), 0);
			col = mix(col, sideCol.rgb, 0.28 + innerRim * 0.25);
		}

		if (c.owner == hoverId) {
			col = mix(col, vec3(0.96, 0.90, 0.74), 0.16);
		}
		if (c.owner == editId) {
			col = mix(col, vec3(0.92, 0.74, 0.34), 0.26);
		}
	}

	// Sculpted 3D directional topographic mountain hillshading
	if ((mtnOn || mapMode == 1) && smoothMtn > 0.01) {
		vec3 norm = normalize(vec3(-mtnSlope.x * 5.2, -mtnSlope.y * 5.2, 1.0));
		float sun = clamp(dot(norm, normalize(vec3(-0.58, 0.64, 0.50))), 0.30, 1.32);
		float hillMix = mapMode == 1 ? clamp(smoothMtn * 3.0, 0.0, 0.96) : clamp(smoothMtn * 2.5, 0.0, 0.90);
		col *= mix(1.0, sun * (1.0 - smoothMtn * 0.14), hillMix);
	}

	// Specialized HOI4 / Victoria 3 Map Modes (Terrain=1, Supply=2, Casualties=3, Diplomacy=4)
	if (mapMode == 1) {
		// Rich physical terrain & hypsometric elevation palette
		float aridBand = exp(-pow((abs(ll.y) - 24.0) / 11.5, 2.0)) * smoothstep(0.32, 0.72, topoNoise);
		vec3 lowland = mix(vec3(0.18, 0.28, 0.16), vec3(0.29, 0.34, 0.19), topoNoise);
		vec3 desert = mix(vec3(0.54, 0.46, 0.30), vec3(0.44, 0.36, 0.24), topoNoise);
		vec3 highland = mix(vec3(0.38, 0.34, 0.25), vec3(0.47, 0.44, 0.40), smoothstep(0.28, 0.68, smoothMtn));
		vec3 phys = mix(lowland, desert, aridBand * (1.0 - smoothstep(0.15, 0.45, smoothMtn)));
		phys = mix(phys, highland, smoothstep(0.10, 0.55, smoothMtn));
		if (smoothMtn > 0.01) {
			vec3 norm = normalize(vec3(-mtnSlope.x * 6.8, -mtnSlope.y * 6.8, 1.0));
			float sun = clamp(dot(norm, normalize(vec3(-0.58, 0.64, 0.50))), 0.26, 1.38);
			phys *= mix(1.0, sun, clamp(smoothMtn * 3.2, 0.0, 0.95));
		}
		// Faint political border wash so nation shapes remain legible
		col = mix(phys, col, innerRim * 0.26);
	} else if (mapMode == 2) {
		// Supply & Logistics Heatmap (driven by live Rust coarse BFS supply distance!)
		float gray = dot(col, vec3(0.299, 0.587, 0.114));
		vec3 baseSlate = mix(vec3(gray * 0.42), col * 0.45, 0.25);
		vec2 ovUv = clamp(gc / vec2(gsize), vec2(0.0), vec2(1.0));
		float sup = texture(u_coarseTex, ovUv).r;
		if (sup > 0.96) {
			// Cut-off encircled pocket: pulsing crimson hazard!
			float pulse = 0.72 + 0.28 * sin(u_highlights.w * 5.2);
			col = mix(baseSlate, vec3(0.92, 0.15, 0.17) * pulse, 0.84);
		} else if (sup > 0.04) {
			vec3 lowCol = vec3(0.88, 0.30, 0.14);
			vec3 midCol = vec3(0.90, 0.70, 0.20);
			vec3 highCol = vec3(0.16, 0.74, 0.38);
			vec3 supCol = sup < 0.52
				? mix(lowCol, midCol, clamp((sup - 0.08) / 0.44, 0.0, 1.0))
				: mix(midCol, highCol, clamp((sup - 0.52) / 0.42, 0.0, 1.0));
			col = mix(baseSlate, supCol, 0.76);
		} else {
			col = baseSlate;
		}
	} else if (mapMode == 3) {
		// Casualty Heatmap (bloodiest battlefields glowing amber -> crimson!)
		float gray = dot(col, vec3(0.299, 0.587, 0.114));
		vec3 baseDark = mix(vec3(gray * 0.34), col * 0.36, 0.22);
		vec2 ovUv = clamp(gc / vec2(gsize), vec2(0.0), vec2(1.0));
		float heat = texture(u_coarseTex, ovUv).g;
		if (heat > 0.03) {
			vec3 h1 = vec3(0.86, 0.56, 0.14);
			vec3 h2 = vec3(0.92, 0.20, 0.12);
			vec3 h3 = vec3(1.00, 0.86, 0.62);
			vec3 hCol = heat < 0.50
				? mix(h1, h2, heat * 2.0)
				: mix(h2, h3, (heat - 0.50) * 2.0);
			col = mix(baseDark, hCol, clamp(smoothstep(0.03, 0.25, heat) * 0.88, 0.0, 0.92));
		} else {
			col = baseDark;
		}
	} else if (mapMode == 4) {
		// Diplomacy & Alliances: bold coalition colors during war, muted neutral world
		if (isWar) {
			if (c.side >= 0 && c.side < 8) {
				vec3 sideCol = texelFetch(u_paletteTex, ivec2(2040 + c.side, 1), 0).rgb;
				col = mix(terrainBase, sideCol, mix(0.64, 0.94, innerRim));
			} else {
				col = mix(terrainBase, vec3(0.22, 0.23, 0.22), 0.65);
			}
		}
		// Puppet visual identity: diagonal overlord-tinted dashed hatch in Diplomacy mode
		if (c.owner > 0 && c.owner < 2048) {
			vec4 puppetP = texelFetch(u_paletteTex, ivec2(c.owner, 4), 0);
			if (puppetP.a > 0.5) {
				float pDiag = mod(gl_FragCoord.x - gl_FragCoord.y, 14.0);
				float pStripe = smoothstep(1.5, 2.5, pDiag) * (1.0 - smoothstep(6.2, 7.2, pDiag));
				float pDash = step(4.0, mod(gl_FragCoord.x + gl_FragCoord.y, 16.0));
				vec3 hatchCol = mix(puppetP.rgb, vec3(0.96, 0.88, 0.64), 0.32);
				col = mix(col * 0.72, hatchCol, pStripe * (0.58 + 0.32 * pDash));
			}
		}
		// Unintegrated / non-core territory: reverse-diagonal warm amber-rust hatch in Diplomacy mode
		if (c.nonCore && !c.occupied) {
			float ncDiag = mod(gl_FragCoord.x + gl_FragCoord.y, 11.0);
			float ncStripe = smoothstep(1.0, 2.0, ncDiag) * (1.0 - smoothstep(4.2, 5.2, ncDiag));
			bool isSelectedOwner = (c.owner > 0 && c.owner == editId);
			vec3 ncCol = isSelectedOwner ? vec3(0.98, 0.64, 0.26) : vec3(0.84, 0.44, 0.22);
			col = mix(col * 0.84, ncCol, 0.14 + ncStripe * (isSelectedOwner ? 0.62 : 0.46));
		}
	}

	// Living atmospheric pass: seasonal snowline, drifting cloud shadows, optional day/night terminator
	col = applyLivingAtmosphere(col, ll, smoothMtn, topoNoise, true, mapMode);

	// Fine archival cartographic parchment grain
	col += (microGrain - 0.5) * 0.024;

	// HOI4 Dual-Color Frontline Ribbon hugging each side of the active front!
	if (isWar && hostileRibbon > 0.02 && c.side >= 0 && c.side < 8) {
		vec3 sideCol = texelFetch(u_paletteTex, ivec2(2040 + c.side, 1), 0).rgb;
		col = mix(col, mix(sideCol, vec3(0.98, 0.92, 0.78), 0.14), hostileRibbon * 0.46);
	}

	// Crisp engraved coastlines, national borders & war frontline core
	bool coastEdge = (cx.land == 0 || cy.land == 0);
	bool borderEdge = (c.owner != cx.owner || c.owner != cy.owner);
	bool frontEdge = isWar && (
		(c.side >= 0 && cx.side >= 0 && c.side != cx.side) ||
		(c.side >= 0 && cy.side >= 0 && c.side != cy.side)
	);

	if (!frontEdge && isWar && u_camera.w >= 4.0) {
		CellData cxm = sampleSmoothCell(gc - dgcX, gsize, wraps, _tmpM, _tmpS);
		CellData cym = sampleSmoothCell(gc - dgcY, gsize, wraps, _tmpM, _tmpS);
		frontEdge =
			(c.side >= 0 && cxm.side >= 0 && c.side != cxm.side) ||
			(c.side >= 0 && cym.side >= 0 && c.side != cym.side);
	}

	if (coastEdge) {
		col = vec3(0.04, 0.08, 0.11);
	} else if (frontEdge) {
		col = vec3(0.06, 0.04, 0.03);
	} else if (borderEdge) {
		vec4 selP = (c.owner > 0 && c.owner < 2048)
			? texelFetch(u_paletteTex, ivec2(c.owner, 3), 0)
			: vec4(0.0);
		int selSide = int(round(selP.r * 255.0)) - 1;
		if (!isWar && selSide >= 0) {
			vec4 sideCol = texelFetch(u_paletteTex, ivec2(2040 + selSide, 1), 0);
			col = mix(sideCol.rgb, vec3(0.95, 0.85, 0.58), 0.25);
		} else if (!isWar && c.owner == editId) {
			col = vec3(0.92, 0.74, 0.34);
		} else {
			col = mix(col, flagView ? vec3(0.95, 0.92, 0.84) : vec3(0.08, 0.07, 0.06), flagView ? 0.55 : 0.76);
		}
	}

	// Subtle war-room edge vignette
	vec2 vigUv = v_uv - 0.5;
	col *= 1.0 - dot(vigUv, vigUv) * 0.28;

	outColor = vec4(col, 1.0);
}
`;

// Instanced HOI4 3D-Beveled Division Counter Shader
const UNIT_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_pos;      // (prevLng, prevLat, currLng, currLat)
layout(location = 2) in uint a_meta;     // bit-packed uint32
layout(location = 3) in float a_str;     // strength multiplier

uniform vec4 u_camera;     // (tx, ty, scale, zoom)
uniform vec2 u_viewport;   // (cssWidth, cssHeight)
uniform float u_interp;    // 0..1 interpolation alpha
uniform sampler2D u_flagRects;
uniform sampler2D u_paletteTex;

out vec2 v_local;
out vec4 v_flagRect;
out vec4 v_sideColor;
out float v_flags;
out float v_str;
out float v_kind;
out float v_org;

const float PI = 3.14159265359;

vec2 latLngToScreen(float lng, float lat) {
	float clat = radians(clamp(lat, -85.05112878, 85.05112878));
	float u = (lng + 180.0) / 360.0;
	float v = (1.0 - log(tan(PI * 0.25 + clat * 0.5)) / PI) * 0.5;
	vec2 w0 = vec2(u, v) * 256.0;
	return w0 * u_camera.z + u_camera.xy;
}

void main() {
	float dlng = a_pos.z - a_pos.x;
	if (dlng > 180.0) dlng -= 360.0;
	else if (dlng < -180.0) dlng += 360.0;
	float lng = a_pos.x + dlng * u_interp;
	float lat = mix(a_pos.y, a_pos.w, u_interp);

	vec2 center = latLngToScreen(lng, lat);

	if (center.x < -40.0 || center.x > u_viewport.x + 40.0 ||
		center.y < -40.0 || center.y > u_viewport.y + 40.0) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}

	uint bits = a_meta;
	int country = int(bits & 0xFFFFu);
	int side = int((bits >> 16u) & 0xFu);
	uint flags = (bits >> 20u) & 0x7Fu;
	uint kind = (bits >> 27u) & 0x3u;
	uint orgTier = (bits >> 29u) & 0x7u;

	// Zoom-adaptive HOI4 counter sizing: sleek miniature flags along continental fronts
	// when zoomed out, expanding smoothly to full readable NATO brigade counters up close.
	// Standing peacetime garrisons (side == 15) render slightly sleeker so active wars pop.
	float zoomScale = clamp(pow(1.24, u_camera.w - 3.2), 0.50, 2.35);
	bool isPeacetime = (side == 15) || ((flags & 64u) != 0u);
	float roleScale = isPeacetime ? (((flags & 4u) != 0u) ? 0.94 : 0.80) : 1.0;
	vec2 size = vec2(14.0, 9.6) * zoomScale * roleScale;

	vec2 px = center + a_corner * size;
	vec2 ndc = vec2((px.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (px.y / u_viewport.y) * 2.0);
	gl_Position = vec4(ndc, 0.0, 1.0);

	v_local = a_corner + 0.5;
	v_flagRect = (country > 0 && country < 2048)
		? texelFetch(u_flagRects, ivec2(country, 0), 0)
		: vec4(0.0);
	v_sideColor = isPeacetime
		? texelFetch(u_paletteTex, ivec2(clamp(country, 0, 2047), 0), 0)
		: texelFetch(u_paletteTex, ivec2(2040 + clamp(side, 0, 7), 1), 0);
	v_flags = float(flags);
	v_str = a_str;
	v_kind = float(kind);
	v_org = float(orgTier) / 7.0;
}
`;

const UNIT_FRAG = `#version 300 es
precision highp float;

in vec2 v_local;
in vec4 v_flagRect;
in vec4 v_sideColor;
in float v_flags;
in float v_str;
in float v_kind;
in float v_org;

uniform sampler2D u_flagAtlas;

out vec4 outColor;

void main() {
	int flags = int(v_flags + 0.5);
	int kind = int(v_kind + 0.5);
	bool atSea = (flags & 1) != 0;
	bool encircled = (flags & 2) != 0;
	bool boosted = (flags & 4) != 0;
	bool inBattle = (flags & 32) != 0;
	bool peacetime = (flags & 64) != 0;
	float baseAlpha = peacetime ? (boosted ? 0.94 : 0.78) : 1.0;

	if (atSea) {
		vec2 p = v_local;
		bool hull = p.y > 0.55 && p.y < 0.84 && p.x > (p.y - 0.55) * 0.55 + 0.05 && p.x < 0.95 - (p.y - 0.55) * 0.55;
		bool bridge = p.y > 0.24 && p.y <= 0.55 && p.x > 0.34 && p.x < 0.66;
		bool mast = p.y > 0.10 && p.y <= 0.24 && p.x > 0.46 && p.x < 0.54;
		bool wake = p.y >= 0.84 && p.y < 0.93 && p.x > 0.14 && p.x < 0.86;
		if (hull) {
			vec3 c = p.y < 0.67 ? v_sideColor.rgb : vec3(0.14, 0.17, 0.20);
			outColor = vec4(c, 0.97);
			return;
		}
		if (bridge || mast) {
			outColor = vec4(0.84, 0.82, 0.76, 0.96);
			return;
		}
		if (wake) {
			outColor = vec4(0.68, 0.86, 0.92, 0.38);
			return;
		}
		discard;
	}

	vec2 p = v_local;

	// Soft cast drop shadow
	if (p.x > 0.91 || p.y > 0.89) {
		if (p.x > 0.09 && p.y > 0.11) {
			outColor = vec4(0.0, 0.0, 0.0, 0.52);
			return;
		}
		discard;
	}

	vec2 c = vec2(p.x / 0.91, p.y / 0.89);

	// Outer crisp dark hairline so counters separate cleanly from any map color
	float bx = min(c.x, 1.0 - c.x);
	float by = min(c.y, 1.0 - c.y);
	if (bx < 0.032 || by < 0.048) {
		outColor = vec4(0.04, 0.05, 0.06, 0.98 * baseAlpha);
		return;
	}

	// Side-colored beveled frame (crimson on encirclement, warm gold when in active battle,
	// muted slate-brass for standing peacetime garrisons, amber when mobilizing on a crisis border)
	if (bx < 0.072 || by < 0.105) {
		bool topLeftBevel = (c.x < 0.072 || c.y < 0.105);
		vec3 baseEdge = peacetime
			? (boosted ? vec3(0.92, 0.68, 0.24) : vec3(0.46, 0.44, 0.38))
			: (encircled
				? vec3(0.96, 0.20, 0.16)
				: (inBattle
					? vec3(0.96, 0.72, 0.24)
					: (boosted
						? mix(v_sideColor.rgb, vec3(0.92, 0.76, 0.34), 0.45)
						: mix(v_sideColor.rgb, vec3(0.18, 0.20, 0.24), 0.18))));
		vec3 col = topLeftBevel ? min(vec3(1.0), baseEdge * 1.24) : baseEdge * 0.56;
		outColor = vec4(col, 0.99 * baseAlpha);
		return;
	}

	// Bold left faction crest stripe for instant side identification
	if (c.x < 0.155) {
		float sheen = mix(1.16, 0.78, c.y);
		vec3 stripeCol = peacetime
			? (boosted ? vec3(0.88, 0.64, 0.22) : mix(v_sideColor.rgb, vec3(0.32, 0.34, 0.38), 0.42))
			: v_sideColor.rgb;
		outColor = vec4(min(vec3(1.0), stripeCol * sheen), baseAlpha);
		return;
	}

	// Crisp divider between faction stripe and flag
	if (c.x < 0.175) {
		outColor = vec4(0.05, 0.06, 0.07, baseAlpha);
		return;
	}

	// HOI4 Dual Micro-Bars at bottom: Real Green Organization (top) + Amber Strength (bottom)
	if (c.y > 0.73) {
		float barX = (c.x - 0.175) / 0.753;
		float strFill = clamp(v_str * 0.78, 0.12, 1.0);
		float orgFill = clamp(v_org, 0.04, 1.0);
		if (c.y < 0.805) {
			// Real HOI4 Organization bar (emerald -> yellow -> crimson when collapsing)
			vec3 orgCol = peacetime
				? (boosted ? vec3(0.88, 0.74, 0.28) : vec3(0.42, 0.62, 0.46))
				: (orgFill > 0.55
					? vec3(0.36, 0.80, 0.40)
					: (orgFill > 0.28 ? vec3(0.88, 0.78, 0.26) : vec3(0.92, 0.26, 0.22)));
			outColor = vec4(barX <= orgFill ? orgCol : vec3(0.07, 0.09, 0.10), baseAlpha);
		} else if (c.y < 0.835) {
			outColor = vec4(0.04, 0.05, 0.06, baseAlpha);
		} else {
			// HOI4 Amber/Orange Strength bar
			vec3 strCol = peacetime ? vec3(0.66, 0.56, 0.34) : vec3(0.90, 0.66, 0.22);
			outColor = vec4(barX <= strFill ? strCol : vec3(0.07, 0.09, 0.10), baseAlpha);
		}
		return;
	}

	// Encircled red hazard notch in top-right
	if (encircled && c.x > 0.77 && c.y < 0.34) {
		outColor = vec4(0.96, 0.18, 0.16, 1.0);
		return;
	}

	// National flag inset (0.175 .. 0.575)
	if (c.x < 0.575) {
		if (v_flagRect.z > 0.0) {
			vec2 fuv = vec2((c.x - 0.175) / 0.40, (c.y - 0.105) / 0.625);
			vec2 uv = v_flagRect.xy + clamp(fuv, 0.0, 1.0) * v_flagRect.zw;
			vec4 fc = texture(u_flagAtlas, uv);
			float gloss = mix(1.05, 0.88, fuv.y);
			outColor = vec4(fc.rgb * gloss, baseAlpha);
		} else {
			outColor = vec4(mix(v_sideColor.rgb, vec3(0.16, 0.19, 0.22), 0.25), baseAlpha);
		}
		return;
	}

	// Crisp divider between flag and NATO plate
	if (c.x < 0.595) {
		outColor = vec4(0.05, 0.06, 0.07, baseAlpha);
		return;
	}

	// Right faction-tinted NATO Combined-Arms plate (lift saturation so wartime counters pop;
	// keep peacetime standing garrisons calm and recessed).
	vec2 boxUv = vec2((c.x - 0.595) / 0.333, (c.y - 0.105) / 0.625);
	float sideLuma = dot(v_sideColor.rgb, vec3(0.299, 0.587, 0.114));
	vec3 vividSide = peacetime
		? clamp(mix(vec3(sideLuma), v_sideColor.rgb, 0.72), 0.0, 1.0)
		: clamp(mix(vec3(sideLuma), v_sideColor.rgb, 1.48), 0.0, 1.0);
	vec3 plateBase = peacetime
		? mix(vividSide * 0.42, vec3(0.11, 0.13, 0.16), 0.56)
		: mix(vividSide * 0.68, vec3(0.07, 0.09, 0.12), 0.18);
	vec3 plate = plateBase * mix(1.18, 0.74, boxUv.y);
	vec3 symCol = inBattle
		? vec3(1.0, 0.88, 0.44)
		: (peacetime
			? (boosted ? vec3(0.98, 0.84, 0.46) : vec3(0.84, 0.82, 0.76))
			: (kind == 1
				? vec3(0.99, 0.90, 0.58)
				: vec3(0.98, 0.96, 0.91)));
	bool drawSym = false;
	if (kind == 1) {
		// NATO Armor: elongated track oval
		vec2 q = vec2((boxUv.x - 0.5) * 1.15, (boxUv.y - 0.5) * 1.65);
		float r = length(q);
		drawSym = abs(r - 0.33) < 0.095;
	} else if (kind == 2) {
		// NATO Artillery: solid central dot
		drawSym = length(boxUv - vec2(0.5)) < 0.21;
	} else if (kind == 3) {
		// NATO Amphibious / Marine: anchor cross + lower arc
		bool stem = abs(boxUv.x - 0.5) < 0.09 && boxUv.y > 0.18 && boxUv.y < 0.80;
		bool bar = abs(boxUv.y - 0.34) < 0.09 && boxUv.x > 0.24 && boxUv.x < 0.76;
		vec2 aq = vec2((boxUv.x - 0.5) * 1.2, (boxUv.y - 0.56) * 1.3);
		bool fluke = boxUv.y > 0.55 && abs(length(aq) - 0.30) < 0.095;
		drawSym = stem || bar || fluke;
	} else {
		// NATO Infantry: crossed rifles X
		float d1 = abs(boxUv.x - boxUv.y);
		float d2 = abs(boxUv.x - (1.0 - boxUv.y));
		float crossLine = min(d1, d2);
		bool inInset = boxUv.x > 0.15 && boxUv.x < 0.85 && boxUv.y > 0.15 && boxUv.y < 0.85;
		drawSym = inInset && crossLine < 0.13;
	}
	outColor = vec4(drawSym ? symCol : plate, baseAlpha);
}
`;

// Instanced FX pass (beveled cities, gold-star capitals, HOI4 battle bubbles, explosions)
const FX_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_inst; // (lng, lat, radiusPx, kind_and_param)

uniform vec4 u_camera;
uniform vec2 u_viewport;
uniform vec3 u_dayNight; // (enabled, sunLonDeg, seasonPhase01)

out vec2 v_local;
out float v_kind;
out float v_night;

const float PI = 3.14159265359;

vec2 latLngToScreen(float lng, float lat) {
	float clat = radians(clamp(lat, -85.05112878, 85.05112878));
	float u = (lng + 180.0) / 360.0;
	float v = (1.0 - log(tan(PI * 0.25 + clat * 0.5)) / PI) * 0.5;
	vec2 w0 = vec2(u, v) * 256.0;
	return w0 * u_camera.z + u_camera.xy;
}

void main() {
	vec2 center = latLngToScreen(a_inst.x, a_inst.y);
	float night = 0.0;
	if (u_dayNight.x > 0.5 && a_inst.w < 1.5) {
		float decl = radians(-23.44 * cos(u_dayNight.z * 6.2831853));
		float latR = radians(clamp(a_inst.y, -85.0, 85.0));
		float dLonR = radians(a_inst.x - u_dayNight.y);
		float sunDot = sin(latR) * sin(decl) + cos(latR) * cos(decl) * cos(dLonR);
		night = 1.0 - smoothstep(-0.14, 0.14, sunDot);
	}
	float r = a_inst.z * (1.0 + night * 1.45);
	if (center.x < -r || center.x > u_viewport.x + r ||
		center.y < -r || center.y > u_viewport.y + r) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	vec2 px = center + a_corner * (r * 2.0);
	vec2 ndc = vec2((px.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (px.y / u_viewport.y) * 2.0);
	gl_Position = vec4(ndc, 0.0, 1.0);
	v_local = a_corner * 2.0;
	v_kind = a_inst.w;
	v_night = night;
}
`;

const FX_FRAG = `#version 300 es
precision highp float;

in vec2 v_local;
in float v_kind;
in float v_night;
out vec4 outColor;

void main() {
	vec2 a = abs(v_local);
	float d = length(v_local);
	if (v_kind < 0.5) {
		// Paradox City Marker + warm illuminated urban glow on night side
		float coreScale = 1.0 + v_night * 1.45;
		vec2 ac = a * coreScale;
		float sq = max(ac.x, ac.y);
		if (sq <= 0.90) {
			vec3 col = sq > 0.62 ? vec3(0.08, 0.07, 0.06) : mix(vec3(0.86, 0.82, 0.73), vec3(1.0, 0.90, 0.58), v_night);
			outColor = vec4(col, 0.95);
			return;
		}
		if (v_night > 0.05 && d < 1.0) {
			float glow = pow(1.0 - d, 2.2) * v_night * 0.78;
			outColor = vec4(vec3(1.0, 0.78, 0.36), glow);
			return;
		}
		discard;
	} else if (v_kind < 1.5) {
		// Paradox Capital Medallion + golden night-time metropolis halo
		float coreScale = 1.0 + v_night * 1.45;
		float dc = d * coreScale;
		if (dc <= 0.98) {
			if (dc > 0.76) {
				float rim = mix(0.82, 0.45, v_local.y * 0.5 + 0.5);
				outColor = vec4(vec3(0.82, 0.66, 0.30) * rim, 0.98);
				return;
			}
			float ang = atan(v_local.y, v_local.x) + 1.5707963;
			float starR = 0.46 + 0.24 * cos(ang * 5.0);
			vec3 col = dc < starR ? vec3(0.98, 0.84, 0.42) : vec3(0.11, 0.12, 0.14);
			outColor = vec4(col, 0.98);
			return;
		}
		if (v_night > 0.05 && d < 1.0) {
			float glow = pow(1.0 - d, 2.0) * v_night * 0.88;
			outColor = vec4(vec3(1.0, 0.80, 0.38), glow);
			return;
		}
		discard;
	} else if (v_kind < 2.5) {
		// HOI4 Circular Battle Progress Bubble: brass bezel + crimson battle emblem
		if (d > 0.96) discard;
		if (d > 0.74) {
			// Burnished brass outer bezel
			float shade = mix(1.18, 0.55, v_local.y * 0.5 + 0.5);
			outColor = vec4(vec3(0.78, 0.62, 0.28) * shade, 0.98);
			return;
		}
		float xdist = min(abs(v_local.x - v_local.y), abs(v_local.x + v_local.y));
		bool swords = d < 0.52 && xdist < 0.15;
		vec3 bg = mix(vec3(0.68, 0.18, 0.15), vec3(0.32, 0.08, 0.08), d);
		outColor = vec4(swords ? vec3(0.98, 0.86, 0.52) : bg, 0.95);
	} else {
		// Tactical Strike / Explosion shockwave
		float life = clamp(v_kind - 3.0, 0.0, 1.0);
		if (d > 1.0) discard;
		float ring = smoothstep(0.55, 0.82, d) * (1.0 - smoothstep(0.86, 1.0, d));
		float core = (1.0 - d) * life;
		vec3 col = mix(vec3(0.92, 0.28, 0.14), vec3(1.0, 0.88, 0.52), clamp(core + ring * 0.6, 0.0, 1.0));
		outColor = vec4(col, clamp((core * 0.72 + ring * 0.92) * life, 0.0, 1.0));
	}
}
`;

function compileShader(
	gl: WebGL2RenderingContext,
	type: number,
	source: string,
): WebGLShader {
	const shader = gl.createShader(type);
	if (!shader) throw new Error("Failed to create shader");
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const log = gl.getShaderInfoLog(shader) || "Shader compile error";
		gl.deleteShader(shader);
		throw new Error(log);
	}
	return shader;
}

function linkProgram(
	gl: WebGL2RenderingContext,
	vs: string,
	fs: string,
): WebGLProgram {
	const v = compileShader(gl, gl.VERTEX_SHADER, vs);
	const f = compileShader(gl, gl.FRAGMENT_SHADER, fs);
	const prog = gl.createProgram();
	if (!prog) throw new Error("Failed to create program");
	gl.attachShader(prog, v);
	gl.attachShader(prog, f);
	gl.linkProgram(prog);
	gl.deleteShader(v);
	gl.deleteShader(f);
	if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
		const log = gl.getProgramInfoLog(prog) || "Program link error";
		gl.deleteProgram(prog);
		throw new Error(log);
	}
	return prog;
}

const PUPPET_TONE_SHIFTS = [-10, 8, 15] as const;

/**
 * Derive a puppet nation's map RGB very close to its sovereign root overlord (88% master,
 * 12% puppet original) with a subtle deterministic shade shift so adjacent subjects of the
 * same empire remain visually distinct while clearly belonging to the same bloc.
 */
export function computePuppetRgba(
	puppetRgba: number[],
	masterRgba: number[],
	puppetId: number,
): [number, number, number, number] {
	const shift = PUPPET_TONE_SHIFTS[Math.abs(puppetId | 0) % 3];
	const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
	return [
		clamp(masterRgba[0] * 0.88 + puppetRgba[0] * 0.12 + shift),
		clamp(masterRgba[1] * 0.88 + puppetRgba[1] * 0.12 + shift),
		clamp(masterRgba[2] * 0.88 + puppetRgba[2] * 0.12 + shift),
		1,
	];
}

function parseColorRgba(color: string): [number, number, number, number] {
	const m = color?.match(/[\d.]+/g);
	if (!m || m.length < 3) return [180, 180, 180, 255];
	return [
		Math.min(255, Math.max(0, Math.round(Number(m[0])))),
		Math.min(255, Math.max(0, Math.round(Number(m[1])))),
		Math.min(255, Math.max(0, Math.round(Number(m[2])))),
		255,
	];
}

export interface UnitStackBadge {
	prevLat: number;
	prevLng: number;
	lat: number;
	lng: number;
	side: number;
	countryId: number;
	count: number;
	strengthSum: number;
}

export interface WebGLMapOptions {
	isWar: boolean;
	flagView: boolean;
	mountainsEnabled: boolean;
	disableGradient: boolean;
	borderFadeEnabled: boolean;
	editingCountryId: number;
	hoverCountryId: number;
	worldWidthDeg: number;
	worldHeightDeg: number;
	gridRes: number;
	showUnits: boolean;
	showBattles: boolean;
	mapMode?: number;
	weatherEnabled?: boolean;
	seasonPhase?: number;
	dayNightEnabled?: boolean;
	sunLon?: number;
}

export class WebGLMapRenderer {
	readonly canvas: HTMLCanvasElement;
	readonly gl: WebGL2RenderingContext;
	readonly flagAtlas: FlagAtlas;

	private mapProg: WebGLProgram;
	private unitProg: WebGLProgram;
	private fxProg: WebGLProgram;
	private emptyVao: WebGLVertexArrayObject;
	private unitVao: WebGLVertexArrayObject;
	private fxVao: WebGLVertexArrayObject;
	private quadVbo: WebGLBuffer;
	private unitInstanceVbo: WebGLBuffer;
	private fxInstanceVbo: WebGLBuffer;

	private gridTex: WebGLTexture;
	private paletteTex: WebGLTexture;
	private fadeTex: WebGLTexture;
	private coarseTex: WebGLTexture;
	private coarseWidth = 0;
	private coarseHeight = 0;

	private gridWidth = 0;
	private gridHeight = 0;
	private gridRgba = new Uint8Array(0);
	private fadeBytes = new Uint8Array(0);
	private fadeActiveCells: number[] = [];
	private paletteData = new Uint8Array(MAX_COUNTRIES * PALETTE_HEIGHT * 4);
	private paletteDirty = true;

	private unitCount = 0;
	private unitCapacityFloats = 0;
	private rawPackedUnits = new Float32Array(0);
	private rawUnitFloats = 0;
	private clusteredUnitsScratch = new Float32Array(0);
	private clusteredUnitsU32 = new Uint32Array(0);
	private unitStackBadges: UnitStackBadge[] = [];
	private lastClusterZoomBucket = Number.NaN;
	private unitsNeedUpload = false;
	private diplomacyOverlords: Map<number, number> | null = null;
	private lastCountryMetaById = new Map<
		number,
		{ rgba?: number[]; overlordId?: number | null }
	>();
	private fxCount = 0;
	private fxCapacityFloats = 0;
	private fxScratch = new Float32Array(4096 * 4);

	private cssWidth = 1;
	private cssHeight = 1;
	private destroyed = false;

	// Uniform caches
	private mapU: Record<string, WebGLUniformLocation | null> = {};
	private unitU: Record<string, WebGLUniformLocation | null> = {};
	private fxU: Record<string, WebGLUniformLocation | null> = {};

	constructor(private map: MapCamera) {
		this.canvas = document.createElement("canvas");
		this.canvas.className = "mw-webgl-map-surface";
		Object.assign(this.canvas.style, {
			position: "absolute",
			left: "0",
			top: "0",
			width: "100%",
			height: "100%",
			pointerEvents: "none",
			zIndex: "399",
		});

		const gl = this.canvas.getContext("webgl2", {
			alpha: false,
			antialias: false,
			depth: false,
			stencil: false,
			preserveDrawingBuffer: true, // supports canvas export/capture seamlessly
			powerPreference: "high-performance",
		});
		if (!gl) {
			throw new Error("WebGL2 is unavailable on this browser/device");
		}
		this.gl = gl;
		// Enable float texture filtering / RGBA32F
		gl.getExtension("EXT_color_buffer_float");

		this.mapProg = linkProgram(gl, MAP_VERT, MAP_FRAG);
		this.unitProg = linkProgram(gl, UNIT_VERT, UNIT_FRAG);
		this.fxProg = linkProgram(gl, FX_VERT, FX_FRAG);

		for (const name of [
			"u_gridTex",
			"u_paletteTex",
			"u_flagAtlas",
			"u_flagRects",
			"u_fadeTex",
			"u_coarseTex",
			"u_camera",
			"u_viewport",
			"u_gridInfo",
			"u_options",
			"u_highlights",
			"u_worldSpan",
			"u_atmosphere",
			"u_sunLon",
		]) {
			this.mapU[name] = gl.getUniformLocation(this.mapProg, name);
		}
		for (const name of [
			"u_camera",
			"u_viewport",
			"u_interp",
			"u_flagRects",
			"u_paletteTex",
			"u_flagAtlas",
		]) {
			this.unitU[name] = gl.getUniformLocation(this.unitProg, name);
		}
		for (const name of ["u_camera", "u_viewport", "u_dayNight"]) {
			this.fxU[name] = gl.getUniformLocation(this.fxProg, name);
		}

		this.emptyVao = must(gl.createVertexArray(), "VAO");

		// Shared unit quad (-0.5..0.5)
		this.quadVbo = must(gl.createBuffer(), "quad VBO");
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
		gl.bufferData(
			gl.ARRAY_BUFFER,
			new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]),
			gl.STATIC_DRAW,
		);

		// Unit instanced VAO
		this.unitVao = must(gl.createVertexArray(), "unit VAO");
		this.unitInstanceVbo = must(gl.createBuffer(), "unit VBO");
		gl.bindVertexArray(this.unitVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

		gl.bindBuffer(gl.ARRAY_BUFFER, this.unitInstanceVbo);
		const unitStride = 6 * 4;
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 4, gl.FLOAT, false, unitStride, 0);
		gl.vertexAttribDivisor(1, 1);
		gl.enableVertexAttribArray(2);
		gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, unitStride, 16);
		gl.vertexAttribDivisor(2, 1);
		gl.enableVertexAttribArray(3);
		gl.vertexAttribPointer(3, 1, gl.FLOAT, false, unitStride, 20);
		gl.vertexAttribDivisor(3, 1);

		// FX instanced VAO
		this.fxVao = must(gl.createVertexArray(), "fx VAO");
		this.fxInstanceVbo = must(gl.createBuffer(), "fx VBO");
		gl.bindVertexArray(this.fxVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.fxInstanceVbo);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
		gl.vertexAttribDivisor(1, 1);
		gl.bindVertexArray(null);

		// Textures
		this.gridTex = this.createNearestTexture();
		this.paletteTex = this.createNearestTexture();
		this.fadeTex = this.createNearestTexture();
		this.coarseTex = must(gl.createTexture(), "coarse texture");
		gl.bindTexture(gl.TEXTURE_2D, this.coarseTex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RG8,
			1,
			1,
			0,
			gl.RG,
			gl.UNSIGNED_BYTE,
			new Uint8Array(2),
		);
		this.flagAtlas = new FlagAtlas(gl);

		gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA8,
			MAX_COUNTRIES,
			PALETTE_HEIGHT,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			this.paletteData,
		);

		// 1x1 initial dummy grid & fade textures
		gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA8,
			1,
			1,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			new Uint8Array(4),
		);
		gl.bindTexture(gl.TEXTURE_2D, this.fadeTex);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.R8,
			1,
			1,
			0,
			gl.RED,
			gl.UNSIGNED_BYTE,
			new Uint8Array(1),
		);

		this.map.getContainer().appendChild(this.canvas);
		this.resize();
	}

	private createNearestTexture(): WebGLTexture {
		const gl = this.gl;
		const tex = gl.createTexture();
		if (!tex) throw new Error("Failed to create WebGL2 texture");
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		return tex;
	}

	resize() {
		if (this.destroyed) return;
		const size = this.map.getSize();
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const pw = Math.max(1, Math.round(size.x * dpr));
		const ph = Math.max(1, Math.round(size.y * dpr));
		if (
			this.canvas.width === pw &&
			this.canvas.height === ph &&
			this.cssWidth === size.x &&
			this.cssHeight === size.y
		) {
			return;
		}
		this.cssWidth = Math.max(1, size.x);
		this.cssHeight = Math.max(1, size.y);
		this.canvas.width = pw;
		this.canvas.height = ph;
		this.gl.viewport(0, 0, pw, ph);
	}

	/** Set or clear explicit diplomacy puppet -> overlord overrides for Diplomacy map mode. */
	setDiplomacyOverlay(
		overlordByCountry:
			| Map<number, number>
			| Record<number, number>
			| null
			| undefined,
	) {
		if (!overlordByCountry) {
			this.diplomacyOverlords = null;
		} else if (overlordByCountry instanceof Map) {
			this.diplomacyOverlords = new Map(overlordByCountry);
		} else {
			const next = new Map<number, number>();
			for (const [k, v] of Object.entries(overlordByCountry)) {
				const cid = Number(k);
				const oid = Number(v);
				if (cid > 0 && oid > 0) next.set(cid, oid);
			}
			this.diplomacyOverlords = next;
		}
		if (this.lastCountryMetaById.size > 0) {
			const row1Off = MAX_COUNTRIES * 4;
			const row4Off = MAX_COUNTRIES * 16;
			this.paletteData.fill(0, row4Off, row4Off + MAX_COUNTRIES * 4);
			for (const [id, meta] of this.lastCountryMetaById) {
				if (id <= 0 || id >= MAX_COUNTRIES) continue;
				const rootOid = this._resolveRootOverlordId(id, null);
				const baseRgba = meta.rgba || [150, 150, 150, 1];
				let tinted = baseRgba;
				if (rootOid > 0) {
					const ov = this.lastCountryMetaById.get(rootOid);
					if (ov?.rgba) {
						tinted = computePuppetRgba(baseRgba, ov.rgba, id);
						const [oar, oag, oab] = atlasColor(
							ov.rgba[0],
							ov.rgba[1],
							ov.rgba[2],
						);
						const o4 = row4Off + id * 4;
						this.paletteData[o4] = oar;
						this.paletteData[o4 + 1] = oag;
						this.paletteData[o4 + 2] = oab;
						this.paletteData[o4 + 3] = 255;
					}
				}
				const [ar, ag, ab] = atlasColor(tinted[0], tinted[1], tinted[2]);
				const o0 = id * 4;
				this.paletteData[o0] = ar;
				this.paletteData[o0 + 1] = ag;
				this.paletteData[o0 + 2] = ab;
				this.paletteData[o0 + 3] = 255;
				const o1 = row1Off + id * 4;
				this.paletteData[o1] = Math.min(255, Math.round(ar * 0.78 + 56));
				this.paletteData[o1 + 1] = Math.min(255, Math.round(ag * 0.78 + 56));
				this.paletteData[o1 + 2] = Math.min(255, Math.round(ab * 0.78 + 56));
				this.paletteData[o1 + 3] = 255;
			}
			this.paletteDirty = true;
		}
	}

	private _resolveRootOverlordId(
		countryId: number,
		countryMetadata: Array<{ id?: number; overlordId?: number } | null> | null,
	): number {
		let cur = countryId | 0;
		if (cur <= 0) return 0;
		let root = 0;
		const seen = new Set<number>([cur]);
		for (let hop = 0; hop < 32; hop++) {
			const m =
				this.lastCountryMetaById.get(cur) || countryMetadata?.[cur - 1] || null;
			const next =
				(this.diplomacyOverlords?.get(cur) || m?.overlordId || 0) | 0;
			if (next <= 0 || next === cur || seen.has(next)) break;
			seen.add(next);
			root = next;
			cur = next;
		}
		return root;
	}

	/** Return active puppet overlord ID recorded in Diplomacy overlay, if any. */
	getPuppetOverlord(countryId: number): number {
		return this.diplomacyOverlords?.get(countryId) || 0;
	}

	/** Upload full country palette, alliance colors, side colors, and bounds. */
	updatePalette(
		countryMetadata: Array<{
			id?: number;
			rgba?: number[];
			overlordId?: number;
			bounds?: { minX: number; maxX: number; minY: number; maxY: number };
		} | null>,
		sideColors: string[],
		sides: Array<Array<{ id: number }>>,
		gridWidth: number,
		gridHeight: number,
		allianceViewEnabled: boolean,
		allianceKeyById: Int32Array | null,
		allianceColorByRoot: Record<number, number[]> | null,
	) {
		const data = this.paletteData;
		const row1Off = MAX_COUNTRIES * 4;
		const row2Off = MAX_COUNTRIES * 8;
		const row3Off = MAX_COUNTRIES * 12;
		const row4Off = MAX_COUNTRIES * 16;

		// Clear selection and puppet rows
		data.fill(0, row3Off, row3Off + MAX_COUNTRIES * 4);
		data.fill(0, row4Off, row4Off + MAX_COUNTRIES * 4);
		this.lastCountryMetaById.clear();
		for (const meta of countryMetadata) {
			if (meta?.id && meta.id > 0 && meta.id < MAX_COUNTRIES) {
				this.lastCountryMetaById.set(meta.id, meta);
			}
		}

		// Store side colors at indices 2040..2047 in row 1
		for (let s = 0; s < Math.min(8, sideColors.length); s++) {
			const [r, g, b, a] = parseColorRgba(sideColors[s]);
			const off = row1Off + (2040 + s) * 4;
			data[off] = r;
			data[off + 1] = g;
			data[off + 2] = b;
			data[off + 3] = a;
		}

		// Record which side each country belongs to in row 3
		for (let s = 0; s < sides.length; s++) {
			for (const c of sides[s] || []) {
				if (c && c.id > 0 && c.id < MAX_COUNTRIES) {
					data[row3Off + c.id * 4] = s + 1;
				}
			}
		}

		const invW = 1 / Math.max(1, gridWidth);
		const invH = 1 / Math.max(1, gridHeight);

		for (const meta of countryMetadata) {
			if (!meta?.id || meta.id <= 0 || meta.id >= MAX_COUNTRIES) continue;
			const id = meta.id;
			const effectiveOverlordId = this._resolveRootOverlordId(
				id,
				countryMetadata,
			);
			let rgba = meta.rgba || [150, 150, 150, 1];
			if (allianceViewEnabled && allianceKeyById && allianceColorByRoot) {
				const root = allianceKeyById[id] || id;
				rgba = allianceColorByRoot[root] || rgba;
			} else if (effectiveOverlordId) {
				const ov =
					this.lastCountryMetaById.get(effectiveOverlordId) ||
					countryMetadata[effectiveOverlordId - 1];
				if (ov?.rgba) {
					rgba = computePuppetRgba(rgba, ov.rgba, id);
				}
			}

			if (effectiveOverlordId > 0) {
				const ov =
					this.lastCountryMetaById.get(effectiveOverlordId) ||
					countryMetadata[effectiveOverlordId - 1];
				const ovRgba = ov?.rgba || [180, 180, 180, 1];
				const [oar, oag, oab] = atlasColor(ovRgba[0], ovRgba[1], ovRgba[2]);
				const o4 = row4Off + id * 4;
				data[o4] = oar;
				data[o4 + 1] = oag;
				data[o4 + 2] = oab;
				data[o4 + 3] = 255;
			}
			const [ar, ag, ab] = atlasColor(rgba[0], rgba[1], rgba[2]);
			const o0 = id * 4;
			data[o0] = ar;
			data[o0 + 1] = ag;
			data[o0 + 2] = ab;
			data[o0 + 3] = 255;

			// Row 1: slightly lightened occupied tint
			const o1 = row1Off + id * 4;
			data[o1] = Math.min(255, Math.round(ar * 0.78 + 56));
			data[o1 + 1] = Math.min(255, Math.round(ag * 0.78 + 56));
			data[o1 + 2] = Math.min(255, Math.round(ab * 0.78 + 56));
			data[o1 + 3] = 255;

			// Row 2: normalized country bounding box (0..255)
			const b = meta.bounds;
			const o2 = row2Off + id * 4;
			if (b && b.maxX >= b.minX && b.maxY >= b.minY) {
				data[o2] = Math.min(255, Math.max(0, Math.round(b.minX * invW * 255)));
				data[o2 + 1] = Math.min(
					255,
					Math.max(0, Math.round(b.minY * invH * 255)),
				);
				data[o2 + 2] = Math.min(
					255,
					Math.max(0, Math.round((b.maxX + 1) * invW * 255)),
				);
				data[o2 + 3] = Math.min(
					255,
					Math.max(0, Math.round((b.maxY + 1) * invH * 255)),
				);
			} else {
				data[o2] = 0;
				data[o2 + 1] = 0;
				data[o2 + 2] = 255;
				data[o2 + 3] = 255;
			}
		}

		this.paletteDirty = true;
	}

	/** Full grid upload (on scenario load, war start, editor bulk change, treaty). */
	uploadFullGrid(
		width: number,
		height: number,
		worldControlMap: Uint16Array,
		primaryOccupierMap: Uint16Array | null,
		landMask: Uint8Array,
		dominantSideMap: Int8Array | null,
		terrainMask: Float32Array | null,
		isWar: boolean,
		sovereignSideMap: Int8Array | null,
		dmzMask: Uint8Array | null = null,
		deJureMap: Uint16Array | null = null,
	) {
		const len = width * height;
		const resized = width !== this.gridWidth || height !== this.gridHeight;
		if (resized) {
			this.gridWidth = width;
			this.gridHeight = height;
			this.gridRgba = new Uint8Array(len * 4);
			this.fadeBytes = new Uint8Array(len);
			this.fadeActiveCells.length = 0;
		}
		const rgba = this.gridRgba;
		const hasDeJure = deJureMap !== null && deJureMap.length >= len;
		for (let i = 0; i < len; i++) {
			const land = landMask[i] & 3;
			const sov = worldControlMap[i];
			let owner = sov;
			let side = -1;
			let occupied = 0;
			if (isWar && land === 2 && dominantSideMap) {
				side = dominantSideMap[i];
				if (
					side >= 0 &&
					sovereignSideMap &&
					sov < sovereignSideMap.length &&
					side !== sovereignSideMap[sov]
				) {
					occupied = 128;
					if (primaryOccupierMap && primaryOccupierMap[i] > 0) {
						owner = primaryOccupierMap[i];
					}
				}
			}
			const off = i * 4;
			const dmz = dmzMask?.[i] ? 64 : 0;
			const nonCoreBit =
				hasDeJure &&
				land > 0 &&
				sov > 0 &&
				deJureMap[i] > 0 &&
				deJureMap[i] !== sov
					? 128
					: 0;
			rgba[off] = owner & 0xff;
			rgba[off + 1] = ((owner >> 8) & 0x7f) | nonCoreBit;
			rgba[off + 2] = land | ((side + 1) << 2) | dmz | occupied;
			rgba[off + 3] = terrainMask
				? Math.min(255, Math.max(0, Math.round((terrainMask[i] || 0) * 255)))
				: 0;
		}

		const gl = this.gl;
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
		if (resized) {
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				gl.RGBA8,
				width,
				height,
				0,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				rgba,
			);
			gl.bindTexture(gl.TEXTURE_2D, this.fadeTex);
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				gl.R8,
				width,
				height,
				0,
				gl.RED,
				gl.UNSIGNED_BYTE,
				this.fadeBytes,
			);
		} else {
			gl.texSubImage2D(
				gl.TEXTURE_2D,
				0,
				0,
				0,
				width,
				height,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				rgba,
			);
		}
	}

	/**
	 * Incremental dirty-cell update straight from WASM `dirty_pairs` (`[cellIdx, newOwner, ...]`).
	 * Uploads ONLY the bounding sub-rect via `gl.texSubImage2D` (< 0.1 ms).
	 */
	applyDirtyCells(
		dirtyPairs: Uint32Array,
		sovereignMap: Uint16Array,
		countrySideMap: Int8Array,
		recordFade: boolean,
	) {
		if (!dirtyPairs.length || !this.gridWidth) return;
		const w = this.gridWidth;
		const rgba = this.gridRgba;
		let minX = w;
		let minY = this.gridHeight;
		let maxX = 0;
		let maxY = 0;

		for (let p = 0; p < dirtyPairs.length; p += 2) {
			const idx = dirtyPairs[p];
			const owner = dirtyPairs[p + 1];
			if (idx >= this.gridWidth * this.gridHeight) continue;
			const sov = sovereignMap[idx];
			const side = owner < countrySideMap.length ? countrySideMap[owner] : -1;
			const sovSide = sov < countrySideMap.length ? countrySideMap[sov] : -1;
			const occupied = side >= 0 && sovSide >= 0 && side !== sovSide ? 128 : 0;
			const off = idx * 4;
			const keep = rgba[off + 2] & 67; // land bits + DMZ bit
			const keepNonCore = rgba[off + 1] & 128;
			rgba[off] = owner & 0xff;
			rgba[off + 1] = ((owner >> 8) & 0x7f) | keepNonCore;
			rgba[off + 2] = keep | ((side + 1) << 2) | occupied;

			if (recordFade) {
				if (this.fadeBytes[idx] === 0) this.fadeActiveCells.push(idx);
				this.fadeBytes[idx] = 255;
			}

			const x = idx % w;
			const y = (idx - x) / w;
			if (x < minX) minX = x;
			if (x + 1 > maxX) maxX = x + 1;
			if (y < minY) minY = y;
			if (y + 1 > maxY) maxY = y + 1;
		}

		if (minX >= maxX || minY >= maxY) return;
		this.uploadGridSubRect(minX, minY, maxX - minX, maxY - minY, recordFade);
	}

	/** Incremental sub-rect upload after painting cells in the editor. */
	refreshCells(
		indices: Iterable<number>,
		worldControlMap: Uint16Array,
		primaryOccupierMap: Uint16Array | null,
		landMask: Uint8Array,
		dominantSideMap: Int8Array | null,
		terrainMask: Float32Array | null,
		isWar: boolean,
		sovereignSideMap: Int8Array | null,
		dmzMask: Uint8Array | null = null,
		deJureMap: Uint16Array | null = null,
	) {
		if (!this.gridWidth) return;
		const w = this.gridWidth;
		const maxLen = w * this.gridHeight;
		const rgba = this.gridRgba;
		const hasDeJure = deJureMap !== null && deJureMap.length >= maxLen;
		let minX = w;
		let minY = this.gridHeight;
		let maxX = 0;
		let maxY = 0;

		for (const idx of indices) {
			if (idx < 0 || idx >= maxLen) continue;
			const land = landMask[idx] & 3;
			const sov = worldControlMap[idx];
			let owner = sov;
			let side = -1;
			let occupied = 0;
			if (isWar && land === 2 && dominantSideMap) {
				side = dominantSideMap[idx];
				if (
					side >= 0 &&
					sovereignSideMap &&
					sov < sovereignSideMap.length &&
					side !== sovereignSideMap[sov]
				) {
					occupied = 128;
					if (primaryOccupierMap && primaryOccupierMap[idx] > 0) {
						owner = primaryOccupierMap[idx];
					}
				}
			}
			const off = idx * 4;
			const dmz = dmzMask?.[idx] ? 64 : 0;
			const nonCoreBit =
				hasDeJure &&
				land > 0 &&
				sov > 0 &&
				deJureMap[idx] > 0 &&
				deJureMap[idx] !== sov
					? 128
					: 0;
			rgba[off] = owner & 0xff;
			rgba[off + 1] = ((owner >> 8) & 0x7f) | nonCoreBit;
			rgba[off + 2] = land | ((side + 1) << 2) | dmz | occupied;
			rgba[off + 3] = terrainMask
				? Math.min(255, Math.max(0, Math.round((terrainMask[idx] || 0) * 255)))
				: 0;
			const x = idx % w;
			const y = (idx - x) / w;
			if (x < minX) minX = x;
			if (x + 1 > maxX) maxX = x + 1;
			if (y < minY) minY = y;
			if (y + 1 > maxY) maxY = y + 1;
		}
		if (minX < maxX && minY < maxY) {
			this.uploadGridSubRect(minX, minY, maxX - minX, maxY - minY, false);
		}
	}

	private uploadGridSubRect(
		x: number,
		y: number,
		rw: number,
		rh: number,
		includeFade: boolean,
	) {
		const gl = this.gl;
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.pixelStorei(gl.UNPACK_ROW_LENGTH, this.gridWidth);
		gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
		gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);

		gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
		gl.texSubImage2D(
			gl.TEXTURE_2D,
			0,
			x,
			y,
			rw,
			rh,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			this.gridRgba,
		);

		if (includeFade) {
			gl.bindTexture(gl.TEXTURE_2D, this.fadeTex);
			gl.texSubImage2D(
				gl.TEXTURE_2D,
				0,
				x,
				y,
				rw,
				rh,
				gl.RED,
				gl.UNSIGNED_BYTE,
				this.fadeBytes,
			);
		}

		gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
		gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
		gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
	}

	/** Decay active capture fade pixels smoothly. */
	decayFades(step = 14) {
		if (!this.fadeActiveCells.length || !this.gridWidth) return;
		const w = this.gridWidth;
		let minX = w;
		let minY = this.gridHeight;
		let maxX = 0;
		let maxY = 0;
		let write = 0;
		for (let i = 0; i < this.fadeActiveCells.length; i++) {
			const idx = this.fadeActiveCells[i];
			const next = Math.max(0, this.fadeBytes[idx] - step);
			this.fadeBytes[idx] = next;
			const x = idx % w;
			const y = (idx - x) / w;
			if (x < minX) minX = x;
			if (x + 1 > maxX) maxX = x + 1;
			if (y < minY) minY = y;
			if (y + 1 > maxY) maxY = y + 1;
			if (next > 0) this.fadeActiveCells[write++] = idx;
		}
		this.fadeActiveCells.length = write;
		if (minX < maxX && minY < maxY) {
			const gl = this.gl;
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
			gl.pixelStorei(gl.UNPACK_ROW_LENGTH, w);
			gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, minX);
			gl.pixelStorei(gl.UNPACK_SKIP_ROWS, minY);
			gl.bindTexture(gl.TEXTURE_2D, this.fadeTex);
			gl.texSubImage2D(
				gl.TEXTURE_2D,
				0,
				minX,
				minY,
				maxX - minX,
				maxY - minY,
				gl.RED,
				gl.UNSIGNED_BYTE,
				this.fadeBytes,
			);
			gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
			gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
			gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
		}
	}

	private static getClusterZoomBucket(zoom: number): number {
		if (!Number.isFinite(zoom) || zoom >= 6.5) return -1;
		return Math.floor(zoom * 2);
	}

	/** Return active multi-unit cluster badges (`count > 1`) for the current zoom level. */
	getUnitStackBadges(): ReadonlyArray<UnitStackBadge> {
		return this.unitStackBadges;
	}

	/** Store raw unit buffer and cluster/upload for the current zoom level. */
	uploadUnits(packedUnits: Float32Array) {
		const floatCount = Math.floor(packedUnits.length / 6) * 6;
		this.rawUnitFloats = floatCount;
		if (floatCount === 0) {
			this.unitCount = 0;
			this.unitStackBadges = [];
			this.unitsNeedUpload = false;
			return;
		}
		if (this.rawPackedUnits.length < floatCount) {
			this.rawPackedUnits = new Float32Array(Math.max(floatCount, 4096 * 6));
		}
		this.rawPackedUnits.set(packedUnits.subarray(0, floatCount), 0);
		const bucket = WebGLMapRenderer.getClusterZoomBucket(this.map.getZoom());
		this.rebuildAndUploadUnits(bucket);
	}

	private uploadUnitBuffer(buf: Float32Array, count: number) {
		this.unitCount = count;
		if (count === 0) return;
		const gl = this.gl;
		gl.bindBuffer(gl.ARRAY_BUFFER, this.unitInstanceVbo);
		if (buf.length > this.unitCapacityFloats) {
			this.unitCapacityFloats = Math.max(buf.length, 4096 * 6);
			gl.bufferData(
				gl.ARRAY_BUFFER,
				this.unitCapacityFloats * 4,
				gl.DYNAMIC_DRAW,
			);
		}
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf);
	}

	private rebuildAndUploadUnits(bucket: number) {
		this.lastClusterZoomBucket = bucket;
		this.unitsNeedUpload = false;
		if (this.rawUnitFloats <= 0) {
			this.unitCount = 0;
			this.unitStackBadges = [];
			return;
		}
		const raw = this.rawPackedUnits.subarray(0, this.rawUnitFloats);
		if (bucket === -1) {
			this.unitStackBadges = [];
			this.uploadUnitBuffer(raw, this.rawUnitFloats / 6);
			return;
		}

		const repZoom = (bucket + 0.5) * 0.5;
		const cellPx = repZoom < 3.5 ? 28 : 24;
		const cellWorld = cellPx / 2 ** repZoom;
		const rawU32 = new Uint32Array(raw.buffer, raw.byteOffset, raw.length);

		interface ClusterAcc {
			refLng: number;
			prevLngSum: number;
			prevLatSum: number;
			currLngSum: number;
			currLatSum: number;
			strSum: number;
			maxStr: number;
			orgSum: number;
			count: number;
			countryId: number;
			side: number;
			atSea: number;
			encircledCount: number;
			flagsOr: number;
			repKind: number;
		}

		const clusters = new Map<number, ClusterAcc>();
		for (let i = 0; i < this.rawUnitFloats; i += 6) {
			const prevLng = raw[i];
			const prevLat = raw[i + 1];
			const currLng = raw[i + 2];
			const currLat = raw[i + 3];
			const bits = rawU32[i + 4];
			const str = raw[i + 5];

			const countryId = bits & 0xffff;
			const side = (bits >>> 16) & 0xf;
			const flags = (bits >>> 20) & 0x7f;
			const kind = (bits >>> 27) & 0x3;
			const orgTier = (bits >>> 29) & 0x7;
			const atSea = flags & 1;

			const clat =
				Math.max(-85.05112878, Math.min(85.05112878, currLat)) *
				(Math.PI / 180);
			const wx = ((currLng + 180) / 360) * 256;
			const wy =
				(1 - Math.log(Math.tan(Math.PI * 0.25 + clat * 0.5)) / Math.PI) *
				0.5 *
				256;
			const gx = Math.max(0, Math.min(4095, Math.floor(wx / cellWorld)));
			const gy = Math.max(0, Math.min(4095, Math.floor(wy / cellWorld)));
			const key =
				(((atSea * 16 + side) * 2048 + countryId) * 4096 + gy) * 4096 + gx;

			const existing = clusters.get(key);
			if (!existing) {
				clusters.set(key, {
					refLng: currLng,
					prevLngSum: prevLng,
					prevLatSum: prevLat,
					currLngSum: currLng,
					currLatSum: currLat,
					strSum: str,
					maxStr: str,
					orgSum: orgTier,
					count: 1,
					countryId,
					side,
					atSea,
					encircledCount: (flags & 2) !== 0 ? 1 : 0,
					flagsOr: flags & ~2,
					repKind: kind,
				});
			} else {
				let adjCurrLng = currLng;
				if (adjCurrLng - existing.refLng > 180) adjCurrLng -= 360;
				else if (adjCurrLng - existing.refLng < -180) adjCurrLng += 360;
				let adjPrevLng = prevLng;
				if (adjPrevLng - existing.refLng > 180) adjPrevLng -= 360;
				else if (adjPrevLng - existing.refLng < -180) adjPrevLng += 360;

				existing.prevLngSum += adjPrevLng;
				existing.prevLatSum += prevLat;
				existing.currLngSum += adjCurrLng;
				existing.currLatSum += currLat;
				existing.strSum += str;
				existing.orgSum += orgTier;
				existing.count++;
				if ((flags & 2) !== 0) existing.encircledCount++;
				existing.flagsOr |= flags & ~2;
				if (str > existing.maxStr) {
					existing.maxStr = str;
					existing.repKind = kind;
				}
			}
		}

		const outCount = clusters.size;
		const neededFloats = outCount * 6;
		if (this.clusteredUnitsScratch.length < neededFloats) {
			const buf = new ArrayBuffer(Math.max(neededFloats, 4096 * 6) * 4);
			this.clusteredUnitsScratch = new Float32Array(buf);
			this.clusteredUnitsU32 = new Uint32Array(buf);
		}
		const outF32 = this.clusteredUnitsScratch;
		const outU32 = this.clusteredUnitsU32;
		const badges: UnitStackBadge[] = [];

		let idx = 0;
		for (const cl of clusters.values()) {
			const inv = 1 / cl.count;
			let prevLng = cl.prevLngSum * inv;
			if (prevLng > 180) prevLng -= 360;
			else if (prevLng < -180) prevLng += 360;
			let currLng = cl.currLngSum * inv;
			if (currLng > 180) currLng -= 360;
			else if (currLng < -180) currLng += 360;
			const prevLat = cl.prevLatSum * inv;
			const currLat = cl.currLatSum * inv;
			const encircled = cl.encircledCount * 2 >= cl.count ? 2 : 0;
			const repFlags = (cl.flagsOr | encircled) & 0x7f;
			const avgOrg = Math.min(7, Math.max(0, Math.round(cl.orgSum * inv)));
			const avgStr = cl.strSum * inv;

			const off = idx * 6;
			outF32[off] = prevLng;
			outF32[off + 1] = prevLat;
			outF32[off + 2] = currLng;
			outF32[off + 3] = currLat;
			outU32[off + 4] =
				(cl.countryId & 0xffff) |
				((cl.side & 0xf) << 16) |
				(repFlags << 20) |
				((cl.repKind & 0x3) << 27) |
				((avgOrg & 0x7) << 29);
			outF32[off + 5] = avgStr;
			idx++;

			if (cl.count > 1 && cl.side !== 15) {
				badges.push({
					prevLat,
					prevLng,
					lat: currLat,
					lng: currLng,
					side: cl.side,
					countryId: cl.countryId,
					count: cl.count,
					strengthSum: cl.strSum,
				});
			}
		}

		this.unitStackBadges = badges;
		this.uploadUnitBuffer(outF32.subarray(0, neededFloats), outCount);
	}

	/** Upload instanced cities, battle markers, and explosions in one buffer. */
	uploadFx(
		cities: Array<{
			lat: number;
			lng: number;
			isCapital?: boolean;
			pop?: number;
		}>,
		battles: Float32Array | null,
		explosions: Float32Array | null,
		zoom: number,
		showNonCapitals: boolean,
		showBattles: boolean,
	) {
		let count = 0;
		const ensure = (needed: number) => {
			if (needed * 4 > this.fxScratch.length) {
				const next = new Float32Array(Math.max(needed * 8, 8192));
				next.set(this.fxScratch);
				this.fxScratch = next;
			}
		};

		// Cities
		const cityRadius = Math.min(3.5, Math.max(1.5, zoom * 0.45));
		for (let i = 0; i < cities.length; i++) {
			const c = cities[i];
			if (!shouldShowCitySquare(c, zoom, { showNonCapitals })) continue;
			ensure(count + 1);
			const off = count * 4;
			this.fxScratch[off] = c.lng;
			this.fxScratch[off + 1] = c.lat;
			this.fxScratch[off + 2] = c.isCapital ? cityRadius * 1.5 : cityRadius;
			this.fxScratch[off + 3] = c.isCapital ? 1.0 : 0.0;
			count++;
		}

		// Battles
		if (showBattles && battles?.length) {
			const zoomScale = Math.min(2.2, Math.max(0.7, 1.25 ** (zoom - 3)));
			for (let i = 0; i < battles.length; i += 4) {
				ensure(count + 1);
				const off = count * 4;
				const parts = battles[i + 2];
				const r = Math.max(7, Math.min(22, 9 * zoomScale * (1 + parts / 20)));
				this.fxScratch[off] = battles[i];
				this.fxScratch[off + 1] = battles[i + 1];
				this.fxScratch[off + 2] = r;
				this.fxScratch[off + 3] = 2.0;
				count++;
			}
		}

		// Explosions
		if (explosions?.length) {
			for (let i = 0; i < explosions.length; i += 4) {
				ensure(count + 1);
				const off = count * 4;
				const life = explosions[i + 2];
				const maxR = explosions[i + 3];
				this.fxScratch[off] = explosions[i];
				this.fxScratch[off + 1] = explosions[i + 1];
				this.fxScratch[off + 2] =
					maxR * (1 - life * 0.7) * Math.max(0.5, zoom / 4);
				this.fxScratch[off + 3] = 3.0 + life;
				count++;
			}
		}

		this.fxCount = count;
		if (count === 0) return;
		const gl = this.gl;
		gl.bindBuffer(gl.ARRAY_BUFFER, this.fxInstanceVbo);
		if (count * 4 > this.fxCapacityFloats) {
			this.fxCapacityFloats = Math.max(count * 4, 2048 * 4);
			gl.bufferData(
				gl.ARRAY_BUFFER,
				this.fxCapacityFloats * 4,
				gl.DYNAMIC_DRAW,
			);
		}
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.fxScratch.subarray(0, count * 4));
	}

	/** Upload coarse RG8 Supply (R) & Casualty Heatmap (G) overlay texture (< 0.1 ms). */
	uploadCoarseOverlay(width: number, height: number, data: Uint8Array) {
		if (
			this.destroyed ||
			width <= 0 ||
			height <= 0 ||
			data.length < width * height * 2
		) {
			return;
		}
		const gl = this.gl;
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.bindTexture(gl.TEXTURE_2D, this.coarseTex);
		if (this.coarseWidth !== width || this.coarseHeight !== height) {
			this.coarseWidth = width;
			this.coarseHeight = height;
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				gl.RG8,
				width,
				height,
				0,
				gl.RG,
				gl.UNSIGNED_BYTE,
				data,
			);
		} else {
			gl.texSubImage2D(
				gl.TEXTURE_2D,
				0,
				0,
				0,
				width,
				height,
				gl.RG,
				gl.UNSIGNED_BYTE,
				data,
			);
		}
	}

	clearCoarseOverlay() {
		if (this.destroyed) return;
		this.coarseWidth = 0;
		this.coarseHeight = 0;
		const gl = this.gl;
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.bindTexture(gl.TEXTURE_2D, this.coarseTex);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RG8,
			1,
			1,
			0,
			gl.RG,
			gl.UNSIGNED_BYTE,
			new Uint8Array(2),
		);
	}

	/** Render the entire world + units + FX in 3 GPU draw calls (~0.3–0.8 ms total). */
	render(options: WebGLMapOptions, interpAlpha = 1.0) {
		if (this.destroyed || !this.gridWidth) return;
		this.resize();
		const gl = this.gl;

		if (this.paletteDirty) {
			this.paletteDirty = false;
			gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
			gl.texSubImage2D(
				gl.TEXTURE_2D,
				0,
				0,
				0,
				MAX_COUNTRIES,
				PALETTE_HEIGHT,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				this.paletteData,
			);
		}
		this.flagAtlas.flushRects();

		const t = this.map.getWorldTransform();
		const zoom = this.map.getZoom();
		const bucket = WebGLMapRenderer.getClusterZoomBucket(zoom);
		if (
			this.rawUnitFloats > 0 &&
			(bucket !== this.lastClusterZoomBucket || this.unitsNeedUpload)
		) {
			this.rebuildAndUploadUnits(bucket);
		}
		const wraps = options.worldWidthDeg >= 359.5 ? 1.0 : 0.0;

		// Pass 1: Political map fullscreen triangle
		gl.disable(gl.BLEND);
		gl.useProgram(this.mapProg);
		gl.bindVertexArray(this.emptyVao);

		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
		gl.uniform1i(this.mapU.u_gridTex, 0);

		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
		gl.uniform1i(this.mapU.u_paletteTex, 1);

		gl.activeTexture(gl.TEXTURE2);
		gl.bindTexture(gl.TEXTURE_2D, this.flagAtlas.texture);
		gl.uniform1i(this.mapU.u_flagAtlas, 2);

		gl.activeTexture(gl.TEXTURE3);
		gl.bindTexture(gl.TEXTURE_2D, this.flagAtlas.rectTexture);
		gl.uniform1i(this.mapU.u_flagRects, 3);

		gl.activeTexture(gl.TEXTURE4);
		gl.bindTexture(gl.TEXTURE_2D, this.fadeTex);
		gl.uniform1i(this.mapU.u_fadeTex, 4);

		gl.activeTexture(gl.TEXTURE5);
		gl.bindTexture(gl.TEXTURE_2D, this.coarseTex);
		gl.uniform1i(this.mapU.u_coarseTex, 5);

		const mapMode = options.mapMode ?? 0;
		const weatherOn = options.weatherEnabled !== false ? 1 : 0;
		const seasonPhase = options.seasonPhase ?? 0.5;
		const dayNightOn = options.dayNightEnabled ? 1 : 0;
		const sunLon = options.sunLon ?? 0;

		gl.uniform4f(this.mapU.u_camera, t.x, t.y, t.scale, zoom);
		gl.uniform2f(this.mapU.u_viewport, this.cssWidth, this.cssHeight);
		gl.uniform4f(
			this.mapU.u_gridInfo,
			this.gridWidth,
			this.gridHeight,
			options.gridRes,
			wraps,
		);
		gl.uniform4f(
			this.mapU.u_options,
			options.isWar ? 1 : 0,
			options.flagView ? 1 : 0,
			options.mountainsEnabled ? 1 : 0,
			options.disableGradient ? 1 : 0,
		);
		gl.uniform4f(
			this.mapU.u_highlights,
			options.editingCountryId || -1,
			options.hoverCountryId || -1,
			options.borderFadeEnabled ? 1 : 0,
			performance.now() * 0.001,
		);
		gl.uniform4f(
			this.mapU.u_worldSpan,
			-options.worldWidthDeg * 0.5,
			-options.worldHeightDeg * 0.5,
			options.worldWidthDeg,
			options.worldHeightDeg,
		);
		gl.uniform4f(
			this.mapU.u_atmosphere,
			mapMode,
			weatherOn,
			seasonPhase,
			dayNightOn,
		);
		gl.uniform1f(this.mapU.u_sunLon, sunLon);

		gl.drawArrays(gl.TRIANGLES, 0, 3);

		// Pass 2: Instanced units & flags
		gl.enable(gl.BLEND);
		gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

		if (options.showUnits && this.unitCount > 0) {
			gl.useProgram(this.unitProg);
			gl.bindVertexArray(this.unitVao);
			gl.uniform4f(this.unitU.u_camera, t.x, t.y, t.scale, zoom);
			gl.uniform2f(this.unitU.u_viewport, this.cssWidth, this.cssHeight);
			gl.uniform1f(this.unitU.u_interp, interpAlpha);
			gl.uniform1i(this.unitU.u_paletteTex, 1);
			gl.uniform1i(this.unitU.u_flagAtlas, 2);
			gl.uniform1i(this.unitU.u_flagRects, 3);
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.unitCount);
		}

		// Pass 3: Instanced cities, battles & explosions
		if (this.fxCount > 0) {
			gl.useProgram(this.fxProg);
			gl.bindVertexArray(this.fxVao);
			gl.uniform4f(this.fxU.u_camera, t.x, t.y, t.scale, zoom);
			gl.uniform2f(this.fxU.u_viewport, this.cssWidth, this.cssHeight);
			gl.uniform3f(this.fxU.u_dayNight, dayNightOn, sunLon, seasonPhase);
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.fxCount);
		}

		gl.bindVertexArray(null);
	}

	destroy() {
		if (this.destroyed) return;
		this.destroyed = true;
		const gl = this.gl;
		this.flagAtlas.destroy();
		gl.deleteTexture(this.gridTex);
		gl.deleteTexture(this.paletteTex);
		gl.deleteTexture(this.fadeTex);
		gl.deleteTexture(this.coarseTex);
		gl.deleteBuffer(this.quadVbo);
		gl.deleteBuffer(this.unitInstanceVbo);
		gl.deleteBuffer(this.fxInstanceVbo);
		gl.deleteVertexArray(this.emptyVao);
		gl.deleteVertexArray(this.unitVao);
		gl.deleteVertexArray(this.fxVao);
		gl.deleteProgram(this.mapProg);
		gl.deleteProgram(this.unitProg);
		gl.deleteProgram(this.fxProg);
		this.canvas.width = 1;
		this.canvas.height = 1;
		this.canvas.remove();
	}
}
