import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { verifyLog } from "../src/core/audit.ts";
import { runPlan } from "../src/core/executor.ts";
import type { ExecDeps } from "../src/core/executor.ts";
import { parsePack } from "../src/core/pack.ts";
import { createSession } from "../src/core/session.ts";
import type {
  AuditRecord,
  Emit,
  Entity,
  Event,
  EventType,
  Image,
  Mode,
  Pack,
  Plan,
  PlanInput,
  Pose,
  RequestPlan,
  Scalar,
  Step,
  Verdict,
} from "../src/core/types.ts";
import { createFake, manualClock } from "./fake-driver.ts";
import type { Beat, Fake } from "./fake-driver.ts";

const basePack = parsePack(readFileSync(new URL("../packs/classroom-rover.yaml", import.meta.url), "utf8"));
const reportedFor = (pack: Pack) => ({
  capabilities: Object.keys(pack.capabilities),
  sensors: Object.keys(pack.sensors),
});
const clonePack = (): Pack => structuredClone(basePack);

const ACCEPTED: Verdict = { ok: true, violations: [], worst: { actions: 0, distance_m: 0 }, trace: [], skipped: [] };
const SENSORS = { distance_front_m: 3.3, holding: false, object_in_reach: false, bumper: false, battery_pct: 87 };
const doStep = (action: string, args: Record<string, Scalar> = {}): Step => ({ op: "do", action, args });
const planOf = (...steps: Step[]): Plan => ({ v: 1, kind: "plan", say: "ок", steps });

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(what: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (what()) return;
    await tick();
  }
  throw new Error(`timed out waiting for ${label}`);
}

type Seen = { type: EventType; data: Record<string, unknown> };

/** An executor on a scripted driver, with no planner and no session. */
function stage(o: {
  pack?: Pack;
  mode?: Mode;
  sensors?: Record<string, Scalar | null>;
  pose?: Pose | null;
  entities?: Entity[];
  beats?: Beat[];
  limits?: ExecDeps["limits"];
  confirm?: boolean;
  watchdogMs?: number;
} = {}) {
  const pack = o.pack ?? basePack;
  const clock = manualClock(10_000);
  const fake = createFake({
    clock,
    reported: reportedFor(pack),
    sensors: o.sensors ?? { ...SENSORS },
    pose: o.pose === undefined ? { x: 1, y: 1, heading_deg: 0 } : o.pose,
    entities: o.entities ?? [],
    beats: o.beats ?? [],
  });
  const events: Seen[] = [];
  let estopped = false;
  const gate = deferred<void>();
  const deps: ExecDeps = {
    pack,
    mode: o.mode ?? "command",
    driver: fake,
    clock,
    emit: ((type: EventType, data: Record<string, unknown>) => events.push({ type, data })) as Emit,
    usage: { actions: 0, distance_m: 0 },
    limits: o.limits ?? { actions: 12, distance_m: 8, max_time_ms: null },
    timeFrom: clock.now(),
    estopped: () => estopped,
    estopFired: () => gate.promise,
    askConfirm: async () => o.confirm !== false,
    watchdogMs: o.watchdogMs ?? 5,
    stopWaitMs: 50,
  };
  return {
    pack,
    clock,
    fake,
    events,
    deps,
    estop() {
      estopped = true;
      gate.resolve();
    },
    types: () => events.map((e) => e.type),
    of: (t: EventType) => events.filter((e) => e.type === t).map((e) => e.data),
    paths: () => events.filter((e) => e.type === "step.start").map((e) => e.data["path"] as string),
  };
}

describe("executor walks the plan", () => {
  test("do steps run in order, once each", async () => {
    const s = stage();
    const out = await runPlan(planOf(doStep("drive", { distance_m: 0.5 }), doStep("turn", { angle_deg: 90 }), doStep("wait", { seconds: 1 })), ACCEPTED, s.deps);
    expect(out.status).toBe("completed");
    expect(s.paths()).toEqual(["steps/0", "steps/1", "steps/2"]);
    expect(out.actions).toBe(3);
    expect(s.of("plan.end")[0]).toMatchObject({ status: "completed", rule: null, actions: 3 });
    expect(s.fake.calls.filter((c) => c.startsWith("start:")).length).toBe(3);
  });

  test("if takes the else branch and reports the reading", async () => {
    const s = stage();
    const step: Step = {
      op: "if",
      cond: { sensor: "holding", cmp: "==", value: true },
      then: [doStep("release")],
      else: [doStep("turn", { angle_deg: 10 })],
    };
    const out = await runPlan(planOf(step), ACCEPTED, s.deps);
    expect(out.status).toBe("completed");
    expect(s.of("branch")[0]).toMatchObject({ path: "steps/0", value: false, taken: "else" });
    expect(s.paths()).toEqual(["steps/0/else/0"]);
  });

  test("repeat runs every pass, and until ends it early", async () => {
    const all = stage();
    const body = [doStep("turn", { angle_deg: 10 })];
    await runPlan(planOf({ op: "repeat", times: 3, until: { sensor: "holding", cmp: "==", value: true }, body }), ACCEPTED, all.deps);
    expect(all.of("loop")).toEqual([
      { path: "steps/0", pass: 1, of: 3, until_met: false },
      { path: "steps/0", pass: 2, of: 3, until_met: false },
      { path: "steps/0", pass: 3, of: 3, until_met: false },
    ]);
    expect(all.paths()).toEqual(["steps/0/body/0", "steps/0/body/0", "steps/0/body/0"]);

    const early = stage({ beats: [{ sensors: { holding: true } }] });
    await runPlan(planOf({ op: "repeat", times: 3, until: { sensor: "holding", cmp: "==", value: true }, body }), ACCEPTED, early.deps);
    expect(early.of("loop")).toEqual([
      { path: "steps/0", pass: 1, of: 3, until_met: false },
      { path: "steps/0", pass: 2, of: 3, until_met: true },
    ]);
    expect(early.paths()).toEqual(["steps/0/body/0"]);
  });

  test("a missing reading in a condition stops with R09 and picks no branch", async () => {
    const s = stage({ sensors: { ...SENSORS, holding: null } });
    const step: Step = {
      op: "if",
      cond: { sensor: "holding", cmp: "==", value: true },
      then: [doStep("release")],
      else: [doStep("turn", { angle_deg: 10 })],
    };
    const out = await runPlan(planOf(step), ACCEPTED, s.deps);
    expect(out.status).toBe("aborted");
    expect(out.stop).toMatchObject({ rule: "R09", fatal: true });
    expect(s.types()).not.toContain("branch");
    expect(s.types()).not.toContain("step.start");
    expect(s.fake.stops).toBeGreaterThan(0);
  });

  test("a plan with no accepting verdict never reaches the driver", async () => {
    const s = stage();
    const bad: Verdict = { ...ACCEPTED, ok: false };
    await expect(runPlan(planOf(doStep("turn", { angle_deg: 10 })), bad, s.deps)).rejects.toThrow(/verdict/);
    expect(s.fake.calls).toEqual([]);
  });
});

