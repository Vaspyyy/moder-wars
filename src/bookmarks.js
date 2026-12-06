/**
 * Curated flashpoint bookmarks on the Modern World 2026 map: a ready line-up,
 * a start date, a camera framing, painted artwork and an opening war theme.
 * Countries are matched by ISO 3166 alpha-2 code (`countryMetadata[].iso2`).
 */

export const FLASHPOINTS = Object.freeze([
	{
		id: "eastern-front-2026",
		title: "Eastern Front 2026",
		era: "November 2026",
		blurb:
			"Russia and Belarus strike west with the first snows. Ukraine, Poland and the Baltic states hold the line.",
		art: "assets/ui/bookmarks/eastern-front-2026.webp",
		date: { year: 2026, month: 11, day: 20 },
		sides: [
			["RU", "BY"],
			["UA", "PL", "LT", "LV", "EE"],
		],
		blocNames: {
			1: "Eastern Coalition",
		},
		bounds: [
			[44, 14],
			[62, 48],
		],
		theme: "assets/audio/music/winter-front.mp3",
	},
	{
		id: "indo-pacific-2026",
		title: "Indo-Pacific 2026",
		era: "April 2026",
		blurb:
			"China moves on Taiwan. Japan and the Philippines answer as regional capitals go on high alert.",
		art: "assets/ui/bookmarks/indo-pacific-2026.webp",
		date: { year: 2026, month: 4, day: 12 },
		sides: [["CN"], ["TW", "JP", "PH"]],
		blocNames: {
			1: "Pacific Coalition",
		},
		bounds: [
			[5, 98],
			[46, 146],
		],
		theme: "assets/audio/music/island-chain.mp3",
	},
	{
		id: "korean-peninsula-2026",
		title: "Korean Peninsula 2026",
		era: "June 2026",
		blurb:
			"Seventy-six years to the day, the guns open fire across the 38th parallel. China and Japan decide whether to join.",
		art: "assets/ui/bookmarks/korean-peninsula-2026.webp",
		date: { year: 2026, month: 6, day: 25 },
		sides: [["KP"], ["KR"]],
		bounds: [
			[32, 118],
			[44, 134],
		],
		theme: "assets/audio/music/thirty-eighth-parallel.mp3",
	},
	{
		id: "bloc-war-2026",
		title: "Bloc War 2026",
		era: "October 2026",
		blurb:
			"The Cold War turns hot: NATO against Russia, China, North Korea and Iran across two continents.",
		art: "assets/ui/bookmarks/bloc-war-2026.webp",
		date: { year: 2026, month: 10, day: 16 },
		sides: [
			[
				"US",
				"CA",
				"GB",
				"FR",
				"DE",
				"IT",
				"PL",
				"TR",
				"RO",
				"NL",
				"NO",
				"FI",
				"SE",
				"EE",
				"LV",
				"LT",
			],
			["RU", "BY", "CN", "KP", "IR"],
		],
		blocNames: {
			0: "NATO",
			1: "Eurasian Coalition",
		},
		bounds: [
			[10, -20],
			[72, 150],
		],
		theme: "assets/audio/music/bloc-war.mp3",
	},
]);

export function findFlashpoint(id) {
	return FLASHPOINTS.find((f) => f.id === id) || null;
}

/**
 * Side lists of country metadata for a flashpoint; codes missing from the map are
 * reported instead of failing.
 * @returns {{ sides: object[][], missing: string[] }}
 */
export function resolveFlashpointSides(flashpoint, countryMetadata) {
	const byCode = new Map();
	for (const meta of countryMetadata || []) {
		if (meta?.iso2 && meta.id > 0 && !byCode.has(meta.iso2))
			byCode.set(meta.iso2, meta);
	}
	const missing = [];
	const sides = flashpoint.sides.map((codes) =>
		codes
			.map((code) => {
				const meta = byCode.get(code);
				if (!meta) missing.push(code);
				return meta;
			})
			.filter(Boolean),
	);
	return { sides, missing };
}
