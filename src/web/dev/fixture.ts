// For building one panel at a time, before or without the real session: the real pack and world, and a
// scripted run of events. It decides nothing. Not part of the built site.
import { parse } from "yaml";
import type { EventMap, EventType, Pack, Plan, Pose, Verdict } from "../../core/types.ts";
import type { SimState } from "../../sim/sim.ts";
import type { World } from "../../sim/world.ts";
import type { Landing } from "../contracts.ts";

const yaml = async (url: string) => parse(await (await fetch(url)).text());
export const loadPack = (id = "classroom-rover"): Promise<Pack> => yaml(`/packs/${id}.yaml`);
export async function loadWorld(id = "classroom"): Promise<World> {
  const w = await yaml(`/worlds/${id}.yaml`);
  for (const o of w.obstacles) { o.heading_deg ??= 0; o.fixed ??= false; }
  for (const e of w.entities) { e.grippable ??= false; e.pushable ??= e.grippable; e.fixed ??= false; }
  w.rooms ??= [];
  return w;
}
export const simState = (world: World, pose: Pose = world.start): SimState => ({
  t: 0, pose: { ...pose }, held: null, entities: structuredClone(world.entities), obstacles: structuredClone(world.obstacles),
  battery_pct: 100, bumper: false, action: null, head: { pan_deg: 0, tilt_deg: 0 }, field: null,
});

const go = (target: string) => ({ op: "do" as const, action: "go_to", args: { target } });
const act = (action: string, args = {}) => ({ op: "do" as const, action, args });
export const PLANS: Record<"sequence" | "condition" | "loop" | "square" | "outside" | "zone", Plan> = {
  sequence: { v: 1, kind: "plan", say: "Одам до црвената коцка, ја фаќам и ја носам во зелената зона.", steps: [go("red_cube"), act("grip"), go("green_zone"), act("release")] },
  condition: { v: 1, kind: "plan", say: "Ако има пречка, ја заобиколувам одлево. Потоа одам до сината коцка.", steps: [
    { op: "if", cond: { sensor: "distance_front_m", cmp: "<", value: 0.5 }, then: [act("turn", { angle_deg: 90 }), act("drive", { distance_m: 0.6 }), act("turn", { angle_deg: -90 }), act("drive", { distance_m: 1 })], else: [] },
    go("blue_cube"), act("grip")] },
  loop: { v: 1, kind: "plan", say: "Возам по 20 сантиметри додека не дојдам блиску до ѕидот.", steps: [
    { op: "repeat", times: 10, until: { sensor: "distance_front_m", cmp: "<", value: 0.4 }, body: [act("drive", { distance_m: 0.2 })] }, act("say", { text: "Стигнав!" })] },
  square: { v: 1, kind: "plan", say: "Ќе возам во квадрат со страна од половина метар.", steps: [
    { op: "repeat", times: 4, body: [act("drive", { distance_m: 0.5 }), act("turn", { angle_deg: 90 })] }] },
  outside: { v: 1, kind: "plan", say: "Возам два метра, вртам и возам уште два.", steps: [act("drive", { distance_m: 1 }), act("turn", { angle_deg: -90 }), act("drive", { distance_m: 1 }), act("wait", { seconds: 2 })] },
  zone: { v: 1, kind: "plan", say: "Возам до таблата.", steps: [act("drive", { distance_m: 1.5 }), act("turn", { angle_deg: 90 }), act("drive", { distance_m: 2 })] },
};
const ok = (trace: Verdict["trace"], actions: number, distance_m: number): Verdict => ({ ok: true, violations: [], worst: { actions, distance_m }, trace, skipped: [] });
const at = (path: string, x: number, y: number, heading_deg: number, good = true) => ({ path, pose: { x, y, heading_deg }, ok: good });
export const VERDICTS: Record<keyof typeof PLANS, Verdict> = {
  sequence: ok([at("steps/0", 2.68, 0.59, 2), at("steps/1", 2.68, 0.59, 2), at("steps/2", 0.95, 2.1, 139), at("steps/3", 0.95, 2.1, 139)], 4, 4.6),
  condition: ok([at("steps/0/then/0", 0.5, 0.5, 90), at("steps/0/then/1", 0.5, 1.1, 90), at("steps/0/then/2", 0.5, 1.1, 0), at("steps/0/then/3", 1.5, 1.1, 0), at("steps/1", 2.75, 2.1, 38), at("steps/2", 2.75, 2.1, 38)], 6, 3.5),
  loop: ok([...Array(10)].map((_, i) => at("steps/0/body/0", 0.5 + 0.2 * (i + 1), 0.5, 0)).concat([at("steps/1", 2.5, 0.5, 0)]), 11, 2),
  square: ok([[1, 0.5, 0], [1, 0.5, 90], [1, 1, 90], [1, 1, 180], [0.5, 1, 180], [0.5, 1, 270], [0.5, 0.5, 270], [0.5, 0.5, 0]].map(([x, y, h], i) => at(`steps/0/body/${i % 2}`, x!, y!, h!)), 8, 2),
  outside: { ok: false, violations: [{ rule: "V15", path: "steps/2", message_mk: "Планот би го извел роботот надвор од дозволениот простор.", detail: "y -0.50 < 0.25" }], worst: { actions: 4, distance_m: 2 }, skipped: [],
    trace: [at("steps/0", 1.5, 0.5, 0), at("steps/1", 1.5, 0.5, -90), at("steps/2", 1.5, -0.5, -90, false)] },
  zone: { ok: false, violations: [{ rule: "V16", path: "steps/2", message_mk: "Планот би минал низ забранета зона: Катедра.", detail: "teacher_desk" }], worst: { actions: 3, distance_m: 3.5 }, skipped: [],
    trace: [at("steps/0", 2, 0.5, 0), at("steps/1", 2, 0.5, 90), at("steps/2", 2, 2.5, 90, false)] },
};
export const landing = (name: keyof typeof PLANS, world: World, steps: Landing["steps"], duration_ms: number): Landing => ({
  doc: PLANS[name], verdict: VERDICTS[name], steps, duration_ms, started_at: performance.now(), from: world.start, entities: world.entities, mode: "command", recorded: false, instant: false,
});

/** A command from question to finish, as [delay in ms, type, data]. Feed it to whatever is being built. */
export function script(name: keyof typeof PLANS, text: string): { [K in EventType]: [number, K, EventMap[K]] }[EventType][] {
  const doc = PLANS[name], v = VERDICTS[name];
  const head: ReturnType<typeof script> = [
    [0, "command", { mode: "command", text, source: "text" }],
    [1600, "planner.call", { attempt: 1, prompt_sha256: "9f2c", latency_ms: 1600, model: "qwen", raw: JSON.stringify(doc), error: null }],
    [5, "plan", doc], [5, "verdict", v]];
  if (!v.ok) return [...head, [5, "plan.end", { status: "rejected", rule: v.violations[0]!.rule, actions: 0, distance_m: 0 }]];
  const run: ReturnType<typeof script> = v.trace.flatMap((p) => [
    [100, "step.start", { path: p.path, action: "drive", args: {} }],
    [900, "step.end", { path: p.path, status: "done", rule: null, duration_ms: 900, distance_m: 0.5 }]] as ReturnType<typeof script>);
  return [...head, [5, "say", { text: doc.say }], [5, "confirm.request", { path: "steps", action: null, args: {} }],
    [2600, "confirm.reply", { path: "steps", approved: true }], ...run,
    [100, "plan.end", { status: "completed", rule: null, actions: v.worst.actions, distance_m: v.worst.distance_m }]];
}
