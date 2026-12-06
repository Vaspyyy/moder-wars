// Controls receive live state and commands; they do not import the application.
export function createSimulationControls(runtime) {
	function bindDocumentKeydown() {
		document.addEventListener(
			"keydown",
			(e) => {
				const active = /** @type {HTMLInputElement | null} */ (
					document.activeElement
				);
				// Keep shortcuts out of text entry, select menus and browser commands.
				if (
					e.defaultPrevented ||
					e.ctrlKey ||
					e.metaKey ||
					e.altKey ||
					active?.isContentEditable ||
					["TEXTAREA", "SELECT"].includes(active?.tagName) ||
					(active?.tagName === "INPUT" &&
						!["radio", "checkbox"].includes(active.type))
				)
					return;

				const simulating =
					runtime.gameState === "SIMULATING" ||
					runtime.gameState === "LIVE_PEACE" ||
					(runtime.godModeActive &&
						(runtime.preGodModeState === "SIMULATING" ||
							runtime.preGodModeState === "LIVE_PEACE"));
				if (simulating && ["+", "=", "-"].includes(e.key)) {
					e.preventDefault();
					e.stopPropagation(); // Speed shortcuts must not also zoom the map camera.
					runtime.setSpeed(
						runtime.currentSpeedIndex + (e.key === "-" ? -1 : 1),
					);
					return;
				}
				// Focused controls own Space (native radio selection or button click).
				if (
					e.code === "Space" &&
					simulating &&
					!e.repeat &&
					!active?.closest("button, input, a, summary")
				) {
					e.preventDefault();
					runtime.togglePause();
				}
				if (active?.tagName === "INPUT") return;

				if (e.key === "Delete" || e.key === "Backspace") {
					if (
						(runtime.gameMode === "EDITOR" || runtime.godModeActive) &&
						runtime.editingCountryId > 0
					) {
						e.preventDefault();
						runtime.unclaimSelectedCountry();
					}
				}

				// 1-5 quick map-mode hotkeys (Political, Terrain, Supply, Casualties, Diplomacy)
				if (
					["1", "2", "3", "4", "5"].includes(e.key) &&
					typeof runtime.setMapMode === "function" &&
					!active?.closest("button, input, a, summary")
				) {
					e.preventDefault();
					runtime.setMapMode(Number(e.key) - 1);
					return;
				}

				// W key: toggle weather & cloud shadows
				if (
					(e.key === "w" || e.key === "W") &&
					!active?.closest("button, input, a, summary")
				) {
					e.preventDefault();
					if (typeof runtime.toggleWeather === "function") {
						runtime.toggleWeather();
					} else {
						document.getElementById?.("toggle-weather-btn")?.click();
					}
					return;
				}

				// N key: toggle day/night cycle & city lights
				if (
					(e.key === "n" || e.key === "N") &&
					!active?.closest("button, input, a, summary")
				) {
					e.preventDefault();
					if (typeof runtime.toggleDayNight === "function") {
						runtime.toggleDayNight();
					} else {
						document.getElementById?.("toggle-daynight-btn")?.click();
					}
					return;
				}

				// Z key: instantly zoom out to a global view of the entire world
				if (e.key === "z" || e.key === "Z") {
					e.preventDefault();
					// Fit the whole world into view with a small padding for aesthetics
					runtime.map.fitWorld({ animate: true, padding: [20, 20] });
				}

				if (e.key === "Escape") {
					if (
						runtime.gameState === "PEACE_SELECT_1" ||
						runtime.gameState === "PEACE_SELECT_2"
					) {
						e.preventDefault();
						runtime.gameState = "SIMULATING";
						runtime.simulationClient.syncControls();
						runtime.statusText.innerText = "Conflict Continued";
						requestAnimationFrame(runtime.updateLoop);
					} else if (runtime.countryInspector.style.display === "block") {
						runtime.closeInspectorBtn.click();
					} else if (
						(runtime.gameState === "LIVE_PEACE" ||
							runtime.gameState === "SIMULATING") &&
						typeof runtime.closeSparkWarDrawer === "function"
					) {
						runtime.closeSparkWarDrawer();
					}
				}
			},
			true,
		);
	}

	function bindDocumentVisibilityChange() {
		document.addEventListener("visibilitychange", () => {
			runtime.simulationClient.syncControls();
			if (runtime.animationFrameId !== null)
				cancelAnimationFrame(runtime.animationFrameId);
			runtime.animationFrameId = null;
			// Resume every presentation mode accepted by updateLoop, including
			// sandbox editing of an active or completed conflict.
			const shouldPaint =
				runtime.gameState === "SIMULATING" ||
				runtime.gameState === "LIVE_PEACE" ||
				(runtime.godModeActive &&
					(runtime.preGodModeState === "SIMULATING" ||
						runtime.preGodModeState === "LIVE_PEACE" ||
						runtime.preGodModeState === "WAR_OVER"));
			if (!document.hidden && shouldPaint)
				runtime.animationFrameId = requestAnimationFrame(runtime.updateLoop);
		});
	}

	return { bindDocumentKeydown, bindDocumentVisibilityChange };
}
