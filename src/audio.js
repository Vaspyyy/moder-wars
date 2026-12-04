import { loadStoredCustomTrack } from "./local-files.js";
import { getCookie, setCookie } from "./preferences.js";
import { ParadoxSoundEngine } from "./sound-engine.ts";

export let isMuted = false;
export function setSecretSounds(value) {
	useSecretSounds = value;
}
export function setCustomTrack(value) {
	customTrackUrl = value;
	soundEngine.setHasCustomTrack(Boolean(value));
}
export function stopBackgroundMusic() {
	if (bgMusicSource) {
		try {
			bgMusicSource.onended = null;
			bgMusicSource.stop();
			bgMusicSource.disconnect();
		} catch (_e) {}
	}
	bgMusicSource = null;
	soundEngine.stopAdaptiveScore();
}

export const explosionUrl = "assets/audio/explosion-pas-61639.mp3";
export const clickUrl = "assets/audio/low-button-click-331780.mp3";

// Built-in Google Flow Music (Lyria 3.5) orchestral soundtrack playlists;
// automatically falls back to the procedural adaptive score if offline/unavailable.
export const peaceMusicUrls = [
	"assets/audio/music/war-room-overture.mp3",
	"assets/audio/music/cartographers-vigil.mp3",
];
export const warMusicUrls = [
	"assets/audio/music/iron-front-advance.mp3",
	"assets/audio/music/theater-of-operations.mp3",
];
export const bgMusicUrls = [...peaceMusicUrls, ...warMusicUrls];
/** Dedicated Flow Music themes of the flashpoint bookmarks (src/bookmarks.js). */
export const flashpointThemeUrls = [
	"assets/audio/music/winter-front.mp3",
	"assets/audio/music/island-chain.mp3",
	"assets/audio/music/thirty-eighth-parallel.mp3",
	"assets/audio/music/bloc-war.mp3",
];

export const warStartUrl = "assets/audio/war.wav";
export const peaceUrl = "assets/audio/peace.wav";
export const warAmbianceUrl = "assets/audio/modern-war-129016.mp3";
export const secretWarDeclaredUrl = "assets/audio/secret/hoi4-war-declared.mp3";
export const secretPeaceDealUrl = "assets/audio/secret/hoi4-peace-deal.mp3";

// Initialize Audio Context immediately so it's ready for early decoding
export const audioCtx = new (
	window.AudioContext || window.webkitAudioContext
)();
export const soundEngine = new ParadoxSoundEngine(audioCtx);

export let explosionBuffer = null;
export let clickBuffer = null;
// Background music buffers keyed by URL
export const bgMusicBuffers = {};
export let isAudioLoading = false;
export let warStartBuffer = null;
export let peaceBuffer = null;
export let warAmbianceBuffer = null;
export let secretWarDeclaredBuffer = null;
export let secretPeaceDealBuffer = null;
export let useSecretSounds = true;
export let bgMusicSource = null;
export let bgMusicGain = null;
// Track index currently playing from bgMusicUrls
export let currentBgTrackIndex = null;
export let customTrackUrl = null;
/** A flashpoint's theme: it opens that war, then the war rotation continues. */
let themeTrackUrl = null;
/** @type {Promise<void> | null} */
let customTrackRestore = null;
export let warAmbianceSource = null;
export let warAmbianceGain = null;
/** @type {"PEACE" | "WAR"} */
let currentAudioMood = "PEACE";
let currentTrackUrl = null;
let bgTrackGeneration = 0;

function readSavedVolume(cookieKey, fallback) {
	const raw = getCookie(cookieKey);
	if (raw === "" || raw == null) return fallback;
	const parsed = parseFloat(raw);
	return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback;
}

function syncInitialVolumesFromCookies() {
	soundEngine.setVolumes({
		music: readSavedVolume("mw_music_vol", 0.45),
		sfx: readSavedVolume("mw_sfx_vol", 0.75),
		ambience: readSavedVolume("mw_ambience_vol", 0.65),
	});
	const savedAdaptive = getCookie("mw_adaptive_music");
	if (savedAdaptive === "false") {
		soundEngine.setAdaptiveScoreEnabled(false);
	}
}

/**
 * High-priority loader for small UI elements.
 * This runs as soon as the script executes to minimize interaction latency.
 */
export const loadImmediate = async (url) => {
	try {
		const response = await fetch(url);
		const arrayBuffer = await response.arrayBuffer();
		return await audioCtx.decodeAudioData(arrayBuffer);
	} catch (e) {
		console.warn(`Audio Error (Immediate): Failed to load ${url}`, e);
		return null;
	}
};

