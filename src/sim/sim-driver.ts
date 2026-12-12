// The Driver the framework runs against the headless simulator, plus the handles the 3D view needs.
// Pure: no node, no DOM, no rendering (renderImage is injected).
import type { Clock, Driver, Image, Pack, Pose, Scalar, Tick } from "../core/types.ts";
import type { World } from "./world.ts";
import type { SimState } from "./sim.ts";
import { KNOWN_SENSORS, createState, moveBody, observation, restore, snapshot, startAction, step } from "./sim.ts";

/** Overrides the world's start for a mission or a benchmark case. */
export type Setup = {
  pose?: Pose;
  holding?: string;
  entities?: Record<string, { x: number; y: number }>;
  obstacles?: Record<string, { x: number; y: number; heading_deg?: number }>;
};

export type SimOptions = {
  /** tick() awaits this before each step, so the browser's clock releases steps and a pause holds them. */
  gate?: () => Promise<void>;
  renderImage?: (state: SimState) => Promise<Image>;
  setup?: Setup;
};

export type SimDriver = Driver & {
  clock: Clock;
  /** live; read it, do not write it */
  readonly state: SimState;
  /** an obstacle, an entity or "robot", any time, also during a run; false if refused */
  move(id: string, to: { x: number; y: number; heading_deg?: number }): boolean;
  setBattery(pct: number): void;
  /** back to the start, or to another setup */
  reset(setup?: Setup): void;
  snapshot(): SimState;
  restore(snap: SimState): void;
};

function deferred(): { promise: Promise<void>; release: () => void } {
  let release = (): void => {};
  const promise = new Promise<void>((resolve) => {
    release = (): void => resolve();
  });
  return { promise, release };
}

export function createSimDriver(world: World, pack: Pack, options: SimOptions = {}): SimDriver {
  if (!pack.sim) throw new Error(`sim: pack "${pack.id}" has no sim block, so the simulator cannot run it`);
  if (!world.packs.includes(pack.id)) {
    throw new Error(`sim: world "${world.id}" does not list pack "${pack.id}"`);
  }
  const state = createState(world, pack, options.setup);
  // Released by stop(), so a tick waiting on the gate does not hang. A new one per action.
  let halt = deferred();
  /** stop() cut an action short: the next tick says so instead of claiming the step finished. */
  let cutOff = false;

  const driver: SimDriver = {
    id: "sim",

    async connect() {
      const capabilities = Object.entries(pack.capabilities)
        .filter(([id, cap]) => cap.motion.kind !== "none" || pack.sim?.bindings[id] !== undefined)
        .map(([id]) => id);
      const sensors = Object.keys(pack.sensors).filter((name) => KNOWN_SENSORS.includes(name));
      return { capabilities, sensors };
    },

    async observe(withImage: boolean) {
      const obs = observation(state, world, pack);
      if (withImage && options.renderImage) obs.image = await options.renderImage(state);
      return obs;
    },

    async start(action: string, args: Record<string, Scalar>) {
      halt = deferred();
      cutOff = false;
      startAction(state, world, pack, action, args);
    },

    async tick(): Promise<Tick> {
      if (options.gate) await Promise.race([options.gate(), halt.promise]);
      if (!state.action) {
        const obs = observation(state, world, pack);
        return cutOff ? { obs, state: "failed", error: "stopped" } : { obs, state: "done" };
      }
      const r = step(state, world, pack);
      const obs = observation(state, world, pack);
      return r.error === undefined ? { obs, state: r.state } : { obs, state: r.state, error: r.error };
    },

    async stop() {
      if (state.action) cutOff = true;
      state.action = null;
      halt.release();
    },

    async disconnect() {
      await driver.stop();
    },

    clock: { now: () => state.t } satisfies Clock,

    get state() {
      return state;
    },

    move(id, to) {
      return moveBody(state, world, pack, id, to);
    },

    setBattery(pct) {
      state.battery_pct = Math.min(Math.max(pct, 0), 100);
    },

    reset(setup) {
      restore(state, createState(world, pack, setup ?? options.setup));
      halt.release();
      halt = deferred();
      cutOff = false;
    },

    snapshot() {
      return snapshot(state);
    },

    restore(snap) {
      restore(state, snap);
    },
  };
  return driver;
}
