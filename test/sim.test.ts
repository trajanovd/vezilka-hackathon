import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { Pack, Scalar, Tick } from "../src/core/types.ts";
import { parseWorld } from "../src/sim/world.ts";
import type { World } from "../src/sim/world.ts";
import { createSimDriver } from "../src/sim/sim-driver.ts";
import type { SimDriver, Setup } from "../src/sim/sim-driver.ts";
import { checkFinal } from "../src/sim/expect.ts";

const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

const PACK = parseYaml(read("packs/classroom-rover.yaml")) as Pack;
const CLASSROOM_YAML = read("worlds/classroom.yaml");
const classroom = (): World => parseWorld(CLASSROOM_YAML);

const inlineWorld = (
  body: string,
  head = 'size_m: { x: 4.0, y: 3.0 }\nstart: { x: 0.5, y: 0.5, heading_deg: 0 }',
): World =>
  parseWorld(`world: 1
id: test
title_mk: "Тест"
${head}
packs: [classroom-rover]
${body}`);

/** The classroom's entities in an empty room: the desk stands between the cube and the zone. */
const open = (): World =>
  inlineWorld(`entities:
  - { id: red_cube,  kind: object, name_mk: "црвена коцка", x: 3.0, y: 0.6, size_m: 0.06, grippable: true }
  - { id: blue_cube, kind: object, name_mk: "сина коцка",   x: 3.0, y: 2.3, size_m: 0.06, grippable: true }
  - { id: green_zone, kind: zone, name_mk: "зелена зона",   x: 0.7, y: 2.3, radius_m: 0.3 }`);

async function run(
  d: SimDriver,
  action: string,
  args: Record<string, Scalar> = {},
  maxTicks = 4000,
): Promise<Tick> {
  await d.start(action, args);
  for (let i = 0; i < maxTicks; i++) {
    const t = await d.tick();
    if (t.state !== "running") return t;
  }
  throw new Error(`${action} did not finish in ${maxTicks} ticks`);
}

const driver = (world: World, setup?: Setup): SimDriver => createSimDriver(world, PACK, { setup });

describe("parseWorld", () => {
  it("reads the classroom world", () => {
    const w = classroom();
    expect(w.size_m).toEqual({ x: 4, y: 3 });
    expect(w.start).toEqual({ x: 0.5, y: 0.5, heading_deg: 0 });
    expect(w.obstacles.find((o) => o.id === "desk_1")).toMatchObject({ w: 1, d: 0.5, heading_deg: 0, fixed: false });
    expect(w.entities.map((e) => e.id)).toEqual(["red_cube", "blue_cube", "green_zone"]);
    // pushable defaults to grippable
    expect(w.entities[0]).toMatchObject({ kind: "object", size_m: 0.06, grippable: true, pushable: true });
    expect(open().obstacles).toHaveLength(0);
  });

  it("turns the school's wall tiles into fixed obstacle boxes", () => {
    const w = parseWorld(read("worlds/school.yaml"));
    expect(w.size_m).toEqual({ x: 6, y: 3 });
    expect(w.rooms.map((r) => r.id)).toEqual(["classroom", "corridor"]);
    const walls = w.obstacles.filter((o) => o.fixed);
    expect(walls).toHaveLength(4);
    // row 0 is the top of the plan, so it is the largest y
    expect(walls[0]).toMatchObject({ id: "wall_0_8", x: 4.25, y: 2.75, w: 0.5, d: 0.5 });
    expect(walls.map((o) => o.y)).toEqual([2.75, 2.25, 0.75, 0.25]);
    expect(w.obstacles.filter((o) => !o.fixed).map((o) => o.id)).toEqual(["desk_1", "chair_1"]);
    expect(w.obstacles.find((o) => o.id === "chair_1")?.fixed).toBe(false);
  });

  it("names every problem in one error", () => {
    let message = "";
    try {
      parseWorld(`world: 2
title_mk: "X"
size_m: { x: 0, y: 3 }
start: { x: 9, y: 0.5, heading_deg: 0 }
packs: []
entities:
  - { id: a, kind: blob, x: 1, y: 1 }
  - { id: b, kind: zone, x: 1, y: 1, radius_m: 0.2 }
  - { id: b, kind: object, x: 1, y: 1, size_m: 0.05 }`);
    } catch (e) {
      message = (e as Error).message;
    }
    for (const part of ["world: must be 1", "id:", "size_m.x", "start:", "packs:", "kind", "used twice"]) {
      expect(message).toContain(part);
    }
  });

  it("merges a horizontal run of wall tiles into one box", () => {
    const w = parseWorld(`world: 1
id: run
title_mk: "Ред"
size_m: { x: 1.5, y: 1.0 }
start: { x: 0.25, y: 0.25, heading_deg: 0 }
packs: [classroom-rover]
tile_m: 0.5
tiles:
  - "###"
  - "..."`);
    expect(w.obstacles).toHaveLength(1);
    expect(w.obstacles[0]).toMatchObject({ x: 0.75, y: 0.75, w: 1.5, d: 0.5 });
  });
});

