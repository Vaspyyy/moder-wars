import { findFlashpoint, resolveFlashpointSides } from "./bookmarks.js";
import { buildWarEntry, countryPower, createChronicle } from "./chronicle.js";
import { createChronicleView } from "./chronicle-view.js";
import { pickPrimaryCapital } from "./city-visibility.js";
import { createConflictPresentation } from "./conflict-presentation.js";
import { showConfirm } from "./dialogs.js";
import { el } from "./dom.js";
import {
	conjugateSideVerb,
	formatInteger,
	formatTroopMagnitude,
	formatTroopsOf,
	getSideDescriptor,
} from "./format.js";
import { createGeopolitics } from "./geopolitics.js";
import {
	collectRelatedPuppetIds,
	createLiveWorld,
	crisisStageLabel,
	expandPuppetCoalitions,
	LIVE_WORLD_PACE_ORDER,
	LIVE_WORLD_PACES,
	normalizeLiveWorldPace,
} from "./live-world.js";
import { createNewspaper } from "./newspaper.js";
import { renderFollowing } from "./observer.js";
import {
	describeClausesSummarized,
	normalizePeaceStyle,
	PEACE_STYLE_LABELS,
	PEACE_STYLE_ORDER,
	releaseDemilitarizedZones,
} from "./peace-conference.js";
import {
	createPresentationScheduler,
	setPresentationText,
} from "./presentation-runtime.js";
import { createLiveContext } from "./runtime-context.js";
import { createSimulationClient } from "./simulation-client.js";
import {
	createSimulationClock,
	LIVE_SIMULATION_CLOCK_OPTIONS,
} from "./simulation-clock.js";
import { PERF_COUNTER_DEFAULTS } from "./simulation-metrics.js";
import { resizeSimulationGrid } from "./simulation-resize.js";
import {
	attachTimelapseTreaty,
	createTimelapseRecorder,
	dateFromDay,
	dayNumber,
} from "./timelapse.js";
import { createTimelapseTheater } from "./timelapse-theater.js";

// Shared live binding bridge. Systems receive commands/state without importing main.js.
const applicationRuntime = createLiveContext(
	{
		resetWorldNews: () => resetWorldNews,
		launchFlashpoint: () => launchFlashpoint,
		leaveFlashpoint: () => leaveFlashpoint,
		perf: () => window.__perf,
		simulationClient: () => simulationClient,
		editSimulation: () => editSimulation,
		resetLocalSimulationClock: () => resetLocalSimulationClock,
		_territoryDecisionPending: () => _territoryDecisionPending,
		onControlCellsChanged: () => onControlCellsChanged,
		onPoliticalMapChanged: () => onPoliticalMapChanged,
		onOperationalAiReset: () => onOperationalAiReset,
		isTreatyNoticeVisible: () => isTreatyNoticeVisible,
		ensureRawGeography: () => ensureRawGeography,
		ensureSideInfluenceMaps: () => ensureSideInfluenceMaps,
		presentCapitulation: () => conflictPresentation.presentCapitulation,
		presentTreatyStart: () => conflictPresentation.presentTreatyStart,
		presentTreatyNotice: () => conflictPresentation.presentTreatyNotice,
		onConflictMapChanged: () => conflictPresentation.onConflictMapChanged,
		presentTreatyFinished: () => conflictPresentation.presentTreatyFinished,
		invisibleBuffsEnabled: () => invisibleBuffsEnabled,
		_nextSideUid: () => _nextSideUid,
		getFormationPersonnel: () => getFormationPersonnel,
		getFormationStrengthMultiplier: () => getFormationStrengthMultiplier,
		createDeterministicJob: () => createDeterministicJob,
		_liveSideCombatPower: () => _liveSideCombatPower,
		_enemyCityCacheGeneration: () => _enemyCityCacheGeneration,
		_enemyCityCacheSource: () => _enemyCityCacheSource,
		_enemyCityCandidatesBySide: () => _enemyCityCandidatesBySide,
		CITY_CANDIDATE_CACHE_LIMIT: () => CITY_CANDIDATE_CACHE_LIMIT,
		_frontlineWorkerGeneration: () => _frontlineWorkerGeneration,
		_frontlineTerritoryGeneration: () => _frontlineTerritoryGeneration,
		syncFrontlineWorkerPendingState: () => syncFrontlineWorkerPendingState,
		frontlineDirLat: () => frontlineDirLat,
		frontlineDirLng: () => frontlineDirLng,
		activeTheaterCities: () => activeTheaterCities,
		_influenceCityGridSource: () => _influenceCityGridSource,
		_influenceCityGridSourceLength: () => _influenceCityGridSourceLength,
		_influenceCityGridWorldGeneration: () => _influenceCityGridWorldGeneration,
		_simulationWorldGeneration: () => _simulationWorldGeneration,
		sides: () => sides,
		_influenceCoalitionSignature: () => _influenceCoalitionSignature,
		_influenceActiveSideIndices: () => _influenceActiveSideIndices,
		_tickSideAllyIdSets: () => _tickSideAllyIdSets,
		_tickCityGridIndexSet: () => _tickCityGridIndexSet,
		getGridIndex: () => getGridIndex,
		areSidesHostile: () => areSidesHostile,
		_tickSideSupportIdSets: () => _tickSideSupportIdSets,
		MAX_SIDES: () => MAX_SIDES,
		_influenceHostileSideIndices: () => _influenceHostileSideIndices,
		gridWidth: () => gridWidth,
		gridHeight: () => gridHeight,
		_influenceFrontierQueued: () => _influenceFrontierQueued,
		_influenceFrontierWorldGeneration: () => _influenceFrontierWorldGeneration,
		_influenceFrontierQueue: () => _influenceFrontierQueue,
		_influenceFrontierCursor: () => _influenceFrontierCursor,
		_influenceFrontierPriorityQueue: () => _influenceFrontierPriorityQueue,
		_influenceFrontierPriorityCursor: () => _influenceFrontierPriorityCursor,
		INFLUENCE_FRONTIER_BACKLOG_LIMIT: () => INFLUENCE_FRONTIER_BACKLOG_LIMIT,
		INFLUENCE_FRONTIER_PRIORITY_LIMIT: () => INFLUENCE_FRONTIER_PRIORITY_LIMIT,
		dominantSideMap: () => dominantSideMap,
		landMask: () => landMask,
		syncOccupationFromSideInfluence: () => syncOccupationFromSideInfluence,
		sideInfluenceMaps: () => sideInfluenceMaps,
		_influenceNeighborDx: () => _influenceNeighborDx,
		_influenceNeighborDy: () => _influenceNeighborDy,
		primaryOccupierMap: () => primaryOccupierMap,
		_influenceNeighborCountryIds: () => _influenceNeighborCountryIds,
		_influenceNeighborCountryCounts: () => _influenceNeighborCountryCounts,
		_tickCountryById: () => _tickCountryById,
		CONFIG: () => CONFIG,
		getOptimizationFactor: () => getOptimizationFactor,
		_simTickCount: () => _simTickCount,
		units: () => units,
		stableUnitCohort: () => stableUnitCohort,
		simFrameCount: () => simFrameCount,
		mountainsEnabled: () => mountainsEnabled,
		terrainMask: () => terrainMask,
		riverMask: () => riverMask,
		getLiveFormationStrength: () => getLiveFormationStrength,
		worldControlMap: () => worldControlMap,
		occupationMap: () => occupationMap,
		_territoryLedger: () => _territoryLedger,
		influenceLayer: () => influenceLayer,
		deJureMap: () => deJureMap,
		_territoryLedgerSnapshot: () => _territoryLedgerSnapshot,
		_cachedP1T: () => _cachedP1T,
		_cachedP2T: () => _cachedP2T,
		_cachedSideTerritoryCounts: () => _cachedSideTerritoryCounts,
		_cachedSideTerritoryPcts: () => _cachedSideTerritoryPcts,
		getSideLedger: () => getSideLedger,
		_territoryLedgerDecisionTick: () => _territoryLedgerDecisionTick,
		getCountryLedger: () => getCountryLedger,
		_territoryLedgerCitiesSource: () => _territoryLedgerCitiesSource,
		_territoryLedgerCitiesLength: () => _territoryLedgerCitiesLength,
		_territoryLedgerAppliedCitiesRevision: () =>
			_territoryLedgerAppliedCitiesRevision,
		_territoryLedgerCitiesRevision: () => _territoryLedgerCitiesRevision,
		createTerritoryLedger: () => createTerritoryLedger,
		sideUids: () => sideUids,
		hostilityMatrix: () => hostilityMatrix,
		_frameSimulationCommitFlags: () => _frameSimulationCommitFlags,
		createPerfState: () => createPerfState,
		_frontlineLayoutApplyPendingMs: () => _frontlineLayoutApplyPendingMs,
		_frontlineSlotApplyPendingMs: () => _frontlineSlotApplyPendingMs,
		gameState: () => gameState,
		godModeActive: () => godModeActive,
		preGodModeState: () => preGodModeState,
		_tickAllCombatants: () => _tickAllCombatants,
		activeBattles: () => activeBattles,
		_battleHash: () => _battleHash,
		latestCountryStats: () => latestCountryStats,
		_tickCombatantIds: () => _tickCombatantIds,
		_tickCountryToSideMap: () => _tickCountryToSideMap,
		updatePersistentInfluence: () => updatePersistentInfluence,
		isSimulationPhaseDue: () => isSimulationPhaseDue,
		_simulationJobs: () => _simulationJobs,
		stepTerritoryLedger: () => stepTerritoryLedger,
		unitSpatialHash: () => unitSpatialHash,
		UNIT_HASH_CELL_SIZE: () => UNIT_HASH_CELL_SIZE,
		_unitLiveGeneration: () => _unitLiveGeneration,
		frontlineFieldTick: () => frontlineFieldTick,
		FRONTLINE_FIELD_UPDATE_INTERVAL: () => FRONTLINE_FIELD_UPDATE_INTERVAL,
		_frontlinePolyTick: () => _frontlinePolyTick,
		FRONTLINE_POLY_UPDATE_INTERVAL: () => FRONTLINE_POLY_UPDATE_INTERVAL,
		_workerBusy: () => _workerBusy,
		_frontlineWorkerPendingField: () => _frontlineWorkerPendingField,
		_frontlineWorkerPendingLayout: () => _frontlineWorkerPendingLayout,
		_tickUnitsBySide: () => _tickUnitsBySide,
		_tickUnitGridIdx: () => _tickUnitGridIdx,
		_tickCountryToCityCount: () => _tickCountryToCityCount,
		_tickCountryCapitalLost: () => _tickCountryCapitalLost,
		capitalLostCountries: () => capitalLostCountries,
		refreshLiveCombatPower: () => refreshLiveCombatPower,
		_sidePosture: () => _sidePosture,
		evaluateAllPlans: () => evaluateAllPlans,
		updateOperationalAiTaskForces: () => updateOperationalAiTaskForces,
		getArmyMovement: () => getArmyMovement,
		isArmyCellPassable: () => isArmyCellPassable,
		recordPerfMeasure: () => recordPerfMeasure,
		_politicalMapRevision: () => _politicalMapRevision,
		adjacencyCache: () => adjacencyCache,
		_neutralBorderCacheSignature: () => _neutralBorderCacheSignature,
		_neutralBorderPolys: () => _neutralBorderPolys,
		cities: () => cities,
		getEnemyCityCandidatesBySide: () => getEnemyCityCandidatesBySide,
		_tickCitiesBySovereign: () => _tickCitiesBySovereign,
		_tickMetadataById: () => _tickMetadataById,
		aiCountryState: () => aiCountryState,
		getEffectiveBuffState: () => getEffectiveBuffState,
		_sideWarPhase: () => _sideWarPhase,
		getControlValue: () => getControlValue,
		isEnemyTerritory: () => isEnemyTerritory,
		isMyTerritory: () => isMyTerritory,
		myInfluenceAt: () => myInfluenceAt,
		getBorderDirection: () => getBorderDirection,
		_strategicTargetGeneration: () => _strategicTargetGeneration,
		simSpeed: () => simSpeed,
		STRATEGIC_COHORT_COUNT: () => STRATEGIC_COHORT_COUNT,
		CITY_OBJECTIVE_REFRESH_INTERVAL: () => CITY_OBJECTIVE_REFRESH_INTERVAL,
		returnUnitPersonnelToReserve: () => returnUnitPersonnelToReserve,
		normalizeLongitudeDelta: () => normalizeLongitudeDelta,
		warGraceEndTick: () => warGraceEndTick,
		formationDamage: () => formationDamage,
		_battleKey: () => _battleKey,
		unitHashBySide: () => unitHashBySide,
		_neutralGarrisonPlan: () => _neutralGarrisonPlan,
		_coastalDefensePlan: () => _coastalDefensePlan,
		clearUnitStrategicTargets: () => clearUnitStrategicTargets,
		_mopUpOwnedCellCache: () => _mopUpOwnedCellCache,
		selectNearestMopUpCell: () => selectNearestMopUpCell,
		CITY_WATER_CHECK_LIMIT: () => CITY_WATER_CHECK_LIMIT,
		_warPlan: () => _warPlan,
		_navalPlan: () => _navalPlan,
		_navalSupplyPlan: () => _navalSupplyPlan,
		geoDistSq: () => geoDistSq,
		_transportPlan: () => _transportPlan,
		_frontlinePolys: () => _frontlinePolys,
		lastTreatyTick: () => lastTreatyTick,
		_lastCapitulationTick: () => _lastCapitulationTick,
		_capitalFallTick: () => _capitalFallTick,
		encirclementPockets: () => encirclementPockets,
		recordControlFade: () =>
			borderFadeEnabled && gameState === "SIMULATING"
				? recordControlFade
				: undefined,
		treatyAlert: () => treatyAlert,
		bombsDisabled: () => bombsDisabled,
		gameTimeDate: () => gameTimeDate,
		gameTimeEnabled: () => gameTimeEnabled,
		_cachedSideUnitCounts: () => _cachedSideUnitCounts,
		_cachedSideSoldierEsts: () => _cachedSideSoldierEsts,
		PERF_TICK_HISTORY_LIMIT: () => PERF_TICK_HISTORY_LIMIT,
		applyLandUnitDamage: () => applyLandUnitDamage,
		flushTerritoryLedger: () => flushTerritoryLedger,
		publishTerritoryLedgerSnapshot: () => publishTerritoryLedgerSnapshot,
		sideSoldiers: () => sideSoldiers,
		rebuildTacticalGrid: () => rebuildTacticalGrid,
		_tacticalGrid: () => _tacticalGrid,
		forEachNeighborCell: () => forEachNeighborCell,
		forEachUnorderedNeighborPair: () => forEachUnorderedNeighborPair,
		dispatchFrontlineWork: () => dispatchFrontlineWork,
		consolidateOverlappingUnits: () => consolidateOverlappingUnits,
		selectAssignedMopUpCountryId: () => selectAssignedMopUpCountryId,
		AI_DESPERATION: () => AI_DESPERATION,
		AI_POSTURE: () => AI_POSTURE,
		countryMetadata: () => countryMetadata,
		_sideMomentumHistory: () => _sideMomentumHistory,
		initialSideSoldiers: () => initialSideSoldiers,
		getKnownEnemyPowerForSide: () => getKnownEnemyPowerForSide,
		_defenderReactionPlan: () => _defenderReactionPlan,
		manualSideManpower: () => manualSideManpower,
		sideRecruitableManpower: () => sideRecruitableManpower,
		soldiersPerUnit: () => soldiersPerUnit,
		AI_MOBILIZATION: () => AI_MOBILIZATION,
		spawnSingleUnit: () => spawnSingleUnit,
		updateGroundFormation: () => updateGroundFormation,
		createGroundFormationUpdater: () => createGroundFormationUpdater,
		evaluateCountryCapitulation: () => evaluateCountryCapitulation,
		capitulateCountry: () => capitulateCountry,
		getActiveHostilePairs: () => getActiveHostilePairs,
		evaluateGlobalConflict: () => evaluateGlobalConflict,
		applyTreaty: () => applyTreaty,
		peaceTreatiesDisabled: () => peaceTreatiesDisabled,
		mapMode: () => mapMode,
		setMapMode: () => setMapMode,
		toggleWeather: () => toggleWeather,
		toggleDayNight: () => toggleDayNight,
		showTreatyOffer: () => showTreatyOffer,
		bombs: () => bombs,
		playExplosionSound: () => playExplosionSound,
		explosions: () => explosions,
		bases: () => bases,
		launchBomb: () => launchBomb,
		getLiveFormationPersonnel: () => getLiveFormationPersonnel,
		importCountrySearch: () => importCountrySearch,
		renderImportCountryCards: () => renderImportCountryCards,
		endTutorial: () => endTutorial,
		tutorialPrevBtn: () => tutorialPrevBtn,
		currentTutorialStep: () => currentTutorialStep,
		updateTutorialUI: () => updateTutorialUI,
		addSideBtn: () => addSideBtn,
		activeSideIndex: () => activeSideIndex,
		rebuildManpowerInputs: () => rebuildManpowerInputs,
		updateSidesUI: () => updateSidesUI,
		ffaToggleBtn: () => ffaToggleBtn,
		ffaMode: () => ffaMode,
		randomWarBtn: () => randomWarBtn,
		randomWarMode: () => randomWarMode,
		updateRandomWarButton: () => updateRandomWarButton,
		triggerRandomWar: () => triggerRandomWar,
		viewModeBtn: () => viewModeBtn,
		viewMode: () => viewMode,
		recalculateAllBounds: () => recalculateAllBounds,
		allianceViewCheckbox: () => allianceViewCheckbox,
		allianceViewEnabled: () => allianceViewEnabled,
		arrowsToggleBtn: () => arrowsToggleBtn,
		battlesToggleBtn: () => battlesToggleBtn,
		showBattleIndicators: () => showBattleIndicators,
		labelsToggleBtn: () => labelsToggleBtn,
		showCountryLabels: () => showCountryLabels,
		countryLabelAnchors: () => countryLabelAnchors,
		citiesToggleBtn: () => citiesToggleBtn,
		showNonCapitalCities: () => showNonCapitalCities,
		warplansToggleBtn: () => warplansToggleBtn,
		showWarPlans: () => showWarPlans,
		setCookie: () => setCookie,
		showWarplansCheckbox: () => showWarplansCheckbox,
		showLabelsCheckbox: () => showLabelsCheckbox,
		showCitiesCheckbox: () => showCitiesCheckbox,
		showBattlesCheckbox: () => showBattlesCheckbox,
		showAllianceCheckbox: () => showAllianceCheckbox,
		noPeaceCheckbox: () => noPeaceCheckbox,
		useSecretSoundsCheckbox: () => useSecretSoundsCheckbox,
		useSecretSounds: () => useSecretSounds,
		setSecretSounds: () => setSecretSounds,
		setupShowMountainsCheckbox: () => setupShowMountainsCheckbox,
		setupDisableMountainsCheckbox: () => setupDisableMountainsCheckbox,
		showMountainsCheckbox: () => showMountainsCheckbox,
		mainDisableMountainsCheckbox: () => mainDisableMountainsCheckbox,
		loadTerrain: () => loadTerrain,
		restartScenarioBtn: () => restartScenarioBtn,
		resetGame: () => resetGame,
		resetBtn: () => resetBtn,
		forcePeaceBtn: () => forcePeaceBtn,
		statusText: () => statusText,
		peaceSelection1: () => peaceSelection1,
		updateLoop: () => updateLoop,
		pauseBtn: () => pauseBtn,
		togglePause: () => togglePause,
		updateSpeedControls: () => updateSpeedControls,
		speedControls: () => speedControls,
		speedInputs: () => speedInputs,
		currentSpeedIndex: () => currentSpeedIndex,
		SPEED_STEPS: () => SPEED_STEPS,
		setSpeed: () => setSpeed,
		customTrackInput: () => customTrackInput,
		loadingStatus: () => loadingStatus,
		loadingOverlay: () => loadingOverlay,
		setCustomTrack: () => setCustomTrack,
		stopBackgroundMusic: () => stopBackgroundMusic,
		initAudio: () => initAudio,
		clearCustomTrackBtn: () => clearCustomTrackBtn,
		presetLowBtn: () => presetLowBtn,
		settingsController: () => settingsController,
		presetDefaultBtn: () => presetDefaultBtn,
		launchBtn: () => launchBtn,
		primeAudio: () => primeAudio,
		initializeEngine: () => initializeEngine,
		saveSkipCheckbox: () => saveSkipCheckbox,
		settingsOverlay: () => settingsOverlay,
		mainMenu: () => mainMenu,
		mapUi: () => mapUi,
		currentScenarioContext: () => currentScenarioContext,
		gameMode: () => gameMode,
		applyLanguage: () => applyLanguage,
		mainSettingsBtn: () => mainSettingsBtn,
		benchmarkBtn: () => benchmarkBtn,
		startBenchmark: () => startBenchmark,
		benchmarkDismissBtn: () => benchmarkDismissBtn,
		benchmarkResults: () => benchmarkResults,
		isPaused: () => isPaused,
		startTutorial: () => startTutorial,
		conquestTutorialSteps: () => conquestTutorialSteps,
		ingameSettingsBtn: () => ingameSettingsBtn,
		closeSettingsBtn: () => closeSettingsBtn,
		playModeBtn: () => playModeBtn,
		choiceModernDay: () => choiceModernDay,
		enterScenarioBtn: () => enterScenarioBtn,
		queuedScenarioAction: () => queuedScenarioAction,
		createScenarioHandler: () => createScenarioHandler,
		scenarioMenuDependencies: () => scenarioMenuDependencies,
		cancelConquestChoice: () => cancelConquestChoice,
		conquestChoiceModal: () => conquestChoiceModal,
		closeReleaseModalBtn: () => closeReleaseModalBtn,
		releaseModal: () => releaseModal,
		cancelCreateBtn: () => cancelCreateBtn,
		createCountryModal: () => createCountryModal,
		brushSizeSlider: () => brushSizeSlider,
		brushSize: () => brushSize,
		brushSizeVal: () => brushSizeVal,
		editingCountryId: () => editingCountryId,
		selectingOverlordForId: () => selectingOverlordForId,
		countryInspector: () => countryInspector,
		map: () => map,
		mapSettingsCancelBtn: () => mapSettingsCancelBtn,
		mapSettingsModal: () => mapSettingsModal,
		mapSettingsApplyBtn: () => mapSettingsApplyBtn,
		mapSettingsNameInput: () => mapSettingsNameInput,
		mapSettingsWidthInput: () => mapSettingsWidthInput,
		mapSettingsHeightInput: () => mapSettingsHeightInput,
		mapSettingsMissilesCheckbox: () => mapSettingsMissilesCheckbox,
		worldWidthDeg: () => worldWidthDeg,
		worldHeightDeg: () => worldHeightDeg,
		mapName: () => mapName,
		missilesEnabled: () => missilesEnabled,
		enableBombsCheckbox: () => enableBombsCheckbox,
		disableBombsCheckbox: () => disableBombsCheckbox,
		getCookie: () => getCookie,
		applyWorldBounds: () => applyWorldBounds,
		customSatelliteUrl: () => customSatelliteUrl,
		customSatelliteImg: () => customSatelliteImg,
		importCountryCancelBtn: () => importCountryCancelBtn,
		importCountryModal: () => importCountryModal,
		leaderboardBtn: () => leaderboardBtn,
		mainMenuBtn: () => mainMenuBtn,
		openLeaderboard: () => openLeaderboard,
		closeLeaderboardBtn: () => closeLeaderboardBtn,
		leaderboardOverlay: () => leaderboardOverlay,
		minimizeSetupBtn: () => minimizeSetupBtn,
		setupPanel: () => setupPanel,
		minimizeStatsBtn: () => minimizeStatsBtn,
		statsPanel: () => statsPanel,
		minimizeStatusBtn: () => minimizeStatusBtn,
		startBtn: () => startBtn,
		startWar: () => startWar,
		quickRestartBtn: () => quickRestartBtn,
		ensurePerfLongTaskObserver: () => ensurePerfLongTaskObserver,
		_perfSamples: () => _perfSamples,
		_perfFrameTimeSum: () => _perfFrameTimeSum,
		_perfFrameCount: () => _perfFrameCount,
		_perfLastTime: () => _perfLastTime,
		_perfPendingFrameEntry: () => _perfPendingFrameEntry,
		getPerfReportData: () => getPerfReportData,
		formatPerfReport: () => formatPerfReport,
		_perfTraceMeasureCount: () => _perfTraceMeasureCount,
		runPerfSuite: () => runPerfSuite,
		formatPerfSuite: () => formatPerfSuite,
		_lastPerfSuite: () => _lastPerfSuite,
		_lastPerfSuiteRuns: () => _lastPerfSuiteRuns,
		perfBaselineStorageKey: () => perfBaselineStorageKey,
		loadPerfBaseline: () => loadPerfBaseline,
		comparePerfSuites: () => comparePerfSuites,
		formatPerfComparison: () => formatPerfComparison,
		cityEditMode: () => cityEditMode,
		editingCityId: () => editingCityId,
		handleCountryClick: () => handleCountryClick,
		getAiOperationsSnapshot: () => getAiOperationsSnapshot,
		invalidateTerritoryLedgerCities: () => invalidateTerritoryLedgerCities,
		cityInspector: () => cityInspector,
		openCityInspector: () => openCityInspector,
		findCityAtLatLng: () => findCityAtLatLng,
		coordsDisplay: () => coordsDisplay,
		isCustomTerrain: () => isCustomTerrain,
		showCountryGradientCheckbox: () => showCountryGradientCheckbox,
		disableCountryGradientCheckbox: () => disableCountryGradientCheckbox,
		disableCountryGradient: () => disableCountryGradient,
		isPainting: () => isPainting,
		lastPaintLatLng: () => lastPaintLatLng,
		paintAt: () => paintAt,
		paintMaskId: () => paintMaskId,
		applyPaintAt: () => applyPaintAt,
		setLoadingThematic: () => setLoadingThematic,
		generatePresetData: () => generatePresetData,
		editorSaveBtn: () => editorSaveBtn,
		editorLoadBtn: () => editorLoadBtn,
		performPresetLoad: () => performPresetLoad,
		editorSaveMultiBtn: () => editorSaveMultiBtn,
		selectedCountryIds: () => selectedCountryIds,
		downloadCountriesZip: () => downloadCountriesZip,
		collectCountryCells: () => collectCountryCells,
		getJSZip: () => getJSZip,
		editorSaveAllZipBtn: () => editorSaveAllZipBtn,
		importScenarioSelect: () => importScenarioSelect,
		lastImportScenarioKey: () => lastImportScenarioKey,
		importScenarioBuffer: () => importScenarioBuffer,
		selectedImportCountryId: () => selectedImportCountryId,
		importCountryCardList: () => importCountryCardList,
		loadScenarioForCountryImportFromUrl: () =>
			loadScenarioForCountryImportFromUrl,
		importScenarioFileInput: () => importScenarioFileInput,
		loadScenarioForCountryImportFromBlob: () =>
			loadScenarioForCountryImportFromBlob,
		importCountryConfirmBtn: () => importCountryConfirmBtn,
		importSingleCountryFromScenario: () => importSingleCountryFromScenario,
		editorLoadZipBtn: () => editorLoadZipBtn,
		parseColorToRGBA: () => parseColorToRGBA,
		godBombBtn: () => godBombBtn,
		godBombActive: () => godBombActive,
		godBombSourceId: () => godBombSourceId,
		godModeBtn: () => godModeBtn,
		getTranslation: () => getTranslation,
		editorToolbox: () => editorToolbox,
		editorExitBtn: () => editorExitBtn,
		editorTestBtn: () => editorTestBtn,
		editorUnclaimBtn: () => editorUnclaimBtn,
		updateRestartVisibility: () => updateRestartVisibility,
		editorPaintBtn: () => editorPaintBtn,
		editorFillBtn: () => editorFillBtn,
		editorTerrainBtn: () => editorTerrainBtn,
		editorPlaceDivisionBtn: () => editorPlaceDivisionBtn,
		brushControls: () => brushControls,
		terrainControls: () => terrainControls,
		animationFrameId: () => animationFrameId,
		unclaimSelectedCountry: () => unclaimSelectedCountry,
		closeInspectorBtn: () => closeInspectorBtn,
		backgroundTickId: () => backgroundTickId,
		frameAccumulator: () => frameAccumulator,
		tickGameTime: () => tickGameTime,
		liveWorldEnabled: () => liveWorldEnabled,
		peaceTimeDayDurationMs: () => peaceTimeDayDurationMs,
		liveWorld: () => liveWorld,
		geopolitics: () => geopolitics,
		onGameDayAdvanced: () => onGameDayAdvanced,
		openSparkWarDrawer: () => openSparkWarDrawer,
		closeSparkWarDrawer: () => closeSparkWarDrawer,
		refreshLiveWorldHud: () => refreshLiveWorldHud,
		performSimulationTick: () => performSimulationTick,
		updateCountryFlag: () => updateCountryFlag,
		mapRuntime: () => mapRuntime,
		isPointInFeature: () => isPointInFeature,
		provinceMap: () => provinceMap,
		getProvinceId: () => getProvinceId,
		clearCellInfluence: () => clearCellInfluence,
		activateCountryMidWar: () => activateCountryMidWar,
		editorCreateBtn: () => editorCreateBtn,
		editorMapSettingsBtn: () => editorMapSettingsBtn,
		editorToolsPage1Btn: () => editorToolsPage1Btn,
		updateEditorToolPage: () => updateEditorToolPage,
		editorToolsPage2Btn: () => editorToolsPage2Btn,
		editorToolsPage3Btn: () => editorToolsPage3Btn,
		editorToolsPage4Btn: () => editorToolsPage4Btn,
		editorToolsPage5Btn: () => editorToolsPage5Btn,
		setupOptions: () => setupOptions,
		_attackers: () => _attackers,
		_defenders: () => _defenders,
		saveCountryLocally: () => saveCountryLocally,
		loadCountryFromPC: () => loadCountryFromPC,
		editorImportCountryBtn: () => editorImportCountryBtn,
		openImportCountryModal: () => openImportCountryModal,
		editorSourceModal: () => editorSourceModal,
		cancelSourceChoice: () => cancelSourceChoice,
		choiceSourceEarth: () => choiceSourceEarth,
		loadCountries: () => loadCountries,
		editorTutorialSteps: () => editorTutorialSteps,
		choiceSourceBlank: () => choiceSourceBlank,
		confirmCreateBtn: () => confirmCreateBtn,
		newCountryNameInput: () => newCountryNameInput,
		newCountryColorInput: () => newCountryColorInput,
		newCountryFlagInput: () => newCountryFlagInput,
		customCountryData: () => customCountryData,
		inspectNameInput: () => inspectNameInput,
		inspectFetchFlagBtn: () => inspectFetchFlagBtn,
		findCodeByName: () => findCodeByName,
		rawGeoJsonData: () => rawGeoJsonData,
		inspectFlagInput: () => inspectFlagInput,
		inspectColorPicker: () => inspectColorPicker,
		inspectColorSwatch: () => inspectColorSwatch,
		inspectPaintBtn: () => inspectPaintBtn,
		inspectPaintCoreBtn: () => inspectPaintCoreBtn,
		inspectAnnexClickBtn: () => inspectAnnexClickBtn,
		annexCountryBtn: () => annexCountryBtn,
		annexCountryInput: () => annexCountryInput,
		annexFeatureToCountry: () => annexFeatureToCountry,
		addAllyBtn: () => addAllyBtn,
		selectingAllyForId: () => selectingAllyForId,
		clearAlliesBtn: () => clearAlliesBtn,
		markAllianceCacheDirty: () => markAllianceCacheDirty,
		openInspector: () => openInspector,
		allianceFlagInput: () => allianceFlagInput,
		getAllianceRootId: () => getAllianceRootId,
		inspectBuffBtn: () => inspectBuffBtn,
		cycleBuffState: () => cycleBuffState,
		BUFF_METADATA: () => BUFF_METADATA,
		cityNameInput: () => cityNameInput,
		cityOwnerSelect: () => cityOwnerSelect,
		cityCapitalCheckbox: () => cityCapitalCheckbox,
		cityMoveBtn: () => cityMoveBtn,
		cityDeleteBtn: () => cityDeleteBtn,
		cityCloseBtn: () => cityCloseBtn,
		editorCityNewBtn: () => editorCityNewBtn,
		editorCityClearBtn: () => editorCityClearBtn,
		playClickSound: () => playClickSound,
		referenceImageUrl: () => referenceImageUrl,
		referenceOverlay: () => referenceOverlay,
		refScale: () => refScale,
		refOpacity: () => refOpacity,
		updateRefHandles: () => updateRefHandles,
		refAboveCheckbox: () => refAboveCheckbox,
		refAboveTerrain: () => refAboveTerrain,
		clearRefHandles: () => clearRefHandles,
		_aiDebugPlans: () => _aiDebugPlans,
		_aiPlanMemory: () => _aiPlanMemory,
		_benchmarkSuppressAutomaticPuppets: () =>
			_benchmarkSuppressAutomaticPuppets,
		_frontIntelBySide: () => _frontIntelBySide,
		_mopUpDeJureCellCache: () => _mopUpDeJureCellCache,
		_planReassessNeeded: () => _planReassessNeeded,
		_proposalReassessTick: () => _proposalReassessTick,
		_sidePrevControlled: () => _sidePrevControlled,
		_sidePrevPosture: () => _sidePrevPosture,
		_sidePrevStrengthRatio: () => _sidePrevStrengthRatio,
		_warOverviewLastUpdate: () => _warOverviewLastUpdate,
		_warOverviewSides: () => _warOverviewSides,
		activeTutorialSet: () => activeTutorialSet,
		advanceTutorial: () => advanceTutorial,
		allocateLargestRemainderQuotas: () => allocateLargestRemainderQuotas,
		applyBroadSetupPosture: () => applyBroadSetupPosture,
		applyPendingBenchmarkForceOverride: () =>
			applyPendingBenchmarkForceOverride,
		biomeMask: () => biomeMask,
		cacheMopUpCell: () => cacheMopUpCell,
		casualtyByAttacker: () => casualtyByAttacker,
		casualtyPanel: () => casualtyPanel,
		cinematicMode: () => cinematicMode,
		clearSideLandPlanSlots: () => clearSideLandPlanSlots,
		clearUnitCommandAssignments: () => clearUnitCommandAssignments,
		compactVariableStrengthFormationsForSide: () =>
			compactVariableStrengthFormationsForSide,
		countryCasualties: () => countryCasualties,
		createArmyFormation: () => createArmyFormation,
		deepClone: () => deepClone,
		DEFAULT_SIDE_COLORS: () => DEFAULT_SIDE_COLORS,
		enablePuppetsCheckbox: () => enablePuppetsCheckbox,
		disablePuppetsCheckbox: () => disablePuppetsCheckbox,
		formatGameDate: () => formatGameDate,
		gameDateDisplay: () => gameDateDisplay,
		gameTimeAccumulatorMs: () => gameTimeAccumulatorMs,
		generals: () => generals,
		generateProvinces: () => generateProvinces,
		currentWar: () => currentWar,
		getActiveConflictStatusTitle: () => getActiveConflictStatusTitle,
		getCountryHoverInfo: () => getCountryHoverInfo,
		getCountryLivePersonnel: () => getCountryLivePersonnel,
		getSideDisplayName: () => getSideDisplayName,
		getSideDisplayDescriptor: () => getSideDisplayDescriptor,
		livePersonnelByCountry: () => livePersonnelByCountry,
		puppetOverlords: () => puppetOverlords,
		peaceStyle: () => peaceStyle,
		worldOccupierMap: () => primaryOccupierMap,
		initialBiomeMaskSnapshot: () => initialBiomeMaskSnapshot,
		initialCitiesSnapshot: () => initialCitiesSnapshot,
		initialCombatants: () => initialCombatants,
		initialCountryMetadataSnapshot: () => initialCountryMetadataSnapshot,
		initialDeJureMapSnapshot: () => initialDeJureMapSnapshot,
		initializeOperationalAiRuntime: () => initializeOperationalAiRuntime,
		initialLandMaskSnapshot: () => initialLandMaskSnapshot,
		initialProvinceMapSnapshot: () => initialProvinceMapSnapshot,
		initialWorldControlMapSnapshot: () => initialWorldControlMapSnapshot,
		invalidateFrontlineField: () => invalidateFrontlineField,
		invalidateWarLifecycleTimers: () => invalidateWarLifecycleTimers,
		loadingBar: () => loadingBar,
		mediaRecorder: () => mediaRecorder,
		playPeaceSound: () => playPeaceSound,
		playCapitulationSound: () => playCapitulationSound,
		playWarAmbiance: () => playWarAmbiance,
		playWarStartSound: () => playWarStartSound,
		rebuildStatsPanel: () => rebuildStatsPanel,
		reconcileOperationalAiLifecycle: () => reconcileOperationalAiLifecycle,
		recordedChunks: () => recordedChunks,
		recruitNeutralMidWar: () => recruitNeutralMidWar,
		releaseCountryPersonnelFromSide: () => releaseCountryPersonnelFromSide,
		removeCountryFormations: () => removeCountryFormations,
		RENDER_LAYERS: () => RENDER_LAYERS,
		reopenConflictSetupAfterWar: () => reopenConflictSetupAfterWar,
		resetOperationalAiRuntime: () => resetOperationalAiRuntime,
		resetSideHostilities: () => resetSideHostilities,
		resetSideInfluenceMaps: () => resetSideInfluenceMaps,
		resetSimulationOptimizationRuntime: () =>
			resetSimulationOptimizationRuntime,
		scheduleCoastalTopologyJob: () => scheduleCoastalTopologyJob,
		scheduleWarLifecycleCallback: () => scheduleWarLifecycleCallback,
		selectEligibleCasualtyAttackers: () => selectEligibleCasualtyAttackers,
		selectMajorityOwnerTransfers: () => selectMajorityOwnerTransfers,
		selectOccupationController: () => selectOccupationController,
		setGameTimeFromInputs: () => setGameTimeFromInputs,
		setUnitFormationPersonnel: () => setUnitFormationPersonnel,
		sideCasualties: () => sideCasualties,
		sideColors: () => sideColors,
		stopWarAmbiance: () => stopWarAmbiance,
		timeDayInput: () => timeDayInput,
		timeMonthInput: () => timeMonthInput,
		timeYearInput: () => timeYearInput,
		treatyMsg: () => treatyMsg,
		tutorialActive: () => tutorialActive,
		unitCountsDiv: () => unitCountsDiv,
		syncWarOverviewSideMember: () => syncWarOverviewSideMember,
		updateFfaSetupUi: () => updateFfaSetupUi,
		updateWarOverview: () => updateWarOverview,
		timeSystemCheckbox: () => timeSystemCheckbox,
		gameTimeDayDurationMs: () => gameTimeDayDurationMs,
		rgbaRe: () => rgbaRe,
		sidesContainer: () => sidesContainer,
		estimateUnitsForCountry: () => estimateUnitsForCountry,
		openReleaseModal: () => openReleaseModal,
		importScenarioCountriesCache: () => importScenarioCountriesCache,
		refHandles: () => refHandles,
		isInsideWorldBoxLatLng: () => isInsideWorldBoxLatLng,
		allyList: () => allyList,
		unilateralExitConflict: () => unilateralExitConflict,
		recruitNewSideMidWar: () => recruitNewSideMidWar,
		inspectFlagPreview: () => inspectFlagPreview,
		releasableListContainer: () => releasableListContainer,
		generatePuppetFlag: () => generatePuppetFlag,
		rebaseSecondaryWarPlanSlotsForSideAppend: () =>
			rebaseSecondaryWarPlanSlotsForSideAppend,
		ensureSideIdentities: () => ensureSideIdentities,
		rebuildHostilityMatrix: () => rebuildHostilityMatrix,
		hostileSidePairs: () => hostileSidePairs,
		sidePairKey: () => sidePairKey,
		findCountrySideIndex: () => findCountrySideIndex,
		prepareEmptySideForNewMembership: () => prepareEmptySideForNewMembership,
		_benchmarkForcePersonnelPerSide: () => _benchmarkForcePersonnelPerSide,
		_benchmarkRestoreSettings: () => _benchmarkRestoreSettings,
		_benchmarkTimeoutId: () => _benchmarkTimeoutId,
		benchmarkStatsEl: () => benchmarkStatsEl,
		_benchmarkResolve: () => _benchmarkResolve,
		_benchmarkReject: () => _benchmarkReject,
		_benchmarkMetadata: () => _benchmarkMetadata,
		_benchmarkUnitsPerSide: () => _benchmarkUnitsPerSide,
		_isBenchmarking: () => _isBenchmarking,
		_isBenchmarkWarmingUp: () => _isBenchmarkWarmingUp,
		perfOverlay: () => perfOverlay,
		_perfBenchmarkEnd: () => _perfBenchmarkEnd,
		COMPILED_SCENARIO_URLS: () => COMPILED_SCENARIO_URLS,
		PERF_COUNTER_DEFAULTS: () => PERF_COUNTER_DEFAULTS,
		_perfLongTaskObserver: () => _perfLongTaskObserver,
		PERF_LONG_TASK_HISTORY_LIMIT: () => PERF_LONG_TASK_HISTORY_LIMIT,
		PERF_MEMORY_HISTORY_LIMIT: () => PERF_MEMORY_HISTORY_LIMIT,
		mapResSelect: () => mapResSelect,
		PERF_FRAME_HISTORY_LIMIT: () => PERF_FRAME_HISTORY_LIMIT,
		PERF_SPIKE_HISTORY_LIMIT: () => PERF_SPIKE_HISTORY_LIMIT,
		PERF_EXCLUSIVE_PHASES: () => PERF_EXCLUSIVE_PHASES,
		_aiTaskForcesBySide: () => _aiTaskForcesBySide,
		_frontlineWorkerPending: () => _frontlineWorkerPending,
		normalizePerfSuiteCases: () => normalizePerfSuiteCases,
		summarizePerfSuiteRuns: () => summarizePerfSuiteRuns,
		recordPerfMemorySample: () => recordPerfMemorySample,
		_planBfsGeneration: () => _planBfsGeneration,
		_planBfsParent: () => _planBfsParent,
		_planBfsQueue: () => _planBfsQueue,
		_planBfsSeen: () => _planBfsSeen,
		operationalUnitPower: () => operationalUnitPower,
		_aiLastOperationsTick: () => _aiLastOperationsTick,
		_aiOperationsDirty: () => _aiOperationsDirty,
		_aiPendingLandingHandoffs: () => _aiPendingLandingHandoffs,
		_aiTaskForceTransitionById: () => _aiTaskForceTransitionById,
		estimateLocalForces: () => estimateLocalForces,
		findLandPathSummary: () => findLandPathSummary,
		getPlanSignature: () => getPlanSignature,
		getSideStrategyProfile: () => getSideStrategyProfile,
		lngDelta: () => lngDelta,
		requestOperationalAiReassessment: () => requestOperationalAiReassessment,
		_coastalLandIndices: () => _coastalLandIndices,
		_coastalTopologyReady: () => _coastalTopologyReady,
		findNearestSeaIdx: () => findNearestSeaIdx,
		findSeaPathSummary: () => findSeaPathSummary,
		operationalLocalRisk: () => operationalLocalRisk,
		_pendingProposalSides: () => _pendingProposalSides,
		_pendingProposalSideSet: () => _pendingProposalSideSet,
		generateAllProposals: () => generateAllProposals,
		generateProposalSteps: () => generateProposalSteps,
		NAVAL_STALL_TICKS: () => NAVAL_STALL_TICKS,
		scoreProposal: () => scoreProposal,
		selectPlans: () => selectPlans,
	},
	{
		primaryOccupierMap: (value) => {
			primaryOccupierMap = value;
		},
		deJureMap: (value) => {
			deJureMap = value;
		},
		_workerBusy: (value) => {
			_workerBusy = value;
		},
		simSpeed: (value) => {
			simSpeed = value;
		},
		currentSpeedIndex: (value) => {
			currentSpeedIndex = value;
		},
		queuedScenarioAction: (value) => {
			queuedScenarioAction = value;
		},
		worldWidthDeg: (value) => {
			worldWidthDeg = value;
		},
		worldHeightDeg: (value) => {
			worldHeightDeg = value;
		},
		rawGeoJsonData: (value) => {
			rawGeoJsonData = value;
		},
		activeTutorialSet: (value) => {
			activeTutorialSet = value;
		},
		biomeMask: (value) => {
			biomeMask = value;
		},
		tutorialActive: (value) => {
			tutorialActive = value;
		},
		_frontlineWorkerPending: (value) => {
			_frontlineWorkerPending = value;
		},
		invisibleBuffsEnabled: (value) => {
			invisibleBuffsEnabled = value;
		},
		sideUids: (value) => {
			sideUids = value;
		},
		_nextSideUid: (value) => {
			_nextSideUid = value;
		},
		hostilityMatrix: (value) => {
			hostilityMatrix = value;
		},
		landMask: (value) => {
			landMask = value;
		},
		_simulationWorldGeneration: (value) => {
			_simulationWorldGeneration = value;
		},
		gridWidth: (value) => {
			gridWidth = value;
		},
		gridHeight: (value) => {
			gridHeight = value;
		},
		_coastalLandIndices: (value) => {
			_coastalLandIndices = value;
		},
		_coastalTopologyReady: (value) => {
			_coastalTopologyReady = value;
		},
		_strategicTargetGeneration: (value) => {
			_strategicTargetGeneration = value;
		},
		_enemyCityCacheGeneration: (value) => {
			_enemyCityCacheGeneration = value;
		},
		_enemyCityCacheSource: (value) => {
			_enemyCityCacheSource = value;
		},
		_enemyCityCandidatesBySide: (value) => {
			_enemyCityCandidatesBySide = value;
		},
		_frontlineWorkerGeneration: (value) => {
			_frontlineWorkerGeneration = value;
		},
		_frontlineTerritoryGeneration: (value) => {
			_frontlineTerritoryGeneration = value;
		},
		_frontlineWorkerPendingField: (value) => {
			_frontlineWorkerPendingField = value;
		},
		_frontlineWorkerPendingLayout: (value) => {
			_frontlineWorkerPendingLayout = value;
		},
		frontlineFieldTick: (value) => {
			frontlineFieldTick = value;
		},
		frontlineDirLat: (value) => {
			frontlineDirLat = value;
		},
		frontlineDirLng: (value) => {
			frontlineDirLng = value;
		},
		provinceMap: (value) => {
			provinceMap = value;
		},
		worldControlMap: (value) => {
			worldControlMap = value;
		},
		_politicalMapRevision: (value) => {
			_politicalMapRevision = value;
		},
		influenceLayer: (value) => {
			influenceLayer = value;
		},
		occupationMap: (value) => {
			occupationMap = value;
		},
		dominantSideMap: (value) => {
			dominantSideMap = value;
		},
		terrainMask: (value) => {
			terrainMask = value;
		},
		riverMask: (value) => {
			riverMask = value;
		},
		_influenceCityGridSource: (value) => {
			_influenceCityGridSource = value;
		},
		_influenceCityGridSourceLength: (value) => {
			_influenceCityGridSourceLength = value;
		},
		_influenceCityGridWorldGeneration: (value) => {
			_influenceCityGridWorldGeneration = value;
		},
		_influenceCoalitionSignature: (value) => {
			_influenceCoalitionSignature = value;
		},
		_influenceFrontierQueued: (value) => {
			_influenceFrontierQueued = value;
		},
		_influenceFrontierWorldGeneration: (value) => {
			_influenceFrontierWorldGeneration = value;
		},
		_influenceFrontierQueue: (value) => {
			_influenceFrontierQueue = value;
		},
		_influenceFrontierCursor: (value) => {
			_influenceFrontierCursor = value;
		},
		_influenceFrontierPriorityQueue: (value) => {
			_influenceFrontierPriorityQueue = value;
		},
		_influenceFrontierPriorityCursor: (value) => {
			_influenceFrontierPriorityCursor = value;
		},
		_territoryLedgerSnapshot: (value) => {
			_territoryLedgerSnapshot = value;
		},
		_cachedP1T: (value) => {
			_cachedP1T = value;
		},
		_cachedP2T: (value) => {
			_cachedP2T = value;
		},
		_cachedSideTerritoryCounts: (value) => {
			_cachedSideTerritoryCounts = value;
		},
		_cachedSideTerritoryPcts: (value) => {
			_cachedSideTerritoryPcts = value;
		},
		_territoryLedgerDecisionTick: (value) => {
			_territoryLedgerDecisionTick = value;
		},
		_territoryLedgerCitiesSource: (value) => {
			_territoryLedgerCitiesSource = value;
		},
		_territoryLedgerCitiesLength: (value) => {
			_territoryLedgerCitiesLength = value;
		},
		_territoryLedgerAppliedCitiesRevision: (value) => {
			_territoryLedgerAppliedCitiesRevision = value;
		},
		_territoryLedgerCitiesRevision: (value) => {
			_territoryLedgerCitiesRevision = value;
		},
		_territoryLedger: (value) => {
			_territoryLedger = value;
		},
		_territoryDecisionPending: (value) => {
			_territoryDecisionPending = value;
		},
		sideInfluenceMaps: (value) => {
			sideInfluenceMaps = value;
		},
		_frontlineLayoutApplyPendingMs: (value) => {
			_frontlineLayoutApplyPendingMs = value;
		},
		_frontlineSlotApplyPendingMs: (value) => {
			_frontlineSlotApplyPendingMs = value;
		},
		_simTickCount: (value) => {
			_simTickCount = value;
		},
		_tickAllCombatants: (value) => {
			_tickAllCombatants = value;
		},
		activeBattles: (value) => {
			activeBattles = value;
		},
		_unitLiveGeneration: (value) => {
			_unitLiveGeneration = value;
		},
		capitalLostCountries: (value) => {
			capitalLostCountries = value;
		},
		_sidePosture: (value) => {
			_sidePosture = value;
		},
		_neutralBorderCacheSignature: (value) => {
			_neutralBorderCacheSignature = value;
		},
		_neutralBorderPolys: (value) => {
			_neutralBorderPolys = value;
		},
		_cachedSideUnitCounts: (value) => {
			_cachedSideUnitCounts = value;
		},
		_cachedSideSoldierEsts: (value) => {
			_cachedSideSoldierEsts = value;
		},
		bombs: (value) => {
			bombs = value;
		},
		currentTutorialStep: (value) => {
			currentTutorialStep = value;
		},
		activeSideIndex: (value) => {
			activeSideIndex = value;
		},
		ffaMode: (value) => {
			ffaMode = value;
		},
		randomWarMode: (value) => {
			randomWarMode = value;
		},
		gameState: setGameState,
		mapMode: (value) => {
			mapMode = value;
		},
		puppetOverlords: (value) => {
			puppetOverlords = value instanceof Map ? value : new Map();
		},
		viewMode: (value) => {
			viewMode = value;
		},
		allianceViewEnabled: (value) => {
			allianceViewEnabled = value;
		},
		showBattleIndicators: (value) => {
			showBattleIndicators = value;
		},
		showCountryLabels: (value) => {
			showCountryLabels = value;
		},
		showNonCapitalCities: (value) => {
			showNonCapitalCities = value;
		},
		showWarPlans: (value) => {
			showWarPlans = value;
		},
		peaceTreatiesDisabled: (value) => {
			peaceTreatiesDisabled = value;
		},
		mountainsEnabled: (value) => {
			mountainsEnabled = value;
		},
		peaceSelection1: (value) => {
			peaceSelection1 = value;
		},
		isPaused: (value) => {
			isPaused = value;
			updateSpeedControls();
		},
		brushSize: (value) => {
			brushSize = value;
		},
		selectingOverlordForId: (value) => {
			selectingOverlordForId = value;
		},
		mapName: (value) => {
			mapName = value;
		},
		missilesEnabled: (value) => {
			missilesEnabled = value;
		},
		bombsDisabled: (value) => {
			bombsDisabled = value;
		},
		customSatelliteUrl: (value) => {
			customSatelliteUrl = value;
		},
		customSatelliteImg: (value) => {
			customSatelliteImg = value;
		},
		_perfSamples: (value) => {
			_perfSamples = value;
		},
		_perfFrameTimeSum: (value) => {
			_perfFrameTimeSum = value;
		},
		_perfFrameCount: (value) => {
			_perfFrameCount = value;
		},
		_perfLastTime: (value) => {
			_perfLastTime = value;
		},
		_perfPendingFrameEntry: (value) => {
			_perfPendingFrameEntry = value;
		},
		_perfTraceMeasureCount: (value) => {
			_perfTraceMeasureCount = value;
		},
		cityEditMode: (value) => {
			cityEditMode = value;
		},
		activeTheaterCities: (value) => {
			activeTheaterCities = value;
		},
		disableCountryGradient: (value) => {
			disableCountryGradient = value;
		},
		isPainting: (value) => {
			isPainting = value;
		},
		lastPaintLatLng: (value) => {
			lastPaintLatLng = value;
		},
		paintMaskId: (value) => {
			paintMaskId = value;
		},
		currentScenarioContext: (value) => {
			currentScenarioContext = value;
		},
		lastImportScenarioKey: (value) => {
			lastImportScenarioKey = value;
		},
		importScenarioBuffer: (value) => {
			importScenarioBuffer = value;
		},
		selectedImportCountryId: (value) => {
			selectedImportCountryId = value;
		},
		godBombActive: (value) => {
			godBombActive = value;
		},
		godBombSourceId: (value) => {
			godBombSourceId = value;
		},
		godModeActive: (value) => {
			godModeActive = value;
		},
		preGodModeState: (value) => {
			preGodModeState = value;
		},
		animationFrameId: (value) => {
			animationFrameId = value;
		},
		backgroundTickId: (value) => {
			backgroundTickId = value;
		},
		frameAccumulator: (value) => {
			frameAccumulator = value;
		},
		simFrameCount: (value) => {
			simFrameCount = value;
		},
		editingCountryId: (value) => {
			editingCountryId = value;
		},
		countryMetadata: (value) => {
			countryMetadata = value;
		},
		gameMode: (value) => {
			gameMode = value;
		},
		_attackers: (value) => {
			_attackers = value;
		},
		_defenders: (value) => {
			_defenders = value;
		},
		isCustomTerrain: (value) => {
			isCustomTerrain = value;
		},
		cities: (value) => {
			cities = value;
		},
		customCountryData: (value) => {
			customCountryData = value;
		},
		selectingAllyForId: (value) => {
			selectingAllyForId = value;
		},
		editingCityId: (value) => {
			editingCityId = value;
		},
		referenceImageUrl: (value) => {
			referenceImageUrl = value;
		},
		referenceOverlay: (value) => {
			referenceOverlay = value;
		},
		refScale: (value) => {
			refScale = value;
		},
		refOpacity: (value) => {
			refOpacity = value;
		},
		refAboveTerrain: (value) => {
			refAboveTerrain = value;
		},
		_aiDebugPlans: (value) => {
			_aiDebugPlans = value;
		},
		_frontIntelBySide: (value) => {
			_frontIntelBySide = value;
		},
		_frontlinePolys: (value) => {
			_frontlinePolys = value;
		},
		_frontlinePolyTick: (value) => {
			_frontlinePolyTick = value;
		},
		_lastCapitulationTick: (value) => {
			_lastCapitulationTick = value;
		},
		_capitalFallTick: (value) => {
			_capitalFallTick = value;
		},
		encirclementPockets: (value) => {
			encirclementPockets = value;
		},
		_sideMomentumHistory: (value) => {
			_sideMomentumHistory = value;
		},
		_sideWarPhase: (value) => {
			_sideWarPhase = value;
		},
		_warOverviewLastUpdate: (value) => {
			_warOverviewLastUpdate = value;
		},
		_warOverviewSides: (value) => {
			_warOverviewSides = value;
		},
		_warPlan: (value) => {
			_warPlan = value;
		},
		adjacencyCache: (value) => {
			adjacencyCache = value;
		},
		bases: (value) => {
			bases = value;
		},
		cinematicMode: (value) => {
			cinematicMode = value;
		},
		explosions: (value) => {
			explosions = value;
		},
		gameTimeAccumulatorMs: (value) => {
			gameTimeAccumulatorMs = value;
		},
		gameTimeEnabled: (value) => {
			gameTimeEnabled = value;
		},
		generals: (value) => {
			generals = value;
		},
		initialBiomeMaskSnapshot: (value) => {
			initialBiomeMaskSnapshot = value;
		},
		initialCitiesSnapshot: (value) => {
			initialCitiesSnapshot = value;
		},
		initialCombatants: (value) => {
			initialCombatants = value;
		},
		initialCountryMetadataSnapshot: (value) => {
			initialCountryMetadataSnapshot = value;
		},
		initialDeJureMapSnapshot: (value) => {
			initialDeJureMapSnapshot = value;
		},
		initialLandMaskSnapshot: (value) => {
			initialLandMaskSnapshot = value;
		},
		initialProvinceMapSnapshot: (value) => {
			initialProvinceMapSnapshot = value;
		},
		initialWorldControlMapSnapshot: (value) => {
			initialWorldControlMapSnapshot = value;
		},
		lastTreatyTick: (value) => {
			lastTreatyTick = value;
		},
		mediaRecorder: (value) => {
			mediaRecorder = value;
		},
		recordedChunks: (value) => {
			recordedChunks = value;
		},
		sideColors: (value) => {
			sideColors = value;
		},
		sides: (value) => {
			sides = value;
		},
		units: (value) => {
			units = value;
		},
		warGraceEndTick: (value) => {
			warGraceEndTick = value;
		},
		gameTimeDate: (value) => {
			gameTimeDate = value;
		},
		importScenarioCountriesCache: (value) => {
			importScenarioCountriesCache = value;
		},
		refHandles: (value) => {
			refHandles = value;
		},
		_benchmarkForcePersonnelPerSide: (value) => {
			_benchmarkForcePersonnelPerSide = value;
		},
		_benchmarkSuppressAutomaticPuppets: (value) => {
			_benchmarkSuppressAutomaticPuppets = value;
		},
		_benchmarkRestoreSettings: (value) => {
			_benchmarkRestoreSettings = value;
		},
		_benchmarkTimeoutId: (value) => {
			_benchmarkTimeoutId = value;
		},
		_benchmarkResolve: (value) => {
			_benchmarkResolve = value;
		},
		_benchmarkReject: (value) => {
			_benchmarkReject = value;
		},
		_benchmarkMetadata: (value) => {
			_benchmarkMetadata = value;
		},
		_benchmarkUnitsPerSide: (value) => {
			_benchmarkUnitsPerSide = value;
		},
		_isBenchmarking: (value) => {
			_isBenchmarking = value;
		},
		_isBenchmarkWarmingUp: (value) => {
			_isBenchmarkWarmingUp = value;
		},
		_perfBenchmarkEnd: (value) => {
			_perfBenchmarkEnd = value;
		},
		_perfLongTaskObserver: (value) => {
			_perfLongTaskObserver = value;
		},
		_lastPerfSuiteRuns: (value) => {
			_lastPerfSuiteRuns = value;
		},
		_lastPerfSuite: (value) => {
			_lastPerfSuite = value;
		},
		color: (val) => {
			/** @type {NodeListOf<HTMLElement>} */ (
				document.querySelectorAll(".loading-status-text")
			).forEach((el) => {
				el.style.color = val;
			});
		},
		width: (val) => {
			updateLoadingText(undefined, val);
		},
		_planBfsGeneration: (value) => {
			_planBfsGeneration = value;
		},
		_planBfsParent: (value) => {
			_planBfsParent = value;
		},
		_planBfsQueue: (value) => {
			_planBfsQueue = value;
		},
		_planBfsSeen: (value) => {
			_planBfsSeen = value;
		},
		_aiLastOperationsTick: (value) => {
			_aiLastOperationsTick = value;
		},
		_aiOperationsDirty: (value) => {
			_aiOperationsDirty = value;
		},
		_aiTaskForcesBySide: (value) => {
			_aiTaskForcesBySide = value;
		},
	},
);

let _territoryDecisionPending = false;
function resetLocalSimulationClock() {
	localSimulationClock.reset();
}
function editSimulation(mutation) {
	return simulationClient.ownsState
		? simulationClient.edit(mutation)
		: mutation();
}
function onControlCellsChanged(indices) {
	influenceLayer?.notifyControlCellsChanged(indices);
}
function onPoliticalMapChanged() {
	influenceLayer?.invalidate(RENDER_LAYERS.STATIC);
}
function isTreatyNoticeVisible() {
	return treatyAlert.style.display !== "none";
}
function onOperationalAiReset() {
	_warOverviewSides = [];
	_warOverviewLastUpdate = -Infinity;
	livePersonnelByCountry.clear();
	resetWarOverviewState(document);
	const panel = document.getElementById("war-desk");
	if (panel) panel.style.display = "none";
}
const conflictPresentation = createConflictPresentation(applicationRuntime);
const presentationScheduler = createPresentationScheduler();
const unitSpatialMirror = null;
let _lastCombatantsHudAt = Number.NEGATIVE_INFINITY;
let _lastCasualtyHudAt = Number.NEGATIVE_INFINITY;
const localSimulationClock = createSimulationClock(
	() => {
		const ended = performSimulationTick();
		simFrameCount++;
		tickGameTime(1000 / 60 / Math.max(simSpeed, 0.01));
		return !ended;
	},
	{ ...LIVE_SIMULATION_CLOCK_OPTIONS, speed: 1, paused: true },
);
const simulationClient = createSimulationClient(applicationRuntime, {
	onEvent: (type, ...args) => {
		if (type === "showTreatyOffer") showTreatyOffer(...args);
		else if (type === "playExplosionSound") {
			let pan = 0;
			const [cellOrLng, lat] = args;
			if (map && Number.isFinite(cellOrLng) && Number.isFinite(lat)) {
				const size = map.getSize?.();
				if (size?.x > 0) {
					const pt = map.latLngToContainerPoint?.(
						mapRuntime.latLng(lat, cellOrLng),
					);
					if (pt && Number.isFinite(pt.x)) {
						pan = Math.max(-0.85, Math.min(0.85, (pt.x / size.x) * 2 - 1));
					}
				}
			}
			playExplosionSound(pan);
		} else if (type === "presentPocketWipe") {
			influenceLayer?.addPocketWipeCallout?.(args[0]);
			playCapitalFallenSound();
			reportPocketWipe(args[0]);
		} else if (type === "presentCapitalFallen") {
			playCapitalFallenSound();
			reportCapitalFallen(args[0]);
		} else if (type === "presentPeaceSettlement") {
			applyPeaceSettlement(args[0]);
		} else if (type === "prepareWarEnd") {
			finishWarRecording(args[0]);
		} else if (type === "onSideWarEnd") {
			handleSideWarEnd(args[0]);
		} else if (type === "onPoliticalMapChanged") onPoliticalMapChanged();
		else {
			if (type === "presentTreatyStart" || type === "presentWarOver") {
				closeBattleInspector();
				newsWarActive = false;
				geopolitics.onWarEnd();
				updateTensionGlobe();
				recordWarInChronicle();
			}
			if (type === "presentCapitulation") reportCapitulation(args[0]);
			conflictPresentation[type]?.(...args);
		}
	},
	onFrame: (frame) => recordTimelapseFrame(frame),
	onSnapshot: () => {
		tickWorldNews();
		influenceLayer?.requestRender(RENDER_LAYERS.DYNAMIC);
		if (gameDateDisplay && gameTimeDate)
			setPresentationText(gameDateDisplay, formatGameDate());
		if (activeInspectedBattle) {
			if (gameState !== "SIMULATING") {
				closeBattleInspector();
			} else {
				const now = performance.now();
				if (now - lastBattleInspectorRefreshMs >= 350) {
					lastBattleInspectorRefreshMs = now;
					renderBattleInspector(activeInspectedBattle, true);
				}
			}
		}
	},
});

// --- Autonomous geopolitics, front-page news and peace conferences -----------------
/** Demilitarized cells from past peace conferences (1 = DMZ); drawn by the map renderer. */
export let dmzMask = null;
/** Active DMZ treaties: `{ a, b, date }` country pairs. */
let dmzTreaties = [];
export const livePersonnelByCountry = new Map();
export let puppetOverlords = new Map();
let pauseOnMajorNews = false;
let worldReactionsEnabled = true;
let newsWarActive = false;
const tensionGlobe = document.getElementById("tension-globe");
const tensionGlobeValue = document.getElementById("tension-globe-value");
const tensionGlobeLevel = document.getElementById("tension-globe-level");

const newspaper = createNewspaper(document, {
	playTelegraph: (major) => playTelegraphSound(major),
	getDateLabel: () => (gameTimeDate ? formatGameDate() : ""),
	getDateObj: () => (gameTimeDate ? { ...gameTimeDate } : null),
	shouldPauseOnMajor: () =>
		pauseOnMajorNews &&
		(gameState === "SIMULATING" || gameState === "LIVE_PEACE"),
	pauseSimulation: () => {
		if (!isPaused) togglePause();
	},
	onPan: (lat, lng) => panToLatLng(lat, lng, 4.8),
});

const countryName = (id) => countryMetadata?.[id - 1]?.name || `Country ${id}`;

function interventionManpower(id) {
	const meta = countryMetadata?.[id - 1];
	const pop = meta?.pop || meta?.basePop || 0;
	return Math.round(Math.min(400_000, Math.max(20_000, pop * 0.004)));
}

const geopolitics = createGeopolitics(applicationRuntime, {
	publish: (item) => newspaper.publish(item),
	lendLease: (aid) => simulationClient.command({ type: "LEND_LEASE", ...aid }),
	intervene: (id, sideIdx) => {
		const joined = simulationClient.joinWar(
			id,
			sideIdx,
			interventionManpower(id),
		);
		if (joined) {
			const relJoined = [];
			for (const relId of collectRelatedPuppetIds(id, applicationRuntime)) {
				if (
					simulationClient.joinWar(
						relId,
						sideIdx,
						liveWorld.estimateStandingManpower(relId),
					)
				) {
					relJoined.push(countryName(relId));
				}
			}
			if (relJoined.length > 0) {
				const lead = relJoined.slice(0, 3).join(", ");
				const extra = relJoined.length > 3 ? ` +${relJoined.length - 3}` : "";
				newspaper.publish({
					kind: "intervention",
					major: false,
					headline: `${lead}${extra} ${relJoined.length === 1 ? "honors" : "honor"} vassal obligations alongside ${countryName(id)}`,
				});
			}
			const w = liveWorld.findWarBySide(sideIdx);
			if (w) liveWorld.syncWarName(w.id);
		}
		return joined;
	},
	getAdjacency: () => {
		if (!adjacencyCache) adjacencyCache = computeAdjacency();
		return adjacencyCache;
	},
	onAlliancesChanged: () => markAllianceCacheDirty(),
	interventionsEnabled: () => worldReactionsEnabled,
	reactionsEnabled: () => worldReactionsEnabled,
});
geopolitics.subscribe(() => updateTensionGlobe());

export const liveWorldEnabled = true;
export let peaceStyle = "balanced";
const peaceTimeDayDurationMs = 850;
let _sparkWarDrawerOpen = false;
let _suppressOpeningCrisis = false;
/** War ID currently drilled into full War Overview; `null` keeps compact World Affairs open. */
let _warDetailsOpenId = null;
let showAllWars = false;
/** In-flight silent background WASM warmup promise so the first war never shows a loading screen. */
let _wasmWarmupPromise = null;
/** @type {Array<Array<any>> | null} */
let _pendingConcurrentDraft = null;
let _pendingConcurrentActiveSlot = 0;
let _liveHudLastSig = "";
let _lastWarAffairsRenderMs = 0;

function formatCompactForce(value) {
	const n = Math.max(0, Math.round(Number(value) || 0));
	if (n >= 999_500) {
		const m = n / 1_000_000;
		return `${m >= 10 ? m.toFixed(1) : m.toFixed(2)}M`;
	}
	if (n >= 1_000) {
		const k = n / 1_000;
		return `${k >= 100 ? Math.round(k) : k.toFixed(1)}K`;
	}
	return String(n);
}

function formatWarDurationDays(days) {
	const d = Math.max(1, Math.round(days || 1));
	const months = Math.floor(d / 30);
	const rem = d % 30;
	if (months > 0 && rem > 0) return `${months}m ${rem}d`;
	if (months > 0) return `${months}m`;
	return `Day ${d}`;
}

/** Silently pre-warm the resident persistent WASM worker in peacetime with zero loading overlay. */
async function ensurePersistentWasmReady() {
	if (simulationClient.active) return true;
	if (_wasmWarmupPromise) return _wasmWarmupPromise;
	_wasmWarmupPromise = (async () => {
		try {
			if (!worldControlMap?.length || !(gridWidth > 0) || !(gridHeight > 0)) {
				return false;
			}
			ensureSideInfluenceMaps();
			await simulationClient.start();
			if (!isCustomTerrain) {
				simulationClient.preloadPeaceGeodata?.();
			}
			simulationClient.syncControls();
			return simulationClient.active;
		} catch (err) {
			console.warn("Background WASM warmup deferred:", err);
			return false;
		} finally {
			_wasmWarmupPromise = null;
		}
	})();
	return _wasmWarmupPromise;
}

const liveWorld = createLiveWorld(applicationRuntime, {
	onSparkWar: (crisis) => {
		launchLiveWarFromPair(crisis.aggressorId, crisis.targetId, {
			isAutonomous: true,
			reason: crisis.reason,
			borderLat: crisis.borderLat,
			borderLng: crisis.borderLng,
		});
		return true;
	},
	onLaunchUprising: (crisis) => {
		launchSeparatistUprising(crisis);
		return true;
	},
	onIntegrateRegion: ({ ownerId, origId }) => {
		if (simulationClient.active) {
			simulationClient.setDeJureRegion(ownerId, origId, ownerId);
		}
		if (influenceLayer) {
			influenceLayer._gridDirty = true;
			influenceLayer.invalidate?.(RENDER_LAYERS.ALL);
		}
		if (
			editingCountryId > 0 &&
			(editingCountryId === ownerId || editingCountryId === origId) &&
			countryInspector?.style?.display !== "none"
		) {
			openInspector(editingCountryId);
		}
	},
	onPublishNews: (item) => newspaper.publish(item),
	onBumpTension: (delta) => geopolitics.bump(delta),
	onDecayTension: (days, crisisCount, warCount) =>
		geopolitics.decayPeacetime(days, crisisCount, warCount),
	onChange: () => {
		refreshLiveWorldHud();
	},
});

function onGameDayAdvanced() {
	if (!liveWorldEnabled || gameMode !== "CONQUEST" || godModeActive) return;
	if (gameState !== "LIVE_PEACE" && gameState !== "SIMULATING") return;
	liveWorld.advanceDay();
}

function makeCountryEntry(countryId) {
	const meta = countryMetadata?.[countryId - 1];
	if (!meta) return null;
	return {
		id: countryId,
		name: meta.name,
		color: meta.color,
		role: "OFFENSE",
		strategy: "BALANCED",
		buffState: meta.buffState || "none",
		overlordId: meta.overlordId || null,
	};
}

function panToLatLng(lat, lng, targetZoom = 4.6) {
	if (!map || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
	const z = Math.max(map.getZoom?.() || 3, targetZoom);
	if (typeof map.setView === "function") {
		map.setView([lat, lng], Math.min(z, 6.2));
	}
}

function panToWar(war) {
	if (!war) return;
	if (Number.isFinite(war.borderLat) && Number.isFinite(war.borderLng)) {
		panToLatLng(war.borderLat, war.borderLng, 4.4);
		return;
	}
	for (const s of war.sideIndices || []) {
		const first = sides[s]?.[0];
		if (first?.id) {
			panToCountry(first.id);
			return;
		}
	}
}

function ensureSideSlotReady(sideIdx) {
	while (sides.length <= sideIdx) {
		sides.push([]);
	}
	while (sideColors.length <= sideIdx) {
		sideColors.push(
			DEFAULT_SIDE_COLORS[sideColors.length % DEFAULT_SIDE_COLORS.length],
		);
	}
	while (sideUids.length <= sideIdx) {
		sideUids.push(_nextSideUid++);
	}
	if (!sideUids[sideIdx]) {
		sideUids[sideIdx] = _nextSideUid++;
	}
}

function ensureWarOverviewSideEntry(sideIdx) {
	const uid = sideUids[sideIdx];
	let entry = _warOverviewSides.find((e) => e?.uid === uid);
	const list = sides[sideIdx] || [];
	const desc = getSideDisplayDescriptor(sideIdx, list);
	const mapped = list.map((c) => ({
		id: c.id,
		name: c.name,
		color: c.color,
		initialIndustry: latestCountryStats.get(c.id)?.industry ?? 100,
	}));
	if (!entry) {
		entry = {
			uid,
			name: desc.name,
			color: sideColors[sideIdx] || list[0]?.color || "#c6a15b",
			countries: mapped,
		};
		_warOverviewSides.push(entry);
	} else {
		entry.name = desc.name;
		entry.countries = mapped;
	}
}

async function launchLiveWarInPlace(sideCountryLists, opts = {}) {
	const rawLists = (sideCountryLists || [])
		.map((list) => (list || []).filter((c) => c?.id > 0))
		.filter((list) => list.length > 0);
	if (rawLists.length < 2) return false;

	const { sides: cleanedLists, added: autoPuppetJoins } =
		expandPuppetCoalitions(rawLists, applicationRuntime, {
			makeEntry: (cid) => makeCountryEntry(cid),
		});
	const autoJoinById = new Map(
		autoPuppetJoins.map((entry) => [entry.id, entry]),
	);

	const ready = await ensurePersistentWasmReady();
	if (!ready) return false;

	const slots = liveWorld.allocateWarSides(cleanedLists.length);
	if (!slots || slots.length < cleanedLists.length) return false;

	ensureSideInfluenceMaps();
	for (const s of slots) {
		ensureSideSlotReady(s);
		sides[s] = [];
	}
	for (let i = 0; i < slots.length; i++) {
		for (let j = i + 1; j < slots.length; j++) {
			simulationClient.setHostile(slots[i], slots[j], true);
		}
	}

	const initialList = [];
	/** @type {Array<{ id: number, sponsorId: number, role: "subject" | "overlord" }>} */
	const joinedPuppets = [];
	let populatedSides = 0;
	for (let i = 0; i < cleanedLists.length; i++) {
		const s = slots[i];
		let joinedOnSide = 0;
		for (const c of cleanedLists[i]) {
			const ok = simulationClient.joinWar(
				c.id,
				s,
				liveWorld.estimateStandingManpower(c.id),
			);
			if (ok) {
				joinedOnSide++;
				initialList.push({
					id: c.id,
					name: c.name || countryName(c.id),
					sideIndex: s,
				});
				const autoMeta = autoJoinById.get(c.id);
				if (autoMeta) joinedPuppets.push(autoMeta);
			}
		}
		if (joinedOnSide > 0) populatedSides++;
	}
	if (populatedSides < 2) {
		let failMask = 0;
		for (const s of slots) failMask |= 1 << s;
		simulationClient.settleWarSides(failMask, 2, -1);
		return false;
	}

	const wasPeace = gameState !== "SIMULATING";
	gameState = "SIMULATING";
	isPaused = false;
	newsWarActive = true;
	document.body.classList.add("conflict-active");
	for (const s of slots) {
		ensureWarOverviewSideEntry(s);
	}

	const bInfo =
		opts.borderLat != null && opts.borderLng != null
			? { lat: opts.borderLat, lng: opts.borderLng }
			: liveWorld.getBorderInfo(cleanedLists[0][0].id, cleanedLists[1][0].id);

	if (!opts.isAutonomous) showAllWars = false;
	const war = liveWorld.registerWar({
		sideIndices: slots,
		flashpointId: opts.flashpointId || null,
		isAutonomous: Boolean(opts.isAutonomous),
		startDate: formatGameDate(),
		startTick: _simTickCount,
		colorA: sideColors[slots[0]],
		colorB: sideColors[slots[1]],
		initialCombatants: initialList,
		borderLat: bInfo?.lat ?? null,
		borderLng: bInfo?.lng ?? null,
	});

	// Keep every world city visible instead of hiding peaceful nations' cities.
	activeTheaterCities = cities || [];

	if (wasPeace) {
		geopolitics.onWarStart();
		startWarRecording();
		if (speedControls) speedControls.style.display = "flex";
		if (gameDateDisplay && gameTimeEnabled)
			gameDateDisplay.style.display = "block";
	} else {
		geopolitics.bump(2.8);
	}

	const released = releaseDemilitarizedZones(
		dmzMask,
		worldControlMap,
		dmzTreaties,
		sideOfCountry,
		(a, b) => Boolean(areSidesHostile(a, b)),
	);
	dmzTreaties = released.kept;
	if (released.cleared) influenceLayer?.invalidate?.(RENDER_LAYERS.ALL);

	const descA = getSideDisplayDescriptor(slots[0], sides[slots[0]]);
	const descB = getSideDisplayDescriptor(slots[1], sides[slots[1]]);
	const headline =
		slots.length === 2
			? `${descA.name} ${conjugateSideVerb(descA, "declares", "declare")} war on ${descB.name}`
			: `War erupts between ${slots.length} rival powers`;
	newspaper.publish({
		kind: "war-declared",
		image: "war-declared",
		major: true,
		lat: bInfo?.lat,
		lng: bInfo?.lng,
		headline,
		subhead:
			slots.length === 2
				? opts.reason
					? `${opts.reason}. Columns cross the frontier as ${descB.name} ${conjugateSideVerb(descB, "mobilizes", "mobilize")} ${descB.pronounPossessive} reserves.`
					: `Columns roll toward the border as ${descB.name} ${conjugateSideVerb(descB, "mobilizes", "mobilize")} ${descB.pronounPossessive} reserves.`
				: "Multiple nations mobilize simultaneously along contested borders.",
	});
	if (joinedPuppets.length > 0) {
		/** @type {Map<number, string[]>} */
		const bySponsor = new Map();
		for (const jp of joinedPuppets) {
			let list = bySponsor.get(jp.sponsorId);
			if (!list) {
				list = [];
				bySponsor.set(jp.sponsorId, list);
			}
			list.push(countryName(jp.id));
		}
		for (const [sponsorId, names] of bySponsor.entries()) {
			const lead = names.slice(0, 3).join(", ");
			const extra = names.length > 3 ? ` +${names.length - 3}` : "";
			newspaper.publish({
				kind: "intervention",
				major: false,
				lat: bInfo?.lat,
				lng: bInfo?.lng,
				headline: `${lead}${extra} ${names.length === 1 ? "joins" : "join"} ${countryName(sponsorId)} in the war`,
			});
		}
	}

	if (forcePeaceBtn) forcePeaceBtn.style.display = "block";
	if (godBombBtn) godBombBtn.style.display = "block";
	if (quickRestartBtn) quickRestartBtn.style.display = "block";
	if (typeof rebuildStatsPanel === "function") rebuildStatsPanel();
	const warDeskEl = document.getElementById("war-desk");
	if (warDeskEl) warDeskEl.style.display = "flex";
	influenceLayer?.setLiveWorldOverlay?.(liveWorld);
	simulationClient.syncControls();
	updateSpeedControls();
	updateTensionGlobe();
	refreshLiveWorldHud(true);
	if (_warDetailsOpenId != null) updateWarOverview(true);
	influenceLayer?.invalidate?.(RENDER_LAYERS.ALL);
	if (animationFrameId === null && !document.hidden) {
		animationFrameId = requestAnimationFrame(updateLoop);
	}
	return Boolean(war);
}

async function launchConcurrentWar(countriesA, countriesB, opts = {}) {
	return launchLiveWarInPlace([countriesA, countriesB], opts);
}

async function launchLiveWarFromPair(aggressorId, targetId, opts = {}) {
	const entryA = makeCountryEntry(aggressorId);
	const entryB = makeCountryEntry(targetId);
	if (!entryA || !entryB) return false;
	return launchLiveWarInPlace([[entryA], [entryB]], opts);
}

/**
 * Re-spawn an annexed nation on its unintegrated `de_jure` heartland and launch an
 * independence war against its occupier (even if the occupier is already fighting elsewhere).
 */
async function launchSeparatistUprising(crisis) {
	const rebelId = crisis?.aggressorId | 0;
	const occupierId = crisis?.targetId | 0;
	if (!(rebelId > 0) || !(occupierId > 0) || rebelId === occupierId) {
		return false;
	}
	if (!worldControlMap?.length || !deJureMap?.length) return false;

	const len = Math.min(worldControlMap.length, deJureMap.length);
	let claimed = 0;
	for (let i = 0; i < len; i++) {
		if (landMask && landMask[i] === 0) continue;
		if (worldControlMap[i] === occupierId && deJureMap[i] === rebelId) {
			worldControlMap[i] = rebelId;
			if (landMask) landMask[i] = 2;
			claimed++;
		}
	}
	if (claimed < 8) return false;

	// Restore cities inside the rebel heartland and clear any leftover vassalage
	for (const city of cities || []) {
		if (!city) continue;
		const cIdx = getGridIndex(city.lat, city.lng);
		if (cIdx >= 0 && worldControlMap[cIdx] === rebelId) {
			city.ownerId = rebelId;
			city.sovereignId = rebelId;
		}
	}
	const rebelMeta = countryMetadata?.[rebelId - 1];
	if (rebelMeta) rebelMeta.overlordId = null;
	puppetOverlords.delete(rebelId);
	markAllianceCacheDirty();
	influenceLayer?.setDiplomacyOverlay?.(puppetOverlords);
	influenceLayer?._glRenderer?.setDiplomacyOverlay?.(puppetOverlords);
	recalculateAllBounds(true);

	const ready = await ensurePersistentWasmReady();
	if (!ready) return false;
	simulationClient.claimUprisingCells(rebelId, occupierId);

	const occSideIdx = sides.findIndex((s) =>
		(s || []).some((c) => c?.id === occupierId),
	);
	if (occSideIdx < 0) {
		const started = await launchLiveWarFromPair(rebelId, occupierId, {
			isAutonomous: true,
			reason: `${countryName(rebelId)} War of Independence`,
			borderLat: crisis.borderLat,
			borderLng: crisis.borderLng,
		});
		if (started) {
			newspaper.publish({
				kind: "war-declared",
				image: "war-declared",
				major: true,
				lat: crisis.borderLat,
				lng: crisis.borderLng,
				headline: `Uprising in ${countryName(rebelId)}: Independence forces rise against ${countryName(occupierId)}`,
				subhead:
					"Partisans seize unintegrated core cities and proclaim a restored republic.",
			});
		}
		return started;
	}

	// Occupier is already fighting another war: put rebels on a fresh hostile side slot
	// (or join an existing hostile side if all 8 slots are occupied).
	const freeSlots = liveWorld.getFreeSideSlots();
	let rebelSideIdx = -1;
	let createdFreshSlot = false;
	if (freeSlots.length > 0) {
		rebelSideIdx = freeSlots[0];
		ensureSideInfluenceMaps();
		ensureSideSlotReady(rebelSideIdx);
		sides[rebelSideIdx] = [];
		simulationClient.setHostile(rebelSideIdx, occSideIdx, true);
		createdFreshSlot = true;
	} else {
		for (let s = 0; s < sides.length; s++) {
			if (
				s !== occSideIdx &&
				sides[s]?.length &&
				areSidesHostile(s, occSideIdx)
			) {
				rebelSideIdx = s;
				break;
			}
		}
	}
	if (rebelSideIdx < 0) return false;

	const ok = simulationClient.joinWar(
		rebelId,
		rebelSideIdx,
		Math.max(25_000, liveWorld.estimateStandingManpower(rebelId)),
	);
	if (!ok) return false;
	ensureWarOverviewSideEntry(rebelSideIdx);
	if (createdFreshSlot) {
		liveWorld.registerWar({
			name: `${countryName(rebelId)} Independence War`,
			sideIndices: [rebelSideIdx, occSideIdx],
			isAutonomous: true,
			startDate: formatGameDate(),
			startTick: _simTickCount,
			colorA: sideColors[rebelSideIdx],
			colorB: sideColors[occSideIdx],
			initialCombatants: [
				{ id: rebelId, name: countryName(rebelId), sideIndex: rebelSideIdx },
				{
					id: occupierId,
					name: countryName(occupierId),
					sideIndex: occSideIdx,
				},
			],
			borderLat: crisis.borderLat,
			borderLng: crisis.borderLng,
		});
	} else {
		const w = liveWorld.findWarBySide(rebelSideIdx);
		if (w) liveWorld.syncWarName(w.id);
	}
	geopolitics.bump(3.5);
	newspaper.publish({
		kind: "war-declared",
		image: "war-declared",
		major: true,
		lat: crisis.borderLat,
		lng: crisis.borderLng,
		headline: `Uprising in ${countryName(rebelId)} opens a second front against ${countryName(occupierId)}`,
		subhead:
			"With occupation forces stretched abroad, liberation divisions seize the homeland.",
	});
	liveWorld.markGeographyDirty();
	if (influenceLayer) {
		influenceLayer._gridDirty = true;
		influenceLayer._labelsDirty = true;
		influenceLayer.invalidate?.(RENDER_LAYERS.ALL);
	}
	refreshLiveWorldHud(true);
	return true;
}

function handleSideWarEnd({ treatyType = 1, winnerSide = -1, sideMask = 0 }) {
	const mask = sideMask & 0xff;
	if (!mask) return;
	const war = liveWorld.findWarByMask(mask);
	const settledUids = new Set();
	for (let s = 0; s < sideUids.length; s++) {
		if ((mask & (1 << s)) !== 0 && sideUids[s]) settledUids.add(sideUids[s]);
	}
	const hadActiveSides = sides.some(
		(list, s) => (mask & (1 << s)) !== 0 && (list?.length || 0) > 0,
	);
	if (!war && !hadActiveSides) return;

	const warTitle = war?.name || getActiveConflictStatusTitle() || "Conflict";
	const shouldFinalizeTimelapse =
		Boolean(currentWar) && (liveWorld.getActiveWars().length <= 1 || !war);
	if (shouldFinalizeTimelapse) {
		finishWarRecording({ treatyType, winnerSide });
	}

	const res = simulationClient.settleWarSides(mask, treatyType, winnerSide);
	let treatyHeadline = `Armistice ends ${warTitle}`;
	let treatySubhead = "The guns fall silent and borders normalize.";
	if (res?.settlement) {
		for (const cl of res.settlement.clauses || []) {
			if (cl.type === "cede" && cl.loser > 0 && cl.winner > 0) {
				liveWorld.recordDynamicClaim(cl.loser, cl.winner, cl.regionNames || []);
			}
		}
		applyPeaceSettlement({
			settlement: res.settlement,
			treatyType,
			winnerSide,
		});
		const lead =
			res.settlement.clauses.find((c) => c.type === "annex")?.winner ||
			res.settlement.clauses.find((c) => c.type === "puppet")?.overlord ||
			res.settlement.clauses.find((c) => c.type === "cede")?.winner ||
			0;
		const city = lead ? capitalCityName(lead) : null;
		treatyHeadline = city
			? `Treaty of ${city}`
			: treatyType === 3
				? `Armistice (${warTitle})`
				: `Peace ends ${warTitle}`;
		treatySubhead =
			describeClausesSummarized(res.settlement.clauses, countryName, 2).text ||
			treatySubhead;
	} else {
		geopolitics.notify("peaceSigned");
		newspaper.publish({
			kind: "peace",
			image: "peace-treaty",
			major: true,
			headline: treatyHeadline,
			subhead: treatySubhead,
		});
	}

	if (shouldFinalizeTimelapse) {
		recordWarInChronicle();
	}

	_warOverviewSides = _warOverviewSides.filter(
		(entry) => !settledUids.has(entry?.uid),
	);

	if (war) {
		if (_warDetailsOpenId === war.id) {
			_warDetailsOpenId = null;
		}
		liveWorld.unregisterWar(war.id, {
			combatants: res?.combatants,
			headline: treatyHeadline,
			subhead: treatySubhead,
			date: formatGameDate(),
			truceDays: treatyType === 1 ? 330 : 240,
			recoveryDays: treatyType === 1 ? 105 : 70,
			reason: treatyHeadline,
		});
	} else {
		liveWorld.markGeographyDirty();
	}
	geopolitics.bump(-6);
	liveWorld.rebuildGarrisons();

	const remainingWars = liveWorld.getActiveWars();
	const remainingSides = res?.remainingSides || 0;
	if (remainingSides > 0 || remainingWars.length > 0) {
		activeTheaterCities = cities || [];
		if (typeof rebuildStatsPanel === "function") rebuildStatsPanel();
		refreshLiveWorldHud(true);
		if (_warDetailsOpenId != null) updateWarOverview(true);
		updateTensionGlobe();
		influenceLayer?.invalidate?.(RENDER_LAYERS.ALL);
		return;
	}

	// Last war settled: flow smoothly back into live peacetime without freezing the world!
	_warDetailsOpenId = null;
	closeBattleInspector();
	setTreatyAlertVisible(false);
	newsWarActive = false;
	geopolitics.onWarEnd();
	stopWarAmbiance();
	gameState = "LIVE_PEACE";
	document.body.classList.remove("conflict-active");
	sides = [[], []];
	_attackers = sides[0];
	_defenders = sides[1];
	activeSideIndex = 0;
	activeTheaterCities = cities || [];
	_warOverviewSides = [];
	_warOverviewLastUpdate = -Infinity;
	if (statsPanel) statsPanel.style.display = "none";
	if (casualtyPanel) casualtyPanel.style.display = "none";
	if (forcePeaceBtn) forcePeaceBtn.style.display = "none";
	if (godBombBtn) {
		godBombBtn.style.display = "none";
		godBombActive = false;
	}
	if (speedControls) speedControls.style.display = "flex";
	if (gameDateDisplay && gameTimeEnabled)
		gameDateDisplay.style.display = "block";
	const warDeskEl = document.getElementById("war-desk");
	if (warDeskEl) warDeskEl.style.display = "flex";
	simulationClient.syncControls();
	updateReplayButton();
	updateTensionGlobe();
	updateSpeedControls();
	refreshLiveWorldHud(true);
	influenceLayer?.invalidate?.(RENDER_LAYERS.ALL);
	if (!document.hidden && animationFrameId === null) {
		animationFrameId = requestAnimationFrame(updateLoop);
	}
}

function renderConcurrentDraftBanner() {
	const banner = document.getElementById("setup-concurrent-banner");
	if (!banner) return;
	if (!_sparkWarDrawerOpen || !_pendingConcurrentDraft) {
		banner.hidden = true;
		banner.textContent = "";
		return;
	}
	const [aList, bList] = _pendingConcurrentDraft;
	const aText = aList.length
		? aList.map((c) => c.name).join(", ")
		: "click a neutral nation";
	const bText = bList.length
		? bList.map((c) => c.name).join(", ")
		: "click an opponent";
	const activeLabel = _pendingConcurrentActiveSlot === 0 ? "Side A" : "Side B";
	const pickABtn = el("button", {
		className: "wa-mini-action",
		text: _pendingConcurrentActiveSlot === 0 ? "● Pick A" : "Pick A",
		attrs: { type: "button" },
	});
	pickABtn.onclick = () => {
		_pendingConcurrentActiveSlot = 0;
		renderConcurrentDraftBanner();
	};
	const pickBBtn = el("button", {
		className: "wa-mini-action",
		text: _pendingConcurrentActiveSlot === 1 ? "● Pick B" : "Pick B",
		attrs: { type: "button" },
	});
	pickBBtn.onclick = () => {
		_pendingConcurrentActiveSlot = 1;
		renderConcurrentDraftBanner();
	};
	const launchBtnEl = el("button", {
		className: "wa-mini-action wa-mini-action--spark",
		text: "Launch War",
		attrs: {
			type: "button",
			disabled: !(aList.length > 0 && bList.length > 0),
		},
	});
	launchBtnEl.onclick = () => {
		startWar();
	};
	banner.hidden = false;
	banner.replaceChildren(
		el("div", {
			text: `Concurrent war draft (${liveWorld.getFreeSideSlots().length} free slots) — picking ${activeLabel}:`,
		}),
		el("div", {
			text: `A: ${aText}  |  B: ${bText}`,
			style: { marginTop: "3px", fontWeight: "600" },
		}),
		el(
			"div",
			{
				style: {
					display: "flex",
					gap: "5px",
					marginTop: "6px",
					flexWrap: "wrap",
				},
			},
			pickABtn,
			pickBBtn,
			launchBtnEl,
		),
	);
	if (startBtn) {
		startBtn.disabled = !(aList.length > 0 && bList.length > 0);
	}
}

function openSparkWarDrawer({ preselectCountryId = 0 } = {}) {
	if (gameMode !== "CONQUEST" || godModeActive) return;
	const freeSlots = liveWorld.getFreeSideSlots();
	if (gameState === "SIMULATING" && freeSlots.length < 2) {
		if (statusText) {
			statusText.innerText = `All ${MAX_SIDES} war side slots are in use — wait for a peace treaty`;
		}
		return;
	}
	_sparkWarDrawerOpen = true;
	const closeBtn = document.getElementById("close-setup-drawer-btn");
	if (closeBtn) closeBtn.hidden = false;
	if (gameState === "SIMULATING") {
		_pendingConcurrentDraft = [[], []];
		_pendingConcurrentActiveSlot = 0;
		if (preselectCountryId > 0) {
			const entry = makeCountryEntry(preselectCountryId);
			if (entry && sideOfCountry(preselectCountryId) < 0) {
				_pendingConcurrentDraft[0].push(entry);
				_pendingConcurrentActiveSlot = 1;
			}
		}
		renderConcurrentDraftBanner();
	} else {
		_pendingConcurrentDraft = null;
		renderConcurrentDraftBanner();
		if (preselectCountryId > 0) {
			const entry = makeCountryEntry(preselectCountryId);
			if (entry) {
				sides = [[entry], []];
				_attackers = sides[0];
				_defenders = sides[1];
				activeSideIndex = 1;
				updateSidesUI();
			}
		}
	}
	if (setupPanel) {
		setupPanel.style.display = "flex";
		const fp = findFlashpoint(activeFlashpoint);
		document.getElementById("briefing-bar").hidden = !fp;
		setupPanel.querySelector(".experiment-kicker").textContent = fp
			? formatGameDate()
			: "Plan your conflict";
		document.getElementById("experiment-setup-title").textContent = fp
			? fp.title.replace(/ \d{4}$/, "")
			: "Conflict setup";
		setupPanel.classList.remove("minimized");
		minimizeSetupBtn.innerText = "−";
	}
	const hudMenu = document.getElementById("hud-menu");
	if (hudMenu) hudMenu.removeAttribute("open");
}

function closeSparkWarDrawer() {
	if (!_sparkWarDrawerOpen) return;
	_sparkWarDrawerOpen = false;
	document.getElementById("briefing-bar").hidden = true;
	_pendingConcurrentDraft = null;
	renderConcurrentDraftBanner();
	const closeBtn = document.getElementById("close-setup-drawer-btn");
	if (closeBtn) closeBtn.hidden = true;
	if (
		setupPanel &&
		(gameState === "LIVE_PEACE" || gameState === "SIMULATING")
	) {
		setupPanel.style.display = "none";
	}
}

function syncPaceSelectInputs(nextPace) {
	const settingsSel = /** @type {HTMLSelectElement | null} */ (
		document.getElementById("live-world-pace-select")
	);
	if (settingsSel && settingsSel.value !== nextPace) {
		settingsSel.value = nextPace;
	}
}

function syncPeaceStyleInputs(nextStyle) {
	peaceStyle = normalizePeaceStyle(nextStyle, "balanced");
	const settingsSel = /** @type {HTMLSelectElement | null} */ (
		document.getElementById("peace-style-select")
	);
	if (settingsSel && settingsSel.value !== peaceStyle) {
		settingsSel.value = peaceStyle;
	}
}

function updateLiveTopBarMeta(activeWars, crises, inspectedWar) {
	if (!unitCountsDiv) return;
	const disp = document.getElementById("unit-counts-display");
	const labelSpan = unitCountsDiv.querySelector("[data-i18n='UNITS']");
	unitCountsDiv.style.display = "block";
	if (inspectedWar) {
		const counts = (inspectedWar.sideIndices || []).map((s) =>
			formatInteger(_cachedSideUnitCounts[s] || 0),
		);
		if (disp) setPresentationText(disp, counts.join(" vs "));
		if (labelSpan instanceof HTMLElement) labelSpan.style.display = "";
		return;
	}
	const parts = [];
	if (activeWars.length > 0) {
		parts.push(
			`${activeWars.length} ACTIVE ${activeWars.length === 1 ? "WAR" : "WARS"}`,
		);
	} else {
		parts.push("AT PEACE");
	}
	if (crises.length > 0) {
		parts.push(`${crises.length} ${crises.length === 1 ? "CRISIS" : "CRISES"}`);
	}
	if (disp) setPresentationText(disp, parts.join(" · "));
	if (labelSpan instanceof HTMLElement) labelSpan.style.display = "none";
}

function getCompactWarMetrics(war) {
	const indices = war.sideIndices || [];
	const cells = [];
	const forces = [];
	let totalCells = 0;
	for (const s of indices) {
		let sideCells = 0;
		let sideForce = 0;
		for (const c of sides[s] || []) {
			if (!(c?.id > 0)) continue;
			const st = latestCountryStats.get(c.id);
			sideCells += st?.occupied ?? st?.controlled ?? 0;
			sideForce += livePersonnelByCountry.get(c.id) || 0;
		}
		if (sideForce <= 0) sideForce = Math.max(0, sideSoldiers[s] || 0);
		cells.push(sideCells);
		forces.push(sideForce);
		totalCells += sideCells;
	}
	const pcts =
		totalCells > 0
			? cells.map((v) => Math.max(4, Math.round((v / totalCells) * 100)))
			: indices.map(() => Math.round(100 / Math.max(1, indices.length)));
	const elapsedDays = Math.max(1, liveWorld.dayCount - (war.startDay || 0) + 1);
	return { pcts, forces, elapsedDays };
}

function refreshLiveWorldHud(force = false) {
	if (typeof document === "undefined" || !liveWorldEnabled) return;
	if (gameMode !== "CONQUEST" || godModeActive) return;
	if (gameState !== "LIVE_PEACE" && gameState !== "SIMULATING") return;

	const now = performance.now();
	const activeWars = liveWorld.getActiveWars();
	const crises = liveWorld.getCrises();
	const summary = liveWorld.getSummary();
	const inspectedWar =
		_warDetailsOpenId != null
			? activeWars.find((w) => w.id === _warDetailsOpenId) || null
			: null;
	if (_warDetailsOpenId != null && !inspectedWar) {
		_warDetailsOpenId = null;
	}

	// Calm, consistent live-world top bar (only switches to war title when viewing Details)
	if (statusText) {
		statusText.innerText = inspectedWar
			? inspectedWar.name
			: currentScenarioContext?.name || "World at Peace";
	}
	updateLiveTopBarMeta(activeWars, crises, inspectedWar);

	const warDeskEl = document.getElementById("war-desk");
	const titleEl = document.getElementById("war-desk-title");
	const backBtn = document.getElementById("war-desk-back-btn");
	const filterBtn = document.getElementById("war-desk-filter-btn");
	const tabsEl = document.getElementById("war-desk-tabs");
	const overviewPanel = document.getElementById("war-desk-overview-panel");
	const summaryEl = document.getElementById("war-desk-summary");
	const affairsEl = document.getElementById("war-desk-world-affairs");
	const footerEl = document.getElementById("war-desk-live-footer");
	if (!warDeskEl || !affairsEl || !tabsEl || !footerEl) return;

	warDeskEl.style.display = "flex";
	const focused = liveWorld.getFocusedWar();
	const toggle = document.getElementById("affairs-toggle");
	const panel = document.getElementById("following-war");
	const following = focused && !inspectedWar && !showAllWars;
	toggle.hidden = false;
	toggle.querySelector("span").textContent =
		activeWars.length +
		(activeWars.length === 1 ? " war" : " wars") +
		(crises.length
			? " / " + crises.length + (crises.length === 1 ? " crisis" : " crises")
			: "");
	toggle.setAttribute("aria-expanded", String(!following && !inspectedWar));
	panel.hidden = !following;
	warDeskEl.classList.toggle("following", Boolean(following));
	if (following) {
		if (
			!force &&
			now - _lastWarAffairsRenderMs < 420 &&
			panel.dataset.war === String(focused.id)
		)
			return;
		panel.dataset.war = String(focused.id);
		_lastWarAffairsRenderMs = now;
		renderFollowing(
			panel,
			focused,
			getCompactWarMetrics(focused),
			sides,
			countryMetadata,
			sideColors,
			formatCompactForce,
		);
		return;
	}

	// Primary always-on live view: World Affairs (shows active wars compactly + crises + treaties)
	if (!inspectedWar) {
		if (titleEl) titleEl.textContent = "World Affairs";
		if (backBtn) backBtn.hidden = true;
		if (filterBtn) filterBtn.style.display = "none";
		tabsEl.hidden = true;
		if (overviewPanel) overviewPanel.style.display = "none";
		if (summaryEl) summaryEl.hidden = true;
		footerEl.hidden = true;
		affairsEl.hidden = false;

		// Skip rebuilding while user has the inline pace dropdown open.
		const activeEl = document.activeElement;
		if (
			!force &&
			activeEl &&
			affairsEl.contains(activeEl) &&
			activeEl.tagName === "SELECT"
		) {
			return;
		}

		const warMetrics = activeWars.map((w) => ({
			w,
			m: getCompactWarMetrics(w),
		}));
		const sig = JSON.stringify({
			p: summary.pace,
			t: summary.activeTruceCount,
			f: summary.freeSideSlots,
			w: warMetrics.map(({ w, m }) => [
				w.id,
				w.name,
				m.elapsedDays,
				m.pcts,
				m.forces.map((x) => Math.round(x / 500)),
			]),
			c: crises.map((c) => [c.id, c.stage, Math.round(c.progress)]),
			r: liveWorld.getRecentTreaties().map((x) => x.headline),
			ps: peaceStyle,
		});
		if (
			!force &&
			(sig === _liveHudLastSig || now - _lastWarAffairsRenderMs < 420)
		)
			return;
		_liveHudLastSig = sig;
		_lastWarAffairsRenderMs = now;

		const paceSelect = el(
			"select",
			{
				className: "wa-pace-select",
				attrs: { "aria-label": "Autonomous world pace" },
			},
			...LIVE_WORLD_PACE_ORDER.map((id) =>
				el("option", {
					text: LIVE_WORLD_PACES[id].label,
					attrs: { value: id, selected: id === summary.pace },
				}),
			),
		);
		paceSelect.addEventListener("change", () => {
			const val = liveWorld.setPace(paceSelect.value);
			syncPaceSelectInputs(val);
			settingsController?.save?.();
			refreshLiveWorldHud(true);
		});

		const peaceSelect = el(
			"select",
			{
				className: "wa-pace-select wa-peace-select",
				attrs: {
					"aria-label": "Peace treaty style",
					title:
						"Peace treaty style: Smart Balanced, Conquest / Annex, or Classic Puppets",
				},
			},
			...PEACE_STYLE_ORDER.map((id) =>
				el("option", {
					text: PEACE_STYLE_LABELS[id],
					attrs: { value: id, selected: id === peaceStyle },
				}),
			),
		);
		peaceSelect.addEventListener("change", () => {
			syncPeaceStyleInputs(peaceSelect.value);
			settingsController?.save?.();
			refreshLiveWorldHud(true);
		});

		const statusSummary =
			activeWars.length > 0
				? `${activeWars.length} ${activeWars.length === 1 ? "war" : "wars"}${
						summary.activeTruceCount > 0
							? ` · ${summary.activeTruceCount} ${summary.activeTruceCount === 1 ? "truce" : "truces"}`
							: ""
					}`
				: summary.activeTruceCount > 0
					? `At peace · ${summary.activeTruceCount} ${summary.activeTruceCount === 1 ? "truce" : "truces"}`
					: "World at peace";

		const nodes = [
			el(
				"div",
				{ className: "wa-toolbar" },
				el("span", { className: "wa-summary-copy", text: statusSummary }),
				el(
					"div",
					{ className: "wa-toolbar-controls" },
					peaceSelect,
					paceSelect,
				),
			),
		];

		if (warMetrics.length > 0) {
			nodes.push(
				el("div", {
					className: "wa-section-label",
					text: `Active Wars (${warMetrics.length})`,
				}),
			);
			for (const { w, m } of warMetrics) {
				const titleBtn = el(
					"button",
					{
						className: "wa-war-title",
						attrs: { type: "button", title: "Pan camera to front line" },
					},
					el(
						"span",
						{ className: "war-desk-tab-dots" },
						el("span", {
							className: "war-desk-tab-dot",
							style: {
								backgroundColor: String(w.colorA || "#d25046").replace(
									rgbaRe,
									"1)",
								),
							},
						}),
						el("span", {
							className: "war-desk-tab-dot",
							style: {
								backgroundColor: String(w.colorB || "#4682dc").replace(
									rgbaRe,
									"1)",
								),
							},
						}),
					),
					el("span", { text: w.name }),
				);
				titleBtn.onclick = () => {
					liveWorld.setFocusedWar(w.id);
					panToWar(w);
					showAllWars = false;
					refreshLiveWorldHud(true);
				};

				const detailsBtn = el("button", {
					className: "wa-mini-action",
					text: "Details",
					attrs: { type: "button", title: "Open full War Overview ledger" },
				});
				detailsBtn.onclick = () => {
					_warDetailsOpenId = w.id;
					liveWorld.setFocusedWar(w.id);
					refreshLiveWorldHud(true);
					updateWarOverview(true);
				};

				const tugSegs = (w.sideIndices || []).map((s, idx) =>
					el("div", {
						className: "wa-war-tug-seg",
						style: {
							width: `${m.pcts[idx] || 0}%`,
							backgroundColor: String(
								sideColors[s] || (idx === 0 ? "#d25046" : "#4682dc"),
							).replace(rgbaRe, "1)"),
						},
					}),
				);
				const forceCopy =
					m.forces.length >= 2
						? m.forces.slice(0, 2).map(formatCompactForce).join(" vs ") +
							(m.forces.length > 2 ? ` (+${m.forces.length - 2})` : "")
						: formatCompactForce(m.forces[0] || 0);

				nodes.push(
					el(
						"div",
						{ className: "wa-war-card" },
						el(
							"div",
							{ className: "wa-war-top" },
							titleBtn,
							el("span", {
								className: "wa-war-duration",
								text: formatWarDurationDays(m.elapsedDays),
							}),
						),
						el("div", { className: "wa-war-tug" }, ...tugSegs),
						el(
							"div",
							{ className: "wa-war-bottom" },
							el("span", { className: "wa-war-meta", text: forceCopy }),
							detailsBtn,
						),
					),
				);
			}
		}

		nodes.push(
			el("div", {
				className: "wa-section-label",
				text:
					crises.length > 0
						? `Border Crises (${crises.length})`
						: "Border Crises",
			}),
		);

		if (crises.length > 0) {
			for (const c of crises) {
				const pct = Math.round(c.progress || 0);
				const isSep = Boolean(c.isSeparatist);
				const occupierInWar =
					isSep && sides.some((s) => s?.some((x) => x.id === c.targetId));
				const canSparkNow = occupierInWar || summary.freeSideSlots >= 2;
				const titleBtn = el("button", {
					className: "wa-crisis-title",
					text: isSep
						? `${c.aggressorName} Uprising (${c.targetName})`
						: `${c.aggressorName} — ${c.targetName}`,
					attrs: {
						type: "button",
						title: isSep
							? "Pan camera to unrest heartland"
							: "Pan camera to contested border",
					},
				});
				titleBtn.onclick = () => panToLatLng(c.borderLat, c.borderLng, 4.8);

				const sparkBtn = el("button", {
					className: "wa-mini-action wa-mini-action--spark",
					text: isSep ? "Rise Up" : "Spark",
					attrs: {
						type: "button",
						disabled: !canSparkNow,
						title: canSparkNow
							? isSep
								? "Trigger independence uprising immediately"
								: "Escalate immediately to war"
							: "All 8 war side slots are in use",
					},
				});
				sparkBtn.onclick = () => liveWorld.sparkCrisisNow(c.id);

				const defuseBtn = el("button", {
					className: "wa-mini-action",
					text: "Defuse",
					attrs: { type: "button", title: "De-escalate border crisis" },
				});
				defuseBtn.onclick = () => liveWorld.defuseCrisisNow(c.id);

				nodes.push(
					el(
						"div",
						{
							className: `wa-crisis-card${c.stage === "ULTIMATUM" ? " is-ultimatum" : ""}`,
						},
						el(
							"div",
							{ className: "wa-crisis-top" },
							titleBtn,
							el("span", {
								className: "wa-crisis-stage",
								text: crisisStageLabel(c.stage),
							}),
						),
						el("div", { className: "wa-crisis-reason", text: c.reason }),
						el(
							"div",
							{ className: "wa-crisis-bar" },
							el("div", {
								className: "wa-crisis-fill",
								style: { width: `${pct}%` },
							}),
						),
						el(
							"div",
							{ className: "wa-crisis-actions" },
							el("span", {
								className: "wa-crisis-pct",
								text: `Escalation ${pct}%`,
							}),
							el("div", { className: "wa-crisis-btns" }, defuseBtn, sparkBtn),
						),
					),
				);
			}
		} else {
			nodes.push(
				el("div", {
					className: "wa-empty",
					text:
						summary.pace === "manual"
							? "Autonomous wars are off. Click any nation or open Spark War to start a conflict."
							: summary.freeSideSlots < 2
								? "Maximum concurrent wars active. New crises emerge once a war signs peace."
								: "Borders are quiet. New flashpoints will emerge as the clock advances.",
				}),
			);
		}

		const treaties = liveWorld.getRecentTreaties().slice(0, 3);
		if (treaties.length > 0) {
			nodes.push(
				el("div", { className: "wa-section-label", text: "Recent Treaties" }),
			);
			nodes.push(
				el(
					"div",
					{ className: "wa-treaty-list" },
					...treaties.map((t) =>
						el(
							"div",
							{ className: "wa-treaty-row" },
							el("span", { text: t.headline }),
							el("span", { className: "wa-treaty-date", text: t.date }),
						),
					),
				),
			);
		}

		const canAddWar = summary.freeSideSlots >= 2;
		const sparkBtn = el("button", {
			className: "mini-btn",
			text: "+ Spark War",
			attrs: { type: "button", disabled: !canAddWar },
		});
		sparkBtn.onclick = () => openSparkWarDrawer();

		const randBtn = el("button", {
			className: "mini-btn",
			text: "Random War",
			attrs: { type: "button", disabled: !canAddWar },
		});
		randBtn.onclick = () => {
			const c = liveWorld.spawnCrisis({ initialProgress: 95, announce: false });
			if (c) liveWorld.sparkCrisisNow(c.id);
		};

		nodes.push(el("div", { className: "wa-actions" }, sparkBtn, randBtn));
		affairsEl.replaceChildren(...nodes);
		return;
	}

	// On-demand full War Overview drill-down (opened only when user clicked Details)
	if (titleEl) titleEl.textContent = "War Overview";
	if (backBtn) backBtn.hidden = false;
	if (filterBtn) filterBtn.style.display = "";
	if (overviewPanel) overviewPanel.style.display = "";
	affairsEl.hidden = true;

	if (activeWars.length >= 2) {
		tabsEl.hidden = false;
		const tabNodes = activeWars.map((w) => {
			const isSelected = w.id === inspectedWar.id;
			const btn = el(
				"button",
				{
					className: `war-desk-tab${isSelected ? " is-active" : ""}`,
					attrs: {
						type: "button",
						role: "tab",
						"aria-selected": String(isSelected),
						title: `${w.name} — click to inspect & pan`,
					},
				},
				el(
					"span",
					{ className: "war-desk-tab-dots" },
					el("span", {
						className: "war-desk-tab-dot",
						style: {
							backgroundColor: String(w.colorA || "#d25046").replace(
								rgbaRe,
								"1)",
							),
						},
					}),
					el("span", {
						className: "war-desk-tab-dot",
						style: {
							backgroundColor: String(w.colorB || "#4682dc").replace(
								rgbaRe,
								"1)",
							),
						},
					}),
				),
				el("span", { text: w.shortLabel }),
			);
			btn.onclick = () => {
				_warDetailsOpenId = w.id;
				liveWorld.setFocusedWar(w.id);
				panToWar(w);
				refreshLiveWorldHud(true);
				updateWarOverview(true);
			};
			return btn;
		});
		tabsEl.replaceChildren(...tabNodes);
	} else {
		tabsEl.hidden = true;
	}

	footerEl.hidden = false;
	const backFooterBtn = el("button", {
		className: "wa-mini-action",
		text: "← World Affairs",
		attrs: { type: "button" },
	});
	backFooterBtn.onclick = () => {
		_warDetailsOpenId = null;
		showAllWars = true;
		refreshLiveWorldHud(true);
	};
	const panBtn = el("button", {
		className: "wa-mini-action",
		text: "Jump to Front",
		attrs: { type: "button" },
	});
	panBtn.onclick = () => panToWar(inspectedWar);
	footerEl.replaceChildren(backFooterBtn, panBtn);
}

function stopLiveWorld() {
	if (animationFrameId !== null) {
		cancelAnimationFrame(animationFrameId);
		animationFrameId = null;
	}
	simulationClient.stop();
	_wasmWarmupPromise = null;
	_warDetailsOpenId = null;
	liveWorld.reset({ keepPace: true });
	showAllWars = false;
	activeFlashpoint = null;
}

function leaveFlashpoint() {
	closeSparkWarDrawer();
	gameState = "MAIN_MENU";
	stopLiveWorld();
	setThemeTrack(null);
	mapUi.style.display = "none";
	mainMenu.style.display = "flex";
}

/** Called after a Conquest scenario loads to enter the always-running HOI4 world view. */
export function enterLiveWorldAfterLoad() {
	if (!liveWorldEnabled || gameMode !== "CONQUEST") return;
	stopLiveWorld();
	const paceSel = /** @type {HTMLSelectElement | null} */ (
		document.getElementById("live-world-pace-select")
	);
	if (paceSel?.value) {
		liveWorld.setPace(normalizeLiveWorldPace(paceSel.value, "balanced"));
	}
	const peaceSel = /** @type {HTMLSelectElement | null} */ (
		document.getElementById("peace-style-select")
	);
	if (peaceSel?.value) {
		peaceStyle = normalizePeaceStyle(peaceSel.value, "balanced");
	}
	influenceLayer?.setLiveWorldOverlay?.(liveWorld);
	sides = [[], []];
	_attackers = sides[0];
	_defenders = sides[1];
	activeSideIndex = 0;
	activeTheaterCities = cities || [];
	ffaMode = false;
	_sparkWarDrawerOpen = false;
	_pendingConcurrentDraft = null;
	renderConcurrentDraftBanner();

	if (timeSystemCheckbox) timeSystemCheckbox.checked = true;
	setGameTimeFromInputs();
	if (!gameTimeDate) {
		gameTimeDate = { year: 2026, month: 1, day: 1 };
		gameTimeEnabled = true;
	}
	if (gameDateDisplay) {
		gameDateDisplay.style.display = "block";
		gameDateDisplay.textContent = formatGameDate();
	}

	gameState = "LIVE_PEACE";
	isPaused = false;
	document.body.classList.remove("conflict-active");
	if (setupPanel) setupPanel.style.display = "none";
	if (statsPanel) statsPanel.style.display = "none";
	if (casualtyPanel) casualtyPanel.style.display = "none";
	if (forcePeaceBtn) forcePeaceBtn.style.display = "none";
	if (godBombBtn) godBombBtn.style.display = "none";
	if (speedControls) speedControls.style.display = "flex";
	const warDeskEl = document.getElementById("war-desk");
	if (warDeskEl) warDeskEl.style.display = "flex";

	liveWorld.seedInitialWorld({ seedOpeningCrisis: !_suppressOpeningCrisis });
	updateSpeedControls();
	updateTensionGlobe();
	refreshLiveWorldHud(true);
	_perfLastTime = 0;
	// Silently warm up persistent WASM worker in background so the very first war has zero loading screen.
	void ensurePersistentWasmReady();
	if (!document.hidden) {
		animationFrameId = requestAnimationFrame(updateLoop);
	}
}

document.getElementById("affairs-toggle").addEventListener("click", () => {
	const body = document.getElementById("war-desk-body");
	if (body.hidden) document.getElementById("war-desk-toggle-btn").click();
	showAllWars =
		Boolean(liveWorld.getFocusedWar()) &&
		(!showAllWars || _warDetailsOpenId != null);
	_warDetailsOpenId = null;
	refreshLiveWorldHud(true);
});
document
	.getElementById("following-front")
	.addEventListener("click", () => panToWar(liveWorld.getFocusedWar()));
document.getElementById("following-overview").addEventListener("click", () => {
	const focused = liveWorld.getFocusedWar();
	if (!focused) return;
	_warDetailsOpenId = focused.id;
	refreshLiveWorldHud(true);
	updateWarOverview(true);
});

document
	.getElementById("spark-war-menu-btn")
	?.addEventListener("click", () => openSparkWarDrawer());
document
	.getElementById("close-setup-drawer-btn")
	?.addEventListener("click", () => closeSparkWarDrawer());
document.getElementById("war-desk-back-btn")?.addEventListener("click", () => {
	_warDetailsOpenId = null;
	showAllWars = true;
	refreshLiveWorldHud(true);
});

function updateTensionGlobe() {
	if (!tensionGlobe) return;
	const inGame =
		gameState === "SIMULATING" ||
		gameState === "LIVE_PEACE" ||
		gameState === "WAR_OVER" ||
		(geopolitics.tension >= 1 &&
			(gameState === "SELECTING_P1" || gameState === "SELECTING_P2"));
	tensionGlobe.style.display = inGame ? "flex" : "none";
	const pct = Math.round(geopolitics.tension);
	tensionGlobe.style.setProperty("--tension", String(pct));
	tensionGlobe.dataset.level = geopolitics.level
		.toLowerCase()
		.replace(/\s+/g, "-");
	tensionGlobe.setAttribute("aria-valuenow", String(pct));
	tensionGlobe.title = `World tension: ${pct}% (${geopolitics.level})`;
	if (tensionGlobeValue) tensionGlobeValue.textContent = `${pct}%`;
	if (tensionGlobeLevel) tensionGlobeLevel.textContent = geopolitics.level;
}

/** Capital city of a country (by pre-war ownership), or null. */
function capitalCityName(countryId) {
	const owners = initialWorldControlMapSnapshot || worldControlMap;
	const countryCapitals = [];
	for (const city of cities || []) {
		if (!city?.isCapital || !city.name) continue;
		const cell = getGridIndex(city.lat, city.lng);
		const byCell = cell >= 0 && owners?.[cell] === countryId;
		const byOwner =
			(city.ownerId || city.sovereignId || city.countryId) === countryId;
		if (byCell || byOwner) {
			countryCapitals.push(city);
		}
	}
	return pickPrimaryCapital(countryCapitals)?.name || null;
}

function nearestCityName(lat, lng) {
	let best = null;
	let bestD = 9; // squared degrees (~3°)
	for (const city of cities || []) {
		if (!city?.name || !Number.isFinite(city.lat)) continue;
		const d =
			(city.lat - lat) ** 2 + normalizeLongitudeDelta(city.lng - lng) ** 2;
		if (d < bestD && (city.pop || 0) >= 50_000) {
			bestD = d;
			best = city.name;
		}
	}
	return best;
}

function sideOfCountry(id) {
	for (let s = 0; s < sides.length; s++) {
		if (sides[s]?.some((c) => c?.id === id)) return s;
	}
	return -1;
}

function onWorldNewsWarStarted() {
	newsWarActive = true;
	newspaper.clear();
	if (timelapseTheater.isOpen) timelapseTheater.close();
	// Fighting across a demilitarized zone ends it; report the broken treaties.
	const released = releaseDemilitarizedZones(
		dmzMask,
		worldControlMap,
		dmzTreaties,
		sideOfCountry,
		(a, b) => Boolean(areSidesHostile(a, b)),
	);
	dmzTreaties = released.kept;
	if (released.cleared) influenceLayer?.invalidate?.(RENDER_LAYERS.ALL);
	geopolitics.onWarStart();
	startWarRecording();
	const active = sides.filter((s) => s?.length);
	const side0 = getSideDisplayDescriptor(0);
	const side1 = getSideDisplayDescriptor(1);
	const headline =
		active.length === 2
			? `${side0.name} ${conjugateSideVerb(side0, "declares", "declare")} war on ${side1.name}`
			: `War erupts between ${active.length} rival powers`;
	newspaper.publish({
		kind: "war-declared",
		image: "war-declared",
		major: true,
		headline,
		subhead:
			active.length === 2
				? `Columns roll toward the border as ${side1.name} ${conjugateSideVerb(side1, "mobilizes", "mobilize")} ${side1.pronounPossessive} reserves.`
				: "Capitals mobilize as the continent slides into a general war.",
	});
	for (const t of released.broken) {
		const troopsA = formatTroopsOf(countryName(t.a));
		const troopsB = formatTroopsOf(countryName(t.b));
		const capTroopsA = troopsA.charAt(0).toUpperCase() + troopsA.slice(1);
		newspaper.publish({
			kind: "dmz-broken",
			major: false,
			headline: `${capTroopsA} and ${troopsB} pour into the demilitarized zone`,
		});
	}
	if (statusText && gameState === "SIMULATING" && !godModeActive) {
		statusText.innerText = getActiveConflictStatusTitle();
	}
	updateTensionGlobe();
}

function tickWorldNews() {
	if (gameState === "SIMULATING" && !newsWarActive) onWorldNewsWarStarted();
	if (gameState !== "SIMULATING") return;
	geopolitics.tick(_simTickCount);
	if (currentWar) {
		currentWar.peakTension = Math.max(
			currentWar.peakTension,
			geopolitics.tension,
		);
	}
}

function reportCapitalFallen(info) {
	if (!info) return;
	geopolitics.notify("capitalFallen", info);
	const capital = capitalCityName(info.countryId);
	const countryDesc = getSideDescriptor([{ name: info.countryName }]);
	const rawTroops = formatTroopsOf(info.holderName);
	const capTroops = rawTroops.charAt(0).toUpperCase() + rawTroops.slice(1);
	newspaper.publish({
		kind: "capital-fallen",
		image: "capital-fallen",
		major: true,
		headline: capital
			? `The fall of ${capital}`
			: `${countryDesc.possessive} capital falls`,
		subhead: `${capTroops} march into the capital of ${info.countryName}. The government flees as resistance crumbles.`,
	});
}

function reportPocketWipe(info) {
	if (!info) return;
	geopolitics.notify("pocketWipe", info);
	const place = nearestCityName(info.lat, info.lng);
	const men = Math.round((info.capturedMen || 0) / 1000) * 1000;
	const menText = formatTroopMagnitude(men);
	if (currentWar && men > (currentWar.biggestPocket?.men || 0)) {
		currentWar.biggestPocket = { men, place };
	}
	const major = (info.capturedMen || 0) >= 25_000;
	newspaper.publish({
		kind: "encirclement",
		image: "encirclement",
		major,
		lat: Number.isFinite(info.lat) ? info.lat : undefined,
		lng: Number.isFinite(info.lng) ? info.lng : undefined,
		headline: place
			? `Encirclement near ${place}: ${menText} captured`
			: `Pocket destroyed: ${menText} captured`,
		subhead: major
			? "Cut off from supply, an entire army group lays down its arms after days of encirclement."
			: undefined,
	});
}

function reportCapitulation(country) {
	if (!country) return;
	geopolitics.notify("capitulation", country);
	const winnerDesc =
		country.winnerSide >= 0
			? getSideDisplayDescriptor(country.winnerSide)
			: null;
	const countryDesc = getSideDescriptor([country]);
	newspaper.publish({
		kind: "capitulation",
		image: "capitulation",
		major: true,
		headline: `${country.name} ${conjugateSideVerb(countryDesc, "capitulates", "capitulate")}`,
		subhead: winnerDesc
			? `${countryDesc.possessive} government signs an unconditional surrender. ${winnerDesc.name} will decide ${countryDesc.pronounPossessive} fate at the peace table.`
			: `${countryDesc.possessive} government signs an unconditional surrender.`,
	});
}

/** The peace conference's settlement: puppets, liberated nations, DMZs and the headline. */
function applyPeaceSettlement({ settlement, treatyType, winnerSide }) {
	if (!settlement) return;
	for (const [puppet, overlord] of settlement.puppets) {
		const meta = countryMetadata?.[puppet - 1];
		if (!meta || !overlord) continue;
		if (!meta.baseFlagUrl) meta.baseFlagUrl = meta.flagUrl || null;
		meta.overlordId = overlord;
		puppetOverlords.set(puppet, overlord);
		generatePuppetFlag(puppet, overlord);
	}
	for (const id of settlement.liberated) {
		const meta = countryMetadata?.[id - 1];
		if (meta) meta.overlordId = null;
		puppetOverlords.delete(id);
	}
	influenceLayer?.setDiplomacyOverlay?.(puppetOverlords);
	influenceLayer?._glRenderer?.setDiplomacyOverlay?.(puppetOverlords);
	const len = settlement.dmz.length;
	if (settlement.clauses.some((c) => c.type === "dmz")) {
		if (!dmzMask || dmzMask.length !== len) dmzMask = new Uint8Array(len);
		for (let i = 0; i < len; i++) if (settlement.dmz[i]) dmzMask[i] = 1;
		for (const c of settlement.clauses) {
			if (c.type === "dmz") {
				dmzTreaties.push({ a: c.a, b: c.b, date: formatGameDate() });
			}
		}
	}
	markAllianceCacheDirty();
	geopolitics.notify("peaceSigned");
	const lead =
		settlement.clauses.find((c) => c.type === "annex")?.winner ||
		settlement.clauses.find((c) => c.type === "puppet")?.overlord ||
		settlement.clauses.find((c) => c.type === "cede")?.winner ||
		(winnerSide >= 0 ? sides[winnerSide]?.[0]?.id : 0) ||
		0;
	const city = lead ? capitalCityName(lead) : null;
	const clauseSummary = describeClausesSummarized(
		settlement.clauses,
		countryName,
		4,
	);
	const lines = clauseSummary.allLines;
	if (currentWar) {
		currentWar.clauses = lines;
		currentWar.treatyName = city ? `Treaty of ${city}` : "";
	}
	const conference = lines.length >= 2;
	newspaper.publish({
		kind: "peace",
		image: conference ? "peace-conference" : "peace-treaty",
		major: true,
		headline: city
			? `Treaty of ${city}`
			: treatyType === 3
				? "Armistice signed"
				: "Peace conference ends the war",
		subhead:
			clauseSummary.text || "The guns fall silent along the frozen front line.",
	});
}

/** Scenario reload or reset: clear headlines, tension and (on full reloads) DMZs. */
/**
 * Back to setup or a scenario reload. Between wars (`keepBorders`) world tension,
 * DMZs, headlines and replays carry over; only an abandoned war is dropped. A full
 * reload resets everything.
 */
function resetWorldNews({ keepBorders = false } = {}) {
	newsWarActive = false;
	timelapseRecorder.cancel();
	currentWar = null;
	pendingTimelapse = null;
	geopolitics.onWarEnd();
	if (!keepBorders) {
		newspaper.clear();
		geopolitics.reset();
		liveWorld.reset({ keepPace: true });
		dmzMask = null;
		dmzTreaties = [];
		puppetOverlords.clear();
		livePersonnelByCountry.clear();
		influenceLayer?.setDiplomacyOverlay?.(puppetOverlords);
		influenceLayer?._glRenderer?.setDiplomacyOverlay?.(puppetOverlords);
		timelapses.clear();
		if (timelapseTheater.isOpen) timelapseTheater.close();
	}
	updateReplayButton();
	updateTensionGlobe();
}

// --- Timelapse replay, campaign chronicle and flashpoint bookmarks --------------
const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];
const MAX_TIMELAPSES = 3;
const timelapseRecorder = createTimelapseRecorder();
/** Finished war recordings kept in memory for replay, by chronicle entry id. */
const timelapses = new Map();
let pendingTimelapse = null;
/** Bookkeeping for the war in progress (chronicle entry material). */
let currentWar = null;
let activeFlashpoint = null;
const chronicle = createChronicle();
const replayButton = document.getElementById("timelapse-btn");
const chronicleButton = document.getElementById("chronicle-btn");

function formatDayLabel(day) {
	const d = dateFromDay(day);
	return `${d.day} ${MONTH_NAMES[d.month - 1]} ${d.year}`;
}

const holderAtCell = (i) => {
	const o = primaryOccupierMap ? primaryOccupierMap[i] : 0;
	return o > 0 ? o : worldControlMap[i];
};

function sideStatsForTimelapse() {
	const out = new Float32Array(sides.length * 2);
	for (let s = 0; s < sides.length; s++) {
		out[s * 2] = _cachedSideTerritoryCounts?.[s] || 0;
		out[s * 2 + 1] = sideCasualties?.[s] || 0;
	}
	return out;
}

function warCombatantList() {
	const bySide = new Map();
	for (const c of initialCombatants || []) {
		if (c?.id > 0 && c.sideIndex >= 0) bySide.set(c.id, c.sideIndex);
	}
	sides.forEach((list, s) => {
		for (const c of list || []) if (c?.id > 0) bySide.set(c.id, s);
	});
	return [...bySide].map(([id, side]) => ({ id, side }));
}

function startWarRecording() {
	const day = dayNumber(gameTimeDate);
	currentWar = {
		id: `war-${Date.now().toString(36)}`,
		title: activeFlashpoint
			? findFlashpoint(activeFlashpoint)?.title || ""
			: currentScenarioContext?.name || "",
		startedAt: Date.now(),
		startDay: day,
		startCells: sides.map((_s, i) => _cachedSideTerritoryCounts?.[i] || 0),
		bookmark: activeFlashpoint,
		biggestPocket: null,
		peakTension: geopolitics.tension,
		clauses: [],
		treatyName: "",
		outcome: "",
		sideNames: sides.map((_s, i) => getSideDisplayName(i)),
		sideColors: sides.map((_s, i) => sideColors[i] || "#999999"),
		endDay: day,
	};
	activeFlashpoint = null;
	if (!worldControlMap || !landMask) return;
	timelapseRecorder.start({
		ctrl: worldControlMap,
		occ: primaryOccupierMap,
		land: landMask,
		gridWidth,
		gridHeight,
		sides: currentWar.sideNames.map((name, i) => ({
			name,
			color: currentWar.sideColors[i],
		})),
		day,
		tick: _simTickCount,
	});
	updateReplayButton();
}

function recordTimelapseFrame(frame) {
	if (!timelapseRecorder.active || gameState !== "SIMULATING") return;
	timelapseRecorder.record(
		frame,
		holderAtCell,
		dayNumber(gameTimeDate),
		sideStatsForTimelapse(),
	);
}

/**
 * The war's last frame is in; the treaty is about to redraw the map.
 * @param {{ treatyType?: number, winnerSide?: number }} [info]
 */
function finishWarRecording({ treatyType, winnerSide } = {}) {
	if (!currentWar) return;
	currentWar.endDay = dayNumber(gameTimeDate);
	currentWar.casualties = sides.map((_s, i) => sideCasualties?.[i] || 0);
	currentWar.combatants = warCombatantList();
	currentWar.outcome =
		treatyType === 2
			? "White peace: pre-war borders restored"
			: treatyType === 3
				? "Negotiated peace along the front line"
				: winnerSide >= 0
					? `${getSideDisplayName(winnerSide)} victorious`
					: "The war ends";
	if (!timelapseRecorder.active) return;
	pendingTimelapse = timelapseRecorder.finish({
		tick: _simTickCount,
		holderAt: holderAtCell,
		combatants: currentWar.combatants,
		title: currentWar.sideNames.join(" vs "),
	});
}

/** After the treaty: keep the replay and write the war into the chronicle. */
function recordWarInChronicle() {
	const war = currentWar;
	currentWar = null;
	if (!war) return;
	setThemeTrack(null);
	if (pendingTimelapse && worldControlMap) {
		attachTimelapseTreaty(pendingTimelapse, worldControlMap);
		timelapses.set(war.id, pendingTimelapse);
		while (timelapses.size > MAX_TIMELAPSES) {
			timelapses.delete(timelapses.keys().next().value);
		}
	}
	pendingTimelapse = null;
	const sideOf = new Int8Array(65536).fill(-1);
	for (const c of war.combatants || []) sideOf[c.id] = c.side;
	const endCells = new Array(war.sideNames.length).fill(0);
	for (let i = 0; i < worldControlMap.length; i++) {
		if (!landMask[i]) continue;
		const s = sideOf[worldControlMap[i]];
		if (s >= 0 && s < endCells.length) endCells[s]++;
	}
	const startCells = war.startCells.map((cells, s) => cells || endCells[s]);
	const headlines = newspaper.history
		.filter((h) => h.major && h.at >= war.startedAt)
		.reverse()
		.map((h) => h.headline);
	const entry = buildWarEntry({
		id: war.id,
		scenarioId: currentScenarioContext?.id || "",
		scenarioName: currentScenarioContext?.name || "",
		title: war.treatyName
			? `${war.sideNames.join(" vs ")} · ${war.treatyName}`
			: war.sideNames.join(" vs "),
		startDay: war.startDay,
		endDay: war.endDay,
		sides: war.sideNames.map((name, s) => ({
			name,
			color: war.sideColors[s],
			countries: (war.combatants || [])
				.filter((c) => c.side === s)
				.map((c) => countryName(c.id)),
			casualties: war.casualties?.[s] || 0,
			startCells: startCells[s],
			endCells: endCells[s],
		})),
		outcome: war.outcome,
		clauses: war.clauses,
		headlines,
		biggestPocket: war.biggestPocket,
		peakTension: war.peakTension,
		reactions: geopolitics.stats(),
		power: countryPower(worldControlMap, landMask, countryMetadata, 10),
		bookmark: war.bookmark || "",
	});
	chronicle.add(entry);
	updateReplayButton();
}

function latestTimelapseId() {
	let id = null;
	for (const key of timelapses.keys()) id = key;
	return id;
}

function updateReplayButton() {
	if (!replayButton) return;
	const show = timelapses.size > 0 && gameState !== "SIMULATING";
	replayButton.style.display = show ? "inline-flex" : "none";
}

const timelapseTheater = createTimelapseTheater(document, {
	setView: (view) => influenceLayer?.setReplayView?.(view),
	applyPairs: (pairs) => influenceLayer?.applyReplayPairs?.(pairs),
	renderNow: () => influenceLayer?.render?.(),
	formatDay: formatDayLabel,
	sideColor: (s) => {
		const rec = timelapses.get(openTimelapseId);
		return rec?.sides?.[s]?.color || sideColors[s] || "#cccccc";
	},
	captureCanvases: () => influenceLayer?.getCaptureCanvases?.() || [],
	onOpen: () => document.body.classList.add("timelapse-active"),
	onClose: () => {
		document.body.classList.remove("timelapse-active");
		openTimelapseId = null;
		influenceLayer?.requestRender?.(RENDER_LAYERS.ALL);
	},
});
let openTimelapseId = null;

function openTimelapse(id = latestTimelapseId()) {
	const rec = id ? timelapses.get(id) : null;
	if (!rec || gameState === "SIMULATING") return;
	openTimelapseId = id;
	const entry = chronicle.entries.find((e) => e.id === id);
	timelapseTheater.open(rec, entry?.title || rec.title);
}

const chronicleView = createChronicleView(document, {
	getEntries: () => chronicle.forScenario(currentScenarioContext?.id || ""),
	formatDay: formatDayLabel,
	hasTimelapse: (id) => timelapses.has(id) && gameState !== "SIMULATING",
	watchTimelapse: (id) => openTimelapse(id),
	clear: () => chronicle.clear(currentScenarioContext?.id || ""),
});
replayButton?.addEventListener("click", () => openTimelapse());
chronicleButton?.addEventListener("click", () => {
	document.getElementById("hud-menu")?.removeAttribute("open");
	chronicleView.show();
});

/** Load Modern World 2026 and line up a curated flashpoint, ready to start. */
async function launchFlashpoint(id) {
	const flashpoint = findFlashpoint(id);
	if (!flashpoint) return;
	_suppressOpeningCrisis = true;
	try {
		await createScenarioHandler("modern", {
			...scenarioMenuDependencies,
			focusScenario: undefined,
		})();
	} finally {
		_suppressOpeningCrisis = false;
	}
	const { sides: lineup, missing } = resolveFlashpointSides(
		flashpoint,
		countryMetadata,
	);
	if (missing.length)
		console.warn(`${flashpoint.title}: not on this map:`, missing);
	if (lineup.filter((s) => s.length).length < 2) return;
	isPaused = true;
	updateSpeedControls();
	sides = lineup
		.filter((s) => s.length)
		.map((list) =>
			list.map((meta) => ({
				id: meta.id,
				name: meta.name,
				color: meta.color,
				role: "OFFENSE",
				strategy: "BALANCED",
				buffState: "none",
			})),
		);
	activeSideIndex = 0;
	if (timeYearInput && timeMonthInput && timeDayInput) {
		timeYearInput.value = String(flashpoint.date.year);
		timeMonthInput.value = String(flashpoint.date.month);
		timeDayInput.value = String(flashpoint.date.day);
		setGameTimeFromInputs();
	}
	activeFlashpoint = flashpoint.id;
	setThemeTrack(flashpoint.theme);
	openSparkWarDrawer();
	updateSidesUI();
	map?.fitBounds?.(flashpoint.bounds);
	statusText.innerText = `${flashpoint.title} — Ready to start`;
}

import { createSimulationWorld } from "./simulation-world.js";

const {
	applyLandUnitDamage,
	getLiveFormationPersonnel,
	getLiveFormationStrength,
	getOptimizationFactor,
	areSidesHostile,
	consolidateOverlappingUnits,
	refreshLiveCombatPower,
	getKnownEnemyPowerForSide,
	spawnSingleUnit,
	setUnitFormationPersonnel,
	getEnemyCityCandidatesBySide,
	getEffectiveBuffState,
	getControlValue,
	returnUnitPersonnelToReserve,
	stableUnitCohort,
	formationDamage,
	_battleKey,
	clearUnitStrategicTargets,
	geoDistSq,
	lngDelta,
	getActiveHostilePairs,
	launchBomb,
	ensureSideIdentities,
	allocateSideUid,
	requestOperationalAiReassessment,
	findCountrySideIndex,
	generateProvinces,
	getProvinceId,
	notifyPoliticalMapLoaded,
	invalidateFrontlineField,
	sidePairKey,
	createHostilityMatrix,
	clearSideLandPlanSlots,
	clearUnitCommandAssignments,
	scheduleCoastalTopologyJob,
} = createSimulationWorld(applicationRuntime);

export {
	areSidesHostile,
	generateProvinces,
	getControlValue,
	getEffectiveBuffState,
	getOptimizationFactor,
	getProvinceId,
	launchBomb,
	notifyPoliticalMapLoaded,
	spawnSingleUnit,
};

const noop = (..._args) => {};
const queueInfluenceFrontierCell = noop;
const updatePersistentInfluence = noop;

export { updatePersistentInfluence };

const getSideLedger = (snapshot, sideIndex) =>
	snapshot?.sides?.[sideIndex] || null;
const getCountryLedger = (snapshot, countryId) =>
	snapshot?.countries?.get?.(countryId) || null;
const createTerritoryLedger = () => null;
const publishTerritoryLedgerSnapshot = noop;
const createRuntimeTerritoryLedger = noop;
const stepTerritoryLedger = noop;
const flushTerritoryLedger = noop;

const performSimulationTick = () => false;

export { performSimulationTick };

const createGroundFormationUpdater = () => noop;
const updateGroundFormation = noop;
const clearControlFades = noop;
const recordControlFade = noop;
const cacheMopUpCell = noop;
const selectAssignedMopUpCountryId = () => 0;
const selectNearestMopUpCell = () => -1;
const createDeterministicJob = () => null;
const isSimulationPhaseDue = () => false;
const forEachNeighborCell = noop;
const forEachUnorderedNeighborPair = noop;
const rebuildTacticalGrid = noop;

// Shared live binding bridge. Systems receive commands/state without importing main.js.

import { createMenuControls } from "./menu-controls.js";

const menu_controls = createMenuControls(applicationRuntime);

import { createDeveloperControls } from "./developer-controls.js";

const developer_controls = createDeveloperControls(applicationRuntime);

import { createFrontHover } from "./front-hover.js";
import { createMapInput } from "./map-input.js";

const map_input = createMapInput(applicationRuntime);

import { createEditorFileControls } from "./editor-file-controls.js";

const editor_file_controls = createEditorFileControls(applicationRuntime);

import { createSandboxControls } from "./sandbox-controls.js";

const sandbox_controls = createSandboxControls(applicationRuntime);

import { createSimulationControls } from "./simulation-controls.js";

const simulation_controls = createSimulationControls(applicationRuntime);

import { createCountryActions } from "./country-actions.js";

const country_actions = createCountryActions(applicationRuntime);

import { createEditorToolControls } from "./editor-tool-controls.js";

const editor_tool_controls = createEditorToolControls(applicationRuntime);

import { createInspectorControls } from "./inspector-controls.js";

const inspector_controls = createInspectorControls(applicationRuntime);

import { createReferenceControls } from "./reference-controls.js";

const reference_controls = createReferenceControls(applicationRuntime);

import { createConflictDiplomacy } from "./conflict-diplomacy.js";
import { createConflictPersonnel } from "./conflict-personnel.js";
import { createConflictReset } from "./conflict-reset.js";
import { createConflictResolution } from "./conflict-resolution.js";
import { createWarStart } from "./war-start.js";

// Live lifecycle context. Getters avoid stale snapshots when policies replace runtime state.
const lifecycleRuntime = applicationRuntime;
const lifecycle = {
	...createWarStart(lifecycleRuntime),
	...createConflictResolution(lifecycleRuntime),
	...createConflictReset(lifecycleRuntime),
	...createConflictDiplomacy(lifecycleRuntime),
	...createConflictPersonnel(lifecycleRuntime),
};

import { createArmyFormation } from "./army-formation.js";
import { normalizeLongitudeDelta } from "./geographic-math.js";
import { createSimulationCalendar } from "./simulation-calendar.js";

const {
	setGameTimeFromInputs,
	formatGameDate,
	daysInMonth,
	advanceGameDateOneDay,
	tickGameTime,
} = createSimulationCalendar(applicationRuntime);

export {
	advanceGameDateOneDay,
	daysInMonth,
	formatGameDate,
	setGameTimeFromInputs,
	tickGameTime,
};

import { createConflictSetup } from "./conflict-setup.js";

const {
	updateSidesUI,
	updateFfaSetupUi,
	updateRandomWarButton,
	rebuildManpowerInputs,
	resetConflictSetupState,
} = createConflictSetup(applicationRuntime);

export { rebuildManpowerInputs, resetConflictSetupState, updateSidesUI };

import { createCountryImportMenu } from "./country-import-menu.js";

const {
	populateImportCountrySelect,
	openImportCountryModal,
	loadCountryFromPC,
} = createCountryImportMenu(applicationRuntime);

export {
	loadCountryFromPC,
	openImportCountryModal,
	populateImportCountrySelect,
};

import { createReferenceOverlay } from "./reference-overlay.js";

const { clearRefHandles, updateRefHandles } =
	createReferenceOverlay(applicationRuntime);

export { clearRefHandles, updateRefHandles };

import { createEditorCommands } from "./editor-commands.js";

const {
	_placeDivisionAt,
	_placeNewCountry,
	_fillAt,
	annexFeatureToCountry,
	spawnRandomNationsAcrossMap,
} = createEditorCommands(applicationRuntime);

export {
	_fillAt,
	_placeDivisionAt,
	_placeNewCountry,
	annexFeatureToCountry,
	spawnRandomNationsAcrossMap,
};

import { createInspectors } from "./inspectors.js";

const { openInspector, refreshCityOwnerSelect, openCityInspector } =
	createInspectors(applicationRuntime);

export { openCityInspector, openInspector, refreshCityOwnerSelect };

import { createCountryDiplomacy } from "./country-diplomacy.js";

const {
	openReleaseModal,
	_setAsReleasable: local_setAsReleasable,
	_setVassalage: local_setVassalage,
	recruitNewSideMidWar: localrecruitNewSideMidWar,
	recruitNeutralMidWar: localrecruitNeutralMidWar,
} = createCountryDiplomacy(applicationRuntime);
const recruitNeutralMidWar = (...args) =>
	editSimulation(() => localrecruitNeutralMidWar(...args));
const recruitNewSideMidWar = (...args) =>
	editSimulation(() => localrecruitNewSideMidWar(...args));
const _setVassalage = (...args) =>
	editSimulation(() => local_setVassalage(...args));
const _setAsReleasable = (...args) =>
	editSimulation(() => local_setAsReleasable(...args));

export {
	_setAsReleasable,
	_setVassalage,
	openReleaseModal,
	recruitNeutralMidWar,
	recruitNewSideMidWar,
};

import { getCookie, setCookie } from "./preferences.js";

export { getCookie, setCookie } from "./preferences.js";

import { localFlagUrl } from "./flags.js";
import { applyLanguage, configureLanguageUi, getTranslation } from "./i18n.js";

export { applyLanguage, getTranslation, TRANSLATIONS } from "./i18n.js";

import {
	initAudio,
	playCapitalFallenSound,
	playCapitulationSound,
	playClickSound,
	playCountryRecruitSound,
	playCountrySelectSound,
	playExplosionSound,
	playPauseToggleSound,
	playPeaceSound,
	playSpeedTickSound,
	playTelegraphSound,
	playWarAmbiance,
	playWarStartSound,
	primeAudio,
	setCustomTrack,
	setSecretSounds,
	setThemeTrack,
	stopBackgroundMusic,
	stopWarAmbiance,
	useSecretSounds,
	wireAudioControls,
} from "./audio.js";

export {
	audioCtx,
	bgMusicBuffers,
	bgMusicGain,
	bgMusicSource,
	bgMusicUrls,
	clickBuffer,
	clickUrl,
	currentBgTrackIndex,
	customTrackUrl,
	explosionBuffer,
	explosionUrl,
	initAudio,
	isAudioLoading,
	isMuted,
	loadImmediate,
	peaceBuffer,
	peaceUrl,
	playClickSound,
	playExplosionSound,
	playPeaceSound,
	playWarAmbiance,
	playWarStartSound,
	primeAudio,
	secretPeaceDealBuffer,
	secretPeaceDealUrl,
	secretWarDeclaredBuffer,
	secretWarDeclaredUrl,
	stopWarAmbiance,
	useSecretSounds,
	warAmbianceBuffer,
	warAmbianceGain,
	warAmbianceSource,
	warAmbianceUrl,
	warStartBuffer,
	warStartUrl,
} from "./audio.js";

import { createBenchmarkRuntime } from "./benchmark-runtime.js";
import {
	collectCountryCells,
	createCountryExport,
	downloadBlob,
	downloadCountriesZip,
} from "./country-export.js";
import { createScenarioHandler } from "./scenario-menu.js";
import { createSettingsController } from "./settings.js";

const { showBenchmarkResults, startBenchmark } =
	createBenchmarkRuntime(applicationRuntime);

export { startBenchmark };

import { createPerformanceRuntime } from "./performance-runtime.js";

const {
	createPerfState,
	ensurePerfLongTaskObserver,
	recordPerfMemorySample,
	recordPerfMeasure,
} = createPerformanceRuntime(applicationRuntime);

import { createPerformanceReports } from "./performance-reports.js";

const {
	getPerfReportData,
	formatPerfReport,
	formatPerfSuite,
	formatPerfComparison,
	runPerfSuite,
	loadPerfBaseline,
	finalizePendingPerfFrame,
	queuePerfFrame,
} = createPerformanceReports(applicationRuntime);

import { CONFIG } from "./config.js";
import {
	chooseFormationBudget,
	distributeFormationPersonnel,
	getFormationPersonnel,
	getFormationStrengthMultiplier,
} from "./formation-strength.js";
import { fetchJSONWithCache } from "./geo.js";
import mapRuntime from "./map-runtime.ts";
import {
	comparePerfSuites,
	normalizePerfSuiteCases,
	perfBaselineStorageKey,
	summarizePerfSuiteRuns,
} from "./performance-profiler.js";
import { COMPILED_SCENARIO_URLS } from "./scenario-codec.js";
import {
	allocateLargestRemainderQuotas,
	evaluateCountryCapitulation,
	evaluateGlobalConflict,
	selectEligibleCasualtyAttackers,
	selectMajorityOwnerTransfers,
	selectOccupationController,
} from "./surrender.js";
import {
	initWarOverview,
	renderWarOverview,
	resetWarOverviewState,
} from "./war-overview.js";

let _jsZipPromise = null;
async function getJSZip() {
	_jsZipPromise ||= import("jszip").then((module) => module.default);
	return _jsZipPromise;
}

/**
 * TRANSLATION SYSTEM (i18n)
 */

/**
 * HELPERS
 */

const _colorCanvas = document.createElement("canvas");
_colorCanvas.width = 1;
_colorCanvas.height = 1;
const _colorCtx = _colorCanvas.getContext("2d");

export function parseColorToRGBA(c) {
	if (!c) return [150, 150, 150, 1.0];
	_colorCtx.fillStyle = c;
	_colorCtx.fillRect(0, 0, 1, 1);
	const data = _colorCtx.getImageData(0, 0, 1, 1).data;
	return [data[0], data[1], data[2], data[3] / 255];
}

/**
 * Updates a country's flag across all data structures and UI components.
 */

export function getFlagUrl(code, name) {
	if (!code || code === "-99") {
		code = findCodeByName(name);
	}
	if (!code || code === "-99") return null;
	return localFlagUrl(code);
}

// biome-ignore lint/complexity/useRegexLiterals: regex literal contains )$ which confuses some parsers
export const rgbaRe = new RegExp("[\\d.]+\\)$", "g");

/**
 * Ensure we have a drawable flag image object for a country metadata entry.
 * This prefers any existing tempFlag, otherwise tries to load from flagUrl.
 */
export function ensureFlagImage(meta) {
	return new Promise((resolve) => {
		if (!meta) return resolve(null);

		// If we already have a canvas or image ready, use it
		if (
			meta.tempFlag &&
			(meta.tempFlag.complete === undefined || meta.tempFlag.complete)
		) {
			return resolve(meta.tempFlag);
		}

		if (!meta.flagUrl) return resolve(null);

		const img = new Image();
		img.crossOrigin = "anonymous";
		img.onload = () => {
			meta.tempFlag = img;
			resolve(img);
		};
		img.onerror = () => resolve(null);
		img.src = meta.flagUrl;
	});
}

/**
 * Generate a dynamic puppet flag: left half = puppet, right half = overlord.
 * This is only used for vassalages created after the game has started.
 */
export async function generatePuppetFlag(puppetId, overlordId) {
	if (!puppetId || !overlordId) return;
	const puppetMeta = countryMetadata[puppetId - 1];
	const overlordMeta = countryMetadata[overlordId - 1];
	if (!puppetMeta || !overlordMeta) return;

	const puppetImg = await ensureFlagImage(puppetMeta);
	const overlordImg = await ensureFlagImage(overlordMeta);
	if (!puppetImg || !overlordImg) return;

	// Create composite canvas
	const width = 160;
	const height = 100;
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext("2d");

	// Base background
	ctx.fillStyle = "#000";
	ctx.fillRect(0, 0, width, height);

	// Draw puppet flag covering the whole flag area
	ctx.drawImage(
		puppetImg,
		0,
		0,
		puppetImg.naturalWidth || puppetImg.width,
		puppetImg.naturalHeight || puppetImg.height,
		0,
		0,
		width,
		height,
	);

	// Draw overlord flag as a canton in the top‑left corner
	const cantonWidth = Math.floor(width * 0.35);
	const cantonHeight = Math.floor(height * 0.45);

	ctx.save();
	ctx.beginPath();
	ctx.rect(0, 0, cantonWidth, cantonHeight);
	ctx.clip();

	ctx.drawImage(
		overlordImg,
		0,
		0,
		overlordImg.naturalWidth || overlordImg.width,
		overlordImg.naturalHeight || overlordImg.height,
		0,
		0,
		cantonWidth,
		cantonHeight,
	);
	ctx.restore();

	// Border around the canton
	ctx.strokeStyle = "rgba(0,0,0,0.85)";
	ctx.lineWidth = 2;
	ctx.strokeRect(0.5, 0.5, cantonWidth - 1, cantonHeight - 1);

	// Slight border around whole flag
	ctx.strokeStyle = "rgba(0,0,0,0.7)";
	ctx.lineWidth = 2;
	ctx.strokeRect(0, 0, width, height);

	// Use the canvas as the in‑memory flag immediately so units render correctly
	puppetMeta.tempFlag = canvas;
	sides.flat().forEach((c) => {
		if (c && c.id === puppetId) {
			c.flag = canvas;
		}
	});

	// Export as a data:image URL so all UI elements can use it without uploading
	try {
		const dataUrl = canvas.toDataURL("image/png");
		updateCountryFlag(puppetId, dataUrl);
	} catch (e) {
		console.warn("Failed to generate data URL for puppet flag", e);
	}

	// Force a re-render so the new flag is visible on map and in UI
	if (influenceLayer) influenceLayer.render();
}

/**
 * CONFIGURATION & STATE
 */
export const BUFF_STATES = [
	"crippled",
	"weakened",
	"none",
	"buff",
	"super",
	"godly",
];
export const BUFF_METADATA = {
	crippled: {
		label: "MAJOR PENALTY",
		color: "#7b241c",
		textColor: "#fff",
		class: "crippled-active",
	},
	weakened: {
		label: "MINOR PENALTY",
		color: "#a04000",
		textColor: "#fff",
		class: "weakened-active",
	},
	none: { label: "NONE", color: "#444", textColor: "#fff", class: "" },
	buff: {
		label: "SMALL BUFF",
		color: "#f1c40f",
		textColor: "#000",
		class: "active",
	},
	super: {
		label: "MEDIUM BUFF",
		color: "#9b59b6",
		textColor: "#fff",
		class: "super-active",
	},
	godly: {
		label: "LARGE BUFF",
		color: "#ffffff",
		textColor: "#000",
		class: "godly-active",
	},
};

/**
 * Returns the buff state that should actually affect combat:
 * - If invisible buffs are enabled and a hidden buff exists (not 'none'), it overrides the visible buff.
 * - Otherwise, falls back to the visible buff or 'none'.
 */

/**
 * Cycle a buff state forwards (direction = 1) or backwards (direction = -1).
 */
export function cycleBuffState(current, direction) {
	if (!BUFF_STATES.length) return "none";
	const dir = direction === -1 ? -1 : 1;
	const idx = BUFF_STATES.indexOf(current);
	const baseIndex = idx === -1 ? 0 : idx;
	const nextIndex = (baseIndex + dir + BUFF_STATES.length) % BUFF_STATES.length;
	return BUFF_STATES[nextIndex];
}

export let gameState = "MAIN_MENU";
export let gameMode = "CONQUEST"; // 'CONQUEST', 'EDITOR', or 'EDITOR_TEST'
export let mapName = "Untitled Map";
export let worldWidthDeg = 360;
export let worldHeightDeg = 180;
export let missilesEnabled = true;
export let gameTimeEnabled = false;
export let gameTimeDate = null; // {year, month, day}
export let gameTimeAccumulatorMs = 0;
export const gameTimeDayDurationMs = 500;

export let viewMode = "POLITICAL"; // 'POLITICAL' or 'FLAG'
export let allianceViewEnabled = false;
export let mapMode = 0; // 0=Political, 1=Terrain, 2=Supply, 3=Casualties, 4=Diplomacy
export let weatherEnabled = true;
export let dayNightEnabled = false;

export function toggleWeather() {
	weatherEnabled = !weatherEnabled;
	playClickSound();
	const weatherBtn =
		typeof document !== "undefined"
			? document.getElementById("toggle-weather-btn")
			: null;
	if (weatherBtn) {
		weatherBtn.classList.toggle("is-active", weatherEnabled);
		weatherBtn.setAttribute("aria-pressed", String(weatherEnabled));
	}
	influenceLayer?.requestRender?.(RENDER_LAYERS.ALL);
	return weatherEnabled;
}

export function toggleDayNight() {
	dayNightEnabled = !dayNightEnabled;
	playClickSound();
	const dayNightBtn =
		typeof document !== "undefined"
			? document.getElementById("toggle-daynight-btn")
			: null;
	if (dayNightBtn) {
		dayNightBtn.classList.toggle("is-active", dayNightEnabled);
		dayNightBtn.setAttribute("aria-pressed", String(dayNightEnabled));
	}
	influenceLayer?.requestRender?.(RENDER_LAYERS.ALL);
	return dayNightEnabled;
}

export function setMapMode(nextMode) {
	const clamped = Math.max(0, Math.min(4, Number(nextMode) || 0));
	mapMode = clamped;
	// Keep Diplomacy mode cleanly paired with alliance palette outside war
	const wantAlliance = clamped === 4;
	if (allianceViewEnabled !== wantAlliance && gameState !== "SIMULATING") {
		allianceViewEnabled = wantAlliance;
		const cb =
			typeof document !== "undefined"
				? /** @type {HTMLInputElement | null} */ (
						document.getElementById("alliance-view-checkbox")
					)
				: null;
		if (cb) cb.checked = wantAlliance;
		const settingsCb =
			typeof document !== "undefined"
				? /** @type {HTMLInputElement | null} */ (
						document.getElementById("show-alliance-checkbox")
					)
				: null;
		if (settingsCb) settingsCb.checked = wantAlliance;
	}
	const dock =
		typeof document !== "undefined"
			? document.getElementById("map-mode-dock")
			: null;
	if (dock) {
		dock.querySelectorAll("[data-map-mode]").forEach((btn) => {
			const active = Number(btn.getAttribute("data-map-mode")) === clamped;
			btn.classList.toggle("is-active", active);
			btn.setAttribute("aria-pressed", String(active));
		});
	}
	influenceLayer?.requestRender?.(RENDER_LAYERS.ALL);
}

function bindMapModeDock() {
	if (typeof document === "undefined") return;
	const dock = document.getElementById("map-mode-dock");
	if (!dock) return;
	dock.querySelectorAll("[data-map-mode]").forEach((btn) => {
		btn.addEventListener("click", () => {
			playClickSound();
			setMapMode(Number(btn.getAttribute("data-map-mode")));
		});
	});
	const weatherBtn = document.getElementById("toggle-weather-btn");
	if (weatherBtn) {
		weatherBtn.classList.toggle("is-active", weatherEnabled);
		weatherBtn.setAttribute("aria-pressed", String(weatherEnabled));
		weatherBtn.addEventListener("click", toggleWeather);
	}
	const dayNightBtn = document.getElementById("toggle-daynight-btn");
	if (dayNightBtn) {
		dayNightBtn.classList.toggle("is-active", dayNightEnabled);
		dayNightBtn.setAttribute("aria-pressed", String(dayNightEnabled));
		dayNightBtn.addEventListener("click", toggleDayNight);
	}
}
bindMapModeDock(); // when true, alliances override colors/flags in political/flag views
export let showCountryLabels = true;
export let showAdminRegions = true;
export let showNonCapitalCities = true;
// Cache for screen-space label curves so they don't move with the camera
export const countryLabelAnchors = new Map(); // key: `${countryId}:${regionIndex}` -> { name, points, fontSize }
export let showBattleIndicators = true;
// Settings > Visuals: captured land fades from its previous side's colour.
export let borderFadeEnabled = false;
export let showWarPlans = true;
// Side leaders used to coordinate strong plans.
export let generals = [];
export const DEFAULT_SIDE_COLORS = [
	"rgba(255, 50, 50, 0.5)",
	"rgba(50, 100, 255, 0.5)",
	"rgba(255, 200, 0, 0.5)",
	"rgba(0, 200, 100, 0.5)",
	"rgba(180, 50, 220, 0.5)",
	"rgba(255, 130, 0, 0.5)",
	"rgba(0, 210, 210, 0.5)",
	"rgba(200, 200, 200, 0.5)",
];
export const MAX_SIDES = 8;
export let sides = [[], []];
let _attackers = sides[0];
let _defenders = sides[1];
export let activeSideIndex = 0;
export let ffaMode = false;
export let randomWarMode = false;
export let adjacencyCache = null;

export let sideColors = [...DEFAULT_SIDE_COLORS];
export let lastSelectionTime = 0;
export let lastSelectedId = -1;
export const sideSoldiers = new Float64Array(MAX_SIDES);
export const initialSideSoldiers = new Float64Array(MAX_SIDES);
// Uncommitted personnel available for new formations. `sideSoldiers` remains
// total surviving personnel for the HUD, reports, and war-phase calculations.
export const sideRecruitableManpower = new Float64Array(MAX_SIDES);
export const soldiersPerUnit = new Float64Array(MAX_SIDES).fill(
	CONFIG.UNIT_TO_SOLDIER_RATIO,
);
export const manualSideManpower = new Array(MAX_SIDES).fill(null);
export let units = [];
export let activeBattles = [];
export const _battleHash = new Map(); // spatial hash: gridKey -> battle object reference

export let capitalLostCountries = new Set();
export let bombs = [];
export let explosions = [];
export let bases = [];
export let cities = [];
export let activeTheaterCities = [];

export let influenceLayer = null;
export let rawGeoJsonData = null;
export let customCountryData = {
	name: "",
	color: "",
	flagUrl: null,
};
export let editingCountryId = -1;
export let editingCityId = -1;
export const selectedCountryIds = new Set();
export let selectingOverlordForId = -1;
export let selectingAllyForId = -1;
export let peaceSelection1 = null;
export let isPainting = false;
export let lastPaintLatLng = null;
export let brushSize = 0.5;
export let isCustomTerrain = false;
export let cinematicMode = false;
export let mediaRecorder = null;
export let recordedChunks = [];

// Overlay System State
export let customSatelliteUrl = null;
export let customSatelliteImg = null;
export let referenceImageUrl = null;
export let referenceOverlay = null; // Native reference image
export let refHandles = []; // Native reference handles
export let refOpacity = 0.5;
export let refScale = 1.0;
export let refAboveTerrain = false;
export let paintMaskId = -1; // -1 means no mask, >= 0 restricts painting to that ID
export let peaceTreatiesDisabled = false;
export let bombsDisabled = false;

export let sideUids = [];
export const hostileSidePairs = new Set();
export let hostilityMatrix = new Uint8Array(MAX_SIDES * MAX_SIDES);
let _nextSideUid = 1;
export let mountainsEnabled = true;
export let showUnitsVisually = true;
export let hideCurvedLabels = false;
export let disableCountryGradient = false;
// When false, hiddenBuffState is ignored and only visible buffState is used.
export let invisibleBuffsEnabled =
	getCookie("mw_disable_invis_buffs") !== "true";
export let cityEditMode = null; // 'CREATE' | 'MOVE' | null
export let animationFrameId = null;
export let backgroundTickId = null;
export let simFrameCount = 0;
let _simTickCount = 0; // per-simulation-tick counter (unlike simFrameCount which is per-visual-frame)

let warGraceEndTick = 0;
export let simSpeed = 3.0;
let _perfLastTime = 0;
let _perfFrameTimeSum = 0;
let _perfFrameCount = 0;
let _isBenchmarking = false;
let _isBenchmarkWarmingUp = false;
let _perfBenchmarkEnd = 0;
let _perfSamples = [];
let _benchmarkUnitsPerSide = null;
let _benchmarkForcePersonnelPerSide = null;
let _benchmarkResolve = null;
let _benchmarkReject = null;
let _benchmarkMetadata = null;
let _benchmarkTimeoutId = null;
let _benchmarkRestoreSettings = null;
let _benchmarkSuppressAutomaticPuppets = false;
let _perfPendingFrameEntry = null;
let _perfLongTaskObserver = null;
let _lastPerfSuite = null;
let _lastPerfSuiteRuns = [];
let _perfTraceMeasureCount = 0;
export let _cachedP1T = 0,
	_cachedP2T = 0;
const _simulationJobs = {
	clear: noop,
	enqueue: noop,
	has: () => false,
	hasPending: () => false,
	step: noop,
};

let _simulationWorldGeneration = 0;
let _territoryLedger = null;
let _territoryLedgerSnapshot = null;
let _territoryLedgerDecisionTick = Number.NEGATIVE_INFINITY;
let _territoryLedgerCitiesSource = null;
let _territoryLedgerCitiesLength = -1;
let _territoryLedgerCitiesRevision = 0;
let _territoryLedgerAppliedCitiesRevision = -1;
let _coastalTopologyReady = false;
let _coastalLandIndices = [];
const _frameSimulationCommitFlags = new Set();

const _pendingProposalSides = [];
const _pendingProposalSideSet = new Set();

export let _cachedSoldierEls = [];
export let _cachedSideUnitCounts = [];
export let _cachedSideSoldierEsts = [];
export let _cachedSideTerritoryCounts = [];
export let _cachedSideTerritoryPcts = [];
export let _cachedCityEls = [];
export let _cachedUnitCountSpans = [];
export let _cachedTerritoryCtrlEls = [];
export let _cachedMomentumEls = [];
export let _cachedTerritorySegEls = [];

const PHASE_CONFIG = {
	ADVANCING: { color: "#2ecc71", symbol: "▲" },
	STALEMATE: { color: "#f39c12", symbol: "◆" },
	RETREATING: { color: "#e74c3c", symbol: "▼" },
	COLLAPSING: { color: "#c0392b", symbol: "✗" },
};

export function rebuildHostilityMatrix() {
	ensureSideIdentities();
	hostilityMatrix = createHostilityMatrix(
		sides.length,
		hostileSidePairs,
		sideUids,
		MAX_SIDES,
	);
	_frontlinePolys = {};
	invalidateFrontlineField();
	for (const u of units) {
		if (
			u._cachedTarget &&
			!areSidesHostile(u.sideIndex, u._cachedTarget.sideIndex)
		) {
			u._cachedTarget = null;
		}
	}
	reconcileOperationalAiLifecycle("hostility-matrix");
	return hostilityMatrix;
}

export function resetSideHostilities() {
	ensureSideIdentities(true);
	for (let a = 0; a < sides.length; a++) {
		if (!sides[a]?.length) continue;
		for (let b = a + 1; b < sides.length; b++) {
			if (!sides[b]?.length) continue;
			hostileSidePairs.add(sidePairKey(sideUids[a], sideUids[b]));
		}
	}
	rebuildHostilityMatrix();
}

export function setSidesHostile(sideA, sideB, hostile = true) {
	ensureSideIdentities();
	const uidA = sideUids[sideA];
	const uidB = sideUids[sideB];
	if (!uidA || !uidB || sideA === sideB) return false;
	const key = sidePairKey(uidA, uidB);
	if (hostile) hostileSidePairs.add(key);
	else hostileSidePairs.delete(key);
	rebuildHostilityMatrix();
	return true;
}

function compactVariableStrengthFormationsForSide(
	sideIdx,
	targetPersonnel = null,
) {
	const formations = units.filter(
		(unit) => unit.sideIndex === sideIdx && unit.kind === "army",
	);
	if (formations.length === 0) return 0;
	const existingPersonnel = formations.reduce(
		(sum, unit) => sum + getLiveFormationPersonnel(unit),
		0,
	);
	const totalPersonnel = Math.max(
		formations.length,
		Math.round(targetPersonnel ?? existingPersonnel),
	);
	const budget = Math.min(
		formations.length,
		chooseFormationBudget(totalPersonnel, {
			basePersonnelPerFormation: CONFIG.UNIT_TO_SOLDIER_RATIO,
			preserveSmallWarsUpTo: 1_500_000,
			largePersonnelPerFormation: 1500,
			maxFormations: CONFIG.MAX_UNITS_PER_SIDE,
		}),
	);
	const countryGroups = new Map();
	for (const formation of formations) {
		let group = countryGroups.get(formation.sovereignId);
		if (!group) {
			group = [];
			countryGroups.set(formation.sovereignId, group);
		}
		group.push(formation);
	}
	const groups = [...countryGroups.entries()].sort(
		([leftId], [rightId]) => Number(leftId) - Number(rightId),
	);
	// Weight by each country's current personnel so countries keep their own
	// strength (e.g. real force data); equal formations reduce to the count.
	const groupWeights = groups.map(([countryId, group]) => ({
		countryId,
		weight:
			group.reduce((sum, unit) => sum + getLiveFormationPersonnel(unit), 0) ||
			group.length,
	}));
	const personnelQuotas = allocateLargestRemainderQuotas(
		groupWeights,
		totalPersonnel,
	);
	const personnelByCountry = new Map(
		personnelQuotas.map((entry) => [entry.countryId, entry.quota]),
	);
	if (budget >= formations.length) {
		for (const [rawCountryId, group] of groups) {
			const descriptors = distributeFormationPersonnel(
				Math.max(
					group.length,
					personnelByCountry.get(Number(rawCountryId)) ?? group.length,
				),
				group.length,
				{ nominalPersonnel: CONFIG.UNIT_TO_SOLDIER_RATIO },
			);
			for (let index = 0; index < group.length; index++) {
				setUnitFormationPersonnel(group[index], descriptors[index].personnel);
			}
		}
		soldiersPerUnit[sideIdx] = CONFIG.UNIT_TO_SOLDIER_RATIO;
		return formations.length;
	}

	const minimumMarkers = Math.min(budget, groups.length);
	const markerRemainder = Math.max(0, budget - minimumMarkers);
	const markerQuotas = allocateLargestRemainderQuotas(
		groupWeights,
		markerRemainder,
	);
	const markerQuotaByCountry = new Map(
		markerQuotas.map((entry) => [entry.countryId, entry.quota]),
	);
	for (let index = 0; index < minimumMarkers; index++) {
		const countryId = Number(groups[index][0]);
		markerQuotaByCountry.set(
			countryId,
			(markerQuotaByCountry.get(countryId) || 0) + 1,
		);
	}
	const retained = new Set();
	for (const [rawCountryId, group] of groups) {
		const countryId = Number(rawCountryId);
		const quota = Math.min(
			group.length,
			markerQuotaByCountry.get(countryId) || 0,
		);
		if (quota <= 0) continue;
		const descriptors = distributeFormationPersonnel(
			personnelByCountry.get(countryId) || quota,
			quota,
			{ nominalPersonnel: CONFIG.UNIT_TO_SOLDIER_RATIO },
		);
		for (let markerIndex = 0; markerIndex < quota; markerIndex++) {
			const sourceIndex = Math.min(
				group.length - 1,
				Math.floor((markerIndex * group.length) / quota),
			);
			const survivor = group[sourceIndex];
			setUnitFormationPersonnel(survivor, descriptors[markerIndex].personnel);
			retained.add(survivor);
		}
	}
	units = units.filter(
		(unit) =>
			unit.sideIndex !== sideIdx || unit.kind !== "army" || retained.has(unit),
	);
	soldiersPerUnit[sideIdx] = CONFIG.UNIT_TO_SOLDIER_RATIO;
	return retained.size;
}

function applyPendingBenchmarkForceOverride() {
	const target = _benchmarkForcePersonnelPerSide;
	if (!Number.isFinite(target) || target <= 0) return;
	for (let sideIndex = 0; sideIndex < sides.length; sideIndex++) {
		manualSideManpower[sideIndex] = target;
		compactVariableStrengthFormationsForSide(sideIndex, Math.round(target));
	}
	for (const unit of units) unit.deployTicks = 0;
	_benchmarkForcePersonnelPerSide = null;
}

function resetSimulationOptimizationRuntime() {
	_simulationWorldGeneration++;
	_simulationJobs.clear("world-reset");

	soldiersPerUnit.fill(CONFIG.UNIT_TO_SOLDIER_RATIO);
	_territoryLedgerSnapshot = null;
	_territoryLedgerDecisionTick = Number.NEGATIVE_INFINITY;
	_territoryLedgerCitiesSource = null;
	_territoryLedgerCitiesLength = -1;
	_territoryLedgerAppliedCitiesRevision = -1;
	_coastalTopologyReady = false;
	_coastalLandIndices = [];
	_pendingProposalSides.length = 0;
	_pendingProposalSideSet.clear();

	_territoryLedger = createRuntimeTerritoryLedger();
	_frameSimulationCommitFlags.clear();
	presentationScheduler.reset();
	unitSpatialMirror?.reset();
	_lastCombatantsHudAt = Number.NEGATIVE_INFINITY;
	_lastCasualtyHudAt = Number.NEGATIVE_INFINITY;
}

function resetOperationalAiRuntime() {
	window.__mwAiOperationReveal = null;
	_aiTaskForcesBySide = new Map();
	_aiTaskForceTransitionById.clear();
	_aiPendingLandingHandoffs.clear();
	_aiLastOperationsTick = Number.NEGATIVE_INFINITY;
	_aiOperationsDirty = true;
	for (const unit of units) {
		unit._taskForceUid = null;
		unit._taskForceRole = null;
		unit._taskForceOrder = null;
	}
}

export let _casualtyStructureKey = "";
export let _casualtyValueEls = {};
export let _casualtySideMpEls = {};
export let isPaused = false;
export let frameAccumulator = 0;
export let lastTreatyTick = 0;
export const sideCasualties = new Float64Array(MAX_SIDES);
export const countryCasualties = new Map();
export const casualtyByAttacker = new Map(); // Map<victimCountryId, Map<attackerSovereignId, loss>>
export let initialCombatants = []; // Tracks nations that started the war for stable casualty menu display
export let flagCodes = null;

export let currentScenarioContext = null; // { id, name, ownerUsername }
export function setCurrentScenarioContext(value) {
	currentScenarioContext = value;
}

export let godModeActive = false;
export let godBombActive = false;
export let godBombSourceId = -1;
export let buffedSideIdx;
export let preGodModeState = "SIMULATING";
export const latestCountryStats = new Map();
export let disableFullscreen = true;

let _warOverviewSides = [];
let _warOverviewLastUpdate = -Infinity;
const _liveSideCombatPower = new Float64Array(MAX_SIDES);

let _warLifecycleToken = 0;
const _warLifecycleTimers = new Set();

function invalidateWarLifecycleTimers() {
	_warLifecycleToken++;
	for (const timer of _warLifecycleTimers) clearTimeout(timer);
	_warLifecycleTimers.clear();
	return _warLifecycleToken;
}

function scheduleWarLifecycleCallback(
	callback,
	delay,
	token = _warLifecycleToken,
) {
	const timer = setTimeout(() => {
		_warLifecycleTimers.delete(timer);
		if (token !== _warLifecycleToken) return;
		callback();
	}, delay);
	_warLifecycleTimers.add(timer);
	return timer;
}

const PERF_TICK_HISTORY_LIMIT = 4096;
const PERF_FRAME_HISTORY_LIMIT = 4096;
const PERF_SPIKE_HISTORY_LIMIT = 200;
const PERF_LONG_TASK_HISTORY_LIMIT = 200;
const PERF_MEMORY_HISTORY_LIMIT = 240;
const PERF_EXCLUSIVE_PHASES = [
	"prePlans",
	"plans",
	"neutralBorder",
	"recruit",
	"unitLoop",
	"post",
];

// ── Global perf profiler init (once at module load, before any tick code runs) ──
window.__perf = createPerfState();

// High-performance spatial cache for unit culling and combat
export const unitSpatialHash = new Map();
// Per-side spatial buckets for combat scans (Phase 1+); renderer uses unitSpatialHash only
export const unitHashBySide = Array.from(
	{ length: MAX_SIDES },
	() => new Map(),
);
export const UNIT_HASH_CELL_SIZE = 2.5; // Degrees per spatial bucket

// Phase 2.1: Persistent tick caches (reused via .clear() to reduce GC pressure)
const _tickCombatantIds = new Set();
const _tickCountryToSideMap = new Map();
const _tickCountryToCityCount = new Map();
const _tickCountryCapitalLost = new Map();
const _tickCitiesBySovereign = new Map();
const _tickMetadataById = new Map();
const _tickCountryById = new Map();
const _tickCityGridIndexSet = new Set();
const _tickSideAllyIdSets = [];
const _tickSideSupportIdSets = [];
const _influenceActiveSideIndices = [];
const _influenceHostileSideIndices = Array.from(
	{ length: MAX_SIDES },
	() => [],
);
const _influenceNeighborCountryIds = new Int32Array(8);
const _influenceNeighborCountryCounts = new Uint8Array(8);
const _influenceNeighborDx = new Int8Array([0, 0, 1, -1, 1, 1, -1, -1]);
const _influenceNeighborDy = new Int8Array([1, -1, 0, 0, 1, -1, 1, -1]);
let _influenceCityGridSource = null;
let _influenceCityGridSourceLength = -1;
let _influenceCityGridWorldGeneration = -1;
let _influenceCoalitionSignature = "";
let _influenceFrontierQueued = new Uint8Array(0);
let _influenceFrontierQueue = [];
let _influenceFrontierCursor = 0;
let _influenceFrontierPriorityQueue = [];
let _influenceFrontierPriorityCursor = 0;
let _influenceFrontierWorldGeneration = -1;
const INFLUENCE_FRONTIER_BACKLOG_LIMIT = 16_384;
const INFLUENCE_FRONTIER_PRIORITY_LIMIT = 8_192;
export const _tickUnitsBySide = [];
const _tickUnitGridIdx = new Map();
let _tickAllCombatants = [];
let _unitLiveGeneration = 0;
const _tacticalGrid = { bySide: new Map() };
let _planBfsSeen = new Uint32Array(0);
let _planBfsParent = new Int32Array(0);
let _planBfsQueue = new Int32Array(0);
let _planBfsGeneration = 0;
const STRATEGIC_COHORT_COUNT = 4;
const CITY_CANDIDATE_CACHE_LIMIT = 32;
const CITY_WATER_CHECK_LIMIT = 4;
const CITY_OBJECTIVE_REFRESH_INTERVAL = 12;
let _strategicTargetGeneration = 0;
let _enemyCityCacheGeneration = -1;
let _enemyCityCacheSource = null;
let _enemyCityCandidatesBySide = [];
const _mopUpOwnedCellCache = new Map();
const _mopUpDeJureCellCache = new Map();

// Temporary diagnostics for cross-war state/capitulation bugs.
export const aiCountryState = new Map();
export let _sidePosture = []; // per-side auto posture (OFFENSIVE/BALANCED/DEFENSIVE)
export let _sideMomentumHistory = []; // per-side: array of {tick, controlled} entries
export let _sideWarPhase = []; // per-side: "ADVANCING" | "STALEMATE" | "RETREATING" | "COLLAPSING"
let _lastCapitulationTick = Number.NEGATIVE_INFINITY;
// Country id -> simulation tick its capital last fell, for the morale shock.
let _capitalFallTick = new Map();
// Sealed pockets mirrored from the simulation for the map overlay.
export let encirclementPockets = [];
export let _warPlan = []; // per-side war plan: { type, phase, target, ... }
export const _navalPlan = []; // per-side naval invasion plan (1 per side max)
export const _navalSupplyPlan = []; // per-side naval supply run plan (1 per side max)
export const _transportPlan = []; // per-side transport plan (1 per side max)
export const _coastalDefensePlan = []; // per-side coastal defense passive overlay
export const _neutralGarrisonPlan = []; // per-side neutral border garrison plans
// victimId -> occupation suppression plan
export const _defenderReactionPlan = []; // per-side emergency DEFEND at enemy naval beachhead
export let _frontIntelBySide = []; // per-side tactical front/theater summaries
export const _aiPlanMemory = new Map(); // key: side:type:target -> recent plan outcome data
export let _aiDebugPlans = []; // per-side diagnostics for the war plan overlay/console
// stable side UID -> observer-scoped contact state
export let _aiTaskForcesBySide = new Map(); // stable side UID -> coalition task-force list

const _aiTaskForceTransitionById = new Map();

const _aiPendingLandingHandoffs = new Map();
let _aiLastOperationsTick = Number.NEGATIVE_INFINITY;
let _aiOperationsDirty = true;

const _proposalReassessTick = []; // per-side last reassessment tick
// per-side cached scored proposals
const _planReassessNeeded = []; // per-side flag: force immediate reassessment
// per-side flag: directive replacement is not an AI failure
const _sidePrevControlled = []; // per-side total controlled cells on last territory check
const _sidePrevStrengthRatio = []; // per-side force ratio vs enemies
const _sidePrevPosture = []; // per-side posture string from previous tick

function rebaseSecondaryWarPlanSlotsForSideAppend(previousSideCount) {
	for (let sideIndex = previousSideCount - 1; sideIndex >= 0; sideIndex--) {
		const previousSlot = sideIndex + previousSideCount;
		const nextSlot = sideIndex + previousSideCount + 1;
		_warPlan[nextSlot] = _warPlan[previousSlot];
		_warPlan[previousSlot] = null;
	}
}

export const WAR_PLAN_TYPES = [
	"DEFEND",
	"PUSH_FRONT",
	"CAPTURE_CITY",
	"ENCIRCLE",
	"NAVAL_INVASION",
	"NAVAL_SUPPLY",
	"COASTAL_DEFENSE",
	"NEUTRAL_GARRISON",
	"TRANSPORT",
];
export const WAR_PLAN_PHASES = [
	"PREPARATION",
	"EXECUTION",
	"CONSOLIDATION",
	"GATHERING",
	"EMBARKATION",
	"TRANSIT",
	"LANDING",
	"DELIVERED",
];
export const AI_DESPERATION = {
	OFFENSE_MIN_WAR_TICKS: 1200, // ~20s at 60fps
	OFFENSE_STALL_TICKS: 900, // sustained stall before "push harder"
	OFFENSE_STALL_DELTA_FRAC: 0.002, // <=0.2% map gain counts as stalled
	DEFENSE_TRIGGER_RATIO: 0.4, // under 40% land -> defensive desperation
	LAST_STAND_TRIGGER_RATIO: 0.22, // under 22% land -> last stand
	CITY_RATIO_DEFENSE_TRIGGER: 0.35, // under 35% of starting cities -> defensive desperation
	CITY_RATIO_LAST_STAND_TRIGGER: 0.2, // under 20% of starting cities -> last stand
	PEACE_PRESSURE_PROPOSAL_BASE: 0.001, // base treaty proposal chance
	PEACE_PRESSURE_PROPOSAL_MULT_MAX: 5.0, // cap additional desperation pressure
};
export const AI_POSTURE = {
	NORMAL: "NORMAL",
	LAST_STAND: "LAST_STAND",
	DEFENSIVE_DESPERATION: "DEFENSIVE_DESPERATION",
	OFFENSIVE_DESPERATION: "OFFENSIVE_DESPERATION",
	UNDER_MOBILIZED: "UNDER_MOBILIZED",
};
export const AI_MOBILIZATION = {
	INITIAL_SPAWN_FRAC: 0.18, // spawn ~18% of theoretical force at war start
	INITIAL_SPAWN_MIN: 2, // each nation starts with a tiny standing force
	START_FROM_FRONT_CHANCE: 0.25, // mostly start behind lines, not fully on border
	EARLY_TICKS: 1800, // first ~30s at 60fps = mobilization phase
	EARLY_RECRUIT_MULT: 2.3, // recruit faster early to fill armies over time
};

// Frontline Distance Field: pre-computed per-cell direction toward nearest frontline cell.
// Updated once every FRONTLINE_FIELD_UPDATE_INTERVAL ticks instead of scanning per-unit.
// Each entry stores [dirLat, dirLng] packed as two Float32 values.
export let frontlineDirLat = null; // Float32Array, length = gridWidth * gridHeight
export let frontlineDirLng = null; // Float32Array, length = gridWidth * gridHeight
export let frontlineFieldTick = -999; // sim tick when the latest worker request was dispatched
export const FRONTLINE_FIELD_UPDATE_INTERVAL = 150; // rebuild field via worker every N ticks (15→30→60→150)
export const _simWorker = null; // Web Worker for async frontline BFS
export let _workerBusy = false;
let _frontlineWorkerPending = false;
let _frontlineWorkerPendingField = false;
let _frontlineWorkerPendingLayout = false;
const _frontlineWorkerRequestId = 0;
const _frontlineWorkerActiveRequestId = 0;
const _frontlineWorkerActiveField = false;
const _frontlineWorkerActiveLayout = false;
let _frontlineWorkerGeneration = 0;
let _frontlineTerritoryGeneration = 0;
let _frontlineLayoutApplyPendingMs = 0;
let _frontlineSlotApplyPendingMs = 0;
// Frontline polyline system: distributed unit stationing along war fronts
export let _frontlinePolys = {};
export let _neutralBorderPolys = {}; // combatant-vs-neutral border polylines for garrison stationing
let _neutralBorderCacheSignature = "";
let _politicalMapRevision = 0;
export let _frontlinePolyTick = -999;
export const FRONTLINE_POLY_UPDATE_INTERVAL = 30; // visual frames between polyline rebuilds (15→30)

// Grid dimensions calculated after settings choice
export let gridWidth = 0,
	gridHeight = 0,
	worldControlMap,
	deJureMap,
	provinceMap,
	occupationMap,
	sideInfluenceMaps,
	dominantSideMap,
	primaryOccupierMap,
	landMask,
	biomeMask,
	terrainMask;
// Land cells on a major river bank, rebuilt at each war start (null off-Earth).
export let riverMask = null;

// Live Battlefront Inspector state (AI-only observer mode)
let activeInspectedBattle = null;
let lastBattleInspectorRefreshMs = 0;

function closeBattleInspector() {
	activeInspectedBattle = null;
	const el = document.getElementById("battle-inspector");
	if (el) el.style.display = "none";
}

function renderBattleInspector(battle, isAutoRefresh = false) {
	const panel = document.getElementById("battle-inspector");
	const locEl = document.getElementById("battle-inspector-location");
	const modsEl = document.getElementById("battle-inspector-modifiers");
	const bodyEl = document.getElementById("battle-inspector-body");
	if (!panel || !bodyEl || !battle) {
		closeBattleInspector();
		return;
	}
	const report = influenceLayer?.inspectBattleCluster?.(battle);
	if (!report?.sides?.length) {
		if (isAutoRefresh) closeBattleInspector();
		return;
	}
	activeInspectedBattle = battle;
	lastBattleInspectorRefreshMs = performance.now();

	if (locEl) {
		const latDir = report.lat >= 0 ? "N" : "S";
		const lngDir = report.lng >= 0 ? "E" : "W";
		const coordStr = `${Math.abs(report.lat).toFixed(1)}°${latDir}, ${Math.abs(report.lng).toFixed(1)}°${lngDir}`;
		locEl.textContent = report.modifiers.cityName
			? `${report.modifiers.cityName.toUpperCase()} · ${coordStr}`
			: coordStr;
	}

	if (modsEl) {
		modsEl.textContent = "";
		const addChip = (label, danger = false) => {
			const chip = document.createElement("span");
			chip.className = danger
				? "battle-mod-chip battle-mod-chip--danger"
				: "battle-mod-chip";
			chip.textContent = label;
			modsEl.appendChild(chip);
		};
		if (report.modifiers.mountains) addChip("MOUNTAIN TERRAIN");
		if (report.modifiers.river) addChip("RIVER CROSSING");
		if (report.modifiers.cityName) {
			addChip(
				locEl
					? "URBAN TERRAIN"
					: `URBAN: ${report.modifiers.cityName.toUpperCase()}`,
			);
		}
		if (report.modifiers.encirclement) addChip("POCKET ENCIRCLEMENT", true);
	}

	bodyEl.textContent = "";
	for (const s of report.sides) {
		const card = document.createElement("div");
		card.className = "battle-side-card";
		card.style.borderLeftColor = s.color;

		const top = document.createElement("div");
		top.className = "battle-side-top";
		const nameEl = document.createElement("span");
		nameEl.className = "battle-side-name";
		nameEl.textContent = s.primaryCountryName;
		const menEl = document.createElement("span");
		menEl.className = "battle-side-men";
		menEl.textContent =
			s.personnel >= 1_000_000
				? `${(s.personnel / 1_000_000).toFixed(2)}M · ${s.divisions} DIV`
				: `${(s.personnel / 1000).toFixed(1)}K · ${s.divisions} DIV`;
		top.append(nameEl, menEl);
		card.appendChild(top);

		const orgRow = document.createElement("div");
		orgRow.className = "battle-org-row";
		const orgLabel = document.createElement("span");
		orgLabel.textContent = "ORG";
		const track = document.createElement("div");
		track.className = "battle-org-track";
		const fill = document.createElement("div");
		fill.className = "battle-org-fill";
		fill.style.width = `${Math.max(4, Math.min(100, s.avgOrg))}%`;
		fill.style.background =
			s.avgOrg >= 60 ? "#3ec27a" : s.avgOrg >= 30 ? "#e2b243" : "#d94646";
		track.appendChild(fill);
		const orgPct = document.createElement("span");
		orgPct.textContent = `${s.avgOrg}%`;
		orgRow.append(orgLabel, track, orgPct);
		card.appendChild(orgRow);

		const arms = document.createElement("div");
		arms.className = "battle-arms-grid";
		const addArm = (label, extraClass = "") => {
			const pill = document.createElement("span");
			pill.className = extraClass
				? `battle-arm-pill ${extraClass}`
				: "battle-arm-pill";
			pill.textContent = label;
			arms.appendChild(pill);
		};
		if (s.infantry > 0) addArm(`INF × ${s.infantry}`);
		if (s.armor > 0) addArm(`ARM ○ ${s.armor}`, "battle-arm-pill--armor");
		if (s.artillery > 0) addArm(`ART • ${s.artillery}`);
		if (s.amphibious > 0) addArm(`AMPH × ${s.amphibious}`);
		if (s.encircledCount > 0)
			addArm(`CUT OFF ${s.encircledCount}`, "battle-arm-pill--encircled");
		card.appendChild(arms);
		bodyEl.appendChild(card);
	}

	panel.style.display = "block";
}

document
	.getElementById("battle-inspector-close-btn")
	?.addEventListener("click", () => {
		playClickSound();
		closeBattleInspector();
	});
export function setBombsDisabled(val) {
	bombsDisabled = val;
}
export function markTerritoryCellsChanged(cellIndices) {
	if (!cellIndices?.[Symbol.iterator]) return 0;
	_politicalMapRevision++;
	_neutralBorderCacheSignature = "";
	const changed = _territoryLedger?.markCellsChanged(cellIndices, true) || 0;
	influenceLayer?.notifyControlCellsChanged(cellIndices);
	return changed;
}
function invalidateTerritoryLedgerCities() {
	_territoryLedgerCitiesRevision++;
	_influenceCityGridSource = null;
}
export function setCities(val) {
	cities = val;
	invalidateTerritoryLedgerCities();
}
export function setCountryMetadata(val) {
	countryMetadata = val;
}
export function setCustomSatelliteImg(val) {
	customSatelliteImg = val;
}
export function setCustomSatelliteUrl(val) {
	customSatelliteUrl = val;
}
export function setGameState(val) {
	gameState = val;
	document.getElementById("affairs-toggle").hidden =
		!liveWorldEnabled || (val !== "SIMULATING" && val !== "LIVE_PEACE");
	simulationClient.syncControls();
}
export function setGodBombActive(val) {
	godBombActive = val;
}
export function setGodBombSourceId(val) {
	godBombSourceId = val;
}
export function setBuffedSideIdx(val) {
	buffedSideIdx = val;
}
export function setImportScenarioBuffer(val) {
	importScenarioBuffer = val;
}
export function setDisableCountryGradient(val) {
	disableCountryGradient = val;
}
export function setGameMode(val) {
	gameMode = val;
}
export function setInitialCitiesSnapshot(val) {
	initialCitiesSnapshot = val;
}
export function setInitialCountryMetadataSnapshot(val) {
	initialCountryMetadataSnapshot = val;
}
export function setInitialDeJureMapSnapshot(val) {
	initialDeJureMapSnapshot = val;
}
export function setInitialLandMaskSnapshot(val) {
	initialLandMaskSnapshot = val;
}
export function setInitialProvinceMapSnapshot(val) {
	initialProvinceMapSnapshot = val;
}
export function setInitialWorldControlMapSnapshot(val) {
	initialWorldControlMapSnapshot = val;
}
export function setIsCustomTerrain(val) {
	isCustomTerrain = val;
}
export function setMissilesEnabled(val) {
	missilesEnabled = val;
}

export function setRawGeoJsonData(val) {
	rawGeoJsonData = val;
}
export function setRefAboveTerrain(val) {
	refAboveTerrain = val;
}
export function setReferenceImageUrl(val) {
	referenceImageUrl = val;
}
export function setSelectedImportCountryId(val) {
	selectedImportCountryId = val;
}
export function setQueuedScenarioAction(val) {
	queuedScenarioAction = val;
}
export function setRefOpacity(val) {
	refOpacity = val;
}
export function setRefScale(val) {
	refScale = val;
}
export function setSideInfluenceMaps(val) {
	sideInfluenceMaps = val;
}
export function setNeutralBorderPolys(val) {
	_neutralBorderPolys = val;
	_neutralBorderCacheSignature = "";
}
export function setDominantSideMap(val) {
	dominantSideMap = val;
}
export function setReferenceOverlay(val) {
	referenceOverlay = val;
}
// ── State setters for module imports (ES imports are read-only) ────
export function setAdjacencyCache(val) {
	adjacencyCache = val;
}

// Snapshots of borders at scenario start for quick restart
export let initialWorldControlMapSnapshot = null;
export let initialDeJureMapSnapshot = null;
export let initialProvinceMapSnapshot = null;
export let initialLandMaskSnapshot = null;
export let initialBiomeMaskSnapshot = null;
// Snapshots for releasables and metadata at scenario start so annexed nations are still releasable on quick restart
export let initialCountryMetadataSnapshot = null;
export let initialCitiesSnapshot = null;
export let countryMetadata = []; // Stores {feature, color, id}
export let _allianceCacheDirty = true;
export function markAllianceCacheDirty() {
	_allianceCacheDirty = true;
}
export function clearAllianceCacheDirty() {
	_allianceCacheDirty = false;
}
export let countryUrbanPop = new Map(); // countryId -> total urban population from city data
export let recruitModel = "balanced"; // "area" | "pop" | "balanced"

/** Sum city populations per country for use in army size estimation. */
export function computeCountryUrbanPop() {
	if (!cities || !worldControlMap) return;
	countryUrbanPop = new Map();
	for (const city of cities) {
		const idx = getGridIndex(city.lat, city.lng);
		if (idx === -1) continue;
		const ownerId = worldControlMap[idx];
		if (ownerId > 0 && city.pop > 0) {
			countryUrbanPop.set(
				ownerId,
				(countryUrbanPop.get(ownerId) || 0) + city.pop,
			);
		}
	}
}

// UI Elements
export const addSideBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("add-side-btn")
);
export const ffaToggleBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("ffa-toggle-btn")
);
export const sidesContainer = document.getElementById("sides-container");
export const editorToolbox = document.getElementById("editor-toolbox");
export const editorCreateBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-create-btn")
);
export const editorTestBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-test-btn")
);
export const editorSaveBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-save-btn")
);
export const editorLoadBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-load-btn")
);
export const editorPaintBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-paint-btn")
);
export const editorFillBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-fill-btn")
);
export const editorUnclaimBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-unclaim-btn")
);
export const editorTerrainBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-terrain-btn")
);
export const terrainTypeSelect = /** @type {HTMLSelectElement} */ (
	document.getElementById("terrain-type-select")
);
export const terrainControls = document.getElementById("terrain-controls");
export const editorPlaceDivisionBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-place-division-btn")
);
export const editorSaveMultiBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-save-multi-btn")
);
export const editorSaveAllZipBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-save-all-zip-btn")
);
export const editorLoadZipBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-load-zip-btn")
);
export const editorImportCountryBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-import-country-from-scenario-btn")
);
export const editorCityNewBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-city-new-btn")
);
export const editorCityClearBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-city-clear-btn")
);
export const editorToolsPage1Btn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-tools-page-1-btn")
);
export const editorToolsPage2Btn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-tools-page-2-btn")
);
export const editorToolsPage3Btn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-tools-page-3-btn")
);
export const editorToolsPage4Btn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-tools-page-4-btn")
);
export const editorToolsPage5Btn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-tools-page-5-btn")
);
export const editorExitBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-exit-btn")
);
export const editorMapSettingsBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("editor-map-settings-btn")
);
export const brushControls = document.getElementById("brush-controls");
export const brushSizeSlider = /** @type {HTMLInputElement} */ (
	document.getElementById("brush-size-slider")
);
export const brushSizeVal = document.getElementById("brush-size-val");
export const viewModeBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("view-mode-btn")
);
export const arrowsToggleBtn = document.getElementById("arrows-toggle-btn");
export const battlesToggleBtn = document.getElementById("battles-toggle-btn");
export const labelsToggleBtn = document.getElementById("labels-toggle-btn");
export const citiesToggleBtn = document.getElementById("cities-toggle-btn");
export const warplansToggleBtn = document.getElementById("warplans-toggle-btn");
export const allianceViewCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("alliance-view-checkbox")
);

// Fully retire the legacy ARROWS button so it no longer appears or controls alliance view.
if (arrowsToggleBtn) {
	arrowsToggleBtn.style.display = "none";
}

export const releaseModal = document.getElementById("release-modal");
export const releasableListContainer =
	document.getElementById("releasable-list");
export const closeReleaseModalBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("close-release-modal")
);

export const createCountryModal = document.getElementById(
	"create-country-modal",
);
export const confirmCreateBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("confirm-create-btn")
);
export const cancelCreateBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("cancel-create-btn")
);
export const newCountryNameInput = /** @type {HTMLInputElement} */ (
	document.getElementById("new-country-name")
);
export const newCountryColorInput =
	document.getElementById("new-country-color");
export const newCountryFlagInput = /** @type {HTMLInputElement} */ (
	document.getElementById("new-country-flag")
);

export const countryInspector = document.getElementById("country-inspector");
export const inspectNameInput = /** @type {HTMLInputElement} */ (
	document.getElementById("inspect-name-input")
);
export const inspectFlagInput = /** @type {HTMLInputElement} */ (
	document.getElementById("inspect-flag-input")
);
export const inspectFetchFlagBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("inspect-fetch-flag-btn")
);
export const inspectFlagPreview = /** @type {HTMLImageElement} */ (
	document.getElementById("inspect-flag-preview")
);
export const inspectColorSwatch = document.getElementById(
	"inspect-color-swatch",
);
export const inspectColorPicker = /** @type {HTMLInputElement} */ (
	document.getElementById("inspect-color-picker")
);
export const inspectPaintBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("inspect-paint-btn")
);
export const inspectPaintCoreBtn = /** @type {HTMLButtonElement | null} */ (
	document.getElementById("inspect-paint-core-btn")
);
export const inspectAnnexClickBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("inspect-annex-click-btn")
);
export const closeInspectorBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("close-inspector-btn")
);
export const inspectBuffBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("inspect-buff-btn")
);

export const annexCountryInput = /** @type {HTMLInputElement} */ (
	document.getElementById("annex-country-input")
);
export const annexCountryBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("annex-country-btn")
);
export const addAllyBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("add-ally-btn")
);
export const clearAlliesBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("clear-allies-btn")
);
export const allyList = document.getElementById("ally-list");
export const allianceFlagInput = /** @type {HTMLInputElement} */ (
	document.getElementById("alliance-flag-input")
);

// City inspector elements
export const cityInspector = document.getElementById("city-inspector");

// Import-from-scenario modal elements
export const importCountryModal = document.getElementById(
	"import-country-modal",
);
export const importScenarioSelect = /** @type {HTMLSelectElement} */ (
	document.getElementById("import-scenario-select")
);
export const importScenarioFileInput = /** @type {HTMLInputElement} */ (
	document.getElementById("import-scenario-file")
);
export const importCountrySearch = /** @type {HTMLInputElement} */ (
	document.getElementById("import-country-search")
);
export const importCountryCardList = document.getElementById(
	"import-country-card-list",
);
export const importCountryConfirmBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("import-country-confirm-btn")
);
export const importCountryCancelBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("import-country-cancel-btn")
);

// Temporary holder for loaded scenario used for country import
export let importScenarioBuffer = null; // { metadata, mapData, gridRes }
export let selectedImportCountryId = null;
export let importScenarioCountriesCache = []; // [{id,name,tiles,flagUrl}]
// Remember which scenario option was last used for import (e.g. builtin:modern_2022)
export let lastImportScenarioKey = null;

export function renderImportCountryCards(filterText = "") {
	if (!importCountryCardList) return;
	const ft = (filterText || "").toLowerCase();
	const filtered = importScenarioCountriesCache.filter(
		(c) => !ft || c.name.toLowerCase().includes(ft),
	);

	if (!filtered.length) {
		importCountryCardList.replaceChildren(
			el("div", {
				className: "import-country-card-list-div",
				text: "No countries match that search.",
			}),
		);
		return;
	}

	importCountryCardList.replaceChildren(
		...filtered.map((c) => {
			const selectedClass = c.id === selectedImportCountryId ? " selected" : "";
			const tilesLabel = c.tiles.toLocaleString();
			return el(
				"div",
				{
					className: `import-country-card${selectedClass}`,
					dataset: { countryId: c.id },
				},
				c.flagUrl
					? el("img", {
							className: "import-country-flag",
							props: { src: c.flagUrl },
						})
					: el("div", {
							className: "import-country-flag import-country-flag--empty",
						}),
				el(
					"div",
					{ className: "import-country-info" },
					el("div", { className: "import-country-name", text: c.name }),
					el("div", {
						className: "import-country-tiles",
						text: `${tilesLabel} tiles`,
					}),
				),
			);
		}),
	);

	// Wire selection handlers
	importCountryCardList
		.querySelectorAll(".import-country-card")
		.forEach((card) => {
			card.addEventListener("click", () => {
				const id = parseInt(card.getAttribute("data-country-id") || "0", 10);
				if (!id) return;
				selectedImportCountryId = id;
				importCountryCardList
					.querySelectorAll(".import-country-card")
					.forEach((c) => {
						c.classList.remove("selected");
					});
				card.classList.add("selected");
			});
		});
}

// Hook search box once
menu_controls.bindImportCountrySearchInput();
export const cityNameInput = /** @type {HTMLInputElement} */ (
	document.getElementById("city-name-input")
);
export const cityOwnerSelect = /** @type {HTMLSelectElement} */ (
	document.getElementById("city-owner-select")
);
export const cityCapitalCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("city-capital-checkbox")
);
export const cityMoveBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("city-move-btn")
);
export const cityDeleteBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("city-delete-btn")
);
export const cityCloseBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("city-close-btn")
);

export const presetLowBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("preset-low-btn")
);
export const presetDefaultBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("preset-default-btn")
);
export const launchBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("launch-btn")
);
export const musicVolumeSlider = /** @type {HTMLInputElement} */ (
	document.getElementById("music-volume-slider")
);
export const musicVolVal = document.getElementById("music-vol-val");
export const saveSkipCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("save-skip-checkbox")
);
export const mapResSelect = /** @type {HTMLSelectElement} */ (
	document.getElementById("map-res-select")
);
export const gridResSelect = /** @type {HTMLSelectElement} */ (
	document.getElementById("grid-res-select")
);
export const unitLimitSelect = /** @type {HTMLSelectElement} */ (
	document.getElementById("unit-limit-select")
);
export const customTrackInput = /** @type {HTMLInputElement} */ (
	document.getElementById("custom-track-input")
);
export const clearCustomTrackBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("clear-custom-track-btn")
);
export const showUnitsVisuallyCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-units-visually-checkbox")
);
export const disableUnitsVisuallyCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("disable-units-visually-checkbox")
);
export const showCurvedLabelsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-curved-labels-checkbox")
);
export const hideCurvedLabelsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("hide-curved-labels-checkbox")
);
export const disableAutoFullscreenCheckbox = document.getElementById(
	"disable-auto-fullscreen-checkbox",
);
export const showCountryGradientCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-country-gradient-checkbox")
);
export const disableCountryGradientCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("disable-country-gradient-checkbox")
);

export const useSystemFontCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("use-system-font-checkbox")
);
export const enableInvisibleBuffsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("enable-invisible-buffs-checkbox")
);
export const disableInvisibleBuffsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("disable-invisible-buffs-checkbox")
);
export const enableWorldReactionsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("enable-world-reactions-checkbox")
);
export const benchmarkBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("benchmark-btn")
);
export const perfOverlay = document.getElementById("perf-overlay");
export const benchmarkResults = document.getElementById("benchmark-results");
export const benchmarkStatsEl = document.getElementById("benchmark-stats");
export const benchmarkDismissBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("benchmark-dismiss-btn")
);

const settingsController = createSettingsController((id, value) => {
	switch (id) {
		case "show-mountains-checkbox":
			mountainsEnabled = Boolean(value);
			if (setupShowMountainsCheckbox)
				setupShowMountainsCheckbox.checked = Boolean(value);
			if (setupDisableMountainsCheckbox)
				setupDisableMountainsCheckbox.checked = !value;
			break;
		case "disable-mountains-checkbox":
			mountainsEnabled = !value;
			if (setupShowMountainsCheckbox)
				setupShowMountainsCheckbox.checked = !value;
			if (setupDisableMountainsCheckbox)
				setupDisableMountainsCheckbox.checked = Boolean(value);
			break;
		case "show-units-visually-checkbox":
			showUnitsVisually = Boolean(value);
			break;
		case "disable-units-visually-checkbox":
			showUnitsVisually = !value;
			break;
		case "show-curved-labels-checkbox":
			hideCurvedLabels = !value;
			break;
		case "hide-curved-labels-checkbox":
			hideCurvedLabels = Boolean(value);
			break;
		case "show-country-gradient-checkbox":
			disableCountryGradient = !value;
			break;
		case "disable-country-gradient-checkbox":
			disableCountryGradient = Boolean(value);
			break;
		case "enable-invisible-buffs-checkbox":
			invisibleBuffsEnabled = Boolean(value);
			influenceLayer?.render();
			break;
		case "disable-invisible-buffs-checkbox":
			invisibleBuffsEnabled = !value;
			influenceLayer?.render();
			break;
		case "disable-auto-fullscreen-checkbox":
			disableFullscreen = Boolean(value);
			break;
		case "use-system-font-checkbox":
			document.body.classList.toggle("use-system-font", Boolean(value));
			influenceLayer?.requestRender?.(RENDER_LAYERS.ALL);
			break;
		case "pause-on-news-checkbox":
			pauseOnMajorNews = Boolean(value);
			break;
		case "live-world-pace-select":
			liveWorld.setPace(normalizeLiveWorldPace(value, "balanced"));
			refreshLiveWorldHud(true);
			break;
		case "peace-style-select":
			peaceStyle = normalizePeaceStyle(value, "balanced");
			refreshLiveWorldHud(true);
			break;
		case "enable-world-reactions-checkbox":
			worldReactionsEnabled = Boolean(value);
			break;
		case "disable-world-reactions-checkbox":
			worldReactionsEnabled = !value;
			break;
		case "enable-bombs-checkbox":
			bombsDisabled = !value || !missilesEnabled;
			break;
		case "disable-bombs-checkbox":
			bombsDisabled = Boolean(value) || !missilesEnabled;
			break;
	}
});
settingsController.wire();

export const settingsOverlay = document.getElementById("settings-overlay");
export const mainMenu = document.getElementById("main-menu");
const titleScreenVersion = document.getElementById("title-screen-version");
if (titleScreenVersion)
	titleScreenVersion.textContent = document.title.replace("MW-V", "v");
export const loadingOverlay = document.getElementById("loading-overlay");

// Helper to update loading UI across both standard and thematic containers
export const updateLoadingText = (status, progress = null, tip = null) => {
	if (status !== undefined) {
		/** @type {NodeListOf<HTMLElement>} */ (
			document.querySelectorAll(".loading-status-text")
		).forEach((el) => {
			el.innerText = status;
		});
	}
	if (progress !== null) {
		const pct = typeof progress === "string" ? progress : `${progress}%`;
		/** @type {NodeListOf<HTMLElement>} */ (
			document.querySelectorAll(".loading-bar-fill-el")
		).forEach((el) => {
			el.style.width = pct;
		});
	}
	if (tip !== null) {
		/** @type {NodeListOf<HTMLElement>} */ (
			document.querySelectorAll(".loading-tip-text")
		).forEach((el) => {
			el.innerText = tip;
		});
	}
};

// Define proxy objects for backward compatibility with existing code
export const loadingStatus = {
	set innerText(val) {
		updateLoadingText(val);
	},
	get innerText() {
		return /** @type {HTMLElement | null} */ (
			document.querySelector(".loading-status-text")
		)?.innerText;
	},
	style: applicationRuntime,
};
export const loadingBar = {
	style: applicationRuntime,
};
export const loadingTip = applicationRuntime;

export function setLoadingThematic(enabled) {
	if (enabled) {
		loadingOverlay.classList.add("thematic-overlay");
	} else {
		loadingOverlay.classList.remove("thematic-overlay");
	}
}
export const playModeBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("play-mode-btn")
);

export const editorSourceModal = document.getElementById("editor-source-modal");
export const choiceSourceEarth = /** @type {HTMLButtonElement} */ (
	document.getElementById("choice-source-earth")
);
export const choiceSourceBlank = /** @type {HTMLButtonElement} */ (
	document.getElementById("choice-source-blank")
);
export const cancelSourceChoice = /** @type {HTMLButtonElement} */ (
	document.getElementById("cancel-source-choice")
);

export const mapSettingsModal = document.getElementById("map-settings-modal");
export const mapSettingsNameInput = /** @type {HTMLInputElement} */ (
	document.getElementById("map-settings-name-input")
);
export const mapSettingsWidthInput = /** @type {HTMLInputElement} */ (
	document.getElementById("map-settings-width-input")
);
export const mapSettingsHeightInput = /** @type {HTMLInputElement} */ (
	document.getElementById("map-settings-height-input")
);
export const mapSettingsMissilesCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("map-settings-missiles-checkbox")
);
export const mapSettingsApplyBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("map-settings-apply-btn")
);
export const mapSettingsCancelBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("map-settings-cancel-btn")
);

export const conquestChoiceModal = document.getElementById(
	"conquest-choice-modal",
);

export const eraPageModern = document.getElementById("era-page-modern");
export const eraPageWars = document.getElementById("era-page-wars");
export const choiceModernDay = /** @type {HTMLButtonElement} */ (
	document.getElementById("choice-modern-day")
);
export const cancelConquestChoice = /** @type {HTMLButtonElement} */ (
	document.getElementById("cancel-conquest-choice")
);
export const mainSettingsBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("main-settings-btn")
);
export const minimizeSetupBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("minimize-setup-btn")
);
export const minimizeStatsBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("minimize-stats-btn")
);
export const minimizeStatusBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("minimize-status-btn")
);
export const muteBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("mute-btn")
);
export const ingameSettingsBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("ingame-settings-btn")
);

export const tutorialOverlay = document.getElementById("tutorial-overlay");
export const tutorialStepContainer = document.getElementById(
	"tutorial-step-container",
);
export const tutorialPrevBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("tutorial-prev-btn")
);
export const tutorialNextBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("tutorial-next-btn")
);
export const tutorialDotsContainer = document.getElementById("tutorial-dots");

export let currentTutorialStep = 0;
export let tutorialActive = false;
export let activeTutorialSet = [];
export let activeTutorialKey = "mw_tutorial_finished";

export const conquestTutorialSteps = [
	{
		icon: "",
		title: "Welcome Commander",
		content:
			"Modern Wars is a grand strategy simulation of <b>organic frontlines</b>. Let's walk through a basic engagement setup.",
		actionRequired: "CLICK_NEXT",
	},
	{
		icon: "",
		title: "Initialize World",
		content:
			"First, let's load the global theater. Click 'Next' to initialize the map.",
		actionRequired: "LOAD_MAP",
	},
	{
		icon: "",
		title: "Recruit Side A",
		content:
			"We need an aggressor. Find <b>Germany</b> on the map and click it to recruit for Side A.",
		actionRequired: "SELECT_GERMANY",
	},
	{
		icon: "",
		title: "Recruit Side B",
		content:
			"Now for the opposition. Switch to <b>Side B</b> in the setup panel, then click <b>Poland</b> on the map.",
		actionRequired: "SELECT_POLAND",
	},
	{
		icon: "",
		title: "Launch Operation",
		content:
			"Both sides are ready. Click <b>Start War</b> to begin the simulation.",
		actionRequired: "START_WAR",
	},
	{
		icon: "",
		title: "The Frontline",
		content:
			"The war is live! Units will now push borders organically. Use <b>Map Modes</b> in the bottom-right dock to inspect terrain, supply, casualties, or diplomacy, and open <b>Sandbox Mode</b> or <b>Restart War</b> from the Command menu.",
		actionRequired: "CLICK_FINISH",
	},
];

export const editorTutorialSteps = [
	{
		icon: "",
		title: "World Builder",
		content:
			"Welcome to the <b>Map Editor</b>. Here you can redraw history or create entirely new worlds from scratch.",
		actionRequired: "CLICK_NEXT",
	},
	{
		icon: "",
		title: "Establish Nations",
		content:
			"First, click the <b>New Nation</b> button in the top-left toolbox. Define its name and color, then <b>click on the map</b> to establish its capital.",
		actionRequired: "CLICK_NEXT",
	},
	{
		icon: "",
		title: "Painting Borders",
		content:
			"Once a nation exists, <b>select it</b> on the map to open the <b>Inspector</b>. Use the <b>Paint</b> tool to grow its territory cell by cell.",
		actionRequired: "CLICK_NEXT",
	},
	{
		icon: "",
		title: "Annexation Tool",
		content:
			"Want modern borders instantly? Use <b>Annex</b> in the Inspector. Type a name like <b>'France'</b> to absorb its real-world territory.",
		actionRequired: "CLICK_NEXT",
	},
	{
		icon: "",
		title: "Save Your Map",
		content:
			"Once your map is complete, use <b>Save Preset</b> to keep it as a file you can load or share yourself.",
		actionRequired: "CLICK_FINISH",
	},
];

export function updateTutorialUI() {
	const step = activeTutorialSet[currentTutorialStep];
	if (!step) return;

	// Move the tutorial panel to the right for step 4 (index 3) of the Conquest tutorial
	// to prevent it from overlapping the Side B recruitment list.
	if (
		activeTutorialKey === "mw_tutorial_finished" &&
		currentTutorialStep === 3
	) {
		tutorialOverlay.style.justifyContent = "flex-end";
		tutorialOverlay.style.paddingLeft = "0";
		tutorialOverlay.style.paddingRight = "5%";
	} else {
		tutorialOverlay.style.justifyContent = "flex-start";
		tutorialOverlay.style.paddingLeft = "5%";
		tutorialOverlay.style.paddingRight = "0";
	}

	// Step text is a constant above; <b>…</b> marks bold runs. Build the runs as
	// nodes rather than parsing the string as HTML.
	const tutorialBody = el("div", { className: "tutorial-body" });
	step.content.split(/<b>|<\/b>/).forEach((part, i) => {
		if (part) tutorialBody.append(i % 2 ? el("b", { text: part }) : part);
	});
	const headerChildren = [];
	if (step.icon) {
		headerChildren.push(
			el("span", { className: "tutorial-icon", text: step.icon }),
			" ",
		);
	}
	headerChildren.push(
		el("h2", { className: "tutorial-title", text: step.title }),
	);
	tutorialStepContainer.replaceChildren(
		el(
			"div",
			{ className: "tutorial-step" },
			el("div", { className: "tutorial-header" }, ...headerChildren),
			tutorialBody,
		),
	);

	tutorialPrevBtn.style.visibility =
		currentTutorialStep === 0 ? "hidden" : "visible";
	tutorialNextBtn.innerText =
		currentTutorialStep === activeTutorialSet.length - 1 ? "Finish" : "Next";

	const needsAction =
		step.actionRequired !== "CLICK_NEXT" &&
		step.actionRequired !== "CLICK_FINISH" &&
		step.actionRequired !== "LOAD_MAP";
	tutorialNextBtn.disabled = needsAction;
	tutorialNextBtn.style.opacity = needsAction ? "0.5" : "1";

	tutorialDotsContainer.replaceChildren(
		...activeTutorialSet.map((_, i) =>
			el("div", {
				className: `dot ${i === currentTutorialStep ? "active" : ""}`,
			}),
		),
	);

	if (step.actionRequired === "LOAD_MAP") {
		tutorialNextBtn.onclick = () => {
			// Automatically trigger Modern Day scenario loading to skip the selection modal
			choiceModernDay.click();
			advanceTutorial();
		};
	} else {
		tutorialNextBtn.onclick = () => {
			if (currentTutorialStep < activeTutorialSet.length - 1) {
				currentTutorialStep++;
				updateTutorialUI();
			} else {
				endTutorial();
			}
		};
	}
}

export function advanceTutorial() {
	if (currentTutorialStep < activeTutorialSet.length - 1) {
		currentTutorialStep++;
		updateTutorialUI();
	}
}

export function endTutorial() {
	tutorialOverlay.style.display = "none";
	tutorialActive = false;
	setCookie(activeTutorialKey, "true");
}

export function startTutorial(set, key) {
	activeTutorialSet = set;
	activeTutorialKey = key;
	currentTutorialStep = 0;
	tutorialActive = true;
	updateTutorialUI();
	tutorialOverlay.style.display = "flex";
}

menu_controls.bindTutorialSkipBtnClick();

menu_controls.bindTutorialPrevBtnClick();

export const mapUi = document.getElementById("main-ui");
export const statusText = document.getElementById("status-text");
export const setupPanel = document.getElementById("setup-panel");
export const setupOptions = document.getElementById("setup-options");
export const startBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("start-btn")
);

export const noPeaceCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("no-peace-checkbox")
);

export const enableBombsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("enable-bombs-checkbox")
);
export const disableBombsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("disable-bombs-checkbox")
);
export const setupShowMountainsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("setup-show-mountains-checkbox")
);
export const setupDisableMountainsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("setup-disable-mountains-checkbox")
);
export const enablePuppetsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("enable-puppets-checkbox")
);
export const disablePuppetsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("disable-puppets-checkbox")
);
export const showMountainsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-mountains-checkbox")
);
export const mainDisableMountainsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("disable-mountains-checkbox")
);

export const casualtyPanel = document.getElementById("casualty-panel");
export const leaderboardOverlay = document.getElementById(
	"leaderboard-overlay",
);
export const leaderboardList = document.getElementById("leaderboard-list");
export const closeLeaderboardBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("close-leaderboard-btn")
);

// Status & control panels
export const statsPanel = document.getElementById("stats-panel");

export const restartScenarioBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("restart-scenario-btn")
);
export const quickRestartBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("quick-restart-btn")
);
export const resetBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("reset-btn")
);

// Buttons use clear text, ensure visibility is correct
if (quickRestartBtn) {
	quickRestartBtn.textContent = "Restart War";
}
if (resetBtn) {
	resetBtn.textContent = "RESET";
}
export const mainMenuBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("main-menu-btn")
);
export const leaderboardBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("leaderboard-btn")
);

export function updateRestartVisibility() {
	if (!restartScenarioBtn || !mainMenuBtn || !quickRestartBtn) return;
	const inEditorLikeMode = gameMode === "EDITOR" || godModeActive;
	const hasSnapshots = !!(
		initialWorldControlMapSnapshot && initialDeJureMapSnapshot
	);

	// Hide restart + menu + leaderboard while in editor / godmode, show them during normal scenarios
	if (inEditorLikeMode) {
		restartScenarioBtn.style.display = "none";
		quickRestartBtn.style.display = "none";
		mainMenuBtn.style.display = "none";
		if (leaderboardBtn) leaderboardBtn.style.display = "none";
	} else {
		restartScenarioBtn.style.display = "block";
		// Only show quick restart if we have the data to do it instantly
		quickRestartBtn.style.display = hasSnapshots ? "block" : "none";
		mainMenuBtn.style.display = "block";
		if (leaderboardBtn) leaderboardBtn.style.display = "block";
	}
}
export const pauseBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("pause-btn")
);
export const speedControls = document.getElementById("speed-controls");
export const speedInputs = Array.from(
	/** @type {NodeListOf<HTMLInputElement>} */ (
		speedControls.querySelectorAll('input[name="simulation-speed"]')
	),
);
export const godModeBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("god-mode-btn")
);
export const godBombBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("god-bomb-btn")
);
export const forcePeaceBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("force-peace-btn")
);
export const statsGrid = document.getElementById("stats-grid");
export const tugOfWarContainer = document.getElementById(
	"tug-of-war-container",
);
export const coordsDisplay = document.getElementById("coords");
export const unitCountsDiv = document.getElementById("unit-counts");
export const unitCountsDisplay = document.getElementById("unit-counts-display");

export function rebuildStatsPanel() {
	const activeSides = sides
		.map((s, i) => ({ idx: i, countries: s }))
		.filter((x) => x.countries.length > 0);
	if (activeSides.length < 2) return;

	const gridNodes = [];
	activeSides.forEach((s, pos) => {
		const main = s.countries[0];
		const name =
			s.countries.length > 1
				? `${main.name} +${s.countries.length - 1}`
				: main.name || `Side ${String.fromCharCode(65 + s.idx)}`;
		if (pos > 0)
			gridNodes.push(el("div", { className: "stats-vs", text: "VS" }));
		gridNodes.push(
			el(
				"div",
				{
					className: "side-stats",
					dataset: { sideIdx: s.idx },
					style: { "--side-color": sideColors[s.idx].replace(rgbaRe, "1)") },
				},
				el("div", {
					className: "stat-name hud-side-accent",
					dataset: { sidename: s.idx },
					text: name,
				}),
				el(
					"div",
					{ className: "stat-metrics" },
					statsMetric(
						"PERSONNEL",
						"metric-value hud-side-accent",
						{
							sidesoldiers: s.idx,
						},
						"0",
					),
					statsMetric("CITIES", "metric-value", { sidecities: s.idx }, "0"),
					statsMetric(
						"MOMENTUM",
						"metric-value metric-value--momentum",
						{ sidemomentum: s.idx },
						"◆ STALEMATE",
					),
				),
			),
		);
	});
	statsGrid.replaceChildren(...gridNodes);

	if (unitCountsDisplay) {
		unitCountsDisplay.replaceChildren();
		const spans = [];
		activeSides.forEach((s, pos) => {
			if (pos > 0) {
				const vs = document.createElement("span");
				vs.className = "hud-vs-separator";
				vs.textContent = " vs ";
				unitCountsDisplay.appendChild(vs);
			}
			const span = document.createElement("span");
			span.className = "hud-side-accent";
			span.style.setProperty(
				"--side-color",
				sideColors[s.idx].replace(rgbaRe, "1)"),
			);
			span.textContent = formatInteger(_cachedSideUnitCounts[s.idx] || 0);
			unitCountsDisplay.appendChild(span);
			spans[s.idx] = span;
		});
		_cachedUnitCountSpans = spans;
	}

	const tugWidth = `${Math.floor(100 / activeSides.length)}%`;
	tugOfWarContainer.replaceChildren(
		el(
			"div",
			{ className: "tug-bar" },
			...activeSides.map((s) =>
				el("div", {
					className: "tug-segment",
					dataset: { tugsegment: s.idx },
					style: {
						"--side-color": sideColors[s.idx].replace(rgbaRe, "0.85)"),
						width: tugWidth,
					},
				}),
			),
		),
		el(
			"div",
			{ className: "tug-labels" },
			...activeSides.map((s) =>
				el("span", {
					className: "control-pct hud-side-accent",
					dataset: { sidecontrol: s.idx },
					text: tugWidth,
					style: { "--side-color": sideColors[s.idx].replace(rgbaRe, "1)") },
				}),
			),
		),
	);

	// Cache live-update targets after every rebuilt container is attached.
	_cachedSoldierEls = [];
	_cachedCityEls = [];
	_cachedTerritoryCtrlEls = [];
	_cachedTerritorySegEls = [];
	_cachedMomentumEls = [];
	for (const s of activeSides) {
		_cachedSoldierEls[s.idx] = document.querySelector(
			`[data-sidesoldiers="${s.idx}"]`,
		);
		_cachedCityEls[s.idx] = document.querySelector(
			`[data-sidecities="${s.idx}"]`,
		);
		_cachedTerritoryCtrlEls[s.idx] = document.querySelector(
			`[data-sidecontrol="${s.idx}"]`,
		);
		_cachedTerritorySegEls[s.idx] = document.querySelector(
			`[data-tugsegment="${s.idx}"]`,
		);
		_cachedMomentumEls[s.idx] = document.querySelector(
			`[data-sidemomentum="${s.idx}"]`,
		);
	}
}

/** One label/value pair in the side stats grid. */
function statsMetric(label, valueClass, dataset, value) {
	return el(
		"div",
		{ className: "metric" },
		el("span", { className: "metric-label", text: label }),
		el("span", { className: valueClass, dataset, text: value }),
	);
}
export const treatyAlert = document.getElementById("treaty-alert");

rebuildManpowerInputs();
export const treatyMsg = document.getElementById("treaty-msg");
export const timeSystemCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("enable-time-checkbox")
);
export const timeYearInput = /** @type {HTMLInputElement} */ (
	document.getElementById("time-year-input")
);
export const timeMonthInput = /** @type {HTMLInputElement} */ (
	document.getElementById("time-month-input")
);
export const timeDayInput = /** @type {HTMLInputElement} */ (
	document.getElementById("time-day-input")
);
export const gameDateDisplay = document.getElementById("game-date-display");

/**
 * INITIALIZATION
 */
export const map = mapRuntime.map("map", {
	center: [20, 0],
	zoom: 3,
	minZoom: 2,
	maxZoom: 12,
	dragging: true,
	// Use viscosity so panning against the world-size box feels smooth instead of snapping back
	// Wheel motion is owned by the continuous camera controller below.
});

// Frontline BFS & AI flow fields now run natively inside mw_web_sim.wasm.
function syncFrontlineWorkerPendingState() {
	_frontlineWorkerPending = false;
}

function dispatchFrontlineWork() {
	return false;
}

import {
	applyPaintAt,
	ensureRawGeography,
	fillTerrainAt,
	generatePresetData,
	importSingleCountryFromScenario,
	loadCountries,
	loadScenarioForCountryImportFromBlob,
	loadScenarioForCountryImportFromUrl,
	loadTerrain,
	paintAt,
	performPresetLoad,
	updateCountryFlag,
	updateEditorToolPage,
	updateLandMask,
} from "./editor.js";
import {
	clearCellInfluence,
	ensureSideInfluenceMaps,
	getBorderDirection,
	getGridIndex,
	initSideInfluenceMaps,
	isEnemyTerritory,
	isMyTerritory,
	myInfluenceAt,
	resetSideInfluenceMaps,
	setOccupationChangeListener,
	syncOccupationFromSideInfluence,
} from "./engine.js";
import { ControlMapLayer, RENDER_LAYERS } from "./renderer.js";

export { ensureSideInfluenceMaps, getGridIndex, resetSideInfluenceMaps };

setOccupationChangeListener((cellIndex, change) => {
	// Float influence changes are continuous; census totals only depend on which
	// side controls a cell. Revisit the tile (and its border neighbors) when that
	// discrete controller changes.
	if (change?.previousSide === change?.nextSide) return;
	_territoryLedger?.markControllerChange(cellIndex);
	influenceLayer?.notifyControlCellsChanged(cellIndex);
	queueInfluenceFrontierCell(cellIndex, true);
});

influenceLayer = new ControlMapLayer().addTo(map);

// Create dedicated pane for reference images to ensure they stay behind the control map but above base imagery
map.createPane("refImagePane");
map.getPane("refImagePane").style.zIndex = "350";

/**
 * PERSISTENT GRID LOGIC
 */

/**
 * Completely remade province generation using multi-octave cellular noising.
 * Generates an organic, non-repeating province ID that is strictly unique to a specific sovereign country.
 */

/** Invalidate political-map consumers after a precomputed grid is installed. */

export function applyWorldBounds(widthDeg, heightDeg) {
	// Clamp to safe ranges
	const w = Math.max(10, Math.min(360, widthDeg || 360));
	const h = Math.max(10, Math.min(180, heightDeg || 180));
	worldWidthDeg = w;
	worldHeightDeg = h;

	const halfW = w / 2;
	const halfH = h / 2;
	const theater = currentScenarioContext?.theater?.bounds;
	const bounds = mapRuntime.latLngBounds(
		mapRuntime.latLng(theater?.[1] ?? -halfH, theater?.[0] ?? -halfW),
		mapRuntime.latLng(theater?.[3] ?? halfH, theater?.[2] ?? halfW),
	);
	map.setMaxBounds(bounds, Boolean(theater));

	// If current center is outside new bounds, fit map into the new box
	if (!bounds.contains(map.getCenter())) {
		map.fitBounds(bounds);
	}

	// Force bounding box redraw
	if (influenceLayer) {
		influenceLayer._forceRender = true;
		if (typeof influenceLayer._update === "function") {
			influenceLayer._update();
		} else {
			influenceLayer.render();
		}
	}
}

export function isInsideWorldBoxLatLng(lat, lng) {
	const theater = currentScenarioContext?.theater?.bounds;
	if (theater)
		return (
			lat >= theater[1] &&
			lat <= theater[3] &&
			lng >= theater[0] &&
			lng <= theater[2]
		);
	if (!worldWidthDeg || !worldHeightDeg) return true;
	const halfW = worldWidthDeg / 2;
	const halfH = worldHeightDeg / 2;
	return lat >= -halfH && lat <= halfH && lng >= -halfW && lng <= halfW;
}

export function getAllianceRootId(startId) {
	if (!startId || startId <= 0 || !countryMetadata) return null;
	const visited = new Set();
	const queue = [startId];
	let rootId = startId;
	while (queue.length) {
		const cid = queue.shift();
		if (visited.has(cid)) continue;
		visited.add(cid);
		if (cid < rootId) rootId = cid;
		const meta = countryMetadata[cid - 1];
		const allies = meta && Array.isArray(meta.allies) ? meta.allies : [];
		allies.forEach((aid) => {
			if (aid > 0 && !visited.has(aid)) queue.push(aid);
		});
	}
	return rootId;
}

/**
 * Returns all member country IDs in the same alliance graph as the given startId,
 * including the startId itself.
 */
export function getAllianceMembers(startId) {
	if (!startId || startId <= 0 || !countryMetadata) return [];
	const visited = new Set();
	const queue = [startId];
	while (queue.length) {
		const cid = queue.shift();
		if (visited.has(cid)) continue;
		visited.add(cid);
		const meta = countryMetadata[cid - 1];
		const allies = meta && Array.isArray(meta.allies) ? meta.allies : [];
		allies.forEach((aid) => {
			if (aid > 0 && !visited.has(aid)) queue.push(aid);
		});
	}
	return Array.from(visited);
}

export function recalculateAllBounds(forceFullScan = false) {
	influenceLayer?.invalidate(RENDER_LAYERS.STATIC);
	if (!countryMetadata || !worldControlMap) return;
	const isWar =
		gameState === "SIMULATING" ||
		(godModeActive && preGodModeState === "SIMULATING");

	// Performance optimization: when zoomed in deep, we only scan a slightly larger padding of the view
	// to update labels, rather than the entire 6.4 million cell world grid.
	// However, for critical systems like defining a war theater, we MUST scan the full world.
	const view = map.getBounds();
	const res = CONFIG.GRID_RES;

	let vXMin = 0,
		vXMax = gridWidth - 1,
		vYMin = 0,
		vYMax = gridHeight - 1;

	if (!forceFullScan) {
		vXMin = Math.max(0, Math.floor((view.getWest() + 180) / res) - 10);
		vXMax = Math.min(
			gridWidth - 1,
			Math.ceil((view.getEast() + 180) / res) + 10,
		);
		vYMin = Math.max(0, Math.floor((view.getSouth() + 90) / res) - 10);
		vYMax = Math.min(
			gridHeight - 1,
			Math.ceil((view.getNorth() + 90) / res) + 10,
		);
	}

	countryMetadata.forEach((meta) => {
		if (!meta) return;
		// Store last bounds for stable binning
		meta.prevBounds = meta.bounds ? { ...meta.bounds } : null;
		meta.bounds = {
			minX: Infinity,
			maxX: -Infinity,
			minY: Infinity,
			maxY: -Infinity,
		};
		meta.labelBins = Array.from({ length: 4 }, () => ({
			latSum: 0,
			lngSum: 0,
			count: 0,
		}));
		meta.totalLatSum = 0;
		meta.totalLngSum = 0;
		meta.totalCount = 0;
	});

	// Scan viewport only for label updates to drastically reduce CPU pressure
	for (let y = vYMin; y <= vYMax; y++) {
		const rowOffset = y * gridWidth;
		const lat = y * res - 90;
		for (let x = vXMin; x <= vXMax; x++) {
			const i = rowOffset + x;
			const lng = x * res - 180;
			let id = worldControlMap[i];

			if (isWar && landMask[i] === 2) {
				const occ = occupationMap[i];
				if (Math.abs(occ) > 0.05) {
					const occupierId = primaryOccupierMap[i];
					if (occupierId > 0) id = occupierId;
				}
			}

			if (id > 0 && id <= countryMetadata.length) {
				const meta = countryMetadata[id - 1];
				if (meta) {
					const b = meta.bounds;
					if (x < b.minX) b.minX = x;
					if (x > b.maxX) b.maxX = x;
					if (y < b.minY) b.minY = y;
					if (y > b.maxY) b.maxY = y;

					// Stable Label Data Accumulation
					meta.totalLatSum += lat;
					meta.totalLngSum += lng;
					meta.totalCount++;

					// Use prev bounds to determine stable binning during this pass
					if (meta.prevBounds && meta.prevBounds.minX !== Infinity) {
						const width = Math.max(
							1,
							meta.prevBounds.maxX - meta.prevBounds.minX,
						);
						const binIdx = Math.max(
							0,
							Math.min(3, Math.floor(((x - meta.prevBounds.minX) / width) * 4)),
						);
						const bin = meta.labelBins[binIdx];
						bin.latSum += lat;
						bin.lngSum += lng;
						bin.count++;
					}
				}
			}
		}
	}

	// Finalize stable centers
	countryMetadata.forEach((meta) => {
		if (meta && meta.totalCount > 0) {
			meta.stableCenter = {
				lat: meta.totalLatSum / meta.totalCount,
				lng: meta.totalLngSum / meta.totalCount,
			};
			// If prev bounds weren't available, the bins will be empty; Pass 7 will handle fallback
		}
	});
}

export function getCountryColor(feature, alpha = 1) {
	if (!feature) return `rgba(150, 150, 150, ${alpha})`;
	const name =
		feature.properties.NAME ||
		feature.properties.name ||
		feature.properties.admin ||
		feature.properties.NAME_LONG ||
		"Unknown";

	// Check for predefined HOI4 colors
	if (CONFIG.HOI4_COLORS[name]) {
		const hex = CONFIG.HOI4_COLORS[name];
		// Convert hex to rgba
		const r = parseInt(hex.slice(1, 3), 16);
		const g = parseInt(hex.slice(3, 5), 16);
		const b = parseInt(hex.slice(5, 7), 16);
		return `rgba(${r}, ${g}, ${b}, ${alpha})`;
	}

	// Fallback to deterministic hash-based HSL
	let hash = 0;
	for (let i = 0; i < name.length; i++) {
		hash = name.charCodeAt(i) + ((hash << 5) - hash);
	}
	const h = Math.abs(hash % 360);
	const s = 60 + Math.abs((hash >> 8) % 30); // 60-90%
	const l = 45 + Math.abs((hash >> 16) % 20); // 45-65%
	return `hsla(${h}, ${s}%, ${l}%, ${alpha})`;
}

export function estimateUnitsForCountry(countryId) {
	if (!worldControlMap?.length || !countryId) return 0;

	// Count how many grid cells this country controls on the current map
	let cellCount = 0;
	for (let i = 0; i < worldControlMap.length; i++) {
		if (worldControlMap[i] === countryId) cellCount++;
	}
	if (cellCount === 0) return 0;

	const sizeFactor = Math.max(1, cellCount / 1500);
	const densityScale = 1.0 / sizeFactor ** 0.45;

	// Calculate army size based on recruitment model
	let effectiveCount = cellCount;
	const meta = countryMetadata[countryId - 1];
	const pop = meta?.pop || countryUrbanPop.get(countryId) || 0;
	const gdp = meta?.gdp || 0;
	const popScore = Math.sqrt(pop) * 0.15;
	const gdpScore = Math.sqrt(gdp) * 2.5;

	if (recruitModel === "pop" && pop > 0) {
		effectiveCount = popScore;
	} else if (recruitModel === "gdp" && gdp > 0) {
		effectiveCount = gdpScore;
	} else if (recruitModel === "balanced" && pop > 0 && gdp > 0) {
		effectiveCount = popScore * 0.5 + gdpScore * 0.5;
	}

	// Only apply density for area-based models (pop/gdp coefficients are already calibrated)
	const useAreaModel = recruitModel === "area";
	let count = Math.floor(
		effectiveCount *
			(useAreaModel ? CONFIG.UNIT_DENSITY_FACTOR * densityScale : 1),
	);
	const flatFloor = 3;
	count = Math.max(flatFloor, Math.min(count, CONFIG.MAX_UNITS_PER_SIDE));

	return count * CONFIG.UNIT_TO_SOLDIER_RATIO;
}

menu_controls.bindAddSideBtnClick();

menu_controls.bindFfaToggleBtnClick();

export const randomWarBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("random-war-btn")
);

menu_controls.bindRandomWarBtnClick();

/**
 * Simple Point-In-Polygon check for GeoJSON features
 */
export function isPointInFeature(lat, lng, feature) {
	const point = [lng, lat];
	const type = feature.geometry.type;
	const coords = feature.geometry.coordinates;

	const isPointInRing = (ring, pt) => {
		let inside = false;
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			const xi = ring[i][0],
				yi = ring[i][1];
			const xj = ring[j][0],
				yj = ring[j][1];
			const intersect =
				yi > pt[1] !== yj > pt[1] &&
				pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
			if (intersect) inside = !inside;
		}
		return inside;
	};

	const checkPolygon = (polygon, pt) => {
		// Exterior ring
		if (!isPointInRing(polygon[0], pt)) return false;
		// Interior holes
		for (let i = 1; i < polygon.length; i++) {
			if (isPointInRing(polygon[i], pt)) return false;
		}
		return true;
	};

	if (type === "Polygon") {
		return checkPolygon(coords, point);
	} else if (type === "MultiPolygon") {
		return coords.some((part) => checkPolygon(part, point));
	}
	return false;
}

/**
 * Procedurally generates desert biomes based on known global geographical coordinates.
 * This provides visual variety in 'Simplified Mode' for real-earth scenarios.
 */
export function applyEarthDeserts() {
	if (!biomeMask) return;

	// Bounding boxes for major global deserts
	const deserts = [
		{ lat: [14, 31], lng: [-17, 35] }, // Sahara
		{ lat: [12, 32], lng: [35, 59] }, // Arabian
		{ lat: [36, 48], lng: [75, 115] }, // Gobi / Taklamakan
		{ lat: [-34, -18], lng: [114, 150] }, // Australian Outback
		{ lat: [-30, -18], lng: [14, 28] }, // Kalahari / Namib
		{ lat: [23, 37], lng: [-118, -102] }, // Mojave / Sonoran / Chihuahuan
		{ lat: [-27, -15], lng: [-72, -66] }, // Atacama
		{ lat: [24, 32], lng: [68, 77] }, // Thar
		{ lat: [35, 45], lng: [52, 72] }, // Central Asian (Kyzylkum/Kara-Kum)
	];

	const res = CONFIG.GRID_RES;
	for (const desert of deserts) {
		const yStart = Math.max(0, Math.ceil((desert.lat[0] + 90) / res));
		const yEnd = Math.min(
			gridHeight - 1,
			Math.floor((desert.lat[1] + 90) / res),
		);
		const xStart = Math.max(0, Math.ceil((desert.lng[0] + 180) / res));
		const xEnd = Math.min(
			gridWidth - 1,
			Math.floor((desert.lng[1] + 180) / res),
		);
		for (let y = yStart; y <= yEnd; y++) {
			const lat = y * res - 90;
			const rowOffset = y * gridWidth;
			for (let x = xStart; x <= xEnd; x++) {
				const index = rowOffset + x;
				if (landMask[index] === 0) continue;
				const lng = x * res - 180;
				// Apply a sinus-based noise threshold to prevent perfectly rectangular deserts
				const noise = Math.sin(lat * 3.5) * Math.cos(lng * 3.5);
				if (noise > -0.85) biomeMask[index] = 1;
			}
		}
	}
}

export async function loadFlagCodes() {
	if (flagCodes) return;
	try {
		const url = "assets/geodata/flagcodes.json";
		flagCodes = await fetchJSONWithCache(url);
	} catch (e) {
		console.error("Failed to load flag codes", e);
	}
}

export const FLAG_CDN_MAPPING = {
	ad: "Andorra",
	ae: "United Arab Emirates",
	af: "Afghanistan",
	ag: "Antigua and Barbuda",
	ai: "Anguilla",
	al: "Albania",
	am: "Armenia",
	ao: "Angola",
	aq: "Antarctica",
	ar: "Argentina",
	as: "American Samoa",
	at: "Austria",
	au: "Australia",
	aw: "Aruba",
	ax: "Åland Islands",
	az: "Azerbaijan",
	ba: "Bosnia and Herzegovina",
	bb: "Barbados",
	bd: "Bangladesh",
	be: "Belgium",
	bf: "Burkina Faso",
	bg: "Bulgaria",
	bh: "Bahrain",
	bi: "Burundi",
	bj: "Benin",
	bl: "Saint Barthélemy",
	bm: "Bermuda",
	bn: "Brunei",
	bo: "Bolivia",
	bq: "Caribbean Netherlands",
	br: "Brazil",
	bs: "Bahamas",
	bt: "Bhutan",
	bv: "Bouvet Island",
	bw: "Botswana",
	by: "Belarus",
	bz: "Belize",
	ca: "Canada",
	cc: "Cocos (Keeling) Islands",
	cd: "DR Congo",
	cf: "Central African Republic",
	cg: "Republic of the Congo",
	ch: "Switzerland",
	ci: "Côte d'Ivoire (Ivory Coast)",
	ck: "Cook Islands",
	cl: "Chile",
	cm: "Cameroon",
	cn: "China",
	co: "Colombia",
	cr: "Costa Rica",
	cu: "Cuba",
	cv: "Cape Verde",
	cw: "Curaçao",
	cx: "Christmas Island",
	cy: "Cyprus",
	cz: "Czechia",
	de: "Germany",
	dj: "Djibouti",
	dk: "Denmark",
	dm: "Dominica",
	do: "Dominican Republic",
	dz: "Algeria",
	ec: "Ecuador",
	ee: "Estonia",
	eg: "Egypt",
	eh: "Western Sahara",
	er: "Eritrea",
	es: "Spain",
	et: "Ethiopia",
	eu: "European Union",
	fi: "Finland",
	fj: "Fiji",
	fk: "Falkland Islands",
	fm: "Micronesia",
	fo: "Faroe Islands",
	fr: "France",
	ga: "Gabon",
	gb: "United Kingdom",
	"gb-eng": "England",
	"gb-nir": "Northern Ireland",
	"gb-sct": "Scotland",
	"gb-wls": "Wales",
	gd: "Grenada",
	ge: "Georgia",
	gf: "French Guiana",
	gg: "Guernsey",
	gh: "Ghana",
	gi: "Gibraltar",
	gl: "Greenland",
	gm: "Gambia",
	gn: "Guinea",
	gp: "Guadeloupe",
	gq: "Equatorial Guinea",
	gr: "Greece",
	gs: "South Georgia",
	gt: "Guatemala",
	gu: "Guam",
	gw: "Guinea-Bissau",
	gy: "Guyana",
	hk: "Hong Kong",
	hm: "Heard Island and McDonald Islands",
	hn: "Honduras",
	hr: "Croatia",
	ht: "Haiti",
	hu: "Hungary",
	id: "Indonesia",
	ie: "Ireland",
	il: "Israel",
	im: "Isle of Man",
	in: "India",
	io: "British Indian Ocean Territory",
	iq: "Iraq",
	ir: "Iran",
	is: "Iceland",
	it: "Italy",
	je: "Jersey",
	jm: "Jamaica",
	jo: "Jordan",
	jp: "Japan",
	ke: "Kenya",
	kg: "Kyrgyzstan",
	kh: "Cambodia",
	ki: "Kiribati",
	km: "Comoros",
	kn: "Saint Kitts and Nevis",
	kp: "North Korea",
	kr: "South Korea",
	kw: "Kuwait",
	ky: "Cayman Islands",
	kz: "Kazakhstan",
	la: "Laos",
	lb: "Lebanon",
	lc: "Saint Lucia",
	li: "Liechtenstein",
	lk: "Sri Lanka",
	lr: "Liberia",
	ls: "Lesotho",
	lt: "Lithuania",
	lu: "Luxembourg",
	lv: "Latvia",
	ly: "Libya",
	ma: "Morocco",
	mc: "Monaco",
	md: "Moldova",
	me: "Montenegro",
	mf: "Saint Martin",
	mg: "Madagascar",
	mh: "Marshall Islands",
	mk: "North Macedonia",
	ml: "Mali",
	mm: "Myanmar",
	mn: "Mongolia",
	mo: "Macau",
	mp: "Northern Mariana Islands",
	mq: "Martinique",
	mr: "Mauritania",
	ms: "Montserrat",
	mt: "Malta",
	mu: "Mauritius",
	mv: "Maldives",
	mw: "Malawi",
	mx: "Mexico",
	my: "Malaysia",
	mz: "Mozambique",
	na: "Namibia",
	nc: "New Caledonia",
	ne: "Niger",
	nf: "Norfolk Island",
	ng: "Nigeria",
	ni: "Nicaragua",
	nl: "Netherlands",
	no: "Norway",
	np: "Nepal",
	nr: "Nauru",
	nu: "Niue",
	nz: "New Zealand",
	om: "Oman",
	pa: "Panama",
	pe: "Peru",
	pf: "French Polynesia",
	pg: "Papua New Guinea",
	ph: "Philippines",
	pk: "Pakistan",
	pl: "Poland",
	pm: "Saint Pierre and Miquelon",
	pn: "Pitcairn Islands",
	pr: "Puerto Rico",
	ps: "Palestine",
	pt: "Portugal",
	pw: "Palau",
	py: "Paraguay",
	qa: "Qatar",
	re: "Réunion",
	ro: "Romania",
	rs: "Serbia",
	ru: "Russia",
	rw: "Rwanda",
	sa: "Saudi Arabia",
	sb: "Solomon Islands",
	sc: "Seychelles",
	sd: "Sudan",
	se: "Sweden",
	sg: "Singapore",
	sh: "Saint Helena, Ascension and Tristan da Cunha",
	si: "Slovenia",
	sj: "Svalbard and Jan Mayen",
	sk: "Slovakia",
	sl: "Sierra Leone",
	sm: "San Marino",
	sn: "Senegal",
	so: "Somalia",
	sr: "Suriname",
	ss: "South Sudan",
	st: "São Tomé and Príncipe",
	sv: "El Salvador",
	sx: "Sint Maarten",
	sy: "Syria",
	sz: "Eswatini (Swaziland)",
	tc: "Turks and Caicos Islands",
	td: "Chad",
	tf: "French Southern and Antarctic Lands",
	tg: "Togo",
	th: "Thailand",
	tj: "Tajikistan",
	tk: "Tokelau",
	tl: "Timor-Leste",
	tm: "Turkmenistan",
	tn: "Tunisia",
	to: "Tonga",
	tr: "Turkey",
	tt: "Trinidad and Tobago",
	tv: "Tuvalu",
	tw: "Taiwan",
	tz: "Tanzania",
	ua: "Ukraine",
	ug: "Uganda",
	um: "United States Minor Outlying Islands",
	un: "United Nations",
	us: "United States",
	"us-ak": "Alaska",
	"us-al": "Alabama",
	"us-ar": "Arkansas",
	"us-az": "Arizona",
	"us-ca": "California",
	"us-co": "Colorado",
	"us-ct": "Connecticut",
	"us-de": "Delaware",
	"us-fl": "Florida",
	"us-ga": "Georgia",
	"us-hi": "Hawaii",
	"us-ia": "Iowa",
	"us-id": "Idaho",
	"us-il": "Illinois",
	"us-in": "Indiana",
	"us-ks": "Kansas",
	"us-ky": "Kentucky",
	"us-la": "Louisiana",
	"us-ma": "Massachusetts",
	"us-md": "Maryland",
	"us-me": "Maine",
	"us-mi": "Michigan",
	"us-mn": "Minnesota",
	"us-mo": "Missouri",
	"us-ms": "Mississippi",
	"us-mt": "Montana",
	"us-nc": "North Carolina",
	"us-nd": "North Dakota",
	"us-ne": "Nebraska",
	"us-nh": "New Hampshire",
	"us-nj": "New Jersey",
	"us-nm": "New Mexico",
	"us-nv": "Nevada",
	"us-ny": "New York",
	"us-oh": "Ohio",
	"us-ok": "Oklahoma",
	"us-or": "Oregon",
	"us-pa": "Pennsylvania",
	"us-ri": "Rhode Island",
	"us-sc": "South Carolina",
	"us-sd": "South Dakota",
	"us-tn": "Tennessee",
	"us-tx": "Texas",
	"us-ut": "Utah",
	"us-va": "Virginia",
	"us-vt": "Vermont",
	"us-wa": "Washington",
	"us-wi": "Wisconsin",
	"us-wv": "West Virginia",
	"us-wy": "Wyoming",
	uy: "Uruguay",
	uz: "Uzbekistan",
	va: "Vatican City (Holy See)",
	vc: "Saint Vincent and the Grenadines",
	ve: "Venezuela",
	vg: "British Virgin Islands",
	vi: "United States Virgin Islands",
	vn: "Vietnam",
	vu: "Vanuatu",
	wf: "Wallis and Futuna",
	ws: "Samoa",
	xk: "Kosovo",
	ye: "Yemen",
	yt: "Mayotte",
	za: "South Africa",
	zm: "Zambia",
	zw: "Zimbabwe",
};

export function findCodeByName(name) {
	if (!name) return null;
	const search = name.toLowerCase().trim();

	// Check comprehensive static mapping first
	for (const [code, fullName] of Object.entries(FLAG_CDN_MAPPING)) {
		if (fullName.toLowerCase() === search) return code;
	}

	// Then check dynamically fetched codes if available
	if (flagCodes) {
		for (const [code, fullName] of Object.entries(flagCodes)) {
			if (fullName.toLowerCase() === search) return code;
		}
	}

	// Also check for common aliases or shortened names
	const aliases = {
		"united states": "us",
		"united states of america": "us",
		russia: "ru",
		"russian federation": "ru",
		"soviet union": "ru",
		"united kingdom": "gb",
		"great britain": "gb",
		britain: "gb",
		"south korea": "kr",
		"north korea": "kp",
		vietnam: "vn",
		iran: "ir",
		syria: "sy",
		"czech republic": "cz",
		"ivory coast": "ci",
		"republic of the congo": "cg",
		"democratic republic of the congo": "cd",
		"congo, republic of the": "cg",
		"congo, democratic republic of the": "cd",
		czechia: "cz",
		eswatini: "sz",
		swaziland: "sz",
	};
	return aliases[search];
}

export async function loadCities(
	shouldApply = () => true,
	preserveExistingCustom = false,
) {
	try {
		// Upgrade to 50m resolution for a significantly higher city count (thousands vs hundreds)
		const url =
			"assets/geodata/50m/cultural/ne_50m_populated_places_simple.json";
		const data = await fetchJSONWithCache(url);
		const loadedCities = data.features.map((f, idx) => ({
			id: idx + 1,
			name: f.properties.name || f.properties.NAME || "City",
			lat: f.geometry.coordinates[1],
			lng: f.geometry.coordinates[0],
			pop: f.properties.pop_max || 0,
			isCapital: f.properties.adm0cap === 1,
			ownerId: null,
			isCustom: false,
		}));
		if (!shouldApply()) return false;
		const customCities = preserveExistingCustom
			? cities
					.filter((city) => city?.isCustom)
					.map((city, index) => ({
						...city,
						id: loadedCities.length + index + 1,
					}))
			: [];
		setCities([...loadedCities, ...customCities]);
		return true;
	} catch (err) {
		console.error("Failed to load cities", err);
		return false;
	}
}

export function handleCountryClick(...args) {
	if (simulationClient.active && gameState.startsWith("EDITOR_"))
		return editSimulation(() => handleCountryClickOwned(...args));
	return handleCountryClickOwned(...args);
}
function handleCountryClickOwned(
	_feature,
	_layer,
	latlng,
	originalEvent = null,
) {
	const idx = getGridIndex(latlng.lat, latlng.lng);

	const isCtrlClick = !!(
		originalEvent &&
		(originalEvent.ctrlKey || originalEvent.metaKey)
	);

	if (godModeActive && godBombActive) {
		const ownerIdAtClick = idx !== -1 ? worldControlMap[idx] : 0;
		const isShift = originalEvent?.shiftKey;

		// Selection Phase: Pick a source country if none selected, or if Shift-clicking a new country
		if (godBombSourceId <= 0 || (isShift && ownerIdAtClick > 0)) {
			if (ownerIdAtClick > 0) {
				godBombSourceId = ownerIdAtClick;
				const meta = countryMetadata[godBombSourceId - 1];
				statusText.innerText = `AIRSTRIKE: ${meta?.name || "Nation"} selected as launch origin. Click anywhere to target.`;
				playClickSound();
			} else {
				statusText.innerText =
					"AIRSTRIKE: Click a country to select the launch origin.";
			}
		} else {
			// Firing Phase: Launch bomb from the source country to the clicked location
			const senderMeta = countryMetadata[godBombSourceId - 1];
			const sideIdx = sides.findIndex((s) =>
				s.some((c) => c.id === godBombSourceId),
			);
			const myBases = bases.filter(
				(b) =>
					b.sideIndex === sideIdx &&
					getGridIndex(b.lat, b.lng) !== -1 &&
					worldControlMap[getGridIndex(b.lat, b.lng)] === godBombSourceId,
			);
			let fromLat, fromLng;

			if (myBases.length > 0) {
				const b = myBases[Math.floor(Math.random() * myBases.length)];
				fromLat = b.lat;
				fromLng = b.lng;
			} else if (senderMeta?.stableCenter) {
				fromLat = senderMeta.stableCenter.lat;
				fromLng = senderMeta.stableCenter.lng;
			} else {
				// Fallback for nations with no center or land
				fromLat = latlng.lat + 5;
				fromLng = latlng.lng + 5;
			}

			if (simulationClient.active) {
				simulationClient.command({
					type: "LAUNCH_BOMB",
					startLat: fromLat,
					startLng: fromLng,
					targetLat: latlng.lat,
					targetLng: latlng.lng,
					side: sideIdx,
				});
			} else {
				launchBomb(fromLat, fromLng, latlng.lat, latlng.lng, sideIdx);
			}
			playClickSound();
			statusText.innerText = `AIRSTRIKE: ${senderMeta?.name || "Nation"} strike launched. (Shift+Click to change origin)`;
		}
		return;
	}

	if (gameState === "EDITOR_PLACING") {
		_placeNewCountry(latlng);
		return;
	}

	if (gameState === "EDITOR_PAINTING_TERRAIN") {
		// paintAt already handles the actual landMask modification via mousedown/mousemove
		return;
	}

	if (gameState === "EDITOR_PLACING_DIVISION") {
		const countryIdAtClick = idx !== -1 ? worldControlMap[idx] : 0;
		if (editingCountryId <= 0) {
			if (countryIdAtClick > 0) {
				editingCountryId = countryIdAtClick;
				const meta = countryMetadata[editingCountryId - 1];
				statusText.innerText = `DEPLOYMENT: ${meta?.name || "Unknown"} (Click map to deploy divisions)`;
			} else {
				statusText.innerText = "SELECT SOURCE: Click a nation on the map first";
			}
		} else {
			_placeDivisionAt(latlng, editingCountryId);
		}
		return;
	}

	if (gameState === "EDITOR_ANNEXING") {
		const targetId = idx !== -1 ? worldControlMap[idx] : 0;
		if (targetId > 0 && targetId !== editingCountryId) {
			const victimMeta = countryMetadata[targetId - 1];
			const victimName = victimMeta ? victimMeta.name : "Target";

			// RELEASABLE TRANSFER: Transfer victim's releasables to the annexer
			countryMetadata.forEach((m) => {
				if (m && m.releasableBy === targetId) {
					m.releasableBy = editingCountryId;
				}
			});

			// Transfer all territory
			for (let i = 0; i < worldControlMap.length; i++) {
				if (worldControlMap[i] === targetId) {
					worldControlMap[i] = editingCountryId;
				}
			}

			// Clean up live simulation data for the victim
			sides.forEach((side) => {
				const sIdx = side.findIndex((c) => c.id === targetId);
				if (sIdx > -1) side.splice(sIdx, 1);
			});
			units = units.filter((u) => u.sovereignId !== targetId);

			statusText.innerText = `ANNEXED: ${victimName} absorbed.`;
			recalculateAllBounds();
			influenceLayer.render();
			updateSidesUI();

			// Return to inspector
			openInspector(editingCountryId);
			gameState = "EDITOR_ACTIVE";
			map.getContainer().classList.remove("painting-cursor");
		} else {
			statusText.innerText =
				"Selection Cancelled: Clicked neutral land or self.";
			openInspector(editingCountryId);
			gameState = "EDITOR_ACTIVE";
			map.getContainer().classList.remove("painting-cursor");
		}
		return;
	}

	if (gameState === "EDITOR_SELECTING_OVERLORD") {
		const sovereignId = idx !== -1 ? worldControlMap[idx] : 0;
		if (sovereignId > 0 && sovereignId !== selectingOverlordForId) {
			local_setVassalage(selectingOverlordForId, sovereignId);
		} else {
			statusText.innerText = "Selection Cancelled";
		}
		gameState = godModeActive ? "EDITOR_ACTIVE" : "EDITOR_ACTIVE";
		if (godModeActive) gameState = "EDITOR_ACTIVE";
		selectingOverlordForId = -1;
		map.getContainer().classList.remove("painting-cursor");
		return;
	}

	if (gameState === "EDITOR_SELECTING_ALLY") {
		const targetId = idx !== -1 ? worldControlMap[idx] : 0;
		if (targetId > 0 && targetId !== selectingAllyForId) {
			const aMeta = countryMetadata[selectingAllyForId - 1];
			const bMeta = countryMetadata[targetId - 1];
			if (aMeta && bMeta) {
				aMeta.allies = Array.from(new Set([...(aMeta.allies || []), targetId]));
				bMeta.allies = Array.from(
					new Set([...(bMeta.allies || []), selectingAllyForId]),
				);
				markAllianceCacheDirty();
				statusText.innerText = `Alliance formed: ${aMeta.name} ↔ ${bMeta.name}`;
			}
		} else {
			statusText.innerText = "Ally selection cancelled";
		}
		selectingAllyForId = -1;
		gameState = "EDITOR_ACTIVE";
		map.getContainer().classList.remove("painting-cursor");
		recalculateAllBounds();
		influenceLayer.render();
		return;
	}

	if (gameState === "EDITOR_SELECTING_RELEASER") {
		const sovereignId = idx !== -1 ? worldControlMap[idx] : 0;
		if (sovereignId > 0 && sovereignId !== selectingOverlordForId) {
			local_setAsReleasable(selectingOverlordForId, sovereignId);
		} else {
			statusText.innerText = "Selection Cancelled";
		}
		gameState = "EDITOR_ACTIVE";
		selectingOverlordForId = -1;
		map.getContainer().classList.remove("painting-cursor");
		return;
	}

	if (idx === -1) return;

	let sovereignId = worldControlMap[idx];

	// Ctrl-click multi-select support in editor / god mode
	if (
		isCtrlClick &&
		sovereignId > 0 &&
		(gameMode === "EDITOR" || godModeActive)
	) {
		if (selectedCountryIds.has(sovereignId)) {
			selectedCountryIds.delete(sovereignId);
		} else {
			selectedCountryIds.add(sovereignId);
		}
		const count = selectedCountryIds.size;
		statusText.innerText =
			count > 0
				? `Selected ${count} countr${count === 1 ? "y" : "ies"} for ZIP export`
				: "Map Editor";
		// Keep normal inspector / setup logic from running on Ctrl-click
		influenceLayer.render();
		return;
	}

	// In God Mode or Simulation, clicking occupied land selects the current occupier
	if (gameState === "SIMULATING" || godModeActive) {
		const occ = occupationMap[idx];
		if (landMask[idx] === 2 && Math.abs(occ) > 0.1) {
			const occupierId = primaryOccupierMap[idx];
			if (occupierId > 0) sovereignId = occupierId;
		}
	}

	if (gameState === "PEACE_SELECT_1") {
		if (sovereignId > 0) {
			const sideCountry = sides
				.flat()
				.filter(Boolean)
				.find((c) => c.id === sovereignId);
			if (sideCountry) {
				peaceSelection1 = sideCountry;
				gameState = "PEACE_SELECT_2";
				statusText.innerText = `Peace for ${sideCountry.name}: Select Opponent`;
				influenceLayer.render();
			}
		}
		return;
	}

	if (gameState === "PEACE_SELECT_2") {
		if (sovereignId > 0) {
			const sideCountry = sides
				.flat()
				.filter(Boolean)
				.find((c) => c.id === sovereignId);
			if (sideCountry) {
				// The first nation clicked is the one withdrawing from the war.
				editSimulation(() => _signSelectivePeace(sideCountry, peaceSelection1));
			}
		}
		return;
	}

	if (gameState === "SIMULATING") {
		if (
			_sparkWarDrawerOpen &&
			_pendingConcurrentDraft &&
			sovereignId > 0 &&
			sideOfCountry(sovereignId) < 0
		) {
			const [aList, bList] = _pendingConcurrentDraft;
			const inA = aList.findIndex((c) => c.id === sovereignId);
			const inB = bList.findIndex((c) => c.id === sovereignId);
			if (inA >= 0) {
				aList.splice(inA, 1);
				_pendingConcurrentActiveSlot = 0;
			} else if (inB >= 0) {
				bList.splice(inB, 1);
				_pendingConcurrentActiveSlot = 1;
			} else {
				const entry = makeCountryEntry(sovereignId);
				if (entry) {
					_pendingConcurrentDraft[_pendingConcurrentActiveSlot].push(entry);
					if (
						_pendingConcurrentActiveSlot === 0 &&
						_pendingConcurrentDraft[1].length === 0
					) {
						_pendingConcurrentActiveSlot = 1;
					}
				}
			}
			renderConcurrentDraftBanner();
			playClickSound();
			return;
		}
		const hitBattle = influenceLayer?.findBattleAtLatLng?.(latlng);
		if (hitBattle) {
			renderBattleInspector(hitBattle);
			playClickSound();
			return;
		}
		const hitCrisis = influenceLayer?.findCrisisAtLatLng?.(latlng);
		if (hitCrisis) {
			panToLatLng(hitCrisis.borderLat, hitCrisis.borderLng, 5.0);
			playClickSound();
			return;
		}
		closeBattleInspector();
		if (sovereignId > 0) {
			openInspector(sovereignId);
		}
		return;
	}

	if (gameState === "LIVE_PEACE") {
		const hitCrisis = influenceLayer?.findCrisisAtLatLng?.(latlng);
		if (hitCrisis && !_sparkWarDrawerOpen) {
			panToLatLng(hitCrisis.borderLat, hitCrisis.borderLng, 5.0);
			playClickSound();
			return;
		}
		if (!_sparkWarDrawerOpen) {
			if (sovereignId > 0) {
				openInspector(sovereignId);
				playClickSound();
			}
			return;
		}
		// When the Spark War drawer is open during live peace, fall through to side selection.
	}

	if (gameState === "WAR_OVER") return;

	if (
		gameState === "EDITOR_ACTIVE" ||
		gameState === "EDITOR_PAINTING" ||
		gameState === "EDITOR_PAINTING_CORE" ||
		gameState === "EDITOR_FILLING" ||
		gameState === "EDITOR_FILLING_TERRAIN"
	) {
		if (gameState === "EDITOR_FILLING") {
			_fillAt(latlng);
		} else if (gameState === "EDITOR_FILLING_TERRAIN") {
			fillTerrainAt(latlng);
		} else if (sovereignId > 0) {
			// Select the nation and open the inspector
			editingCountryId = sovereignId;
			openInspector(sovereignId);

			if (godModeActive && gameState === "EDITOR_ACTIVE") {
				const meta = countryMetadata[sovereignId - 1];
				statusText.innerText = `SANDBOX: ${meta?.name || "Selected Nation"} selected.`;
			}
		}
		return;
	}

	// Conquest Selection Logic
	if (sovereignId <= 0) return; // Must click a country in Conquest mode

	const meta = countryMetadata[sovereignId - 1];
	if (!meta) return;

	const targetFeature = meta.feature;
	const countryName =
		meta.name ||
		targetFeature?.properties?.NAME ||
		targetFeature?.properties?.name ||
		"Unknown";
	const color = meta.color;

	// Smart Reassignment Logic: If country is already in a side, move it or open inspector
	let existingSideIdx = -1;
	sides.forEach((side, idx) => {
		if (side?.some((c) => c && c.id === sovereignId)) existingSideIdx = idx;
	});

	if (existingSideIdx !== -1) {
		if (existingSideIdx === activeSideIndex) {
			// Already in active side: open inspector for editing, with double-click protection
			if (
				Date.now() - lastSelectionTime > 350 ||
				lastSelectedId !== sovereignId
			) {
				openInspector(sovereignId);
			}
		} else {
			// In a different side: transfer to active side instead of blocking or opening inspector
			const countryToMove = sides[existingSideIdx].find(
				(c) => c.id === sovereignId,
			);
			sides[existingSideIdx] = sides[existingSideIdx].filter(
				(c) => c.id !== sovereignId,
			);
			sides[activeSideIndex].push(countryToMove);
			updateSidesUI();
			statusText.innerText = `REASSIGNED: ${countryName} moved to Side ${String.fromCharCode(65 + activeSideIndex)}`;
			influenceLayer.render();
		}
		lastSelectionTime = Date.now();
		lastSelectedId = sovereignId;
		return;
	}

	if (ffaMode) {
		// New FFA participants use an empty side before adding another.
		if (sides[activeSideIndex] && sides[activeSideIndex].length > 0) {
			const emptySideIndex = sides.findIndex((side) => side.length === 0);
			if (emptySideIndex >= 0) {
				activeSideIndex = emptySideIndex;
			} else {
				if (sides.length >= MAX_SIDES) {
					statusText.textContent = `Maximum ${MAX_SIDES} sides supported. Select an existing side to reassign a country.`;
					return;
				}
				sides.push([]);
				activeSideIndex = sides.length - 1;
			}
		}
	}

	const targetList = sides[activeSideIndex];
	if (!targetList) return;

	const newCountry = {
		feature: targetFeature,
		id: sovereignId,
		color: color,
		name: countryName,
		buffState: meta.buffState || "none", // Carry over buff state from meta
		flag: null,
		strategy: "BALANCED",
		role: "OFFENSE",
	};

	targetList.push(newCountry);

	// In alliance view, automatically recruit other members of the same alliance
	// into the same side when one member is selected.
	if (allianceViewEnabled) {
		const allianceMembers = getAllianceMembers(sovereignId);
		const alreadyInAnySide = new Set(
			sides
				.flat()
				.filter(Boolean)
				.map((c) => c.id),
		);
		allianceMembers.forEach((aid) => {
			if (aid === sovereignId) return;
			if (alreadyInAnySide.has(aid)) return;
			const m = countryMetadata[aid - 1];
			if (!m) return;
			// Only add members that actually have territory on the current map
			const hasLand = worldControlMap.indexOf(aid) !== -1;
			if (!hasLand) return;
			targetList.push({
				feature: m.feature,
				id: m.id,
				color: m.color,
				name: m.name,
				buffState: m.buffState || "none",
				flag: m.tempFlag,
				strategy: "BALANCED",
				role: "OFFENSE",
			});
			alreadyInAnySide.add(aid);
		});
	}

	lastSelectionTime = Date.now();
	lastSelectedId = sovereignId;
	{
		let pan = 0;
		const size = map?.getSize?.();
		if (size?.x > 0 && latlng) {
			const pt = map.latLngToContainerPoint?.(latlng);
			if (pt && Number.isFinite(pt.x)) {
				pan = Math.max(-0.8, Math.min(0.8, (pt.x / size.x) * 2 - 1));
			}
		}
		if (allianceViewEnabled) playCountryRecruitSound(pan);
		else playCountrySelectSound(pan);
	}
	updateSidesUI();
	statusText.innerText =
		"Conflict Setup (Select countries and click Start War)";
	influenceLayer.render();

	// Tutorial Progression Logic
	if (tutorialActive) {
		const step = activeTutorialSet[currentTutorialStep];
		if (
			step.actionRequired === "SELECT_GERMANY" &&
			countryName.toLowerCase() === "germany"
		) {
			advanceTutorial();
		} else if (
			step.actionRequired === "SELECT_POLAND" &&
			countryName.toLowerCase() === "poland" &&
			activeSideIndex === 1
		) {
			advanceTutorial();
		}
	}
}

function getCountryLivePersonnel(...args) {
	return lifecycle.getCountryLivePersonnel(...args);
}

function clearSidePersonnelAccounting(...args) {
	return lifecycle.clearSidePersonnelAccounting(...args);
}

function releaseCountryPersonnelFromSide(...args) {
	return lifecycle.releaseCountryPersonnelFromSide(...args);
}

function clearSideHostilities(sideIdx) {
	clearSideLandPlanSlots(sideIdx);
	ensureSideIdentities();
	const uid = sideUids[sideIdx];
	if (!uid) return;
	for (const key of Array.from(hostileSidePairs)) {
		if (key.startsWith(`${uid}|`) || key.endsWith(`|${uid}`)) {
			hostileSidePairs.delete(key);
		}
	}
	rebuildHostilityMatrix();
}

function prepareEmptySideForNewMembership(sideIdx) {
	if (sideIdx < 0 || sideIdx >= MAX_SIDES) return false;
	if (sides[sideIdx]?.length) return false;
	ensureSideIdentities();
	const previousUid = sideUids[sideIdx];
	const hostilePeers = new Set();
	for (const pair of hostileSidePairs) {
		const [leftUid, rightUid] = pair.split("|");
		if (leftUid === previousUid) hostilePeers.add(rightUid);
		else if (rightUid === previousUid) hostilePeers.add(leftUid);
	}
	clearSideHostilities(sideIdx);
	clearSidePersonnelAccounting(sideIdx);
	if (!sides[sideIdx]) sides[sideIdx] = [];
	sideUids[sideIdx] = allocateSideUid();
	for (const peerUid of hostilePeers) {
		const peerIndex = sideUids.indexOf(peerUid);
		if (peerIndex >= 0 && sides[peerIndex]?.length) {
			hostileSidePairs.add(sidePairKey(sideUids[sideIdx], peerUid));
		}
	}
	rebuildHostilityMatrix();
	return true;
}

export function deepClone(obj) {
	if (!obj) return obj;
	try {
		return structuredClone(obj);
	} catch (_e) {
		return JSON.parse(
			JSON.stringify(obj, (_k, v) => {
				if (
					v &&
					typeof v === "object" &&
					(v instanceof HTMLImageElement ||
						v instanceof HTMLCanvasElement ||
						v instanceof Node)
				) {
					return undefined;
				}
				return v;
			}),
		);
	}
}

function getSideDisplayDescriptor(
	sideIndex,
	sideCountries = sides[sideIndex] || [],
) {
	if (!sideCountries?.length) {
		const fallback = `Side ${String.fromCharCode(65 + sideIndex)}`;
		return {
			name: fallback,
			shortName: fallback,
			isPlural: false,
			possessive: `${fallback}'s`,
			verbS: "s",
			pronounPossessive: "its",
		};
	}
	return getSideDescriptor(sideCountries, {
		flashpointId: currentWar?.bookmark || activeFlashpoint || undefined,
		sideIndex,
	});
}

function getSideDisplayName(sideIndex, sideCountries = sides[sideIndex] || []) {
	return getSideDisplayDescriptor(sideIndex, sideCountries).name;
}

function getActiveConflictStatusTitle() {
	if (
		typeof liveWorldEnabled !== "undefined" &&
		liveWorldEnabled &&
		typeof liveWorld !== "undefined"
	) {
		const focused = liveWorld.getFocusedWar();
		if (focused?.name) return focused.name;
	}
	if (currentWar?.title) return currentWar.title;
	const fpId = currentWar?.bookmark || activeFlashpoint;
	const fpTitle = fpId ? findFlashpoint(fpId)?.title : null;
	if (fpTitle) return fpTitle;
	if (currentScenarioContext?.name) return currentScenarioContext.name;
	if (typeof sides !== "undefined") {
		const activeSides = sides.filter((s) => s?.length > 0);
		if (activeSides.length === 2) {
			return `${getSideDisplayDescriptor(0).shortName} vs ${getSideDisplayDescriptor(1).shortName}`;
		}
	}
	return ffaMode ? "Free-for-All Conflict" : "Modern Conflict";
}

function panToCountry(countryId) {
	if (!map || !countryId) return;
	const owners = initialWorldControlMapSnapshot || worldControlMap;
	const countryCapitals = [];
	for (const city of cities || []) {
		if (!city?.isCapital || !Number.isFinite(city.lat)) continue;
		const cell = getGridIndex(city.lat, city.lng);
		const byCell = cell >= 0 && owners?.[cell] === countryId;
		const byOwner =
			(city.ownerId || city.sovereignId || city.countryId) === countryId;
		if (byCell || byOwner) countryCapitals.push(city);
	}
	const primary = pickPrimaryCapital(countryCapitals);
	if (primary && Number.isFinite(primary.lat) && Number.isFinite(primary.lng)) {
		const targetZoom = Math.max(map.getZoom?.() || 4, 5);
		map.setView?.([primary.lat, primary.lng], targetZoom);
		return;
	}
	const meta = countryMetadata?.[countryId - 1];
	if (
		meta?.stableCenter &&
		Number.isFinite(meta.stableCenter.lat) &&
		Number.isFinite(meta.stableCenter.lng)
	) {
		const targetZoom = Math.max(map.getZoom?.() || 4, 4.5);
		map.setView?.([meta.stableCenter.lat, meta.stableCenter.lng], targetZoom);
		return;
	}
	if (
		meta?.bounds &&
		Number.isFinite(meta.bounds.minX) &&
		meta.bounds.maxX >= meta.bounds.minX
	) {
		const res = CONFIG.GRID_RES;
		const lat = (meta.bounds.minY + meta.bounds.maxY) * 0.5 * res - 90;
		const lng = (meta.bounds.minX + meta.bounds.maxX) * 0.5 * res - 180;
		const targetZoom = Math.max(map.getZoom?.() || 4, 4.5);
		map.setView?.([lat, lng], targetZoom);
	}
}

function getCountryHoverInfo(lat, lng) {
	if (!Number.isFinite(lat) || !Number.isFinite(lng) || !worldControlMap) {
		return null;
	}
	const idx = getGridIndex(lat, lng);
	if (idx < 0 || idx >= worldControlMap.length) return null;
	const sovereignId = worldControlMap[idx] || 0;
	if (sovereignId <= 0) return null;
	const meta = countryMetadata?.[sovereignId - 1];
	if (!meta) return null;

	const isWar =
		gameState === "SIMULATING" ||
		(godModeActive && preGodModeState === "SIMULATING");
	let occupiedById = 0;
	if (
		isWar &&
		landMask?.[idx] === 2 &&
		Math.abs(occupationMap?.[idx] || 0) > 0.05 &&
		primaryOccupierMap?.[idx] > 0
	) {
		const occId = primaryOccupierMap[idx];
		if (occId !== sovereignId) occupiedById = occId;
	}

	const overlordId =
		(puppetOverlords.get(sovereignId) || meta.overlordId || 0) | 0;
	const overlordMeta =
		overlordId > 0 ? countryMetadata?.[overlordId - 1] : null;
	const occupiedMeta =
		occupiedById > 0 ? countryMetadata?.[occupiedById - 1] : null;

	return {
		id: sovereignId,
		countryId: sovereignId,
		name: meta.displayName || meta.name || `Country ${sovereignId}`,
		overlordId: overlordId > 0 ? overlordId : null,
		overlordName:
			overlordId > 0
				? overlordMeta?.displayName ||
					overlordMeta?.name ||
					`Country ${overlordId}`
				: null,
		occupiedById: occupiedById > 0 ? occupiedById : null,
		occupiedByName:
			occupiedById > 0
				? occupiedMeta?.displayName ||
					occupiedMeta?.name ||
					`Country ${occupiedById}`
				: null,
	};
}

function syncWarOverviewSideMember(countryMeta, sideIdx) {
	if (gameMode !== "CONQUEST" || !countryMeta || !(sideIdx >= 0)) return;
	if (!Array.isArray(_warOverviewSides)) _warOverviewSides = [];
	const sideUid = sideUids?.[sideIdx];
	let sideEntry =
		(sideUid && _warOverviewSides.find((entry) => entry?.uid === sideUid)) ||
		_warOverviewSides[sideIdx];
	if (!sideEntry) {
		sideEntry = {
			uid: sideUid,
			name: getSideDisplayName(sideIdx),
			color: sideColors?.[sideIdx] || countryMeta.color,
			countries: [],
		};
		_warOverviewSides[sideIdx] = sideEntry;
	}
	if (!Array.isArray(sideEntry.countries)) sideEntry.countries = [];
	const countryId = countryMeta.id;
	const existingIdx = sideEntry.countries.findIndex((c) => c?.id === countryId);
	if (existingIdx === -1) {
		sideEntry.countries.push({
			id: countryId,
			name: countryMeta.name,
			color: countryMeta.color,
			initialIndustry: countryMeta.initialIndustry,
		});
	} else {
		sideEntry.countries[existingIdx] = {
			...sideEntry.countries[existingIdx],
			...countryMeta,
		};
	}
	const updatedName = getSideDisplayName(sideIdx);
	if (updatedName) sideEntry.name = updatedName;
}

function applyBroadSetupPosture(posture) {
	const strategy = {
		ADAPTIVE: "BALANCED",
		AGGRESSIVE: "AGGRESSIVE",
		CAUTIOUS: "DEFENSIVE",
	}[posture];
	if (!strategy) return;
	for (const country of sides.flat()) {
		if (country) country.strategy = strategy;
	}
	/** @type {NodeListOf<HTMLSelectElement>} */ (
		document.querySelectorAll("#sides-container .strategy-select")
	).forEach((select) => {
		select.value = strategy;
	});
}

export function getAiOperationsSnapshot(
	sideUid = sideUids.find((uid) => _aiTaskForcesBySide.has(uid)),
) {
	if (gameMode !== "CONQUEST" || !sideUid) return null;
	const sideIndex = sideUids.indexOf(sideUid);
	if (sideIndex < 0) return null;
	return {
		sideUid,
		sideIndex,
		army: _aiDebugPlans[sideIndex]?.army || null,
		taskForces: (_aiTaskForcesBySide.get(sideUid) || []).map((task) => ({
			uid: task.id,
			id: task.id,
			label: task.target?.name || task.planType,
			phase: task.phase,
			readiness: task.readiness,
			stage: task.stage,
			progress: task.progress,
			advance: task.advance,
			secured: task.secured,
			reason: task.completionReason,
			objective: task.target,
			assemblyArea: task.assemblyArea || task.stagingAnchor,
			frontage: task.frontage || [],
			corridor: task.corridor || task.route || [],
			withdrawalAnchor: task.withdrawalAnchor,
		})),
	};
}

function warDeskOverviewRows() {
	const hasLiveWasmPersonnel =
		(typeof simulationClient !== "undefined" &&
			Boolean(simulationClient?.getLatestWasmFrameSummary?.())) ||
		(typeof livePersonnelByCountry !== "undefined" &&
			livePersonnelByCountry instanceof Map &&
			livePersonnelByCountry.size > 0);
	const personnel = new Map();
	if (!hasLiveWasmPersonnel) {
		for (const unit of units) {
			if (unit.health > 0)
				personnel.set(
					unit.sovereignId,
					(personnel.get(unit.sovereignId) || 0) +
						getLiveFormationPersonnel(unit),
				);
		}
	}
	const rows = [];
	const detail = (held, total) =>
		total > 0
			? `${((held / total) * 100).toFixed(1)}% original territory retained`
			: "Original territory unavailable";
	const economyStatsFor = (countryId) => {
		const stats = latestCountryStats.get(countryId);
		if (!stats || !Number.isFinite(stats.warSupport)) return null;
		return {
			doctrine: stats.doctrine,
			industry: stats.industry,
			fuel: stats.fuel,
			warSupport: stats.warSupport,
		};
	};
	const focusedWar =
		typeof liveWorldEnabled !== "undefined" &&
		liveWorldEnabled &&
		typeof liveWorld !== "undefined" &&
		liveWorld.getActiveWars().length >= 2
			? liveWorld.getFocusedWar()
			: null;
	const focusedSideSet = focusedWar ? new Set(focusedWar.sideIndices) : null;
	for (const definition of _warOverviewSides) {
		const sideIndex = sideUids.indexOf(definition.uid);
		if (focusedSideSet && !focusedSideSet.has(sideIndex)) continue;
		let held = 0,
			total = 0,
			casualties = 0;
		const countryRows = [];
		// Population-weighted side economy aggregate
		let econWeight = 0;
		const econSum = { industry: 0, fuel: 0, warSupport: 0 };
		let leadDoctrine = null;
		let leadWeight = -1;
		for (const country of definition.countries) {
			const ledger = getCountryLedger(_territoryLedgerSnapshot, country.id);
			const original = ledger?.deJureTotal || 0;
			const retained =
				sideIndex >= 0 ? ledger?.deJureControlBySide?.[sideIndex] || 0 : 0;
			const losses = Math.round(countryCasualties.get(country.id) || 0);
			const stats = latestCountryStats.get(country.id);
			const meta = countryMetadata?.[country.id - 1];
			const deployed = hasLiveWasmPersonnel
				? livePersonnelByCountry.get(country.id) || 0
				: personnel.get(country.id) || 0;
			held += retained;
			total += original;
			casualties += losses;
			const economy = economyStatsFor(country.id);
			if (economy) {
				const weight = Math.max(1, meta?.pop || original || 1);
				econWeight += weight;
				econSum.industry += economy.industry * weight;
				econSum.fuel += economy.fuel * weight;
				econSum.warSupport += economy.warSupport * weight;
				if (weight > leadWeight) {
					leadWeight = weight;
					leadDoctrine = economy.doctrine;
				}
			}
			const controlledCells = stats?.controlled ?? retained;
			const capitulated = stats
				? stats.active === false ||
					(original > 0 && retained === 0 && (stats.controlled || 0) === 0)
				: false;
			const industryPct = economy ? economy.industry : null;
			const industryOvercap =
				industryPct !== null &&
				Number.isFinite(industryPct) &&
				industryPct > 100
					? industryPct - 100
					: 0;
			const flagUrl =
				meta?.tempFlag?.src ||
				meta?.flagUrl ||
				(typeof getFlagUrl === "function" &&
				typeof findCodeByName === "function"
					? getFlagUrl(
							findCodeByName(meta?.name || country.name),
							meta?.name || country.name,
						)
					: undefined);
			countryRows.push({
				id: country.id,
				sideIdx: sideIndex >= 0 ? sideIndex : undefined,
				kind: "country",
				color: country.color,
				label: country.name,
				name: country.name,
				flagUrl,
				primaryLabel: "Deployed manpower",
				value: Math.round(deployed),
				secondaryValue: losses,
				detail: detail(retained, original),
				territoryPct: original > 0 ? (retained / original) * 100 : null,
				industryPct,
				industryOvercap,
				fuelPct: economy ? economy.fuel : null,
				warSupport: economy ? economy.warSupport : null,
				doctrine: economy ? economy.doctrine : null,
				unitCount: stats?.unitCount ?? stats?.units ?? 0,
				cityCount: stats?.cityCount ?? stats?.cities ?? 0,
				casualties: losses,
				controlledCells,
				initialCells: original,
				active: !capitulated,
				capitulated,
				isMajor: false,
				economy,
			});
		}
		const sideTotalDeployed = countryRows.reduce((s, r) => s + r.value, 0);
		const sideMaxDeployed = countryRows.reduce(
			(m, r) => Math.max(m, r.value),
			0,
		);
		for (const row of countryRows) {
			row.isMajor =
				countryRows.length <= 2 ||
				row.cityCount >= 3 ||
				(sideTotalDeployed > 0 && row.value / sideTotalDeployed >= 0.05) ||
				(sideMaxDeployed > 0 && row.value >= sideMaxDeployed * 0.15) ||
				(total > 0 && row.initialCells >= total * 0.12);
		}
		countryRows.sort((a, b) => {
			if (a.capitulated !== b.capitulated) return a.capitulated ? 1 : -1;
			return 0;
		});
		const sideShortName =
			typeof getSideDescriptor === "function" &&
			sideIndex >= 0 &&
			typeof sides !== "undefined"
				? getSideDescriptor(sides[sideIndex] || definition.countries, {
						flashpointId:
							typeof currentWar !== "undefined"
								? currentWar?.bookmark || activeFlashpoint
								: undefined,
						sideIndex,
					}).shortName
				: definition.name;
		rows.push({
			id: definition.uid,
			sideIdx: sideIndex >= 0 ? sideIndex : undefined,
			kind: "side",
			color:
				definition.countries.length === 1
					? countryRows[0].color
					: definition.color,
			label: definition.name,
			name: definition.name,
			shortName: sideShortName,
			primaryLabel: "Manpower",
			value: sideIndex >= 0 ? Math.round(sideSoldiers[sideIndex] || 0) : 0,
			secondaryValue: casualties,
			detail: detail(held, total),
			territoryPct: total > 0 ? (held / total) * 100 : null,
			controlledCells: held,
			initialCells: total,
			casualties,
			economy:
				econWeight > 0
					? {
							doctrine:
								definition.countries.length === 1
									? leadDoctrine
									: leadDoctrine && `${leadDoctrine} coalition`,
							industry: econSum.industry / econWeight,
							fuel: econSum.fuel / econWeight,
							warSupport: econSum.warSupport / econWeight,
						}
					: null,
		});
		if (countryRows.length > 0) rows.push(...countryRows);
	}
	return rows;
}

function updateWarOverview(force = false) {
	if (gameMode !== "CONQUEST" || !_warOverviewSides.length) return;
	if (liveWorldEnabled && _warDetailsOpenId == null) return;
	const now = performance.now();
	if (
		!force &&
		(now - _warOverviewLastUpdate < 100 ||
			document.getElementById("war-desk-body")?.hidden)
	)
		return;
	_warOverviewLastUpdate = now;
	const activeWar =
		liveWorldEnabled && _warDetailsOpenId != null
			? liveWorld.getActiveWars().find((w) => w.id === _warDetailsOpenId) ||
				liveWorld.getFocusedWar()
			: null;
	const durationDays = activeWar
		? Math.max(1, liveWorld.dayCount - (activeWar.startDay || 0) + 1)
		: currentWar && Number.isFinite(currentWar.startDay) && gameTimeDate
			? Math.max(1, dayNumber(gameTimeDate) - currentWar.startDay + 1)
			: null;
	const durationText =
		durationDays !== null ? formatWarDurationDays(durationDays) : "";
	const title =
		activeWar?.name || getActiveConflictStatusTitle() || "Active Conflict";
	renderWarOverview(warDeskOverviewRows(), document, {
		title,
		durationText,
		onPanToCountry: panToCountry,
	});
}

function reopenConflictSetupAfterWar() {
	simulationClient.stop();
	resetLocalSimulationClock();
	return lifecycle.reopenConflictSetupAfterWar();
}

export async function startWar(liveOpts = {}) {
	if (_pendingConcurrentDraft && simulationClient.active) {
		const [aList, bList] = _pendingConcurrentDraft;
		closeSparkWarDrawer();
		return launchConcurrentWar(aList, bList, { isAutonomous: false });
	}
	closeSparkWarDrawer();
	// Zero-loading-screen in-place launch directly into the warm persistent WASM world.
	if (liveWorldEnabled && gameMode === "CONQUEST") {
		const draftLists = (sides || [])
			.filter((list) => list?.length > 0)
			.map((list) => list.map((c) => ({ ...c })));
		if (draftLists.length >= 2) {
			// Clear setup placeholders before allocating recycled side slots when coming from peace.
			if (liveWorld.getActiveWars().length === 0) {
				sides = [[], []];
				_attackers = sides[0];
				_defenders = sides[1];
			}
			const launched = await launchLiveWarInPlace(draftLists, {
				isAutonomous: Boolean(liveOpts.isAutonomous),
				flashpointId: activeFlashpoint || null,
				borderLat: liveOpts.borderLat,
				borderLng: liveOpts.borderLng,
			});
			if (launched) return true;
			// Restore draft if allocation failed so nothing is lost.
			if (liveWorld.getActiveWars().length === 0) {
				sides = draftLists;
			}
		}
	}
	simulationClient.stop();
	ensureSideInfluenceMaps();
	const result = await lifecycle.startWar();
	if (gameState === "SIMULATING") {
		isPaused = false;
		updateSpeedControls();
		await simulationClient.start();
		if (liveWorldEnabled) {
			const activeIndices = [];
			const initList = [];
			for (let s = 0; s < sides.length; s++) {
				if (sides[s]?.length) {
					activeIndices.push(s);
					for (const c of sides[s]) {
						if (c?.id > 0) {
							initList.push({ id: c.id, name: c.name, sideIndex: s });
						}
					}
				}
			}
			const existing =
				activeIndices.length > 0
					? liveWorld.findWarBySide(activeIndices[0])
					: null;
			if (!existing && activeIndices.length >= 2) {
				const bInfo =
					liveOpts.borderLat != null && liveOpts.borderLng != null
						? { lat: liveOpts.borderLat, lng: liveOpts.borderLng }
						: liveWorld.getBorderInfo(
								sides[activeIndices[0]][0]?.id,
								sides[activeIndices[1]][0]?.id,
							);
				liveWorld.registerWar({
					sideIndices: activeIndices,
					flashpointId: activeFlashpoint || null,
					isAutonomous: Boolean(liveOpts.isAutonomous),
					startDate: formatGameDate(),
					startTick: _simTickCount,
					colorA: sideColors[activeIndices[0]],
					colorB: sideColors[activeIndices[1]],
					initialCombatants: initList,
					borderLat: bInfo?.lat ?? null,
					borderLng: bInfo?.lng ?? null,
				});
			}
			activeTheaterCities = cities || [];
			influenceLayer?.setLiveWorldOverlay?.(liveWorld);
			refreshLiveWorldHud(true);
		}
	}
	return result;
}

export async function _startWarInner() {
	simulationClient.stop();
	ensureSideInfluenceMaps();
	const result = await lifecycle._startWarInner();
	if (gameState === "SIMULATING") await simulationClient.start();
	return result;
}

export function computeAdjacency() {
	const adj = new Map();
	const total = worldControlMap.length;
	for (let i = 0; i < total; i++) {
		const id1 = worldControlMap[i];
		if (id1 <= 0) continue;

		const x = i % gridWidth;
		const y = Math.floor(i / gridWidth);

		// Only check right and down to avoid redundant pairs
		const neighbors = [];
		if (x < gridWidth - 1) neighbors.push(i + 1);
		if (y < gridHeight - 1) neighbors.push(i + gridWidth);

		for (const nIdx of neighbors) {
			const id2 = worldControlMap[nIdx];
			if (id2 > 0 && id1 !== id2) {
				if (!adj.has(id1)) adj.set(id1, new Set());
				if (!adj.has(id2)) adj.set(id2, new Set());
				adj.get(id1).add(id2);
				adj.get(id2).add(id1);
			}
		}
	}
	return adj;
}

export function triggerRandomWar() {
	if (!randomWarMode) return;

	// Never start a random war while a major conflict is already simulating,
	// to avoid corrupting existing sides and soft‑locking the game.
	if (!["SELECTING_P1", "SELECTING_P2", "LIVE_PEACE"].includes(gameState))
		return;

	if (!adjacencyCache) adjacencyCache = computeAdjacency();

	// Pre‑compute tile counts so we only pick real countries with land
	const tileCounts = new Map();
	for (let i = 0; i < worldControlMap.length; i++) {
		const id = worldControlMap[i];
		if (id > 0) {
			tileCounts.set(id, (tileCounts.get(id) || 0) + 1);
		}
	}

	const currentCombatants = new Set(sides.flat().map((c) => c.id));
	const eligibleCountries = Array.from(adjacencyCache.keys()).filter(
		(id) => id > 0 && tileCounts.get(id) > 0 && !currentCombatants.has(id),
	);

	if (eligibleCountries.length < 2) return;

	// Try to find a VALID pair of neighbors (different ids, both real countries with adjacency)
	let idA = -1,
		idB = -1;
	const shuffledEligible = eligibleCountries
		.slice()
		.sort(() => Math.random() - 0.5);

	for (const candidateA of shuffledEligible) {
		const neighborsSet = adjacencyCache.get(candidateA);
		if (!neighborsSet || neighborsSet.size === 0) continue;

		const neighborIds = Array.from(neighborsSet).filter(
			(id) =>
				id > 0 &&
				id !== candidateA &&
				tileCounts.get(id) > 0 &&
				!currentCombatants.has(id),
		);
		if (neighborIds.length === 0) continue;

		idA = candidateA;
		idB = neighborIds[Math.floor(Math.random() * neighborIds.length)];
		break;
	}

	// If we couldn't find a safe, adjacent pair, abort the random war request
	if (idA <= 0 || idB <= 0 || idA === idB) return;

	const metaA = countryMetadata[idA - 1];
	const metaB = countryMetadata[idB - 1];
	if (!metaA || !metaB) return;

	const countryA = {
		id: idA,
		name: metaA.name,
		color: metaA.color,
		role: "OFFENSE",
		strategy: "BALANCED",
		buffState: "none",
	};
	const countryB = {
		id: idB,
		name: metaB.name,
		color: metaB.color,
		role: "OFFENSE",
		strategy: "BALANCED",
		buffState: "none",
	};

	// Random war from setup: start a clean conflict using normal flow
	sides = [[countryA], [countryB]];
	const combatantIds = new Set([idA, idB]);
	let addProb = 0.5;
	while (sides.length < MAX_SIDES && addProb > 0.01) {
		if (Math.random() >= addProb) break;
		addProb /= 2;
		const candidates = [];
		for (const cid of combatantIds) {
			const neighbors = adjacencyCache.get(cid);
			if (!neighbors) continue;
			for (const nid of neighbors) {
				if (nid > 0 && tileCounts.get(nid) > 0 && !combatantIds.has(nid)) {
					candidates.push(nid);
				}
			}
		}
		if (candidates.length === 0) break;
		const pick = candidates[Math.floor(Math.random() * candidates.length)];
		const meta = countryMetadata[pick - 1];
		if (!meta) break;
		combatantIds.add(pick);
		sides.push([
			{
				id: pick,
				name: meta.name,
				color: meta.color,
				role: "OFFENSE",
				strategy: "BALANCED",
				buffState: "none",
			},
		]);
	}
	activeSideIndex = 0;
	updateSidesUI();
	startWar();
}

/**
 * Show benchmark results modal with frame timing statistics.
 */

/**
 * Benchmark mode: load Modern Day scenario, launch Russia vs China at max speed.
 * Auto-fetches the 2022 preset if the main menu is open with no data loaded yet.
 */

export function activateCountryMidWar(...args) {
	ensureSideInfluenceMaps(Math.max(sides.length, (args[1] || 0) + 1));
	return lifecycle.activateCountryMidWar(...args);
}

/**
 * Rebuild the global frontline direction field.
 * For every land cell, stores the unit-vector pointing toward the nearest
 * warzone cell whose |occupation| <= 0.25 (the "contested border band").
 * Uses a BFS / wave-front expansion so each cell is visited at most once — O(N).
 * Called at most once every FRONTLINE_FIELD_UPDATE_INTERVAL ticks.
 * All typed arrays are allocated once and reused to avoid GC pressure.
 */

/**
 * O(1) lookup: return direction from a unit's grid cell toward the nearest frontline.
 * Falls back to the old scan only if the field hasn't been built yet.
 */

/**
 * Assign proportional slots to garrison units along neutral border polylines
 * so they spread evenly instead of clustering at cities.
 */

// Operational AI runs natively inside mw_web_sim.wasm.
export const scoreProposal = () => 0;
export const selectPlans = () => ({});
export const generateAllProposals = () => [];
export const generateProposalSteps = () => [];
export const evaluateAllPlans = noop;
const getSideStrategyProfile = () => ({});
const estimateLocalForces = () => ({ friendly: 0, enemy: 0 });
const operationalLocalRisk = () => 0;
const findLandPathSummary = () => null;
const findNearestSeaIdx = () => -1;
const findSeaPathSummary = () => null;
const getPlanSignature = () => "";
const operationalUnitPower = () => 0;
const reconcileOperationalAiLifecycle = noop;
const initializeOperationalAiRuntime = noop;
const updateOperationalAiTaskForces = noop;
const getArmyMovement = () => null;
const isArmyCellPassable = () => false;

const NAVAL_STALL_TICKS = 600; // ticks of no progress before abandoning naval/coastal plan
// longer stall before aborting second-wave naval plan

// ── Perf Report: type window.perfReport() in console ──
window.startBenchmark = startBenchmark;
developer_controls.bindPerfEnableHandler();
developer_controls.bindPerfDisableHandler();
developer_controls.bindPerfResetHandler();
developer_controls.bindPerfReportJsonHandler();
developer_controls.bindPerfReportHandler();
developer_controls.bindPerfTraceEnableHandler();
developer_controls.bindPerfTraceDisableHandler();
developer_controls.bindPerfTraceClearHandler();
developer_controls.bindPerfRunQuickHandler();
developer_controls.bindPerfRunSuiteHandler();
developer_controls.bindPerfSuiteReportHandler();
developer_controls.bindPerfSuiteJsonHandler();
developer_controls.bindPerfSaveBaselineHandler();
developer_controls.bindPerfLoadBaselineHandler();
developer_controls.bindPerfCompareBaselineHandler();
developer_controls.bindPerfClearBaselineHandler();
window.aiDebugReport = (sideIdx = null) => {
	if (sideIdx == null) return _aiDebugPlans;
	return _aiDebugPlans[sideIdx];
};

export function updateLoop() {
	const shouldSimulate =
		gameState === "SIMULATING" ||
		gameState === "LIVE_PEACE" ||
		(godModeActive &&
			(preGodModeState === "SIMULATING" ||
				preGodModeState === "LIVE_PEACE" ||
				preGodModeState === "WAR_OVER"));
	if (!shouldSimulate) {
		animationFrameId = null;
		return;
	}
	// Avoid running the visual loop while a background tick loop is active
	if (document.hidden) {
		animationFrameId = null;
		return;
	}

	// --- Performance measurement ---
	const realNow = performance.now();
	const _frameDt = _perfLastTime > 0 ? realNow - _perfLastTime : 16.67;
	if (_perfLastTime > 0) finalizePendingPerfFrame(_frameDt);
	/**
	 * Fields filled in later during the frame are declared here.
	 * @type {Record<string, any> & { snapshotMs?: number, hudStart?: number, renderStart?: number } | null}
	 */
	let framePerfEntry = null;
	const shouldTrackFrame =
		window.__perf &&
		!window.__perf._trackingPaused &&
		(window.__perf._mode !== "off" || _isBenchmarking);
	if (_perfLastTime > 0) {
		const dt = _frameDt;
		if (shouldTrackFrame) {
			framePerfEntry = {
				frame: simFrameCount,
				ms: 0,
				benchmark: _isBenchmarking,
				mainWorkMs: 0,
				browserWaitMs: 0,
				simulationMs: 0,
				hudMs: 0,
				renderMs: 0,
				otherMainMs: 0,
				simSpeed,
				units: units.length,
				taskForces: Array.from(_aiTaskForcesBySide.values()).reduce(
					(sum, taskForces) => sum + taskForces.length,
					0,
				),
				tickStart: (window.__perf?.ticks || 0) + 1,
				tickEnd: window.__perf?.ticks || 0,
				tickCount: 0,
				rendered: false,
				skippedRender: false,
				requestedSubTicks: 0,
				executedSubTicks: 0,
				cappedSubTicks: 0,
				accumulatorBefore: frameAccumulator,
				accumulatorAfter: frameAccumulator,
			};
		}
		_perfFrameTimeSum += dt;
		_perfFrameCount++;
		if (_perfFrameCount >= 30) {
			const avgMs = _perfFrameTimeSum / _perfFrameCount;
			const fps = 1000 / avgMs;
			let text = `FPS: ${fps.toFixed(0)} | Frame: ${avgMs.toFixed(1)}ms`;
			if (_isBenchmarking) {
				const remaining = Math.max(
					0,
					Math.ceil((_perfBenchmarkEnd - realNow) / 1000),
				);
				text += ` | Remaining Sim Time: ${remaining}s`;
			}
			perfOverlay.textContent = text;
			_perfFrameTimeSum = 0;
			_perfFrameCount = 0;
		}
	}
	_perfLastTime = realNow;

	// End-of-benchmark check: auto-pause at 60s mark
	if (_isBenchmarking && realNow >= _perfBenchmarkEnd) {
		_isBenchmarking = false;
		isPaused = true;
		updateSpeedControls();
		if (perfOverlay) perfOverlay.style.display = "none";
		showBenchmarkResults();
		animationFrameId = requestAnimationFrame(updateLoop);
		return;
	}
	// --- End performance measurement ---

	if (gameState === "LIVE_PEACE") {
		if (!isPaused) {
			const clampedDt = Math.min(Math.max(_frameDt, 0), 120);
			tickGameTime(clampedDt);
			liveWorld.stepAnimation(clampedDt / 1000);
			if (gameDateDisplay && gameTimeDate) {
				setPresentationText(gameDateDisplay, formatGameDate());
			}
		}
		if (simulationClient.active) {
			simulationClient.syncControls();
			simulationClient.consumePresentationWork();
		}
		influenceLayer.render();
		animationFrameId = requestAnimationFrame(updateLoop);
		return;
	}

	if (!isPaused && liveWorldEnabled && liveWorld.getCrises().length > 0) {
		liveWorld.stepAnimation(Math.min(Math.max(_frameDt, 0), 120) / 1000);
	}

	_frameSimulationCommitFlags.clear();
	let simulationWorkMs = 0;
	simulationClient.syncControls();
	if (!simulationClient.ownsState && !isPaused) {
		const started = performance.now();
		localSimulationClock.configure(
			{ speed: simSpeed, paused: isPaused },
			realNow,
		);
		localSimulationClock.pump(realNow);
		simulationWorkMs = performance.now() - started;
		if (framePerfEntry) framePerfEntry.simulationMs = simulationWorkMs;
	}
	// Worker positions/effects change with snapshots, not display refresh. Keep
	// dirty settings/load events and camera settlement responsive while avoiding
	// duplicate paints and stacking a paint on a costly snapshot intake.
	const snapshotWorkMs = simulationClient.consumePresentationWork();
	if (framePerfEntry) framePerfEntry.snapshotMs = snapshotWorkMs;
	const presentationRevision = simulationClient.ownsState
		? simulationClient.presentationRevision
		: _simTickCount;
	const zoomSettleDue =
		typeof influenceLayer?.hasPendingZoomSettle === "function" &&
		influenceLayer.hasPendingZoomSettle();
	const shouldPaint =
		(gameState === "SIMULATING" && !isPaused) ||
		presentationScheduler.admit({
			now: realNow,
			revision: presentationRevision,
			dirty: Boolean(influenceLayer?._invalidLayers),
			workMs: simulationWorkMs + snapshotWorkMs,
			force: zoomSettleDue,
		});

	if (!shouldPaint) {
		if (shouldTrackFrame) {
			window.__perf._scheduler.skippedRenderFrames++;
		}
		if (framePerfEntry) {
			framePerfEntry.skippedRender = true;
			queuePerfFrame(framePerfEntry, realNow);
		}
		animationFrameId = requestAnimationFrame(updateLoop);
		return;
	}
	if (shouldTrackFrame) {
		window.__perf._scheduler.renderedFrames++;
	}

	const sideUnitCounts = _cachedSideUnitCounts;
	const sideSoldierEsts = _cachedSideSoldierEsts;
	const hudStarted = framePerfEntry ? performance.now() : 0;
	if (framePerfEntry) framePerfEntry.hudStart = hudStarted;

	for (let si = 0; si < sides.length; si++) {
		const el = _cachedSoldierEls[si];
		if (el)
			setPresentationText(
				el,
				influenceLayer.formatSoldiers(
					sideSoldierEsts[si] > 0 && sideSoldierEsts[si] < 1
						? 1
						: sideSoldierEsts[si],
				),
			);
		// Update momentum indicator
		const mel = _cachedMomentumEls[si];
		if (mel) {
			const phase = _sideWarPhase[si] || "STALEMATE";
			const pc = PHASE_CONFIG[phase] || PHASE_CONFIG.STALEMATE;
			if (mel.style.getPropertyValue("--momentum-color") !== pc.color)
				mel.style.setProperty("--momentum-color", pc.color);
			setPresentationText(mel, `${pc.symbol} ${phase}`);
		}
	}

	if (liveWorldEnabled && gameMode === "CONQUEST") {
		const activeWars = liveWorld.getActiveWars();
		const inspected =
			_warDetailsOpenId != null
				? activeWars.find((w) => w.id === _warDetailsOpenId) || null
				: null;
		updateLiveTopBarMeta(activeWars, liveWorld.getCrises(), inspected);
	} else if (_cachedUnitCountSpans.length) {
		for (let si = 0; si < _cachedUnitCountSpans.length; si++) {
			const spanEl = _cachedUnitCountSpans[si];
			if (spanEl) {
				setPresentationText(spanEl, formatInteger(sideUnitCounts[si] || 0));
			}
		}
	}

	for (let si = 0; si < sides.length; si++) {
		const el = _cachedCityEls[si];
		if (el) {
			setPresentationText(
				el,
				getSideLedger(_territoryLedgerSnapshot, si)?.citiesControlled || 0,
			);
		}
	}

	// Update tug-of-war bar with actual territory percentages
	if (_cachedSideTerritoryPcts.length > 0) {
		for (let si = 0; si < sides.length; si++) {
			const segEl = _cachedTerritorySegEls[si];
			const width = `${_cachedSideTerritoryPcts[si]}%`;
			if (segEl && segEl.style.width !== width) segEl.style.width = width;
			const pctEl = _cachedTerritoryCtrlEls[si];
			if (pctEl) setPresentationText(pctEl, width);
		}
	}

	// Throttled UI rendering in Flag mode to maintain responsive interaction and framerate

	// Smooth real-time World Affairs / on-demand War Overview update
	if (realNow - _lastCombatantsHudAt >= 100) {
		_lastCombatantsHudAt = realNow;
		updateCombatantsUI();
		if (liveWorldEnabled && _warDetailsOpenId == null) {
			refreshLiveWorldHud(false);
		} else {
			updateWarOverview();
		}
	}

	// Refresh casualty values at most every 100 ms for a live counting effect.
	const casualtyContainer = document.getElementById("casualty-lists-container");
	if (casualtyContainer && realNow - _lastCasualtyHudAt >= 100) {
		_lastCasualtyHudAt = realNow;
		let entriesKey = "";
		const entriesFlat = [];
		const activeIds = new Set(_tickAllCombatants.map((c) => c.id));
		for (let sIdx = 0; sIdx < sides.length; sIdx++) {
			if (!sides[sIdx] || sides[sIdx].length === 0) continue;
			entriesKey += `side:${sIdx}|`;
			const entries = initialCombatants.filter((c) => c.sideIndex === sIdx);
			sides[sIdx].forEach((c) => {
				if (!entries.some((e) => e.id === c.id)) {
					entries.push({ id: c.id, name: c.name, sideIndex: sIdx });
				}
			});
			if (entries.length === 0) continue;
			for (const e of entries) {
				entriesFlat.push({ ...e, side: sIdx });
				entriesKey += `${e.id}:${activeIds.has(e.id) ? "active" : "defeated"},`;
			}
		}
		const structureChanged = entriesKey !== _casualtyStructureKey;
		if (structureChanged) {
			_casualtyStructureKey = entriesKey;
			const primaryActiveCountryBySide = new Map();
			for (const entry of entriesFlat) {
				if (
					activeIds.has(entry.id) &&
					!primaryActiveCountryBySide.has(entry.side)
				) {
					primaryActiveCountryBySide.set(entry.side, entry.id);
				}
			}
			const sideLists = [];
			let sideList = null;
			let currentSide = -1;
			for (const e of entriesFlat) {
				const casualties = countryCasualties.get(e.id) || 0;
				const formatted = influenceLayer.formatSoldiers(casualties);
				const isDefeated = !activeIds.has(e.id);
				if (e.side !== currentSide) {
					currentSide = e.side;
					sideList = el("div", { className: "casualty-side-list" });
					sideLists.push(sideList);
				}
				const isPrimary = primaryActiveCountryBySide.get(e.side) === e.id;
				const meta = countryMetadata[e.id - 1];
				let flagSrc = meta?.flagUrl || "";
				if (meta?.tempFlag instanceof HTMLCanvasElement) {
					try {
						flagSrc = meta.tempFlag.toDataURL();
					} catch (_e) {}
				}
				const item = el(
					"div",
					{
						className: `casualty-item ${isPrimary ? "primary" : "secondary"} ${isDefeated ? "is-defeated" : ""}`,
						dataset: { ctype: "cas-item", cid: e.id, side: currentSide },
						style: {
							"--side-color": sideColors[currentSide].replace(rgbaRe, "1)"),
						},
					},
					el("img", {
						className: `cas-flag ${isPrimary ? "" : "small"}`,
						attrs: { alt: "", loading: "lazy", decoding: "async" },
						props: { src: String(flagSrc) },
					}),
					el("div", {
						className: "cas-value hud-side-accent",
						dataset: { cval: e.id },
						text: formatted,
					}),
				);
				if (isPrimary) {
					const mpRemaining = Math.max(0, sideSoldiers[currentSide]);
					item.append(
						el("span", {
							className: "cas-side-mp hud-side-accent",
							dataset: { sidemp: currentSide },
							text: influenceLayer.formatSoldiers(mpRemaining),
						}),
					);
				}
				sideList.append(item);
			}
			casualtyContainer.replaceChildren(...sideLists);
			_casualtyValueEls = {};
			casualtyContainer.querySelectorAll("[data-cval]").forEach((el) => {
				_casualtyValueEls[el.getAttribute("data-cval")] = el;
			});
			_casualtySideMpEls = {};
			casualtyContainer.querySelectorAll(".cas-side-mp").forEach((el) => {
				_casualtySideMpEls[el.getAttribute("data-sidemp")] = el;
			});
		} else {
			for (const e of entriesFlat) {
				const el = _casualtyValueEls[e.id];
				if (el) {
					const casualties = countryCasualties.get(e.id) || 0;
					setPresentationText(el, influenceLayer.formatSoldiers(casualties));
				}
			}
			// Update side manpower footers
			for (const [si, el] of Object.entries(_casualtySideMpEls || {})) {
				const sIdx = Number(si);
				const mpRemaining = Math.max(0, sideSoldiers[sIdx]);
				setPresentationText(el, influenceLayer.formatSoldiers(mpRemaining));
			}
		}
	}
	if (framePerfEntry) framePerfEntry.hudMs = performance.now() - hudStarted;

	const renderStart = framePerfEntry ? performance.now() : 0;
	if (framePerfEntry) framePerfEntry.renderStart = renderStart;
	influenceLayer.render();
	presentationScheduler.painted(realNow, presentationRevision, zoomSettleDue);
	if (framePerfEntry) {
		framePerfEntry.renderMs = performance.now() - renderStart;
		framePerfEntry.rendered = true;
		queuePerfFrame(framePerfEntry, realNow);
	}

	// Show/hide performance overlay only during benchmark runs
	if (perfOverlay) {
		perfOverlay.style.display =
			_isBenchmarking || _isBenchmarkWarmingUp ? "block" : "none";
	}

	animationFrameId = requestAnimationFrame(updateLoop);
}

export function updateCombatantsUI() {
	// Combatants list removed from stats panel to reduce clutter.
	// Users can click nations directly on the map to buff them via the inspector.
}

/**
 * Build and show global leaderboard of all countries with current size and estimated unit strength.
 */
export function openLeaderboard() {
	if (
		!leaderboardOverlay ||
		!leaderboardList ||
		!countryMetadata ||
		!worldControlMap
	)
		return;

	// Count tiles per country id
	const maxId = countryMetadata.reduce(
		(max, m) => (m ? Math.max(max, m.id) : max),
		0,
	);
	const tileCounts = new Int32Array(maxId + 1);
	for (let i = 0; i < worldControlMap.length; i++) {
		const id = worldControlMap[i];
		if (id > 0 && id <= maxId) tileCounts[id]++;
	}

	const lang = getCookie("mw_lang") || "en";

	const rows = [];
	for (let i = 0; i < countryMetadata.length; i++) {
		const meta = countryMetadata[i];
		if (!meta) continue;
		const id = meta.id;
		const tiles = tileCounts[id] || 0;

		// Exclude Antarctica from the leaderboard to avoid it dominating due to map area
		const rawName = meta.name || "Unknown";
		if (rawName === "Antarctica") continue;

		// Size zero: still show (releasables / dead states), but mark as 0 tiles
		const estUnits = estimateUnitsForCountry ? estimateUnitsForCountry(id) : 0;

		const displayName = getTranslation(rawName, lang, "NATIONS");
		const flagUrl = meta.tempFlag?.src
			? meta.tempFlag.src
			: meta.flagUrl || getFlagUrl(findCodeByName(meta.name), meta.name);
		rows.push({
			id,
			name: displayName,
			rawName,
			tiles,
			estUnits,
			flagUrl,
		});
	}

	// Primary sort: estimated units desc, secondary: tiles desc, tertiary: name
	rows.sort((a, b) => {
		if (b.estUnits !== a.estUnits) return b.estUnits - a.estUnits;
		if (b.tiles !== a.tiles) return b.tiles - a.tiles;
		return a.name.localeCompare(b.name);
	});

	let totalOwnedTiles = 0;
	for (const r of rows) totalOwnedTiles += r.tiles;

	leaderboardList.replaceChildren(
		...rows.map((row, idx) => {
			const unitsLabel =
				row.estUnits > 0 ? influenceLayer.formatSoldiers(row.estUnits) : "—";
			const sharePct =
				totalOwnedTiles > 0 ? (row.tiles / totalOwnedTiles) * 100 : 0;
			const tilesLabel =
				row.tiles > 0
					? `${formatInteger(row.tiles)} (${sharePct >= 1 ? sharePct.toFixed(1) : sharePct.toFixed(2)}%)`
					: "0 (0%)";
			const rank = idx + 1;
			return el(
				"div",
				{ className: "scroller-card leaderboard-card" },
				el("div", { className: "leaderboard-rank", text: rank }),
				row.flagUrl
					? el("img", {
							className: "leaderboard-flag",
							props: { src: String(row.flagUrl) },
						})
					: el("div", {
							className: "leaderboard-flag leaderboard-flag--empty",
						}),
				el("div", {
					className: "scroller-card-name leaderboard-name",
					text: String(row.name),
				}),
				el("div", { className: "leaderboard-tiles", text: tilesLabel }),
				el("div", { className: "leaderboard-units", text: unitsLabel }),
			);
		}),
	);

	leaderboardOverlay.style.display = "flex";
}

// The simulation stops proposing peace while it believes a notice is on screen,
// so every change to the notice is pushed to it right away.
function setTreatyAlertVisible(visible) {
	treatyAlert.style.display = visible ? "block" : "none";
	simulationClient.syncControls();
}

export function showTreatyOffer(proposerSideIdx, willAccept) {
	lastTreatyTick = _simTickCount;
	const proposerDesc = getSideDisplayDescriptor(proposerSideIdx);
	treatyMsg.innerText = `${proposerDesc.name} ${conjugateSideVerb(proposerDesc, "requests", "request")} peace`;
	document.getElementById("treaty-status").innerText =
		"Considering proposal...";
	setTreatyAlertVisible(true);
	const token = _warLifecycleToken;
	// Entering the separate-peace picker pauses the war; the offer lapses then.
	const offerLapsed = () => {
		if (gameState === "SIMULATING") return false;
		if (gameState.startsWith("PEACE_SELECT_")) setTreatyAlertVisible(false);
		return true;
	};
	scheduleWarLifecycleCallback(
		() => {
			if (offerLapsed()) return;
			document.getElementById("treaty-status").innerText = willAccept
				? "Treaty Accepted"
				: "Proposal Rejected";
			scheduleWarLifecycleCallback(
				() => {
					if (offerLapsed()) return;
					lastTreatyTick = _simTickCount;
					if (willAccept && liveWorldEnabled && simulationClient.active) {
						const war = liveWorld.findWarBySide(proposerSideIdx);
						if (war && war.sideIndices.length <= 2) {
							const otherSide =
								war.sideIndices.find((s) => s !== proposerSideIdx) ?? -1;
							setTreatyAlertVisible(false);
							handleSideWarEnd({
								treatyType: 3,
								winnerSide: otherSide,
								sideMask: war.sideMask,
							});
							return;
						}
					}
					if (willAccept && sides.length <= 2) {
						applyTreaty("PEACE_TREATY");
						return;
					}
					setTreatyAlertVisible(false);
					if (willAccept) _signSelectiveSideExit(proposerSideIdx);
				},
				1500,
				token,
			);
		},
		2000,
		token,
	);
}

export function capitulateCountry(...args) {
	return lifecycle.capitulateCountry(...args);
}

export function applyTreaty(...args) {
	if (simulationClient.active) {
		if (liveWorldEnabled && liveWorld.getActiveWars().length > 0) {
			const war = liveWorld.getFocusedWar() || liveWorld.getActiveWars()[0];
			if (war) {
				const tStr = String(args[0] || "").toUpperCase();
				const treatyCode =
					tStr === "WHITE_PEACE" ? 2 : tStr === "PEACE_TREATY" ? 3 : 1;
				handleSideWarEnd({
					treatyType: treatyCode,
					winnerSide: args[1] ?? war.sideIndices[0] ?? -1,
					sideMask: war.sideMask,
				});
				return;
			}
		}
		return simulationClient.command({
			type: "APPLY_TREATY",
			treatyType: args[0],
			winnerSideIdx: args[1],
			endingReason: args[2],
		});
	}
	return lifecycle.applyTreaty(...args);
}

export function resetToSelection() {
	simulationClient.stop();
	return lifecycle.resetToSelection();
}

export async function resetGame() {
	simulationClient.stop();
	return lifecycle.resetGame();
}

/**
 * INTERACTION
 */
export function findCityAtLatLng(latlng) {
	if (!cities || cities.length === 0) return null;
	const pt = map.latLngToContainerPoint(latlng);
	const maxDistSq = 8 * 8;
	let best = null;
	let bestDistSq = maxDistSq;

	const bounds = map.getBounds();
	cities.forEach((c) => {
		if (c.lat == null || c.lng == null) return;
		if (!bounds.contains([c.lat, c.lng])) return;
		const cp = map.latLngToContainerPoint([c.lat, c.lng]);
		const dx = cp.x - pt.x;
		const dy = cp.y - pt.y;
		const d2 = dx * dx + dy * dy;
		if (d2 < bestDistSq) {
			bestDistSq = d2;
			best = c;
		}
	});
	return best;
}

map_input.bindMapClick();

map_input.bindMapCoordinatesMousemove();
createFrontHover(applicationRuntime).bindFrontHover();

menu_controls.bindViewModeBtnClick();

menu_controls.bindAllianceViewCheckboxChange();

menu_controls.bindBattlesToggleBtnClick();

menu_controls.bindLabelsToggleBtnClick();

menu_controls.bindCitiesToggleBtnClick();

menu_controls.bindWarplansToggleBtnClick();

// UI settings tab wiring
const showWarplansCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-warplans-checkbox")
);
const showLabelsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-labels-checkbox")
);
const showCitiesCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-cities-checkbox")
);
const showBattlesCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-battles-checkbox")
);
const showAllianceCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-alliance-checkbox")
);

const showAdminRegionsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("show-admin-regions-checkbox")
);
showAdminRegions = getCookie("mw_show_admin_regions") !== "false";
if (showAdminRegionsCheckbox) {
	showAdminRegionsCheckbox.checked = showAdminRegions;
	showAdminRegionsCheckbox.addEventListener("change", (event) => {
		showAdminRegions = /** @type {HTMLInputElement} */ (event.target).checked;
		setCookie("mw_show_admin_regions", String(showAdminRegions));
		influenceLayer?.requestRender(RENDER_LAYERS.DYNAMIC);
	});
}

const borderFadeCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("border-fade-checkbox")
);
borderFadeEnabled = getCookie("mw_border_fade") === "true";
if (borderFadeCheckbox) {
	borderFadeCheckbox.checked = borderFadeEnabled;
	borderFadeCheckbox.addEventListener("change", (event) => {
		borderFadeEnabled = /** @type {HTMLInputElement} */ (event.target).checked;
		if (!borderFadeEnabled) clearControlFades();
		setCookie("mw_border_fade", borderFadeEnabled ? "true" : "false");
		influenceLayer?.render();
	});
}

// Load saved UI preferences
if (getCookie("mw_show_warplans") === "false") {
	showWarPlans = false;
	if (showWarplansCheckbox) showWarplansCheckbox.checked = false;
}
if (getCookie("mw_show_labels") === "false") {
	showCountryLabels = false;
	if (showLabelsCheckbox) showLabelsCheckbox.checked = false;
}
if (getCookie("mw_show_cities") === "false") {
	showNonCapitalCities = false;
	if (showCitiesCheckbox) showCitiesCheckbox.checked = false;
}
if (getCookie("mw_show_battles") === "true") {
	showBattleIndicators = true;
	if (showBattlesCheckbox) showBattlesCheckbox.checked = true;
} else if (getCookie("mw_show_battles") === "false") {
	showBattleIndicators = false;
	if (showBattlesCheckbox) showBattlesCheckbox.checked = false;
}
if (getCookie("mw_show_alliance") === "true") {
	allianceViewEnabled = true;
	if (showAllianceCheckbox) showAllianceCheckbox.checked = true;
}

menu_controls.bindShowWarplansCheckboxChange();
menu_controls.bindShowLabelsCheckboxChange();
menu_controls.bindShowCitiesCheckboxChange();
menu_controls.bindShowBattlesCheckboxChange();
menu_controls.bindShowAllianceCheckboxChange();
if (allianceViewCheckbox) {
	allianceViewCheckbox.addEventListener("change", () => {
		if (showAllianceCheckbox) {
			showAllianceCheckbox.checked = allianceViewEnabled;
		}
		setCookie("mw_show_alliance", allianceViewEnabled ? "true" : "false");
	});
}

// Sync mountain toggles
menu_controls.bindNoPeaceCheckboxChange();

// Secret Sounds checkbox
const useSecretSoundsCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("use-secret-sounds-checkbox")
);

menu_controls.bindUseSecretSoundsCheckboxChange();

menu_controls.bindSetupDisableMountainsCheckboxChange();

menu_controls.bindMainDisableMountainsCheckboxChange();

menu_controls.bindRestartScenarioBtnClick();

// QUICK RESTART: instant in‑memory reset back to scenario start without loading overlay

menu_controls.bindResetBtnClick();
// In‑game MENU button: return to main menu without full page reload

sandbox_controls.bindGodBombBtnClick();

menu_controls.bindForcePeaceBtnClick();

export function unilateralExitConflict(...args) {
	return editSimulation(() => lifecycle.unilateralExitConflict(...args));
}

export function _signSelectiveSideExit(...args) {
	return editSimulation(() => lifecycle._signSelectiveSideExit(...args));
}

export function _signSelectivePeace(...args) {
	return editSimulation(() => lifecycle._signSelectivePeace(...args));
}

export const SPEED_STEPS = [1, 2, 3, 5, 10];
export let currentSpeedIndex = 0; // Start at 1x.

export function updateSpeedControls() {
	for (const input of speedInputs) {
		const index = Number(input.dataset.speedIndex);
		input.checked = index === currentSpeedIndex;
		input.parentElement.classList.toggle(
			"is-filled",
			index <= currentSpeedIndex,
		);
	}
	speedControls.dataset.paused = String(isPaused);
	pauseBtn.setAttribute("aria-pressed", String(isPaused));
	pauseBtn.setAttribute(
		"aria-label",
		isPaused ? "Resume simulation" : "Pause simulation",
	);
	pauseBtn.title = isPaused
		? "Resume simulation (Space)"
		: "Pause simulation (Space)";
	if (typeof gameDateDisplay !== "undefined") {
		gameDateDisplay?.classList?.toggle("is-paused", isPaused);
	}
	if (typeof document !== "undefined") {
		document
			.getElementById("game-status")
			?.classList?.toggle("is-paused", isPaused);
	}
}

export function togglePause() {
	isPaused = !isPaused;
	simulationClient.syncControls();
	localSimulationClock.configure({ paused: isPaused, speed: simSpeed });
	updateSpeedControls();
	if (typeof playPauseToggleSound === "function")
		playPauseToggleSound(isPaused);
}

menu_controls.bindPauseBtnClick();

// Keybinds
simulation_controls.bindDocumentKeydown();

export async function unclaimSelectedCountry() {
	if (editingCountryId <= 0) return;
	const countryId = editingCountryId;

	const meta = countryMetadata[countryId - 1];
	const name = meta ? meta.name : "Nation";

	// Visual confirmation is good for destructive actions
	if (
		!(await showConfirm(
			`Are you sure you want to unclaim all territory for ${name}?`,
			{ title: "Unclaim territory", okLabel: "Unclaim", danger: true },
		))
	)
		return;
	// The inspector may have moved on to another nation while the dialog was open.
	if (editingCountryId !== countryId) return;

	for (let i = 0; i < worldControlMap.length; i++) {
		if (worldControlMap[i] === editingCountryId) {
			worldControlMap[i] = 0;
		}
	}

	// Also remove from any active conflict sides
	sides.forEach((side) => {
		const idx = side.findIndex((c) => c.id === editingCountryId);
		if (idx > -1) side.splice(idx, 1);
	});

	updateSidesUI();
	countryInspector.style.display = "none";
	editingCountryId = -1;
	recalculateAllBounds();
	influenceLayer.render();
	statusText.innerText = `UNCLAIMED: ${name} territory has been returned to neutral status.`;
}

export function setSpeed(index) {
	currentSpeedIndex = Math.max(0, Math.min(index, SPEED_STEPS.length - 1));
	simSpeed = SPEED_STEPS[currentSpeedIndex];
	simulationClient.syncControls();
	localSimulationClock.configure({ speed: simSpeed, paused: isPaused });
	updateSpeedControls();
	if (
		typeof playSpeedTickSound === "function" &&
		typeof gameState === "string" &&
		(gameState === "SIMULATING" || gameState === "LIVE_PEACE")
	) {
		playSpeedTickSound(currentSpeedIndex);
	}
	frameAccumulator = 0;
}

menu_controls.bindSpeedSelectorChange();

menu_controls.bindCustomTrackInputChange();

menu_controls.bindClearCustomTrackBtnClick();

export function saveCountryLocally(countryId) {
	const meta = countryMetadata[countryId - 1];
	if (!meta) return;
	const cells = collectCountryCells(worldControlMap, gridWidth, [
		countryId,
	]).get(countryId);
	meta.savedCells = cells;
	const data = createCountryExport(meta, cells, CONFIG.GRID_RES);
	downloadBlob(
		new Blob([JSON.stringify(data)], { type: "application/json" }),
		`${meta.name.replace(/\s+/g, "_")}_country.json`,
	);
	statusText.innerText = `SAVED: ${meta.name} exported locally`;
}

/**
 * PRELOAD CORE VISUAL ASSETS
 * Caches large menu backgrounds and thematic overlays to prevent flickering during transitions.
 */
export function preloadAssets() {
	const assets = ["assets/images/2022.webp"];
	assets.forEach((src) => {
		const img = new Image();
		img.src = src;
	});
}

// Initialization logic
export function initializeEngine(refreshLoadedGeography = true) {
	if (simulationClient.active)
		return editSimulation(() => initializeEngineOwned(refreshLoadedGeography));
	return initializeEngineOwned(refreshLoadedGeography);
}
function initializeEngineOwned(refreshLoadedGeography) {
	const gridRes = parseFloat(
		/** @type {HTMLSelectElement} */ (
			document.getElementById("grid-res-select")
		).value,
	);

	recruitModel =
		/** @type {HTMLSelectElement} */ (
			document.getElementById("recruit-model-select")
		)?.value || "balanced";

	// Sync global toggles from both main settings and setup panel sources
	const mainMtEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("show-mountains-checkbox")
	);
	const legacyMainMtEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("disable-mountains-checkbox")
	);
	const setupMtEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("setup-show-mountains-checkbox")
	);
	const legacySetupMtEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("setup-disable-mountains-checkbox")
	);
	const mainMtEnabled = mainMtEl
		? mainMtEl.checked
		: legacyMainMtEl
			? !legacyMainMtEl.checked
			: true;
	const setupMtEnabled = setupMtEl
		? setupMtEl.checked
		: legacySetupMtEl
			? !legacySetupMtEl.checked
			: true;
	mountainsEnabled = mainMtEnabled && setupMtEnabled;

	const unitsVisEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("show-units-visually-checkbox")
	);
	const legacyUnitsVisEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("disable-units-visually-checkbox")
	);
	showUnitsVisually = unitsVisEl
		? unitsVisEl.checked
		: legacyUnitsVisEl
			? !legacyUnitsVisEl.checked
			: true;

	const curvedLabelsEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("show-curved-labels-checkbox")
	);
	const legacyCurvedLabelsEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("hide-curved-labels-checkbox")
	);
	hideCurvedLabels = curvedLabelsEl
		? !curvedLabelsEl.checked
		: Boolean(legacyCurvedLabelsEl?.checked);

	const gradientEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("show-country-gradient-checkbox")
	);
	const legacyGradientEl = /** @type {HTMLInputElement | null} */ (
		document.getElementById("disable-country-gradient-checkbox")
	);
	disableCountryGradient = gradientEl
		? !gradientEl.checked
		: Boolean(legacyGradientEl?.checked);

	if (
		worldControlMap &&
		CONFIG.GRID_RES !== gridRes &&
		(gameState === "SIMULATING" || godModeActive)
	)
		resizeSimulationGrid(applicationRuntime, gridRes);
	const hadGeography = rawGeoJsonData || landMask?.some((value) => value > 0);
	// Check if configuration changed enough to require re-allocation
	if (CONFIG.GRID_RES !== gridRes || !worldControlMap) {
		CONFIG.GRID_RES = gridRes;

		// Allocate Grid
		gridWidth = Math.ceil(360 / CONFIG.GRID_RES);
		gridHeight = Math.ceil(180 / CONFIG.GRID_RES);
		worldControlMap = new Uint16Array(gridWidth * gridHeight);
		deJureMap = new Uint16Array(gridWidth * gridHeight);
		provinceMap = new Int32Array(gridWidth * gridHeight);
		occupationMap = new Float32Array(gridWidth * gridHeight);
		initSideInfluenceMaps();
		primaryOccupierMap = new Uint16Array(gridWidth * gridHeight);
		landMask = new Uint8Array(gridWidth * gridHeight);
		biomeMask = new Uint8Array(gridWidth * gridHeight);
		terrainMask = new Float32Array(gridWidth * gridHeight);

		// If we are already in a mode that has geography loaded, we should refresh it
		if (hadGeography && refreshLoadedGeography) {
			const isBlank = gameMode === "EDITOR";
			ensureRawGeography()
				.then((data) => data && updateLandMask(data.features, 1, isBlank))
				.catch((error) => {
					console.warn("Geography refresh failed:", error);
				});
		}
	}
}

wireAudioControls({
	musicVolumeSlider,
	musicVolVal,
	muteBtn,
	isSimulating: () => gameState === "SIMULATING",
});

menu_controls.bindPresetLowBtnClick();

menu_controls.bindPresetDefaultBtnClick();

menu_controls.bindLaunchBtnClick();

// Auto-load settings on boot
export function checkAutoLaunch() {
	if (getCookie("mw_skip_settings") === "true") settingsController.restore();

	initializeEngine();
	settingsOverlay.style.display = "none";
	mainMenu.style.display = "flex";
	gameState = "MAIN_MENU";
	launchBtn.textContent = "Save Settings";
}

// Settings Tab Logic
menu_controls.bindSettingsTabBtnClick();

// Global invisible buffs toggle wiring
if (enableInvisibleBuffsCheckbox)
	enableInvisibleBuffsCheckbox.checked = invisibleBuffsEnabled;
if (disableInvisibleBuffsCheckbox)
	disableInvisibleBuffsCheckbox.checked = !invisibleBuffsEnabled;

checkAutoLaunch();
// Initial language application must happen after all DOM is ready and checkAutoLaunch is done
configureLanguageUi({
	statusText: () => statusText,
	countryMetadata: () => countryMetadata,
	refreshSides: updateSidesUI,
});
menu_controls.bindLanguageSelectChange();
applyLanguage();
updateRestartVisibility();

// Initialize editor tools page if toolbox exists
if (editorToolbox) {
	updateEditorToolPage(1);
}

menu_controls.bindMainSettingsBtnClick();

menu_controls.bindBenchmarkBtnClick();

menu_controls.bindBenchmarkDismissBtnClick();

menu_controls.bindHelpBtnClick();

menu_controls.bindFullscreenBtnClick();
menu_controls.bindHudMenuClick();

menu_controls.bindIngameSettingsBtnClick();

export const closeSettingsBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("close-settings-btn")
);
menu_controls.bindCloseSettingsBtnClick();

menu_controls.bindPlayModeBtnClick();

menu_controls.bindBackToNavBtnClick();

/**
 * DYNAMIC MENU BACKGROUND SYSTEM
 */

export let queuedScenarioAction = null;
export const enterScenarioBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("enter-scenario-btn")
);

menu_controls.bindEnterScenarioBtnClick();

// Wire Scroller Cards
menu_controls.bindScrollerChoiceModernClick();
menu_controls.bindScrollerChoiceUkraine2023Click();
menu_controls.bindFlashpointCards();

const scenarioMenuDependencies = {
	primeAudio,
	setLoadingThematic,
	loadingStatus,
	loadingOverlay,
	mainMenu,
	initAudio,
	// A new scenario starts a new campaign: no DMZs, replays or tension from the last map.
	loadPreset: (...args) => {
		resetWorldNews();
		return performPresetLoad(...args);
	},
	setContext: (context) => {
		currentScenarioContext = context;
	},
};
menu_controls.bindChoiceModernDayClick();

menu_controls.bindCancelConquestChoiceClick();

/**
 * EDITOR LOGIC
 */

menu_controls.bindCloseReleaseModalBtnClick();

country_actions.bindReleaseNationHandler();

map_input.bindMapMousedown();

map_input.bindMapPaintMousemove();

map_input.bindMapMouseup();

editor_tool_controls.bindEditorCreateBtnClick();

menu_controls.bindCancelCreateBtnClick();

inspector_controls.bindConfirmCreateBtnClick();

inspector_controls.bindInspectNameInputInput();

inspector_controls.bindInspectFetchFlagBtnClick();

inspector_controls.bindInspectFlagInputChange();

inspector_controls.bindInspectColorPickerInput();

inspector_controls.bindInspectPaintBtnClick();

inspector_controls.bindInspectPaintCoreBtnClick();

inspector_controls.bindInspectAnnexClickBtnClick();

editor_tool_controls.bindEditorPaintBtnClick();

editor_tool_controls.bindEditorFillBtnClick();

editor_tool_controls.bindEditorUnclaimBtnClick();

editor_tool_controls.bindEditorTerrainBtnClick();

editor_tool_controls.bindEditorPlaceDivisionBtnClick();

menu_controls.bindBrushSizeSliderInput();

inspector_controls.bindAnnexCountryBtnClick();

// Ally controls
inspector_controls.bindAddAllyBtnClick();

inspector_controls.bindClearAlliesBtnClick();

// Alliance flag upload: sets a shared flag for the whole alliance group (used only in Alliance View / Flag View)
inspector_controls.bindAllianceFlagInputChange();

menu_controls.bindSetOverlordBtnClick();

menu_controls.bindSetReleasableBtnClick();

inspector_controls.bindClearOverlordBtnClick();

inspector_controls.bindCloseInspectorBtnClick();

inspector_controls.bindInspectBuffBtnClick();

// City inspector logic

inspector_controls.bindCityNameInputInput();

inspector_controls.bindCityOwnerSelectChange();

inspector_controls.bindCityCapitalCheckboxChange();

inspector_controls.bindCityMoveBtnClick();

inspector_controls.bindCityDeleteBtnClick();

inspector_controls.bindCityCloseBtnClick();

editor_tool_controls.bindEditorExitBtnClick();

editor_tool_controls.bindEditorMapSettingsBtnClick();

menu_controls.bindMapSettingsCancelBtnClick();

menu_controls.bindMapSettingsApplyBtnClick();

/**
 * Editor tools paging: split the crowded toolbox into two pages.
 * Page 1: scenario-level tools; Page 2: country library / ZIP tools.
 */

editor_tool_controls.bindEditorToolPages();

editor_tool_controls.bindEditorTestBtnClick();

editor_file_controls.bindEditorSaveBtnClick();

editor_file_controls.bindEditorLoadBtnClick();

editor_tool_controls.bindEditorSaveCountryBtnClick();

editor_tool_controls.bindEditorLoadCountryBtnClick();

editor_file_controls.bindEditorSaveMultiBtnClick();

/**
 * Save all countries with any territory in the scenario into a ZIP of per‑country JSONs.
 */
editor_file_controls.bindEditorSaveAllZipBtnClick();

/**
 * Load multiple country JSON files from a ZIP and merge them into the current scenario.
 */

// -------- Overlay Tools Implementation --------

reference_controls.bindCustomSatInputChange();

menu_controls.bindClearSatBtnClick();

reference_controls.bindUploadSatBtnClick();
reference_controls.bindUploadRefBtnClick();

reference_controls.bindRefImageInputChange();

reference_controls.bindRefOpacitySliderInput();

export const refAboveCheckbox = /** @type {HTMLInputElement} */ (
	document.getElementById("ref-above-checkbox")
);
reference_controls.bindRefAboveCheckboxChange();

reference_controls.bindRefScaleSliderInput();

reference_controls.bindClearRefBtnClick();

editor_file_controls.bindEditorDownloadMapBtnClick();

// -------- Procedural Nation Generation (For empty presets) --------
export const noNationsModal = document.getElementById("no-nations-modal");

export const randomNationsCountInput = /** @type {HTMLInputElement} */ (
	document.getElementById("random-nations-count")
);
export const confirmRandomGenBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("confirm-random-gen-btn")
);
export const skipRandomGenBtn = /** @type {HTMLButtonElement} */ (
	document.getElementById("skip-random-gen-btn")
);

/**
 * Procedurally populates all land cells on the map with a specified number of random nations.
 * Uses an interleaved BFS expansion to ensure organic, relatively balanced territory sizes.
 */

// -------- Import Country From Scenario (editor / godmode) --------

editor_tool_controls.bindEditorImportCountryBtnClick();

menu_controls.bindImportCountryCancelBtnClick();

editor_file_controls.bindImportScenarioSelectChange();

editor_file_controls.bindImportScenarioFileInputChange();

editor_file_controls.bindImportCountryConfirmBtnClick();

editor_file_controls.bindEditorLoadZipBtnClick();

// City tools buttons
inspector_controls.bindEditorCityNewBtnClick();

inspector_controls.bindEditorCityClearBtnClick();

menu_controls.bindLeaderboardBtnClick();

menu_controls.bindMainMenuBtnClick();

menu_controls.bindCloseLeaderboardBtnClick();

editor_tool_controls.bindCancelSourceChoiceClick();

editor_tool_controls.bindChoiceSourceEarthClick();

editor_tool_controls.bindChoiceSourceBlankClick();

editor_tool_controls.bindCancelBlankSizeBtnClick();

editor_tool_controls.bindConfirmBlankSizeBtnClick();

menu_controls.bindMinimizeSetupBtnClick();

menu_controls.bindMinimizeStatsBtnClick();

menu_controls.bindMinimizeStatusBtnClick();

// Keep simulation running when tab is not focused (background ticking)
simulation_controls.bindDocumentVisibilityChange();

sandbox_controls.bindGodModeBtnClick();

initWarOverview(document, { onPanToCountry: panToCountry });
menu_controls.bindStartBtnClick();
menu_controls.bindQuickRestartBtnClick();

function removeCountryFormations(...args) {
	return lifecycle.removeCountryFormations(...args);
}
