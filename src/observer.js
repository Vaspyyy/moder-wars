import { findFlashpoint } from "./bookmarks.js";
import { el } from "./dom.js";
import { getSideDescriptor } from "./format.js";

export function observerForces(war, forces, sides, metadata) {
	const total = forces.reduce((sum, n) => sum + n, 0);
	return war.sideIndices.map((side, i) => {
		const countries = sides[side] || [];
		const label = countries.length
			? getSideDescriptor(countries, {
					flashpointId: war.flashpointId,
					sideIndex: i,
				}).shortName
			: "Side " + String.fromCharCode(65 + i);
		return {
			label,
			flag: metadata[countries[0]?.id - 1]?.flagUrl,
			count: forces[i],
			share: total ? forces[i] / total : 0,
		};
	});
}

// Keep the two actions mounted while the simulation publishes new counts.
export function renderFollowing(
	panel,
	war,
	metrics,
	sides,
	metadata,
	colors,
	formatForce,
) {
	const bookmark = findFlashpoint(war.flashpointId);
	panel.querySelector("h2").textContent =
		bookmark?.title.replace(/ \d{4}$/, "") || war.name;
	panel.querySelector("time").textContent = "Day " + metrics.elapsedDays;
	const rows = observerForces(war, metrics.forces, sides, metadata);
	const bar = panel.querySelector(".force-balance");
	const list = panel.querySelector(".force-list");
	bar.replaceChildren();
	list.replaceChildren();
	for (const [i, row] of rows.entries()) {
		const color =
			colors[war.sideIndices[i]]?.replace(/,[^,]*\)$/, ",1)") || "#ccc";
		bar.append(
			el("span", {
				style: { width: row.share * 100 + "%", background: color },
			}),
		);
		list.append(
			el(
				"div",
				{},
				row.flag && el("img", { props: { src: row.flag, alt: "" } }),
				el("span", { text: row.label }),
				el("strong", { text: formatForce(row.count) }),
			),
		);
	}
}
