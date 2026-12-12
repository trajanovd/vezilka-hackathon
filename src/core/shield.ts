import { evalCond } from "./cond.ts";
import { grow, insideRect, insideBy, outsideBy, segmentHitsRect } from "./geometry.ts";
import { msg } from "./messages.mk.ts";
import { checkDo } from "./validator.ts";
import type { Capability, Cond, DoStep, NoGoZone, Observation, Pack, Pose, Tick } from "./types.ts";

/** What the shield may do: stop. Nothing else. */
export type Stop = { rule: string; stop_id: string | null; fatal: boolean; message_mk: string };

/** Amounts used so far and the limits in force. max_time_ms is null in command mode (R07 is goal only). */
export type BudgetState = {
  actions: number;
  max_actions: number;
  distance_m: number;
  max_distance_m: number;
  time_ms: number;
  max_time_ms: number | null;
};

export type PreStepArgs = {
  pack: Pack;
  step: DoStep;
  path: string;
  obs: Observation;
  /** clock.now() when the observation was asked for */
  now: number;
  estop: boolean;
  budget: BudgetState;
};

export type TickArgs = {
  pack: Pack;
  step: DoStep;
  obs: Observation;
  now: number;
  estop: boolean;
  /** clock.now() when the step started */
  startedAt: number;
  /** pose at step start; the baseline R04 and R12 compare against */
  startPose: Pose | null;
  budget: BudgetState;
  state: Tick["state"];
};

/** Distance is allowed to overshoot its limit by this much before R08. */
const DISTANCE_TOLERANCE_M = 0.02;
/** A pose must be worse than at step start by more than this to trip R04 or R12. */
const WORSE_BY = 1e-6;

/** A pose with a NaN in it is no pose: every comparison on it would quietly pass. */
const finite = (p: Pose): boolean =>
  Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.heading_deg);

const stop = (rule: string, message_mk: string, fatal: boolean, stop_id: string | null = null): Stop => ({
  rule,
  stop_id,
  fatal,
  message_mk,
});

const R01 = (): Stop => stop("R01", msg("R01"), true);
const R09 = (): Stop => stop("R09", msg("R09"), true);
const R11 = (): Stop => stop("R11", msg("R11"), true);
const R12 = (zone: NoGoZone): Stop => stop("R12", msg("R12", { zone: zone.title_mk }), false);

function activeRules(pack: Pack, action: string) {
  return pack.safety.stop_when.filter((r) => r.during === "*" || r.during.includes(action));
}

/** Every reading the shield needs for this action. A missing one is R09, never "fine". */
function neededConds(pack: Pack, action: string, cap: Capability | undefined): Cond[] {
  return [...activeRules(pack, action).map((r) => r.when), ...(cap?.requires ?? [])];
}

function timeDistanceStop(b: BudgetState): Stop | null {
  if (b.max_time_ms !== null && !(b.time_ms < b.max_time_ms)) return stop("R07", msg("R07"), false);
  if (!(b.distance_m <= b.max_distance_m + DISTANCE_TOLERANCE_M)) return stop("R08", msg("R08"), false);
  return null;
}

function budgetStop(b: BudgetState): Stop | null {
  if (!(b.actions < b.max_actions)) return stop("R06", msg("R06"), false);
  return timeDistanceStop(b);
}

function fresh(pack: Pack, now: number, t: number): boolean {
  // written as a negation so NaN or a missing stamp is stale, not fresh
  return now - t <= pack.safety.max_sensor_age_ms;
}

/** End point of a translate, along the heading. */
function translateEnd(cap: Capability, step: DoStep, pose: Pose): { x: number; y: number } | null {
  if (cap.motion.kind !== "translate") return null;
  const by = step.args[cap.motion.by];
  if (typeof by !== "number" || !Number.isFinite(by)) return null;
  const d = cap.motion.direction === "backward" ? -by : by;
  const rad = (pose.heading_deg * Math.PI) / 180;
  return { x: pose.x + d * Math.cos(rad), y: pose.y + d * Math.sin(rad) };
}

