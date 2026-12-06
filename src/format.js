import { FLASHPOINTS } from "./bookmarks.js";

const MONTHS_FULL = Object.freeze([
	"JANUARY",
	"FEBRUARY",
	"MARCH",
	"APRIL",
	"MAY",
	"JUNE",
	"JULY",
	"AUGUST",
	"SEPTEMBER",
	"OCTOBER",
	"NOVEMBER",
	"DECEMBER",
]);

const MONTHS_SHORT = Object.freeze([
	"JAN",
	"FEB",
	"MAR",
	"APR",
	"MAY",
	"JUN",
	"JUL",
	"AUG",
	"SEP",
	"OCT",
	"NOV",
	"DEC",
]);

const SHORT_COUNTRY_NAMES = Object.freeze({
	"People's Republic of China": "China",
	"Republic of China": "Taiwan",
	"Democratic People's Republic of Korea": "North Korea",
	"Republic of Korea": "South Korea",
	"United States of America": "United States",
	"Russian Federation": "Russia",
	"Vatican City (Holy See)": "Vatican City",
});

export const DEMONYMS = Object.freeze({
	Afghanistan: "Afghan",
	Albania: "Albanian",
	Algeria: "Algerian",
	Andorra: "Andorran",
	Angola: "Angolan",
	Argentina: "Argentine",
	Armenia: "Armenian",
	Australia: "Australian",
	Austria: "Austrian",
	Azerbaijan: "Azerbaijani",
	Bahrain: "Bahraini",
	Bangladesh: "Bangladeshi",
	Belarus: "Belarusian",
	Belgium: "Belgian",
	Belize: "Belizean",
	Benin: "Beninese",
	Bhutan: "Bhutanese",
	Bolivia: "Bolivian",
	"Bosnia and Herz.": "Bosnian",
	"Bosnia and Herzegovina": "Bosnian",
	Botswana: "Botswanan",
	Brazil: "Brazilian",
	Brunei: "Bruneian",
	Bulgaria: "Bulgarian",
	"Burkina Faso": "Burkinabe",
	Burundi: "Burundian",
	Cambodia: "Cambodian",
	Cameroon: "Cameroonian",
	Canada: "Canadian",
	"Central African Rep.": "Central African",
	Chad: "Chadian",
	Chile: "Chilean",
	China: "Chinese",
	"People's Republic of China": "Chinese",
	Colombia: "Colombian",
	Congo: "Congolese",
	"Dem. Rep. Congo": "Congolese",
	"Costa Rica": "Costa Rican",
	"Côte d'Ivoire": "Ivorian",
	Croatia: "Croatian",
	Cuba: "Cuban",
	Cyprus: "Cypriot",
	Czechia: "Czech",
	"Czech Republic": "Czech",
	Denmark: "Danish",
	Djibouti: "Djiboutian",
	"Dominican Rep.": "Dominican",
	Ecuador: "Ecuadorian",
	Egypt: "Egyptian",
	"El Salvador": "Salvadoran",
	"Eq. Guinea": "Equatoguinean",
	Eritrea: "Eritrean",
	Estonia: "Estonian",
	Ethiopia: "Ethiopian",
	Finland: "Finnish",
	France: "French",
	Gabon: "Gabonese",
	Georgia: "Georgian",
	"German Reich": "German",
	Germany: "German",
	Ghana: "Ghanaian",
	Greece: "Greek",
	Greenland: "Greenlandic",
	Guatemala: "Guatemalan",
	Guinea: "Guinean",
	Guyana: "Guyanese",
	Haiti: "Haitian",
	Honduras: "Honduran",
	Hungary: "Hungarian",
	Iceland: "Icelandic",
	India: "Indian",
	Indonesia: "Indonesian",
	Iran: "Iranian",
	Iraq: "Iraqi",
	Ireland: "Irish",
	Israel: "Israeli",
	Italy: "Italian",
	Jamaica: "Jamaican",
	Japan: "Japanese",
	Jordan: "Jordanian",
	Kazakhstan: "Kazakh",
	Kenya: "Kenyan",
	Kosovo: "Kosovar",
	Kuwait: "Kuwaiti",
	Kyrgyzstan: "Kyrgyz",
	Laos: "Laotian",
	Latvia: "Latvian",
	Lebanon: "Lebanese",
	Liberia: "Liberian",
	Libya: "Libyan",
	Lithuania: "Lithuanian",
	Luxembourg: "Luxembourgish",
	Macedonia: "Macedonian",
	"North Macedonia": "Macedonian",
	Madagascar: "Malagasy",
	Malawi: "Malawian",
	Malaysia: "Malaysian",
	Mali: "Malian",
	Malta: "Maltese",
	Mauritania: "Mauritanian",
	Mexico: "Mexican",
	Moldova: "Moldovan",
	Mongolia: "Mongolian",
	Montenegro: "Montenegrin",
	Morocco: "Moroccan",
	Mozambique: "Mozambican",
	Myanmar: "Myanmar",
	Namibia: "Namibian",
	Nepal: "Nepalese",
	Netherlands: "Dutch",
	"New Zealand": "New Zealand",
	Nicaragua: "Nicaraguan",
	Niger: "Nigerien",
	Nigeria: "Nigerian",
	"North Korea": "North Korean",
	"Democratic People's Republic of Korea": "North Korean",
	Norway: "Norwegian",
	Oman: "Omani",
	Pakistan: "Pakistani",
	Palestine: "Palestinian",
	Panama: "Panamanian",
	"Papua New Guinea": "Papua New Guinean",
	Paraguay: "Paraguayan",
	Peru: "Peruvian",
	Philippines: "Philippine",
	Poland: "Polish",
	Portugal: "Portuguese",
	Qatar: "Qatari",
	Romania: "Romanian",
	Russia: "Russian",
	"Russian Federation": "Russian",
	Rwanda: "Rwandan",
	"Saudi Arabia": "Saudi",
	Senegal: "Senegalese",
	Serbia: "Serbian",
	"Sierra Leone": "Sierra Leonean",
	Singapore: "Singaporean",
	Slovakia: "Slovak",
	Slovenia: "Slovenian",
	Somalia: "Somali",
	"South Africa": "South African",
	"South Korea": "South Korean",
	"Republic of Korea": "South Korean",
	"S. Sudan": "South Sudanese",
	"South Sudan": "South Sudanese",
	"Soviet Union": "Soviet",
	Spain: "Spanish",
	"Sri Lanka": "Sri Lankan",
	Sudan: "Sudanese",
	Suriname: "Surinamese",
	Swaziland: "Swazi",
	Sweden: "Swedish",
	Switzerland: "Swiss",
	Syria: "Syrian",
	Taiwan: "Taiwanese",
	"Republic of China": "Taiwanese",
	Tajikistan: "Tajik",
	Tanzania: "Tanzanian",
	Thailand: "Thai",
	"Timor-Leste": "Timorese",
	Togo: "Togolese",
	Tunisia: "Tunisian",
	Turkey: "Turkish",
	Turkmenistan: "Turkmen",
	Uganda: "Ugandan",
	Ukraine: "Ukrainian",
	"United Arab Emirates": "Emirati",
	"United Kingdom": "British",
	"United States": "American",
	"United States of America": "American",
	Uruguay: "Uruguayan",
	Uzbekistan: "Uzbek",
	Venezuela: "Venezuelan",
	Vietnam: "Vietnamese",
	Yemen: "Yemeni",
	Zambia: "Zambian",
	Zimbabwe: "Zimbabwean",
});