let _clickLoadPromise = null;
let _volumesSynced = false;

/** Unlock audio from a user gesture without starting the full soundtrack download. */
export async function primeAudio() {
	if (!_volumesSynced) {
		_volumesSynced = true;
		syncInitialVolumesFromCookies();
	}
	if (audioCtx.state === "suspended") {
		try {
			await audioCtx.resume();
		} catch (error) {
			console.warn("AudioContext resume failed", error);
		}
	}
	soundEngine.ensureInitialized();
	if (!clickBuffer) {
		_clickLoadPromise ||= loadImmediate(clickUrl).then((buffer) => {
			if (buffer) clickBuffer = buffer;
			return buffer;
		});
	}
	return _clickLoadPromise;
}

const decodeAudioUrl = async (url) => {
	try {
		const response = await fetch(encodeURI(url));
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const arrayBuffer = await response.arrayBuffer();
		return await new Promise((resolve, reject) => {
			audioCtx.decodeAudioData(arrayBuffer, resolve, (err) => {
				console.warn(`Decoding failure for ${url}:`, err);
				reject(err);
			});
		});
	} catch (e) {
		console.warn(`Audio Force-Load Error: Failed for ${url}`, e);
		return null;
	}
};

function getActivePlaylist() {
	if (customTrackUrl) return [customTrackUrl];
	if (currentAudioMood === "WAR" && warMusicUrls.length) {
		return themeTrackUrl ? [themeTrackUrl, ...warMusicUrls] : warMusicUrls;
	}
	if (currentAudioMood === "PEACE" && peaceMusicUrls.length)
		return peaceMusicUrls;
	return bgMusicUrls;
}

function ensureMusicGain() {
	if (bgMusicGain) return bgMusicGain;
	if (typeof audioCtx.createGain !== "function") return null;
	bgMusicGain = audioCtx.createGain();
	const musicInput = soundEngine.getMusicInputNode();
	bgMusicGain.gain.setValueAtTime(1, audioCtx.currentTime);
	bgMusicGain.connect(musicInput || audioCtx.destination);
	return bgMusicGain;
}

async function playBackgroundTrack(index, fadeSec = 1.4) {
	const gen = ++bgTrackGeneration;
	if (audioCtx.state === "suspended") {
		try {
			await audioCtx.resume();
		} catch (_e) {}
	}

	const playlist = getActivePlaylist();
	if (!playlist.length) {
		// No audio file tracks available -> start built-in adaptive orchestral score
		soundEngine.setHasCustomTrack(false);
		soundEngine.startAdaptiveScore();
		return;
	}

	soundEngine.setHasCustomTrack(true);
	let pickedIndex =
		index == null || index < 0 || index >= playlist.length
			? Math.floor(Math.random() * playlist.length)
			: index;
	let url = playlist[pickedIndex];

	if (bgMusicSource && currentTrackUrl === url) {
		return;
	}

	while (!bgMusicBuffers[url]) {
		const buf = await decodeAudioUrl(url);
		if (gen !== bgTrackGeneration) return;
		if (!buf) {
			console.warn(`Force-skipping broken track: ${url}`);
			if (customTrackUrl || playlist.length < 2) {
				soundEngine.setHasCustomTrack(false);
				soundEngine.startAdaptiveScore();
				return;
			}
			pickedIndex = (pickedIndex + 1) % playlist.length;
			url = playlist[pickedIndex];
			continue;
		}
		bgMusicBuffers[url] = buf;
	}
	if (gen !== bgTrackGeneration) return;

	// Crossfade out previous source smoothly
	const oldSource = bgMusicSource;
	const oldGain = bgMusicGain;
	if (oldSource) {
		oldSource.onended = null;
		if (oldGain && typeof audioCtx.createGain === "function") {
			const now = audioCtx.currentTime;
			oldGain.gain.cancelScheduledValues(now);
			oldGain.gain.setTargetAtTime(0.0001, now, Math.max(0.15, fadeSec * 0.3));
			setTimeout(
				() => {
					try {
						oldSource.stop();
						oldSource.disconnect();
						oldGain.disconnect();
					} catch (_e) {}
				},
				Math.round(fadeSec * 1000 + 250),
			);
		} else {
			try {
				oldSource.stop();
				oldSource.disconnect();
			} catch (_e) {}
		}
		bgMusicSource = null;
		bgMusicGain = null;
	}

	const trackGain = ensureMusicGain();
	if (!trackGain) return;

	const source = audioCtx.createBufferSource();
	source.buffer = bgMusicBuffers[url];
	source.loop = playlist.length === 1;
	source.connect(trackGain);

	const now = audioCtx.currentTime;
	trackGain.gain.cancelScheduledValues(now);
	trackGain.gain.setValueAtTime(0.0001, now);
	trackGain.gain.linearRampToValueAtTime(1.0, now + fadeSec);

	bgMusicSource = source;
	currentTrackUrl = url;
	currentBgTrackIndex = pickedIndex;

	try {
		source.start(0);
	} catch (e) {
		console.warn("Force play failed at start phase:", e);
	}

	source.onended = () => {
		if (bgMusicSource !== source) return;
		bgMusicSource = null;
		currentTrackUrl = null;
		if (customTrackUrl) {
			playBackgroundTrack(0, 0.8);
			return;
		}
		const activeList = getActivePlaylist();
		if (!activeList.length) return;
		let next = Math.floor(Math.random() * activeList.length);
		if (activeList.length > 1 && next === currentBgTrackIndex) {
			next = (next + 1) % activeList.length;
		}
		playBackgroundTrack(next, 1.2);
	};
}