describe("every shield rule stops the robot and ends the plan", () => {
  const twoSteps = planOf(doStep("drive", { distance_m: 0.3 }), doStep("turn", { angle_deg: 10 }));

  async function expectStop(
    s: ReturnType<typeof stage>,
    plan: Plan,
    rule: string,
    extra?: Partial<{ fatal: boolean; stop_id: string | null; message_mk: string }>,
  ) {
    const out = await runPlan(plan, ACCEPTED, s.deps);
    expect(out.status).toBe("aborted");
    expect(out.stop?.rule).toBe(rule);
    if (extra) expect(out.stop).toMatchObject(extra);
    expect(s.fake.stops).toBeGreaterThan(0);
    expect(s.of("plan.end")[0]).toMatchObject({ status: "aborted", rule });
    // the rest of the plan is never skipped and carried on
    expect(s.paths()).not.toContain("steps/1");
    return out;
  }

  test("R01 estop latched before a step", async () => {
    const s = stage();
    s.estop();
    await expectStop(s, twoSteps, "R01", { fatal: true });
    // the stop button announces itself: the executor must not emit a second shield.stop
    expect(s.types()).not.toContain("shield.stop");
  });

  test("R02 a requires condition is false", async () => {
    const s = stage();
    await expectStop(s, planOf(doStep("grip"), doStep("turn", { angle_deg: 10 })), "R02", {
      fatal: false,
      message_mk: "Нема предмет на дофат пред мене.",
    });
    expect(s.of("shield.stop")[0]).toMatchObject({ rule: "R02" });
  });

  test("R02 an entity the plan names is gone", async () => {
    const s = stage();
    await expectStop(s, planOf(doStep("go_to", { target: "red_cube" }), doStep("turn", { angle_deg: 10 })), "R02");
  });

  test("R03 a stop_when rule fires at a tick, with its own id and fatality", async () => {
    const s = stage({ beats: [{ state: "running", sensors: { distance_front_m: 0.1 } }] });
    await expectStop(s, twoSteps, "R03", { stop_id: "obstacle", fatal: false });
    const fatal = stage({ beats: [{ state: "running", sensors: { bumper: true } }] });
    await expectStop(fatal, twoSteps, "R03", { stop_id: "bumper", fatal: true });
  });

  test("R04 a translate that would end outside the geofence", async () => {
    const s = stage({ pose: { x: 3.6, y: 1, heading_deg: 0 } });
    await expectStop(s, planOf(doStep("drive", { distance_m: 0.5 }), doStep("turn", { angle_deg: 10 })), "R04");
    expect(s.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);
  });

  test("R04 a pose that drifts further out than it started", async () => {
    const s = stage({ pose: { x: 3.0, y: 1, heading_deg: 0 }, beats: [{ state: "running", pose: { x: 3.8, y: 1, heading_deg: 0 } }] });
    await expectStop(s, twoSteps, "R04");
  });

  test("R04 lets a robot already outside drive back in", async () => {
    const s = stage({ pose: { x: 3.9, y: 1, heading_deg: 180 }, beats: [{ state: "done", pose: { x: 3.6, y: 1, heading_deg: 180 } }] });
    const out = await runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps);
    expect(out.status).toBe("completed");
  });

  test("R05 the step outlived its timeout", async () => {
    const s = stage({ beats: [{ state: "running", advance: 13_000 }] });
    await expectStop(s, twoSteps, "R05", { fatal: false });
    expect(s.of("shield.stop")[0]?.["message_mk"]).toContain("вози напред");
  });

  test("R06 the action budget is used up", async () => {
    const s = stage({ limits: { actions: 1, distance_m: 8, max_time_ms: null } });
    const out = await expectStop(s, twoSteps, "R06");
    expect(out.actions).toBe(1);
  });

  test("R07 the time budget is used up, in goal mode only", async () => {
    const s = stage({ mode: "goal", limits: { actions: 12, distance_m: 8, max_time_ms: 1000 }, beats: [{ state: "running", advance: 2000 }] });
    await expectStop(s, twoSteps, "R07");
    const command = stage({ beats: [{ state: "running", advance: 2000 }, { state: "done" }] });
    const out = await runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, command.deps);
    expect(out.status).toBe("completed");
  });

  test("R08 the distance budget is used up, and the stopped step still counts", async () => {
    const s = stage({
      limits: { actions: 12, distance_m: 0.1, max_time_ms: null },
      beats: [{ state: "running", pose: { x: 1.5, y: 1, heading_deg: 0 } }],
    });
    const out = await expectStop(s, twoSteps, "R08");
    expect(out.actions).toBe(1);
    expect(out.distance_m).toBeCloseTo(0.5, 6);
  });

  test("R09 the observation is already stale", async () => {
    const s = stage();
    s.fake.staleBy = 1000;
    await expectStop(s, twoSteps, "R09", { fatal: true });
    expect(s.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);
  });

  test("R10 the person declines the action", async () => {
    const s = stage({ confirm: false, pack: (() => { const p = clonePack(); p.autonomy.command.confirm = ["drive"]; return p; })() });
    await expectStop(s, twoSteps, "R10", { fatal: false });
    expect(s.of("shield.stop")[0]?.["message_mk"]).toContain("вози напред");
  });

  test("R11 the driver throws; R13 the robot says the action failed", async () => {
    const s = stage();
    s.fake.fail.add("start");
    await expectStop(s, twoSteps, "R11", { fatal: true });
    const failed = stage({ beats: [{ state: "failed", error: "motor" }] });
    await expectStop(failed, twoSteps, "R13", { fatal: false });
  });

  test("R12 a translate into a grown no-go zone, and a tick that goes deeper", async () => {
    const pre = stage({ pose: { x: 2, y: 1.8, heading_deg: 90 } });
    await expectStop(pre, planOf(doStep("drive", { distance_m: 0.4 }), doStep("turn", { angle_deg: 10 })), "R12", { fatal: false });
    expect(pre.of("shield.stop")[0]?.["message_mk"]).toContain("Катедра");

    const atTick = stage({
      pose: { x: 2, y: 1.9, heading_deg: 90 },
      beats: [{ state: "running", pose: { x: 2, y: 2.2, heading_deg: 90 } }],
    });
    await expectStop(atTick, planOf(doStep("drive", { distance_m: 0.1 }), doStep("turn", { angle_deg: 10 })), "R12");
  });

  test("R12 lets a robot inside a zone leave it", async () => {
    const s = stage({ pose: { x: 2, y: 2.2, heading_deg: 270 }, beats: [{ state: "done", pose: { x: 2, y: 1.9, heading_deg: 270 } }] });
    const out = await runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps);
    expect(out.status).toBe("completed");
  });
});

