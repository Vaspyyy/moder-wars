/**
 * Shared city visibility & primary capital selection helpers.
 * Pure ES module with zero DOM dependencies so both WebGLMapRenderer (GPU markers)
 * and ControlMapLayer (2D overlay labels) share the exact same cutoffs.
 */

/**
 * @typedef {{
 *   id?: number;
 *   name?: string;
 *   lat: number;
 *   lng: number;
 *   pop?: number;
 *   isCapital?: boolean;
 *   ownerId?: number;
 *   sovereignId?: number;
 *   countryId?: number;
 * }} CityLike
 */

/**
 * Minimum population required for a non-capital city at the given camera zoom.
 * Below zoom 5, returns `Infinity` so only capitals are visible.
 *
 * @param {number} zoom
 * @returns {number}
 */
export function getCityVisibilityMinPop(zoom) {
	if (!Number.isFinite(zoom) || zoom < 5) return Number.POSITIVE_INFINITY;
	if (zoom < 6) return 800_000;
	if (zoom < 7) return 150_000;
	return 0;
}

/**
 * Whether a city marker square / capital medallion should be rendered on GPU.
 * Uses the exact same zoom/population cutoffs as `shouldShowCityLabel`.
 *
 * @param {CityLike | null | undefined} city
 * @param {number} zoom
 * @param {{ showNonCapitals?: boolean; showNonCapitalCities?: boolean }} [options]
 * @returns {boolean}
 */
export function shouldShowCitySquare(city, zoom, options) {
	if (!city) return false;
	if (city.isCapital) return true;
	const showNonCapitals =
		options?.showNonCapitals ?? options?.showNonCapitalCities ?? true;
	if (!showNonCapitals) return false;
	if (!Number.isFinite(zoom) || zoom < 5) return false;
	return (city.pop || 0) >= getCityVisibilityMinPop(zoom);
}

/**
 * Whether a city's text label is eligible to be drawn at the given zoom.
 * Mirrors `shouldShowCitySquare` so zero unlabeled floating city squares appear.
 *
 * @param {CityLike | null | undefined} city
 * @param {number} zoom
 * @param {{ showNonCapitals?: boolean; showNonCapitalCities?: boolean }} [options]
 * @returns {boolean}
 */
export function shouldShowCityLabel(city, zoom, options) {
	return shouldShowCitySquare(city, zoom, options);
}

/**
 * Pick the canonical primary capital from a country's cities.
 * Filters `isCapital`, prefers highest population, and tie-breaks by lowest id.
 *
 * @template {CityLike} T
 * @param {ReadonlyArray<T> | null | undefined} citiesForCountry
 * @returns {T | null}
 */
export function pickPrimaryCapital(citiesForCountry) {
	if (!Array.isArray(citiesForCountry) || citiesForCountry.length === 0) {
		return null;
	}
	/** @type {T | null} */
	let best = null;
	for (let i = 0; i < citiesForCountry.length; i++) {
		const c = citiesForCountry[i];
		if (!c?.isCapital) continue;
		if (!best) {
			best = c;
			continue;
		}
		const popDiff = (c.pop || 0) - (best.pop || 0);
		if (popDiff > 0) {
			best = c;
		} else if (popDiff === 0) {
			const cId = c.id ?? Number.MAX_SAFE_INTEGER;
			const bId = best.id ?? Number.MAX_SAFE_INTEGER;
			if (cId < bId) {
				best = c;
			} else if (
				cId === bId &&
				String(c.name || "").localeCompare(String(best.name || "")) < 0
			) {
				best = c;
			}
		}
	}
	return best;
}