export async function initAudio() {
	await primeAudio();
	customTrackRestore ||= loadStoredCustomTrack().then((url) => {
		customTrackUrl ??= url;
		if (customTrackUrl) soundEngine.setHasCustomTrack(true);
	});
	await customTrackRestore;

	soundEngine.startWarRoomBed();

	if (isAudioLoading) return;

	const needsMusic = !bgMusicSource;
	const needsBuffers =
		!explosionBuffer ||
		!clickBuffer ||
		!warStartBuffer ||
		!peaceBuffer ||
		!warAmbianceBuffer;

	if (!needsMusic && !needsBuffers) return;

	isAudioLoading = true;

	const startMusic = async () => {
		if (bgMusicSource) return;
		await playBackgroundTrack(null, 1.6);
	};

	const effectTasks = [
		decodeAudioUrl(explosionUrl).then(
			(b) => (explosionBuffer = b || explosionBuffer),
		),
		!clickBuffer
			? decodeAudioUrl(clickUrl).then((b) => (clickBuffer = b || clickBuffer))
			: Promise.resolve(),
		decodeAudioUrl(warStartUrl).then(
			(b) => (warStartBuffer = b || warStartBuffer),
		),
		decodeAudioUrl(peaceUrl).then((b) => (peaceBuffer = b || peaceBuffer)),
		decodeAudioUrl(secretWarDeclaredUrl).then(
			(b) => (secretWarDeclaredBuffer = b || secretWarDeclaredBuffer),
		),
		decodeAudioUrl(secretPeaceDealUrl).then(
			(b) => (secretPeaceDealBuffer = b || secretPeaceDealBuffer),
		),
		decodeAudioUrl(warAmbianceUrl).then(
			(b) => (warAmbianceBuffer = b || warAmbianceBuffer),
		),
	];

	try {
		await Promise.all([startMusic(), ...effectTasks]);
	} catch (e) {
		console.error("Audio initialization error:", e);
	} finally {
		isAudioLoading = false;
	}
}

/** A flashpoint bookmark's theme opens its war; null = a random war track. */
export function setThemeTrack(url) {
	themeTrackUrl = url || null;
}

export function setAudioMood(mood) {
	const next = mood === "WAR" ? "WAR" : "PEACE";
	if (currentAudioMood === next) return;
	currentAudioMood = next;
	soundEngine.setMood(next);
	const playlist = getActivePlaylist();
	if (!customTrackUrl && playlist.length > 0) {
		const themed =
			next === "WAR" && themeTrackUrl ? playlist.indexOf(themeTrackUrl) : -1;
		playBackgroundTrack(themed >= 0 ? themed : null, 2.2);
	}
}

export function updateBattlefieldSoundscape(state) {
	soundEngine.updateBattlefieldState(state);
}