describe("the executor never hangs on the driver", () => {
  test("estop ends a tick that never resolves", async () => {
    const s = stage({ beats: [{ hang: true }] });
    const run = runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps);
    await until(() => s.fake.calls.includes("tick"), "the tick call");
    s.estop();
    const out = await run;
    expect(out.stop?.rule).toBe("R01");
    expect(s.fake.stops).toBeGreaterThan(0);
  });

  test("a paused clock never trips the watchdog, however long the wall clock runs", async () => {
    const s = stage({ beats: [{ hang: true }] });
    let settled = false;
    const run = runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps).then((r) => {
      settled = true;
      return r;
    });
    await until(() => s.fake.calls.includes("tick"), "the tick call");
    await tick(80); // many watchdog intervals of wall time, with the simulation paused
    expect(settled).toBe(false);
    s.fake.release({ state: "done" });
    const out = await run;
    expect(out.status).toBe("completed");
  });

  test("a tick that never resolves while the clock runs gives R09", async () => {
    const s = stage({ beats: [{ hang: true }] });
    const run = runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps);
    await until(() => s.fake.calls.includes("tick"), "the tick call");
    s.clock.advance(600); // more than max_sensor_age_ms since the call was made
    const out = await run;
    expect(out.stop).toMatchObject({ rule: "R09", fatal: true });
    expect(s.fake.stops).toBeGreaterThan(0);
  });

  test("a stop that never resolves is reported as R11", async () => {
    const s = stage({ beats: [{ state: "running", sensors: { distance_front_m: 0.1 } }] });
    s.fake.hang.add("stop");
    const out = await runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps);
    expect(s.of("shield.stop").map((e) => e["rule"])).toEqual(["R03", "R11"]);
    expect(out.stop).toMatchObject({ rule: "R11", fatal: true });
  });
});

type Stageed = ReturnType<typeof sessionStage>;

/** A whole session: scripted driver, scripted model answers, collected events. */
function sessionStage(o: {
  pack?: Pack;
  raws?: unknown[];
  sensors?: Record<string, Scalar | null>;
  pose?: Pose | null;
  entities?: Entity[];
  beats?: Beat[];
  sink?: (e: Event) => void;
  failConnect?: boolean;
  hangConnect?: boolean;
  image?: Image | null;
  frame?: (sha256: string, image: Image) => void;
  requestPlan?: RequestPlan;
} = {}) {
  const pack = o.pack ?? basePack;
  const clock = manualClock(10_000);
  const fake = createFake({
    clock,
    reported: reportedFor(pack),
    sensors: o.sensors ?? { ...SENSORS },
    pose: o.pose === undefined ? { x: 1, y: 1, heading_deg: 0 } : o.pose,
    entities: o.entities ?? [],
    beats: o.beats ?? [],
    image: o.image ?? null,
  });
  if (o.failConnect === true) fake.fail.add("connect");
  if (o.hangConnect === true) fake.hang.add("connect"); // before createSession: it connects at once
  const events: Event[] = [];
  const asked: PlanInput[] = [];
  const queue = [...(o.raws ?? [])];
  const requestPlan: RequestPlan =
    o.requestPlan ??
    (async (input: PlanInput) => {
      asked.push(input);
      if (queue.length === 0) throw new Error("fake model: no answer left");
      const next = queue.shift();
      return { raw: typeof next === "string" ? next : JSON.stringify(next) };
    });
  const sink = (e: Event) => {
    events.push(e);
    o.sink?.(e);
  };
  const s = createSession({ pack, driver: fake, requestPlan, clock, sink, ...(o.frame ? { frame: o.frame } : {}) });
  return {
    s,
    pack,
    clock,
    fake,
    events,
    asked,
    types: () => events.map((e) => e.type),
    of: (t: EventType) => events.filter((e) => e.type === t).map((e) => e.data as Record<string, unknown>),
    starts: () => fake.calls.filter((c) => c.startsWith("start:")),
  };
}

const drivePlan = (distance_m = 0.3) => planOf(doStep("drive", { distance_m }));
const turnPlan = () => planOf(doStep("turn", { angle_deg: 10 }));
const noPreview = (): Pack => {
  const p = clonePack();
  p.autonomy.command.preview = false;
  return p;
};

