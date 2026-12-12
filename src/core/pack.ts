import Ajv from "ajv";
import { parse as parseYaml } from "yaml";
import type { Capability, Cond, Ctx, LintIssue, Pack, PlanDoc, Scalar, SensorSpec } from "./types.ts";
import { condFits, validate } from "./validator.ts";

/** Tolerance on range comparisons, as in the validator. */
const EPS = 1e-6;
/** Hard ceilings on the plan limits a pack may ask for: the validator unrolls loops on paper. */
const MAX_REPEAT = 20;
const MAX_DEPTH = 6;

export class PackError extends Error {
  issues: LintIssue[];
  constructor(issues: LintIssue[]) {
    super(`pack lint failed: ${issues.map((i) => `${i.rule} ${i.path}: ${i.detail}`).join("; ")}`);
    this.name = "PackError";
    this.issues = issues;
  }
}

type Json = Record<string, unknown>;
const obj = (required: string[], properties: Json, extra: Json = {}): Json => ({ type: "object", required, properties, ...extra });
const num = (extra: Json = {}): Json => ({ type: "number", ...extra });
const pos = (): Json => num({ exclusiveMinimum: 0 });
const int = (): Json => ({ type: "integer", exclusiveMinimum: 0 });
const str = (): Json => ({ type: "string", minLength: 1 });
const list = (items: Json, extra: Json = {}): Json => ({ type: "array", items, ...extra });
const ref = (name: string): Json => ({ $ref: `#/$defs/${name}` });
/** Applies "then" only to the variant whose tag matches, so each union member keeps its own fields. */
const when = (tag: string, is: Json, then: Json): Json => ({ if: { required: [tag], properties: { [tag]: is } }, then });

const NUMBERS = ["max_cycles", "max_plan_actions", "max_actions", "max_time_s", "max_distance_m", "max_model_calls", "max_consecutive_failures"];