export function playWarAmbiance() {
	soundEngine.setMood("WAR");
	setAudioMood("WAR");
	if (!audioCtx || !warAmbianceBuffer || warAmbianceSource) return;

	warAmbianceSource = audioCtx.createBufferSource();
	warAmbianceSource.buffer = warAmbianceBuffer;
	warAmbianceSource.loop = true;

	warAmbianceGain = audioCtx.createGain();
	warAmbianceGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
	warAmbianceGain.gain.linearRampToValueAtTime(
		0.85,
		audioCtx.currentTime + 2.0,
	);

	const ambInput = soundEngine.getAmbienceInputNode();
	warAmbianceSource.connect(warAmbianceGain);
	warAmbianceGain.connect(ambInput || audioCtx.destination);
	warAmbianceSource.start(0);
}

export function stopWarAmbiance() {
	setAudioMood("PEACE");
	soundEngine.updateBattlefieldState({ isWar: false, activeBattles: 0 });
	if (warAmbianceSource) {
		const sourceToStop = warAmbianceSource;
		const gainToStop = warAmbianceGain;

		if (gainToStop) {
			gainToStop.gain.linearRampToValueAtTime(
				0.0001,
				audioCtx.currentTime + 1.5,
			);
		}

		setTimeout(() => {
			try {
				sourceToStop.stop();
				sourceToStop.disconnect();
			} catch (_e) {}
		}, 1600);

		warAmbianceSource = null;
		warAmbianceGain = null;
	}
}

export function playExplosionSound(pan = 0, intensity = 1) {
	if (isMuted || !audioCtx) return;
	soundEngine.playExplosion(explosionBuffer, pan, intensity);
}

export function playClickSound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playUiClick();
}

export function playUiPrimarySound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playUiPrimary();
}

export function playUiTabSound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playUiTab();
}

export function playUiToggleSound(enabled = true) {
	if (isMuted || !audioCtx) return;
	soundEngine.playUiToggle(enabled);
}

export function playUiBackSound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playUiBack();
}

export function playSpeedTickSound(speedIndex) {
	if (isMuted || !audioCtx) return;
	soundEngine.playSpeedTick(speedIndex);
}

export function playPauseToggleSound(paused) {
	if (isMuted || !audioCtx) return;
	soundEngine.playPauseToggle(paused);
}

export function playCountrySelectSound(pan = 0) {
	if (isMuted || !audioCtx) return;
	soundEngine.playCountrySelect(pan);
}

export function playCountryRecruitSound(pan = 0) {
	if (isMuted || !audioCtx) return;
	soundEngine.playCountryRecruit(pan);
}

export function playCapitulationSound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playCapitulation();
}

export function playCapitalFallenSound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playCapitalFallen();
}

export function playTelegraphSound(major = false) {
	if (isMuted || !audioCtx) return;
	soundEngine.playTelegraph(major);
}

export function playWarStartSound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playWarDeclared(
		useSecretSounds,
		secretWarDeclaredBuffer,
		warStartBuffer,
	);
}

export function playPeaceSound() {
	if (isMuted || !audioCtx) return;
	soundEngine.playPeaceTreaty(
		useSecretSounds,
		secretPeaceDealBuffer,
		peaceBuffer,
	);
}

// Global click listener using capture phase to ensure sounds play even when stopPropagation is used
document.addEventListener(
	"click",
	(e) => {
		// Resume context if suspended (common browser policy on first click)
		if (audioCtx && audioCtx.state === "suspended") {
			audioCtx.resume().catch(() => {});
		}

		// Unlock audio engine & start main-menu / war-room soundtrack on first gesture
		primeAudio();
		if (!bgMusicSource && !isAudioLoading) {
			void initAudio();
		}

		const target = /** @type {Element} */ (e.target);
		const control = target.closest(
			'button, summary, .menu-card, .scroller-card, .era-card, input, select, [role="button"], .side-header',
		);
		if (!control) return;

		// Dedicated game controls play their own specialized sound (avoid double-click)
		if (
			control.id === "pause-btn" ||
			control.classList.contains("hud-speed-input") ||
			control.closest(".hud-speed-option")
		) {
			return;
		}

		if (
			control.classList.contains("start-btn") ||
			(control.classList.contains("menu-v2-link") &&
				control.classList.contains("primary"))
		) {
			playUiPrimarySound();
		} else if (
			control.classList.contains("selection-back-btn") ||
			control.classList.contains("clear-slot-btn") ||
			control.id.includes("close") ||
			control.id.includes("cancel")
		) {
			playUiBackSound();
		} else if (
			control.classList.contains("settings-tab-btn") ||
			control.classList.contains("scroller-card") ||
			control.classList.contains("era-card") ||
			control.tagName === "SUMMARY"
		) {
			playUiTabSound();
		} else if (
			control.tagName === "INPUT" &&
			/** @type {HTMLInputElement} */ (control).type === "checkbox"
		) {
			playUiToggleSound(/** @type {HTMLInputElement} */ (control).checked);
		} else if (control.id === "view-mode-btn") {
			playUiToggleSound(control.getAttribute("data-mode") !== "flag");
		} else {
			playClickSound();
		}
	},
	true,
);