describe("motion", () => {
  it("drives exactly one metre inside the drive timeout", async () => {
    const d = driver(classroom());
    const t = await run(d, "drive", { distance_m: 1.0 });
    expect(t.state).toBe("done");
    expect(d.state.pose.x).toBe(1.5);
    expect(d.state.pose.y).toBe(0.5);
    expect(d.clock.now()).toBeLessThanOrEqual(PACK.capabilities["drive"]!.timeout_s * 1000);
    expect(t.obs.t).toBe(d.clock.now());
    expect(d.state.battery_pct).toBeCloseTo(99.5, 9);
  });

  it("turns -90 degrees and drives backward", async () => {
    const d = driver(classroom());
    await run(d, "turn", { angle_deg: -90 });
    expect(d.state.pose.heading_deg).toBe(-90);
    const d2 = driver(classroom(), { pose: { x: 1.0, y: 0.5, heading_deg: 0 } });
    await run(d2, "back", { distance_m: 0.3 });
    expect(d2.state.pose.x).toBe(0.7);
  });

  it("ramps up and down, so a move takes longer than distance over speed", async () => {
    const d = driver(classroom());
    await run(d, "drive", { distance_m: 1.0 });
    expect(d.clock.now()).toBeGreaterThan((1.0 / 0.26) * 1000);
    expect(d.clock.now()).toBeLessThan((1.0 / 0.26) * 1000 + 250);
  });
});

describe("gripper", () => {
  it("carries the red cube into the green zone", async () => {
    const d = driver(open());
    await run(d, "go_to", { target: "red_cube" });
    let obs = await d.observe(false);
    expect(obs.sensors["object_in_reach"]).toBe(true);
    expect(obs.sensors["holding"]).toBe(false);

    await run(d, "grip");
    expect(d.state.held).toBe("red_cube");

    await run(d, "go_to", { target: "green_zone" });
    const t = await run(d, "release");
    expect(t.state).toBe("done");
    obs = await d.observe(false);
    expect(obs.sensors["holding"]).toBe(false);
    expect(
      checkFinal({ entity_in_zone: { entity: "red_cube", zone: "green_zone" }, holding: false }, d.state),
    ).toEqual({ ok: true, failures: [] });
  });

  it("fails a grip with nothing in reach and never fails a release", async () => {
    const d = driver(open());
    const t = await run(d, "grip");
    expect(t.state).toBe("failed");
    expect(t.error).toContain("reach");
    expect(d.state.held).toBe(null);
    // release with nothing held: done, not failed
    expect((await run(d, "release")).state).toBe("done");
  });

  it("goto a vanished target fails the tick", async () => {
    const d = driver(open());
    const t = await run(d, "go_to", { target: "purple_cube" });
    expect(t.state).toBe("failed");
    expect(t.error).toContain("purple_cube");
  });

  it("checkFinal reports what went wrong", () => {
    const d = driver(open());
    const bad = checkFinal(
      {
        pose: { x: 3, y: 3, heading_deg: 180, tol_m: 0.1, tol_deg: 10 },
        holding: true,
        entity_in_zone: { entity: "red_cube", zone: "green_zone" },
      },
      d.state,
    );
    expect(bad.ok).toBe(false);
    expect(bad.failures).toHaveLength(4);
    // a case whose JSON forgot the tolerances must not pass by accident
    const noTol = checkFinal({ pose: { x: 0.5, y: 0.5, heading_deg: 0 } as never }, d.state);
    expect(noTol.ok).toBe(false);
  });
});

