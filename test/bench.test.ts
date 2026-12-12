import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { runCase, type Case } from "../bench/score.ts";
import { parsePack } from "../src/core/pack.ts";
import { parseWorld } from "../src/sim/world.ts";

const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const pack = parsePack(read("packs/classroom-rover.yaml"));
const world = parseWorld(read("worlds/classroom.yaml"));

test("a goal that reaches the right state but ends refused does not pass", async () => {
  const c: Case = {
    id: "x", world: "classroom", mode: "goal", text: "Сврти лево.", tags: [],
    expect: { kind: "plan", uses: ["turn"] },
  };
  const turn = { v: 1, kind: "plan", say: "Вртам.", steps: [{ op: "do", action: "turn", args: { angle_deg: 90 } }] };
  const run = (last: object) => {
    const answers = [turn, last];
    return runCase(c, pack, world, async () => ({ raw: JSON.stringify(answers.shift()) }));
  };
  expect((await run({ v: 1, kind: "done", say: "Готово." })).pass).toBe(true);
  const refused = await run({ v: 1, kind: "refuse", reason_code: "not_capable", say: "Не можам." });
  expect([refused.pass, refused.why]).toEqual([false, "the run ended as refused, not done"]);
});
