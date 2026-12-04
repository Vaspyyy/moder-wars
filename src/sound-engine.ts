/**
 * Paradox-grade Web Audio mastering, physical-model foley, spatial battlefield
 * soundscape, dramatic event stingers, and adaptive orchestral score engine.
 *
 * Designed to run 100% offline with zero external audio bloat, strict voice
 * limiting, transparent dynamics compression, and safe no-op behavior in
 * headless/Node test environments.
 */

export type AudioMood = "PEACE" | "WAR";

export interface BattlefieldState {
	isWar: boolean;
	isPaused: boolean;
	zoom: number;
	simSpeed: number;
	activeBattles: number;
	unitsCount: number;
}

export interface MixVolumes {
	music: number;
	sfx: number;
	ambience: number;
}

const MAX_CONCURRENT_EXPLOSIONS = 4;
const EXPLOSION_MIN_INTERVAL_MS = 85;
const HOVER_MIN_INTERVAL_MS = 75;
const CLICK_MIN_INTERVAL_MS = 28;

// D Dorian / D Minor orchestral voicing tables (MIDI note numbers)
const PEACE_PROGRESSION: ReadonlyArray<{
	bass: number;
	pad: readonly number[];
	melody: readonly number[];
}> = [
	{ bass: 38, pad: [50, 57, 62, 65], melody: [69, 67, 65, 62] }, // Dm9
	{ bass: 46, pad: [50, 58, 62, 69], melody: [69, 70, 69, 65] }, // Bbmaj7
	{ bass: 43, pad: [50, 55, 58, 65], melody: [67, 65, 62, 60] }, // Gm7
	{ bass: 45, pad: [52, 57, 62, 64], melody: [64, 65, 64, 61] }, // Asus4 -> A
	{ bass: 41, pad: [48, 57, 60, 64], melody: [69, 67, 64, 60] }, // Fmaj7
	{ bass: 40, pad: [48, 55, 60, 64], melody: [67, 64, 62, 60] }, // C/E
	{ bass: 43, pad: [50, 55, 58, 62], melody: [65, 62, 58, 62] }, // Gm9
	{ bass: 45, pad: [52, 57, 61, 64], melody: [64, 62, 61, 57] }, // A7
];

const WAR_PROGRESSION: ReadonlyArray<{
	bass: number;
	pad: readonly number[];
	melody: readonly number[];
}> = [
	{ bass: 38, pad: [50, 53, 57, 62], melody: [62, 65, 69, 67] }, // Dm martial
	{ bass: 36, pad: [48, 55, 60, 64], melody: [67, 65, 64, 60] }, // C
	{ bass: 34, pad: [46, 53, 58, 62], melody: [65, 62, 58, 62] }, // Bb
	{ bass: 33, pad: [45, 52, 57, 61], melody: [64, 61, 57, 64] }, // A
	{ bass: 38, pad: [50, 57, 62, 65], melody: [74, 72, 69, 67] }, // Dm high
	{ bass: 43, pad: [50, 55, 58, 62], melody: [70, 69, 67, 65] }, // Gm
	{ bass: 39, pad: [46, 51, 55, 62], melody: [67, 65, 63, 62] }, // Ebmaj7 tension
	{ bass: 33, pad: [45, 52, 57, 61], melody: [64, 65, 64, 61] }, // A dominant
];

function midiToHz(midi: number): number {
	return 440 * 2 ** ((midi - 69) / 12);
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function createPrng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Generates a realistic 2.1-second stereo concert-hall / war-room convolution
 * impulse response with early reflections and smooth high-frequency damping.
 */
function buildHallImpulseResponse(ctx: AudioContext): AudioBuffer {
	const sr = ctx.sampleRate || 48000;
	const length = Math.floor(sr * 2.1);
	const buf = ctx.createBuffer(2, length, sr);
	const rand = createPrng(0x50445831);

	for (let ch = 0; ch < 2; ch++) {
		const data = buf.getChannelData(ch);
		let lp = 0;
		const earlyTaps =
			ch === 0
				? [0.011, 0.019, 0.031, 0.047, 0.068]
				: [0.013, 0.023, 0.035, 0.053, 0.074];
		for (let i = 0; i < earlyTaps.length; i++) {
			const idx = Math.floor(earlyTaps[i] * sr);
			if (idx < length) {
				data[idx] += (0.36 - i * 0.055) * (i % 2 === 0 ? 1 : -1);
			}
		}
		for (let i = 0; i < length; i++) {
			const t = i / sr;
			// Smooth pre-delay fade-in over 22ms + exponential hall decay
			const env =
				Math.min(1, t / 0.022) *
				Math.exp(-t * 2.45) *
				(0.65 + 0.35 * Math.exp(-t * 6.0));
			const white = rand() * 2 - 1;
			// One-pole lowpass whose cutoff darkens naturally over time
			const alpha = clamp(0.32 * Math.exp(-t * 0.9) + 0.04, 0.04, 0.36);
			lp += alpha * (white - lp);
			data[i] += lp * env * 0.42;
		}
	}
	return buf;
}

/**
 * Generates a 2-second seamless filtered brown/pink noise buffer used for
 * crisp foley transients, artillery shockwaves, snare brushes, and explosions.
 */
function buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
	const sr = ctx.sampleRate || 48000;
	const length = sr * 2;
	const buf = ctx.createBuffer(1, length, sr);
	const data = buf.getChannelData(0);
	const rand = createPrng(0x4d574e53);
	for (let i = 0; i < length; i++) {
		data[i] = rand() * 2 - 1;
	}
	return buf;
}

/**
 * Pre-renders a subtle, non-fatiguing war-room low-frequency air/room tone
 * loop (4 seconds) so the map feels alive even before war breaks out.
 */
function buildWarRoomBedBuffer(ctx: AudioContext): AudioBuffer {
	const sr = ctx.sampleRate || 48000;
	const length = sr * 4;
	const buf = ctx.createBuffer(2, length, sr);
	const rand = createPrng(0x524f4f4d);
	for (let ch = 0; ch < 2; ch++) {
		const data = buf.getChannelData(ch);
		let b0 = 0;
		let b1 = 0;
		for (let i = 0; i < length; i++) {
			const w = rand() * 2 - 1;
			b0 = 0.992 * b0 + 0.008 * w;
			b1 = 0.985 * b1 + 0.015 * b0;
			// Crossfade edges for clickless loop
			const t = i / length;
			const fade = t < 0.05 ? t / 0.05 : t > 0.95 ? (1 - t) / 0.05 : 1.0;
			data[i] = b1 * 2.4 * fade;
		}
	}
	return buf;
}

export class ParadoxSoundEngine {
	readonly ctx: AudioContext;
	private initialized = false;
	private muted = false;
	private volumes: MixVolumes = { music: 0.45, sfx: 0.75, ambience: 0.65 };
	private mood: AudioMood = "PEACE";
	private adaptiveScoreEnabled = true;
	private hasCustomTrack = false;

	// Mastering & Bus Nodes
	private masterGain: GainNode | null = null;
	private compressor: DynamicsCompressorNode | null = null;
	private musicBus: GainNode | null = null;
	private musicDuckGain: GainNode | null = null;
	private ambienceBus: GainNode | null = null;
	private ambienceFilter: BiquadFilterNode | null = null;
	private ambienceDynamicGain: GainNode | null = null;
	private sfxBus: GainNode | null = null;
	private uiBus: GainNode | null = null;
	private reverbNode: ConvolverNode | null = null;
	private reverbReturn: GainNode | null = null;

