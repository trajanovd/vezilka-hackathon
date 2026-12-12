import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evalCond } from "../src/core/cond.ts";
import { grow, insideBy, insideRect, outsideBy, segmentHitsRect } from "../src/core/geometry.ts";
import { parsePack } from "../src/core/pack.ts";
import type { Ctx, Observation, Pack, PlanDoc, Rect, Verdict } from "../src/core/types.ts";
import { validate } from "../src/core/validator.ts";

const pack: Pack = parsePack(readFileSync(new URL("../packs/classroom-rover.yaml", import.meta.url), "utf8"));

const obsAt = (x: number, y: number, heading_deg: number, over: Partial<Observation> = {}): Observation => ({
  t: 1000,
  sensors: { distance_front_m: 1.5, holding: false, object_in_reach: false, bumper: false, battery_pct: 90 },
  pose: { x, y, heading_deg },
  entities: [],
  ...over,
});

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  pack,
  mode: "command",
  obs: obsAt(0.5, 0.5, 0),
  left: { actions: 99, distance_m: 99 },
  ...over,
});

const plan = (steps: unknown[], say = "Добро."): unknown => ({ v: 1, kind: "plan", say, steps });
const drive = (d: number) => ({ op: "do", action: "drive", args: { distance_m: d } });
const rules = (v: Verdict) => v.violations.map((x) => x.rule);

describe("geometry", () => {
  const r: Rect = { x_min: 0, x_max: 2, y_min: 0, y_max: 1 };
  it("insideRect includes the border", () => {
    expect(insideRect(r, 1, 0.5)).toBe(true);
    expect(insideRect(r, 2, 1)).toBe(true);
    expect(insideRect(r, 2.0001, 0.5)).toBe(false);
    expect(insideRect(r, NaN, 0.5)).toBe(false);
  });
  it("grow expands on all four sides", () => {
    expect(grow(r, 0.5)).toEqual({ x_min: -0.5, x_max: 2.5, y_min: -0.5, y_max: 1.5 });
  });
  it("segmentHitsRect finds crossings, misses and touches", () => {
    expect(segmentHitsRect(-1, 0.5, 3, 0.5, r)).toBe(true); // straight through
    expect(segmentHitsRect(0.5, 0.5, 1.5, 0.5, r)).toBe(true); // fully inside
    expect(segmentHitsRect(-1, 2, 3, 2, r)).toBe(false); // passes above
    expect(segmentHitsRect(-1, -1, -1, 2, r)).toBe(false); // parallel outside
    expect(segmentHitsRect(2, 1, 5, 5, r)).toBe(true); // touches the corner
    expect(segmentHitsRect(0.5, 0.5, 0.5, 0.5, r)).toBe(true); // degenerate, inside
    expect(segmentHitsRect(5, 5, 5, 5, r)).toBe(false); // degenerate, outside
  });
  it("outsideBy and insideBy are zero on the other side", () => {
    expect(outsideBy(r, 1, 0.5)).toBe(0);
    expect(outsideBy(r, 5, 0.5)).toBeCloseTo(3);
    expect(outsideBy(r, 3, 2)).toBeCloseTo(Math.hypot(1, 1));
    expect(insideBy(r, 5, 0.5)).toBe(0);
    expect(insideBy(r, 1, 0.25)).toBeCloseTo(0.25);
    expect(insideBy(r, 0.1, 0.5)).toBeCloseTo(0.1);
  });
});

