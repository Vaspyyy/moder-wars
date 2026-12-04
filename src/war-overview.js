/** Minimal live HUD; no history, recording, or storage. */
export function initWarOverview(documentRef = document) {
	const button = documentRef.getElementById("war-desk-toggle-btn");
	const body = documentRef.getElementById("war-desk-body");
	if (!button || !body) return;
	button.addEventListener("click", () => {
		body.hidden = !body.hidden;
		documentRef
			.getElementById("war-desk")
			?.classList.toggle("collapsed", body.hidden);
		button.title = body.hidden
			? "Expand War Overview"
			: "Collapse War Overview";
		button.setAttribute("aria-label", button.title);
		button.textContent = body.hidden ? "+" : "−";
		button.setAttribute("aria-expanded", String(!body.hidden));
	});
}

export function renderWarOverview(rows, documentRef = document) {
	const target = documentRef.getElementById("war-desk-overview-metrics");
	if (!target) return;
	const create = (tag, className, text) => {
		const element = documentRef.createElement(tag);
		element.className = className;
		if (text !== undefined) element.textContent = text;
		return element;
	};
	const fragment = documentRef.createDocumentFragment();
	for (const row of rows) {
		const card = create(
			"div",
			`war-desk-metric war-desk-metric--paired${row.kind === "country" ? " war-desk-metric--country" : ""}`,
		);
		if (row.color)
			card.style.setProperty(
				"--war-accent",
				row.color.replace(/[\d.]+\)$/, "1)"),
			);
		card.append(create("span", "", row.label));
		const values = create("div", "war-desk-metric-values");
		for (const [label, number] of [
			[row.primaryLabel || "Manpower", row.value],
			["Casualties", row.secondaryValue],
		]) {
			const value = create("span", "war-desk-metric-value");
			value.append(
				create("small", "", label),
				create(
					"strong",
					"",
					Math.max(0, Math.round(number || 0)).toLocaleString(),
				),
			);
			values.append(value);
		}
		card.append(values, create("small", "", row.detail));
		if (row.economy) {
			card.append(renderEconomy(row.economy, create));
		}
		fragment.append(card);
	}
	target.replaceChildren(fragment);
}

function econTone(value, warn, danger) {
	if (value < danger) return " is-danger";
	if (value < warn) return " is-warn";
	return "";
}

/** Doctrine badge + Industry / Fuel / War Support gauges for one War Overview card. */
function renderEconomy(economy, create) {
	const block = create("div", "war-desk-econ");
	if (economy.doctrine) {
		block.append(create("em", "war-desk-doctrine", economy.doctrine));
	}
	const gauges = [
		["Industry", economy.industry, 60, 30],
		["Fuel", economy.fuel, 35, 15],
		["War support", economy.warSupport, 50, 25],
	];
	for (const [label, raw, warn, danger] of gauges) {
		if (!Number.isFinite(raw)) continue;
		const value = Math.max(0, Math.round(raw));
		const gauge = create(
			"div",
			`war-desk-gauge${econTone(value, warn, danger)}`,
		);
		const track = create("i", "war-desk-gauge-track");
		const fill = create("b", "war-desk-gauge-fill");
		fill.style.width = `${Math.min(100, value)}%`;
		track.append(fill);
		gauge.append(
			create("small", "", label),
			track,
			create("strong", "", `${value}%`),
		);
		block.append(gauge);
	}
	return block;
}