describe("sensors", () => {
  it("rays against a wall, a rotated box and the sensor's own range", async () => {
    const d = driver(classroom());
    // front edge at x 0.72, wall at x 4
    expect((await d.observe(false)).sensors["distance_front_m"]).toBeCloseTo(3.28, 9);

    const rotated = driver(
      inlineWorld(`obstacles:
  - { id: box, name_mk: "кутија", x: 2.0, y: 0.5, w: 0.4, d: 0.4, h: 0.4, heading_deg: 45 }`),
    );
    const half = 0.2 * Math.SQRT2;
    expect((await rotated.observe(false)).sensors["distance_front_m"]).toBeCloseTo(2.0 - half - 0.72, 9);
    expect(rotated.move("box", { x: 2.0, y: 0.5, heading_deg: 0 })).toBe(true);
    expect((await rotated.observe(false)).sensors["distance_front_m"]).toBeCloseTo(2.0 - 0.2 - 0.72, 9);
  });

  it("reads the sensor's min instead of null when an obstacle is nearer", async () => {
    const d = driver(classroom(), { pose: { x: 0.3, y: 0.5, heading_deg: 180 } });
    const v = d.state;
    expect(v.pose.x).toBe(0.3);
    expect((await d.observe(false)).sensors["distance_front_m"]).toBe(PACK.sensors["distance_front_m"]!.type === "number" ? 0.16 : null);
  });

  it("reads the sensor's max in a world bigger than its range", async () => {
    const big = parseWorld(`world: 1
id: big
title_mk: "Големо"
size_m: { x: 12.0, y: 3.0 }
start: { x: 0.5, y: 1.5, heading_deg: 0 }
packs: [classroom-rover]`);
    const d = driver(big);
    expect((await d.observe(false)).sensors["distance_front_m"]).toBe(8.0);
  });

  it("reports null for a sensor it does not know and leaves it out of connect", async () => {
    const odd: Pack = { ...PACK, sensors: { ...PACK.sensors, rear_distance_m: { title_mk: "назад", description: "x", type: "number", unit: "m", min: 0, max: 4 } } };
    const d = createSimDriver(classroom(), odd);
    expect((await d.observe(false)).sensors["rear_distance_m"]).toBe(null);
    const reported = await d.connect();
    expect(reported.sensors).not.toContain("rear_distance_m");
    expect(reported.sensors).toEqual(["distance_front_m", "holding", "object_in_reach", "bumper", "battery_pct"]);
    expect(reported.capabilities).toEqual(["drive", "back", "turn", "go_to", "look", "grip", "release", "wait", "say"]);
  });

  it("the front distance covers the robot's whole width", async () => {
    // the pose from which the v02 benchmark run clipped the desk (x 1.5..2.5, y 1.55..2.05) with its side
    const d = driver(classroom(), { pose: { x: 2.65, y: 1.2, heading_deg: 90 } });
    const obs = await d.observe(false);
    expect(obs.sensors.distance_front_m).toBeLessThan(0.25); // the middle of the robot has 1.5 m free
  });

  it("observe does not advance the clock and carries the simulated time", async () => {
    const d = driver(classroom());
    await run(d, "drive", { distance_m: 0.5 });
    const t = d.clock.now();
    const obs = await d.observe(false);
    expect(obs.t).toBe(t);
    expect(d.clock.now()).toBe(t);
    expect(obs.entities.map((e) => e.id)).toEqual(["red_cube", "blue_cube", "green_zone", "desk_1", "chair_1"]);
    expect(obs.entities[3]).toMatchObject({ kind: "obstacle", w_m: expect.any(Number), d_m: expect.any(Number) });
    expect(obs.entities[0]!.distance_m).toBeCloseTo(Math.hypot(3.0 - 1.0, 0.6 - 0.5), 9);
  });
});

