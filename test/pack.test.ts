import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lintDriver, lintPack, PackError, parsePack } from "../src/core/pack.ts";
import type { LintIssue, Pack } from "../src/core/types.ts";

const yamlText = readFileSync(new URL("../packs/classroom-rover.yaml", import.meta.url), "utf8");
const pack = parsePack(yamlText);
const raw = (): Record<string, unknown> => JSON.parse(JSON.stringify(pack)) as Record<string, unknown>;
const rules = (issues: LintIssue[]) => issues.map((i) => i.rule);
/** Lint a pack with one thing broken. */
const broken = (change: (p: any) => void): LintIssue[] => {
  const p = raw();
  change(p);
  return lintPack(p);
};

describe("the shipped pack", () => {
  it("lints clean", () => {
    expect(lintPack(raw())).toEqual([]);
  });
  it("parses into the fields the rest of the framework reads", () => {
    expect(pack.id).toBe("classroom-rover");
    expect(Object.keys(pack.capabilities)).toContain("drive");
    expect(pack.safety.geofence).toEqual({ x_min: 0.25, x_max: 3.75, y_min: 0.25, y_max: 2.75 });
    expect(pack.sensors["holding"]!.latched).toBe(true);
  });
});

describe("lintPack survives anything YAML can produce", () => {
  const junk: unknown[] = [null, 42, "pack", [], {}, { pack: 2 }, { pack: 1 }, { pack: 1, capabilities: [] }, { pack: 1, id: 1, sensors: "none" }];
  for (const v of junk) {
    it("does not throw on " + JSON.stringify(v), () => {
      const issues = lintPack(v);
      expect(Array.isArray(issues)).toBe(true);
      expect(issues.length).toBeGreaterThan(0);
      expect(rules(issues)).toContain("L01");
    });
  }
  it("rejects a number that is not a number, so no rule is switched off", () => {
    expect(rules(broken((p) => (p.autonomy.plan.max_repeat = NaN)))).toContain("L01");
    expect(rules(broken((p) => (p.autonomy.plan.max_actions = NaN)))).toContain("L01");
    expect(rules(broken((p) => (p.safety.geofence.x_min = NaN)))).toContain("L01");
    expect(rules(broken((p) => (p.capabilities.drive.params.distance_m.max = Infinity)))).toContain("L01");
  });
  it("lints an example of every kind, including refuse", () => {
    expect(rules(broken((p) => (p.examples[4].answer.reason_code = "whatever")))).toContain("L07");
  });
  it("reports a missing capability field as L01 with a path", () => {
    const issues = broken((p) => {
      delete p.capabilities.drive.timeout_s;
    });
    expect(issues[0]!.rule).toBe("L01");
    expect(issues[0]!.path).toBe("capabilities/drive");
  });
});

