import { describe, expect, it } from "vitest";
import { createAuditLog } from "../src/core/audit.ts";
import { exportEpisodes, exportVlaSteps } from "../src/core/episodes.ts";
import type { AuditRecord, Event, EventMap, EventType } from "../src/core/types.ts";

const SESSION = "s_ep001";

/** Builds a real log through createAuditLog, so the export is tested against records as written. */
function logOf(events: [EventType, unknown][]): Promise<AuditRecord[]> {
  const log = createAuditLog();
  events.forEach(([type, data], i) => {
    log.append({ seq: i, ts: new Date(1764000000000 + i * 1000).toISOString(), session: SESSION, type, data } as Event);
  });
  return log.records();
}

const SENSORS = { distance_front_m: 3.3, holding: false };
const start: [EventType, unknown] = [
  "session.start",
  { pack: { id: "classroom-rover", version: "0.1.0", sha256: "ab".repeat(32) }, driver: "sim", framework: "0.1.0" },
];
const obs: [EventType, unknown] = ["observation", { sensors: SENSORS, pose: { x: 0.5, y: 0.5, heading_deg: 0 }, entities: [], image: null }];
const command = (text: string, mode: "command" | "goal" | "vla" = "command"): [EventType, unknown] => ["command", { mode, text, source: "text" }];
const frame = (sha: string): [EventType, unknown] => [
  "observation",
  { sensors: SENSORS, pose: { x: 0.5, y: 0.5, heading_deg: 0 }, entities: [], image: { sha256: sha, width: 320, height: 240 } },
];
const plan = (...actions: string[]): [EventType, unknown] => [
  "plan",
  { v: 1, kind: "plan", say: "Одам.", steps: actions.map((action) => ({ op: "do", action, args: {} })) },
];
const verdict = (ok: boolean, violations: EventMap["verdict"]["violations"] = []): [EventType, unknown] => [
  "verdict",
  { ok, violations, worst: { actions: 1, distance_m: 1 }, trace: [], skipped: [] },
];
const stepStart = (path: string, action: string): [EventType, unknown] => ["step.start", { path, action, args: {} }];
const stepEnd = (path: string, status: string): [EventType, unknown] => [
  "step.end",
  { path, status, rule: status === "stopped" ? "R03" : null, duration_ms: 1200, distance_m: 0.5 },
];

