// Debug hooks the game attaches to `window` for the developer console.
// biome-ignore-all lint/suspicious/noExplicitAny: console hooks are untyped JavaScript

interface Window {
	__perf: any;
	__mwAiOperationReveal: any;
	webkitAudioContext: typeof AudioContext;
	[hook: `perf${string}`]: any;
	startBenchmark: any;
	releaseNation: any;
	loadReport: any;
	loadReports: any;
	aiDebugReport: any;
}

/** Chromium-only heap statistics. */
interface Performance {
	memory?: {
		usedJSHeapSize: number;
		totalJSHeapSize: number;
		jsHeapSizeLimit: number;
	};
}

/** Device Memory API (Chromium-only), in GiB. */
interface Navigator {
	deviceMemory?: number;
}

declare module "*/city-visibility.js" {
	export interface CityLike {
		id?: number;
		name?: string;
		lat: number;
		lng: number;
		pop?: number;
		isCapital?: boolean;
		ownerId?: number;
		sovereignId?: number;
		countryId?: number;
	}

	export function getCityVisibilityMinPop(zoom: number): number;
	export function shouldShowCitySquare(
		city: CityLike | null | undefined,
		zoom: number,
		options?: { showNonCapitals?: boolean; showNonCapitalCities?: boolean },
	): boolean;
	export function shouldShowCityLabel(
		city: CityLike | null | undefined,
		zoom: number,
		options?: { showNonCapitals?: boolean; showNonCapitalCities?: boolean },
	): boolean;
	export function pickPrimaryCapital<T extends CityLike>(
		citiesForCountry: ReadonlyArray<T> | null | undefined,
	): T | null;
}