const PLURAL_NAME_ENDINGS =
	/\b(?:United States|Philippines|Netherlands|Bahamas|Maldives|Seychelles|Comoros|Emirates|Islands|Allies|Forces)$/i;

/**
 * Formats troop/manpower magnitudes for headlines and geopolitical prose:
 * e.g. 420 -> "420", 50_000 -> "50,000", 999_600 -> "1.0M", 1_250_000 -> "1.3M".
 */
export function formatTroopMagnitude(n) {
	const raw = Number(n);
	const num = Number.isFinite(raw) ? Math.round(raw) || 0 : 0;
	const sign = num < 0 ? "-" : "";
	const abs = Math.abs(num);
	if (abs < 1_000) return `${sign}${abs}`;
	if (abs < 1_000_000) {
		const thousands = Math.round(abs / 1_000);
		if (thousands >= 1_000) {
			return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
		}
		return `${sign}${thousands.toLocaleString("en-US")},000`;
	}
	return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
}

export { formatTroopMagnitude as formatThousands };

/**
 * Deterministic en-US integer grouping (e.g. 1240 -> "1,240").
 */
export function formatInteger(n) {
	const raw = Number(n);
	const num = Number.isFinite(raw) ? Math.round(raw) || 0 : 0;
	return num.toLocaleString("en-US");
}