// Delicate brass hover tick on hero menu items & scenario bookmark cards only
document.addEventListener(
	"pointerenter",
	(e) => {
		const target = /** @type {Element | null} */ (
			e.target instanceof Element ? e.target : null
		);
		if (!target) return;
		if (
			target.matches(
				".menu-v2-link, .scroller-card, .era-card, .start-btn, .settings-tab-btn",
			)
		) {
			if (audioCtx.state === "running") {
				soundEngine.playUiHover();
			}
		}
	},
	true,
);

export function wireAudioControls({
	musicVolumeSlider,
	musicVolVal,
	sfxVolumeSlider = /** @type {HTMLInputElement | null} */ (
		document.getElementById("sfx-volume-slider")
	),
	sfxVolVal = document.getElementById("sfx-vol-val"),
	ambienceVolumeSlider = /** @type {HTMLInputElement | null} */ (
		document.getElementById("ambience-volume-slider")
	),
	ambienceVolVal = document.getElementById("ambience-vol-val"),
	adaptiveMusicCheckbox = /** @type {HTMLInputElement | null} */ (
		document.getElementById("adaptive-music-checkbox")
	),
	muteBtn,
	isSimulating,
}) {
	syncInitialVolumesFromCookies();
	const currentVols = soundEngine.getVolumes();

	if (musicVolumeSlider && musicVolVal) {
		musicVolumeSlider.value = String(currentVols.music);
		musicVolVal.innerText = `${Math.round(currentVols.music * 100)}%`;
		musicVolumeSlider.addEventListener("input", (e) => {
			const vol = parseFloat(/** @type {HTMLInputElement} */ (e.target).value);
			musicVolVal.innerText = `${Math.round(vol * 100)}%`;
			soundEngine.setVolumes({ music: vol });
			setCookie("mw_music_vol", vol);
		});
	}

	if (sfxVolumeSlider && sfxVolVal) {
		sfxVolumeSlider.value = String(currentVols.sfx);
		sfxVolVal.innerText = `${Math.round(currentVols.sfx * 100)}%`;
		sfxVolumeSlider.addEventListener("input", (e) => {
			const vol = parseFloat(/** @type {HTMLInputElement} */ (e.target).value);
			sfxVolVal.innerText = `${Math.round(vol * 100)}%`;
			soundEngine.setVolumes({ sfx: vol });
			setCookie("mw_sfx_vol", vol);
		});
		sfxVolumeSlider.addEventListener("change", () => {
			playClickSound();
		});
	}

	if (ambienceVolumeSlider && ambienceVolVal) {
		ambienceVolumeSlider.value = String(currentVols.ambience);
		ambienceVolVal.innerText = `${Math.round(currentVols.ambience * 100)}%`;
		ambienceVolumeSlider.addEventListener("input", (e) => {
			const vol = parseFloat(/** @type {HTMLInputElement} */ (e.target).value);
			ambienceVolVal.innerText = `${Math.round(vol * 100)}%`;
			soundEngine.setVolumes({ ambience: vol });
			setCookie("mw_ambience_vol", vol);
		});
	}

	if (adaptiveMusicCheckbox) {
		adaptiveMusicCheckbox.checked = soundEngine.isAdaptiveScoreEnabled();
		adaptiveMusicCheckbox.addEventListener("change", (e) => {
			const enabled = /** @type {HTMLInputElement} */ (e.target).checked;
			soundEngine.setAdaptiveScoreEnabled(enabled);
			setCookie("mw_adaptive_music", enabled ? "true" : "false");
		});
	}

	muteBtn.addEventListener("click", () => {
		isMuted = !isMuted;
		soundEngine.setMuted(isMuted);
		muteBtn.innerText = isMuted ? "Sound: off" : "Sound: on";
		muteBtn.setAttribute("aria-pressed", String(isMuted));

		if (!audioCtx) return;

		if (!isMuted && warAmbianceGain && isSimulating()) {
			warAmbianceGain.gain.setTargetAtTime(0.85, audioCtx.currentTime, 0.15);
		}
	});
}