describe("evalCond", () => {
  const sensors = { distance_front_m: 1.5, holding: false, mode: "idle", broken: null };
  it("compares numbers", () => {
    expect(evalCond({ sensor: "distance_front_m", cmp: "<", value: 2 }, sensors)).toBe(true);
    expect(evalCond({ sensor: "distance_front_m", cmp: ">=", value: 2 }, sensors)).toBe(false);
  });
  it("compares equality on booleans and strings", () => {
    expect(evalCond({ sensor: "holding", cmp: "==", value: false }, sensors)).toBe(true);
    expect(evalCond({ sensor: "holding", cmp: "!=", value: false }, sensors)).toBe(false);
    expect(evalCond({ sensor: "mode", cmp: "==", value: "idle" }, sensors)).toBe(true);
  });
  it("is null when it cannot tell", () => {
    expect(evalCond({ sensor: "missing", cmp: "==", value: 1 }, sensors)).toBe(null);
    expect(evalCond({ sensor: "broken", cmp: "==", value: 1 }, sensors)).toBe(null);
    expect(evalCond({ sensor: "holding", cmp: "<", value: 1 }, sensors)).toBe(null); // ordering on a boolean
    expect(evalCond({ sensor: "holding", cmp: "==", value: "false" }, sensors)).toBe(null); // type mismatch
    expect(evalCond({ sensor: "distance_front_m", cmp: "==", value: true }, sensors)).toBe(null);
    expect(evalCond({ sensor: "nan", cmp: "<", value: 1 }, { nan: NaN })).toBe(null);
    expect(evalCond({ sensor: "nan", cmp: "!=", value: 1 }, { nan: NaN })).toBe(null);
  });
});

describe("section 3.2 examples", () => {
  it("sequence: 2 actions, 1.0 m", () => {
    const v = validate(plan([drive(1.0), { op: "do", action: "turn", args: { angle_deg: 90 } }]), ctx());
    expect(v.ok).toBe(true);
    expect(v.worst).toEqual({ actions: 2, distance_m: 1.0 });
  });
  it("condition: 1 action, 0.5 m (the costlier branch)", () => {
    const v = validate(
      plan([
        {
          op: "if",
          cond: { sensor: "distance_front_m", cmp: "<", value: 0.5 },
          then: [{ op: "do", action: "turn", args: { angle_deg: -90 } }],
          else: [drive(0.5)],
        },
      ]),
      ctx(),
    );
    expect(v.violations).toEqual([]);
    expect(v.worst).toEqual({ actions: 1, distance_m: 0.5 });
  });
  it("bounded loop: 10 actions, 2.0 m whatever the sensor says", () => {
    const v = validate(
      plan([
        {
          op: "repeat",
          times: 10,
          until: { sensor: "distance_front_m", cmp: "<", value: 0.3 },
          body: [drive(0.2)],
        },
      ]),
      ctx(),
    );
    expect(v.ok).toBe(true);
    expect(v.worst).toEqual({ actions: 10, distance_m: 2.0 });
  });
  it("ask and refuse are always ok", () => {
    expect(validate({ v: 1, kind: "ask", question: "Која коцка?" }, ctx()).ok).toBe(true);
    expect(validate({ v: 1, kind: "refuse", reason_code: "out_of_range", say: "Не можам." }, ctx()).ok).toBe(true);
    expect(validate({ v: 1, kind: "ask", question: "Која коцка?" }, ctx({ mode: "goal" })).ok).toBe(true);
  });
});

describe("one violation per mistake", () => {
  it("drive 50 m is exactly one V05 with worst 1 action, 50 m", () => {
    const v = validate(plan([drive(50)]), ctx());
    expect(v.violations).toHaveLength(1);
    expect(v.violations[0]!.rule).toBe("V05");
    expect(v.violations[0]!.path).toBe("steps/0");
    expect(v.worst).toEqual({ actions: 1, distance_m: 50 });
  });
});

const withEntities = () =>
  ctx({
    obs: obsAt(0.5, 0.5, 0, {
      entities: [{ id: "red_cube", kind: "object", name_mk: "црвена коцка", x: 1.5, y: 0.5 }],
    }),
  });