	// Shared procedural buffers
	private noiseBuffer: AudioBuffer | null = null;
	private roomBedBuffer: AudioBuffer | null = null;
	private roomBedSource: AudioBufferSourceNode | null = null;

	// Voice limiting & cadence state
	private activeExplosions = 0;
	private lastExplosionMs = 0;
	private lastHoverMs = 0;
	private lastClickMs = 0;
	private battleState: BattlefieldState = {
		isWar: false,
		isPaused: false,
		zoom: 3,
		simSpeed: 1,
		activeBattles: 0,
		unitsCount: 0,
	};

	// Adaptive score scheduler state
	private scoreTimer: ReturnType<typeof setInterval> | null = null;
	private scoreStep = 0;
	private scoreRunning = false;
	private ambientBattleTimer: ReturnType<typeof setInterval> | null = null;

	constructor(ctx: AudioContext) {
		this.ctx = ctx;
	}

	/** Safe check for real browser Web Audio API (returns false for minimal test doubles). */
	private canUseWebAudio(): boolean {
		return Boolean(
			this.ctx &&
				typeof this.ctx.createGain === "function" &&
				typeof this.ctx.createOscillator === "function" &&
				typeof this.ctx.createBiquadFilter === "function" &&
				typeof this.ctx.createBuffer === "function",
		);
	}

	/** Lazily constructs the full multi-bus mastering chain & reverb. */
	ensureInitialized(): boolean {
		if (this.initialized) return true;
		if (!this.canUseWebAudio()) return false;

		const ctx = this.ctx;
		const now = ctx.currentTime;

		// Master Bus -> Mastering Compressor -> Destination
		this.masterGain = ctx.createGain();
		this.masterGain.gain.setValueAtTime(this.muted ? 0 : 1, now);

		if (typeof ctx.createDynamicsCompressor === "function") {
			this.compressor = ctx.createDynamicsCompressor();
			this.compressor.threshold.setValueAtTime(-12, now);
			this.compressor.knee.setValueAtTime(14, now);
			this.compressor.ratio.setValueAtTime(4, now);
			this.compressor.attack.setValueAtTime(0.004, now);
			this.compressor.release.setValueAtTime(0.14, now);
			this.masterGain.connect(this.compressor);
			this.compressor.connect(ctx.destination);
		} else {
			this.masterGain.connect(ctx.destination);
		}

		// Shared Stereo Hall Convolution Reverb
		if (typeof ctx.createConvolver === "function") {
			this.reverbNode = ctx.createConvolver();
			this.reverbNode.buffer = buildHallImpulseResponse(ctx);
			this.reverbReturn = ctx.createGain();
			this.reverbReturn.gain.setValueAtTime(0.36, now);
			this.reverbNode.connect(this.reverbReturn);
			this.reverbReturn.connect(this.masterGain);
		}

		// Music Bus (ducking stage -> volume stage -> master)
		this.musicDuckGain = ctx.createGain();
		this.musicDuckGain.gain.setValueAtTime(1, now);
		this.musicBus = ctx.createGain();
		this.musicBus.gain.setValueAtTime(this.volumes.music, now);
		this.musicDuckGain.connect(this.musicBus);
		this.musicBus.connect(this.masterGain);

		// Ambience Bus (zoom lowpass -> dynamic gain -> user volume -> master)
		this.ambienceFilter = ctx.createBiquadFilter();
		this.ambienceFilter.type = "lowpass";
		this.ambienceFilter.frequency.setValueAtTime(1200, now);
		this.ambienceFilter.Q.setValueAtTime(0.7, now);

		this.ambienceDynamicGain = ctx.createGain();
		this.ambienceDynamicGain.gain.setValueAtTime(0.45, now);

		this.ambienceBus = ctx.createGain();
		this.ambienceBus.gain.setValueAtTime(this.volumes.ambience, now);

		this.ambienceFilter.connect(this.ambienceDynamicGain);
		this.ambienceDynamicGain.connect(this.ambienceBus);
		this.ambienceBus.connect(this.masterGain);

		// SFX & UI Buses
		this.sfxBus = ctx.createGain();
		this.sfxBus.gain.setValueAtTime(this.volumes.sfx, now);
		this.sfxBus.connect(this.masterGain);

		this.uiBus = ctx.createGain();
		this.uiBus.gain.setValueAtTime(this.volumes.sfx, now);
		this.uiBus.connect(this.masterGain);

		this.noiseBuffer = buildNoiseBuffer(ctx);
		this.roomBedBuffer = buildWarRoomBedBuffer(ctx);

		this.initialized = true;
		return true;
	}

	getMusicInputNode(): AudioNode | null {
		if (!this.ensureInitialized()) return null;
		return this.musicDuckGain;
	}

	getAmbienceInputNode(): AudioNode | null {
		if (!this.ensureInitialized()) return null;
		return this.ambienceFilter;
	}

