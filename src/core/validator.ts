import Ajv, { type ValidateFunction } from "ajv";
import planSchema from "../../schemas/plan.schema.json" with { type: "json" };
import { evalCond } from "./cond.ts";
import { grow, insideBy, outsideBy, segmentHitsRect } from "./geometry.ts";
import { msg } from "./messages.mk.ts";
import type {
  Capability,
  LoopAutonomy,
  Cond,
  Ctx,
  DoStep,
  Mode,
  Observation,
  Pack,
  Plan,
  Pose,
  Scalar,
  Step,
  TracePoint,
  Verdict,
  Violation,
} from "./types.ts";

/** Slack on every limit comparison, so ten passes of 0.2 m still count as 2.0 m. */
const EPS = 1e-6;
const MAX_VIOLATIONS = 10;
const MAX_TRACE = 200;

const PLAN_SCHEMA = planSchema as unknown as Record<string, unknown>;
// strictNumbers keeps NaN and Infinity out of every number: a limit of NaN would switch a rule off
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, strict: false, strictNumbers: true });
const checkDoc = ajv.compile({ ...PLAN_SCHEMA, $id: undefined });

// ---------------------------------------------------------------- small helpers

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const own = <T>(rec: Record<string, T> | undefined, key: unknown): T | undefined =>
  typeof key === "string" && isObj(rec) && Object.hasOwn(rec, key) ? rec[key] : undefined;
/** Short decimal form, so a detail reads "0.3" and not "0.30000000000000004". */
const num = (v: number): string => String(Math.round(v * 1000) / 1000);
const norm = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

type Pos = { x: number; y: number };
/** heading null: the position is known and the direction is not (after a goto). */
type AbsPose = { x: number; y: number; heading: number | null } | "unknown";
type State = {
  pose: AbsPose;
  latched: Record<string, Scalar | "unknown">;
  /** true once a step has changed the position: an observation-time distance is stale from then on. */
  moved: boolean;
  /** the heading to draw in the trace when the predicted heading itself is unknown. */
  facing: number | null;
};
type Cost = { actions: number; distance_m: number };

type Walk = {
  pack: Pack;
  mode: Mode;
  obs: Observation | null;
  violations: Violation[];
  trace: TracePoint[];
  skipped: Set<string>;
};

const sum = (a: Cost, b: Cost): Cost => ({ actions: a.actions + b.actions, distance_m: a.distance_m + b.distance_m });
const worse = (a: Cost, b: Cost): Cost => ({
  actions: Math.max(a.actions, b.actions),
  distance_m: Math.max(a.distance_m, b.distance_m),
});

function add(w: Walk, rule: string, path: string, message_mk: string, detail: string): void {
  w.violations.push({ rule, path, message_mk, detail });
}

