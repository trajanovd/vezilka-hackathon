// A Driver that talks JSON over one WebSocket to a robot agent (docs/FRAMEWORK.md 7.4).
// The server connects TO the robot: the robot listens. Every message from the robot is
// validated; anything malformed or a closed socket kills the driver and rejects every
// pending and later call, which the executor turns into R11.
import { WebSocket } from "ws";
import type { Clock, Driver, Entity, Image, Observation, Pack, Pose, Scalar, Tick } from "../core/types.ts";

const PING_MS = 200;
/** hello and observe have no deadline in 7.4; a robot that never answers must not hang the session. */
const REPLY_MS = 5_000;
const STOP_ACK_MS = 1_000;
const MAX_PAYLOAD = 1_000_000;

type Waiter<T> = { resolve: (v: T) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> };

// ---------------------------------------------------------------- message validation

const bad = (what: string): never => {
  throw new Error("robot sent " + what);
};
const asNum = (v: unknown, what: string): number => (typeof v === "number" && Number.isFinite(v) ? v : bad(what));
const asStr = (v: unknown, what: string, max: number): string =>
  typeof v === "string" && v.length <= max ? v : bad(what);
const asObj = (v: unknown, what: string): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(what);
const asArr = (v: unknown, what: string, max: number): unknown[] =>
  Array.isArray(v) && v.length <= max ? v : bad(what);

function asNames(v: unknown, what: string): string[] {
  return asArr(v, what, 200).map((n) => asStr(n, what, 64));
}

function asSensors(v: unknown): Record<string, Scalar | null> {
  const raw = asObj(v, "sensors that are not an object");
  const keys = Object.keys(raw);
  if (keys.length > 64) bad("too many sensors");
  const out: Record<string, Scalar | null> = {};
  for (const k of keys) {
    const value = raw[k];
    if (value === null || typeof value === "boolean") out[k] = value;
    else if (typeof value === "number") out[k] = Number.isFinite(value) ? value : bad("sensor " + k + " as NaN");
    else if (typeof value === "string") out[k] = asStr(value, "sensor " + k + " too long", 256);
    else bad("sensor " + k + " with a value that is not a scalar");
  }
  return out;
}

function asPose(v: unknown): Pose | null {
  if (v === null || v === undefined) return null;
  const p = asObj(v, "a pose that is not an object");
  return {
    x: asNum(p.x, "a pose without x"),
    y: asNum(p.y, "a pose without y"),
    heading_deg: asNum(p.heading_deg, "a pose without heading_deg"),
  };
}

function asEntities(v: unknown): Entity[] {
  if (v === undefined) return [];
  return asArr(v, "entities that are not an array", 200).map((raw) => {
    const e = asObj(raw, "an entity that is not an object");
    const out: Entity = {
      id: asStr(e.id, "an entity without id", 64),
      kind: asStr(e.kind, "an entity without kind", 32),
      name_mk: asStr(e.name_mk, "an entity without name_mk", 120),
    };
    if (e.x !== undefined) out.x = asNum(e.x, "an entity with a bad x");
    if (e.y !== undefined) out.y = asNum(e.y, "an entity with a bad y");
    if (e.distance_m !== undefined) out.distance_m = asNum(e.distance_m, "an entity with a bad distance_m");
    if (e.bearing_deg !== undefined) out.bearing_deg = asNum(e.bearing_deg, "an entity with a bad bearing_deg");
    if (e.w_m !== undefined) out.w_m = asNum(e.w_m, "an entity with a bad w_m");
    if (e.d_m !== undefined) out.d_m = asNum(e.d_m, "an entity with a bad d_m");
    return out;
  });
}

/** base64 of 200 kB of image data: a camera must not be able to flood the session. */
const MAX_IMAGE_B64 = 273_068;

function asPixels(v: unknown, what: string): number {
  const n = asNum(v, what);
  return Number.isInteger(n) && n > 0 && n <= 4096 ? n : bad(what);
}

function asImage(v: unknown): Image | undefined {
  if (v === null || v === undefined) return undefined;
  const i = asObj(v, "an image that is not an object");
  const mime = i.mime === "image/jpeg" ? "image/jpeg" : i.mime === "image/png" ? "image/png" : bad("an image that is neither jpeg nor png");
  return {
    mime,
    data_b64: asStr(i.data_b64, "an image without data_b64, or over 200 kB", MAX_IMAGE_B64),
    width: asPixels(i.width, "an image without a width in pixels"),
    height: asPixels(i.height, "an image without a height in pixels"),
  };
}

