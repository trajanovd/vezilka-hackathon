// The headless kinematic simulator: plain data and functions, no rendering, no node, no DOM.
// Fixed 50 ms step, deterministic: the same inputs give a bit-identical state.
import type { Entity, Head, Observation, Pack, Pose, Scalar } from "../core/types.ts";
import type { FieldConditions, Obstacle, World, WorldEntity } from "./world.ts";
import type { Setup } from "./sim-driver.ts";

export const STEP_MS = 50;
/** How far ahead of the front edge the gripper can take an object, and how far off the centre line. */
export const REACH_M = 0.2;
export const REACH_SIDE_M = 0.06;
/** Where a carried object sits, and where a released one lands: this far ahead of the front edge. */
export const DROP_AHEAD_M = 0.1;
/** Speed ramps up and down over this long, so a stop distance is not zero. */
const RAMP_S = 0.15;
const BATTERY_PER_M = 0.5;

export const KNOWN_SENSORS = ["distance_front_m", "holding", "object_in_reach", "bumper", "battery_pct", "trap_in_reach", "moths", "row_due", "tank_l", "wind_mps"];
/** A trap is read from its own spot in front of the row, at most this far off it. */
const TRAP_M = 0.6;

export type SimPhase =
  | {
      kind: "translate";
      ox: number;
      oy: number;
      heading_deg: number;
      dir: 1 | -1;
      total_m: number;
      vmax: number;
      dur_ms: number;
      el_ms: number;
      applied_m: number;
      lost_m: number;
    }
  | { kind: "rotate"; o_deg: number; dir: 1 | -1; total_deg: number; vmax: number; dur_ms: number; el_ms: number }
  | { kind: "hold"; dur_ms: number; el_ms: number; effect: { op: "attach" | "inspect"; entity: string } | { op: "detach" } | { op: "look"; to: Head } | null }
  | { kind: "fail"; error: string };

/** The running action. name, binding, target and progress (0..1) are for drawing; phases are the motion. */
export type SimAction = {
  name: string;
  binding: "attach" | "detach" | "wait" | "say" | "inspect" | "spray" | "look" | null;
  target: string | null;
  progress: number;
  phases: SimPhase[];
  i: number;
};

export type SimState = {
  t: number;
  pose: Pose;
  /** entity id; its x,y follow the gripper */
  held: string | null;
  entities: WorldEntity[];
  obstacles: Obstacle[];
  battery_pct: number;
  bumper: boolean;
  action: SimAction | null;
  /** Where the camera points. It turns by itself and comes back to the front when the robot drives. */
  head: Head;
  field: FieldState | null;
};

/** One line of the treatment register: what was measured and done, for one row. */
export type Treatment = { row: string; moths: number; litres: number; trees: number; of: number; closed: boolean; from_t: number; to_t: number };
export type FieldState = {
  conditions: FieldConditions;
  tank_l: number;
  /** The last trap read, -1 before the first, and every count so far by row. */
  moths: number;
  counts: Record<string, number>;
  /** By row: which trees got spray. */
  wet: Record<string, boolean[]>;
  register: Treatment[];
};

