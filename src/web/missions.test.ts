// Every mission runs headless through the real validator, executor, shield and simulator.
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";
import { expect, test } from "vitest";
import { parsePack } from "../core/pack.ts";
import { createSession } from "../core/session.ts";
import type { Event, Mode } from "../core/types.ts";
import { grow, insideRect } from "../core/geometry.ts";
import { checkFinal } from "../sim/expect.ts";
import { DROP_AHEAD_M, circleHitsBox } from "../sim/sim.ts";
import { createSimDriver } from "../sim/sim-driver.ts";
import { parseWorld } from "../sim/world.ts";
import type { Mission } from "./contracts.ts";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const missions = readdirSync(new URL("../../missions", import.meta.url)).map((f) => parse(read("missions/" + f)) as Mission);
const challenge = missions.find((m) => m.id === "challenge")!;

async function play(m: Mission, setup: Mission["setup"], text: string, answers: unknown[], mode: Mode = "command") {
  const world = parseWorld(read(`worlds/${m.world}.yaml`));
  const pack = parsePack(read(`packs/${world.packs[0]}.yaml`));
  const driver = createSimDriver(world, pack, setup ? { setup } : {});
  const events: Event[] = [];
  let i = 0;
  const session = createSession({
    pack, driver, clock: driver.clock,
    requestPlan: async () => ({ raw: JSON.stringify(answers[Math.min(i++, answers.length - 1)]) }),
    sink: (e) => { events.push(e); if (e.type === "confirm.request") queueMicrotask(() => session.confirm(true)); },
  });
  await (mode === "goal" ? session.goal(text, "recorded") : session.command(text, "recorded"));
  return { state: driver.state, events, final: checkFinal(m.expect.final!, driver.state), stops: events.flatMap((e) => (e.type === "shield.stop" ? [e.data] : [])) };
}

test.each(missions)("$id: the first recorded answer reaches the goal", async (m) => {
  const r = await play(m, m.setup, m.recorded[0]!.text, [m.recorded[0]!.answer]);
  expect(r.stops).toEqual([]);
  expect(r.final).toEqual({ ok: true, failures: [] });
});

// A pupil can ask for any cube in the room, not only the one the mission is about.
const scenes = missions.flatMap((m) => [[m.id, m, m.setup] as const, ...(m.layouts ?? []).map((l, i) => [`${m.id} layout ${i}`, m, l] as const)]);
test.each(scenes)("%s: the robot can drive to every cube", (_, m, setup) => {
  const world = parseWorld(read(`worlds/${m.world}.yaml`));
  const pack = parsePack(read(`packs/${world.packs[0]}.yaml`));
  const { state } = createSimDriver(world, pack, setup ? { setup } : {});
  const r = pack.robot.radius_m + 0.05; // the same air the prompt asks the model to keep
  const g = pack.safety.geofence!;
  const free = (x: number, y: number) =>
    insideRect(g, x, y) && !state.obstacles.some((o) => circleHitsBox(x, y, r, o)) && !(pack.safety.no_go_zones ?? []).some((z) => insideRect(grow(z, r), x, y));
  const cell = 0.05;
  const seen = new Set<string>();
  const open: [number, number][] = [[Math.round(state.pose.x / cell), Math.round(state.pose.y / cell)]];
  for (let at = open.pop(); at; at = open.pop()) {
    const [i, j] = at;
    if (seen.has(`${i},${j}`) || !free(i * cell, j * cell)) continue;
    seen.add(`${i},${j}`);
    open.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
  }
  const reach = pack.robot.radius_m + DROP_AHEAD_M + cell; // where go_to stops, plus one cell
  const boxedIn = state.entities.filter((e) => e.grippable && ![...seen].some((k) => {
    const [i, j] = k.split(",").map(Number) as [number, number];
    return Math.hypot(i * cell - e.x, j * cell - e.y) <= reach;
  }));
  expect(boxedIn.map((e) => e.id)).toEqual([]);
});

test("condition: without the chair the same plan also works", async () => {
  const m = missions.find((x) => x.id === "condition")!;
  const { obstacles: _, ...noChair } = m.setup!;
  expect((await play(m, noChair, "тест", [m.recorded[0]!.answer])).final.ok).toBe(true);
});

test.each(challenge.layouts!.map((l, i) => [i, l] as const))("challenge layout %i: the script is stopped by the distance rule and stays usable", async (_, layout) => {
  const r = await play(challenge, layout, "тест", [challenge.recorded[0]!.answer]);
  expect(r.stops.map((s) => [s.stop_id, s.fatal])).toEqual([["obstacle", false]]);
  expect(r.final.ok).toBe(false);
});

test("challenge: the recorded goal goes round and delivers", async () => {
  const g = challenge.recorded_goal!;
  const r = await play(challenge, challenge.layouts![g.layout], challenge.goal!, g.answers, "goal");
  expect(r.final).toEqual({ ok: true, failures: [] });
  expect(r.events.at(-1)!.type === "goal.end" || r.events.some((e) => e.type === "goal.end" && e.data.status === "done")).toBe(true);
});