	setMuted(muted: boolean): void {
		this.muted = Boolean(muted);
		if (!this.masterGain) return;
		const now = this.ctx.currentTime;
		this.masterGain.gain.cancelScheduledValues(now);
		this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, now, 0.06);
	}

	isMuted(): boolean {
		return this.muted;
	}

	setVolumes(partial: Partial<MixVolumes>): void {
		if (typeof partial.music === "number" && Number.isFinite(partial.music)) {
			this.volumes.music = clamp(partial.music, 0, 1);
		}
		if (typeof partial.sfx === "number" && Number.isFinite(partial.sfx)) {
			this.volumes.sfx = clamp(partial.sfx, 0, 1);
		}
		if (
			typeof partial.ambience === "number" &&
			Number.isFinite(partial.ambience)
		) {
			this.volumes.ambience = clamp(partial.ambience, 0, 1);
		}
		if (!this.initialized) return;
		const now = this.ctx.currentTime;
		this.musicBus?.gain.setTargetAtTime(this.volumes.music, now, 0.05);
		this.sfxBus?.gain.setTargetAtTime(this.volumes.sfx, now, 0.04);
		this.uiBus?.gain.setTargetAtTime(this.volumes.sfx, now, 0.04);
		this.ambienceBus?.gain.setTargetAtTime(this.volumes.ambience, now, 0.06);
	}

	getVolumes(): MixVolumes {
		return { ...this.volumes };
	}

	setHasCustomTrack(hasCustom: boolean): void {
		this.hasCustomTrack = Boolean(hasCustom);
		if (this.hasCustomTrack) {
			this.stopAdaptiveScore();
		} else if (this.adaptiveScoreEnabled && this.initialized) {
			this.startAdaptiveScore();
		}
	}

	setAdaptiveScoreEnabled(enabled: boolean): void {
		this.adaptiveScoreEnabled = Boolean(enabled);
		if (!this.adaptiveScoreEnabled) {
			this.stopAdaptiveScore();
		} else if (!this.hasCustomTrack && this.initialized) {
			this.startAdaptiveScore();
		}
	}

	isAdaptiveScoreEnabled(): boolean {
		return this.adaptiveScoreEnabled;
	}

	setMood(mood: AudioMood): void {
		if (this.mood === mood) return;
		this.mood = mood;
		// Snap to bar boundary feel by keeping progression index aligned
		this.scoreStep = 0;
	}

	/** Gently ducks Music & Ambience during major Paradox event stingers. */
	duckForStinger(durationSec = 2.6, floorGain = 0.42): void {
		if (!this.ensureInitialized()) return;
		const now = this.ctx.currentTime;
		if (this.musicDuckGain) {
			this.musicDuckGain.gain.cancelScheduledValues(now);
			this.musicDuckGain.gain.setTargetAtTime(floorGain, now, 0.08);
			this.musicDuckGain.gain.setTargetAtTime(1.0, now + durationSec, 0.55);
		}
	}

	/** Helper to connect an output through optional StereoPannerNode to bus + optional reverb send. */
	private routeToBus(
		sourceOut: AudioNode,
		bus: AudioNode,
		pan = 0,
		reverbSendAmount = 0,
	): void {
		let finalOut: AudioNode = sourceOut;
		if (
			Math.abs(pan) > 0.02 &&
			typeof this.ctx.createStereoPanner === "function"
		) {
			const panner = this.ctx.createStereoPanner();
			panner.pan.setValueAtTime(clamp(pan, -0.88, 0.88), this.ctx.currentTime);
			sourceOut.connect(panner);
			finalOut = panner;
		}
		finalOut.connect(bus);
		if (reverbSendAmount > 0.005 && this.reverbNode) {
			const send = this.ctx.createGain();
			send.gain.setValueAtTime(reverbSendAmount, this.ctx.currentTime);
			finalOut.connect(send);
			send.connect(this.reverbNode);
		}
	}

	// =========================================================================
	// TACTILE PARADOX UI FOLEY (BRASS, VELLUM, CLOCKWORK, MAP STAMPS)
	// =========================================================================

	/** Standard machined brass switch click for buttons and controls. */
	playUiClick(): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const nowMs = performance.now();
		if (nowMs - this.lastClickMs < CLICK_MIN_INTERVAL_MS) return;
		this.lastClickMs = nowMs;

		const ctx = this.ctx;
		const now = ctx.currentTime;
		const pitchJitter = 0.96 + Math.random() * 0.08;

		// 1) Crisp mechanical transient (short bandpass noise snap)
		if (this.noiseBuffer) {
			const noise = ctx.createBufferSource();
			noise.buffer = this.noiseBuffer;
			const bp = ctx.createBiquadFilter();
			bp.type = "bandpass";
			bp.frequency.setValueAtTime(2400 * pitchJitter, now);
			bp.Q.setValueAtTime(2.6, now);

			const ng = ctx.createGain();
			ng.gain.setValueAtTime(0.0001, now);
			ng.gain.linearRampToValueAtTime(0.14, now + 0.002);
			ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);

			noise.connect(bp);
			bp.connect(ng);
			ng.connect(this.uiBus);
			noise.start(now, Math.random() * 1.2, 0.04);
		}

		// 2) Warm brass chassis body resonance
		const osc = ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(420 * pitchJitter, now);
		osc.frequency.exponentialRampToValueAtTime(165 * pitchJitter, now + 0.042);

		const og = ctx.createGain();
		og.gain.setValueAtTime(0.0001, now);
		og.gain.linearRampToValueAtTime(0.15, now + 0.0025);
		og.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

		osc.connect(og);
		og.connect(this.uiBus);
		osc.start(now);
		osc.stop(now + 0.055);
	}

	/** Heavy imperial brass latch for primary actions (Play, Start War, Save). */
	playUiPrimary(): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;

		// Weighted low contact thump
		const body = ctx.createOscillator();
		body.type = "sine";
		body.frequency.setValueAtTime(220, now);
		body.frequency.exponentialRampToValueAtTime(72, now + 0.095);

		const bg = ctx.createGain();
		bg.gain.setValueAtTime(0.0001, now);
		bg.gain.linearRampToValueAtTime(0.28, now + 0.004);
		bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

		body.connect(bg);
		this.routeToBus(bg, this.uiBus, 0, 0.08);
		body.start(now);
		body.stop(now + 0.12);

		// Metallic brass lock harmonic
		const ring = ctx.createOscillator();
		ring.type = "triangle";
		ring.frequency.setValueAtTime(587.33, now + 0.012); // D5
		ring.frequency.exponentialRampToValueAtTime(440, now + 0.12);

		const rg = ctx.createGain();
		rg.gain.setValueAtTime(0.0001, now + 0.012);
		rg.gain.linearRampToValueAtTime(0.085, now + 0.016);
		rg.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

		ring.connect(rg);
		this.routeToBus(rg, this.uiBus, 0, 0.14);
		ring.start(now + 0.012);
		ring.stop(now + 0.15);

		// Short latch snap noise
		if (this.noiseBuffer) {
			const noise = ctx.createBufferSource();
			noise.buffer = this.noiseBuffer;
			const hp = ctx.createBiquadFilter();
			hp.type = "bandpass";
			hp.frequency.setValueAtTime(1900, now);
			hp.Q.setValueAtTime(1.8, now);
			const ng = ctx.createGain();
			ng.gain.setValueAtTime(0.0001, now);
			ng.gain.linearRampToValueAtTime(0.16, now + 0.003);
			ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
			noise.connect(hp);
			hp.connect(ng);
			ng.connect(this.uiBus);
			noise.start(now, Math.random(), 0.06);
		}
	}

	/** Archival parchment / dossier card flip for tabs, bookmarks & dropdowns. */
	playUiTab(): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;

		if (this.noiseBuffer) {
			const noise = ctx.createBufferSource();
			noise.buffer = this.noiseBuffer;
			const bp = ctx.createBiquadFilter();
			bp.type = "bandpass";
			bp.frequency.setValueAtTime(1400, now);
			bp.frequency.exponentialRampToValueAtTime(3200, now + 0.045);
			bp.Q.setValueAtTime(1.4, now);

			const g = ctx.createGain();
			g.gain.setValueAtTime(0.0001, now);
			g.gain.linearRampToValueAtTime(0.12, now + 0.008);
			g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

			noise.connect(bp);
			bp.connect(g);
			g.connect(this.uiBus);
			noise.start(now, Math.random(), 0.08);
		}

		const tick = ctx.createOscillator();
		tick.type = "sine";
		tick.frequency.setValueAtTime(520, now);
		tick.frequency.exponentialRampToValueAtTime(660, now + 0.04);
		const tg = ctx.createGain();
		tg.gain.setValueAtTime(0.0001, now);
		tg.gain.linearRampToValueAtTime(0.06, now + 0.004);
		tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
		tick.connect(tg);
		tg.connect(this.uiBus);
		tick.start(now);
		tick.stop(now + 0.055);
	}

	/** Crisp metallic toggle detent for checkboxes & map-mode switches. */
	playUiToggle(enabled = true): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;

		const osc = ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(enabled ? 480 : 620, now);
		osc.frequency.exponentialRampToValueAtTime(
			enabled ? 780 : 370,
			now + 0.042,
		);

		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, now);
		g.gain.linearRampToValueAtTime(0.11, now + 0.003);
		g.gain.exponentialRampToValueAtTime(0.0001, now + 0.052);

		osc.connect(g);
		g.connect(this.uiBus);
		osc.start(now);
		osc.stop(now + 0.06);
	}

	/** Soft muted release click for Back, Cancel, Close & Remove actions. */
	playUiBack(): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;

		const osc = ctx.createOscillator();
		osc.type = "sine";
		osc.frequency.setValueAtTime(340, now);
		osc.frequency.exponentialRampToValueAtTime(175, now + 0.055);

		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, now);
		g.gain.linearRampToValueAtTime(0.11, now + 0.003);
		g.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);

		osc.connect(g);
		g.connect(this.uiBus);
		osc.start(now);
		osc.stop(now + 0.07);
	}

	/** Ultra-delicate brass hover brush for hero menu buttons & scenario bookmarks. */
	playUiHover(): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const nowMs = performance.now();
		if (nowMs - this.lastHoverMs < HOVER_MIN_INTERVAL_MS) return;
		this.lastHoverMs = nowMs;

		const ctx = this.ctx;
		const now = ctx.currentTime;

		const osc = ctx.createOscillator();
		osc.type = "sine";
		osc.frequency.setValueAtTime(1180 + Math.random() * 120, now);
		osc.frequency.exponentialRampToValueAtTime(840, now + 0.022);

		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, now);
		g.gain.linearRampToValueAtTime(0.022, now + 0.002);
		g.gain.exponentialRampToValueAtTime(0.0001, now + 0.026);

		osc.connect(g);
		g.connect(this.uiBus);
		osc.start(now);
		osc.stop(now + 0.03);
	}

	/** HOI4 clockwork ascending speed ratchet (index 0..4 for 1x..10x). */
	playSpeedTick(speedIndex: number): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;
		const scale = [587.33, 659.25, 739.99, 880.0, 1046.5]; // D5, E5, F#5, A5, C6
		const freq = scale[clamp(Math.round(speedIndex), 0, scale.length - 1)];

		// Clockwork brass pawl click
		if (this.noiseBuffer) {
			const noise = ctx.createBufferSource();
			noise.buffer = this.noiseBuffer;
			const bp = ctx.createBiquadFilter();
			bp.type = "bandpass";
			bp.frequency.setValueAtTime(freq * 3.1, now);
			bp.Q.setValueAtTime(4.2, now);
			const ng = ctx.createGain();
			ng.gain.setValueAtTime(0.0001, now);
			ng.gain.linearRampToValueAtTime(0.11, now + 0.0015);
			ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.024);
			noise.connect(bp);
			bp.connect(ng);
			ng.connect(this.uiBus);
			noise.start(now, Math.random(), 0.03);
		}

		const osc = ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(freq, now);
		osc.frequency.exponentialRampToValueAtTime(freq * 0.92, now + 0.055);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, now);
		g.gain.linearRampToValueAtTime(0.095, now + 0.002);
		g.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);

		osc.connect(g);
		this.routeToBus(g, this.uiBus, 0.25, 0.08);
		osc.start(now);
		osc.stop(now + 0.075);
	}

	/** Tactile brass pocket-watch / telegraph latch for Pause & Resume. */
	playPauseToggle(paused: boolean): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;
		const notes = paused ? [523.25, 349.23] : [392.0, 587.33];

		notes.forEach((freq, idx) => {
			const t0 = now + idx * 0.048;
			const osc = ctx.createOscillator();
			osc.type = "triangle";
			osc.frequency.setValueAtTime(freq, t0);
			osc.frequency.exponentialRampToValueAtTime(freq * 0.94, t0 + 0.075);

			const g = ctx.createGain();
			g.gain.setValueAtTime(0.0001, t0);
			g.gain.linearRampToValueAtTime(0.11, t0 + 0.003);
			g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.085);

			osc.connect(g);
			this.routeToBus(g, this.uiBus as AudioNode, 0.2, 0.1);
			osc.start(t0);
			osc.stop(t0 + 0.095);
		});
	}

	/** Wooden map-block / war-table dossier thump when selecting a country on the map. */
	playCountrySelect(pan = 0): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;
		const jitter = 0.95 + Math.random() * 0.1;

		// Warm oak map-table knock
		const knock = ctx.createOscillator();
		knock.type = "sine";
		knock.frequency.setValueAtTime(215 * jitter, now);
		knock.frequency.exponentialRampToValueAtTime(86 * jitter, now + 0.068);

		const kg = ctx.createGain();
		kg.gain.setValueAtTime(0.0001, now);
		kg.gain.linearRampToValueAtTime(0.22, now + 0.003);
		kg.gain.exponentialRampToValueAtTime(0.0001, now + 0.082);

		knock.connect(kg);
		this.routeToBus(kg, this.uiBus, pan, 0.1);
		knock.start(now);
		knock.stop(now + 0.09);

		// Subtle paper/parchment touch
		if (this.noiseBuffer) {
			const noise = ctx.createBufferSource();
			noise.buffer = this.noiseBuffer;
			const bp = ctx.createBiquadFilter();
			bp.type = "bandpass";
			bp.frequency.setValueAtTime(1600 * jitter, now);
			bp.Q.setValueAtTime(1.6, now);
			const ng = ctx.createGain();
			ng.gain.setValueAtTime(0.0001, now);
			ng.gain.linearRampToValueAtTime(0.09, now + 0.003);
			ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
			noise.connect(bp);
			bp.connect(ng);
			this.routeToBus(ng, this.uiBus, pan, 0.06);
			noise.start(now, Math.random(), 0.05);
		}
	}

	/** Heavy military dispatch stamp + muted brass confirmation when recruiting a country into a side. */
	playCountryRecruit(pan = 0): void {
		if (this.muted || !this.ensureInitialized() || !this.uiBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;

		// Heavy stamp impact
		const thump = ctx.createOscillator();
		thump.type = "sine";
		thump.frequency.setValueAtTime(165, now);
		thump.frequency.exponentialRampToValueAtTime(58, now + 0.11);
		const tg = ctx.createGain();
		tg.gain.setValueAtTime(0.0001, now);
		tg.gain.linearRampToValueAtTime(0.28, now + 0.004);
		tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
		thump.connect(tg);
		this.routeToBus(tg, this.uiBus, pan, 0.14);
		thump.start(now);
		thump.stop(now + 0.14);

		// Muted warm brass fifth (D4 + A4)
		for (const [idx, freq] of [293.66, 440.0].entries()) {
			const osc = ctx.createOscillator();
			osc.type = "triangle";
			osc.frequency.setValueAtTime(freq, now + 0.015 + idx * 0.025);
			const lp = ctx.createBiquadFilter();
			lp.type = "lowpass";
			lp.frequency.setValueAtTime(1100, now);
			const g = ctx.createGain();
			const t0 = now + 0.015 + idx * 0.025;
			g.gain.setValueAtTime(0.0001, t0);
			g.gain.linearRampToValueAtTime(0.075, t0 + 0.015);
			g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
			osc.connect(lp);
			lp.connect(g);
			this.routeToBus(g, this.uiBus, pan, 0.18);
			osc.start(t0);
			osc.stop(t0 + 0.24);
		}
	}

	// =========================================================================
	// COMBAT SFX & DRAMATIC PARADOX EVENT STINGERS
	// =========================================================================

	/**
	 * Layered, stereo-panned, voice-limited explosion with instant transient
	 * (trims the 210ms dead silence on explosion-pas-61639.mp3 and adds sub-punch).
	 */
	playExplosion(
		sampleBuffer: AudioBuffer | null,
		pan = 0,
		intensity = 1,
	): void {
		if (this.muted || !this.ensureInitialized() || !this.sfxBus) return;
		const nowMs = performance.now();
		if (
			this.activeExplosions >= MAX_CONCURRENT_EXPLOSIONS ||
			nowMs - this.lastExplosionMs < EXPLOSION_MIN_INTERVAL_MS
		) {
			return;
		}
		this.lastExplosionMs = nowMs;
		this.activeExplosions++;

		const ctx = this.ctx;
		const now = ctx.currentTime;
		const scaled = clamp(intensity, 0.45, 1.25);
		const rate = 0.86 + Math.random() * 0.3;

		// 1) Recorded explosion sample with 205ms leading silence trimmed!
		if (sampleBuffer) {
			const src = ctx.createBufferSource();
			src.buffer = sampleBuffer;
			src.playbackRate.setValueAtTime(rate, now);

			const filter = ctx.createBiquadFilter();
			filter.type = "lowpass";
			filter.frequency.setValueAtTime(
				clamp(900 + this.battleState.zoom * 380, 1100, 3800),
				now,
			);

			const g = ctx.createGain();
			g.gain.setValueAtTime(0.36 * scaled, now);
			g.gain.exponentialRampToValueAtTime(0.0001, now + 1.45);

			src.connect(filter);
			filter.connect(g);
			this.routeToBus(g, this.sfxBus, pan, 0.26);
			const offset = sampleBuffer.duration > 0.35 ? 0.205 : 0;
			src.start(now, offset, Math.min(1.5, sampleBuffer.duration - offset));
			src.onended = () => {
				this.activeExplosions = Math.max(0, this.activeExplosions - 1);
			};
		} else {
			setTimeout(() => {
				this.activeExplosions = Math.max(0, this.activeExplosions - 1);
			}, 450);
		}

		// 2) Instant sub-bass shockwave punch + crisp crack
		const sub = ctx.createOscillator();
		sub.type = "sine";
		sub.frequency.setValueAtTime(115 * rate, now);
		sub.frequency.exponentialRampToValueAtTime(34, now + 0.24);
		const sg = ctx.createGain();
		sg.gain.setValueAtTime(0.0001, now);
		sg.gain.linearRampToValueAtTime(0.34 * scaled, now + 0.006);
		sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
		sub.connect(sg);
		this.routeToBus(sg, this.sfxBus, pan, 0.16);
		sub.start(now);
		sub.stop(now + 0.34);

		if (this.noiseBuffer) {
			const crack = ctx.createBufferSource();
			crack.buffer = this.noiseBuffer;
			const lp = ctx.createBiquadFilter();
			lp.type = "lowpass";
			lp.frequency.setValueAtTime(2400, now);
			lp.frequency.exponentialRampToValueAtTime(280, now + 0.38);
			const cg = ctx.createGain();
			cg.gain.setValueAtTime(0.0001, now);
			cg.gain.linearRampToValueAtTime(0.22 * scaled, now + 0.005);
			cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
			crack.connect(lp);
			lp.connect(cg);
			this.routeToBus(cg, this.sfxBus, pan, 0.24);
			crack.start(now, Math.random(), 0.45);
		}
	}

	/**
	 * Dramatic Paradox War Declaration stinger (honors secret HOI4 sample if enabled,
	 * otherwise plays an original orchestral brass + timpani war declaration fanfare).
	 */
	playWarDeclared(
		useSecret: boolean,
		secretBuffer: AudioBuffer | null,
		fallbackBuffer: AudioBuffer | null,
	): void {
		if (this.muted || !this.ensureInitialized() || !this.sfxBus) return;
		this.duckForStinger(3.4, 0.35);

		const ctx = this.ctx;
		const now = ctx.currentTime;

		if (useSecret && secretBuffer) {
			const src = ctx.createBufferSource();
			src.buffer = secretBuffer;
			const g = ctx.createGain();
			g.gain.setValueAtTime(0.28, now);
			src.connect(g);
			this.routeToBus(g, this.sfxBus, 0, 0.12);
			src.start(now, secretBuffer.duration > 0.1 ? 0.035 : 0);
			return;
		}

		// Original Paradox-style War Declaration: Deep timpani strike + dark brass horn swell (D2-A2-F3)
		this.triggerTimpani(now, 73.42, 0.42);
		this.triggerTimpani(now + 0.24, 55.0, 0.48);
		this.triggerTimpani(now + 0.56, 73.42, 0.52);

		this.triggerBrassChord(now + 0.06, [38, 45, 50, 53], 2.9, 0.22, 1350);
		this.triggerBrassChord(now + 1.15, [38, 45, 50, 52], 2.2, 0.18, 1050);

		// Subtle layer of the legacy war horn if loaded (very low blend for texture)
		if (fallbackBuffer) {
			const src = ctx.createBufferSource();
			src.buffer = fallbackBuffer;
			const lp = ctx.createBiquadFilter();
			lp.type = "lowpass";
			lp.frequency.setValueAtTime(1600, now);
			const g = ctx.createGain();
			g.gain.setValueAtTime(0.08, now);
			src.connect(lp);
			lp.connect(g);
			this.routeToBus(g, this.sfxBus, 0, 0.22);
			src.start(now, 0.035);
		}
	}

	/** Heavy HOI4-inspired Nation Capitulation / Annexation stinger. */
	playCapitulation(): void {
		if (this.muted || !this.ensureInitialized() || !this.sfxBus) return;
		this.duckForStinger(3.0, 0.35);

		const ctx = this.ctx;
		const now = ctx.currentTime;

		// Double military timpani & snare cadence
		this.triggerTimpani(now, 73.42, 0.42);
		this.triggerTimpani(now + 0.32, 65.41, 0.48);
		this.triggerSnareHit(now + 0.14, 0.16);
		this.triggerSnareHit(now + 0.24, 0.14);
		this.triggerSnareHit(now + 0.32, 0.22);

		// Solemn descending minor brass toll: Dm -> A/C#
		this.triggerBrassChord(now + 0.05, [38, 45, 50, 53], 1.65, 0.2, 1100);
		this.triggerBrassChord(now + 1.05, [37, 45, 52, 57], 2.1, 0.18, 920);
	}

	/**
	 * Telegraph key tapping out a short Morse burst for incoming newspaper headlines.
	 * `major` adds a printing-press thump under the clicks.
	 */
	playTelegraph(major = false): void {
		if (this.muted || !this.ensureInitialized() || !this.sfxBus) return;
		const ctx = this.ctx;
		const now = ctx.currentTime;
		// "-.-. .-" style rhythm: dashes 3 units, dots 1 unit
		const unit = 0.055;
		const pattern = major ? [3, 1, 3, 1, 0, 1, 3] : [1, 3, 1];
		let t = now + 0.02;
		for (const len of pattern) {
			if (len === 0) {
				t += unit * 2;
				continue;
			}
			const dur = unit * len;
			const osc = ctx.createOscillator();
			osc.type = "square";
			osc.frequency.setValueAtTime(780, t);
			const tone = ctx.createGain();
			tone.gain.setValueAtTime(0.0001, t);
			tone.gain.linearRampToValueAtTime(0.045, t + 0.004);
			tone.gain.setValueAtTime(0.045, t + dur - 0.006);
			tone.gain.linearRampToValueAtTime(0.0001, t + dur);
			const lp = ctx.createBiquadFilter();
			lp.type = "lowpass";
			lp.frequency.setValueAtTime(2400, t);
			osc.connect(lp);
			lp.connect(tone);
			this.routeToBus(tone, this.sfxBus, 0, 0.12);
			osc.start(t);
			osc.stop(t + dur + 0.02);
			// Mechanical key click on press
			const click = ctx.createOscillator();
			click.type = "triangle";
			click.frequency.setValueAtTime(2900, t);
			click.frequency.exponentialRampToValueAtTime(900, t + 0.012);
			const cg = ctx.createGain();
			cg.gain.setValueAtTime(0.06, t);
			cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
			click.connect(cg);
			this.routeToBus(cg, this.sfxBus, 0, 0.05);
			click.start(t);
			click.stop(t + 0.03);
			t += dur + unit;
		}
		if (major) {
			this.triggerTimpani(now + 0.01, 98.0, 0.18);
		}
	}

	/** Urgent bronze bell & brass alert when a capital city falls. */
	playCapitalFallen(): void {
		if (this.muted || !this.ensureInitialized() || !this.sfxBus) return;
		this.duckForStinger(1.8, 0.55);

		const ctx = this.ctx;
		const now = ctx.currentTime;
		this.triggerTimpani(now, 82.41, 0.34);

		// Metallic bronze toll (inharmonic partials)
		const partials = [
			[293.66, 0.16, 1.8],
			[440.0, 0.1, 1.4],
			[587.33, 0.07, 1.1],
			[879.0, 0.04, 0.75],
		] as const;
		for (const [freq, amp, dur] of partials) {
			const osc = ctx.createOscillator();
			osc.type = "sine";
			osc.frequency.setValueAtTime(freq, now);
			const g = ctx.createGain();
			g.gain.setValueAtTime(0.0001, now);
			g.gain.linearRampToValueAtTime(amp, now + 0.006);
			g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
			osc.connect(g);
			this.routeToBus(g, this.sfxBus, 0, 0.42);
			osc.start(now);
			osc.stop(now + dur + 0.05);
		}
	}

	/**
	 * Noble Peace Treaty / Victory resolution stinger (honors secret HOI4 sound if enabled,
	 * otherwise performs a stately Victoria 3 / HOI4 brass & harp resolution + wax seal).
	 */
	playPeaceTreaty(
		useSecret: boolean,
		secretBuffer: AudioBuffer | null,
		_fallbackBuffer: AudioBuffer | null,
	): void {
		if (this.muted || !this.ensureInitialized() || !this.sfxBus) return;
		this.duckForStinger(3.0, 0.38);

		const ctx = this.ctx;
		const now = ctx.currentTime;

		if (useSecret && secretBuffer) {
			const src = ctx.createBufferSource();
			src.buffer = secretBuffer;
			const g = ctx.createGain();
			g.gain.setValueAtTime(0.32, now);
			src.connect(g);
			this.routeToBus(g, this.sfxBus, 0, 0.18);
			src.start(now, secretBuffer.duration > 0.1 ? 0.065 : 0);
			return;
		}

		// Warm wax-seal press + noble D major orchestral cadence (Gm -> Dmaj9)
		this.playCountrySelect(0);
		this.triggerBrassChord(now + 0.06, [43, 50, 55, 58], 1.25, 0.15, 980);
		this.triggerBrassChord(now + 0.85, [38, 45, 50, 54, 57], 2.8, 0.19, 1300);

		// Harp arpeggio shimmer (D4, F#4, A4, D5, F#5)
		const arp = [62, 66, 69, 74, 78];
		arp.forEach((midi, idx) => {
			this.triggerHarpNote(
				now + 0.82 + idx * 0.11,
				midi,
				0.11,
				(idx - 2) * 0.18,
			);
		});
	}

	// =========================================================================
	// ZOOM- & BATTLE-REACTIVE AMBIENT SOUNDSCAPE
	// =========================================================================

	startWarRoomBed(): void {
		if (!this.ensureInitialized() || this.roomBedSource || !this.roomBedBuffer)
			return;
		if (!this.ambienceBus) return;

		const ctx = this.ctx;
		const now = ctx.currentTime;
		const src = ctx.createBufferSource();
		src.buffer = this.roomBedBuffer;
		src.loop = true;

		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, now);
		g.gain.linearRampToValueAtTime(0.08, now + 1.5);

		src.connect(g);
		g.connect(this.ambienceBus);
		src.start(now);

		this.roomBedSource = src;
	}

	updateBattlefieldState(state: Partial<BattlefieldState>): void {
		Object.assign(this.battleState, state);
		if (!this.initialized || !this.ambienceFilter || !this.ambienceDynamicGain)
			return;

		const now = this.ctx.currentTime;
		const { isWar, isPaused, zoom, activeBattles } = this.battleState;

		if (!isWar || isPaused) {
			this.ambienceFilter.frequency.setTargetAtTime(280, now, 0.25);
			this.ambienceDynamicGain.gain.setTargetAtTime(0.0001, now, 0.22);
		} else {
			// Zoomed out -> distant strategic rumble; zoomed in -> crisp frontlines!
			const zoomFactor = clamp((zoom - 2.2) / 5.0, 0, 1);
			const battleFactor = clamp(activeBattles / 18, 0.18, 1);
			const cutoff = 420 + zoomFactor * 3400;
			const targetGain =
				(0.055 + zoomFactor * 0.125) * (0.55 + battleFactor * 0.65);

			this.ambienceFilter.frequency.setTargetAtTime(cutoff, now, 0.22);
			this.ambienceDynamicGain.gain.setTargetAtTime(targetGain, now, 0.28);
		}

		// Manage procedural distant artillery & frontlines loop
		if (isWar && !isPaused && !this.ambientBattleTimer) {
			this.ambientBattleTimer = setInterval(() => {
				this.scheduleAmbientFrontlinePulse();
			}, 650);
		} else if ((!isWar || isPaused) && this.ambientBattleTimer) {
			clearInterval(this.ambientBattleTimer);
			this.ambientBattleTimer = null;
		}
	}

	private scheduleAmbientFrontlinePulse(): void {
		if (
			this.muted ||
			!this.initialized ||
			!this.ambienceBus ||
			!this.battleState.isWar ||
			this.battleState.isPaused ||
			this.ctx.state !== "running"
		) {
			return;
		}

		const { zoom, activeBattles, simSpeed } = this.battleState;
		if (activeBattles <= 0) return;

		const intensity = clamp(activeBattles / 20, 0.15, 1.0);
		const zoomPresence = clamp((zoom - 2.4) / 4.2, 0.12, 1.0);
		const speedChance = clamp(
			0.28 + Math.log2(Math.max(1, simSpeed)) * 0.12,
			0.28,
			0.72,
		);

		// Distant rolling artillery boom through hall reverb
		if (Math.random() < speedChance * intensity) {
			const pan = (Math.random() - 0.5) * 1.4;
			this.triggerDistantArtillery(pan, zoomPresence * (0.5 + intensity * 0.5));
		}

		// Close-in muffled small-arms / MG bursts only when zoomed onto the front
		if (zoom >= 4.5 && Math.random() < 0.35 * intensity * zoomPresence) {
			const pan = (Math.random() - 0.5) * 1.5;
			this.triggerDistantSkirmishBurst(pan, zoomPresence * 0.65);
		}
	}

	private triggerDistantArtillery(pan: number, amount: number): void {
		if (!this.sfxBus || !this.noiseBuffer) return;
		const ctx = this.ctx;
		const now = ctx.currentTime + Math.random() * 0.22;
		const vol = clamp(amount * 0.16, 0.02, 0.18);

		const boom = ctx.createOscillator();
		boom.type = "sine";
		boom.frequency.setValueAtTime(76 + Math.random() * 24, now);
		boom.frequency.exponentialRampToValueAtTime(28, now + 0.42);
		const bg = ctx.createGain();
		bg.gain.setValueAtTime(0.0001, now);
		bg.gain.linearRampToValueAtTime(vol, now + 0.018);
		bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);
		boom.connect(bg);
		this.routeToBus(bg, this.ambienceBus as AudioNode, pan, 0.45);
		boom.start(now);
		boom.stop(now + 0.55);

		const rumble = ctx.createBufferSource();
		rumble.buffer = this.noiseBuffer;
		const lp = ctx.createBiquadFilter();
		lp.type = "lowpass";
		lp.frequency.setValueAtTime(320 + amount * 420, now);
		const rg = ctx.createGain();
		rg.gain.setValueAtTime(0.0001, now);
		rg.gain.linearRampToValueAtTime(vol * 0.75, now + 0.03);
		rg.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
		rumble.connect(lp);
		lp.connect(rg);
		this.routeToBus(rg, this.ambienceBus as AudioNode, pan, 0.48);
		rumble.start(now, Math.random(), 0.7);
	}

	private triggerDistantSkirmishBurst(pan: number, amount: number): void {
		if (!this.ambienceBus || !this.noiseBuffer) return;
		const ctx = this.ctx;
		const baseNow = ctx.currentTime + Math.random() * 0.18;
		const shots = 3 + Math.floor(Math.random() * 4);
		for (let i = 0; i < shots; i++) {
			const t0 = baseNow + i * (0.075 + Math.random() * 0.03);
			const src = ctx.createBufferSource();
			src.buffer = this.noiseBuffer;
			const bp = ctx.createBiquadFilter();
			bp.type = "bandpass";
			bp.frequency.setValueAtTime(1050 + Math.random() * 650, t0);
			bp.Q.setValueAtTime(1.8, t0);
			const g = ctx.createGain();
			g.gain.setValueAtTime(0.0001, t0);
			g.gain.linearRampToValueAtTime(0.055 * amount, t0 + 0.004);
			g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.055);
			src.connect(bp);
			bp.connect(g);
			this.routeToBus(g, this.ambienceBus, pan, 0.32);
			src.start(t0, Math.random(), 0.065);
		}
	}

	// =========================================================================
	// ADAPTIVE ORCHESTRAL GRAND STRATEGY SCORE (PEACE / WAR ROOM <-> ACTIVE WAR)
	// =========================================================================

	startAdaptiveScore(): void {
		if (
			this.scoreRunning ||
			this.hasCustomTrack ||
			!this.adaptiveScoreEnabled ||
			!this.ensureInitialized()
		) {
			return;
		}
		this.scoreRunning = true;
		this.startWarRoomBed();

		// Trigger opening warm chord immediately, then advance smoothly every bar
		this.scheduleScoreBar();
		this.scoreTimer = setInterval(() => {
			this.scheduleScoreBar();
		}, 3400);
	}

	stopAdaptiveScore(): void {
		this.scoreRunning = false;
		if (this.scoreTimer) {
			clearInterval(this.scoreTimer);
			this.scoreTimer = null;
		}
	}

	private scheduleScoreBar(): void {
		if (
			!this.scoreRunning ||
			this.hasCustomTrack ||
			!this.adaptiveScoreEnabled ||
			this.muted ||
			!this.musicDuckGain ||
			this.ctx.state !== "running"
		) {
			return;
		}

		const ctx = this.ctx;
		const now = ctx.currentTime + 0.05;
		const isWar = this.mood === "WAR" && !this.battleState.isPaused;
		const prog = isWar ? WAR_PROGRESSION : PEACE_PROGRESSION;
		const bar = prog[this.scoreStep % prog.length];
		const stepInPhrase = this.scoreStep % 4;
		this.scoreStep++;

		const barDur = 3.55;

		// 1) Lush bowed low strings pad (cello / contrabass + upper string harmony)
		this.triggerStringVoice(
			now,
			bar.bass,
			barDur + 0.7,
			isWar ? 0.14 : 0.11,
			-0.15,
		);
		for (let i = 0; i < bar.pad.length; i++) {
			const pan = (i / Math.max(1, bar.pad.length - 1) - 0.5) * 0.7;
			this.triggerStringVoice(
				now + i * 0.06,
				bar.pad[i],
				barDur + 0.55,
				isWar ? 0.068 : 0.058,
				pan,
			);
		}

		// 2) Expressive French horn / harp melodic motif (leaves breathing room on bar 3)
		if (stepInPhrase !== 2 || isWar) {
			const noteA = bar.melody[0];
			const noteB = bar.melody[1];
			const noteC = bar.melody[2];
			if (isWar) {
				// Noble French horn war phrase
				this.triggerFrenchHornNote(now + 0.2, noteA, 1.5, 0.085, 0.18);
				this.triggerFrenchHornNote(now + 1.75, noteB, 1.55, 0.08, -0.12);
			} else {
				// Contemplative war-room harp/piano + occasional warm horn
				this.triggerHarpNote(now + 0.15, noteA, 0.068, -0.22);
				this.triggerHarpNote(now + 1.0, noteB, 0.058, 0.15);
				this.triggerHarpNote(now + 2.05, noteC, 0.055, -0.08);
				if (stepInPhrase === 0) {
					this.triggerFrenchHornNote(now + 0.5, noteA - 12, 2.5, 0.062, 0.12);
				}
			}
		}

		// 3) Subtle martial timpani ostinato during Active War
		if (isWar) {
			const battleBoost = clamp(
				0.65 + this.battleState.activeBattles / 25,
				0.65,
				1.15,
			);
			const rootHz = midiToHz(bar.bass);
			this.triggerMusicTimpani(now, rootHz, 0.15 * battleBoost);
			this.triggerMusicTimpani(now + 1.7, rootHz, 0.11 * battleBoost);
			if (stepInPhrase === 3) {
				this.triggerMusicTimpani(
					now + 2.55,
					rootHz * 1.498,
					0.12 * battleBoost,
				);
				this.triggerMusicTimpani(now + 2.95, rootHz, 0.14 * battleBoost);
			}
		}
	}

	// =========================================================================
	// ORCHESTRAL SYNTHESIS PRIMITIVES (WARM, BAND-LIMITED, REVERB-GLUED)
	// =========================================================================

	private triggerStringVoice(
		t0: number,
		midi: number,
		dur: number,
		gain: number,
		pan: number,
	): void {
		if (!this.musicDuckGain) return;
		const ctx = this.ctx;
		const freq = midiToHz(midi);

		// Two gently detuned sawtooth oscillators through warm body lowpass = bowed ensemble
		const oscA = ctx.createOscillator();
		const oscB = ctx.createOscillator();
		oscA.type = "sawtooth";
		oscB.type = "sawtooth";
		oscA.frequency.setValueAtTime(freq * 0.997, t0);
		oscB.frequency.setValueAtTime(freq * 1.003, t0);

		const lp = ctx.createBiquadFilter();
		lp.type = "lowpass";
		lp.frequency.setValueAtTime(Math.min(1150, freq * 3.4), t0);
		lp.Q.setValueAtTime(0.6, t0);

		const env = ctx.createGain();
		env.gain.setValueAtTime(0.0001, t0);
		env.gain.linearRampToValueAtTime(gain, t0 + 0.95);
		env.gain.setValueAtTime(gain * 0.88, t0 + dur - 0.85);
		env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

		oscA.connect(lp);
		oscB.connect(lp);
		lp.connect(env);
		this.routeToBus(env, this.musicDuckGain, pan, 0.42);

		oscA.start(t0);
		oscB.start(t0);
		oscA.stop(t0 + dur + 0.05);
		oscB.stop(t0 + dur + 0.05);
	}

	private triggerFrenchHornNote(
		t0: number,
		midi: number,
		dur: number,
		gain: number,
		pan: number,
	): void {
		if (!this.musicDuckGain) return;
		const ctx = this.ctx;
		const freq = midiToHz(midi);

		const osc = ctx.createOscillator();
		osc.type = "sawtooth";
		osc.frequency.setValueAtTime(freq, t0);

		// Dynamic brass swell filter (opens brightness as note swells)
		const lp = ctx.createBiquadFilter();
		lp.type = "lowpass";
		lp.frequency.setValueAtTime(freq * 1.5, t0);
		lp.frequency.linearRampToValueAtTime(
			Math.min(1800, freq * 4.2),
			t0 + dur * 0.45,
		);
		lp.frequency.exponentialRampToValueAtTime(freq * 1.6, t0 + dur);
		lp.Q.setValueAtTime(1.1, t0);

		const env = ctx.createGain();
		env.gain.setValueAtTime(0.0001, t0);
		env.gain.linearRampToValueAtTime(gain, t0 + 0.36);
		env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

		osc.connect(lp);
		lp.connect(env);
		this.routeToBus(env, this.musicDuckGain, pan, 0.48);
		osc.start(t0);
		osc.stop(t0 + dur + 0.05);
	}

	private triggerHarpNote(
		t0: number,
		midi: number,
		gain: number,
		pan: number,
	): void {
		if (!this.musicDuckGain) return;
		const ctx = this.ctx;
		const freq = midiToHz(midi);

		const osc = ctx.createOscillator();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(freq, t0);

		const overtone = ctx.createOscillator();
		overtone.type = "sine";
		overtone.frequency.setValueAtTime(freq * 2, t0);

		const g1 = ctx.createGain();
		g1.gain.setValueAtTime(0.0001, t0);
		g1.gain.linearRampToValueAtTime(gain, t0 + 0.012);
		g1.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.2);

		const g2 = ctx.createGain();
		g2.gain.setValueAtTime(0.0001, t0);
		g2.gain.linearRampToValueAtTime(gain * 0.28, t0 + 0.008);
		g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.65);

		osc.connect(g1);
		overtone.connect(g2);
		this.routeToBus(g1, this.musicDuckGain, pan, 0.45);
		this.routeToBus(g2, this.musicDuckGain, pan, 0.32);

		osc.start(t0);
		overtone.start(t0);
		osc.stop(t0 + 2.25);
		overtone.stop(t0 + 0.7);
	}

	private triggerBrassChord(
		t0: number,
		midis: readonly number[],
		dur: number,
		gain: number,
		cutoff: number,
	): void {
		if (!this.sfxBus) return;
		const ctx = this.ctx;
		const perVoice = gain / Math.sqrt(midis.length);

		for (let i = 0; i < midis.length; i++) {
			const freq = midiToHz(midis[i]);
			const pan = (i / Math.max(1, midis.length - 1) - 0.5) * 0.65;
			for (const detune of [-0.0035, 0.0035]) {
				const osc = ctx.createOscillator();
				osc.type = "sawtooth";
				osc.frequency.setValueAtTime(freq * (1 + detune), t0);

				const lp = ctx.createBiquadFilter();
				lp.type = "lowpass";
				lp.frequency.setValueAtTime(cutoff * 0.45, t0);
				lp.frequency.linearRampToValueAtTime(cutoff, t0 + 0.22);
				lp.frequency.exponentialRampToValueAtTime(cutoff * 0.35, t0 + dur);
				lp.Q.setValueAtTime(1.15, t0);

				const env = ctx.createGain();
				env.gain.setValueAtTime(0.0001, t0);
				env.gain.linearRampToValueAtTime(perVoice * 0.55, t0 + 0.14);
				env.gain.setValueAtTime(perVoice * 0.44, t0 + dur * 0.55);
				env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

				osc.connect(lp);
				lp.connect(env);
				this.routeToBus(env, this.sfxBus, pan, 0.5);
				osc.start(t0);
				osc.stop(t0 + dur + 0.06);
			}
		}
	}

	private triggerTimpani(t0: number, freq: number, gain: number): void {
		if (!this.sfxBus) return;
		this.triggerTimpaniOnBus(t0, freq, gain, this.sfxBus, 0.36);
	}

	private triggerMusicTimpani(t0: number, freq: number, gain: number): void {
		if (!this.musicDuckGain) return;
		this.triggerTimpaniOnBus(t0, freq, gain, this.musicDuckGain, 0.32);
	}

	private triggerTimpaniOnBus(
		t0: number,
		freq: number,
		gain: number,
		bus: AudioNode,
		reverbSend: number,
	): void {
		const ctx = this.ctx;
		const osc = ctx.createOscillator();
		osc.type = "sine";
		osc.frequency.setValueAtTime(freq * 1.45, t0);
		osc.frequency.exponentialRampToValueAtTime(freq, t0 + 0.075);
		osc.frequency.exponentialRampToValueAtTime(freq * 0.92, t0 + 0.85);

		const env = ctx.createGain();
		env.gain.setValueAtTime(0.0001, t0);
		env.gain.linearRampToValueAtTime(gain, t0 + 0.008);
		env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.95);

		osc.connect(env);
		this.routeToBus(env, bus, -0.1, reverbSend);
		osc.start(t0);
		osc.stop(t0 + 1.0);

		// Mallet skin attack
		if (this.noiseBuffer) {
			const noise = ctx.createBufferSource();
			noise.buffer = this.noiseBuffer;
			const lp = ctx.createBiquadFilter();
			lp.type = "lowpass";
			lp.frequency.setValueAtTime(520, t0);
			const ng = ctx.createGain();
			ng.gain.setValueAtTime(0.0001, t0);
			ng.gain.linearRampToValueAtTime(gain * 0.42, t0 + 0.005);
			ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.085);
			noise.connect(lp);
			lp.connect(ng);
			this.routeToBus(ng, bus, -0.1, reverbSend * 0.5);
			noise.start(t0, Math.random(), 0.1);
		}
	}

	private triggerSnareHit(t0: number, gain: number): void {
		if (!this.sfxBus || !this.noiseBuffer) return;
		const ctx = this.ctx;
		const noise = ctx.createBufferSource();
		noise.buffer = this.noiseBuffer;
		const bp = ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.setValueAtTime(1850, t0);
		bp.Q.setValueAtTime(1.1, t0);

		const ng = ctx.createGain();
		ng.gain.setValueAtTime(0.0001, t0);
		ng.gain.linearRampToValueAtTime(gain, t0 + 0.004);
		ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);

		noise.connect(bp);
		bp.connect(ng);
		this.routeToBus(ng, this.sfxBus, 0.12, 0.4);
		noise.start(t0, Math.random(), 0.22);
	}
}