describe("a session runs one command at a time", () => {
  test("the whole-plan preview is asked for, and an approval runs the plan", async () => {
    const st = sessionStage({ raws: [drivePlan()] });
    const done = st.s.command("вози напред триесет сантиметри", "text");
    await until(() => st.of("confirm.request").length > 0, "the preview request");
    expect(st.of("confirm.request")[0]).toEqual({ path: "steps", action: null, args: {} });
    expect(st.starts()).toEqual([]); // nothing moves before the person approves
    st.s.confirm(true);
    await done;
    expect(st.of("confirm.reply")[0]).toEqual({ path: "steps", approved: true });
    expect(st.of("plan.end")[0]).toMatchObject({ status: "completed" });
    expect(st.starts().length).toBe(1);
  });

  test("a declined preview aborts with R10 and no shield stop", async () => {
    const st = sessionStage({ raws: [drivePlan()] });
    const done = st.s.command("вози напред", "text");
    await until(() => st.of("confirm.request").length > 0, "the preview request");
    st.s.confirm(false);
    await done;
    expect(st.of("plan.end")[0]).toMatchObject({ status: "aborted", rule: "R10", actions: 0 });
    expect(st.types()).not.toContain("shield.stop");
    expect(st.types()).not.toContain("step.start");
    expect(st.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);
  });

  test("a second command while one runs is refused with S01", async () => {
    const st = sessionStage({ raws: [drivePlan()] });
    const done = st.s.command("вози напред", "text");
    await until(() => st.of("confirm.request").length > 0, "the preview request");
    await st.s.command("сврти лево", "text");
    expect(st.of("error")[0]).toMatchObject({ code: "S01" });
    st.s.confirm(false);
    await done;
    expect(st.of("command").length).toBe(1);
  });

  test("a confirmation nobody answers times out after 30 s and stops with R10", async () => {
    const pack = noPreview();
    pack.autonomy.command.confirm = ["drive"];
    const st = sessionStage({ pack, raws: [drivePlan()] });
    vi.useFakeTimers();
    try {
      const done = st.s.command("вози напред", "text");
      for (let i = 0; i < 20 && st.of("confirm.request").length === 0; i++) await vi.advanceTimersByTimeAsync(1);
      expect(st.of("confirm.request")[0]).toMatchObject({ path: "steps/0", action: "drive" });
      await vi.advanceTimersByTimeAsync(30_000);
      await done;
    } finally {
      vi.useRealTimers();
    }
    expect(st.of("confirm.reply")[0]).toEqual({ path: "steps/0", approved: false });
    expect(st.of("shield.stop")[0]).toMatchObject({ rule: "R10", fatal: false });
    expect(st.of("plan.end")[0]).toMatchObject({ status: "aborted", rule: "R10" });
  });

  test("a rejected plan never reaches the driver", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [planOf(doStep("drive", { distance_m: 50 })), planOf(doStep("drive", { distance_m: 50 }))] });
    await st.s.command("вози педесет метри", "text");
    expect(st.of("error")[0]).toMatchObject({ code: "P03" });
    expect(st.of("plan.end")[0]).toMatchObject({ status: "rejected", actions: 0, distance_m: 0 });
    expect(st.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);
    expect(st.of("verdict").every((v) => v["ok"] === false)).toBe(true);
  });

  test("a fatal stop latches the session until reset", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [drivePlan(), turnPlan()], beats: [{ state: "running", sensors: { bumper: true } }] });
    await st.s.command("вози напред", "text");
    expect(st.of("shield.stop")[0]).toMatchObject({ rule: "R03", stop_id: "bumper", fatal: true });
    await st.s.command("сврти лево", "text");
    expect(st.of("error").at(-1)).toMatchObject({ code: "S02" });
    st.s.reset();
    st.fake.beats = [];
    st.fake.sensors = { ...SENSORS }; // a person un-bumped the robot before clearing the latch
    await st.s.command("сврти лево", "text");
    expect(st.of("plan.end").at(-1)).toMatchObject({ status: "completed" });
  });

  test("the stop button latches while idle, stops the robot, and refuses later commands", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [turnPlan()] });
    await st.s.command("сврти лево", "text"); // gets the session connected
    st.s.estop();
    expect(st.of("shield.stop").at(-1)).toMatchObject({ rule: "R01", fatal: true });
    await until(() => st.fake.stops > 0, "driver.stop from the button");
    await st.s.command("сврти лево", "text");
    expect(st.of("error").at(-1)).toMatchObject({ code: "S02" });
  });

  test("the stop button aborts planning", async () => {
    const st = sessionStage({
      pack: noPreview(),
      requestPlan: (_input: PlanInput, signal?: AbortSignal) =>
        new Promise((_res, rej) => {
          signal?.addEventListener("abort", () => rej(signal.reason));
        }),
    });
    const done = st.s.command("вози напред", "text");
    await until(() => st.of("observation").length > 0, "the first observation");
    st.s.estop();
    await done;
    expect(st.of("plan.end")[0]).toMatchObject({ status: "aborted", rule: "R01" });
    expect(st.types()).not.toContain("step.start");
  });

  test("empty or oversized text never reaches the model", async () => {
    const st = sessionStage({ raws: [] });
    await st.s.command("   ", "text");
    await st.s.command("а".repeat(501), "voice");
    expect(st.of("error").map((e) => e["code"])).toEqual(["P07", "P07"]);
    expect(st.asked.length).toBe(0);
    expect(st.types()).not.toContain("command");
  });

  test("a driver that will not connect refuses every command, loudly", async () => {
    const st = sessionStage({ failConnect: true, raws: [turnPlan()] });
    await expect(st.s.command("сврти лево", "text")).rejects.toThrow(/connect failed/);
    await expect(st.s.command("сврти лево", "text")).rejects.toThrow(/connect failed/);
    expect(st.of("error").map((e) => e["code"])).toEqual(["R11", "R11", "R11"]);
    expect(st.asked.length).toBe(0);
    expect(st.types()).not.toContain("session.start");
  });

  test("a sink that throws does not stop the shield from stopping the robot", async () => {
    const st = sessionStage({
      pack: noPreview(),
      raws: [drivePlan()],
      beats: [{ state: "running", sensors: { bumper: true } }],
      sink: (e: Event) => {
        if (e.type === "shield.stop") throw new Error("the interface is broken");
      },
    });
    await expect(st.s.command("вози напред", "text")).rejects.toThrow("the interface is broken");
    expect(st.fake.stops).toBeGreaterThan(0);
    expect(st.of("plan.end")[0]).toMatchObject({ status: "aborted", rule: "R03" });
  });

  test("the log has no gaps, telemetry does not advance seq, and the chain verifies", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [drivePlan()] });
    await st.s.command("вози напред", "text");
    await st.s.end();
    const records: AuditRecord[] = await st.s.log();
    expect(records.map((r) => r.seq)).toEqual(records.map((_r, i) => i));
    expect(await verifyLog(records)).toEqual({ ok: true });
    expect(records.some((r) => r.type === "telemetry" as unknown as AuditRecord["type"])).toBe(false);
    const logged = st.events.filter((e) => e.type !== "telemetry");
    expect(logged.map((e) => e.seq)).toEqual(records.map((r) => r.seq));
    for (const t of st.events.filter((e) => e.type === "telemetry")) {
      const before = logged.filter((e) => e.seq <= t.seq).at(-1);
      expect(before?.type).toBe("step.start"); // the seq of the last logged event, not a new one
    }
    expect(st.of("session.end")[0]).toMatchObject({ records: records.length - 1 });
  });
});