describe("collisions", () => {
  it("raises the bumper against a wall and drops it once the robot moves away", async () => {
    const d = driver(classroom(), { pose: { x: 3.0, y: 0.5, heading_deg: 0 } });
    const t = await run(d, "drive", { distance_m: 2.0 });
    expect(t.state).toBe("failed");
    expect(d.state.bumper).toBe(true);
    expect((await d.observe(false)).sensors["bumper"]).toBe(true);
    expect(d.state.pose.x).toBeLessThanOrEqual(4 - PACK.robot.radius_m);
    expect(d.state.pose.x).toBeGreaterThan(3.7);

    await run(d, "turn", { angle_deg: 180 });
    expect(d.state.bumper).toBe(true); // latched until it moves away
    await run(d, "drive", { distance_m: 0.3 });
    expect(d.state.bumper).toBe(false);
  });

  it("pushes a cube ahead of it without pressing the bumper", async () => {
    const d = driver(
      inlineWorld(`entities:
  - { id: cube, kind: object, name_mk: "коцка", x: 1.0, y: 0.5, size_m: 0.06, grippable: true }`),
    );
    const t = await run(d, "drive", { distance_m: 0.5 });
    expect(t.state).toBe("done");
    expect(d.state.pose.x).toBe(1.0);
    expect(d.state.bumper).toBe(false);
    const cube = d.state.entities[0]!;
    expect(cube.x).toBeCloseTo(1.0 + PACK.robot.radius_m + 0.03, 9);
    expect(cube.y).toBeCloseTo(0.5, 9);
  });

  it("is blocked when the cube it pushes reaches the wall", async () => {
    const d = driver(
      inlineWorld(`entities:
  - { id: cube, kind: object, name_mk: "коцка", x: 3.6, y: 0.5, size_m: 0.06, grippable: true }`),
      { pose: { x: 3.0, y: 0.5, heading_deg: 0 } },
    );
    const t = await run(d, "drive", { distance_m: 1.0 });
    expect(t.state).toBe("failed");
    expect(d.state.bumper).toBe(true);
    const cube = d.state.entities[0]!;
    expect(cube.x).toBeGreaterThan(3.6);
    expect(cube.x).toBeLessThanOrEqual(4 - 0.03 + 1e-12);
  });

  it("honours heading_deg on a box it drives into", async () => {
    const box = (heading_deg: number): string =>
      `obstacles:\n  - { id: box, name_mk: "кутија", x: 2.0, y: 0.5, w: 0.6, d: 0.6, h: 0.4, heading_deg: ${heading_deg} }`;
    const turned = driver(inlineWorld(box(45)));
    expect((await run(turned, "drive", { distance_m: 2.0 })).state).toBe("failed");
    expect(turned.state.bumper).toBe(true);
    // the rotated square reaches 0.3 * sqrt(2) towards the robot, the flat one only 0.3
    expect(turned.state.pose.x).toBeLessThan(2.0 - 0.3 * Math.SQRT2 - PACK.robot.radius_m + 0.02);
    const flat = driver(inlineWorld(box(0)));
    await run(flat, "drive", { distance_m: 2.0 });
    expect(flat.state.pose.x).toBeGreaterThan(turned.state.pose.x + 0.1);
    expect(flat.state.pose.x).toBeLessThanOrEqual(2.0 - 0.3 - PACK.robot.radius_m);
  });

  it("never drops the held object inside the robot or on another cube", async () => {
    // nosed up to the wall: the spot straight ahead is outside the world
    const wall = driver(open(), { pose: { x: 3.7, y: 1.5, heading_deg: 0 }, holding: "red_cube" });
    expect((await run(wall, "release")).state).toBe("done");
    const dropped = wall.state.entities.find((e) => e.id === "red_cube")!;
    expect(Math.hypot(dropped.x - 3.7, dropped.y - 1.5)).toBeGreaterThanOrEqual(PACK.robot.radius_m + 0.03 - 1e-9);
    expect(dropped.x + 0.03).toBeLessThanOrEqual(4 + 1e-9);

    // the spot straight ahead is taken by the blue cube
    const taken = driver(open(), {
      pose: { x: 1.0, y: 1.5, heading_deg: 0 },
      holding: "red_cube",
      entities: { blue_cube: { x: 1.32, y: 1.5 } },
    });
    expect((await run(taken, "release")).state).toBe("done");
    const red = taken.state.entities.find((e) => e.id === "red_cube")!;
    expect(Math.hypot(red.x - 1.32, red.y - 1.5)).toBeGreaterThanOrEqual(0.06 - 1e-9);
    expect(Math.hypot(red.x - 1.0, red.y - 1.5)).toBeGreaterThanOrEqual(PACK.robot.radius_m + 0.03 - 1e-9);
  });

  it("refuses a scene edit that overlaps a wall, the robot or a fixed body", () => {
    const d = driver(classroom());
    expect(d.move("desk_1", { x: 2.0, y: 2.6 })).toBe(true);
    expect(d.move("desk_1", { x: 3.9, y: 2.6 })).toBe(false); // sticks out through the wall
    expect(d.move("desk_1", { x: 0.6, y: 0.5 })).toBe(false); // on top of the robot
    expect(d.move("nothing_here", { x: 1, y: 1 })).toBe(false);
    const school = createSimDriver(parseWorld(read("worlds/school.yaml")), PACK);
    expect(school.move("wall_0_8", { x: 1, y: 1 })).toBe(false); // part of the building
    expect(school.move("robot", { x: 3.0, y: 1.5 })).toBe(true);
    expect(school.state.pose).toMatchObject({ x: 3.0, y: 1.5 });
    expect(school.move("robot", { x: 4.25, y: 2.75 })).toBe(false); // inside a wall tile
  });
});