// ---------------------------------------------------------------- geometry

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** To (-180, 180]. */
export function wrapDeg(deg: number): number {
  const w = ((deg + 180) % 360 + 360) % 360 - 180;
  return w === -180 ? 180 : w;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** The point in the box's own frame, where the box is the axis-aligned rectangle w x d. */
function toBox(b: Obstacle, x: number, y: number): { u: number; v: number } {
  const c = Math.cos(rad(b.heading_deg));
  const s = Math.sin(rad(b.heading_deg));
  const px = x - b.x;
  const py = y - b.y;
  return { u: px * c + py * s, v: -px * s + py * c };
}

export function circleHitsBox(cx: number, cy: number, r: number, b: Obstacle): boolean {
  const { u, v } = toBox(b, cx, cy);
  const du = u - clamp(u, -b.w / 2, b.w / 2);
  const dv = v - clamp(v, -b.d / 2, b.d / 2);
  return du * du + dv * dv < r * r - 1e-12;
}

/** Distance along the unit ray to the box, or Infinity. 0 when the ray starts inside it. */
function rayToBox(ox: number, oy: number, dx: number, dy: number, b: Obstacle): number {
  const c = Math.cos(rad(b.heading_deg));
  const s = Math.sin(rad(b.heading_deg));
  const o = toBox(b, ox, oy);
  const d = { u: dx * c + dy * s, v: -dx * s + dy * c };
  let t0 = 0;
  let t1 = Infinity;
  for (const [po, pd, half] of [
    [o.u, d.u, b.w / 2],
    [o.v, d.v, b.d / 2],
  ] as const) {
    if (Math.abs(pd) < 1e-12) {
      if (Math.abs(po) > half) return Infinity;
      continue;
    }
    const ta = (-half - po) / pd;
    const tb = (half - po) / pd;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
    if (t0 > t1) return Infinity;
  }
  return t0;
}

/** The world's outer edges are walls: distance along the unit ray to the one it leaves through. */
function rayToEdges(ox: number, oy: number, dx: number, dy: number, size: { x: number; y: number }): number {
  let t = Infinity;
  if (dx > 1e-12) t = Math.min(t, (size.x - ox) / dx);
  if (dx < -1e-12) t = Math.min(t, -ox / dx);
  if (dy > 1e-12) t = Math.min(t, (size.y - oy) / dy);
  if (dy < -1e-12) t = Math.min(t, -oy / dy);
  return t;
}

// ---------------------------------------------------------------- the robot's numbers

const radius = (pack: Pack): number => pack.robot.radius_m;
const speed = (pack: Pack): number => pack.sim?.body.speed_mps ?? 0.26;
const turnRate = (pack: Pack): number => pack.sim?.body.turn_dps ?? 90;
const gripperMax = (pack: Pack): number => pack.sim?.body.gripper_max_m ?? 0.08;
const entityRadius = (e: WorldEntity): number => (e.kind === "object" ? (e.size_m ?? 0) / 2 : 0);

function heading(state: SimState): { c: number; s: number } {
  return { c: Math.cos(rad(state.pose.heading_deg)), s: Math.sin(rad(state.pose.heading_deg)) };
}

/** The centre of the robot's front edge: where the gripper's base is and where the sensor ray starts. */
export function frontEdge(state: SimState, pack: Pack): { x: number; y: number } {
  const { c, s } = heading(state);
  const r = radius(pack);
  return { x: state.pose.x + c * r, y: state.pose.y + s * r };
}

// ---------------------------------------------------------------- speed ramp

function profileDuration(total: number, vmax: number): number {
  if (total <= 0) return 0;
  const a = vmax / RAMP_S;
  const ramp = (vmax * RAMP_S) / 2;
  if (total >= 2 * ramp) return (2 * RAMP_S + (total - 2 * ramp) / vmax) * 1000;
  return 2 * Math.sqrt(total / a) * 1000;
}

/** Distance covered by time t. Exactly total at the end, so a move lands on its commanded value. */
function profileAt(total: number, vmax: number, tSec: number, durMs: number): number {
  if (total <= 0) return 0;
  const T = durMs / 1000;
  if (tSec >= T) return total;
  const a = vmax / RAMP_S;
  const ramp = (vmax * RAMP_S) / 2;
  if (total >= 2 * ramp) {
    if (tSec < RAMP_S) return 0.5 * a * tSec * tSec;
    if (tSec <= T - RAMP_S) return ramp + vmax * (tSec - RAMP_S);
    return total - 0.5 * a * (T - tSec) ** 2;
  }
  if (tSec <= T / 2) return 0.5 * a * tSec * tSec;
  return total - 0.5 * a * (T - tSec) ** 2;
}

// ---------------------------------------------------------------- state

const restHead = (pack: Pack): Head => ({ pan_deg: 0, tilt_deg: pack.camera?.tilt_deg ?? 0 });

export function createState(world: World, pack: Pack, setup?: Setup): SimState {
  const state: SimState = {
    t: 0,
    pose: { ...world.start },
    held: null,
    entities: world.entities.map((e) => ({ ...e })),
    obstacles: world.obstacles.map((o) => ({ ...o })),
    battery_pct: 100,
    bumper: false,
    action: null,
    head: restHead(pack),
    field: world.field
      ? {
          conditions: { ...world.field }, tank_l: world.field.tank_l, moths: -1, counts: {}, register: [],
          wet: Object.fromEntries(world.obstacles.filter((o) => o.trees).map((o) => [o.id, new Array<boolean>(o.trees!).fill(false)])),
        }
      : null,
  };
  if (setup?.pose) state.pose = { ...setup.pose };
  for (const [id, to] of Object.entries(setup?.entities ?? {})) {
    const e = state.entities.find((x) => x.id === id);
    if (!e) throw new Error(`setup: the world has no entity "${id}"`);
    e.x = to.x;
    e.y = to.y;
  }
  for (const [id, to] of Object.entries(setup?.obstacles ?? {})) {
    const o = state.obstacles.find((x) => x.id === id);
    if (!o) throw new Error(`setup: the world has no obstacle "${id}"`);
    o.x = to.x;
    o.y = to.y;
    if (to.heading_deg !== undefined) o.heading_deg = to.heading_deg;
  }
  if (setup?.holding !== undefined) {
    const e = state.entities.find((x) => x.id === setup.holding);
    if (!e || e.kind !== "object") throw new Error(`setup: "${setup.holding}" is not an object in this world`);
    state.held = e.id;
    syncHeld(state, pack);
  }
  return state;
}

export const snapshot = (state: SimState): SimState => structuredClone(state);

/** Writes a snapshot back into the live state object, so references held for drawing stay valid. */
export function restore(target: SimState, snap: SimState): void {
  Object.assign(target, structuredClone(snap));
}

function syncHeld(state: SimState, pack: Pack): void {
  if (state.held === null) return;
  const e = state.entities.find((x) => x.id === state.held);
  if (!e) return;
  const f = frontEdge(state, pack);
  const { c, s } = heading(state);
  e.x = f.x + c * DROP_AHEAD_M;
  e.y = f.y + s * DROP_AHEAD_M;
}

// ---------------------------------------------------------------- collisions and pushing

function spotFree(state: SimState, world: World, x: number, y: number, r: number, ignore: string): boolean {
  if (x - r < 0 || y - r < 0 || x + r > world.size_m.x || y + r > world.size_m.y) return false;
  for (const o of state.obstacles) if (circleHitsBox(x, y, r, o)) return false;
  for (const e of state.entities) {
    if (e.kind !== "object" || e.id === ignore || e.id === state.held) continue;
    const er = entityRadius(e);
    if (Math.hypot(e.x - x, e.y - y) < r + er - 1e-12) return false;
  }
  return true;
}

/**
 * Commits the robot to (nx, ny) when nothing is in the way, pushing one pushable object out of the
 * way by exactly the overlap. False means the robot stays where it is.
 * ponytail: one pushed object at a time, no chains.
 */
function moveRobotTo(state: SimState, world: World, pack: Pack, nx: number, ny: number): boolean {
  const r = radius(pack);
  if (nx - r < 0 || ny - r < 0 || nx + r > world.size_m.x || ny + r > world.size_m.y) return false;
  for (const o of state.obstacles) if (circleHitsBox(nx, ny, r, o)) return false;
  let push: { e: WorldEntity; x: number; y: number } | null = null;
  for (const e of state.entities) {
    if (e.kind !== "object" || e.id === state.held) continue;
    const er = entityRadius(e);
    const dx = e.x - nx;
    const dy = e.y - ny;
    const dist = Math.hypot(dx, dy);
    const overlap = r + er - dist;
    if (overlap <= 0) continue;
    if (!e.pushable || push) return false;
    const { c, s } = heading(state);
    const ux = dist > 1e-9 ? dx / dist : c;
    const uy = dist > 1e-9 ? dy / dist : s;
    const tx = e.x + ux * overlap;
    const ty = e.y + uy * overlap;
    if (!spotFree(state, world, tx, ty, er, e.id)) return false;
    push = { e, x: tx, y: ty };
  }
  state.pose.x = nx;
  state.pose.y = ny;
  if (push) {
    push.e.x = push.x;
    push.e.y = push.y;
  }
  return true;
}

/** The nearest grippable object the gripper could close on, or null. */
export function inReachId(state: SimState, pack: Pack): string | null {
  const f = frontEdge(state, pack);
  const { c, s } = heading(state);
  const max = gripperMax(pack);
  let best: { id: string; fwd: number } | null = null;
  for (const e of state.entities) {
    if (e.kind !== "object" || !e.grippable || e.id === state.held) continue;
    if ((e.size_m ?? Infinity) > max) continue;
    const dx = e.x - f.x;
    const dy = e.y - f.y;
    const fwd = dx * c + dy * s;
    const side = Math.abs(-dx * s + dy * c);
    if (fwd < 0 || fwd > REACH_M || side > REACH_SIDE_M) continue;
    if (!best || fwd < best.fwd) best = { id: e.id, fwd };
  }
  return best === null ? null : best.id;
}

/** Puts the held object down in front, or at the nearest free spot within 0.15 m, or in front anyway. */
function detachHeld(state: SimState, world: World, pack: Pack): void {
  const id = state.held;
  if (id === null) return;
  state.held = null;
  const e = state.entities.find((x) => x.id === id);
  if (!e) return;
  const f = frontEdge(state, pack);
  const { c, s } = heading(state);
  const nx = f.x + c * DROP_AHEAD_M;
  const ny = f.y + s * DROP_AHEAD_M;
  const er = entityRadius(e);
  e.x = nx;
  e.y = ny;
  // The nominal spot is R + 0.10 out, so only the fallback ring can land under the robot itself.
  const clear = (x: number, y: number): boolean =>
    spotFree(state, world, x, y, er, e.id) && Math.hypot(state.pose.x - x, state.pose.y - y) >= radius(pack) + er;
  if (spotFree(state, world, nx, ny, er, e.id)) return;
  // ponytail: samples 16 spots instead of solving for the nearest free one; good enough at 50 ms steps.
  for (const away of [0.075, 0.15]) {
    for (let a = 0; a < 360; a += 45) {
      const tx = nx + Math.cos(rad(a)) * away;
      const ty = ny + Math.sin(rad(a)) * away;
      if (clear(tx, ty)) {
        e.x = tx;
        e.y = ty;
        return;
      }
    }
  }
}

// ---------------------------------------------------------------- the field: traps, rows and the nozzles

/** The trap whose reading spot the robot stands on: near enough for its camera to count what hangs in it. */
export const trapInReach = (state: SimState): WorldEntity | null =>
  state.entities.find((e) => e.trap && Math.hypot(e.x - state.pose.x, e.y - state.pose.y) <= TRAP_M) ?? null;

/** Rows over the threshold and not finished yet that the nozzles reach from here. The others stay shut: that is the whole point. */
export function dueRows(state: SimState): Obstacle[] {
  const f = state.field;
  if (!f) return [];
  return state.obstacles.filter((o) => {
    if (!o.trees || (f.counts[o.id] ?? 0) < f.conditions.threshold || f.register.some((r) => r.row === o.id && r.closed)) return false;
    const { u, v } = toBox(o, state.pose.x, state.pose.y);
    return Math.abs(u) <= f.conditions.reach_m && Math.abs(v) <= o.d / 2 + f.conditions.reach_m;
  });
}

/** One step of driving with the nozzles open: wets the trees beside the robot and writes the register. */
function sprayStep(state: SimState, metres: number): void {
  const f = state.field;
  if (!f) return;
  for (const row of dueRows(state)) {
    const { v } = toBox(row, state.pose.x, state.pose.y), gap = row.d / row.trees!;
    const wet = f.wet[row.id]!;
    let line = f.register.find((r) => r.row === row.id);
    if (Math.abs(v) > row.d / 2) { // before the first tree and after the last the nozzles are shut
      if (line && wet.every(Boolean)) line.closed = true; // done: no alley sprays it a second time
      continue;
    }
    wet.forEach((_, i) => { if (Math.abs(v - ((i + 0.5) * gap - row.d / 2)) <= gap * 0.6) wet[i] = true; });
    const litres = Math.min(f.tank_l, metres * f.conditions.l_per_m);
    f.tank_l -= litres;
    if (!line) f.register.push((line = { row: row.id, moths: f.counts[row.id]!, litres: 0, trees: 0, of: wet.length, closed: false, from_t: state.t, to_t: state.t }));
    line.litres += litres;
    line.trees = wet.filter(Boolean).length;
    line.to_t = state.t;
  }
}

// ---------------------------------------------------------------- sensors and observation

const CORRIDOR_RAYS = 17; // every 2.75 cm for a 0.22 m radius: thinner than any table leg that matters

/**
 * How far the robot can drive straight on before any part of its body touches a wall or an obstacle.
 * One ray from the middle would miss the desk corner in line with the robot's side.
 * Entities are below the beam.
 */
export function rayFront(state: SimState, world: World, pack: Pack): number {
  const { c, s } = heading(state);
  const r = radius(pack);
  const half = r - 1e-6; // sliding along a wall is not driving into it
  let t = Infinity;
  for (let i = 0; i < CORRIDOR_RAYS; i++) {
    const side = -half + (2 * half * i) / (CORRIDOR_RAYS - 1);
    const ahead = Math.sqrt(r * r - side * side);
    const x = state.pose.x + c * ahead - s * side;
    const y = state.pose.y + s * ahead + c * side;
    t = Math.min(t, rayToEdges(x, y, c, s, world.size_m));
    for (const o of state.obstacles) t = Math.min(t, rayToBox(x, y, c, s, o));
  }
  return Math.max(0, t);
}

export function sensorValues(state: SimState, world: World, pack: Pack): Record<string, Scalar | null> {
  const out: Record<string, Scalar | null> = {};
  for (const [name, spec] of Object.entries(pack.sensors)) {
    if (name === "distance_front_m") {
      // Below the sensor's min it reads min, not null: a null would be the fatal R09 instead of
      // the ordinary obstacle stop (FRAMEWORK.md 7.2).
      const raw = rayFront(state, world, pack);
      out[name] = spec.type === "number" ? clamp(raw, spec.min, spec.max) : raw;
    } else if (name === "holding") {
      out[name] = state.held !== null;
    } else if (name === "object_in_reach") {
      out[name] = inReachId(state, pack) !== null;
    } else if (name === "bumper") {
      out[name] = state.bumper;
    } else if (name === "battery_pct") {
      out[name] = spec.type === "number" ? clamp(state.battery_pct, spec.min, spec.max) : state.battery_pct;
    } else if (name === "trap_in_reach") {
      out[name] = trapInReach(state) !== null;
    } else if (name === "moths") {
      out[name] = state.field?.moths ?? null;
    } else if (name === "row_due") {
      out[name] = dueRows(state).length > 0;
    } else if (name === "tank_l") {
      out[name] = state.field?.tank_l ?? null;
    } else if (name === "wind_mps") {
      out[name] = state.field?.conditions.wind_mps ?? null;
    } else {
      out[name] = null; // a sensor the simulator does not know
    }
  }
  return out;
}

/** What the robot knows about a trap's row. The count stays unknown until it was read. */
function trapNote(state: SimState, e: WorldEntity): string {
  const f = state.field!, row = e.trap!.row, n = f.counts[row];
  if (n === undefined) return "not read yet";
  const wet = f.wet[row] ?? [], done = wet.filter(Boolean).length;
  return n < f.conditions.threshold ? `${n} moths: below the threshold, do not spray ${row}` : `${n} moths: ${row} must be sprayed, ${done} of ${wet.length} trees done`;
}

export function observation(state: SimState, world: World, pack: Pack): Observation {
  const located = (e: { id: string; name_mk: string; x: number; y: number }, kind: string): Entity => {
    const dx = e.x - state.pose.x;
    const dy = e.y - state.pose.y;
    return {
      id: e.id,
      kind,
      name_mk: e.name_mk,
      x: e.x,
      y: e.y,
      distance_m: Math.hypot(dx, dy),
      bearing_deg: wrapDeg((Math.atan2(dy, dx) * 180) / Math.PI - state.pose.heading_deg),
    };
  };
  const entities: Entity[] = [
    ...state.entities.map((e) => ({ ...located(e, e.kind), ...(e.trap ? { note: trapNote(state, e) } : {}) })),
    // What an all-round lidar maps. Without it the model plans straight through the furniture.
    ...state.obstacles.map((o) => {
      const c = Math.abs(Math.cos((o.heading_deg * Math.PI) / 180));
      const s = Math.abs(Math.sin((o.heading_deg * Math.PI) / 180));
      return { ...located(o, "obstacle"), w_m: o.w * c + o.d * s, d_m: o.w * s + o.d * c };
    }),
  ];
  return {
    t: state.t,
    sensors: sensorValues(state, world, pack),
    pose: pack.pose ? { ...state.pose } : null,
    entities,
    ...(pack.camera ? { head: { ...state.head } } : {}),
  };
}

// ---------------------------------------------------------------- actions

function translatePhase(total_m: number, dir: 1 | -1, vmax: number): SimPhase {
  return {
    kind: "translate",
    ox: 0,
    oy: 0,
    heading_deg: 0,
    dir,
    total_m,
    vmax,
    dur_ms: profileDuration(total_m, vmax),
    el_ms: 0,
    applied_m: 0,
    lost_m: 0,
  };
}

function rotatePhase(total_deg: number, dir: 1 | -1, vmax: number): SimPhase {
  return { kind: "rotate", o_deg: 0, dir, total_deg, vmax, dur_ms: profileDuration(total_deg, vmax), el_ms: 0 };
}

function beginPhase(ph: SimPhase, state: SimState): void {
  if (ph.kind === "translate") {
    ph.ox = state.pose.x;
    ph.oy = state.pose.y;
    ph.heading_deg = state.pose.heading_deg;
  } else if (ph.kind === "rotate") {
    ph.o_deg = state.pose.heading_deg;
  }
}

/** Sets the running action. Throws when the pack or the arguments do not describe one. */
export function startAction(
  state: SimState,
  world: World,
  pack: Pack,
  name: string,
  args: Record<string, Scalar>,
): void {
  const cap = pack.capabilities[name];
  if (!cap) throw new Error(`sim: pack "${pack.id}" has no capability "${name}"`);
  const sim = pack.sim;
  if (!sim) throw new Error(`sim: pack "${pack.id}" has no sim block`);
  const numArg = (key: string): number => {
    const v = args[key];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(`sim: "${name}" needs a number in "${key}", got ${JSON.stringify(v) ?? "nothing"}`);
    }
    return v;
  };
  const act = (
    phases: SimPhase[],
    extra: { binding?: SimAction["binding"]; target?: string | null } = {},
  ): void => {
    state.action = {
      name,
      binding: extra.binding ?? null,
      target: extra.target ?? null,
      progress: 0,
      phases,
      i: 0,
    };
    const first = phases[0];
    if (first) beginPhase(first, state);
  };
  const motion = cap.motion;

  if (motion.kind === "translate") {
    const by = numArg(motion.by);
    const sign: 1 | -1 = by < 0 ? -1 : 1;
    const dir: 1 | -1 = motion.direction === "forward" ? sign : ((-sign as 1 | -1));
    act([translatePhase(Math.abs(by), dir, speed(pack))]);
    return;
  }
  if (motion.kind === "rotate") {
    const by = numArg(motion.by);
    act([rotatePhase(Math.abs(by), by < 0 ? -1 : 1, turnRate(pack))]);
    return;
  }
  if (motion.kind === "goto") {
    const target = args[motion.target];
    if (typeof target !== "string") {
      throw new Error(`sim: "${name}" needs an entity id in "${motion.target}"`);
    }
    const e = state.entities.find((x) => x.id === target);
    if (!e) {
      act([{ kind: "fail", error: `the target "${target}" is not in the world` }], { target });
      return;
    }
    const dx = e.x - state.pose.x;
    const dy = e.y - state.pose.y;
    const dist = Math.hypot(dx, dy);
    const bearing = wrapDeg((Math.atan2(dy, dx) * 180) / Math.PI - state.pose.heading_deg);
    // An object: stop with it 0.10 m in front of the gripper's base. A zone: carrying something, stop
    // where the release will land it on the zone's centre; empty-handed, stop inside the radius.
    const stand =
      e.kind === "zone"
        ? state.held !== null
          ? radius(pack) + DROP_AHEAD_M
          : (e.radius_m ?? 0) / 2
        : radius(pack) + DROP_AHEAD_M;
    const travel = Math.max(0, dist - stand);
    const spraying = sim.bindings[name] === "spray"; // the nozzles are open on the way there, and it drives slower
    act([rotatePhase(Math.abs(bearing), bearing < 0 ? -1 : 1, turnRate(pack)), translatePhase(travel, 1, speed(pack) * (spraying ? 0.7 : 1))], {
      target, ...(spraying ? { binding: "spray" } : {}),
    });
    return;
  }

  const binding = sim.bindings[name];
  if (!binding) throw new Error(`sim: "${name}" has motion none and no sim binding`);
  if (binding === "attach") {
    if (state.held !== null) {
      act([{ kind: "fail", error: "the gripper already holds an object" }], { binding });
      return;
    }
    const id = inReachId(state, pack);
    if (id === null) {
      act([{ kind: "fail", error: "no grippable object is in reach" }], { binding });
      return;
    }
    act([{ kind: "hold", dur_ms: 1000, el_ms: 0, effect: { op: "attach", entity: id } }], { binding, target: id });
    return;
  }
  if (binding === "detach") {
    act([{ kind: "hold", dur_ms: 1000, el_ms: 0, effect: { op: "detach" } }], { binding, target: state.held });
    return;
  }
  if (binding === "inspect") {
    const trap = trapInReach(state);
    if (!trap) return act([{ kind: "fail", error: "no trap is in reach" }], { binding });
    // It hangs on the first tree of its row, so the camera turns there before it counts.
    const row = state.obstacles.find((o) => o.id === trap.trap!.row)!;
    const bearing = wrapDeg((Math.atan2(row.y - row.d / 2 - state.pose.y, row.x - state.pose.x) * 180) / Math.PI - state.pose.heading_deg);
    act([rotatePhase(Math.abs(bearing), bearing < 0 ? -1 : 1, turnRate(pack)), { kind: "hold", dur_ms: 2000, el_ms: 0, effect: { op: "inspect", entity: trap.id } }], { binding, target: trap.id });
    return;
  }
  if (binding === "wait") {
    const key = Object.entries(cap.params).find(([, p]) => p.type === "number" || p.type === "integer")?.[0];
    if (key === undefined) throw new Error(`sim: "${name}" is bound to wait but has no numeric parameter`);
    act([{ kind: "hold", dur_ms: numArg(key) * 1000, el_ms: 0, effect: null }], { binding });
    return;
  }
  if (binding === "look") {
    act([{ kind: "hold", dur_ms: 700, el_ms: 0, effect: { op: "look", to: { pan_deg: numArg("pan_deg"), tilt_deg: numArg("tilt_deg") } } }], { binding });
    return;
  }
  act([{ kind: "hold", dur_ms: 1000, el_ms: 0, effect: null }], { binding });
}