const doneDoc = { v: 1, kind: "done", say: "Готово." };
const askDoc = { v: 1, kind: "ask", question: "Која коцка да ја земам?" };
const tweak = (over: (p: Pack) => void): Pack => {
  const p = clonePack();
  p.autonomy.command.preview = false;
  over(p);
  return p;
};

describe("goal mode", () => {
  test("a goal runs a cycle, then the model says done", async () => {
    const st = sessionStage({ raws: [turnPlan(), doneDoc] });
    await st.s.goal("сврти се малку, па заврши", "text");
    expect(st.of("cycle").map((c) => c["n"])).toEqual([1, 2]);
    expect(st.of("goal.end")[0]).toEqual({ status: "done", say: "Готово." });
    expect(st.fake.calls).toContain("observe:image"); // send_image with a camera in the pack
    expect(st.asked[1]?.history).toEqual(["cycle 1: turn(10) ok"]);
    expect(st.asked[1]?.left).toMatchObject({ cycles: 7, actions: 29 });
    expect(st.types()).not.toContain("confirm.request"); // goal mode never previews
  });

  test("a refusal ends the goal", async () => {
    const st = sessionStage({ raws: [{ v: 1, kind: "refuse", reason_code: "unsafe", say: "Не е безбедно." }] });
    await st.s.goal("скокни од маса", "text");
    expect(st.of("refuse")[0]).toMatchObject({ reason_code: "unsafe" });
    expect(st.of("goal.end")[0]).toEqual({ status: "refused", say: "Не е безбедно." });
  });

  test("the cycle budget ends the goal", async () => {
    const st = sessionStage({ pack: tweak((p) => (p.autonomy.goal.max_cycles = 1)), raws: [turnPlan()] });
    await st.s.goal("врти се додека не ти кажам", "text");
    expect(st.types()).toContain("step.start");
    expect(st.of("goal.end")[0]).toMatchObject({ status: "budget" });
  });

  test("the action budget ends the goal", async () => {
    const st = sessionStage({ pack: tweak((p) => (p.autonomy.goal.max_actions = 1)), raws: [turnPlan(), turnPlan()] });
    await st.s.goal("врти се", "text");
    expect(st.asked.length).toBe(1);
    expect(st.of("goal.end")[0]).toMatchObject({ status: "budget" });
  });

  test("the distance budget stops the step with R08 and then ends the goal", async () => {
    const st = sessionStage({
      pack: tweak((p) => (p.autonomy.goal.max_distance_m = 0.4)),
      raws: [drivePlan(0.3)],
      beats: [{ state: "running", pose: { x: 1.5, y: 1, heading_deg: 0 } }],
    });
    await st.s.goal("вози напред", "text");
    expect(st.of("shield.stop")[0]).toMatchObject({ rule: "R08" });
    expect(st.of("goal.end")[0]).toMatchObject({ status: "budget" });
  });

  test("the time budget stops the step with R07 and then ends the goal", async () => {
    const st = sessionStage({
      pack: tweak((p) => (p.autonomy.goal.max_time_s = 1)),
      raws: [planOf(doStep("wait", { seconds: 1 }))],
      beats: [{ state: "running", advance: 2000 }],
    });
    await st.s.goal("чекај", "text");
    expect(st.of("shield.stop")[0]).toMatchObject({ rule: "R07" });
    expect(st.of("goal.end")[0]).toMatchObject({ status: "budget" });
  });

  test("the model-call budget is never exceeded", async () => {
    const st = sessionStage({
      pack: tweak((p) => (p.autonomy.goal.max_model_calls = 3)),
      raws: ["not json", "not json", "not json", "not json", "not json"],
    });
    await st.s.goal("направи нешто", "text");
    expect(st.asked.length).toBe(3); // two on the first cycle, the last one alone
    expect(st.of("goal.end")[0]).toMatchObject({ status: "budget" });
  });

  test("the goal gives up after max_consecutive_failures", async () => {
    const st = sessionStage({
      pack: tweak((p) => (p.autonomy.goal.max_consecutive_failures = 2)),
      raws: ["not json", "not json", "not json", "not json"],
    });
    await st.s.goal("направи нешто", "text");
    expect(st.of("error").map((e) => e["code"])).toEqual(["P02", "P02"]);
    expect(st.of("goal.end")[0]).toMatchObject({ status: "failed" });
  });

  test("a question nobody answers in 60 s ends the goal", async () => {
    const st = sessionStage({ raws: [askDoc] });
    vi.useFakeTimers();
    try {
      const done = st.s.goal("земи ја коцката", "text");
      for (let i = 0; i < 20 && st.of("ask").length === 0; i++) await vi.advanceTimersByTimeAsync(1);
      expect(st.of("ask")[0]).toEqual({ question: askDoc.question });
      await vi.advanceTimersByTimeAsync(60_000);
      await done;
    } finally {
      vi.useRealTimers();
    }
    expect(st.of("goal.end")[0]).toEqual({ status: "stopped", say: "Не добив одговор, па застанав." });
  });

  test("an answered question goes into the next cycle", async () => {
    const st = sessionStage({ raws: [askDoc, turnPlan(), doneDoc] });
    const done = st.s.goal("земи ја коцката", "text");
    await until(() => st.of("ask").length > 0, "the question");
    st.s.answer("црвената");
    await done;
    expect(st.of("answer")[0]).toEqual({ text: "црвената" });
    expect(st.asked[1]?.clarifications).toEqual([{ question: askDoc.question, answer: "црвената" }]);
    expect(st.of("goal.end")[0]).toMatchObject({ status: "done" });
  });

  test("a pack without autonomy refuses goals with S03", async () => {
    const st = sessionStage({ pack: tweak((p) => (p.autonomy.goal.enabled = false)), raws: [turnPlan()] });
    await st.s.goal("однеси ја коцката", "text");
    expect(st.of("error")[0]).toMatchObject({ code: "S03" });
    expect(st.asked.length).toBe(0);
  });
});