describe("exportEpisodes", () => {
  it("returns nothing for a log with no command", async () => {
    expect(exportEpisodes(await logOf([start]))).toEqual([]);
    expect(exportEpisodes([])).toEqual([]);
  });

  it("exports one episode per command, with the pack, the head and the actions", async () => {
    const records = await logOf([
      start,
      command("Вози напред еден метар."),
      obs,
      plan("drive"),
      verdict(true),
      stepStart("steps/0", "drive"),
      stepEnd("steps/0", "done"),
      ["plan.end", { status: "completed", rule: null, actions: 1, distance_m: 0.5 }],
      command("Сврти лево."),
      obs,
      plan("turn"),
      verdict(true),
      stepStart("steps/0", "turn"),
      stepEnd("steps/0", "done"),
      ["plan.end", { status: "completed", rule: null, actions: 1, distance_m: 0 }],
      ["session.end", { records: 15, head: "x" }],
    ]);
    const episodes = exportEpisodes(records);
    expect(episodes.map((e) => e.episode)).toEqual([`${SESSION}/1`, `${SESSION}/2`]);
    const first = episodes[0]!;
    expect(first.pack).toEqual({ id: "classroom-rover", version: "0.1.0" });
    expect(first.mode).toBe("command");
    expect(first.command).toBe("Вози напред еден метар.");
    expect(first.outcome).toBe("completed");
    expect(first.head).toBe(records[records.length - 1]!.hash);
    expect(first.turns).toHaveLength(1);
    expect(first.turns[0]!.observation).toEqual({ sensors: SENSORS, pose: { x: 0.5, y: 0.5, heading_deg: 0 }, entities: [] });
    expect(first.turns[0]!.plan).toMatchObject({ kind: "plan" });
    expect(first.turns[0]!.verdict).toEqual({ ok: true, violations: [], worst: { actions: 1, distance_m: 1 } });
    expect(first.turns[0]!.actions).toEqual([
      { path: "steps/0", action: "drive", args: {}, status: "done", rule: null, duration_ms: 1200, distance_m: 0.5 },
    ]);
    expect(episodes[1]!.command).toBe("Сврти лево.");
  });

  it("keeps a rejected plan with its violations", async () => {
    const violation = { rule: "V05", path: "steps/0", message_mk: "50 m е надвор од дозволеното.", detail: "distance_m=50" };
    const episodes = exportEpisodes(
      await logOf([
        start,
        command("Вози педесет метри."),
        obs,
        plan("drive"),
        verdict(false, [violation]),
        ["plan.end", { status: "rejected", rule: null, actions: 0, distance_m: 0 }],
      ]),
    );
    expect(episodes[0]!.outcome).toBe("rejected");
    expect(episodes[0]!.turns[0]!.verdict).toEqual({ ok: false, violations: [violation], worst: { actions: 1, distance_m: 1 } });
  });

  it("puts a retried plan in its own turn, keeping the observation", async () => {
    const episodes = exportEpisodes(
      await logOf([start, command("Вози."), obs, plan("drive"), verdict(false), plan("drive"), verdict(true), stepStart("steps/0", "drive"), stepEnd("steps/0", "done"), ["plan.end", { status: "completed", rule: null, actions: 1, distance_m: 0.5 }]]),
    );
    const turns = episodes[0]!.turns;
    expect(turns).toHaveLength(2);
    expect(turns[0]!.verdict!.ok).toBe(false);
    expect(turns[1]!.verdict!.ok).toBe(true);
    expect(turns[1]!.observation).toEqual(turns[0]!.observation);
    expect(turns[1]!.actions).toHaveLength(1);
  });

  it("ends a declined whole-plan preview as declined", async () => {
    const episodes = exportEpisodes(
      await logOf([
        start,
        command("Вози напред."),
        obs,
        plan("drive"),
        verdict(true),
        ["confirm.request", { path: "steps", action: null, args: {} }],
        ["confirm.reply", { path: "steps", approved: false }],
        ["plan.end", { status: "aborted", rule: "R10", actions: 0, distance_m: 0 }],
      ]),
    );
    expect(episodes[0]!.outcome).toBe("declined");
  });

  it("keeps a per-step decline out of the declined outcome, and names the step the shield blocked", async () => {
    // The executor emits step.end with no step.start when a step never passed its pre-step checks.
    const episodes = exportEpisodes(
      await logOf([
        start,
        command("Фати ја коцката."),
        obs,
        plan("grip"),
        verdict(true),
        ["confirm.request", { path: "steps/0", action: "grip", args: {} }],
        ["confirm.reply", { path: "steps/0", approved: false }],
        ["step.end", { path: "steps/0", status: "stopped", rule: "R10", duration_ms: 0, distance_m: 0 }],
        ["plan.end", { status: "aborted", rule: "R10", actions: 0, distance_m: 0 }],
      ]),
    );
    expect(episodes[0]!.outcome).toBe("aborted");
    expect(episodes[0]!.turns[0]!.actions).toEqual([
      { path: "steps/0", action: "grip", args: {}, status: "stopped", rule: "R10", duration_ms: 0, distance_m: 0 },
    ]);
  });

  it("names a blocked step nested in a loop from the plan", async () => {
    const nested: [EventType, unknown] = [
      "plan",
      {
        v: 1,
        kind: "plan",
        say: "Повтори.",
        steps: [{ op: "repeat", times: 2, body: [{ op: "do", action: "drive", args: { distance_m: 0.5 } }] }],
      },
    ];
    const episodes = exportEpisodes(
      await logOf([
        start,
        command("Вози двапати."),
        obs,
        nested,
        verdict(true),
        ["loop", { path: "steps/0", pass: 1, of: 2, until_met: false }],
        ["step.end", { path: "steps/0/body/0", status: "stopped", rule: "R03", duration_ms: 0, distance_m: 0 }],
        ["plan.end", { status: "aborted", rule: "R03", actions: 0, distance_m: 0 }],
      ]),
    );
    expect(episodes[0]!.turns[0]!.actions).toEqual([
      { path: "steps/0/body/0", action: "drive", args: { distance_m: 0.5 }, status: "stopped", rule: "R03", duration_ms: 0, distance_m: 0 },
    ]);
  });

  it("gives a verdict with no plan its own turn, keeping the earlier violations", async () => {
    // planner.ts emits a verdict without a plan when the answer did not parse or broke the schema.
    const violation = { rule: "V05", path: "steps/0", message_mk: "надвор од дозволеното", detail: "distance_m=50" };
    const episodes = exportEpisodes(
      await logOf([start, command("Вози педесет метри."), obs, plan("drive"), verdict(false, [violation]), verdict(false, [{ ...violation, rule: "V01" }])]),
    );
    const turns = episodes[0]!.turns;
    expect(turns).toHaveLength(2);
    expect(turns[0]!.verdict!.violations[0]!.rule).toBe("V05");
    expect(turns[1]!.plan).toBeNull();
    expect(turns[1]!.verdict!.violations[0]!.rule).toBe("V01");
  });

  it("takes the goal status in goal mode, whatever the cycles did", async () => {
    const episodes = exportEpisodes(
      await logOf([
        start,
        command("Однеси ја коцката.", "goal"),
        ["cycle", { n: 1, left: { cycles: 5, actions: 10, distance_m: 8, time_s: 90, model_calls: 8 } }],
        obs,
        plan("go_to"),
        verdict(true),
        stepStart("steps/0", "go_to"),
        stepEnd("steps/0", "done"),
        ["plan.end", { status: "completed", rule: null, actions: 1, distance_m: 2.4 }],
        ["cycle", { n: 2, left: { cycles: 4, actions: 9, distance_m: 5.6, time_s: 80, model_calls: 7 } }],
        obs,
        plan("grip"),
        verdict(true),
        ["goal.end", { status: "done", say: "Готово." }],
      ]),
    );
    expect(episodes[0]!.mode).toBe("goal");
    expect(episodes[0]!.outcome).toBe("done");
    expect(episodes[0]!.turns).toHaveLength(2);
  });

  it("marks a goal with no goal.end incomplete, even after a finished plan", async () => {
    const episodes = exportEpisodes(
      await logOf([start, command("Однеси ја коцката.", "goal"), obs, plan("go_to"), verdict(true), ["plan.end", { status: "completed", rule: null, actions: 1, distance_m: 2 }]]),
    );
    expect(episodes[0]!.outcome).toBe("incomplete");
  });

  it("survives a log that stops in the middle of a step", async () => {
    const episodes = exportEpisodes(await logOf([start, command("Вози."), obs, plan("drive"), verdict(true), stepStart("steps/0", "drive")]));
    expect(episodes[0]!.outcome).toBe("incomplete");
    expect(episodes[0]!.turns[0]!.actions[0]).toMatchObject({ status: "incomplete", duration_ms: 0 });
  });

  it("reads ask, answer and refuse as refused, and a lone ask as ask", async () => {
    const asked = await logOf([start, command("Донеси ја."), obs, ["ask", { question: "Која коцка?" }]]);
    expect(exportEpisodes(asked)[0]!.outcome).toBe("ask");
    const answered = await logOf([
      start,
      command("Донеси ја."),
      obs,
      ["ask", { question: "Која коцка?" }],
      ["answer", { text: "Црвената." }],
      ["refuse", { reason_code: "unsafe", say: "Не можам." }],
    ]);
    expect(exportEpisodes(answered)[0]!.outcome).toBe("refused");
    const errored = await logOf([start, command("Вози."), obs, ["error", { code: "P01", message_mk: "Не можам да стигнам до моделот." }]]);
    expect(exportEpisodes(errored)[0]!.outcome).toBe("failed");
  });

  it("fills repeated loop paths one pass at a time", async () => {
    const episodes = exportEpisodes(
      await logOf([
        start,
        command("Повтори двапати."),
        obs,
        plan("drive"),
        verdict(true),
        ["loop", { path: "steps/0", pass: 1, of: 2, until_met: false }],
        stepStart("steps/0/body/0", "drive"),
        stepEnd("steps/0/body/0", "done"),
        ["loop", { path: "steps/0", pass: 2, of: 2, until_met: false }],
        stepStart("steps/0/body/0", "drive"),
        stepEnd("steps/0/body/0", "stopped"),
        ["plan.end", { status: "aborted", rule: "R03", actions: 1, distance_m: 0.5 }],
      ]),
    );
    const actions = episodes[0]!.turns[0]!.actions;
    expect(actions).toHaveLength(2);
    expect(actions.map((a) => a.status)).toEqual(["done", "stopped"]);
    expect(actions[1]!.rule).toBe("R03");
  });
});