/**
 * Compact count for HUD and ledger cells (e.g. "1.25M", "42.0K", "850").
 */
export function formatCompactCount(n) {
	const raw = Number(n);
	const num = Number.isFinite(raw) ? Math.round(raw) || 0 : 0;
	const sign = num < 0 ? "-" : "";
	const abs = Math.abs(num);
	if (abs >= 999_500) {
		return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
	}
	if (abs >= 1_000) {
		return `${sign}${(abs / 1_000).toFixed(1)}K`;
	}
	return `${sign}${abs}`;
}

function parseDateInput(dateInput) {
	if (!dateInput) return null;
	if (typeof dateInput === "string") {
		const trimmed = dateInput.trim();
		const slash = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(trimmed);
		if (slash) {
			return {
				year: Number(slash[1]),
				month: Number(slash[2]),
				day: Number(slash[3]),
			};
		}
		const text = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(trimmed);
		if (text) {
			const token = text[2].toUpperCase();
			let month = MONTHS_FULL.indexOf(token) + 1;
			if (!month) month = MONTHS_SHORT.indexOf(token.slice(0, 3)) + 1;
			if (month >= 1) {
				return {
					year: Number(text[3]),
					month,
					day: Number(text[1]),
				};
			}
		}
		return null;
	}
	if (typeof dateInput === "object") {
		const year = Math.trunc(Number(dateInput.year));
		const month = Math.trunc(Number(dateInput.month));
		const day = Math.trunc(Number(dateInput.day));
		if (
			Number.isFinite(year) &&
			year > 0 &&
			month >= 1 &&
			month <= 12 &&
			day >= 1 &&
			day <= 31
		) {
			return { year, month, day };
		}
	}
	return null;
}

/**
 * Editorial newspaper masthead date: "20 NOVEMBER 2026".
 */
export function formatEditorialDate(dateObj) {
	const parsed = parseDateInput(dateObj);
	if (!parsed) return "";
	const monthName = MONTHS_FULL[parsed.month - 1];
	const yearStr = String(parsed.year).padStart(4, "0");
	return `${parsed.day} ${monthName} ${yearStr}`;
}

/**
 * Compact uppercase HUD date: "08 DEC 2026".
 */
export function formatHudDate(dateObj) {
	const parsed = parseDateInput(dateObj);
	if (!parsed) return "";
	const monthName = MONTHS_SHORT[parsed.month - 1];
	const dayStr = String(parsed.day).padStart(2, "0");
	const yearStr = String(parsed.year).padStart(4, "0");
	return `${dayStr} ${monthName} ${yearStr}`;
}

/**
 * Numeric ISO-like date string: "2026/10/21".
 */
export function formatNumericGameDate(dateObj) {
	const parsed = parseDateInput(dateObj);
	if (!parsed) return "0000/00/00";
	const yearStr = String(parsed.year).padStart(4, "0");
	const monthStr = String(parsed.month).padStart(2, "0");
	const dayStr = String(parsed.day).padStart(2, "0");
	return `${yearStr}/${monthStr}/${dayStr}`;
}

export function getDemonym(countryName) {
	if (!countryName || typeof countryName !== "string") return null;
	const trimmed = countryName.trim();
	return DEMONYMS[trimmed] || null;
}

export function formatTroopsOf(countryName) {
	if (!countryName || typeof countryName !== "string") return "troops";
	const trimmed = countryName.trim();
	if (!trimmed) return "troops";
	const demonym = getDemonym(trimmed);
	return demonym ? `${demonym} troops` : `troops of ${trimmed}`;
}

export function possessiveOf(name, isPlural = false) {
	if (!name) return "";
	if (isPlural && /s$/i.test(name) && !/\band\b/i.test(name)) {
		return `${name}'`;
	}
	if (PLURAL_NAME_ENDINGS.test(name)) {
		return `${name}'`;
	}
	return `${name}'s`;
}

function countryLabel(country) {
	if (!country) return "Unknown";
	if (typeof country === "string") return country;
	return (
		country.displayName || country.name || `Country ${country.id ?? ""}`.trim()
	);
}