describe("clarifications in command mode", () => {
  test("two rounds are allowed, the third question gives P04", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [askDoc, askDoc, askDoc] });
    const done = st.s.command("земи ја коцката", "text");
    await until(() => st.of("ask").length === 1, "the first question");
    st.s.answer("црвената");
    await until(() => st.of("ask").length === 2, "the second question");
    st.s.answer("левата");
    await done;
    expect(st.asked.length).toBe(3);
    expect(st.asked[2]?.clarifications?.length).toBe(2);
    expect(st.of("error")[0]).toMatchObject({ code: "P04" });
    expect(st.types()).not.toContain("step.start");
  });

  test("an answer turns into a plan that runs", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [askDoc, turnPlan()] });
    const done = st.s.command("сврти", "text");
    await until(() => st.of("ask").length === 1, "the question");
    st.s.answer("лево");
    await done;
    expect(st.of("say").map((e) => e["text"])).toEqual(["ок"]);
    expect(st.of("plan.end")[0]).toMatchObject({ status: "completed", actions: 1 });
  });
});

describe("nothing hangs and nothing fails open", () => {
  test("the stop button ends a hanging tick through the session, and latches", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [drivePlan(), turnPlan()], beats: [{ hang: true }] });
    const done = st.s.command("вози напред", "text");
    await until(() => st.fake.calls.includes("tick"), "the tick call");
    st.s.estop();
    expect(st.fake.stops).toBeGreaterThan(0); // the press does not wait for the loop
    await done;
    expect(st.of("shield.stop")).toEqual([
      { rule: "R01", stop_id: null, fatal: true, message_mk: "Запрено со копчето СТОП.", sensors: expect.anything(), pose: expect.anything() },
    ]);
    expect(st.of("step.end")[0]).toMatchObject({ path: "steps/0", status: "stopped", rule: "R01" });
    expect(st.of("plan.end")[0]).toMatchObject({ status: "aborted", rule: "R01" });
    await st.s.command("сврти лево", "text");
    expect(st.of("error").at(-1)).toMatchObject({ code: "S02" });
    st.s.reset();
    st.fake.beats = [];
    await st.s.command("сврти лево", "text");
    expect(st.of("plan.end").at(-1)).toMatchObject({ status: "completed" });
  });

  test("the stop button ends an observation that never comes back", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [drivePlan()] });
    st.fake.hang.add("observe");
    const done = st.s.command("вози напред", "text");
    await until(() => st.fake.calls.includes("observe"), "the observe call");
    st.s.estop();
    await done; // used to hang for ever
    expect(st.asked.length).toBe(0);
    expect(st.types()).not.toContain("step.start");
  });

  test("an observation that never comes back while the clock runs gives R09 and stops the robot", async () => {
    const st = sessionStage({ pack: noPreview(), raws: [drivePlan()] });
    st.fake.hang.add("observe");
    const done = st.s.command("вози напред", "text");
    await until(() => st.fake.calls.includes("observe"), "the observe call");
    st.clock.advance(600);
    await done;
    expect(st.of("shield.stop")[0]).toMatchObject({ rule: "R09", fatal: true });
    expect(st.fake.stops).toBeGreaterThan(0);
    await st.s.command("вози напред", "text");
    expect(st.of("error").at(-1)).toMatchObject({ code: "S02" });
  });

  test("a start that never resolves and a stop that fails report R09 then R11", async () => {
    const s = stage({ watchdogMs: 2 });
    s.fake.hang.add("start");
    s.fake.fail.add("stop");
    const run = runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps);
    await until(() => s.fake.calls.some((c) => c.startsWith("start:")), "the start call");
    s.clock.advance(600);
    const out = await run;
    expect(s.of("shield.stop").map((e) => e["rule"])).toEqual(["R09", "R11"]);
    expect(out.stop).toMatchObject({ rule: "R11", fatal: true });
  });

  test("a sensor a rule needs is missing: R09 before the step, and at a tick", async () => {
    const before = stage({ sensors: { ...SENSORS, bumper: null } });
    const out = await runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, before.deps);
    expect(out.stop).toMatchObject({ rule: "R09", fatal: true });
    expect(before.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);

    // bumper is not watched during wait, so the same gap is no reason to stop
    const harmless = stage({ sensors: { ...SENSORS, bumper: null } });
    const fine = await runPlan(planOf(doStep("wait", { seconds: 1 })), ACCEPTED, harmless.deps);
    expect(fine.status).toBe("completed");

    const atTick = stage({ beats: [{ state: "running", sensors: { distance_front_m: null } }] });
    const lost = await runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, atTick.deps);
    expect(lost.stop).toMatchObject({ rule: "R09", fatal: true });
    expect(atTick.fake.stops).toBeGreaterThan(0);
  });

  test("a stale reading never picks a branch or ends a loop", async () => {
    const s = stage();
    s.fake.staleBy = 900;
    const branch = await runPlan(
      planOf({ op: "if", cond: { sensor: "holding", cmp: "==", value: true }, then: [], else: [doStep("turn", { angle_deg: 10 })] }),
      ACCEPTED,
      s.deps,
    );
    expect(branch.stop).toMatchObject({ rule: "R09" });
    expect(s.types()).not.toContain("branch");

    const l = stage();
    l.fake.staleBy = 900;
    const loop = await runPlan(
      planOf({ op: "repeat", times: 2, until: { sensor: "holding", cmp: "==", value: true }, body: [doStep("turn", { angle_deg: 10 })] }),
      ACCEPTED,
      l.deps,
    );
    expect(loop.stop).toMatchObject({ rule: "R09" });
    expect(l.types()).not.toContain("loop");
  });

  test("a pose with a NaN in it is no pose: R09", async () => {
    const s = stage({ beats: [{ state: "running", pose: { x: Number.NaN, y: 1, heading_deg: 0 } }] });
    const out = await runPlan(planOf(doStep("drive", { distance_m: 0.3 })), ACCEPTED, s.deps);
    expect(out.stop).toMatchObject({ rule: "R09", fatal: true });
  });

  test("a reading that cannot be hashed does not silence the audit log", async () => {
    // a third-party driver can report NaN; our own simulator and ws driver cannot
    const st = sessionStage({ pose: { x: Number.NaN, y: 1, heading_deg: 0 }, raws: [drivePlan()], sink: (e: Event) => void (e.type === "confirm.request" && st.s.confirm(true)) });
    await st.s.command("вози напред", "text");
    const log = await st.s.log();
    expect(log.map((r) => r.type)).toContain("shield.stop");
    expect(log.map((r) => r.seq)).toEqual(log.map((_, i) => i));
    expect((log.find((r) => r.type === "observation")?.data as { pose: unknown }).pose).toEqual({ x: null, y: 1, heading_deg: 0 });
  });

  test("a confirmation answered from inside the sink is not lost", async () => {
    let s: ReturnType<typeof sessionStage> | null = null;
    s = sessionStage({
      raws: [drivePlan()],
      sink: (e: Event) => {
        if (e.type === "confirm.request") s?.s.confirm(true);
      },
    });
    await s.s.command("вози напред", "text");
    expect(s.of("confirm.reply")[0]).toMatchObject({ approved: true });
    expect(s.of("plan.end")[0]).toMatchObject({ status: "completed" });
  });
});