/** Structural shape of a pack, so every later check can trust what it reads (L01). */
const PACK_SCHEMA: Json = obj(
  ["pack", "id", "version", "title_mk", "robot", "capabilities", "sensors", "pose", "camera", "safety", "autonomy", "planner", "vocabulary", "examples"],
  {
    pack: { const: 1 },
    id: str(),
    version: str(),
    title_mk: str(),
    robot: obj(["description", "radius_m"], { description: { type: "string" }, radius_m: pos() }),
    capabilities: { type: "object", minProperties: 1, additionalProperties: ref("capability") },
    sensors: { type: "object", additionalProperties: ref("sensor") },
    pose: { type: "boolean" },
    camera: {
      oneOf: [
        { type: "null" },
        obj(["width", "height"], { width: int(), height: int(), hfov_deg: num({ exclusiveMinimum: 0, exclusiveMaximum: 180 }), height_m: pos(), ahead_m: num(), tilt_deg: num({ minimum: -80, maximum: 80 }) }),
      ],
    },
    safety: obj(["geofence", "stop_when", "max_sensor_age_ms"], {
      geofence: { oneOf: [{ type: "null" }, ref("rect")] },
      no_go_zones: list({ allOf: [ref("rect"), obj(["id", "title_mk"], { id: str(), title_mk: str() })] }),
      stop_when: list(ref("stop")),
      max_sensor_age_ms: pos(),
    }),
    autonomy: obj(["plan", "command", "goal", "vla"], {
      plan: obj(["max_actions", "max_repeat", "max_depth", "max_distance_m"], {
        max_actions: num(),
        max_repeat: num(),
        max_depth: num(),
        max_distance_m: num(),
      }),
      command: obj(["confirm"], { confirm: ref("actions"), preview: { type: "boolean" } }),
      goal: ref("loop"),
      vla: ref("loop"),
    }),
    planner: obj(["notes"], { notes: list({ type: "string" }), vla_notes: list({ type: "string" }) }),
    vocabulary: list(obj(["mk", "means"], { mk: list(str(), { minItems: 1 }), means: str() })),
    examples: list(obj(["text", "answer"], { text: str(), answer: { type: "object" }, note: { type: "string" } })),
    sim: obj(["body", "bindings"], {
      body: obj(["length_m", "width_m", "height_m", "color", "gripper"], {
        length_m: pos(),
        width_m: pos(),
        height_m: pos(),
        color: { type: "string" },
        gripper: { type: "boolean" },
        speed_mps: pos(),
        turn_dps: pos(),
        gripper_max_m: pos(),
      }),
      bindings: { type: "object", additionalProperties: { enum: ["attach", "detach", "wait", "say", "inspect", "spray", "look"] } },
    }),
  },
  {
    $defs: {
      rect: obj(["x_min", "x_max", "y_min", "y_max"], { x_min: num(), x_max: num(), y_min: num(), y_max: num() }),
      actions: { oneOf: [{ const: "*" }, list({ type: "string" })] },
      cond: obj(["sensor", "cmp", "value"], {
        sensor: str(),
        cmp: { enum: ["<", "<=", ">", ">=", "==", "!="] },
        value: { type: ["number", "boolean", "string"] },
      }),
      stop: obj(["id", "when", "during", "fatal", "message_mk"], {
        id: str(),
        when: ref("cond"),
        during: ref("actions"),
        fatal: { type: "boolean" },
        message_mk: str(),
      }),
      // goal and vla are the same loop with different numbers
      loop: obj(["enabled", "send_image", "confirm", "forbid", ...NUMBERS], {
        enabled: { type: "boolean" },
        send_image: { type: "boolean" },
        confirm: ref("actions"),
        forbid: list({ type: "string" }),
        max_plan_distance_m: pos(),
        stand_m: pos(),
        ...Object.fromEntries(NUMBERS.map((k) => [k, num()])),
      }),
      param: obj(["type"], { type: { enum: ["number", "integer", "enum", "boolean", "string", "entity"] } }, {
        allOf: [
          when("type", { enum: ["number", "integer"] }, obj(["unit", "min", "max"], { unit: { type: "string" }, min: num(), max: num() })),
          when("type", { const: "enum" }, obj(["values"], { values: list(str(), { minItems: 1 }) })),
          when("type", { const: "string" }, obj(["max_length"], { max_length: int() })),
          when("type", { const: "entity" }, obj(["kinds"], { kinds: list(str(), { minItems: 1 }) })),
        ],
      }),
      motion: obj(["kind"], { kind: { enum: ["none", "translate", "rotate", "goto"] } }, {
        allOf: [
          when("kind", { const: "translate" }, obj(["by", "direction"], { by: str(), direction: { enum: ["forward", "backward"] } })),
          when("kind", { const: "rotate" }, obj(["by"], { by: str() })),
          when("kind", { const: "goto" }, obj(["target", "max_distance_m"], { target: str(), max_distance_m: pos() })),
        ],
      }),
      sensor: obj(["title_mk", "description", "type"], {
        title_mk: str(),
        description: { type: "string" },
        latched: { type: "boolean" },
        type: { enum: ["number", "boolean", "enum"] },
      }, {
        allOf: [
          when("type", { const: "number" }, obj(["unit", "min", "max"], { unit: { type: "string" }, min: num(), max: num() })),
          when("type", { const: "enum" }, obj(["values"], { values: list(str(), { minItems: 1 }) })),
        ],
      }),
      capability: obj(["title_mk", "description", "block_mk", "params", "motion", "timeout_s"], {
        title_mk: str(),
        description: str(),
        block_mk: str(),
        params: { type: "object", additionalProperties: ref("param") },
        motion: ref("motion"),
        timeout_s: pos(),
        requires: list({ allOf: [ref("cond"), obj(["message_mk"], { message_mk: str() })] }),
        effects: { type: "object", additionalProperties: { type: ["number", "boolean", "string"] } },
      }),
    },
  },
);