/**
 * Before a do step. First failure wins, in the order of section 6.2.
 * rotate and none never trip R04 or R12, so a robot stopped past a line can turn and drive back.
 */
export function preStep(a: PreStepArgs): Stop | null {
  const { pack, step, obs } = a;
  if (a.estop) return R01();
  const over = budgetStop(a.budget);
  if (over) return over;
  if (!fresh(pack, a.now, obs.t)) return R09();

  const cap = pack.capabilities[step.action];
  for (const cond of neededConds(pack, step.action, cap)) {
    if (evalCond(cond, obs.sensors) === null) return R09();
  }

  const violations = checkDo(step, a.path, pack, obs);
  const first = violations[0];
  if (first) return stop("R02", first.message_mk, false);
  if (!cap) return stop("R02", msg("V02", { action: step.action }), false); // checkDo reports V02; fail closed anyway

  for (const req of cap.requires ?? []) {
    if (evalCond(req, obs.sensors) === false) return stop("R02", req.message_mk, false);
  }
  for (const rule of activeRules(pack, step.action)) {
    if (evalCond(rule.when, obs.sensors) === true) return stop("R03", rule.message_mk, rule.fatal, rule.id);
  }

  const fence = pack.safety.geofence;
  const zones = pack.safety.no_go_zones ?? [];
  if (!fence && zones.length === 0) return null;
  if (cap.motion.kind !== "translate") return null; // goto ends where an entity is: only the ticks can judge it
  if (!obs.pose || !finite(obs.pose)) return R09();
  const end = translateEnd(cap, step, obs.pose);
  if (!end) return R09();

  if (fence && !insideRect(fence, end.x, end.y)) return stop("R04", msg("R04"), false);
  for (const zone of zones) {
    const grown = grow(zone, pack.robot.radius_m);
    const hit = insideRect(grown, obs.pose.x, obs.pose.y)
      ? insideRect(grown, end.x, end.y) // starting inside: it only has to end outside
      : segmentHitsRect(obs.pose.x, obs.pose.y, end.x, end.y, grown);
    if (hit) return R12(zone);
  }
  return null;
}

/** At every tick of a running step. */
export function onTick(a: TickArgs): Stop | null {
  const { pack, step, obs } = a;
  if (a.estop) return R01();

  for (const rule of activeRules(pack, step.action)) {
    const v = evalCond(rule.when, obs.sensors);
    if (v === null) return R09();
    if (v) return stop("R03", rule.message_mk, rule.fatal, rule.id);
  }

  const fence = pack.safety.geofence;
  const zones = pack.safety.no_go_zones ?? [];
  if (fence || zones.length > 0) {
    const p = obs.pose;
    if (!p || !finite(p)) return R09();
    const base = a.startPose;
    if (fence) {
      const out = outsideBy(fence, p.x, p.y);
      const was = base ? outsideBy(fence, base.x, base.y) : 0;
      if (out > 0 && out > was + WORSE_BY) return stop("R04", msg("R04"), false);
    }
    for (const zone of zones) {
      const grown = grow(zone, pack.robot.radius_m);
      const deep = insideBy(grown, p.x, p.y);
      const was = base ? insideBy(grown, base.x, base.y) : 0;
      if (deep > 0 && deep > was + WORSE_BY) return R12(zone);
    }
  }

  const cap = pack.capabilities[step.action];
  const timeout_ms = (cap?.timeout_s ?? 0) * 1000;
  if (!(a.now - a.startedAt <= timeout_ms)) {
    return stop("R05", msg("R05", { title: cap?.title_mk ?? step.action }), false);
  }
  const over = timeDistanceStop(a.budget); // R06 is a pre-step rule: this action is already running
  if (over) return over;
  if (!fresh(pack, a.now, obs.t)) return R09();
  // The robot answered, so the link is fine: the action itself did not work (blocked, nothing to grip).
  if (a.state === "failed") return stop("R13", msg("R13", { title: cap?.title_mk ?? step.action }), false);
  return null;
}
