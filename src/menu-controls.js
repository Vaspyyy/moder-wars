import { findFlashpoint } from "./bookmarks.js";
import { showAlert, showConfirm } from "./dialogs.js";
import { localFlagUrl } from "./flags.js";
import { formatEditorialDate, formatHudDate } from "./format.js";
import { clearStoredCustomTrack, storeCustomTrack } from "./local-files.js";
// Only restore scenario-specific controls. Map and display preferences are saved separately.
export function captureBriefing(runtime) {
	const { map, peaceTreatiesDisabled, randomWarMode } = runtime;
	const center = map.getCenter();
	const zoom = map.getZoom();
	const controls = runtime.setupPanel.querySelectorAll(
		"#no-peace-checkbox, #cinematic-mode-checkbox, #setup-posture-select, #time-year-input, #time-month-input, #time-day-input",
	);
	const fields = Array.from(controls, (input) => {
		const key = input.type === "checkbox" ? "checked" : "value";
		return { input, key, value: input[key] };
	});
	return () => {
		for (const { input, key, value } of fields) input[key] = value;
		runtime.peaceTreatiesDisabled = peaceTreatiesDisabled;
		runtime.randomWarMode = randomWarMode;
		runtime.updateRandomWarButton();
		map.setView(center, zoom);
	};
}