const FRAME: Image = { mime: "image/jpeg", data_b64: "/9j/4AAQSkZJRg==", width: 384, height: 288 };
const CUBE: Entity = { id: "red_cube", kind: "object", name_mk: "црвена коцка", x: 2, y: 1, distance_m: 1 };

describe("vla mode is the loop with a camera and no map", () => {
  test("a vla run drives on frames, hides entities and the pose, and says one sentence", async () => {
    const frames: { sha256: string; bytes: number }[] = [];
    const st = sessionStage({
      raws: [planOf(doStep("drive", { distance_m: 0.2 })), planOf(doStep("turn", { angle_deg: 10 })), doneDoc],
      image: FRAME,
      entities: [CUBE],
      frame: (sha256: string, image: Image) => frames.push({ sha256, bytes: image.data_b64.length }),
    });
    await st.s.vla("оди до црвената коцка", "text");
    expect(st.of("command")[0]).toMatchObject({ mode: "vla" });
    expect(st.of("cycle").map((c) => c["n"])).toEqual([1, 2, 3]);
    expect(st.of("goal.end")[0]).toMatchObject({ status: "done" });
    expect(st.fake.calls.filter((c) => c === "observe:image").length).toBe(3);
    // the model sees pixels and sensors, never a map
    expect(st.asked[0]?.observation.entities).toEqual([]);
    expect(st.asked[0]?.observation.pose).toBe(null);
    expect(st.asked[0]?.image).toEqual(FRAME);
    expect(st.asked[1]?.history).toEqual(["cycle 1: drive(0.2) ok"]);
    // one spoken sentence per step would never stop talking
    expect(st.of("say").length).toBe(1);
    expect(st.of("plan").length).toBe(3);
    const hashes = st.of("observation").map((o) => (o["image"] as { sha256: string }).sha256);
    expect(frames.map((f) => f.sha256)).toEqual(hashes);
    expect(frames.every((f) => f.bytes === FRAME.data_b64.length)).toBe(true);
  });

  test("vla asks for the frame even when the pack does not send images in goal mode", async () => {
    const pack = tweak((p) => (p.autonomy.vla.send_image = false));
    const st = sessionStage({ pack, raws: [doneDoc], image: FRAME });
    await st.s.vla("стој", "text");
    expect(st.fake.calls).toContain("observe:image");
  });

  test("no frame means S04 and a failed run, never blind driving", async () => {
    const st = sessionStage({ raws: [planOf(doStep("drive", { distance_m: 0.2 }))], image: null });
    await st.s.vla("оди напред", "text");
    expect(st.of("error")[0]).toMatchObject({ code: "S04", message_mk: "Немам слика од камерата, па не гледам каде одам." });
    expect(st.of("goal.end")[0]).toMatchObject({ status: "failed" });
    expect(st.asked.length).toBe(0);
    expect(st.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);
  });

  test("a rejected answer costs one model call, one failure, and a history line", async () => {
    const st = sessionStage({
      pack: tweak((p) => (p.autonomy.vla.max_consecutive_failures = 2)),
      raws: [planOf(doStep("drive", { distance_m: 50 })), planOf(doStep("turn", { angle_deg: 10 })), doneDoc],
      image: FRAME,
    });
    await st.s.vla("вози педесет метри", "text");
    expect(st.of("error")[0]).toMatchObject({ code: "P03" }); // one call only: no feedback retry in vla
    expect(st.asked.length).toBe(3);
    expect(st.asked[1]?.history?.[0]).toMatch(/^cycle 1: rejected: /);
    expect(st.of("goal.end")[0]).toMatchObject({ status: "done" });
  });

  test("approach becomes a turn and a drive, and the model is reminded of what it saw", async () => {
    const go = (what: string) => ({ v: 1, kind: "plan", see: null, also: [{ what: "сина коцка", x: 0.3, y: 0.5 }], say: "Одам.", steps: [{ op: "do", action: "approach", args: { what, stop_m: 0.32 } }] });
    const st = sessionStage({ raws: [go("нешто друго"), go("сината коцка"), doneDoc], image: FRAME });
    await st.s.vla("најди ја коцката", "text");
    expect(st.asked[0]?.memory).toContain("Nothing seen yet.");
    expect(st.asked[1]?.memory).toContain("- сина коцка: ");
    expect(st.asked[1]?.history?.[0]).toContain('"нешто друго" is neither in see');
    const ran = st.of("plan").find((p) => p["steps"]) as unknown as { steps: { action: string }[] };
    expect(ran.steps.map((s) => s.action)).toEqual(["turn", "drive"]);
    expect(st.asked[2]?.history?.[1]).toContain("approach(сина коцка): turn(");
  });

  test("goal mode reasons after a rejection, vla never does", async () => {
    const far = planOf(doStep("drive", { distance_m: 50 }));
    const goal = sessionStage({ raws: [far, doneDoc] });
    await goal.s.goal("вози", "text");
    expect(goal.asked.map((a) => a.think)).toEqual([undefined, true]);
    const vla = sessionStage({ raws: [far, doneDoc], image: FRAME });
    await vla.s.vla("вози", "text");
    expect(vla.asked.map((a) => a.think)).toEqual([undefined, undefined]);
  });

  test("a pack that forbids vla refuses with S03", async () => {
    const st = sessionStage({ pack: tweak((p) => (p.autonomy.vla.enabled = false)), raws: [doneDoc], image: FRAME });
    await st.s.vla("оди напред", "text");
    expect(st.of("error")[0]).toMatchObject({ code: "S03" });
    expect(st.asked.length).toBe(0);
  });

  test("vla keeps its own budgets", async () => {
    const st = sessionStage({ pack: tweak((p) => (p.autonomy.vla.max_cycles = 1)), raws: [planOf(doStep("turn", { angle_deg: 10 }))], image: FRAME });
    await st.s.vla("врти се", "text");
    expect(st.of("cycle").length).toBe(1);
    expect(st.of("goal.end")[0]).toMatchObject({ status: "budget" });
  });
});