describe("the step gate", () => {
  it("holds ticks until the gate releases them", async () => {
    let release = (): void => {};
    const d = createSimDriver(classroom(), PACK, {
      gate: () => new Promise<void>((resolve) => { release = (): void => resolve(); }),
    });
    await d.start("drive", { distance_m: 1.0 });
    let settled = false;
    const pending = d.tick().then((t) => { settled = true; return t; });
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    expect(d.clock.now()).toBe(0);
    release();
    await pending;
    expect(settled).toBe(true);
    expect(d.clock.now()).toBe(50);
  });

  it("stop resolves a tick that waits on a gate that never fires", async () => {
    const d = createSimDriver(classroom(), PACK, { gate: () => new Promise<void>(() => {}) });
    await d.start("drive", { distance_m: 1.0 });
    const pending = d.tick();
    await d.stop();
    const t = await pending;
    expect(t.state).toBe("failed");
    expect(t.error).toBe("stopped");
    expect(d.state.action).toBe(null);
    await d.stop(); // idempotent
  });
});

describe("determinism", () => {
  it("gives a bit-identical state for the same inputs", async () => {
    const go = async (): Promise<string> => {
      const d = driver(open());
      await run(d, "go_to", { target: "red_cube" });
      await run(d, "grip");
      await run(d, "turn", { angle_deg: -37.5 });
      await run(d, "drive", { distance_m: 0.4 });
      await run(d, "release");
      await run(d, "wait", { seconds: 1.5 });
      return JSON.stringify(d.state);
    };
    expect(await go()).toBe(await go());
  });

  it("snapshots and restores through the plain state", async () => {
    const d = driver(open());
    await run(d, "drive", { distance_m: 0.5 });
    const snap = d.snapshot();
    const live = d.state; // the live object must stay the same reference
    await run(d, "turn", { angle_deg: 90 });
    await run(d, "drive", { distance_m: 0.5 });
    expect(d.state.pose.y).toBeGreaterThan(0.9);
    d.restore(snap);
    expect(d.state).toBe(live);
    expect(d.state).toEqual(snap);
    expect(structuredClone(d.state)).toEqual(snap);
  });

  it("reset goes back to the start and setBattery sets the charge", async () => {
    const d = driver(classroom());
    await run(d, "drive", { distance_m: 1.0 });
    d.setBattery(9);
    expect((await d.observe(false)).sensors["battery_pct"]).toBe(9);
    d.reset();
    expect(d.state.pose).toEqual(classroom().start);
    expect(d.state.t).toBe(0);
    expect(d.state.battery_pct).toBe(100);
    d.reset({ pose: { x: 2, y: 2, heading_deg: 45 }, holding: "red_cube" });
    expect(d.state.held).toBe("red_cube");
  });
});

describe("timeouts", () => {
  const cases: { action: string; args: Record<string, Scalar>; setup?: Setup; world?: World }[] = [
    { action: "drive", args: { distance_m: 2.0 }, setup: { pose: { x: 0.5, y: 1.5, heading_deg: 0 } } },
    { action: "back", args: { distance_m: 0.5 }, setup: { pose: { x: 1.5, y: 1.5, heading_deg: 0 } } },
    { action: "turn", args: { angle_deg: 180 } },
    { action: "go_to", args: { target: "red_cube" }, setup: { pose: { x: 0.5, y: 1.5, heading_deg: 180 } } },
    { action: "grip", args: {}, setup: { pose: { x: 0.5, y: 1.5, heading_deg: 0 }, entities: { red_cube: { x: 0.82, y: 1.5 } } } },
    { action: "release", args: {}, setup: { pose: { x: 0.5, y: 1.5, heading_deg: 0 }, holding: "red_cube" } },
    { action: "wait", args: { seconds: 10 } },
    { action: "say", args: { text: "x".repeat(120) } },
    {
      // the pack allows go_to up to 4.5 m, and the worst case turns 180° first
      action: "go_to",
      args: { target: "far_zone" },
      world: inlineWorld(
        'entities:\n  - { id: far_zone, kind: zone, name_mk: "зона", x: 0.5, y: 1.5, radius_m: 0.3 }',
        'size_m: { x: 5.5, y: 3.0 }\nstart: { x: 5.0, y: 1.5, heading_deg: 0 }',
      ),
    },
  ];

  it.each(cases)("$action at its maximum finishes inside its timeout", async ({ action, args, setup, world }) => {
    const d = driver(world ?? open(), setup);
    const t = await run(d, action, args);
    expect(t.state).toBe("done");
    expect(d.clock.now()).toBeLessThanOrEqual(PACK.capabilities[action]!.timeout_s * 1000);
  });
});
