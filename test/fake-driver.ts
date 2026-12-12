import type { Driver, Entity, Image, Observation, Pose, Scalar, Tick } from "../src/core/types.ts";

/** The injected clock, moved by hand. A paused clock is a paused simulation. */
export type Manual = { now(): number; advance(ms: number): void };

export function manualClock(start = 0): Manual {
  let t = start;
  return {
    now: () => t,
    advance(ms: number) {
      t += ms;
    },
  };
}

/** One scripted tick. */
export type Beat = {
  state?: Tick["state"];
  /** move the clock before answering, as a slow action would */
  advance?: number;
  /** stamp the observation this many ms in the past */
  stale?: number;
  pose?: Pose;
  sensors?: Record<string, Scalar | null>;
  /** never resolve until release() */
  hang?: true;
  /** reject */
  fail?: true;
  error?: string;
};

export type Fake = Driver & {
  clock: Manual;
  calls: string[];
  stops: number;
  sensors: Record<string, Scalar | null>;
  pose: Pose | null;
  entities: Entity[];
  image: Image | null;
  /** served in order; when it runs out every tick is "done" */
  beats: Beat[];
  /** calls that never resolve */
  hang: Set<"connect" | "observe" | "start" | "tick" | "stop">;
  /** calls that reject */
  fail: Set<"connect" | "observe" | "start" | "tick" | "stop" | "disconnect">;
  /** ms subtracted from the stamp of every observe() */
  staleBy: number;
  reported: { capabilities: string[]; sensors: string[] };
  /** answers whatever call is hanging */
  release(beat?: Beat): void;
};

export function createFake(init: {
  clock: Manual;
  reported: { capabilities: string[]; sensors: string[] };
  sensors?: Record<string, Scalar | null>;
  pose?: Pose | null;
  entities?: Entity[];
  image?: Image | null;
  beats?: Beat[];
}): Fake {
  let waiting: ((beat: Beat) => void) | null = null;

  const fake: Fake = {
    id: "fake",
    clock: init.clock,
    calls: [],
    stops: 0,
    sensors: init.sensors ?? {},
    pose: init.pose === undefined ? { x: 1, y: 1, heading_deg: 0 } : init.pose,
    entities: init.entities ?? [],
    image: init.image ?? null,
    beats: init.beats ?? [],
    hang: new Set(),
    fail: new Set(),
    staleBy: 0,
    reported: init.reported,

    release(beat: Beat = {}) {
      const resolve = waiting;
      waiting = null;
      if (!resolve) throw new Error("fake driver: nothing is waiting");
      resolve(beat);
    },

    async connect() {
      fake.calls.push("connect");
      if (fake.fail.has("connect")) throw new Error("fake: connect failed");
      if (fake.hang.has("connect")) await stall();
      return fake.reported;
    },

    async observe(withImage: boolean): Promise<Observation> {
      fake.calls.push(`observe${withImage ? ":image" : ""}`);
      if (fake.fail.has("observe")) throw new Error("fake: observe failed");
      if (fake.hang.has("observe")) await stall();
      return snapshot(withImage);
    },

    async start(action: string, args: Record<string, Scalar>): Promise<void> {
      fake.calls.push(`start:${action}:${JSON.stringify(args)}`);
      if (fake.fail.has("start")) throw new Error("fake: start refused");
      if (fake.hang.has("start")) await stall();
    },

    async tick(): Promise<Tick> {
      fake.calls.push("tick");
      if (fake.fail.has("tick")) throw new Error("fake: tick failed");
      let beat = fake.beats.shift() ?? {};
      if (beat.hang === true || fake.hang.has("tick")) beat = { ...(await stall()), ...stripHang(beat) };
      if (beat.fail === true) throw new Error("fake: tick failed");
      if (beat.advance) fake.clock.advance(beat.advance);
      if (beat.pose) fake.pose = beat.pose;
      if (beat.sensors) fake.sensors = { ...fake.sensors, ...beat.sensors };
      const obs = snapshot(false);
      if (beat.stale) obs.t -= beat.stale;
      return { obs, state: beat.state ?? "done", ...(beat.error === undefined ? {} : { error: beat.error }) };
    },

    async stop(): Promise<void> {
      fake.calls.push("stop");
      fake.stops++;
      if (fake.fail.has("stop")) throw new Error("fake: stop failed");
      if (fake.hang.has("stop")) await stall();
    },

    async disconnect(): Promise<void> {
      fake.calls.push("disconnect");
      if (fake.fail.has("disconnect")) throw new Error("fake: disconnect failed");
    },
  };

  function stripHang(beat: Beat): Beat {
    const { hang, ...rest } = beat;
    return rest;
  }

  function stall(): Promise<Beat> {
    return new Promise<Beat>((res) => {
      waiting = res;
    });
  }

  function snapshot(withImage: boolean): Observation {
    return {
      t: fake.clock.now() - fake.staleBy,
      sensors: { ...fake.sensors },
      pose: fake.pose === null ? null : { ...fake.pose },
      entities: fake.entities.map((e) => ({ ...e })),
      ...(withImage && fake.image ? { image: fake.image } : {}),
    };
  }

  return fake;
}