describe("the stop button and the waiters", () => {
  test("a lost stop still leaves the shield stopping: R01, not R10", async () => {
    const pack = noPreview();
    pack.autonomy.command.confirm = ["drive"];
    const st = sessionStage({ pack, raws: [drivePlan()] });
    st.fake.fail.add("stop"); // the stop is lost, so the latch turns fatal mid-plan
    const done = st.s.command("вози напред", "text");
    await until(() => st.of("confirm.request").length > 0, "the confirmation");
    st.s.estop();
    await done;
    expect(st.of("shield.stop").map((e) => e["rule"])).toEqual(["R01", "R11"]);
    expect(st.of("step.end")[0]).toMatchObject({ path: "steps/0", rule: "R01" }); // not R10
    expect(st.of("plan.end")[0]).toMatchObject({ status: "aborted", rule: "R01" });
  });

  test("an answer given from inside the sink is not lost", async () => {
    let st: ReturnType<typeof sessionStage> | null = null;
    st = sessionStage({
      pack: noPreview(),
      raws: [askDoc, turnPlan()],
      sink: (e: Event) => {
        if (e.type === "ask") st?.s.answer("лево");
      },
    });
    await st.s.command("сврти", "text");
    expect(st.of("answer")[0]).toEqual({ text: "лево" });
    expect(st.of("plan.end")[0]).toMatchObject({ status: "completed" });
  });

  test("a driver that never answers connect gives up after 10 s", async () => {
    vi.useFakeTimers();
    try {
      const st = sessionStage({ pack: noPreview(), raws: [turnPlan()], hangConnect: true });
      const done = st.s.command("сврти лево", "text");
      const settled = expect(done).rejects.toThrow(/did not answer/);
      await vi.advanceTimersByTimeAsync(10_000);
      await settled;
      expect(st.of("error").map((e) => e["code"])).toEqual(["R11", "R11"]);
      expect(st.asked.length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

test("vla caps one plan's travel with max_plan_distance_m", async () => {
  const st = sessionStage({ raws: [planOf(doStep("drive", { distance_m: 1.5 })), doneDoc], image: FRAME });
  await st.s.vla("вози напред", "text");
  // the run may still travel 12 m; one answer between two frames may not
  expect(st.of("verdict")[0]?.["violations"]).toMatchObject([{ rule: "V12" }]);
  expect(st.of("error")[0]).toMatchObject({ code: "P03" });
  expect(st.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);
  expect(st.of("goal.end")[0]).toMatchObject({ status: "done" });
});

test("a frame viewer that throws does not stop the run, but is reported", async () => {
  const st = sessionStage({
    raws: [doneDoc],
    image: FRAME,
    frame: () => {
      throw new Error("the viewer is broken");
    },
  });
  await expect(st.s.vla("стој", "text")).rejects.toThrow("the viewer is broken");
  expect(st.of("goal.end")[0]).toMatchObject({ status: "done" }); // the run finished first
});

test("a lost stop is announced once, whatever the press interrupted", async () => {
  const planning = sessionStage({
    pack: noPreview(),
    requestPlan: (_input: PlanInput, signal?: AbortSignal) =>
      new Promise((_res, rej) => {
        signal?.addEventListener("abort", () => rej(signal.reason));
      }),
  });
  planning.fake.fail.add("stop");
  const first = planning.s.command("вози напред", "text");
  await until(() => planning.of("observation").length > 0, "the first observation");
  planning.s.estop();
  await first;
  // the press never waits for the driver, so the lost stop lands just after the command resolves
  await until(() => planning.of("shield.stop").length === 2, "the lost stop");
  expect(planning.of("shield.stop").map((e) => e["rule"])).toEqual(["R01", "R11"]);

  const preview = sessionStage({ raws: [drivePlan()] });
  preview.fake.fail.add("stop");
  const second = preview.s.command("вози напред", "text");
  await until(() => preview.of("confirm.request").length > 0, "the preview request");
  preview.s.estop();
  await second;
  await until(() => preview.of("shield.stop").length === 2, "the lost stop");
  expect(preview.of("shield.stop").map((e) => e["rule"])).toEqual(["R01", "R11"]);
  expect(preview.of("plan.end")[0]).toMatchObject({ status: "aborted", rule: "R01" });
});

test("the shield and the validator use the real pose the model never sees", async () => {
  const st = sessionStage({
    raws: [planOf(doStep("drive", { distance_m: 0.5 })), doneDoc],
    image: FRAME,
    pose: { x: 3.6, y: 1, heading_deg: 0 },
  });
  await st.s.vla("вози напред", "text");
  expect(st.asked[0]?.observation.pose).toBe(null);
  expect(st.of("verdict")[0]?.["violations"]).toMatchObject([{ rule: "V15" }]);
  expect(st.fake.calls.some((c) => c.startsWith("start:"))).toBe(false);
});