// strictNumbers keeps YAML .nan and .inf out of every number: a limit of NaN switches a rule off
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, strict: false, strictNumbers: true });
const checkShape = ajv.compile(PACK_SCHEMA);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const show = (v: number): string => String(Math.round(v * 1000) / 1000);

export function parsePack(yamlText: string): Pack {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (e) {
    throw new PackError([{ rule: "L01", path: "", detail: `not valid YAML: ${(e as Error).message}` }]);
  }
  const issues = lintPack(raw);
  if (issues.length > 0) throw new PackError(issues);
  return raw as Pack;
}

export function lintPack(raw: unknown): LintIssue[] {
  const shape = shapeIssues(raw);
  if (shape.length > 0) return shape; // nothing below can read a pack of the wrong shape
  const pack = raw as Pack;
  const out: LintIssue[] = [];
  checkRanges(pack, out);
  checkMotions(pack, out);
  checkSensorRefs(pack, out);
  checkActionRefs(pack, out);
  checkLimits(pack, out);
  checkExamples(pack, out);
  return out;
}

export function lintDriver(pack: Pack, reported: { capabilities: string[]; sensors: string[] }): LintIssue[] {
  const caps = Array.isArray(reported?.capabilities) ? reported.capabilities : null;
  const sensors = Array.isArray(reported?.sensors) ? reported.sensors : null;
  if (!caps || !sensors) return [{ rule: "L08", path: "", detail: "the driver did not report its capabilities and sensors" }];
  const out: LintIssue[] = [];
  for (const name of Object.keys(pack.capabilities)) {
    if (!caps.includes(name)) out.push({ rule: "L08", path: `capabilities/${name}`, detail: `the driver does not have capability ${name}` });
  }
  for (const name of Object.keys(pack.sensors)) {
    if (!sensors.includes(name)) out.push({ rule: "L08", path: `sensors/${name}`, detail: `the driver does not report sensor ${name}` });
  }
  return out;
}

// ---------------------------------------------------------------- L01

