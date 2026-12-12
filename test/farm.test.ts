// The orchard: what the nozzles may wet, and that every drive the pack's notes tell the model to make is free.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { Pack, Scalar } from "../src/core/types.ts";
import { createSimDriver } from "../src/sim/sim-driver.ts";
import { parseWorld } from "../src/sim/world.ts";

const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const PACK = parseYaml(read("packs/orchard-sprayer.yaml")) as Pack;

function orchard() {
  const d = createSimDriver(parseWorld(read("worlds/farm.yaml").replace("row: row_2, moths: 2", "row: row_2, moths: 7")), PACK, {});
  return {
    d,
    /** Runs one action to its end. Returns how it ended and the least free distance seen on the way. */
    async run(action: string, args: Record<string, Scalar> = {}) {
      await d.start(action, args);
      for (let i = 0, free = Infinity; i < 4000; i++) {
        const t = await d.tick();
        free = Math.min(free, Number(t.obs.sensors["distance_front_m"] ?? Infinity));
        if (t.state !== "running") return { state: t.state, free };
      }
      throw new Error(action + " did not finish");
    },
  };
}

describe("the orchard", () => {
  it("wets a row once: the alley on its other side does not spray it again", async () => {
    const { d, run } = orchard();
    for (const [a, target] of [["go_to", "trap_2"], ["read_trap"], ["go_to", "lane_2"], ["spray", "end_2"], ["go_to", "lane_2"]] as const) await run(a, target ? { target } : {});
    const line = () => structuredClone(d.state.field!.register);
    expect(d.state.field!.wet["row_2"]).toEqual(new Array(7).fill(true));
    expect(line()[0]!.litres).toBeCloseTo(2.45, 1); // 7 m of row at 0.35 L/m
    const before = line();
    await run("go_to", { target: "lane_1" });
    expect((await d.observe(false)).sensors["row_due"]).toBe(false);
    await run("spray", { target: "end_1" });
    expect(line()).toEqual(before);
  });

  it("keeps every drive of the work order clear of the trees", async () => {
    const front = ["base", "trap_1", "trap_2", "trap_3", "lane_1", "lane_2", "lane_3"];
    const tight: string[] = [];
    for (const from of front) for (const to of [...front.filter((x) => x !== from), ...(from.startsWith("lane") ? [from.replace("lane", "end")] : [])]) {
      const { run } = orchard();
      await run("go_to", { target: from });
      const there = await run("go_to", { target: to });
      const back = await run("go_to", { target: from });
      if (there.state !== "done" || back.state !== "done" || Math.min(there.free, back.free) < 0.3) tight.push(`${from} > ${to}: ${there.state} ${there.free.toFixed(2)}, back ${back.state} ${back.free.toFixed(2)}`);
    }
    expect(tight).toEqual([]);
  });
});