/** t comes from the robot's clock; the session's clock stamps the Observation (decision 1). */
function asObservation(m: Record<string, unknown>, now: number): Observation {
  const obs: Observation = { t: now, sensors: asSensors(m.sensors), pose: asPose(m.pose), entities: asEntities(m.entities) };
  const image = asImage(m.image);
  if (image) obs.image = image;
  return obs;
}

function asAction(v: unknown): { id: number; state: Tick["state"]; error?: string } {
  const a = asObj(v, "telemetry without action");
  const state = a.state;
  if (state !== "running" && state !== "done" && state !== "failed") bad("telemetry with an unknown action.state");
  const out: { id: number; state: Tick["state"]; error?: string } = {
    id: asNum(a.id, "telemetry without action.id"),
    state: state as Tick["state"],
  };
  if (a.error !== undefined) out.error = asStr(a.error, "telemetry with a bad action.error", 500);
  return out;
}

// ---------------------------------------------------------------- the driver

export function createWsDriver(url: string, pack: Pack, clock: Clock): Driver {
  const host = new URL(url).host;
  let ws: WebSocket | null = null;
  let dead: Error | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;

  let hello: Waiter<{ capabilities: string[]; sensors: string[] }> | null = null;
  let connected: Promise<{ capabilities: string[]; sensors: string[] }> | null = null;
  const observers: Waiter<Observation>[] = [];
  let ticker: Waiter<Tick> | null = null;
  let stopper: Waiter<void> | null = null;
  let stopping: Promise<void> | null = null;

  /** At most one buffered sample, and a terminal one is never dropped (decision 2). */
  let slot: Tick | null = null;
  let actionId = 0;
  let active = false; // an action is running, so only its terminal telemetry acks a stop
  let byUs = false; // this side disconnected, so stop() has nothing to confirm
  let lastRobotT = -Infinity;
  let lastObs: Observation | null = null;

  const clear = <T,>(w: Waiter<T> | null): Waiter<T> | null => {
    if (w?.timer !== undefined) clearTimeout(w.timer);
    return w;
  };

  /** The one failure path: a lost or lying robot needs a person, so there is no reconnect. */
  function fail(err: Error): void {
    if (dead) return;
    dead = err;
    if (ping) clearInterval(ping);
    ping = null;
    clear(hello)?.reject(err);
    hello = null;
    for (const w of observers.splice(0)) clear(w)?.reject(err);
    clear(ticker)?.reject(err);
    ticker = null;
    clear(stopper)?.reject(err);
    stopper = null;
    ws?.close();
    ws = null;
  }

  function send(msg: unknown): Promise<void> {
    const socket = ws;
    if (dead || !socket) return Promise.reject(dead ?? new Error("robot driver is not connected"));
    return new Promise((resolve, reject) => {
      socket.send(JSON.stringify(msg), (err) => {
        if (err) {
          fail(err);
          reject(err);
        } else resolve();
      });
    });
  }

  function wait<T,>(set: (w: Waiter<T>) => void, ms: number, what: string): Promise<T> {
    if (dead) return Promise.reject(dead);
    return new Promise<T>((resolve, reject) => {
      const w: Waiter<T> = { resolve, reject };
      w.timer = setTimeout(() => {
        // Stop pinging: the robot's own dead-man is the last thing that can still halt it.
        const err = new Error("robot did not " + what + " within " + ms + " ms");
        fail(err);
        reject(err);
      }, ms);
      set(w);
    });
  }

  function offerTick(tick: Tick): void {
    const w = clear(ticker);
    if (w) {
      ticker = null;
      w.resolve(tick);
      return;
    }
    if (slot && slot.state !== "running") return; // keep the terminal sample
    slot = tick;
  }

  function onMessage(raw: unknown, isBinary: boolean): void {
    if (dead) return;
    try {
      if (isBinary) bad("a binary frame");
      const text = String(raw);
      if (text.length > MAX_PAYLOAD) bad("a message over 1 MB");
      const m = asObj(JSON.parse(text), "a message that is not an object");
      const now = clock.now();
      if (m.op === "hello") {
        const w = clear(hello);
        if (!w) bad("a second hello");
        hello = null;
        w!.resolve({ capabilities: asNames(m.capabilities, "bad capabilities"), sensors: asNames(m.sensors, "bad sensors") });
        return;
      }
      if (m.op === "observation" || m.op === "telemetry") {
        const t = asNum(m.t, "a message without t");
        if (t < lastRobotT) bad("telemetry whose t goes backwards");
        lastRobotT = t;
        const obs = asObservation(m, now);
        lastObs = obs;
        if (m.op === "observation") {
          const w = clear(observers.shift() ?? null);
          if (w) w.resolve(obs);
          if (stopper && !active) {
            const s = clear(stopper);
            stopper = null;
            s!.resolve();
          }
          return;
        }
        const action = asAction(m.action);
        if (action.id !== actionId) return; // telemetry of an older action
        if (action.state !== "running") {
          active = false;
          if (stopper) {
            const s = clear(stopper);
            stopper = null;
            s!.resolve();
          }
        }
        const tick: Tick = { obs, state: action.state };
        if (action.error !== undefined) tick.error = action.error;
        offerTick(tick);
        return;
      }
      bad("an unknown op " + JSON.stringify(m.op));
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  }

  return {
    id: "ws:" + host,

    connect(): Promise<{ capabilities: string[]; sensors: string[] }> {
      if (dead) return Promise.reject(dead);
      if (connected) return connected;
      connected = new Promise((resolve, reject) => {
        const socket = new WebSocket(url, { maxPayload: MAX_PAYLOAD, handshakeTimeout: REPLY_MS });
        ws = socket;
        socket.on("error", (err) => fail(err));
        socket.on("close", () => fail(new Error("the robot closed the connection")));
        socket.on("message", (data, isBinary) => onMessage(data, isBinary));
        // Registered before "open" so a socket that dies during the handshake rejects connect().
        wait<{ capabilities: string[]; sensors: string[] }>((w) => (hello = w), REPLY_MS, "say hello").then(resolve, reject);
        socket.on("open", () => {
          ping = setInterval(() => {
            if (ws === socket && socket.readyState === socket.OPEN) socket.send('{"op":"ping"}');
          }, PING_MS);
          send({ op: "hello", pack: pack.id, v: 1 }).catch(reject);
        });
      });
      return connected;
    },

    observe(withImage: boolean): Promise<Observation> {
      if (dead) return Promise.reject(dead);
      if (!ws) return Promise.reject(new Error("robot driver is not connected"));
      const obs = wait<Observation>((w) => observers.push(w), REPLY_MS, "answer observe");
      // A failed send goes through fail(), which rejects the waiter above.
      send({ op: "observe", image: withImage }).catch(() => {});
      return obs;
    },

    async start(action: string, args: Record<string, Scalar>): Promise<void> {
      actionId += 1;
      active = true;
      slot = null;
      await send({ op: "start", id: actionId, action, args });
    },

    tick(): Promise<Tick> {
      if (dead) return Promise.reject(dead);
      if (slot) {
        const tick = slot;
        slot = null;
        return Promise.resolve(tick);
      }
      if (ticker) return Promise.reject(new Error("tick() is already pending"));
      return new Promise<Tick>((resolve, reject) => {
        ticker = { resolve, reject };
      });
    },

    async stop(): Promise<void> {
      // A lost robot cannot confirm a stop, so this rejects: the executor reads that as R11.
      if (dead) {
        if (byUs) return;
        throw dead;
      }
      const ack = stopping ?? wait<void>((w) => (stopper = w), STOP_ACK_MS, "acknowledge stop");
      stopping = ack;
      ack.then(
        () => (stopping = null),
        () => (stopping = null),
      );
      await send({ op: "stop" });
      // Tick has no "stopped" state, so a pending tick is released as failed (see report).
      const w = clear(ticker);
      if (w) {
        ticker = null;
        w.resolve({ obs: lastObs ?? { t: clock.now(), sensors: {}, pose: null, entities: [] }, state: "failed", error: "stopped" });
      }
      await ack;
    },

    async disconnect(): Promise<void> {
      byUs = true;
      if (ping) clearInterval(ping);
      ping = null;
      const socket = ws;
      ws = null;
      if (!dead) dead = new Error("the robot driver is disconnected");
      clear(hello)?.reject(dead);
      hello = null;
      for (const x of observers.splice(0)) clear(x)?.reject(dead);
      clear(ticker)?.reject(dead);
      ticker = null;
      clear(stopper)?.reject(dead);
      stopper = null;
      socket?.close();
    },
  };
}
