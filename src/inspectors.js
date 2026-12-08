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
	function formatSideShortName(idx) {
		const raw =
			typeof runtime.getSideDisplayName === "function"
				? runtime.getSideDisplayName(idx)
				: "";
		if (raw && !/^Side\s+[A-H]$/i.test(raw)) return raw;
		const list = runtime.sides?.[idx] || [];
		if (list.length === 1)
			return list[0].name || `Side ${String.fromCharCode(65 + idx)}`;
		if (list.length > 1) return `${list[0].name} +${list.length - 1}`;
		return `Side ${String.fromCharCode(65 + idx)}`;
	}

	function resolveSideAccent(idx) {
		const raw = runtime.sideColors?.[idx];
		if (!raw) return "#c4a666";
		return runtime.rgbaRe ? raw.replace(runtime.rgbaRe, "1)") : raw;
	}

	function openInspector(id) {
		runtime.editingCountryId = id;
		const meta = runtime.countryMetadata[id - 1];
		if (!meta) return;

		const isWar = runtime.gameState === "SIMULATING";
		const isEditor =
			runtime.gameMode === "EDITOR" ||
			runtime.gameMode === "EDITOR_TEST" ||
			Boolean(runtime.godModeActive);
		const _isNeutral = !runtime.sides.flat().some((c) => c.id === id);

		// Toggle editor-only fields, keeping the collapsible drawers available in all modes
		const buffSection = document.getElementById("buff-editor-section");
		/** @type {NodeListOf<HTMLElement>} */ (
			document.querySelectorAll("#country-inspector .editor-only")
		).forEach((node) => {
			if (node === buffSection) return;
			node.style.display = isEditor && !isWar ? "block" : "none";
		});
		if (buffSection) {
			buffSection.style.display = "flex";
		}

		// Keep secondary diplomacy/sandbox drawers collapsed in spectator play for clarity
		const diplomacyDrawer = /** @type {HTMLDetailsElement | null} */ (
			document.getElementById("inspector-diplomacy-drawer")
		);
		const sandboxDrawer = /** @type {HTMLDetailsElement | null} */ (
			document.getElementById("inspector-sandbox-drawer")
		);
		if (diplomacyDrawer) diplomacyDrawer.open = isEditor;
		if (sandboxDrawer) sandboxDrawer.open = isEditor;

		const effectiveOverlordId =
			(runtime.puppetOverlords instanceof Map
				? runtime.puppetOverlords.get(id)
				: 0) ||
			meta.overlordId ||
			0;
		const vassalStatusDisplay = document.getElementById(
			"vassal-status-display",
		);
		const overlordBtn = document.getElementById("overlord-name-disp");
		if (vassalStatusDisplay && overlordBtn) {
			if (effectiveOverlordId > 0 && effectiveOverlordId !== id) {
				vassalStatusDisplay.style.display = "flex";
				const oMeta = runtime.countryMetadata[effectiveOverlordId - 1];
				overlordBtn.textContent = oMeta ? oMeta.name : "Unknown";
				overlordBtn.onclick = () => openInspector(effectiveOverlordId);
			} else {
				vassalStatusDisplay.style.display = "none";
				overlordBtn.onclick = null;
			}
		}

		const clearOverlordBtn = document.getElementById("clear-overlord-btn");
		if (clearOverlordBtn) {
			clearOverlordBtn.style.display =
				effectiveOverlordId > 0 && effectiveOverlordId !== id
					? "inline-flex"
					: "none";
		}

		const directSubjects = (runtime.countryMetadata || []).filter((m) => {
			if (!m || m.id === id) return false;
			const ov =
				(runtime.puppetOverlords instanceof Map
					? runtime.puppetOverlords.get(m.id)
					: 0) ||
				m.overlordId ||
				0;
			return ov === id;
		});
		const subjectsDisplay = document.getElementById(
			"inspector-subjects-display",
		);
		const subjectsListEl = document.getElementById("inspector-subjects-list");
		if (subjectsDisplay && subjectsListEl) {
			if (directSubjects.length > 0) {
				const lead = directSubjects
					.slice(0, 3)
					.map((m) => m.name)
					.join(", ");
				const extra =
					directSubjects.length > 3 ? ` +${directSubjects.length - 3}` : "";
				subjectsListEl.textContent = `${lead}${extra}`;
				subjectsDisplay.style.display = "flex";
			} else {
				subjectsDisplay.style.display = "none";
			}
		}

		const recruitmentDiv = document.getElementById("mid-war-recruitment");
		const recruitmentTitle = document.getElementById(
			"mid-war-recruitment-title",
		);
		const vassalizeBtn = document.getElementById("vassalize-btn");
		const exitConflictBtn = document.getElementById("exit-conflict-btn");
		if (recruitmentDiv) {
			const populatedSides = runtime.sides
				.map((s, idx) => ({ idx, count: s?.length || 0 }))
				.filter((s) => s.count > 0);
			if (isWar && populatedSides.length > 0) {
				const currentSideIdx = runtime.sides.findIndex((s) =>
					s.some((c) => c.id === id),
				);
				recruitmentDiv.style.display = "block";
				if (recruitmentTitle) {
					recruitmentTitle.textContent =
						currentSideIdx !== -1 ? "Switch Side or Exit" : "Join Active War";
				}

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

				const buildSideJoinButton = (idx) => {
					const isCurrentSide = currentSideIdx === idx;
					const sideName = formatSideShortName(idx);
					const accent = resolveSideAccent(idx);
					const btn = document.createElement("button");
					btn.type = "button";
					btn.className = `inspector-join-btn${isCurrentSide ? " is-current" : ""}`;
					btn.style.borderLeftColor = accent;
					btn.disabled = isCurrentSide;
					btn.title = isCurrentSide
						? `Currently fighting with ${sideName}`
						: `Join ${sideName} (Side ${String.fromCharCode(65 + idx)})`;
					const dot = el("span", { className: "inspector-side-dot" });
					dot.style.background = accent;
					const label = el("span", {
						className: "inspector-join-label",
						text: isCurrentSide ? sideName : `Join ${sideName}`,
					});
					btn.append(dot, label);
					if (isCurrentSide) {
						btn.append(
							el("span", { className: "inspector-current-tag", text: "IN" }),
						);
					} else {
						btn.onclick = () => {
							runtime.recruitNeutralMidWar(id, idx);
							runtime.countryInspector.style.display = "none";
						};
					}
					return btn;
				};

				const activeWars =
					typeof runtime.liveWorld?.getActiveWars === "function"
						? runtime.liveWorld.getActiveWars()
						: [];
				const groupedSideSet = new Set();
				for (const w of activeWars) {
					const validSides = (w.sideIndices || []).filter(
						(s) => (runtime.sides?.[s]?.length || 0) > 0,
					);
					if (validSides.length === 0) continue;
					const group = el("div", { className: "inspector-war-group" });
					group.append(
						el("div", {
							className: "inspector-war-group-title",
							text: w.name || validSides.map(formatSideShortName).join(" vs "),
						}),
					);
					const row = el("div", { className: "inspector-war-group-row" });
					for (const sIdx of validSides) {
						groupedSideSet.add(sIdx);
						row.append(buildSideJoinButton(sIdx));
					}
					group.append(row);
					btnContainer.append(group);
				}

				const ungrouped = populatedSides.filter(
					(s) => !groupedSideSet.has(s.idx),
				);
				if (ungrouped.length > 0) {
					const group = el("div", { className: "inspector-war-group" });
					if (groupedSideSet.size > 0) {
						group.append(
							el("div", {
								className: "inspector-war-group-title",
								text: "Other Factions",
							}),
						);
					}
					const row = el("div", { className: "inspector-war-group-row" });
					for (const s of ungrouped) {
						row.append(buildSideJoinButton(s.idx));
					}
					group.append(row);
					btnContainer.append(group);
				}

				// Keep "Independent Side (War on All)" subtle & only offered in Sandbox/Editor
				// or classic non-live-world wars so spectator play stays clean and intentional.
				if (
					currentSideIdx === -1 &&
					_isNeutral &&
					runtime.sides.length < runtime.MAX_SIDES &&
					(isEditor || activeWars.length === 0)
				) {
					const newSideBtn = document.createElement("button");
					newSideBtn.type = "button";
					newSideBtn.className = "mini-btn inspector-new-side-btn";
					newSideBtn.textContent = "Join as Independent Faction";
					newSideBtn.title =
						"Declare war on all existing sides as a new independent faction";
					newSideBtn.onclick = () => {
						runtime.recruitNewSideMidWar(id);
						runtime.countryInspector.style.display = "none";
					};
					btnContainer.append(newSideBtn);
				}

				// Vassalization Logic: available when >50% of territory is occupied
				vassalizeBtn.style.display = "none";
				const stats = runtime.latestCountryStats.get(id);
				if (stats) {
					const initial = meta.initialCells || stats.controlled + 100;
					const controlPct = stats.controlled / initial;

					if (controlPct < 0.5) {
						vassalizeBtn.style.display = "block";
						vassalizeBtn.onclick = () =>
							runtime.editSimulation(() => {
								let bestSideIdx = 0;
								const sideOccs = new Array(runtime.sides.length).fill(0);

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
									if (runtime.puppetOverlords instanceof Map) {
										runtime.puppetOverlords.set(id, overlord.id);
									}
									runtime.markAllianceCacheDirty?.();
									runtime.influenceLayer?.setDiplomacyOverlay?.(
										runtime.puppetOverlords,
									);
									runtime.influenceLayer?._glRenderer?.setDiplomacyOverlay?.(
										runtime.puppetOverlords,
									);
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
		const allies = Array.isArray(meta.allies) ? meta.allies : [];
		if (runtime.allyList) {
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

		const dipHint = document.getElementById("inspector-diplomacy-hint");
		if (dipHint) {
			const parts = [];
			if (directSubjects.length > 0)
				parts.push(`${directSubjects.length} subj`);
			if (allies.length > 0) parts.push(`${allies.length} ally`);
			dipHint.textContent = parts.join(" · ");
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
		runtime.inspectNameInput.disabled = !isEditor || isWar;
		runtime.inspectColorSwatch.style.backgroundColor = meta.color;

		// Initialize Buff button state for this country (visible + hidden)
		const currentBuff = meta.buffState || "none";
		const currentHidden = meta.hiddenBuffState || "none";
		const bMeta =
			runtime.BUFF_METADATA[currentBuff] || runtime.BUFF_METADATA.none;
		const hMeta =
			runtime.BUFF_METADATA[currentHidden] || runtime.BUFF_METADATA.none;
		if (runtime.inspectBuffBtn) {
			runtime.inspectBuffBtn.replaceChildren(
				...buffButtonContent(
					bMeta.label,
					currentHidden !== "none" ? hMeta.label : null,
				),
			);
			runtime.inspectBuffBtn.style.background = bMeta.color;
			runtime.inspectBuffBtn.style.color = bMeta.textColor;
		}
		const sandboxHint = document.getElementById("inspector-sandbox-hint");
		if (sandboxHint) {
			sandboxHint.textContent = currentBuff !== "none" ? bMeta.label : "";
		}

		// Reset file input and update both header & editor flag previews
		runtime.inspectFlagInput.value = "";
		const headerFlag = /** @type {HTMLImageElement | null} */ (
			document.getElementById("inspect-header-flag")
		);
		if (meta.flagUrl) {
			runtime.inspectFlagPreview.src = meta.flagUrl;
			runtime.inspectFlagPreview.style.display = "block";
			if (headerFlag) {
				headerFlag.src = meta.flagUrl;
				headerFlag.style.display = "block";
			}
		} else {
			runtime.inspectFlagPreview.style.display = "none";
			if (headerFlag) headerFlag.style.display = "none";
		}

		// Convert current color to Hex for the picker
		const rgba = meta.rgba;
		const toHex = (n) => n.toString(16).padStart(2, "0");
		const hex = `#${toHex(rgba[0])}${toHex(rgba[1])}${toHex(rgba[2])}`;
		runtime.inspectColorPicker.value = hex;

		const liveInfo =
			typeof runtime.liveWorld?.getCountryLiveInfo === "function"
				? runtime.liveWorld.getCountryLiveInfo(id)
				: null;

		const coreDisplay = document.getElementById("inspector-core-display");
		const coreText = document.getElementById("inspector-core-text");
		if (coreDisplay && coreText) {
			if (
				liveInfo?.unintegratedPct > 0 &&
				Array.isArray(liveInfo.unintegratedGroups) &&
				liveInfo.unintegratedGroups.length > 0
			) {
				const top = liveInfo.unintegratedGroups[0];
				const extra =
					liveInfo.unintegratedGroups.length > 1
						? ` +${liveInfo.unintegratedGroups.length - 1}`
						: "";
				coreText.textContent = `${liveInfo.unintegratedPct}% · ${top.origName} (${top.progressPct}%)${extra}`;
				coreDisplay.title = liveInfo.unintegratedGroups
					.slice(0, 4)
					.map((g) => {
						const yrs = (g.daysRemaining / 365).toFixed(1);
						return `${g.origName}: ${g.progressPct}% integrated (~${yrs}y left)`;
					})
					.join("\n");
				coreDisplay.style.display = "flex";
			} else {
				coreDisplay.style.display = "none";
				coreDisplay.title = "";
			}
		}

		const claimsDisplay = document.getElementById("inspector-claims-display");
		const claimsLabel = document.getElementById("inspector-claims-label");
		const claimsText = document.getElementById("inspector-claims-text");
		if (claimsDisplay && claimsLabel && claimsText) {
			if (Array.isArray(liveInfo?.claims) && liveInfo.claims.length > 0) {
				claimsLabel.textContent = "Claims";
				const lead = liveInfo.claims
					.slice(0, 2)
					.map((c) => c.targetName)
					.join(", ");
				const extra =
					liveInfo.claims.length > 2 ? ` +${liveInfo.claims.length - 2}` : "";
				claimsText.textContent = `${lead}${extra}`;
				claimsDisplay.title = liveInfo.claims
					.slice(0, 5)
					.map((c) => `${c.targetName} — ${c.label}`)
					.join("\n");
				claimsDisplay.style.display = "flex";
			} else if (
				Array.isArray(liveInfo?.claimedBy) &&
				liveInfo.claimedBy.length > 0
			) {
				claimsLabel.textContent = "Claimed by";
				const lead = liveInfo.claimedBy
					.slice(0, 2)
					.map((c) => c.claimantName)
					.join(", ");
				const extra =
					liveInfo.claimedBy.length > 2
						? ` +${liveInfo.claimedBy.length - 2}`
						: "";
				claimsText.textContent = `${lead}${extra}`;
				claimsDisplay.title = liveInfo.claimedBy
					.slice(0, 5)
					.map((c) => `${c.claimantName} — ${c.label}`)
					.join("\n");
				claimsDisplay.style.display = "flex";
			} else {
				claimsDisplay.style.display = "none";
				claimsDisplay.title = "";
			}
		}

		const liveStatusBox = document.getElementById("inspector-live-status");
		const liveBadgeEl = document.getElementById("inspector-status-badge");
		const liveForceEl = document.getElementById("inspector-force-pill");
		const liveMetaEl = document.getElementById("inspector-live-meta");
		const liveSparkBtn = document.getElementById("inspect-spark-war-btn");
		if (liveStatusBox && liveMetaEl && liveSparkBtn) {
			const showLive =
				runtime.gameMode === "CONQUEST" &&
				!runtime.godModeActive &&
				liveInfo !== null &&
				(runtime.gameState === "LIVE_PEACE" ||
					runtime.gameState === "SIMULATING");
			if (showLive) {
				const info = liveInfo;
				const details = [];
				if (liveBadgeEl) {
					liveBadgeEl.classList.remove("is-war", "is-crisis", "is-peace");
					if (info?.war) {
						liveBadgeEl.textContent = "At War";
						liveBadgeEl.classList.add("is-war");
						details.push(info.war.name);
					} else if (info?.crisis) {
						liveBadgeEl.textContent = info.crisis.isSeparatist
							? `Uprising ${Math.round(info.crisis.progress)}%`
							: `Crisis ${Math.round(info.crisis.progress)}%`;
						liveBadgeEl.classList.add("is-crisis");
						const other =
							info.crisis.aggressorId === id
								? info.crisis.targetName
								: info.crisis.aggressorName;
						details.push(
							info.crisis.isSeparatist
								? info.crisis.targetId === id
									? `Separatist unrest: ${other}`
									: `Independence movement vs ${other}`
								: `Border friction with ${other}`,
						);
					} else {
						liveBadgeEl.textContent = "At Peace";
						liveBadgeEl.classList.add("is-peace");
					}
				}
				if (liveForceEl) {
					if (info?.standingPersonnel > 0 && !info?.war) {
						const k =
							info.standingPersonnel >= 1_000_000
								? `${(info.standingPersonnel / 1_000_000).toFixed(2)}M`
								: `${Math.round(info.standingPersonnel / 1_000)}K`;
						liveForceEl.textContent = `~${k} troops`;
						liveForceEl.style.display = "inline";
					} else {
						liveForceEl.textContent = "";
						liveForceEl.style.display = "none";
					}
				}
				if (info?.truces?.length) {
					const top = info.truces
						.slice(0, 2)
						.map((t) => `${t.otherName} (${t.daysLeft}d)`)
						.join(", ");
					details.push(`Truce: ${top}`);
				} else if (info?.recoveringDays > 0) {
					details.push(`Recovering: ${info.recoveringDays}d`);
				}
				liveMetaEl.textContent = details.join(" · ");
				liveMetaEl.style.display = details.length > 0 ? "block" : "none";

				const canSpark =
					!info?.war &&
					(runtime.liveWorld.getFreeSideSlots?.().length || 0) >= 2;
				liveSparkBtn.textContent = `Spark War with ${inspectorDisplayName}`;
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
