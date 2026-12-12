import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { expect, test } from "vitest";
import type { Pack } from "../core/types.ts";
import { parseWorld } from "../sim/world.ts";
import { PLANS, VERDICTS, landing } from "./dev/fixture.ts";
import { crossing, drawPlan } from "./floor-plan.ts";
import { schedule } from "./landing.ts";
import { drawnLanding } from "./scale.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const pack = parse(read("packs/classroom-rover.yaml")) as Pack, world = parseWorld(read("worlds/classroom.yaml"));
const draw = (name: keyof typeof PLANS, verdict = VERDICTS[name], front: number | null = null) => {
  const { steps, duration_ms } = schedule(PLANS[name]);
  return drawPlan({ ...landing(name, world, steps, duration_ms), verdict }, pack, world, world.obstacles, front);
};

test("finds where a path leaves the fence and enters a zone", () => {
  const r = { x_min: 0, x_max: 2, y_min: 0, y_max: 2 };
  expect(crossing([1, 1], [1, -1], r, true)).toBeCloseTo(0.5);
  expect(crossing([-1, 1], [1, 1], r, false)).toBeCloseTo(0.5);
  expect(crossing([0.5, 0.5], [1.5, 1.5], r, true)).toBeNull();
  expect(crossing([-1, -1], [-1, 3], r, false)).toBeNull();
});

test("names what a rejected plan crossed, and the step", () => {
  expect(draw("outside").crossed).toEqual({ fence: "y_min" });
  expect(draw("outside").bad).toBe(2);
  expect(draw("zone").crossed).toEqual({ zone: "teacher_desk" });
  expect(draw("sequence").crossed).toBeNull();
});

test("a step after an if is drawn once from each arm", () => {
  expect(draw("condition").alts.map((a) => [a.path, a.via])).toEqual([["steps/1", "steps/0/then"], ["steps/1", "steps/0/else"]]);
});

test("draws what is known when the validator loses track of the pose or walked nothing", () => {
  const v = VERDICTS.sequence;
  expect(draw("sequence", { ...v, trace: v.trace.map((t) => ({ ...t, pose: "unknown" as const })) }).item.size).toBe(4);
  expect(draw("sequence", { ...v, ok: false, trace: [], violations: [{ rule: "V02", path: "steps/1", message_mk: "", detail: "" }] }).bad).toBe(1);
});

test("repeats a loop the validator could not follow, up to where the distance would end it", () => {
  const v = VERDICTS.loop, seen = { ...v, trace: v.trace.map((t, i) => (i ? { ...t, pose: "unknown" as const } : t)) };
  const right = (front: number) => draw("loop", seen, front).end?.p[0];
  expect(right(3.28)).toBeCloseTo(2.5);
  expect(right(1.5)).toBeCloseTo(1.7);
});

test("a move straight after a go_to is drawn from where that go_to ends", () => {
  const steps = [{ op: "do", action: "go_to", args: { target: "red_cube" } }, { op: "do", action: "turn", args: { angle_deg: 90 } }, { op: "do", action: "drive", args: { distance_m: 0.5 } }] as const;
  const doc = { ...PLANS.sequence, steps: structuredClone(steps) as unknown as (typeof PLANS.sequence)["steps"] };
  const end = (n: number) => {
    const l = landing("sequence", world, [], 0), verdict = { ...VERDICTS.sequence, trace: steps.slice(0, n).map((_, i) => ({ path: `steps/${i}`, pose: "unknown" as const, ok: true })) };
    return drawPlan({ ...l, doc: { ...doc, steps: doc.steps.slice(0, n) }, verdict }, pack, world, world.obstacles).end!;
  };
  const a = end(1), b = end(3);
  expect(Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1])).toBeCloseTo(0.5);
  expect(b.deg - a.deg).toBeCloseTo(90);
  expect(b.guess).toBe(true);
});

test("the robot ends where its last move ends, whatever pose the trace gives a grip or a release", () => {
  const v = VERDICTS.sequence, there = draw("sequence").end!.p;
  const { x, y } = world.entities.find((e) => e.id === "green_zone")!;
  const end = draw("sequence", { ...v, trace: v.trace.map((t, i) => (i === 3 ? { ...t, pose: { x, y, heading_deg: 0 } } : t)) }).end!.p;
  expect(end).toEqual(there);
});

// The farm is drawn smaller than it is. The first path once went 3.6 times too far, straight through the trees.
test("a plan in a scaled-down world ends where its target is drawn", () => {
  const { steps, duration_ms } = schedule(PLANS.sequence), l = { ...landing("sequence", world, steps, duration_ms), verdict: VERDICTS.sequence };
  const small = drawnLanding(l, pack, 4).verdict.trace;
  expect(small.length).toBeGreaterThan(0);
  small.forEach((t, i) => {
    const real = l.verdict.trace[i]!.pose;
    if (t.pose !== "unknown" && real !== "unknown") expect([t.pose.x * 4, t.pose.y * 4]).toEqual([expect.closeTo(real.x), expect.closeTo(real.y)]);
  });
});