function resolveBlocName(countries, options = {}) {
	if (options.blocName) return options.blocName;
	if (
		options.blocNames &&
		options.sideIndex !== undefined &&
		options.blocNames[options.sideIndex]
	) {
		return options.blocNames[options.sideIndex];
	}
	const list = options.flashpoints || FLASHPOINTS;
	if (options.flashpointId) {
		const fp = list.find((f) => f.id === options.flashpointId);
		if (fp?.blocNames && options.sideIndex !== undefined) {
			const hit = fp.blocNames[options.sideIndex];
			if (hit) return hit;
		}
	}
	const isoCodes = countries.map((c) => c?.iso2).filter(Boolean);
	if (isoCodes.length === countries.length && isoCodes.length >= 3) {
		const isoSet = new Set(isoCodes);
		for (const fp of list) {
			if (!fp?.blocNames) continue;
			for (let i = 0; i < fp.sides.length; i++) {
				const sideCodes = fp.sides[i];
				if (
					sideCodes.length === isoSet.size &&
					sideCodes.every((code) => isoSet.has(code)) &&
					fp.blocNames[i]
				) {
					return fp.blocNames[i];
				}
			}
		}
	}
	return null;
}

/**
 * Returns structured naming & grammatical agreement metadata for a coalition/side.
 * @param {Array<{id?: number, name?: string, displayName?: string, iso2?: string, pop?: number, basePop?: number} | string>} sideCountries
 * @param {object} [options]
 * @returns {{ name: string, shortName: string, isPlural: boolean, possessive: string, verbS: string, pronounPossessive: string }}
 */
export function getSideDescriptor(sideCountries, options = {}) {
	const countries = (sideCountries || []).filter(Boolean);
	if (countries.length === 0) {
		return {
			name: "Neutral",
			shortName: "Neutral",
			isPlural: false,
			possessive: "Neutral's",
			verbS: "s",
			pronounPossessive: "its",
		};
	}
	if (countries.length === 1) {
		const name = countryLabel(countries[0]);
		const shortName = SHORT_COUNTRY_NAMES[name] || name;
		return {
			name,
			shortName,
			isPlural: false,
			possessive: possessiveOf(name, false),
			verbS: "s",
			pronounPossessive: "its",
		};
	}
	if (countries.length === 2) {
		const a = countryLabel(countries[0]);
		const b = countryLabel(countries[1]);
		const shortA = SHORT_COUNTRY_NAMES[a] || a;
		const shortB = SHORT_COUNTRY_NAMES[b] || b;
		const name = `${a} and ${b}`;
		return {
			name,
			shortName: `${shortA} & ${shortB}`,
			isPlural: true,
			possessive: possessiveOf(name),
			verbS: "",
			pronounPossessive: "their",
		};
	}

	const blocName = resolveBlocName(countries, options);
	if (blocName) {
		const isPlural =
			options.isPlural !== undefined
				? Boolean(options.isPlural)
				: /\b(?:Forces|Allies|States)$/i.test(blocName);
		return {
			name: blocName,
			shortName: blocName,
			isPlural,
			possessive: possessiveOf(blocName, isPlural),
			verbS: isPlural ? "" : "s",
			pronounPossessive: isPlural ? "their" : "its",
		};
	}

	let leader = countries[0];
	let bestPop =
		typeof leader === "object" ? leader.pop || leader.basePop || 0 : 0;
	for (let i = 1; i < countries.length; i++) {
		const c = countries[i];
		const cPop = typeof c === "object" ? c.pop || c.basePop || 0 : 0;
		if (cPop > bestPop) {
			bestPop = cPop;
			leader = c;
		}
	}
	const leaderName = countryLabel(leader);
	const rawName =
		typeof leader === "object" ? leader.name || leaderName : leaderName;
	const leaderShort = SHORT_COUNTRY_NAMES[leaderName] || leaderName;
	const demonym = getDemonym(leaderName) || getDemonym(rawName);
	if (demonym) {
		const name = `the ${demonym}-led Coalition`;
		return {
			name,
			shortName: `${leaderShort} Coalition`,
			isPlural: false,
			possessive: `${name}'s`,
			verbS: "s",
			pronounPossessive: "its",
		};
	}
	const name = `${leaderName} and its allies`;
	return {
		name,
		shortName: `${leaderShort} Coalition`,
		isPlural: true,
		possessive: `${name}'`,
		verbS: "",
		pronounPossessive: "their",
	};
}

export function conjugateSideVerb(descriptor, singularVerb, pluralVerb) {
	if (descriptor?.isPlural) {
		return pluralVerb ?? singularVerb;
	}
	return singularVerb;
}