function progressOf(act: SimAction): number {
  let total = 0;
  let done = 0;
  act.phases.forEach((ph, i) => {
    const dur = ph.kind === "fail" ? 0 : ph.dur_ms;
    total += dur;
    if (i < act.i) done += dur;
    else if (i === act.i && ph.kind !== "fail") done += Math.min(ph.el_ms, ph.dur_ms);
  });
  return total <= 0 ? (act.i >= act.phases.length ? 1 : 0) : clamp(done / total, 0, 1);
}

function advance(
  ph: SimPhase,
  state: SimState,
  world: World,
  pack: Pack,
): { finished: boolean; error?: string } {
  if (ph.kind === "fail") return { finished: true, error: ph.error };
  ph.el_ms += STEP_MS;
  const t = Math.min(ph.el_ms, ph.dur_ms) / 1000;

  if (ph.kind === "translate" || ph.kind === "rotate") state.head = restHead(pack);
  if (ph.kind === "translate") {
    const s = profileAt(ph.total_m, ph.vmax, t, ph.dur_ms);
    const want = s - ph.lost_m;
    const stepM = want - ph.applied_m;
    if (stepM > 0) {
      const c = Math.cos(rad(ph.heading_deg)) * ph.dir;
      const sn = Math.sin(rad(ph.heading_deg)) * ph.dir;
      if (moveRobotTo(state, world, pack, ph.ox + c * want, ph.oy + sn * want)) {
        ph.applied_m = want;
        // "Until it moves away": a move that already lost ground is still scraping along the
        // obstacle, so only a move that has never been blocked clears the bumper.
        if (ph.lost_m === 0) state.bumper = false;
        state.battery_pct = Math.max(0, state.battery_pct - BATTERY_PER_M * stepM);
        if (state.action?.binding === "spray") sprayStep(state, stepM);
      } else {
        ph.lost_m = s - ph.applied_m;
        state.bumper = true;
      }
    }
    if (ph.el_ms < ph.dur_ms) return { finished: false };
    return ph.lost_m > 1e-9
      ? { finished: true, error: "blocked: the robot could not cover the commanded distance" }
      : { finished: true };
  }

  if (ph.kind === "rotate") {
    state.pose.heading_deg = wrapDeg(ph.o_deg + ph.dir * profileAt(ph.total_deg, ph.vmax, t, ph.dur_ms));
    return { finished: ph.el_ms >= ph.dur_ms };
  }

  if (ph.el_ms < ph.dur_ms) return { finished: false };
  const effect = ph.effect;
  if (effect?.op === "attach") {
    const e = state.entities.find((x) => x.id === effect.entity);
    if (!e) return { finished: true, error: `"${effect.entity}" is gone` };
    state.held = e.id;
    syncHeld(state, pack);
  } else if (effect?.op === "inspect") {
    const trap = state.entities.find((x) => x.id === effect.entity)?.trap;
    if (trap && state.field) state.field.counts[trap.row] = state.field.moths = trap.moths;
  } else if (effect?.op === "look") {
    state.head = { ...effect.to };
  } else if (effect?.op === "detach") {
    detachHeld(state, world, pack);
  }
  return { finished: true };
}