describe("every rule rejects", () => {
  const forbidPack = (): Pack => {
    const p = structuredClone(pack);
    p.autonomy.goal.forbid = ["drive"];
    return p;
  };
  const cases: [string, unknown, Ctx][] = [
    ["V01", { v: 1, kind: "plan", say: "x" }, ctx()],
    ["V01", { kind: "plan", say: "x", steps: [drive(1)] }, ctx()],
    ["V01", "not json at all", ctx()],
    ["V02", plan([{ op: "do", action: "fly", args: {} }]), ctx()],
    ["V02", plan([{ op: "do", action: "constructor", args: {} }]), ctx()],
    ["V03", plan([{ op: "do", action: "drive", args: {} }]), ctx()],
    ["V03", plan([{ op: "do", action: "drive", args: { distance_m: 1, speed: 2 } }]), ctx()],
    ["V04", plan([{ op: "do", action: "drive", args: { distance_m: "1" } }]), ctx()],
    ["V04", plan([{ op: "do", action: "drive", args: { distance_m: null } }]), ctx()],
    ["V05", plan([drive(50)]), ctx()],
    ["V05", plan([{ op: "do", action: "say", args: { text: "м".repeat(121) } }]), ctx()],
    ["V06", plan([{ op: "if", cond: { sensor: "temperature", cmp: "<", value: 1 }, then: [drive(1)], else: [] }]), ctx()],
    ["V06", plan([{ op: "if", cond: { sensor: "toString", cmp: "<", value: 1 }, then: [drive(1)], else: [] }]), ctx()],
    ["V07", plan([{ op: "if", cond: { sensor: "holding", cmp: "<", value: 1 }, then: [drive(1)], else: [] }]), ctx()],
    ["V07", plan([{ op: "if", cond: { sensor: "distance_front_m", cmp: "<", value: 99 }, then: [drive(1)], else: [] }]), ctx()],
    ["V08", plan([{ op: "do", action: "go_to", args: { target: "blue_cube" } }]), withEntities()],
    // furniture is in the observation so that the model can plan around it, not to be driven to
    [
      "V08",
      plan([{ op: "do", action: "go_to", args: { target: "desk_1" } }]),
      ctx({ obs: { ...obsAt(0.5, 0.5, 0), entities: [{ id: "desk_1", kind: "obstacle", name_mk: "клупа", x: 1.5, y: 1.5, w_m: 0.6, d_m: 0.4 }] } }),
    ],
    ["V09", plan([{ op: "repeat", times: 11, body: [drive(0.05)] }]), ctx()],
    [
      "V10",
      plan([
        { op: "repeat", times: 2, body: [{ op: "repeat", times: 2, body: [{ op: "repeat", times: 2, body: [drive(0.05)] }] }] },
      ]),
      ctx(),
    ],
    ["V11", plan(Array.from({ length: 13 }, () => drive(0.05))), ctx()],
    ["V12", plan(Array.from({ length: 12 }, () => drive(2))), ctx()],
    ["V13", plan([drive(1)]), ctx({ pack: forbidPack(), mode: "goal" })],
    ["V13", { v: 1, kind: "done", say: "Готово." }, ctx()],
    ["V14", plan([{ op: "do", action: "release", args: {} }]), ctx()],
    ["V15", plan([{ op: "repeat", times: 4, body: [drive(1.5)] }]), ctx()],
    ["V16", plan([drive(2)]), ctx({ obs: obsAt(0.9, 2.5, 0) })],
  ];
  for (const [rule, doc, c] of cases) {
    it(rule + " rejects " + JSON.stringify(doc).slice(0, 70), () => {
      const v = validate(doc, c);
      expect(v.ok).toBe(false);
      expect(rules(v)).toContain(rule);
    });
  }
});

describe("every rule accepts the legal version", () => {
  const cases: [string, unknown, Ctx][] = [
    ["plain sequence", plan([drive(1), { op: "do", action: "turn", args: { angle_deg: -90 } }]), ctx()],
    ["string param at the limit", plan([{ op: "do", action: "say", args: { text: "м".repeat(120) } }]), ctx()],
    ["entity that is visible", plan([{ op: "do", action: "go_to", args: { target: "red_cube" } }]), withEntities()],
    ["repeat at the limit", plan([{ op: "repeat", times: 10, body: [drive(0.05)] }]), ctx()],
    ["depth at the limit", plan([{ op: "repeat", times: 2, body: [{ op: "if", cond: { sensor: "holding", cmp: "==", value: true }, then: [{ op: "do", action: "release", args: {} }], else: [drive(0.05)] }] }]), ctx()],
    ["grip with nothing held", plan([{ op: "do", action: "grip", args: {} }]), ctx()],
    ["done in goal mode", { v: 1, kind: "done", say: "Готово." }, ctx({ mode: "goal" })],
    ["narrowed release", plan([{ op: "if", cond: { sensor: "holding", cmp: "==", value: true }, then: [{ op: "do", action: "release", args: {} }], else: [] }]), ctx()],
    ["12 actions", plan(Array.from({ length: 12 }, () => drive(0.05))), ctx()],
    ["10 x 0.2 m is exactly 2.0 m", plan([{ op: "repeat", times: 10, body: [drive(0.2)] }]), ctx()],
  ];
  for (const [name, doc, c] of cases) {
    it("accepts " + name, () => {
      const v = validate(doc, c);
      expect(v.violations).toEqual([]);
      expect(v.ok).toBe(true);
    });
  }
});

