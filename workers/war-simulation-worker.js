import {
	createSimulationClock,
	LIVE_SIMULATION_CLOCK_OPTIONS,
} from "../src/simulation-clock.js";
import {
	collectFrameTransferables,
	collectHandoffTransferables,
	WASM_PROTOCOL_VERSION,
	WASM_TICKS_PER_SECOND,
	WasmSimulationEngine,
} from "../src/wasm-sim-adapter.ts";

let engine = null;
let clock = null;
let epoch = 0;
let timer = null;
let outstanding = false;
let lastPublishedTick = -1;
let pendingFullSync = false;
let pendingForcePublish = false;
let lastTurnTickMs = 0;
let lastTurnTicks = 0;

const wake = new MessageChannel();
let loop = 0;
wake.port1.onmessage = ({ data }) => {
	if (data === loop) turn();
};

function stopLoop() {
	clearTimeout(timer);
	timer = null;
	loop++;
}

function publish(force = false) {
	if (!engine) return;
	if (outstanding) {
		if (force) pendingForcePublish = true;
		return;
	}
	const shouldForce = force || pendingForcePublish;
	pendingForcePublish = false;
	const currentTick = engine.tick;
	if (!shouldForce && currentTick === lastPublishedTick && !pendingFullSync)
		return;
	const frame = engine.extractFrame(
		pendingFullSync,
		lastTurnTickMs,
		lastTurnTicks,
	);
	pendingFullSync = false;
	lastTurnTickMs = 0;
	lastTurnTicks = 0;
	lastPublishedTick = currentTick;
	outstanding = true;
	self.postMessage(
		{ type: "FRAME", epoch, frame },
		collectFrameTransferables(frame),
	);
}

function schedule() {
	if (timer !== null) {
		clearTimeout(timer);
		timer = null;
	}
	if (!engine || !clock || engine.warOver) return;
	const { paused, pendingTicks, tickMs, accumulatorMs, speed } =
		clock.snapshot();
	if (!paused && pendingTicks > 0) {
		wake.port2.postMessage(loop);
		return;
	}
	const dueMs = paused ? 16 : (tickMs - accumulatorMs) / Math.max(0.05, speed);
	timer = setTimeout(turn, Math.min(16, Math.max(1, dueMs)));
}

function turn() {
	if (!engine || !clock) return;
	try {
		const t0 = performance.now();
		const res = clock.pump(t0);
		if (res.ticks > 0) {
			lastTurnTickMs += performance.now() - t0;
			lastTurnTicks += res.ticks;
		}
		publish(engine.warOver);
		schedule();
	} catch (error) {
		clock?.configure({ paused: true });
		self.postMessage({
			type: "ERROR",
			epoch,
			message: error?.stack || String(error),
		});
	}
}

self.onmessage = async ({ data }) => {
	try {
		if (data.type === "INIT") {
			stopLoop();
			const initEpoch = data.epoch;
			epoch = initEpoch;
			outstanding = false;
			lastPublishedTick = -1;
			pendingFullSync = true;
			pendingForcePublish = false;
			lastTurnTickMs = 0;
			lastTurnTicks = 0;
			if (data.version !== WASM_PROTOCOL_VERSION) {
				throw new Error("WASM simulation protocol mismatch");
			}
			const created = await WasmSimulationEngine.create(data.wasmBytes);
			if (initEpoch !== epoch) return;
			created.init(data.payload);
			engine = created;
			clock = createSimulationClock(
				() => {
					if (!engine || engine.warOver) return false;
					engine.step(1);
					return !engine.warOver;
				},
				{
					...LIVE_SIMULATION_CLOCK_OPTIONS,
					ticksPerSecond: WASM_TICKS_PER_SECOND,
					maxTicksPerTurn: 10,
					maxTurnMs: 12,
					speed: data.speed || 1,
					paused: Boolean(data.paused),
				},
			);
			self.postMessage({ type: "READY", epoch });
			publish(true);
			schedule();
			return;
		}

		if (data.epoch !== epoch || !engine) return;

		if (data.type === "ACK") {
			outstanding = false;
			publish(data.requestSnapshot === true);
		} else if (data.type === "CONTROL") {
			if (data.patch) engine.applyControl(data.patch);
			if (clock) {
				clock.configure({
					speed: data.speed,
					paused: data.paused,
				});
			}
			schedule();
		} else if (data.type === "COMMAND") {
			const cmd = data.command || {};
			if (cmd.type === "APPLY_TREATY") {
				engine.applyTreaty(cmd.treatyType ?? 1, cmd.winnerSide ?? 0);
				pendingFullSync = true;
			} else if (cmd.type === "LAUNCH_BOMB") {
				engine.launchBomb(
					cmd.startLat,
					cmd.startLng,
					cmd.targetLat,
					cmd.targetLng,
					cmd.side,
				);
			} else if (cmd.type === "PAINT_CELLS" && cmd.pairs) {
				engine.paintCells(cmd.pairs);
			} else if (cmd.type === "SPAWN_UNIT" && cmd.unit) {
				engine.spawnUnit(cmd.unit);
			} else if (cmd.type === "LEND_LEASE") {
				engine.lendLease(
					cmd.side ?? 0,
					cmd.manpower ?? 0,
					cmd.equipment ?? 0,
					cmd.fuel ?? 0,
				);
			} else if (cmd.type === "JOIN_WAR") {
				engine.joinWar(
					cmd.countryId ?? 0,
					cmd.side ?? 0,
					cmd.pop ?? 0,
					cmd.manpower ?? 0,
				);
			} else if (cmd.type === "SET_HOSTILE") {
				engine.setHostile(cmd.a ?? 0, cmd.b ?? 0, cmd.hostile !== false);
			} else if (cmd.type === "SET_PERSISTENT_MODE") {
				engine.setPersistentMode(Boolean(cmd.enabled));
			} else if (cmd.type === "SETTLE_SIDES") {
				engine.settleSides(cmd.sideMask ?? 0, cmd.ownerPairs || null);
				pendingFullSync = true;
			} else if (cmd.type === "SET_DE_JURE_REGION") {
				engine.setDeJureRegion(
					cmd.ownerId ?? 0,
					cmd.oldDeJure ?? 0,
					cmd.newDeJure ?? 0,
				);
			} else if (cmd.type === "CLAIM_UPRISING_CELLS") {
				engine.claimUprisingCells(cmd.rebelId ?? 0, cmd.occupierId ?? 0);
				pendingFullSync = true;
			}
			publish(true);
			schedule();
		} else if (data.type === "HANDOFF") {
			stopLoop();
			clock?.configure({ paused: true });
			const handoff = engine.extractHandoff();
			self.postMessage(
				{
					type: "HANDOFF",
					epoch,
					requestId: data.requestId,
					handoff,
				},
				collectHandoffTransferables(handoff),
			);
		}
	} catch (error) {
		self.postMessage({
			type: "ERROR",
			epoch,
			message: error?.stack || String(error),
		});
	}
};