function shapeIssues(raw: unknown): LintIssue[] {
  if (!isObj(raw)) return [{ rule: "L01", path: "", detail: "a pack must be a YAML mapping" }];
  if (checkShape(raw)) return [];
  const seen = new Set<string>();
  const out: LintIssue[] = [];
  for (const e of checkShape.errors ?? []) {
    if (e.keyword === "if" || e.keyword === "anyOf" || e.keyword === "oneOf" || e.keyword === "allOf") continue;
    const path = e.instancePath.slice(1);
    const detail = `${e.message ?? "is invalid"}`;
    const key = `${path} ${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ rule: "L01", path, detail });
  }
  return out.length > 0 ? out : [{ rule: "L01", path: "", detail: "the pack does not match the pack schema" }];
}

// ---------------------------------------------------------------- L02

function checkRanges(pack: Pack, out: LintIssue[]): void {
  for (const [name, cap] of Object.entries(pack.capabilities)) {
    for (const [pname, spec] of Object.entries(cap.params)) {
      if ((spec.type === "number" || spec.type === "integer") && spec.min >= spec.max) {
        out.push({ rule: "L02", path: `capabilities/${name}/params/${pname}`, detail: `min ${show(spec.min)} is not below max ${show(spec.max)}` });
      }
    }
  }
  for (const [name, spec] of Object.entries(pack.sensors)) {
    if (spec.type === "number" && spec.min >= spec.max) {
      out.push({ rule: "L02", path: `sensors/${name}`, detail: `min ${show(spec.min)} is not below max ${show(spec.max)}` });
    }
  }
  const fence = pack.safety.geofence;
  if (fence && (fence.x_min >= fence.x_max || fence.y_min >= fence.y_max)) {
    out.push({ rule: "L02", path: "safety/geofence", detail: "the geofence has no area: min is not below max" });
  }
  for (const [i, z] of (pack.safety.no_go_zones ?? []).entries()) {
    if (z.x_min >= z.x_max || z.y_min >= z.y_max) {
      out.push({ rule: "L02", path: `safety/no_go_zones/${i}`, detail: "the zone has no area: min is not below max" });
    }
  }
  const plan = pack.autonomy.plan;
  for (const [key, v] of Object.entries(plan)) {
    if (!(typeof v === "number") || v <= 0) out.push({ rule: "L02", path: `autonomy/plan/${key}`, detail: `${key} must be above 0` });
  }
  if (plan.max_repeat > MAX_REPEAT) {
    out.push({ rule: "L02", path: "autonomy/plan/max_repeat", detail: `max_repeat ${show(plan.max_repeat)} is above ${MAX_REPEAT}` });
  }
  const vla = pack.autonomy.vla;
  if (vla.enabled && pack.camera === null) {
    out.push({ rule: "L02", path: "autonomy/vla/enabled", detail: "vla needs a camera, and the pack has none" });
  }
  if (vla.enabled && !vla.send_image) {
    out.push({ rule: "L02", path: "autonomy/vla/send_image", detail: "vla sees nothing but the camera frame, so send_image must be true" });
  }
  if (plan.max_depth > MAX_DEPTH) {
    out.push({ rule: "L02", path: "autonomy/plan/max_depth", detail: `max_depth ${show(plan.max_depth)} is above ${MAX_DEPTH}` });
  }
}

// ---------------------------------------------------------------- L03

function checkMotions(pack: Pack, out: LintIssue[]): void {
  for (const [name, cap] of Object.entries(pack.capabilities)) {
    const path = `capabilities/${name}/motion`;
    const mo = cap.motion;
    if (mo.kind === "translate" || mo.kind === "rotate") {
      const spec = param(cap, mo.by);
      if (!spec) out.push({ rule: "L03", path, detail: `by names ${mo.by}, which is not a param of ${name}` });
      else if (spec.type !== "number" && spec.type !== "integer") {
        out.push({ rule: "L03", path, detail: `by names ${mo.by}, which is a ${spec.type} param, not a number` });
      }
    }
    if (mo.kind === "goto") {
      const spec = param(cap, mo.target);
      if (!spec) out.push({ rule: "L03", path, detail: `target names ${mo.target}, which is not a param of ${name}` });
      else if (spec.type !== "entity") {
        out.push({ rule: "L03", path, detail: `target names ${mo.target}, which is a ${spec.type} param, not an entity` });
      }
    }
  }
}

const param = (cap: Capability, name: string) => (Object.hasOwn(cap.params, name) ? cap.params[name] : undefined);

// ---------------------------------------------------------------- L04

function checkSensorRefs(pack: Pack, out: LintIssue[]): void {
  for (const [name, cap] of Object.entries(pack.capabilities)) {
    for (const [i, req] of (cap.requires ?? []).entries()) {
      const bad = condFits(pack, req);
      if (bad) out.push({ rule: "L04", path: `capabilities/${name}/requires/${i}`, detail: bad.why });
    }
    for (const [sname, value] of Object.entries(cap.effects ?? {})) {
      const spec = Object.hasOwn(pack.sensors, sname) ? pack.sensors[sname] : undefined;
      const path = `capabilities/${name}/effects/${sname}`;
      if (!spec) {
        out.push({ rule: "L04", path, detail: `no sensor named ${sname}` });
        continue;
      }
      if (!spec.latched) out.push({ rule: "L04", path, detail: `${sname} is not latched, so an action cannot set it` });
      const why = valueFits(spec, value);
      if (why) out.push({ rule: "L04", path, detail: why });
    }
  }
  const ids = new Set<string>();
  for (const [i, rule] of pack.safety.stop_when.entries()) {
    const path = `safety/stop_when/${i}`;
    if (ids.has(rule.id)) out.push({ rule: "L04", path, detail: `duplicate stop_when id ${rule.id}` });
    ids.add(rule.id);
    const bad = condFits(pack, rule.when);
    if (bad) {
      out.push({ rule: "L04", path, detail: bad.why });
      continue;
    }
    const spec = pack.sensors[rule.when.sensor]!;
    if (spec.type === "number" && typeof rule.when.value === "number" && !reachable(spec, rule.when)) {
      out.push({ rule: "L04", path, detail: `${rule.when.sensor} ${rule.when.cmp} ${show(rule.when.value)} can never happen inside ${show(spec.min)}..${show(spec.max)}` });
    }
  }
}

function valueFits(spec: SensorSpec, value: Scalar): string | null {
  if (spec.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "the value must be a number";
    if (value < spec.min - EPS || value > spec.max + EPS) return `${show(value)} is outside ${show(spec.min)}..${show(spec.max)}`;
    return null;
  }
  if (spec.type === "boolean") return typeof value === "boolean" ? null : "the value must be true or false";
  return typeof value === "string" && spec.values.includes(value) ? null : `the value must be one of ${spec.values.join(", ")}`;
}

/** A stop rule nobody can ever trigger is a mistake in the pack, not a safe default. */
function reachable(spec: { min: number; max: number }, cond: Cond): boolean {
  const v = cond.value as number;
  switch (cond.cmp) {
    case "<":
      return v > spec.min + EPS;
    case "<=":
      return v >= spec.min - EPS;
    case ">":
      return v < spec.max - EPS;
    case ">=":
      return v <= spec.max + EPS;
    case "==":
      return v >= spec.min - EPS && v <= spec.max + EPS;
    case "!=":
      return !(Math.abs(spec.max - spec.min) < EPS && Math.abs(v - spec.min) < EPS);
  }
}

// ---------------------------------------------------------------- L05

function checkActionRefs(pack: Pack, out: LintIssue[]): void {
  const known = (name: string): boolean => Object.hasOwn(pack.capabilities, name);
  const list = (names: string[] | "*", path: string): void => {
    if (names === "*") return;
    for (const [i, name] of names.entries()) {
      if (!known(name)) out.push({ rule: "L05", path: `${path}/${i}`, detail: `no capability named ${name}` });
    }
  };
  for (const [i, rule] of pack.safety.stop_when.entries()) list(rule.during, `safety/stop_when/${i}/during`);
  list(pack.autonomy.command.confirm, "autonomy/command/confirm");
  for (const loop of ["goal", "vla"] as const) {
    list(pack.autonomy[loop].confirm, `autonomy/${loop}/confirm`);
    list(pack.autonomy[loop].forbid, `autonomy/${loop}/forbid`);
  }
  for (const name of Object.keys(pack.sim?.bindings ?? {})) {
    if (!known(name)) out.push({ rule: "L05", path: `sim/bindings/${name}`, detail: `no capability named ${name}` });
  }
}

// ---------------------------------------------------------------- L06

function checkLimits(pack: Pack, out: LintIssue[]): void {
  const { plan } = pack.autonomy;
  for (const loop of ["goal", "vla"] as const) {
    const actions = pack.autonomy[loop].max_plan_actions;
    if (actions > plan.max_actions) {
      out.push({ rule: "L06", path: `autonomy/${loop}/max_plan_actions`, detail: `${show(actions)} is above plan.max_actions ${show(plan.max_actions)}` });
    }
  }
}

// ---------------------------------------------------------------- L07

function checkExamples(pack: Pack, out: LintIssue[]): void {
  for (const [i, ex] of pack.examples.entries()) {
    const answer = ex.answer as PlanDoc | undefined;
    const kind = isObj(answer) ? answer["kind"] : undefined;
    const ctx: Ctx = {
      pack,
      mode: kind === "done" ? "goal" : "command",
      obs: null, // lint has no observation: V08, V14, V15 and V16 are skipped
      left: { actions: pack.autonomy.plan.max_actions, distance_m: pack.autonomy.plan.max_distance_m },
    };
    const verdict = validate(answer, ctx);
    for (const v of verdict.violations) {
      out.push({ rule: "L07", path: `examples/${i}`, detail: `${v.rule} at ${v.path || "the answer"}: ${v.detail}` });
    }
  }
}
