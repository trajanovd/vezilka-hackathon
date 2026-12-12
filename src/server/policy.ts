// The seam for a real VLA policy (OpenVLA, SmolVLA, pi0 behind a small HTTP wrapper).
// Its continuous output is integrated into plan steps, so an unknown neural policy is checked by
// exactly the same validator and shield as the language model.
import type { DoStep, Image, Observation, Pack, PlanDoc } from "../core/types.ts";
import { failure } from "./gateway.ts";

export type PolicySettings = { url: string; apiKey: string | null; timeoutMs: number };
export type PolicyResult = { raw: string; latencyMs: number };
export type Policy = {
  act(args: { pack: Pack; instruction: string; image: Image; sensors: Observation["sensors"]; signal?: AbortSignal }): Promise<PolicyResult>;
};

/** messages.mk.ts has no sentence a policy could say, so these two live here (see report). */
const SAY_DONE = "Задачата е завршена.";
const SAY_FALLBACK = "Се движам.";

const MAX_ROWS = 100;
const MAX_DT_S = 10;

type Chunk = { rows: [number, number, number][]; dt_s: number; done: boolean };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Anything odd is P01: a policy that answers nonsense must not move a robot. */
function parseChunk(text: string): Chunk {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    throw failure("P01", 502, "the policy answered with something that is not JSON");
  }
  const body = json as { actions?: unknown; dt_s?: unknown; done?: unknown };
  if (!Array.isArray(body.actions) || body.actions.length === 0 || body.actions.length > MAX_ROWS) {
    throw failure("P01", 502, `the policy returned ${Array.isArray(body.actions) ? body.actions.length : "no"} action rows`);
  }
  if (!finite(body.dt_s) || body.dt_s <= 0 || body.dt_s > MAX_DT_S) throw failure("P01", 502, "the policy returned no usable dt_s");
  const rows: [number, number, number][] = [];
  for (const row of body.actions) {
    if (!Array.isArray(row) || row.length < 3 || !finite(row[0]) || !finite(row[1]) || !finite(row[2])) {
      throw failure("P01", 502, "a policy action row is not three finite numbers");
    }
    rows.push([row[0], row[1], row[2]]);
  }
  return { rows, dt_s: body.dt_s, done: body.done === true };
}

/** Capabilities are found by motion kind, never by name: another pack may call them anything. */
function byMotion(pack: Pack, kind: "rotate" | "translate", direction?: "forward" | "backward"): { action: string; param: string; min: number; max: number } | null {
  for (const [action, cap] of Object.entries(pack.capabilities)) {
    const motion = cap.motion;
    if (motion.kind !== kind) continue;
    if (motion.kind === "translate" && direction && motion.direction !== direction) continue;
    const param = motion.kind === "rotate" || motion.kind === "translate" ? motion.by : "";
    const spec = cap.params[param];
    if (!spec || (spec.type !== "number" && spec.type !== "integer")) continue;
    return { action, param, min: spec.min, max: spec.max };
  }
  return null;
}

/** The gripper command crosses the half-way mark at most once per chunk, in one direction. */
function gripperEvent(rows: [number, number, number][]): "up" | "down" | null {
  let event: "up" | "down" | null = null;
  for (let i = 1; i < rows.length; i += 1) {
    const before = rows[i - 1]?.[2] ?? 0;
    const after = rows[i]?.[2] ?? 0;
    if (before < 0.5 && after >= 0.5) event = "up";
    else if (before >= 0.5 && after < 0.5) event = "down";
  }
  return event;
}

function boundAction(pack: Pack, binding: "attach" | "detach"): string | null {
  for (const [action, kind] of Object.entries(pack.sim?.bindings ?? {})) if (kind === binding) return action;
  return null;
}

const fill = (template: string, args: Record<string, number>): string =>
  template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in args ? String(args[key]) : whole));

/**
 * One chunk becomes one turn, then one drive, then a gripper action: angle first.
 * Amounts below the robot's smallest step are dropped; nothing is clamped, so a policy that asks
 * for more than the pack allows is rejected by V05 and V12 like any other plan (5. "reject, never repair").
 */
export function stepsFromChunk(pack: Pack, chunk: Chunk): PlanDoc {
  const limits = pack.autonomy.vla;
  let angle = 0;
  let forward = 0;
  for (const [f, t] of chunk.rows) {
    forward += f * chunk.dt_s;
    angle += t * chunk.dt_s;
  }

  const steps: DoStep[] = [];
  const rotate = byMotion(pack, "rotate");
  // ponytail: half a degree is below anything a classroom robot can turn; no pack field says so.
  if (rotate && Math.abs(angle) >= 0.5) steps.push({ op: "do", action: rotate.action, args: { [rotate.param]: r2(angle) } });
  const travel = byMotion(pack, "translate", forward >= 0 ? "forward" : "backward");
  if (travel && Math.abs(forward) >= travel.min) {
    steps.push({ op: "do", action: travel.action, args: { [travel.param]: r2(Math.abs(forward)) } });
  }
  const event = gripperEvent(chunk.rows);
  const gripAction = event ? boundAction(pack, event === "up" ? "attach" : "detach") : null;
  if (gripAction) steps.push({ op: "do", action: gripAction, args: {} });

  if (chunk.done) return { v: 1, kind: "done", say: SAY_DONE };
  // The first max_plan_actions steps win, so a grip can be cut off. A policy that holds the gripper
  // closed from the first row shows no crossing in the next chunk either, so that grip is lost (see report).
  const kept = steps.slice(0, limits.max_plan_actions);
  if (kept.length === 0) throw failure("P01", 502, "the policy returned no action above the robot's smallest step");
  const say = kept
    .map((s) => fill(pack.capabilities[s.action]?.block_mk ?? s.action, s.args as Record<string, number>))
    .join(", ");
  return { v: 1, kind: "plan", say: (say || SAY_FALLBACK).slice(0, 200), steps: kept };
}

export function createPolicy(settings: PolicySettings, now: () => number = Date.now): Policy {
  return {
    async act({ pack, instruction, image, sensors, signal }) {
      const started = now();
      const timer = AbortSignal.timeout(settings.timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timer]) : timer;
      let res: Response;
      try {
        res = await fetch(settings.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}),
          },
          body: JSON.stringify({ instruction, image_b64: image.data_b64, mime: image.mime, sensors }),
          signal: combined,
        });
      } catch (e) {
        if (timer.aborted) throw failure("P01", 504, `the policy did not answer within ${settings.timeoutMs} ms`);
        if (signal?.aborted) throw signal.reason;
        throw failure("P01", 502, `cannot reach the policy: ${(e as Error).message}`);
      }
      const text = await res.text();
      if (!res.ok) {
        const body = settings.apiKey ? text.replaceAll(settings.apiKey, "***") : text;
        throw failure("P01", 502, `policy ${res.status}: ${body.slice(0, 200).replace(/\s+/g, " ")}`);
      }
      return { raw: JSON.stringify(stepsFromChunk(pack, parseChunk(text))), latencyMs: now() - started };
    },
  };
}