describe("vla runs", () => {
  const vlaRun = (sha: string, action: string): [EventType, unknown][] => [
    frame(sha),
    plan(action),
    verdict(true),
    stepStart("steps/0", action),
    stepEnd("steps/0", "done"),
    ["plan.end", { status: "completed", rule: null, actions: 1, distance_m: 0.3 }],
  ];

  it("takes the outcome from goal.end, like a goal run", async () => {
    const records = await logOf([
      start,
      command("Оди до вратата.", "vla"),
      ...vlaRun("a".repeat(64), "drive"),
      ...vlaRun("b".repeat(64), "turn"),
      ["goal.end", { status: "done", say: "Стигнав." }],
    ]);
    expect(exportEpisodes(records)[0]).toMatchObject({ mode: "vla", outcome: "done" });
    const unfinished = await logOf([start, command("Оди до вратата.", "vla"), ...vlaRun("a".repeat(64), "drive")]);
    expect(exportEpisodes(unfinished)[0]!.outcome).toBe("incomplete");
  });

  it("exports one row per executed step, with the frame it was decided on", async () => {
    const records = await logOf([
      start,
      command("Оди до вратата.", "vla"),
      ...vlaRun("a".repeat(64), "drive"),
      ...vlaRun("b".repeat(64), "turn"),
      ["goal.end", { status: "done", say: "Стигнав." }],
    ]);
    expect(exportVlaSteps(records)).toEqual([
      {
        episode: `${SESSION}/1`,
        step: 1,
        instruction: "Оди до вратата.",
        image_sha256: "a".repeat(64),
        sensors: SENSORS,
        action: "drive",
        args: {},
        done: false,
        success: true,
        stopped: null,
      },
      {
        episode: `${SESSION}/1`,
        step: 2,
        instruction: "Оди до вратата.",
        image_sha256: "b".repeat(64),
        sensors: SENSORS,
        action: "turn",
        args: {},
        done: true,
        success: true,
        stopped: null,
      },
    ]);
  });

  it("marks a failed goal unsuccessful and keeps a shield-stopped step", async () => {
    const rows = exportVlaSteps(
      await logOf([
        start,
        command("Оди до вратата.", "vla"),
        frame("c".repeat(64)),
        plan("drive"),
        verdict(true),
        stepStart("steps/0", "drive"),
        stepEnd("steps/0", "stopped"),
        ["plan.end", { status: "aborted", rule: "R03", actions: 1, distance_m: 0.1 }],
        ["goal.end", { status: "stopped", say: "Застанав." }],
      ]),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stopped: "R03", success: false, done: true });
  });

  it("leaves out rejected plans and steps that never started", async () => {
    const rows = exportVlaSteps(
      await logOf([
        start,
        command("Оди до вратата.", "vla"),
        frame("d".repeat(64)),
        plan("drive"),
        verdict(false, [{ rule: "V15", path: "steps/0", message_mk: "надвор", detail: "geofence" }]),
        ["plan.end", { status: "rejected", rule: null, actions: 0, distance_m: 0 }],
        frame("e".repeat(64)),
        plan("grip"),
        verdict(true),
        ["step.end", { path: "steps/0", status: "stopped", rule: "R02", duration_ms: 0, distance_m: 0 }],
        ["goal.end", { status: "failed", say: "Не успеав." }],
      ]),
    );
    expect(rows).toEqual([]);
  });

  it("takes goal runs that sent a frame and no command runs", async () => {
    const goal = await logOf([start, command("Однеси ја коцката.", "goal"), ...vlaRun("f".repeat(64), "go_to"), ["goal.end", { status: "done", say: "Готово." }]]);
    expect(exportVlaSteps(goal).map((s) => s.action)).toEqual(["go_to"]);

    const blind = await logOf([start, command("Однеси ја коцката.", "goal"), obs, plan("go_to"), verdict(true), stepStart("steps/0", "go_to"), stepEnd("steps/0", "done"), ["goal.end", { status: "done", say: "Готово." }]]);
    expect(exportVlaSteps(blind)).toEqual([]);

    const typed = await logOf([start, command("Вози напред."), ...vlaRun("g".repeat(64), "drive")]);
    expect(exportVlaSteps(typed)).toEqual([]);
  });

  it("numbers steps per episode", async () => {
    const rows = exportVlaSteps(
      await logOf([
        start,
        command("Прва цел.", "vla"),
        ...vlaRun("a".repeat(64), "drive"),
        ["goal.end", { status: "done", say: "Готово." }],
        command("Втора цел.", "vla"),
        ...vlaRun("b".repeat(64), "turn"),
        ["goal.end", { status: "budget", say: "Застанав." }],
      ]),
    );
    expect(rows.map((s) => [s.episode, s.step, s.done, s.success])).toEqual([
      [`${SESSION}/1`, 1, true, true],
      [`${SESSION}/2`, 1, true, false],
    ]);
  });
});

describe("clarifications", () => {
  it("keeps the answers a plan was made after", async () => {
    const episodes = exportEpisodes(
      await logOf([
        start,
        command("Донеси ја коцката."),
        obs,
        ["plan", { v: 1, kind: "ask", question: "Која коцка?" }],
        ["ask", { question: "Која коцка?" }],
        ["answer", { text: "Црвената." }],
        plan("go_to"),
        verdict(true),
        ["plan.end", { status: "completed", rule: null, actions: 1, distance_m: 1 }],
      ]),
    );
    const turns = episodes[0]!.turns;
    expect(turns[0]!.clarifications).toEqual([]);
    expect(turns[1]!.clarifications).toEqual([{ question: "Која коцка?", answer: "Црвената." }]);
    expect(episodes[0]!.outcome).toBe("completed");
  });
});