/** One 50 ms step of simulated time. */
export function step(
  state: SimState,
  world: World,
  pack: Pack,
): { state: "running" | "done" | "failed"; error?: string } {
  state.t += STEP_MS;
  const act = state.action;
  if (!act) return { state: "done" };
  const ph = act.phases[act.i];
  if (!ph) {
    state.action = null;
    return { state: "done" };
  }
  const r = advance(ph, state, world, pack);
  syncHeld(state, pack);
  act.progress = progressOf(act);
  if (!r.finished) return { state: "running" };
  if (r.error !== undefined) {
    state.action = null;
    return { state: "failed", error: r.error };
  }
  act.i += 1;
  const next = act.phases[act.i];
  if (!next) {
    act.progress = 1;
    state.action = null;
    return { state: "done" };
  }
  beginPhase(next, state);
  return { state: "running" };
}

/** Editing the scene: moves an obstacle, an entity or "robot". False means the move was refused. */
export function moveBody(
  state: SimState,
  world: World,
  pack: Pack,
  id: string,
  to: { x: number; y: number; heading_deg?: number },
): boolean {
  if (id === "robot") {
    const r = radius(pack);
    if (to.x - r < 0 || to.y - r < 0 || to.x + r > world.size_m.x || to.y + r > world.size_m.y) return false;
    for (const o of state.obstacles) if (circleHitsBox(to.x, to.y, r, o)) return false;
    for (const e of state.entities) {
      if (e.kind !== "object" || e.id === state.held) continue;
      if (Math.hypot(e.x - to.x, e.y - to.y) < r + entityRadius(e) - 1e-12) return false;
    }
    state.pose.x = to.x;
    state.pose.y = to.y;
    if (to.heading_deg !== undefined) state.pose.heading_deg = wrapDeg(to.heading_deg);
    syncHeld(state, pack);
    return true;
  }

  const obstacle = state.obstacles.find((o) => o.id === id);
  if (obstacle) {
    if (obstacle.fixed) return false;
    const moved: Obstacle = { ...obstacle, x: to.x, y: to.y, heading_deg: to.heading_deg ?? obstacle.heading_deg };
    const c = Math.cos(rad(moved.heading_deg));
    const s = Math.sin(rad(moved.heading_deg));
    for (const [sx, sy] of [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const) {
      const cx = moved.x + ((sx * moved.w) / 2) * c - ((sy * moved.d) / 2) * s;
      const cy = moved.y + ((sx * moved.w) / 2) * s + ((sy * moved.d) / 2) * c;
      if (cx < 0 || cy < 0 || cx > world.size_m.x || cy > world.size_m.y) return false;
    }
    if (circleHitsBox(state.pose.x, state.pose.y, radius(pack), moved)) return false;
    Object.assign(obstacle, moved);
    return true;
  }

  const entity = state.entities.find((e) => e.id === id);
  if (!entity || entity.fixed || entity.id === state.held) return false;
  const er = entityRadius(entity);
  if (to.x - er < 0 || to.y - er < 0 || to.x + er > world.size_m.x || to.y + er > world.size_m.y) return false;
  if (entity.kind === "object") {
    for (const o of state.obstacles) if (circleHitsBox(to.x, to.y, er, o)) return false;
    if (Math.hypot(state.pose.x - to.x, state.pose.y - to.y) < radius(pack) + er - 1e-12) return false;
  }
  entity.x = to.x;
  entity.y = to.y;
  return true;
}