// Controls receive live state and commands; they do not import the application.
export function createMenuControls(runtime) {
	function selectScenario(cardId, action) {
		for (const card of document.querySelectorAll(
			"#menu-scenario-selector .scroller-card",
		)) {
			card.classList.remove("selected");
			if (card.tagName === "BUTTON") card.setAttribute("aria-pressed", "false");
		}
		const selectedCard = document.getElementById(cardId);
		if (selectedCard) {
			selectedCard.classList.add("selected");
			showTheater(selectedCard);
			if (selectedCard.tagName === "BUTTON")
				selectedCard.setAttribute("aria-pressed", "true");
		}
		if (runtime.enterScenarioBtn) {
			runtime.enterScenarioBtn.style.display = "inline-flex";
			runtime.queuedScenarioAction = action;
		}
		runtime.playClickSound();
	}

	function bindImportCountrySearchInput() {
		if (runtime.importCountrySearch) {
			runtime.importCountrySearch.addEventListener("input", () => {
				runtime.renderImportCountryCards(runtime.importCountrySearch.value);
			});
		}
	}

	function bindTutorialSkipBtnClick() {
		document.getElementById("tutorial-skip-btn").onclick = () => {
			runtime.endTutorial();
		};
	}

	function bindTutorialPrevBtnClick() {
		runtime.tutorialPrevBtn.onclick = () => {
			if (runtime.currentTutorialStep > 0) {
				runtime.currentTutorialStep--;
				runtime.updateTutorialUI();
			}
		};
	}

	function bindAddSideBtnClick() {
		runtime.addSideBtn.onclick = () => {
			if (runtime.sides.length >= runtime.MAX_SIDES) {
				showAlert(`Maximum ${runtime.MAX_SIDES} sides supported.`);
				return;
			}
			runtime.sides.push([]);
			runtime.activeSideIndex = runtime.sides.length - 1;
			runtime.rebuildManpowerInputs();
			runtime.updateSidesUI();
		};
	}

	function bindFfaToggleBtnClick() {
		runtime.ffaToggleBtn.onclick = () => {
			runtime.ffaMode = !runtime.ffaMode;
			runtime.updateSidesUI();
		};
	}

	function bindRandomWarBtnClick() {
		runtime.randomWarBtn.onclick = () => {
			runtime.randomWarMode = !runtime.randomWarMode;
			runtime.updateRandomWarButton();

			if (
				runtime.randomWarMode &&
				(runtime.gameState === "SELECTING_P1" ||
					runtime.gameState === "SELECTING_P2" ||
					runtime.gameState === "LIVE_PEACE")
			) {
				runtime.triggerRandomWar();
			}
		};
	}

	function bindViewModeBtnClick() {
		runtime.viewModeBtn.addEventListener("click", () => {
			// Cycle between POLITICAL <-> FLAG; alliance overlay is controlled separately by its own toggle
			if (runtime.viewMode === "POLITICAL") {
				runtime.viewMode = "FLAG";
				runtime.viewModeBtn.innerText = "FLAG MAP";
				runtime.viewModeBtn.dataset.mode = "flag";
				runtime.viewModeBtn.setAttribute("aria-pressed", "true");
				runtime.viewModeBtn.style.background = "";
			} else {
				runtime.viewMode = "POLITICAL";
				runtime.viewModeBtn.innerText = "FLAG MAP";
				runtime.viewModeBtn.dataset.mode = "political";
				runtime.viewModeBtn.setAttribute("aria-pressed", "false");
				runtime.viewModeBtn.style.background = "";
			}

			// When switching view modes mid‑war, force a fresh recompute of country
			// bounds and occupation visuals so frontlines don't appear to vanish.
			if (
				runtime.gameState === "SIMULATING" ||
				(runtime.godModeActive && runtime.preGodModeState === "SIMULATING")
			) {
				if (typeof runtime.recalculateAllBounds === "function") {
					runtime.recalculateAllBounds();
				}
			}

			if (
				runtime.influenceLayer &&
				typeof runtime.influenceLayer._update === "function"
			) {
				runtime.influenceLayer._forceRender = true;
				runtime.influenceLayer._update();
			} else if (runtime.influenceLayer) {
				runtime.influenceLayer.render();
			}
		});
	}

	function bindAllianceViewCheckboxChange() {
		if (runtime.allianceViewCheckbox) {
			runtime.allianceViewCheckbox.checked = runtime.allianceViewEnabled;
			runtime.allianceViewCheckbox.addEventListener("change", (e) => {
				runtime.allianceViewEnabled = e.target.checked;
				if (runtime.arrowsToggleBtn) {
					runtime.arrowsToggleBtn.classList.toggle(
						"active",
						runtime.allianceViewEnabled,
					);
				}
				if (runtime.influenceLayer) {
					runtime.influenceLayer._forceRender = true;
					if (typeof runtime.influenceLayer._update === "function")
						runtime.influenceLayer._update();
					else runtime.influenceLayer.render();
				}
			});
		}
	}

	function bindBattlesToggleBtnClick() {
		if (runtime.battlesToggleBtn) {
			runtime.battlesToggleBtn.addEventListener("click", () => {
				runtime.showBattleIndicators = !runtime.showBattleIndicators;
				runtime.battlesToggleBtn.classList.toggle(
					"active",
					runtime.showBattleIndicators,
				);
				runtime.influenceLayer.render();
			});
		}
	}

	function bindLabelsToggleBtnClick() {
		if (runtime.labelsToggleBtn) {
			runtime.labelsToggleBtn.classList.toggle(
				"active",
				runtime.showCountryLabels,
			);
			runtime.labelsToggleBtn.addEventListener("click", () => {
				runtime.showCountryLabels = !runtime.showCountryLabels;
				// Clear cached anchors whenever label mode changes so they can be re-anchored once
				runtime.countryLabelAnchors.clear();
				runtime.labelsToggleBtn.classList.toggle(
					"active",
					runtime.showCountryLabels,
				);
				// Force a full redraw so labels respond instantly, even outside active wars
				if (runtime.influenceLayer) {
					runtime.influenceLayer._forceRender = true;
					if (typeof runtime.influenceLayer._update === "function") {
						runtime.influenceLayer._update();
					} else {
						runtime.influenceLayer.render();
					}
				}
			});
		}
	}

	function bindCitiesToggleBtnClick() {
		if (runtime.citiesToggleBtn) {
			runtime.citiesToggleBtn.classList.toggle(
				"active",
				runtime.showNonCapitalCities,
			);
			runtime.citiesToggleBtn.addEventListener("click", () => {
				runtime.showNonCapitalCities = !runtime.showNonCapitalCities;
				runtime.citiesToggleBtn.classList.toggle(
					"active",
					runtime.showNonCapitalCities,
				);
				if (runtime.influenceLayer) runtime.influenceLayer.render();
			});
		}
	}

	function bindWarplansToggleBtnClick() {
		if (runtime.warplansToggleBtn) {
			runtime.warplansToggleBtn.classList.toggle(
				"active",
				runtime.showWarPlans,
			);
			runtime.warplansToggleBtn.addEventListener("click", () => {
				runtime.showWarPlans = !runtime.showWarPlans;
				runtime.warplansToggleBtn.classList.toggle(
					"active",
					runtime.showWarPlans,
				);
				const preferenceCheckbox = /** @type {HTMLInputElement} */ (
					document.getElementById("show-warplans-checkbox")
				);
				if (preferenceCheckbox)
					preferenceCheckbox.checked = runtime.showWarPlans;
				runtime.setCookie(
					"mw_show_warplans",
					runtime.showWarPlans ? "true" : "false",
				);
				if (runtime.influenceLayer) runtime.influenceLayer.render();
			});
		}
	}

	function bindShowWarplansCheckboxChange() {
		if (runtime.showWarplansCheckbox) {
			runtime.showWarplansCheckbox.checked = runtime.showWarPlans;
			runtime.showWarplansCheckbox.addEventListener("change", (e) => {
				runtime.showWarPlans = e.target.checked;
				if (runtime.warplansToggleBtn)
					runtime.warplansToggleBtn.classList.toggle(
						"active",
						runtime.showWarPlans,
					);
				runtime.setCookie(
					"mw_show_warplans",
					e.target.checked ? "true" : "false",
				);
				if (runtime.influenceLayer) runtime.influenceLayer.render();
			});
		}
	}

	function bindShowLabelsCheckboxChange() {
		if (runtime.showLabelsCheckbox) {
			runtime.showLabelsCheckbox.checked = runtime.showCountryLabels;
			runtime.showLabelsCheckbox.addEventListener("change", (e) => {
				runtime.showCountryLabels = e.target.checked;
				runtime.countryLabelAnchors.clear();
				if (runtime.labelsToggleBtn)
					runtime.labelsToggleBtn.classList.toggle(
						"active",
						runtime.showCountryLabels,
					);
				runtime.setCookie(
					"mw_show_labels",
					e.target.checked ? "true" : "false",
				);
				if (runtime.influenceLayer) {
					runtime.influenceLayer._forceRender = true;
					if (typeof runtime.influenceLayer._update === "function")
						runtime.influenceLayer._update();
					else runtime.influenceLayer.render();
				}
			});
		}
	}

	function bindShowCitiesCheckboxChange() {
		if (runtime.showCitiesCheckbox) {
			runtime.showCitiesCheckbox.checked = runtime.showNonCapitalCities;
			runtime.showCitiesCheckbox.addEventListener("change", (e) => {
				runtime.showNonCapitalCities = e.target.checked;
				if (runtime.citiesToggleBtn)
					runtime.citiesToggleBtn.classList.toggle(
						"active",
						runtime.showNonCapitalCities,
					);
				runtime.setCookie(
					"mw_show_cities",
					e.target.checked ? "true" : "false",
				);
				if (runtime.influenceLayer) runtime.influenceLayer.render();
			});
		}
	}

	function bindShowBattlesCheckboxChange() {
		if (runtime.showBattlesCheckbox) {
			runtime.showBattlesCheckbox.checked = runtime.showBattleIndicators;
			runtime.showBattlesCheckbox.addEventListener("change", (e) => {
				runtime.showBattleIndicators = e.target.checked;
				if (runtime.battlesToggleBtn)
					runtime.battlesToggleBtn.classList.toggle(
						"active",
						runtime.showBattleIndicators,
					);
				runtime.setCookie(
					"mw_show_battles",
					e.target.checked ? "true" : "false",
				);
				if (runtime.influenceLayer) runtime.influenceLayer.render();
			});
		}
	}

	function bindShowAllianceCheckboxChange() {
		if (runtime.showAllianceCheckbox) {
			runtime.showAllianceCheckbox.checked = runtime.allianceViewEnabled;
			runtime.showAllianceCheckbox.addEventListener("change", (e) => {
				runtime.allianceViewEnabled = e.target.checked;
				if (runtime.allianceViewCheckbox)
					runtime.allianceViewCheckbox.checked = runtime.allianceViewEnabled;
				runtime.setCookie(
					"mw_show_alliance",
					e.target.checked ? "true" : "false",
				);
				if (runtime.influenceLayer) runtime.influenceLayer.render();
			});
		}
	}

	function bindNoPeaceCheckboxChange() {
		if (runtime.noPeaceCheckbox) {
			runtime.noPeaceCheckbox.addEventListener("change", () => {
				runtime.peaceTreatiesDisabled = runtime.noPeaceCheckbox.checked;
			});
		}
	}

	function bindUseSecretSoundsCheckboxChange() {
		if (runtime.useSecretSoundsCheckbox) {
			runtime.useSecretSoundsCheckbox.checked = runtime.useSecretSounds;
			runtime.useSecretSoundsCheckbox.addEventListener("change", (e) => {
				runtime.setSecretSounds(e.target.checked);
				runtime.setCookie(
					"mw_secret_sounds",
					e.target.checked ? "true" : "false",
				);
			});
		}
	}

	function bindSetupDisableMountainsCheckboxChange() {
		const setupCb =
			runtime.setupShowMountainsCheckbox ||
			runtime.setupDisableMountainsCheckbox ||
			/** @type {HTMLInputElement | null} */ (
				document.getElementById("setup-show-mountains-checkbox")
			);
		if (!setupCb) return;
		setupCb.addEventListener("change", async (e) => {
			const checked = /** @type {HTMLInputElement} */ (e.target).checked;
			const isPositive = setupCb.id === "setup-show-mountains-checkbox";
			const enabled = isPositive ? checked : !checked;
			runtime.mountainsEnabled = enabled;
			const mainCb =
				runtime.showMountainsCheckbox ||
				runtime.mainDisableMountainsCheckbox ||
				/** @type {HTMLInputElement | null} */ (
					document.getElementById("show-mountains-checkbox")
				);
			if (mainCb) {
				mainCb.checked =
					mainCb.id === "show-mountains-checkbox" ? enabled : !enabled;
			}
			// Persist immediately (positive canonical cookie + legacy invert)
			runtime.setCookie("mw_show_mountains", enabled ? "true" : "false");
			runtime.setCookie("mw_disable_mountains", enabled ? "false" : "true");

			if (
				runtime.mountainsEnabled &&
				runtime.terrainMask.every((v) => v === 0)
			) {
				const currentMapRes = /** @type {HTMLSelectElement} */ (
					document.getElementById("map-res-select")
				).value;
				await runtime.loadTerrain(currentMapRes);
			}
			runtime.influenceLayer.render();
		});
	}

	function bindMainDisableMountainsCheckboxChange() {
		const mainCb =
			runtime.showMountainsCheckbox ||
			runtime.mainDisableMountainsCheckbox ||
			/** @type {HTMLInputElement | null} */ (
				document.getElementById("show-mountains-checkbox")
			);
		if (!mainCb) return;
		mainCb.addEventListener("change", (e) => {
			const checked = /** @type {HTMLInputElement} */ (e.target).checked;
			const isPositive = mainCb.id === "show-mountains-checkbox";
			const enabled = isPositive ? checked : !checked;
			const setupCb =
				runtime.setupShowMountainsCheckbox ||
				runtime.setupDisableMountainsCheckbox ||
				/** @type {HTMLInputElement | null} */ (
					document.getElementById("setup-show-mountains-checkbox")
				);
			if (setupCb) {
				setupCb.checked =
					setupCb.id === "setup-show-mountains-checkbox" ? enabled : !enabled;
			}
			runtime.mountainsEnabled = enabled;
			// Persist immediately (positive canonical cookie + legacy invert)
			runtime.setCookie("mw_show_mountains", enabled ? "true" : "false");
			runtime.setCookie("mw_disable_mountains", enabled ? "false" : "true");
			runtime.influenceLayer.render();
		});
	}

	function bindRestartScenarioBtnClick() {
		runtime.restartScenarioBtn?.addEventListener("click", runtime.resetGame);
	}

	function bindResetBtnClick() {
		runtime.resetBtn?.addEventListener("click", runtime.resetGame);
	}

	function bindForcePeaceBtnClick() {
		runtime.forcePeaceBtn.addEventListener("click", () => {
			if (runtime.gameState === "SIMULATING") {
				runtime.gameState = "PEACE_SELECT_1";
				runtime.simulationClient.syncControls();
				runtime.statusText.innerText =
					"DIPLOMACY: Click nation to withdraw from war";
				runtime.peaceSelection1 = null;
			} else if (
				runtime.gameState === "PEACE_SELECT_1" ||
				runtime.gameState === "PEACE_SELECT_2"
			) {
				// Double click/cancel to just do a global peace
				showConfirm(
					"Sign global peace treaty at current frontlines for all remaining combatants?",
					{
						title: "Diplomacy",
						okLabel: "Sign peace",
						cancelLabel: "Keep fighting",
					},
				).then((accepted) => {
					// Escape may already have resumed the war, or the war may have ended.
					if (!runtime.gameState.startsWith("PEACE_SELECT_")) return;
					if (accepted) {
						runtime.applyTreaty("PEACE_TREATY");
					} else {
						runtime.gameState = "SIMULATING";
						runtime.statusText.innerText = "Conflict Continued";
						requestAnimationFrame(runtime.updateLoop);
					}
				});
			}
		});
	}

	function bindPauseBtnClick() {
		runtime.pauseBtn.addEventListener("click", runtime.togglePause);
	}

	function bindSpeedSelectorChange() {
		for (const input of runtime.speedInputs)
			input.addEventListener("change", () => {
				if (input.checked) runtime.setSpeed(Number(input.dataset.speedIndex));
			});
	}

	function bindCustomTrackInputChange() {
		if (runtime.customTrackInput) {
			runtime.customTrackInput.addEventListener("change", async (e) => {
				const file = e.target.files[0];
				if (!file) return;

				runtime.loadingStatus.innerText = "Loading Soundtrack...";
				runtime.loadingOverlay.style.display = "flex";

				try {
					const url = await storeCustomTrack(file);
					runtime.setCustomTrack(url);

					// Restart music with new track
					runtime.stopBackgroundMusic();
					runtime.initAudio();
					runtime.loadingOverlay.style.display = "none";
					showAlert("Custom soundtrack applied and saved!");
				} catch (err) {
					console.error(err);
					showAlert("Failed to load soundtrack.");
					runtime.loadingOverlay.style.display = "none";
				}
			});
		}
	}

	function bindClearCustomTrackBtnClick() {
		if (runtime.clearCustomTrackBtn) {
			runtime.clearCustomTrackBtn.addEventListener("click", () => {
				runtime.setCustomTrack(null);
				clearStoredCustomTrack().catch((error) => console.warn(error));
				if (runtime.customTrackInput) runtime.customTrackInput.value = "";

				runtime.stopBackgroundMusic();
				runtime.initAudio();
				showAlert("Soundtrack reset to original.");
			});
		}
	}

	function bindPresetLowBtnClick() {
		runtime.presetLowBtn.addEventListener("click", () => {
			runtime.settingsController.apply({
				"map-res-select": "110m",
				"grid-res-select": "0.15",
				"show-country-gradient-checkbox": false,
				"show-mountains-checkbox": false,
			});
			runtime.presetLowBtn.classList.add("is-active");
			runtime.presetDefaultBtn.classList.remove("is-active");
		});
	}

	function bindPresetDefaultBtnClick() {
		runtime.presetDefaultBtn.addEventListener("click", () => {
			runtime.settingsController.apply({
				"map-res-select": "50m",
				"grid-res-select": "0.1",
				"show-country-gradient-checkbox": true,
				"show-mountains-checkbox": true,
			});
			runtime.presetDefaultBtn.classList.add("is-active");
			runtime.presetLowBtn.classList.remove("is-active");
		});
	}

	function bindLaunchBtnClick() {
		runtime.launchBtn.addEventListener("click", async () => {
			runtime.primeAudio();
			await runtime.initializeEngine();

			if (runtime.saveSkipCheckbox.checked) runtime.settingsController.save();
			else runtime.setCookie("mw_skip_settings", "false");

			runtime.settingsOverlay.style.display = "none";
			if (runtime.gameState === "MAIN_MENU") {
				runtime.simulationClient?.stop();
				runtime.mainMenu.style.display = "flex";
			} else {
				runtime.mapUi.style.display = "flex";
				if (runtime.gameState === "SIMULATING") {
					runtime.statusText.innerText =
						typeof runtime.getActiveConflictStatusTitle === "function"
							? runtime.getActiveConflictStatusTitle()
							: runtime.currentScenarioContext?.name || "";
				} else if (
					runtime.currentScenarioContext &&
					runtime.gameMode === "EDITOR"
				) {
					runtime.statusText.innerText = `EDITOR: ${runtime.currentScenarioContext.name}`;
				} else if (
					runtime.currentScenarioContext &&
					runtime.gameMode === "CONQUEST"
				) {
					runtime.statusText.innerText = runtime.currentScenarioContext.name;
				}
			}
			runtime.launchBtn.innerText = "Save Settings"; // Change for subsequent opens
		});
	}

	function bindSettingsTabBtnClick() {
		/** @type {NodeListOf<HTMLElement>} */ (
			document.querySelectorAll(".settings-tab-btn")
		).forEach((btn) => {
			btn.addEventListener("click", () => {
				const tab = btn.dataset.tab;
				// Buttons UI
				document.querySelectorAll(".settings-tab-btn").forEach((b) => {
					b.classList.remove("active");
				});
				btn.classList.add("active");
				// Panes UI
				/** @type {NodeListOf<HTMLElement>} */ (
					document.querySelectorAll(".settings-tab-pane")
				).forEach((pane) => {
					pane.style.display = "none";
				});
				const target = document.getElementById(`settings-tab-${tab}`);
				if (target) target.style.display = "block";
			});
		});
	}

	function bindLanguageSelectChange() {
		document
			.getElementById("language-select")
			?.addEventListener("change", (event) =>
				runtime.applyLanguage(
					/** @type {HTMLSelectElement} */ (event.target).value,
				),
			);
	}

	function bindMainSettingsBtnClick() {
		runtime.mainSettingsBtn.addEventListener("click", () => {
			runtime.settingsOverlay.style.display = "flex";
			runtime.mainMenu.style.display = "none";
		});
	}

	function bindBenchmarkBtnClick() {
		if (runtime.benchmarkBtn) {
			runtime.benchmarkBtn.addEventListener("click", () => {
				runtime.mainMenu.style.display = "none";
				runtime.settingsOverlay.style.display = "none";
				runtime.startBenchmark().catch((error) => {
					console.error("[MW PERF] Benchmark failed:", error);
					showAlert(`Benchmark failed: ${error.message}`);
				});
			});
		}
	}

	function bindBenchmarkDismissBtnClick() {
		if (runtime.benchmarkDismissBtn) {
			runtime.benchmarkDismissBtn.addEventListener("click", () => {
				if (runtime.benchmarkResults)
					runtime.benchmarkResults.style.display = "none";
				runtime.isPaused = false;
			});
		}
	}

	function bindHelpBtnClick() {
		document.getElementById("help-btn")?.addEventListener("click", () => {
			runtime.startTutorial(
				runtime.conquestTutorialSteps,
				"mw_tutorial_finished",
			);
		});
	}

	function bindFullscreenBtnClick() {
		const titleButton = document.getElementById("title-fullscreen");
		const toggle = async () => {
			try {
				if (document.fullscreenElement) await document.exitFullscreen();
				else await document.documentElement.requestFullscreen();
			} catch (error) {
				console.warn("Fullscreen unavailable", error);
			}
		};
		document
			.getElementById("fullscreen-btn")
			?.addEventListener("click", toggle);
		titleButton?.addEventListener("click", toggle);
		document.addEventListener("fullscreenchange", () => {
			titleButton.textContent = document.fullscreenElement
				? "Exit fullscreen ⛶"
				: "Fullscreen ⛶";
		});
	}

	function bindHudMenuClick() {
		document.getElementById("hud-menu")?.addEventListener("click", (event) => {
			if (/** @type {Element} */ (event.target).closest("button"))
				/** @type {HTMLDetailsElement} */ (event.currentTarget).open = false;
		});
	}

	function bindIngameSettingsBtnClick() {
		runtime.ingameSettingsBtn.addEventListener("click", () => {
			runtime.settingsOverlay.style.display = "flex";
			runtime.mapUi.style.display = "none";
		});
	}

	function bindCloseSettingsBtnClick() {
		if (runtime.closeSettingsBtn) {
			runtime.closeSettingsBtn.addEventListener("click", () => {
				runtime.settingsOverlay.style.display = "none";
				if (runtime.gameState === "MAIN_MENU") {
					runtime.simulationClient?.stop();
					runtime.mainMenu.style.display = "flex";
				} else {
					runtime.mapUi.style.display = "flex";
				}
			});
		}
	}

	function showTheater(card) {
		const byId = (id) => document.getElementById(id);
		const fp = findFlashpoint(card.dataset.flashpoint);
		const list = card.parentElement;
		byId("flashpoint-list").hidden = !fp;
		byId("scenario-list").hidden = Boolean(fp);
		byId("show-flashpoints").setAttribute("aria-pressed", String(Boolean(fp)));
		byId("show-scenarios").setAttribute("aria-pressed", String(!fp));
		byId("theater-art").setAttribute("src", card.querySelector("img").src);
		byId("theater-date").textContent = fp
			? formatEditorialDate(fp.date)
			: card.querySelector(".pdx-scenario-era").textContent;
		byId("theater-name").textContent = card.querySelector(
			".scroller-card-name",
		).textContent;
		byId("theater-desc").textContent =
			fp?.blurb ?? card.querySelector(".scroller-card-desc").textContent;
		byId("theater-prompt").textContent = fp
			? "Select a flashpoint"
			: "Select a scenario";
		const number = (n) => String(n).padStart(2, "0");
		byId("theater-count").textContent =
			number(Array.from(list.children).indexOf(card) + 1) +
			" / " +
			number(list.childElementCount);
		const sides = byId("theater-sides");
		sides.replaceChildren();
		for (const codes of fp?.sides ?? []) {
			if (sides.childElementCount) sides.append("vs");
			const side = document.createElement("span");
			for (const code of codes) {
				const flag = document.createElement("img");
				flag.alt = code;
				flag.src = localFlagUrl(code);
				side.append(flag);
			}
			sides.append(side);
		}
		runtime.enterScenarioBtn.textContent = fp
			? "Review forces"
			: "Start scenario";
	}

	function bindPlayModeBtnClick() {
		const flashpoints = document.getElementById("show-flashpoints");
		const scenarios = document.getElementById("show-scenarios");
		flashpoints.onclick = () =>
			document
				.querySelector("#flashpoint-list")
				.querySelector("button")
				.click();
		scenarios.onclick = () =>
			document.getElementById("scroller-choice-modern").click();
		runtime.playModeBtn.addEventListener("click", () => {
			document.getElementById("nav-links-container").style.display = "none";
			document.getElementById("menu-scenario-selector").style.display = "flex";
			flashpoints.click();
			flashpoints.focus();
		});
	}

	function bindBackToNavBtnClick() {
		document.getElementById("back-to-nav-btn").addEventListener("click", () => {
			document.getElementById("menu-scenario-selector").style.display = "none";
			document.getElementById("nav-links-container").style.display = "";
			runtime.playModeBtn.focus();
		});
	}

	function bindEnterScenarioBtnClick() {
		runtime.enterScenarioBtn.onclick = () => {
			if (runtime.queuedScenarioAction) {
				runtime.queuedScenarioAction();
			}
		};
	}

	function bindScrollerChoiceModernClick() {
		document.getElementById("scroller-choice-modern").onclick = () =>
			selectScenario("scroller-choice-modern", () =>
				runtime.choiceModernDay.click(),
			);
	}

	function bindScrollerChoiceUkraine2023Click() {
		const cardId = "scroller-choice-ukraine2023";
		document.getElementById(cardId).onclick = () =>
			selectScenario(
				cardId,
				runtime.createScenarioHandler("ukraine2023", {
					...runtime.scenarioMenuDependencies,
					focusScenario: (bounds) =>
						runtime.map.fitBounds(bounds, { animate: false }),
				}),
			);
	}

	/** Flashpoint bookmark cards: load Modern World 2026 with a ready line-up. */
	function bindFlashpointCards() {
		let restoreBriefing;
		for (const card of document.querySelectorAll("[data-flashpoint]")) {
			const id = /** @type {HTMLElement} */ (card).dataset.flashpoint;
			const fp = findFlashpoint(id);
			if (!fp) continue;
			card.querySelector(".scroller-card-name").textContent = fp.title.replace(
				/ \d{4}$/,
				"",
			);
			card.querySelector(".pdx-scenario-era").textContent = formatHudDate(
				fp.date,
			);
			/** @type {HTMLElement} */ (card).onclick = () =>
				selectScenario(card.id, () => {
					restoreBriefing = captureBriefing(runtime);
					return runtime.launchFlashpoint(id);
				});
		}

		// Keep the selected card and browser fullscreen session intact.
		document.getElementById("return-flashpoints").onclick = async () => {
			if (
				!(await showConfirm("Discard this lineup and return to Flashpoints?", {
					title: "Return to Flashpoints",
					okLabel: "Leave",
				}))
			)
				return;
			runtime.leaveFlashpoint();
			restoreBriefing?.();
			restoreBriefing = null;
			const selector = document.getElementById("menu-scenario-selector");
			selector.style.opacity = "1";
			selector.style.transform = "none";
			const selected = selector.querySelector("button.selected");
			if (selected instanceof HTMLElement) selected.focus();
		};
	}

	function bindChoiceModernDayClick() {
		runtime.choiceModernDay.onclick = runtime.createScenarioHandler(
			"modern",
			runtime.scenarioMenuDependencies,
		);
	}

	function bindCancelConquestChoiceClick() {
		runtime.cancelConquestChoice.onclick = () => {
			runtime.conquestChoiceModal.style.display = "none";
		};
	}

	function bindCloseReleaseModalBtnClick() {
		runtime.closeReleaseModalBtn.onclick = () => {
			runtime.releaseModal.style.display = "none";
		};
	}

	function bindCancelCreateBtnClick() {
		runtime.cancelCreateBtn.addEventListener("click", () => {
			runtime.createCountryModal.style.display = "none";
		});
	}

	function bindBrushSizeSliderInput() {
		runtime.brushSizeSlider.addEventListener("input", (e) => {
			runtime.brushSize = parseFloat(e.target.value);
			runtime.brushSizeVal.innerText = runtime.brushSize.toFixed(1);
		});
	}

	function bindSetOverlordBtnClick() {
		document.getElementById("set-overlord-btn").onclick = () => {
			if (runtime.editingCountryId <= 0) return;
			runtime.selectingOverlordForId = runtime.editingCountryId;
			runtime.gameState = "EDITOR_SELECTING_OVERLORD";
			runtime.statusText.innerText = "Select Overlord Country (Click map)";
			runtime.countryInspector.style.display = "none";
			runtime.map.getContainer().classList.add("painting-cursor");
		};
	}

	function bindSetReleasableBtnClick() {
		document.getElementById("set-releasable-btn").onclick = () => {
			if (runtime.editingCountryId <= 0) return;
			runtime.selectingOverlordForId = runtime.editingCountryId;
			runtime.gameState = "EDITOR_SELECTING_RELEASER";
			runtime.statusText.innerText = "Select Host Nation (Releaser) on map";
			runtime.countryInspector.style.display = "none";
			runtime.map.getContainer().classList.add("painting-cursor");
		};
	}

	function bindMapSettingsCancelBtnClick() {
		if (runtime.mapSettingsCancelBtn && runtime.mapSettingsModal) {
			runtime.mapSettingsCancelBtn.addEventListener("click", () => {
				runtime.mapSettingsModal.style.display = "none";
			});
		}
	}

	function bindMapSettingsApplyBtnClick() {
		if (runtime.mapSettingsApplyBtn && runtime.mapSettingsModal) {
			runtime.mapSettingsApplyBtn.addEventListener("click", () => {
				const newName =
					runtime.mapSettingsNameInput.value.trim() || "Untitled Map";
				const newW = parseFloat(runtime.mapSettingsWidthInput.value) || 360;
				const newH = parseFloat(runtime.mapSettingsHeightInput.value) || 180;
				const newMissilesEnabled =
					!!runtime.mapSettingsMissilesCheckbox.checked;

				const sizeChanged =
					newW !== runtime.worldWidthDeg || newH !== runtime.worldHeightDeg;

				runtime.mapName = newName;
				runtime.missilesEnabled = newMissilesEnabled;

				if (sizeChanged) runtime.applyWorldBounds(newW, newH);

				// Sync missiles toggle with simulation-level bombsDisabled and checkboxes
				const bombsCheckbox =
					runtime.enableBombsCheckbox || runtime.disableBombsCheckbox;
				if (bombsCheckbox) {
					bombsCheckbox.checked =
						bombsCheckbox.id === "enable-bombs-checkbox"
							? newMissilesEnabled
							: !newMissilesEnabled;
				}
				const bombsDisabledByCheckbox = bombsCheckbox
					? bombsCheckbox.id === "enable-bombs-checkbox"
						? !bombsCheckbox.checked
						: bombsCheckbox.checked
					: false;
				runtime.bombsDisabled =
					bombsDisabledByCheckbox || !runtime.missilesEnabled;

				runtime.mapSettingsModal.style.display = "none";
				runtime.statusText.innerText = `MAP SETTINGS UPDATED: ${runtime.mapName}`;
				runtime.influenceLayer.render();
			});
		}
	}

	function bindClearSatBtnClick() {
		document.getElementById("clear-sat-btn")?.addEventListener("click", () => {
			runtime.customSatelliteUrl = null;
			runtime.customSatelliteImg = null;
			runtime.influenceLayer.render();
		});
	}

	function bindImportCountryCancelBtnClick() {
		if (runtime.importCountryCancelBtn) {
			runtime.importCountryCancelBtn.addEventListener("click", () => {
				runtime.importCountryModal.style.display = "none";
			});
		}
	}

	function bindLeaderboardBtnClick() {
		if (runtime.leaderboardBtn) {
			runtime.leaderboardBtn.addEventListener("click", () => {
				runtime.openLeaderboard();
			});
		}
	}

	// A page reload is the complete reset: startup always opens the main menu.
	function bindMainMenuBtnClick() {
		runtime.mainMenuBtn?.addEventListener("click", async () => {
			const leave = await showConfirm(
				"Leave this game and return to the main menu? The current war is lost.",
				{ title: "Main menu", okLabel: "Leave", danger: true },
			);
			if (leave) location.reload();
		});
	}

	function bindCloseLeaderboardBtnClick() {
		if (runtime.closeLeaderboardBtn) {
			runtime.closeLeaderboardBtn.addEventListener("click", () => {
				runtime.leaderboardOverlay.style.display = "none";
			});
		}
	}

	function bindMinimizeSetupBtnClick() {
		runtime.minimizeSetupBtn.onclick = (e) => {
			e.stopPropagation();
			const isMinimized = runtime.setupPanel.classList.toggle("minimized");
			runtime.minimizeSetupBtn.innerText = isMinimized ? "+" : "−";
		};
	}

	function bindMinimizeStatsBtnClick() {
		runtime.minimizeStatsBtn.onclick = (e) => {
			e.stopPropagation();
			const isMinimized = runtime.statsPanel.classList.toggle("minimized");
			runtime.minimizeStatsBtn.innerText = isMinimized ? "+" : "−";
		};
	}

	function bindMinimizeStatusBtnClick() {
		if (!runtime.minimizeStatusBtn) return;
		runtime.minimizeStatusBtn.onclick = (e) => {
			e.stopPropagation();
			const statusPanel = document.getElementById("game-status");
			const isMinimized = Boolean(statusPanel?.classList.toggle("minimized"));
			runtime.minimizeStatusBtn.classList.toggle("is-minimized", isMinimized);
			runtime.minimizeStatusBtn.setAttribute(
				"aria-expanded",
				String(!isMinimized),
			);
			const label = isMinimized ? "Expand command bar" : "Minimize command bar";
			runtime.minimizeStatusBtn.title = label;
			runtime.minimizeStatusBtn.setAttribute("aria-label", label);
		};
	}

	function bindStartBtnClick() {
		runtime.startBtn.addEventListener("click", () => runtime.startWar());
	}

	function bindQuickRestartBtnClick() {
		runtime.quickRestartBtn.addEventListener("click", () => {
			runtime.resetGame();
		});
	}
	return {
		bindImportCountrySearchInput,
		bindTutorialSkipBtnClick,
		bindTutorialPrevBtnClick,
		bindAddSideBtnClick,
		bindFfaToggleBtnClick,
		bindRandomWarBtnClick,
		bindViewModeBtnClick,
		bindAllianceViewCheckboxChange,
		bindBattlesToggleBtnClick,
		bindLabelsToggleBtnClick,
		bindCitiesToggleBtnClick,
		bindWarplansToggleBtnClick,
		bindShowWarplansCheckboxChange,
		bindShowLabelsCheckboxChange,
		bindShowCitiesCheckboxChange,
		bindShowBattlesCheckboxChange,
		bindShowAllianceCheckboxChange,
		bindNoPeaceCheckboxChange,
		bindUseSecretSoundsCheckboxChange,
		bindSetupDisableMountainsCheckboxChange,
		bindMainDisableMountainsCheckboxChange,
		bindRestartScenarioBtnClick,
		bindResetBtnClick,
		bindForcePeaceBtnClick,
		bindPauseBtnClick,
		bindSpeedSelectorChange,
		bindCustomTrackInputChange,
		bindClearCustomTrackBtnClick,
		bindPresetLowBtnClick,
		bindPresetDefaultBtnClick,
		bindLaunchBtnClick,
		bindSettingsTabBtnClick,
		bindLanguageSelectChange,
		bindMainSettingsBtnClick,
		bindBenchmarkBtnClick,
		bindBenchmarkDismissBtnClick,
		bindHelpBtnClick,
		bindFullscreenBtnClick,
		bindHudMenuClick,
		bindIngameSettingsBtnClick,
		bindCloseSettingsBtnClick,
		bindPlayModeBtnClick,
		bindBackToNavBtnClick,
		bindEnterScenarioBtnClick,
		bindScrollerChoiceModernClick,
		bindScrollerChoiceUkraine2023Click,
		bindFlashpointCards,
		bindChoiceModernDayClick,
		bindCancelConquestChoiceClick,
		bindCloseReleaseModalBtnClick,
		bindCancelCreateBtnClick,
		bindBrushSizeSliderInput,
		bindSetOverlordBtnClick,
		bindSetReleasableBtnClick,
		bindMapSettingsCancelBtnClick,
		bindMapSettingsApplyBtnClick,
		bindClearSatBtnClick,
		bindImportCountryCancelBtnClick,
		bindLeaderboardBtnClick,
		bindMainMenuBtnClick,
		bindCloseLeaderboardBtnClick,
		bindMinimizeSetupBtnClick,
		bindMinimizeStatsBtnClick,
		bindMinimizeStatusBtnClick,
		bindStartBtnClick,
		bindQuickRestartBtnClick,
	};
}
