import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createMemory, placeOf } from "../src/core/memory.ts";
import { parsePack } from "../src/core/pack.ts";
import type { ExecResult } from "../src/core/executor.ts";
import type { DoStep, Head, Pack, Plan, Pose } from "../src/core/types.ts";

const pack: Pack = parsePack(readFileSync(new URL("../packs/classroom-rover.yaml", import.meta.url), "utf8"));

/** The lens the other way round: where a point on the floor is in the frame. */
function project(pose: Pose, head: Head, x: number, y: number): { x: number; y: number } {
  const cam = pack.camera!, rad = Math.PI / 180, h = pose.heading_deg * rad, a = h + head.pan_deg * rad, t = head.tilt_deg * rad;
  const dx = x - pose.x - cam.ahead_m! * Math.cos(h), dy = y - pose.y - cam.ahead_m! * Math.sin(h), dz = -cam.height_m!;
  const fwd = dx * Math.cos(a) + dy * Math.sin(a), left = -dx * Math.sin(a) + dy * Math.cos(a);
  const depth = fwd * Math.cos(t) + dz * Math.sin(t), up = -fwd * Math.sin(t) + dz * Math.cos(t);
  const f = cam.width / 2 / Math.tan((cam.hfov_deg! * rad) / 2);
  return { x: 0.5 - (left / depth) * f / cam.width, y: 0.5 - (up / depth) * f / cam.height };
}
const plan = (see: Plan["see"], ...steps: DoStep[]): Plan => ({ v: 1, kind: "plan", see, say: "Одам.", steps });
const step = (action: string, args: DoStep["args"] = {}): DoStep => ({ op: "do", action, args });
const ran = (action: string): ExecResult => ({ status: "completed", stop: null, actions: 1, distance_m: 0, steps: [{ path: "steps/0", action, args: {}, status: "done", rule: null, stop_id: null, distance_m: 0 }] });

test("a point in the frame lands where it is on the floor, wherever the head points", () => {
  for (const head of [{ pan_deg: 0, tilt_deg: -25 }, { pan_deg: 90, tilt_deg: -25 }, { pan_deg: -130, tilt_deg: -50 }]) {
    const pose = { x: 1, y: 2, heading_deg: 35 }, dir = ((35 + head.pan_deg + 12) * Math.PI) / 180;
    const want = { x: 1 + 1.1 * Math.cos(dir), y: 2 + 1.1 * Math.sin(dir) }, at = placeOf(pack, pose, head, project(pose, head, want.x, want.y));
    expect(at.x).toBeCloseTo(want.x, 6);
    expect(at.y).toBeCloseTo(want.y, 6);
  }
});

test("seen once behind the robot, it is approached from memory after the robot moved", () => {
  const memory = createMemory(pack), first = { x: 1, y: 1, heading_deg: 0 }, back = { pan_deg: 180, tilt_deg: -25 };
  memory.keep(plan({ what: "сина коцка", ...project(first, back, 0.3, 1) }), first, back, 1);
  const now = { x: 1, y: 1, heading_deg: 90 };
  expect(memory.text(now)).toContain("- сина коцка: 90 degrees left, 0.7 m (seen in cycle 1)");
  const doc = memory.expand(plan(null, step("approach", { what: "сината коцка" }), step("grip")), now);
  expect(doc.doc.steps).toEqual([step("turn", { angle_deg: 90 }), step("drive", { distance_m: 0.38 }), step("grip")]);
  expect(() => memory.expand(plan(null, step("approach", { what: "врата" })), now)).toThrow("look for it first");
});

test("what is put down is remembered with how far from the zone it is", () => {
  const memory = createMemory(pack), pose = { x: 1, y: 1, heading_deg: 0 }, head = { pan_deg: 0, tilt_deg: -25 };
  memory.keep({ ...plan({ what: "сина коцка", ...project(pose, head, 1.32, 1) }) }, pose, head, 1);
  expect(memory.after(ran("grip"), pose)).toBe(". You now hold сина коцка");
  expect(memory.text(pose)).toContain("IN THE GRIPPER\nсина коцка");
  memory.keep({ ...plan({ what: "зелена зона", ...project(pose, head, 1.4, 1) }) }, pose, head, 2);
  expect(memory.after(ran("release"), pose)).toBe(". сина коцка is put down, 0 m from where you took it and 0.08 m from the middle of зелена зона");
});

test("already there is a look down, and a name without a point is dropped", () => {
  const memory = createMemory(pack), pose = { x: 1, y: 1, heading_deg: 0 }, head = { pan_deg: 0, tilt_deg: -25 };
  const doc = { ...plan({ what: "врата", ...project(pose, head, 1.6, 1) }, step("approach", { what: "врата", stop_m: 0.6 })), also: [{ what: "коцка", x: null, y: null }] } as unknown as Plan;
  memory.keep(doc, pose, head, 1);
  expect(doc.also).toEqual([]);
  expect(memory.expand(doc, pose)).toMatchObject({ doc: { steps: [step("look", { pan_deg: 0, tilt_deg: -50 })] }, note: "approach(врата): you are already there, 0.6 m from it; " });
});

test("only the sides not seen yet are offered", () => {
  const memory = createMemory(pack), pose = { x: 1, y: 1, heading_deg: 0 };
  expect(memory.text(pose)).toContain("90 degrees left: look pan_deg 90; behind you: look pan_deg 180; 90 degrees right: look pan_deg -90");
  memory.text(pose, { pan_deg: 90, tilt_deg: -25 });
  memory.text(pose, { pan_deg: 180, tilt_deg: -25 });
  expect(memory.text(pose, { pan_deg: -90, tilt_deg: -25 })).toContain("Nothing: you have seen all four sides");
});
