import { getCookie, setCookie } from "./preferences.js";

/**
 * @typedef {{
 *   id: string,
 *   legacyId?: string,
 *   key: string,
 *   legacyKey?: string,
 *   fallback: string | boolean,
 *   inverted?: boolean,
 * }} SettingDefinition
 */

/** @type {readonly SettingDefinition[]} */
export const SETTING_DEFINITIONS = Object.freeze([
	{ id: "map-res-select", key: "mw_map_res", fallback: "50m" },
	{ id: "grid-res-select", key: "mw_grid_res", fallback: "0.1" },
	{
		id: "show-mountains-checkbox",
		legacyId: "disable-mountains-checkbox",
		key: "mw_show_mountains",
		legacyKey: "mw_disable_mountains",
		fallback: true,
		inverted: true,
	},
	{
		id: "show-units-visually-checkbox",
		legacyId: "disable-units-visually-checkbox",
		key: "mw_show_units_visually",
		legacyKey: "mw_disable_units_visually",
		fallback: true,
		inverted: true,
	},
	{
		id: "show-curved-labels-checkbox",
		legacyId: "hide-curved-labels-checkbox",
		key: "mw_show_curved_labels",
		legacyKey: "mw_hide_curved_labels",
		fallback: true,
		inverted: true,
	},
	{
		id: "show-country-gradient-checkbox",
		legacyId: "disable-country-gradient-checkbox",
		key: "mw_show_country_gradient",
		legacyKey: "mw_disable_country_gradient",
		fallback: true,
		inverted: true,
	},
	{
		id: "enable-invisible-buffs-checkbox",
		legacyId: "disable-invisible-buffs-checkbox",
		key: "mw_enable_invis_buffs",
		legacyKey: "mw_disable_invis_buffs",
		fallback: true,
		inverted: true,
	},
	{
		id: "enable-world-reactions-checkbox",
		legacyId: "disable-world-reactions-checkbox",
		key: "mw_enable_world_reactions",
		legacyKey: "mw_disable_world_reactions",
		fallback: true,
		inverted: true,
	},
	{
		id: "enable-bombs-checkbox",
		legacyId: "disable-bombs-checkbox",
		key: "mw_enable_bombs",
		legacyKey: "mw_disable_bombs",
		fallback: true,
		inverted: true,
	},
	{
		id: "enable-puppets-checkbox",
		legacyId: "disable-puppets-checkbox",
		key: "mw_enable_puppets",
		legacyKey: "mw_disable_puppets",
		fallback: false,
		inverted: true,
	},
	{ id: "pause-on-news-checkbox", key: "mw_pause_on_news", fallback: false },
	{
		id: "live-world-pace-select",
		key: "mw_live_world_pace",
		fallback: "balanced",
	},
	{
		id: "peace-style-select",
		key: "mw_peace_style",
		fallback: "balanced",
	},
	{
		id: "disable-auto-fullscreen-checkbox",
		key: "mw_disable_fullscreen",
		fallback: false,
	},
	{
		id: "use-system-font-checkbox",
		key: "mw_use_system_font",
		fallback: false,
	},
	{ id: "save-skip-checkbox", key: "mw_skip_settings", fallback: false },
]);

/** DOM controls share one codec for persistence, restoration and presets. */
export function createSettingsController(onChange, root = document) {
	const entries = SETTING_DEFINITIONS.map((def) => {
		const posEl = root.getElementById(def.id);
		const legEl =
			!posEl && def.legacyId ? root.getElementById(def.legacyId) : null;
		const usingLegacy = Boolean(!posEl && legEl);
		return {
			...def,
			activeId: usingLegacy ? def.legacyId : def.id,
			usingLegacy,
			element: posEl || legEl || null,
		};
	});

	function read(entry) {
		return typeof entry.fallback === "boolean"
			? Boolean(entry.element?.checked)
			: entry.element?.value || entry.fallback;
	}

	function persist(entry, value) {
		if (typeof entry.fallback !== "boolean") {
			setCookie(entry.key, String(value));
			return;
		}
		if (entry.usingLegacy && entry.legacyKey) {
			setCookie(entry.legacyKey, String(value));
			setCookie(entry.key, String(entry.inverted ? !value : value));
		} else {
			setCookie(entry.key, String(value));
			if (entry.legacyKey) {
				setCookie(entry.legacyKey, String(entry.inverted ? !value : value));
			}
		}
	}

	function apply(entry, value, notify = true) {
		if (entry.element) {
			if (typeof entry.fallback === "boolean") entry.element.checked = value;
			else entry.element.value = value;
		}
		if (notify) onChange(entry.activeId, value);
	}

	function resolveStoredValue(entry) {
		if (typeof entry.fallback !== "boolean") {
			return getCookie(entry.key) || entry.fallback;
		}
		if (entry.usingLegacy && entry.legacyKey) {
			const legacySaved = getCookie(entry.legacyKey);
			if (legacySaved === "true" || legacySaved === "false") {
				return legacySaved === "true";
			}
			const saved = getCookie(entry.key);
			if (saved === "true" || saved === "false") {
				return entry.inverted ? saved !== "true" : saved === "true";
			}
			return entry.inverted ? !entry.fallback : entry.fallback;
		}
		const saved = getCookie(entry.key);
		if (saved === "true" || saved === "false") {
			return saved === "true";
		}
		if (entry.legacyKey) {
			const legacySaved = getCookie(entry.legacyKey);
			if (legacySaved === "true" || legacySaved === "false") {
				const migrated = entry.inverted
					? legacySaved !== "true"
					: legacySaved === "true";
				setCookie(entry.key, String(migrated));
				return migrated;
			}
		}
		return entry.fallback;
	}

	return {
		wire() {
			for (const entry of entries) {
				entry.element?.addEventListener("change", () => {
					const value = read(entry);
					persist(entry, value);
					onChange(entry.activeId, value);
				});
			}
		},
		save() {
			for (const entry of entries) {
				if (entry.element) persist(entry, read(entry));
			}
		},
		restore() {
			for (const entry of entries) {
				apply(entry, resolveStoredValue(entry));
			}
		},
		apply(values) {
			for (const entry of entries) {
				if (Object.hasOwn(values, entry.id)) {
					const raw = values[entry.id];
					const val =
						entry.usingLegacy &&
						entry.inverted &&
						typeof entry.fallback === "boolean"
							? !raw
							: raw;
					apply(entry, val);
				} else if (entry.legacyId && Object.hasOwn(values, entry.legacyId)) {
					const raw = values[entry.legacyId];
					const val =
						!entry.usingLegacy &&
						entry.inverted &&
						typeof entry.fallback === "boolean"
							? !raw
							: raw;
					apply(entry, val);
				}
			}
		},
	};
}