describe("rule by rule", () => {
  it("L02 catches a range with no room", () => {
    expect(rules(broken((p) => (p.capabilities.drive.params.distance_m.min = 3)))).toContain("L02");
    expect(rules(broken((p) => (p.sensors.distance_front_m.max = 0)))).toContain("L02");
    expect(rules(broken((p) => (p.safety.geofence.x_min = 9)))).toContain("L02");
    expect(rules(broken((p) => (p.safety.no_go_zones[0].y_min = 9)))).toContain("L02");
  });
  it("L02 catches plan limits that are not usable", () => {
    expect(rules(broken((p) => (p.autonomy.plan.max_actions = 0)))).toContain("L02");
    expect(rules(broken((p) => (p.autonomy.plan.max_repeat = 21)))).toContain("L02");
    expect(rules(broken((p) => (p.autonomy.plan.max_depth = 7)))).toContain("L02");
  });
  it("L03 catches a motion that names the wrong param", () => {
    expect(rules(broken((p) => (p.capabilities.drive.motion.by = "speed")))).toContain("L03");
    expect(rules(broken((p) => (p.capabilities.go_to.motion.target = "distance_m")))).toContain("L03");
    expect(rules(broken((p) => (p.capabilities.turn.motion.by = "angle")))).toContain("L03");
  });
  it("L04 catches sensors that do not exist or cannot be set", () => {
    expect(rules(broken((p) => (p.capabilities.grip.requires[0].sensor = "gripping")))).toContain("L04");
    expect(rules(broken((p) => (p.capabilities.grip.effects = { object_in_reach: true })))).toContain("L04");
    expect(rules(broken((p) => (p.capabilities.grip.effects = { holding: 3 })))).toContain("L04");
    expect(rules(broken((p) => (p.safety.stop_when[0].when.sensor = "sonar")))).toContain("L04");
  });
  it("L04 catches two stop rules with the same id", () => {
    expect(rules(broken((p) => (p.safety.stop_when[1].id = "obstacle")))).toContain("L04");
  });
  it("L04 catches a stop rule that can never fire", () => {
    const issues = broken((p) => (p.safety.stop_when[0].when.value = 0.16)); // the sensor never reads below its minimum
    expect(rules(issues)).toContain("L04");
    expect(issues.find((i) => i.rule === "L04")!.detail).toContain("never");
  });
  it("L05 catches an action name that does not exist", () => {
    expect(rules(broken((p) => (p.safety.stop_when[0].during = ["roll"])))).toContain("L05");
    expect(rules(broken((p) => (p.autonomy.command.confirm = ["roll"])))).toContain("L05");
    expect(rules(broken((p) => (p.autonomy.goal.forbid = ["roll"])))).toContain("L05");
    expect(rules(broken((p) => (p.sim.bindings = { roll: "wait" })))).toContain("L05");
  });
  it("L05 accepts the wildcard", () => {
    expect(lintPack({ ...raw(), autonomy: { ...pack.autonomy, command: { confirm: "*" } } }).filter((i) => i.rule === "L05")).toEqual([]);
  });
  it("L06 catches a goal plan longer than any plan may be", () => {
    expect(rules(broken((p) => (p.autonomy.goal.max_plan_actions = 13)))).toContain("L06");
  });
  it("L06 leaves whole-goal budgets alone", () => {
    expect(rules(broken((p) => (p.autonomy.goal.max_actions = 300)))).not.toContain("L06");
  });
  it("L07 catches an example that breaks the pack's own limits", () => {
    const issues = broken((p) => (p.examples[0].answer.steps[0].args.distance_m = 50));
    expect(rules(issues)).toContain("L07");
    expect(issues.find((i) => i.rule === "L07")!.detail).toContain("V05");
  });
  it("L07 leaves ask and refuse examples alone", () => {
    expect(rules(broken((p) => (p.examples[3].answer.question = "Што?")))).not.toContain("L07");
  });
  it("L08 compares the pack with what the driver reports", () => {
    const all = { capabilities: Object.keys(pack.capabilities), sensors: Object.keys(pack.sensors) };
    expect(lintDriver(pack, all)).toEqual([]);
    expect(rules(lintDriver(pack, { capabilities: ["drive"], sensors: all.sensors }))).toContain("L08");
    expect(rules(lintDriver(pack, { capabilities: all.capabilities, sensors: [] }))).toContain("L08");
    expect(rules(lintDriver(pack, {} as never))).toContain("L08");
  });
});

describe("parsePack", () => {
  it("throws PackError carrying the issues", () => {
    let caught: unknown;
    try {
      parsePack("pack: 1\nid: broken\n");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PackError);
    expect((caught as PackError).issues.length).toBeGreaterThan(0);
    expect(rules((caught as PackError).issues)).toContain("L01");
  });
  it("throws PackError on text that is not YAML", () => {
    expect(() => parsePack("a: b\n  c: [")).toThrow(PackError);
  });
  it("returns the same pack it linted", () => {
    const p: Pack = parsePack(yamlText);
    expect(p.title_mk).toBe("Училишен ровер");
  });
});

describe("vla mode", () => {
  it("needs autonomy.vla", () => {
    expect(rules(broken((p) => delete p.autonomy.vla))).toContain("L01");
  });
  it("shares one shape with goal, including the optional plan distance", () => {
    expect(lintPack({ ...raw(), autonomy: { ...pack.autonomy, goal: { ...pack.autonomy.goal, max_plan_distance_m: 1 } } })).toEqual([]);
    expect(rules(broken((p) => (p.autonomy.vla.max_plan_distance_m = 0)))).toContain("L01");
    expect(rules(broken((p) => delete p.autonomy.vla.send_image))).toContain("L01");
  });
  it("checks the camera numbers a vision model needs", () => {
    expect(rules(broken((p) => (p.camera.hfov_deg = 200)))).toContain("L01");
    expect(rules(broken((p) => (p.camera.hfov_deg = 0)))).toContain("L01");
    expect(rules(broken((p) => (p.camera.height_m = -1)))).toContain("L01");
    expect(lintPack(raw())).toEqual([]);
  });
  it("checks vla_notes is a list of lines", () => {
    expect(rules(broken((p) => (p.planner.vla_notes = "каде одам")))).toContain("L01");
  });
  it("L02 refuses vla without a camera frame", () => {
    expect(rules(broken((p) => (p.camera = null)))).toContain("L02");
    expect(rules(broken((p) => (p.autonomy.vla.send_image = false)))).toContain("L02");
    expect(rules(broken((p) => {
      p.camera = null;
      p.autonomy.vla.enabled = false;
    }))).not.toContain("L02");
  });
  it("L05 and L06 cover vla too", () => {
    expect(rules(broken((p) => (p.autonomy.vla.forbid = ["roll"])))).toContain("L05");
    expect(rules(broken((p) => (p.autonomy.vla.confirm = ["roll"])))).toContain("L05");
    expect(rules(broken((p) => (p.autonomy.vla.max_plan_actions = 13)))).toContain("L06");
  });
});