function numArg(args: Record<string, Scalar>, name: string): number | null {
  const v = own(args as Record<string, Scalar>, name);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function entityAt(obs: Observation | null, id: unknown): Pos | null {
  if (!obs || typeof id !== "string") return null;
  const e = obs.entities.find((x) => isObj(x) && x.id === id);
  if (!e) return null;
  if (typeof e.x === "number" && typeof e.y === "number" && Number.isFinite(e.x) && Number.isFinite(e.y)) {
    return { x: e.x, y: e.y };
  }
  // distance and bearing are relative to the robot at observation time, never to a walked pose
  if (obs.pose && typeof e.distance_m === "number" && typeof e.bearing_deg === "number") {
    const a = ((obs.pose.heading_deg + e.bearing_deg) * Math.PI) / 180;
    const p = { x: obs.pose.x + e.distance_m * Math.cos(a), y: obs.pose.y + e.distance_m * Math.sin(a) };
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
  }
  return null;
}

/** How far the robot would drive to reach the entity, as far as the observation says. */
function reachDistance(obs: Observation | null, id: unknown): number | null {
  if (!obs || typeof id !== "string") return null;
  const e = obs.entities.find((x) => isObj(x) && x.id === id);
  if (e && typeof e.distance_m === "number" && Number.isFinite(e.distance_m)) return e.distance_m;
  const p = entityAt(obs, id);
  return p && obs.pose ? Math.hypot(p.x - obs.pose.x, p.y - obs.pose.y) : null;
}

// ---------------------------------------------------------------- V02-V05, V08

export function checkDo(step: DoStep, path: string, pack: Pack, obs: Observation | null): Violation[] {
  const out: Violation[] = [];
  const push = (rule: string, message_mk: string, detail: string): void => {
    out.push({ rule, path, message_mk, detail });
  };
  const cap = own(pack.capabilities, step.action);
  if (!cap) {
    push("V02", msg("V02", { action: String(step.action) }), `no capability named ${String(step.action)}`);
    return out;
  }
  const args: Record<string, unknown> = isObj(step.args) ? step.args : {};
  const declared = Object.keys(cap.params);
  const missing = declared.filter((k) => !Object.hasOwn(args, k));
  const extra = Object.keys(args).filter((k) => !Object.hasOwn(cap.params, k));
  if (missing.length > 0 || extra.length > 0) {
    const parts = [
      missing.length > 0 ? `missing ${missing.join(", ")}` : "",
      extra.length > 0 ? `unexpected ${extra.join(", ")}` : "",
    ].filter(Boolean);
    push("V03", msg("V03", { title: cap.title_mk, param: [...missing, ...extra].join(", ") }), parts.join("; "));
  }
  for (const name of declared) {
    if (!Object.hasOwn(args, name)) continue;
    const spec = cap.params[name]!;
    const v = args[name];
    const wrongType = (want: string): void =>
      push("V04", msg("V04", { param: name, title: cap.title_mk }), `${name} must be ${want}`);
    switch (spec.type) {
      case "number":
      case "integer": {
        if (typeof v !== "number" || !Number.isFinite(v) || (spec.type === "integer" && !Number.isInteger(v))) {
          wrongType(spec.type === "integer" ? "a whole number" : "a number");
          break;
        }
        if (v < spec.min - EPS || v > spec.max + EPS) {
          push(
            "V05",
            msg("V05", { value: v, unit: spec.unit, title: cap.title_mk, min: spec.min, max: spec.max }),
            `${name}=${num(v)} is outside ${num(spec.min)}..${num(spec.max)}`,
          );
        }
        break;
      }
      case "enum":
        if (typeof v !== "string" || !spec.values.includes(v)) wrongType(`one of ${spec.values.join(", ")}`);
        break;
      case "boolean":
        if (typeof v !== "boolean") wrongType("true or false");
        break;
      case "string": {
        if (typeof v !== "string") {
          wrongType("text");
          break;
        }
        if (v.length > spec.max_length) {
          push(
            "V05",
            msg("V05_text", { title: cap.title_mk, max: spec.max_length }),
            `${name} is ${v.length} characters, the limit is ${spec.max_length}`,
          );
        }
        break;
      }
      case "entity": {
        if (typeof v !== "string") {
          wrongType("an entity id");
          break;
        }
        if (!obs) break; // lint has no observation: V08 is skipped
        const e = obs.entities.find((x) => isObj(x) && x.id === v);
        if (!e || !spec.kinds.includes(e.kind)) {
          push(
            "V08",
            msg("V08", { value: e?.name_mk ?? v }),
            e ? `entity ${v} is a ${e.kind}, expected ${spec.kinds.join(" or ")}` : `no entity ${v} in the observation`,
          );
        }
        break;
      }
    }
  }
  if (cap.motion.kind === "goto") {
    const d = reachDistance(obs, args[cap.motion.target]);
    if (d !== null && d > cap.motion.max_distance_m + EPS) {
      push(
        "V05",
        msg("V05", { value: d, unit: "m", title: cap.title_mk, min: 0, max: cap.motion.max_distance_m }),
        `${String(args[cap.motion.target])} is ${num(d)} m away, the limit is ${num(cap.motion.max_distance_m)} m`,
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------- V06, V07

/** Shared with the pack lint (L04): null when the condition fits the sensor it names. */
export function condFits(pack: Pack, cond: Cond): { rule: "V06" | "V07"; why: string } | null {
  const spec = own(pack.sensors, cond.sensor);
  if (!spec) return { rule: "V06", why: `no sensor named ${String(cond.sensor)}` };
  const ordered = cond.cmp !== "==" && cond.cmp !== "!=";
  let why: string | null = null;
  if (spec.type === "number") {
    if (typeof cond.value !== "number" || !Number.isFinite(cond.value)) why = "the value must be a number";
    else if (cond.value < spec.min - EPS || cond.value > spec.max + EPS) {
      why = `${num(cond.value)} is outside the sensor range ${num(spec.min)}..${num(spec.max)}`;
    }
  } else if (ordered) {
    why = `${cond.cmp} does not fit a ${spec.type} sensor`;
  } else if (spec.type === "boolean") {
    if (typeof cond.value !== "boolean") why = "the value must be true or false";
  } else if (typeof cond.value !== "string" || !spec.values.includes(cond.value)) {
    why = `the value must be one of ${spec.values.join(", ")}`;
  }
  return why ? { rule: "V07", why: `${cond.sensor} ${cond.cmp} ${String(cond.value)}: ${why}` } : null;
}

function checkCond(cond: Cond, path: string, w: Walk): void {
  const bad = condFits(w.pack, cond);
  if (!bad) return;
  if (bad.rule === "V06") add(w, "V06", path, msg("V06", { sensor: String(cond.sensor) }), bad.why);
  else add(w, "V07", path, msg("V07", { sensor_title: own(w.pack.sensors, cond.sensor)!.title_mk }), bad.why);
}

// ---------------------------------------------------------------- abstract state

function initState(pack: Pack, obs: Observation | null): State {
  const latched: Record<string, Scalar | "unknown"> = {};
  for (const [name, spec] of Object.entries(pack.sensors)) {
    if (!spec.latched) continue;
    const v = obs && Object.hasOwn(obs.sensors, name) ? obs.sensors[name] : undefined;
    latched[name] = v === null || v === undefined ? "unknown" : v;
  }
  const p = obs?.pose;
  const pose: AbsPose =
    p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.heading_deg)
      ? { x: p.x, y: p.y, heading: p.heading_deg }
      : "unknown";
  return { pose, latched, moved: false, facing: pose === "unknown" ? null : pose.heading };
}

function samePose(a: AbsPose, b: AbsPose): boolean {
  if (a === "unknown" || b === "unknown") return a === b;
  return a.x === b.x && a.y === b.y && a.heading === b.heading;
}

function joinState(a: State, b: State): State {
  const latched: Record<string, Scalar | "unknown"> = {};
  for (const k of new Set([...Object.keys(a.latched), ...Object.keys(b.latched)])) {
    const va = a.latched[k];
    latched[k] = va !== undefined && va === b.latched[k] ? va : "unknown";
  }
  return {
    pose: samePose(a.pose, b.pose) ? a.pose : "unknown",
    latched,
    moved: a.moved || b.moved,
    facing: a.facing === b.facing ? a.facing : null,
  };
}

/** The branch is only entered when the condition holds, so each arm starts from what it implies. */
function narrow(st: State, cond: Cond, arm: boolean, pack: Pack): State {
  const spec = own(pack.sensors, cond.sensor);
  if (!spec?.latched) return st;
  const fixes = cond.cmp === "==" ? arm : cond.cmp === "!=" ? !arm : null;
  const cur = st.latched[cond.sensor];
  let next: Scalar | "unknown" | undefined;
  if (fixes === true) next = cond.value;
  else if (fixes === false && spec.type === "boolean" && typeof cond.value === "boolean") next = !cond.value;
  else if (cur === undefined || cur === "unknown") next = cur;
  else next = evalCond(cond, { [cond.sensor]: cur }) === arm ? cur : "unknown";
  if (next === undefined) return st;
  return { ...st, latched: { ...st.latched, [cond.sensor]: next } };
}

/** With "until" the loop may stop after any pass, so everything the body touches becomes unknown. */
function degrade(st: State, body: Step[], pack: Pack): State {
  const changed = new Set<string>();
  let moves = false;
  const visit = (steps: Step[]): void => {
    for (const s of steps) {
      if (s.op === "do") {
        const cap = own(pack.capabilities, s.action);
        if (!cap) continue;
        if (cap.motion.kind !== "none") moves = true;
        for (const k of Object.keys(cap.effects ?? {})) changed.add(k);
      } else if (s.op === "if") {
        visit(s.then);
        visit(s.else ?? []);
      } else {
        visit(s.body);
      }
    }
  };
  visit(body);
  if (!moves && changed.size === 0) return st;
  const latched = { ...st.latched };
  for (const k of changed) latched[k] = "unknown";
  return { ...st, pose: moves ? "unknown" : st.pose, latched, moved: st.moved || moves };
}

// ---------------------------------------------------------------- V14, V15, V16, trace

function checkRequires(cap: Capability, path: string, st: State, w: Walk): void {
  for (const req of cap.requires ?? []) {
    const spec = own(w.pack.sensors, req.sensor);
    if (!spec?.latched) continue; // the world can change the rest: the shield checks them (R02)
    const v = st.latched[req.sensor];
    if (v === undefined || v === "unknown") continue;
    if (evalCond({ sensor: req.sensor, cmp: req.cmp, value: req.value }, { [req.sensor]: v }) === false) {
      add(w, "V14", path, req.message_mk, `${req.sensor} is ${String(v)}, ${cap.title_mk} requires ${req.sensor} ${req.cmp} ${String(req.value)}`);
    }
  }
}

function traceAt(w: Walk, path: string, pose: AbsPose, facing: number | null, ok: boolean): void {
  if (w.trace.length >= MAX_TRACE) return;
  const heading = pose === "unknown" ? null : pose.heading ?? facing;
  const at: Pose | "unknown" =
    pose === "unknown" || heading === null ? "unknown" : { x: pose.x, y: pose.y, heading_deg: heading };
  w.trace.push({ path, pose: at, ok });
}

/** Marks the rules that need a pose we no longer have. */
function cannotCheckPath(w: Walk): void {
  if (w.pack.safety.geofence) w.skipped.add("V15");
  if ((w.pack.safety.no_go_zones ?? []).length > 0) w.skipped.add("V16");
}

function checkPath(w: Walk, path: string, start: Pos | null, end: Pos): boolean {
  let bad = false;
  const fence = w.pack.safety.geofence;
  if (fence && outsideBy(fence, end.x, end.y) > EPS) {
    add(w, "V15", path, msg("V15"), `the robot would end at (${num(end.x)}, ${num(end.y)}), outside the geofence`);
    bad = true;
  }
  for (const z of w.pack.safety.no_go_zones ?? []) {
    const gz = grow(z, w.pack.robot.radius_m - EPS);
    const hit =
      start === null || insideBy(gz, start.x, start.y) > 0
        ? insideBy(gz, end.x, end.y) > 0 // already inside: it only has to get out
        : segmentHitsRect(start.x, start.y, end.x, end.y, gz);
    if (hit) {
      add(w, "V16", path, msg("V16", { zone: z.title_mk }), `the path crosses no-go zone ${z.id}: keep the robot's centre out of x ${num(gz.x_min)}..${num(gz.x_max)}, y ${num(gz.y_min)}..${num(gz.y_max)}`);
      bad = true;
    }
  }
  return bad;
}

function move(cap: Capability, step: DoStep, path: string, st: State, w: Walk): { pose: AbsPose; distance_m: number; facing: number | null } {
  const mo = cap.motion;
  if (mo.kind === "none") {
    traceAt(w, path, st.pose, st.facing, true);
    return { pose: st.pose, distance_m: 0, facing: st.facing };
  }
  if (mo.kind === "rotate") {
    const a = numArg(step.args, mo.by);
    const pose: AbsPose =
      st.pose === "unknown" || st.pose.heading === null || a === null
        ? st.pose
        : { x: st.pose.x, y: st.pose.y, heading: norm(st.pose.heading + a) };
    const facing = pose === "unknown" ? st.facing : pose.heading ?? st.facing;
    traceAt(w, path, pose, facing, true);
    return { pose, distance_m: 0, facing };
  }
  if (mo.kind === "translate") {
    const d = numArg(step.args, mo.by) ?? 0;
    if (st.pose === "unknown" || st.pose.heading === null) {
      cannotCheckPath(w);
      traceAt(w, path, "unknown", null, true);
      return { pose: "unknown", distance_m: Math.abs(d), facing: st.facing };
    }
    const signed = mo.direction === "backward" ? -d : d;
    const h = (st.pose.heading * Math.PI) / 180;
    const end = { x: st.pose.x + signed * Math.cos(h), y: st.pose.y + signed * Math.sin(h) };
    const bad = checkPath(w, path, { x: st.pose.x, y: st.pose.y }, end);
    const pose: AbsPose = { x: end.x, y: end.y, heading: st.pose.heading };
    traceAt(w, path, pose, st.pose.heading, !bad);
    return { pose, distance_m: Math.abs(d), facing: st.pose.heading };
  }
  const id = step.args[mo.target];
  const end = entityAt(w.obs, id);
  // an observation-time distance is only the real travel while nothing has moved yet
  const reported = st.moved ? null : reachDistance(w.obs, id);
  if (!end) {
    cannotCheckPath(w);
    traceAt(w, path, "unknown", null, true);
    return { pose: "unknown", distance_m: reported ?? mo.max_distance_m, facing: st.facing };
  }
  const start = st.pose === "unknown" ? null : { x: st.pose.x, y: st.pose.y };
  if (!start) cannotCheckPath(w);
  const bad = checkPath(w, path, start, end);
  // the drive ends facing the entity, but the heading after that is not predictable
  const facing = start ? bearing(start, end) : st.facing;
  traceAt(w, path, { x: end.x, y: end.y, heading: null }, facing, !bad);
  return {
    pose: { x: end.x, y: end.y, heading: null },
    distance_m: start ? Math.hypot(end.x - start.x, end.y - start.y) : reported ?? mo.max_distance_m,
    facing,
  };
}

const bearing = (from: Pos, to: Pos): number => norm((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI);

// ---------------------------------------------------------------- the walk

/**
 * One pass over the plan. st === null is the static pass: it reports V02-V11 and V13 and bounds the
 * cost without unrolling anything. With a state it is the path pass: it unrolls loops and reports
 * V14, V15 and V16.
 */
function walkSteps(steps: Step[], base: string, depth: number, st: State | null, w: Walk): { cost: Cost; st: State | null } {
  const limits = w.pack.autonomy.plan;
  let cost: Cost = { actions: 0, distance_m: 0 };
  let state = st;
  if (depth > limits.max_depth) {
    // deeper levels are not walked at all: the plan is already rejected, and this bounds the work
    if (!st) add(w, "V10", base, msg("V10", { max: limits.max_depth }), `nesting is deeper than ${limits.max_depth} levels`);
    return { cost, st: state };
  }
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const path = `${base}/${i}`;
    if (step.op === "do") {
      const cap = own(w.pack.capabilities, step.action);
      if (!state) {
        w.violations.push(...checkDo(step, path, w.pack, w.obs));
        if (cap && forbids(w.pack, w.mode, step.action)) {
          add(w, "V13", path, msg("V13", { title: cap.title_mk }), `${step.action} is in goal.forbid`);
        }
        cost = sum(cost, { actions: 1, distance_m: cap ? staticDistance(step, cap, w.obs) : 0 });
      } else if (cap) {
        checkRequires(cap, path, state, w);
        const m = move(cap, step, path, state, w);
        const latched = { ...state.latched };
        for (const [k, v] of Object.entries(cap.effects ?? {})) if (Object.hasOwn(latched, k)) latched[k] = v;
        state = { pose: m.pose, latched, moved: state.moved || cap.motion.kind !== "none", facing: m.facing };
        cost = sum(cost, { actions: 1, distance_m: m.distance_m });
      }
    } else if (step.op === "if") {
      if (!state) flatOnly(step, path, w);
      if (!state) checkCond(step.cond, `${path}/cond`, w);
      const a = walkSteps(step.then, `${path}/then`, depth + 1, state && narrow(state, step.cond, true, w.pack), w);
      const b = walkSteps(step.else ?? [], `${path}/else`, depth + 1, state && narrow(state, step.cond, false, w.pack), w);
      cost = sum(cost, worse(a.cost, b.cost));
      state = a.st && b.st ? joinState(a.st, b.st) : state;
    } else {
      if (!state) {
        flatOnly(step, path, w);
        if (step.times > limits.max_repeat) {
          add(w, "V09", path, msg("V09", { max: limits.max_repeat }), `times=${step.times} is above ${limits.max_repeat}`);
        }
        if (step.until) checkCond(step.until, `${path}/until`, w);
        const body = walkSteps(step.body, `${path}/body`, depth + 1, null, w);
        cost = sum(cost, { actions: step.times * body.cost.actions, distance_m: step.times * body.cost.distance_m });
      } else {
        let s: State = state;
        let body: Cost = { actions: 0, distance_m: 0 };
        for (let pass = 0; pass < step.times; pass++) {
          if (step.until && pass > 0) s = degrade(s, step.body, w.pack);
          const r = walkSteps(step.body, `${path}/body`, depth + 1, s, w);
          body = worse(body, r.cost);
          s = r.st ?? s;
        }
        cost = sum(cost, { actions: step.times * body.actions, distance_m: step.times * body.distance_m });
        state = step.until ? degrade(s, step.body, w.pack) : s;
      }
    }
  }
  return { cost, st: state };
}

/** The loop whose limits apply, or null in command mode. */
const loopOf = (pack: Pack, mode: Mode): LoopAutonomy | null => (mode === "command" ? null : pack.autonomy[mode]);

/** vla answers one camera frame with one or two actions: there is nothing to branch on yet. */
function flatOnly(step: Step, path: string, w: Walk): void {
  if (w.mode === "vla") add(w, "V10", path, msg("V10", { max: 1 }), "only do steps are allowed in vla mode");
}

function forbids(pack: Pack, mode: Mode, action: string): boolean {
  const list = loopOf(pack, mode)?.forbid;
  return Array.isArray(list) && list.includes(action);
}

function staticDistance(step: DoStep, cap: Capability, obs: Observation | null): number {
  switch (cap.motion.kind) {
    case "none":
    case "rotate":
      return 0;
    case "translate":
      return Math.abs(numArg(step.args, cap.motion.by) ?? 0);
    case "goto":
      return reachDistance(obs, step.args[cap.motion.target]) ?? cap.motion.max_distance_m;
  }
}

// ---------------------------------------------------------------- V01

/**
 * Shallow copies of the schema branches: "then", "else" and "body" are only checked to be arrays,
 * so an explanation can walk the plan step by step and never meets an anyOf.
 */
const SHALLOW_DEFS: Record<string, unknown> = {
  ...(PLAN_SCHEMA["$defs"] as Record<string, unknown>),
  steps: { type: "array", minItems: 1, maxItems: 20, items: { type: "object" } },
  step: { type: "object" },
};
const shallow = (name: string): ValidateFunction => ajv.compile({ $defs: SHALLOW_DEFS, $ref: `#/$defs/${name}` });
const kindCheck: Record<string, ValidateFunction> = {
  plan: shallow("plan"),
  ask: shallow("ask"),
  refuse: shallow("refuse"),
  done: shallow("done"),
};
const opCheck: Record<string, ValidateFunction> = { do: shallow("do"), if: shallow("if"), repeat: shallow("repeat") };

function firstError(check: ValidateFunction, base: string): string {
  const e = (check.errors ?? [])[0];
  if (!e) return `${base || "the answer"} is invalid`;
  const at = (base + e.instancePath).replace(/^\//, "") || "the answer";
  const p = e.params as { allowedValue?: unknown; additionalProperty?: string } | undefined;
  const extra =
    p?.allowedValue !== undefined ? ` ${JSON.stringify(p.allowedValue)}` : p?.additionalProperty ? ` "${p.additionalProperty}"` : "";
  return `${at} ${e.message ?? "is invalid"}${extra}`;
}

function explainSteps(steps: unknown[], base: string): string | null {
  for (let i = 0; i < steps.length; i++) {
    const path = `${base}/${i}`;
    const step = steps[i];
    if (!isObj(step)) return `${path} must be an object`;
    const check = own(opCheck, step["op"]);
    if (!check) return `${path} op must be do, if or repeat`;
    if (!check(step)) return firstError(check, path);
    for (const key of ["then", "else", "body"]) {
      const sub = step[key];
      if (Array.isArray(sub)) {
        const bad = explainSteps(sub, `${path}/${key}`);
        if (bad) return bad;
      }
    }
  }
  return null;
}

/** One short English sentence for the model, picked from the branch the document itself names. */
function schemaDetail(doc: unknown): string | null {
  if (checkDoc(doc)) return null;
  if (!isObj(doc)) return "the answer must be a JSON object";
  const check = own(kindCheck, doc["kind"]);
  if (!check) return "kind must be plan, ask, refuse or done";
  if (!check(doc)) return firstError(check, "");
  const steps = doc["steps"];
  return (Array.isArray(steps) ? explainSteps(steps, "steps") : null) ?? "the answer does not match the plan schema";
}

// ---------------------------------------------------------------- validate

function actionLimit(ctx: Ctx): number {
  const loop = loopOf(ctx.pack, ctx.mode);
  const plan = ctx.pack.autonomy.plan.max_actions;
  return loop ? Math.min(plan, loop.max_plan_actions, ctx.left.actions) : plan;
}

/** In a loop mode the session's own remaining distance already carries max_plan_distance_m. */
function distanceLimit(ctx: Ctx): number {
  const plan = ctx.pack.autonomy.plan.max_distance_m;
  return loopOf(ctx.pack, ctx.mode) ? Math.min(plan, ctx.left.distance_m) : plan;
}

function finish(w: Walk, worst: Cost): Verdict {
  const seen = new Set<string>();
  const violations: Violation[] = [];
  for (const v of w.violations) {
    const key = `${v.rule} ${v.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    violations.push(v);
  }
  // the cap keeps the first of every broken rule before any repeat, so the retry sees them all
  const firstOfRule: Violation[] = [];
  const repeats: Violation[] = [];
  const rules = new Set<string>();
  for (const v of violations) {
    if (rules.has(v.rule)) repeats.push(v);
    else {
      rules.add(v.rule);
      firstOfRule.push(v);
    }
  }
  return {
    ok: violations.length === 0,
    violations: [...firstOfRule, ...repeats].slice(0, MAX_VIOLATIONS),
    worst,
    trace: w.trace,
    skipped: [...w.skipped].sort(),
  };
}

export function validate(doc: unknown, ctx: Ctx): Verdict {
  const w: Walk = {
    pack: ctx.pack,
    mode: ctx.mode,
    obs: ctx.obs,
    violations: [],
    trace: [],
    skipped: new Set(ctx.obs ? [] : ["V08", "V14", "V15", "V16"]),
  };
  const zero: Cost = { actions: 0, distance_m: 0 };

  const bad = schemaDetail(doc);
  if (bad) {
    add(w, "V01", "", msg("V01"), bad);
    return finish(w, zero);
  }
  const kind = (doc as { kind: string }).kind;
  if (kind === "ask" || kind === "refuse") return finish(w, zero);
  if (kind === "done") {
    if (ctx.mode === "command") add(w, "V13", "", msg("V13_done"), "done is only allowed in goal mode");
    return finish(w, zero);
  }

  const plan = doc as Plan;
  const statik = walkSteps(plan.steps, "steps", 1, null, w);
  if (!(statik.cost.actions <= actionLimit(ctx))) {
    add(w, "V11", "steps", msg("V11", { n: statik.cost.actions, max: actionLimit(ctx) }), `worst case is ${statik.cost.actions} actions, the limit is ${actionLimit(ctx)}`);
  }
  if (w.violations.length > 0) return finish(w, statik.cost);

  // nothing is wrong on paper yet, and the action count is inside the limit, so unrolling is bounded
  const pw: Walk = { ...w, violations: [], trace: [] };
  const walked = walkSteps(plan.steps, "steps", 1, initState(ctx.pack, ctx.obs), pw);
  const limit = distanceLimit(ctx);
  if (!(walked.cost.distance_m <= limit + EPS)) {
    add(pw, "V12", "steps", msg("V12", { n: walked.cost.distance_m, max: limit }), `worst case is ${num(walked.cost.distance_m)} m, the limit is ${num(limit)} m`);
  }
  return finish(pw, walked.cost);
}