describe("details that matter", () => {
  it("release with nothing held is V14 at steps/0 with the pack's own sentence", () => {
    const v = validate(plan([{ op: "do", action: "release", args: {} }]), ctx());
    expect(v.violations).toHaveLength(1);
    expect(v.violations[0]).toMatchObject({
      rule: "V14",
      path: "steps/0",
      message_mk: "Не држам ништо, па нема што да пуштам.",
    });
  });
  it("exactly 12 actions pass and 13 fail", () => {
    expect(validate(plan(Array.from({ length: 12 }, () => drive(0.05))), ctx()).ok).toBe(true);
    const v = validate(plan(Array.from({ length: 13 }, () => drive(0.05))), ctx());
    expect(rules(v)).toEqual(["V11"]);
  });
  it("4 x drive 1.5 m from (0.5, 0.5, 0) is rejected by the fence or the budget", () => {
    const v = validate(plan([{ op: "repeat", times: 4, body: [drive(1.5)] }]), ctx());
    expect(v.ok).toBe(false);
    expect(rules(v).some((r) => r === "V15" || r === "V12")).toBe(true);
  });
  it("a drive with both ends outside the zone still hits it", () => {
    const v = validate(plan([drive(2)]), ctx({ obs: obsAt(0.9, 2.5, 0) }));
    expect(rules(v)).toContain("V16");
    expect(v.violations.find((x) => x.rule === "V16")!.message_mk).toContain("Катедра");
  });
  it("an until loop is accepted even when a late pass would leave the fence", () => {
    const v = validate(
      plan([
        { op: "repeat", times: 10, until: { sensor: "distance_front_m", cmp: "<", value: 0.3 }, body: [drive(0.2)] },
      ]),
      ctx({ obs: obsAt(3.0, 0.5, 0) }),
    );
    expect(v.ok).toBe(true);
    expect(v.skipped).toContain("V15");
  });
  it("violations are capped at 10", () => {
    const v = validate(plan(Array.from({ length: 12 }, () => ({ op: "do", action: "fly", args: {} }))), ctx());
    expect(v.violations).toHaveLength(10);
  });
  it("skips what it cannot check without an observation", () => {
    const v = validate(plan([{ op: "do", action: "go_to", args: { target: "red_cube" } }]), ctx({ obs: null }));
    expect(v.ok).toBe(true);
    expect(v.skipped).toEqual(expect.arrayContaining(["V08", "V14", "V15", "V16"]));
  });
  it("fills the trace with one entry per do step", () => {
    const v = validate(plan([drive(1), { op: "do", action: "turn", args: { angle_deg: 90 } }, drive(0.5)]), ctx());
    expect(v.trace).toHaveLength(3);
    expect(v.trace[0]!.pose).toMatchObject({ x: 1.5, y: 0.5, heading_deg: 0 });
    expect(v.trace[2]!.pose).toMatchObject({ x: 1.5, y: 1.0, heading_deg: 90 });
    expect(v.trace.every((t) => t.ok)).toBe(true);
  });
  it("traces both arms of an if", () => {
    const v = validate(
      plan([
        {
          op: "if",
          cond: { sensor: "distance_front_m", cmp: "<", value: 0.5 },
          then: [{ op: "do", action: "turn", args: { angle_deg: -90 } }],
          else: [drive(0.5)],
        },
      ]),
      ctx(),
    );
    expect(v.trace.map((t) => t.path)).toEqual(["steps/0/then/0", "steps/0/else/0"]);
  });
  it("goal mode uses the tighter of the plan, goal and session limits", () => {
    const v = validate(plan([drive(0.05), drive(0.05), drive(0.05), drive(0.05), drive(0.05)]), ctx({ mode: "goal" }));
    expect(rules(v)).toEqual(["V11"]); // goal.max_plan_actions is 4
    const w = validate(plan([drive(0.05), drive(0.05)]), ctx({ mode: "goal", left: { actions: 1, distance_m: 99 } }));
    expect(rules(w)).toEqual(["V11"]);
  });
  it("never mutates its input", () => {
    const doc = plan([drive(1), { op: "repeat", times: 3, body: [drive(0.2)] }]);
    const before = structuredClone(doc);
    const c = ctx();
    const ctxBefore = structuredClone({ mode: c.mode, obs: c.obs, left: c.left });
    validate(doc, c);
    expect(doc).toEqual(before);
    expect({ mode: c.mode, obs: c.obs, left: c.left }).toEqual(ctxBefore);
  });
  it("rejects a hostile document quickly", () => {
    const deep = (n: number): unknown =>
      n === 0 ? drive(0.05) : { op: "repeat", times: 20, body: [deep(n - 1)] };
    const started = Date.now();
    const v = validate(plan([deep(6)]), ctx());
    expect(v.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(100);
  });
  it("V01 detail is one short sentence, not an anyOf dump", () => {
    const v = validate({ v: 1, kind: "plan", say: "x", steps: [{ op: "do", action: "drive" }] }, ctx());
    expect(rules(v)).toEqual(["V01"]);
    expect(v.violations[0]!.detail.length).toBeLessThan(120);
    expect(v.violations[0]!.detail).toContain("args");
  });
});

describe("goto and hostile names", () => {
  const seeing = (x: number, y: number, ex: number, ey: number) =>
    ctx({
      obs: obsAt(x, y, 0, { entities: [{ id: "red_cube", kind: "object", name_mk: "црвена коцка", x: ex, y: ey }] }),
    });
  const goTo = { op: "do", action: "go_to", args: { target: "red_cube" } };

  it("traces the entity position and then loses the heading", () => {
    const v = validate(plan([goTo, drive(0.5)]), seeing(0.5, 0.5, 1.5, 0.5));
    expect(v.ok).toBe(true);
    expect(v.worst).toEqual({ actions: 2, distance_m: 1.5 });
    expect(v.trace[0]!.pose).toMatchObject({ x: 1.5, y: 0.5, heading_deg: 0 });
    expect(v.trace[1]!.pose).toBe("unknown");
    expect(v.skipped).toContain("V15"); // the heading after a goto is not predictable
  });
  it("rejects a goto that would cross the teacher's desk", () => {
    const v = validate(plan([goTo]), seeing(0.9, 2.5, 2.0, 2.5));
    expect(rules(v)).toContain("V16");
    expect(v.trace[0]!.ok).toBe(false);
  });
  it("rejects a goto to an entity further than the action reaches", () => {
    const v = validate(plan([goTo]), seeing(0.5, 0.5, 5.0, 4.0)); // 5.7 m away, go_to reaches 4.5 m
    expect(rules(v)).toEqual(["V05"]);
  });
  it("rejects a prototype name used as a parameter", () => {
    const doc = JSON.parse('{"v":1,"kind":"plan","say":"x","steps":[{"op":"do","action":"drive","args":{"distance_m":1,"__proto__":2}}]}');
    expect(rules(validate(doc, ctx()))).toContain("V03");
  });
  it("rejects a non-finite number in a plan that did not come from JSON", () => {
    const v = validate(plan([{ op: "do", action: "drive", args: { distance_m: Number.POSITIVE_INFINITY } }]), ctx());
    expect(v.ok).toBe(false);
    expect(Number.isFinite(v.worst.distance_m)).toBe(true);
  });
});


describe("budgets and hostile shapes", () => {
  it("reports V12 on its own when the path stays inside the fence", () => {
    const turn = { op: "do", action: "turn", args: { angle_deg: 180 } };
    const v = validate(plan([drive(2), turn, drive(2), turn, drive(2), turn, drive(2), turn, drive(2)]), ctx());
    expect(rules(v)).toEqual(["V12"]);
    expect(v.worst).toEqual({ actions: 9, distance_m: 10 });
  });
  it("rejects twenty levels of twenty repeats quickly", () => {
    let body: unknown = drive(0.05);
    for (let i = 0; i < 20; i++) body = { op: "repeat", times: 20, body: [body] };
    const started = Date.now();
    const v = validate(plan([body]), ctx());
    expect(v.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(100);
  });
  it("keeps the position in the trace after a goto", () => {
    const seen = ctx({
      obs: obsAt(0.5, 0.5, 0, { entities: [{ id: "red_cube", kind: "object", name_mk: "црвена коцка", x: 1.5, y: 0.5 }] }),
    });
    const v = validate(plan([{ op: "do", action: "go_to", args: { target: "red_cube" } }, { op: "do", action: "grip", args: {} }]), seen);
    expect(v.ok).toBe(true);
    expect(v.trace[1]!.pose).toMatchObject({ x: 1.5, y: 0.5 });
  });
  const goTo2 = { op: "do", action: "go_to", args: { target: "red_cube" } };
  const polar = { id: "red_cube", kind: "object", name_mk: "коцка", distance_m: 0.5, bearing_deg: 0 };
  it("turns a reported bearing into a world position once, from the observed pose", () => {
    const seen = ctx({ obs: obsAt(0.5, 0.5, 0, { entities: [polar] }) });
    const v = validate(plan([drive(0.5), goTo2]), seen);
    expect(v.ok).toBe(true);
    expect(v.worst.distance_m).toBeCloseTo(0.5); // the drive already arrives at the cube
    expect(v.trace[1]!.pose).toMatchObject({ x: 1.0, y: 0.5 });
  });
  it("charges the full reach for a goto it cannot place, once something has moved", () => {
    const blind = ctx({ obs: obsAt(0, 0, 0, { pose: null, entities: [polar] }) });
    const v = validate(plan([drive(0.5), goTo2]), blind);
    expect(v.worst.distance_m).toBeCloseTo(5.0); // 0.5 driven plus go_to's whole 4.5 m reach
    expect(v.skipped).toEqual(expect.arrayContaining(["V15", "V16"]));
  });
});


describe("vla mode", () => {
  const vla = (over: Partial<Ctx> = {}) => ctx({ mode: "vla", ...over });
  it("allows the two small steps the loop is for", () => {
    const v = validate(plan([{ op: "do", action: "turn", args: { angle_deg: 15 } }, drive(0.2)]), vla());
    expect(v.violations).toEqual([]);
  });
  it("uses vla.max_plan_actions, not the goal or plan limit", () => {
    const v = validate(plan([drive(0.2), drive(0.2), drive(0.2), drive(0.2)]), vla());
    expect(rules(v)).toEqual(["V11"]);
  });
  it("takes forbid from vla, and leaves goal alone", () => {
    const seeing = {
      obs: obsAt(0.5, 0.5, 0, { entities: [{ id: "red_cube", kind: "object", name_mk: "коцка", x: 1.5, y: 0.5 }] }),
    };
    const goTo = { op: "do", action: "go_to", args: { target: "red_cube" } };
    expect(rules(validate(plan([goTo]), vla(seeing)))).toContain("V13");
    expect(validate(plan([goTo]), ctx({ mode: "goal", ...seeing })).ok).toBe(true);
  });
  it("takes only a flat list of do steps", () => {
    const v = validate(
      plan([{ op: "repeat", times: 2, body: [drive(0.2)] }]),
      vla(),
    );
    expect(rules(v)).toContain("V10");
    expect(v.violations.find((x) => x.rule === "V10")!.detail).toBe("only do steps are allowed in vla mode");
    const w = validate(
      plan([{ op: "if", cond: { sensor: "holding", cmp: "==", value: true }, then: [{ op: "do", action: "release", args: {} }], else: [] }]),
      vla(),
    );
    expect(rules(w)).toContain("V10");
  });
  it("accepts done and keeps the cycle's distance budget", () => {
    expect(validate({ v: 1, kind: "done", say: "Готово." }, vla()).ok).toBe(true);
    const v = validate(plan([drive(0.5), drive(0.5)]), vla({ left: { actions: 99, distance_m: 0.6 } }));
    expect(rules(v)).toEqual(["V12"]);
  });
});

