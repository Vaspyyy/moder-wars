// Dependencies are supplied by the application; this module does not import it.
import { el } from "./dom.js";

/**
 * Children of the country inspector's buff button: arrows around the visible
 * buff label, plus the invisible buff when one is set. The spaces stand in for
 * the whitespace the old template had between the inline spans.
 * @param {string} label
 * @param {string | null} [hiddenLabel]
 */
export function buffButtonContent(label, hiddenLabel = null) {
	const children = [
		el("span", {
			className: "buff-arrow buff-arrow--prev",
			text: "◀",
			dataset: { dir: "-1" },
		}),
		" ",
		el("span", { className: "buff-label", text: `BUFF: ${label}` }),
		" ",
		el("span", {
			className: "buff-arrow buff-arrow--next",
			text: "▶",
			dataset: { dir: "1" },
		}),
	];
	if (hiddenLabel) {
		children.push(
			el("div", {
				className: "inspect-hidden-buff",
				text: `HIDDEN MODIFIER: ${hiddenLabel}`,
			}),
		);
	}
	return children;
}

export function createInspectors(runtime) {
	function openInspector(id) {
		runtime.editingCountryId = id;
		const meta = runtime.countryMetadata[id - 1];
		if (!meta) return;

		const isWar = runtime.gameState === "SIMULATING";
		const _isNeutral = !runtime.sides.flat().some((c) => c.id === id);

		// Toggle editor-only fields, but keep the Combat Buff section visible even in war
		const buffSection = document.getElementById("buff-editor-section");
		/** @type {NodeListOf<HTMLElement>} */ (
			document.querySelectorAll("#country-inspector .editor-only")
		).forEach((el) => {
			if (el === buffSection) return; // handle buff separately
			el.style.display = isWar ? "none" : "block";
		});
		if (buffSection) {
			buffSection.style.display = "block";
		}

		const vassalStatusDisplay = document.getElementById(
			"vassal-status-display",
		);
		if (vassalStatusDisplay) {
			if (meta.overlordId) {
				vassalStatusDisplay.style.display = "block";
				const oMeta = runtime.countryMetadata[meta.overlordId - 1];
				document.getElementById("overlord-name-disp").innerText = oMeta
					? oMeta.name
					: "Unknown";
			} else {
				vassalStatusDisplay.style.display = "none";
			}
		}

		const recruitmentDiv = document.getElementById("mid-war-recruitment");
		const vassalizeBtn = document.getElementById("vassalize-btn");
		const exitConflictBtn = document.getElementById("exit-conflict-btn");
		if (recruitmentDiv) {
			if (isWar) {
				const currentSideIdx = runtime.sides.findIndex((s) =>
					s.some((c) => c.id === id),
				);
				recruitmentDiv.style.display = "block";

				if (exitConflictBtn) {
					if (currentSideIdx !== -1) {
						exitConflictBtn.style.display = "block";
						exitConflictBtn.onclick = () => {
							const country = runtime.sides[currentSideIdx].find(
								(c) => c.id === id,
							);
							if (country) {
								runtime.unilateralExitConflict(country, currentSideIdx);
								runtime.countryInspector.style.display = "none";
							}
						};
					} else {
						exitConflictBtn.style.display = "none";
					}
				}
				const btnContainer = document.getElementById("recruit-sides-btns");
				btnContainer.replaceChildren();

				runtime.sides.forEach((_side, idx) => {
					const isCurrentSide = currentSideIdx === idx;
					const btn = document.createElement("button");
					btn.className = "mini-btn";
					const sideLabel = String.fromCharCode(65 + idx);
					btn.innerText = isCurrentSide
						? `ON SIDE ${sideLabel}`
						: `JOIN SIDE ${sideLabel}`;
					btn.style.background = runtime.sideColors[idx].replace(
						runtime.rgbaRe,
						"1)",
					);
					btn.style.padding = "8px 12px";
					btn.style.fontSize = "10px";
					btn.style.fontWeight = "900";
					btn.style.opacity = isCurrentSide ? "0.4" : "1";
					btn.disabled = isCurrentSide;

					if (!isCurrentSide) {
						btn.onclick = () => {
							runtime.recruitNeutralMidWar(id, idx);
							runtime.countryInspector.style.display = "none";
						};
					}
					btnContainer.appendChild(btn);
				});

				// "Join New Side" — neutral country declares war on ALL sides as a new independent faction
				if (
					currentSideIdx === -1 &&
					_isNeutral &&
					runtime.sides.length < runtime.MAX_SIDES
				) {
					const newSideBtn = document.createElement("button");
					newSideBtn.className = "mini-btn";
					newSideBtn.innerText = "JOIN NEW SIDE";
					newSideBtn.style.background = "#ff4500";
					newSideBtn.style.padding = "8px 12px";
					newSideBtn.style.fontSize = "10px";
					newSideBtn.style.fontWeight = "900";
					newSideBtn.style.width = "100%";
					newSideBtn.style.marginTop = "4px";
					newSideBtn.title =
						"Declare war on ALL existing sides as an independent faction";
					newSideBtn.onclick = () => {
						runtime.recruitNewSideMidWar(id);
						runtime.countryInspector.style.display = "none";
					};
					btnContainer.appendChild(newSideBtn);
				}

				// Vassalization Logic: Check if target can be vassalized
				// Requires enough territory taken by a side
				vassalizeBtn.style.display = "none";
				const stats = runtime.latestCountryStats.get(id);
				if (stats) {
					const initial = meta.initialCells || stats.controlled + 100; // fallback if war just started
					const controlPct = stats.controlled / initial;

					// If more than 50% territory taken, show vassalize button for the leading side
					if (controlPct < 0.5) {
						vassalizeBtn.style.display = "block";
						vassalizeBtn.onclick = () =>
							runtime.editSimulation(() => {
								// Find the side that occupies the most of this country
								let bestSideIdx = 0;

								const sideOccs = new Array(runtime.sides.length).fill(0);

								// Sample grid to find dominant occupier
								for (let i = 0; i < runtime.worldControlMap.length; i += 50) {
									if (
										runtime.worldControlMap[i] === id &&
										runtime.landMask[i] === 2
									) {
										const occId = runtime.primaryOccupierMap[i];
										const sIdx = runtime.sides.findIndex((s) =>
											s.some((c) => c.id === occId),
										);
										if (sIdx !== -1) sideOccs[sIdx]++;
									}
								}
								bestSideIdx = sideOccs.indexOf(Math.max(...sideOccs));
								const overlord = runtime.sides[bestSideIdx]?.[0];
								const liveMeta = runtime.countryMetadata[id - 1];
								if (overlord && liveMeta) {
									liveMeta.overlordId = overlord.id;
									runtime.recruitNeutralMidWar(id, bestSideIdx);
									runtime.countryInspector.style.display = "none";
								}
							});
					}
				}
			} else {
				recruitmentDiv.style.display = "none";
			}
		}

		// Render current allies
		if (runtime.allyList) {
			const allies = Array.isArray(meta.allies) ? meta.allies : [];
			if (!allies.length) {
				runtime.allyList.replaceChildren(
					el("span", { className: "ally-list-span", text: "No allies set." }),
				);
			} else {
				const items = allies
					.map((aid) => runtime.countryMetadata[aid - 1])
					.filter(Boolean)
					.map((m) =>
						el("div", { className: "ally-list-item", text: `• ${m.name}` }),
					);
				runtime.allyList.replaceChildren(...items);
			}
		}

		const releasables = runtime.countryMetadata.filter(
			(m) => m && m.releasableBy === id,
		);
		const releaseContainer = document.getElementById(
			"inspector-release-container",
		);
		const releaseBtn = document.getElementById("inspect-release-btn");
		if (releaseContainer && releaseBtn) {
			if (releasables.length > 0) {
				releaseContainer.style.display = "block";
				releaseBtn.onclick = () => {
					const currentSideIdx = runtime.sides.findIndex((s) =>
						s.some((c) => c.id === id),
					);
					runtime.openReleaseModal(id, currentSideIdx);
				};
			} else {
				releaseContainer.style.display = "none";
			}
		}

		const inspectorDisplayName = runtime.getTranslation(
			meta.name || meta.feature?.properties?.NAME || "Unnamed Land",
			runtime.getCookie("mw_lang") || "en",
			"NATIONS",
		);
		runtime.inspectNameInput.value = inspectorDisplayName;
		runtime.inspectNameInput.disabled = isWar;
		runtime.inspectColorSwatch.style.backgroundColor = meta.color;

		// Initialize Buff button state for this country (visible + hidden)
		if (runtime.inspectBuffBtn) {
			const currentBuff = meta.buffState || "none";
			const currentHidden = meta.hiddenBuffState || "none";
			const bMeta =
				runtime.BUFF_METADATA[currentBuff] || runtime.BUFF_METADATA.none;
			const hMeta =
				runtime.BUFF_METADATA[currentHidden] || runtime.BUFF_METADATA.none;
			runtime.inspectBuffBtn.replaceChildren(
				...buffButtonContent(
					bMeta.label,
					currentHidden !== "none" ? hMeta.label : null,
				),
			);
			runtime.inspectBuffBtn.style.background = bMeta.color;
			runtime.inspectBuffBtn.style.color = bMeta.textColor;
		}

		// Reset file input and update flag preview
		runtime.inspectFlagInput.value = "";
		if (meta.flagUrl) {
			runtime.inspectFlagPreview.src = meta.flagUrl;
			runtime.inspectFlagPreview.style.display = "block";
		} else {
			runtime.inspectFlagPreview.style.display = "none";
		}

		// Convert current color to Hex for the picker
		const rgba = meta.rgba;
		const toHex = (n) => n.toString(16).padStart(2, "0");
		const hex = `#${toHex(rgba[0])}${toHex(rgba[1])}${toHex(rgba[2])}`;
		runtime.inspectColorPicker.value = hex;

		const liveStatusBox = document.getElementById("inspector-live-status");
		const liveMetaEl = document.getElementById("inspector-live-meta");
		const liveSparkBtn = document.getElementById("inspect-spark-war-btn");
		if (liveStatusBox && liveMetaEl && liveSparkBtn) {
			const showLive =
				runtime.gameMode === "CONQUEST" &&
				!runtime.godModeActive &&
				typeof runtime.liveWorld?.getCountryLiveInfo === "function" &&
				(runtime.gameState === "LIVE_PEACE" ||
					runtime.gameState === "SIMULATING");
			if (showLive) {
				const info = runtime.liveWorld.getCountryLiveInfo(id);
				const lines = [];
				if (info?.war) {
					lines.push(`At war: ${info.war.name}`);
				} else if (info?.crisis) {
					const other =
						info.crisis.aggressorId === id
							? info.crisis.targetName
							: info.crisis.aggressorName;
					lines.push(
						`Border crisis vs ${other} (${Math.round(info.crisis.progress)}%)`,
					);
				} else {
					lines.push("Status: At peace");
				}
				if (info?.standingPersonnel > 0 && !info?.war) {
					const k =
						info.standingPersonnel >= 1_000_000
							? `${(info.standingPersonnel / 1_000_000).toFixed(2)}M`
							: `${Math.round(info.standingPersonnel / 1_000)}K`;
					lines.push(`Mobilizable force: ~${k}`);
				}
				if (info?.truces?.length) {
					const top = info.truces
						.slice(0, 2)
						.map((t) => `${t.otherName} (${t.daysLeft}d)`)
						.join(", ");
					lines.push(`Truces: ${top}`);
				} else if (info?.recoveringDays > 0) {
					lines.push(`Post-war recovery: ${info.recoveringDays}d`);
				}
				liveMetaEl.textContent = lines.join(" · ");
				const canSpark =
					!info?.war &&
					(runtime.liveWorld.getFreeSideSlots?.().length || 0) >= 2;
				liveSparkBtn.style.display = canSpark ? "block" : "none";
				liveSparkBtn.onclick = () => {
					runtime.countryInspector.style.display = "none";
					runtime.openSparkWarDrawer?.({ preselectCountryId: id });
				};
				liveStatusBox.style.display = "flex";
			} else {
				liveStatusBox.style.display = "none";
			}
		}

		runtime.countryInspector.style.display = "block";
		runtime.influenceLayer.render();
	}

	function refreshCityOwnerSelect(selectedOwnerId) {
		if (!runtime.cityOwnerSelect) return;
		runtime.cityOwnerSelect.replaceChildren(
			el("option", { attrs: { value: "" }, text: "(None)" }),
		);
		runtime.countryMetadata.forEach((m) => {
			if (!m) return;
			const opt = document.createElement("option");
			opt.value = m.id;
			opt.textContent = m.name;
			if (selectedOwnerId && selectedOwnerId === m.id) opt.selected = true;
			runtime.cityOwnerSelect.appendChild(opt);
		});
	}

	function openCityInspector(cityId) {
		const city = runtime.cities.find((c) => c.id === cityId);
		if (!city) return;
		runtime.editingCityId = cityId;
		runtime.cityInspector.style.display = "block";
		runtime.cityNameInput.value = city.name || "";
		refreshCityOwnerSelect(city.ownerId || city.sovereignId || null);
		runtime.cityCapitalCheckbox.checked = !!city.isCapital;
	}
	return { openInspector, refreshCityOwnerSelect, openCityInspector };
}
