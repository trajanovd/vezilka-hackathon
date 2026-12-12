// Wires the framework session to the simulator and the panels. It holds no rule about what is safe or
// allowed: every movement, manual driving included, goes through Session.
import { httpRequestPlan } from "../core/planner.ts";
import { createSession } from "../core/session.ts";
import type { Event, EventMap, EventType, Mode, Observation, Pack, PlanDoc, RequestPlan, Session, Source, Verdict } from "../core/types.ts";
import { checkFinal, type Final } from "../sim/expect.ts";
import { createSimDriver, type SimDriver } from "../sim/sim-driver.ts";
import type { SimState } from "../sim/sim.ts";
import type { World } from "../sim/world.ts";
import type { App, Landing, Mission, UiEvents, UiState, Viewport, ViewportDeps } from "./contracts.ts";
import * as data from "./data.ts";
import { environment } from "./env/index.ts";
import { schedule } from "./landing.ts";
import { createPacer } from "./pacer.ts";
import { inMetres } from "./scale.ts";
import { createSpeaker } from "./voice.ts";

type Any = (data: never, e?: Event) => void;
type Recorded = Mission["recorded"][number];
type Setup = NonNullable<Mission["setup"]>;

const same = (a: string, b: string) => a.trim().toLocaleLowerCase("mk") === b.trim().toLocaleLowerCase("mk");
const comma = (v: number, digits = 2) => v.toFixed(digits).replace(".", ",");
/** What is still missing, in the visitor's words. checkFinal decides; its own messages are for developers. */
export function unmet(final: Final, s: SimState): string[] {
  const out: string[] = [], e = s.entities.find((x) => x.id === final.entity_in_zone?.entity), z = s.entities.find((x) => x.id === final.entity_in_zone?.zone);
  const off = e && z ? Math.hypot(e.x - z.x, e.y - z.y) : 0;
  if (e && z && off > (z.radius_m ?? 0)) out.push(`${e.name_mk}: ${comma(off)} m до ${z.name_mk}`);
  if (final.holding !== undefined && final.holding !== (s.held !== null)) out.push(final.holding ? "Роботот не држи предмет." : "Роботот сè уште го држи предметот.");
  for (const [row, wet] of Object.entries(s.field?.wet ?? {})) {
    const name = s.obstacles.find((o) => o.id === row)?.name_mk ?? row, done = wet.filter(Boolean).length;
    if (!final.rows_sprayed) break;
    if (final.rows_sprayed.includes(row)) { if (done < wet.length) out.push(`${name}: испрскани ${done} од ${wet.length} дрвја`); }
    else if (done > 0) out.push(`${name}: испрскан, а не требаше`);
  }
  if (final.pose && !out.length) out.push("Роботот не е на бараното место.");
  return out;
}
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export async function createApp(
  makeViewport: (deps: ViewportDeps) => Viewport,
  start: { world: string; mission: string | null },
): Promise<App> {
  // ---------------------------------------------------------------- small event bus
  const handlers = new Map<string, Set<Any>>();
  const on = (key: string, fn: Any) => {
    const set = handlers.get(key) ?? new Set();
    handlers.set(key, set.add(fn));
    return () => void set.delete(fn);
  };
  const fire = (key: string, payload: unknown, e?: Event) => handlers.get(key)?.forEach((fn) => fn(payload as never, e));
  const fireUi = <K extends keyof UiEvents>(type: K, payload: UiEvents[K]) => fire("ui:" + type, payload);

  let ui: UiState = {
    phase: "idle", mode: "command", model: { status: "unknown", name: null }, selection: null, paused: false, speed: 1,
    hidden: new Set(), sound: localStorage.getItem("sound") !== "off", recorded: false, locked: false, mission: null, edited: false, cursor: null,
  };
  const watchers = new Set<(u: UiState, prev: UiState | null) => void>();
  const set = (patch: Partial<UiState>) => {
    const prev = ui;
    if (Object.entries(patch).every(([k, v]) => prev[k as keyof UiState] === v)) return;
    ui = { ...prev, ...patch };
    watchers.forEach((fn) => fn(ui, prev));
    viewport.invalidate();
  };

  // ---------------------------------------------------------------- what is loaded
  let world!: World, pack!: Pack, driver!: SimDriver, session!: Session;
  let sensors: Observation["sensors"] = {};
  let setup: Setup | undefined;
  let layout = -1;
  let events: Event[] = [];
  const pacer = createPacer();
  /** Demo tempo in the looping modes: the robot waits, so a person can follow each stage of the VLA card.
   * check_ms: a landed plan stays still this long before it moves. rest_ms: after a plan, the next look waits this long. */
  const TEMPO = { check_ms: 1600, rest_ms: 1400 };
  let restUntil = 0;

  const viewport = inMetres(makeViewport)({
    pick: (id) => app.do.select(id),
    move: (id, to) => app.do.move(id, to),
    cursor: (cursor) => set({ cursor }),
    distance: () => (typeof sensors["distance_front_m"] === "number" ? sensors["distance_front_m"] : null),
    loadEnvironment: environment,
  });
  const speaker = createSpeaker((on) => fireUi("speaking", { on }));

  // ---------------------------------------------------------------- who answers: the model or a recording
  const live = httpRequestPlan("", (d) => fireUi("thought", d));
  /** Answers waiting to be replayed instead of calling the model. One answer is also used for the retry. */
  let replay: { answers: unknown[]; by: Recorded["source"]; model: string | null } | null = null;
  const requestPlan: RequestPlan = async (input, signal) => {
    if (!replay) return live(input, signal);
    const answer = input.mode !== "command" && replay.answers.length > 1 ? replay.answers.shift() : replay.answers[0];
    return { raw: JSON.stringify(answer), latency_ms: 0, ...(replay.model ? { model: replay.model } : {}) };
  };

  // ---------------------------------------------------------------- session events
  let source: Source = "text", asked = "";
  let doc: PlanDoc | null = null;
  let verdict: Verdict | null = null;

  const land = (): void => {
    if (doc?.kind !== "plan" || !verdict) return;
    const instant = reducedMotion();
    const s = instant ? { steps: schedule(doc).steps.map((x) => ({ ...x, at_ms: 0 })), duration_ms: 0 } : schedule(doc);
    const l: Landing = {
      doc, verdict, ...s, started_at: performance.now(), from: { ...driver.state.pose }, entities: structuredClone(driver.state.entities),
      mode: ui.mode, recorded: !!ui.recorded, instant,
    };
    // In the looping modes nobody clicks, so the robot waits for its plan to finish landing.
    if (ui.mode !== "command") pacer.holdUntil(Math.max(l.started_at + l.duration_ms + 250, l.started_at + TEMPO.check_ms));
    viewport.floor.land(l);
    fireUi("land", l);
    viewport.invalidate();
  };
  const readSensors = async () => {
    sensors = (await driver.observe(false)).sensors;
    fireUi("sensors", sensors);
    viewport.invalidate();
  };
  const finish = () => {
    const final = ui.mission?.expect.final;
    if (!final || source === "manual") return;
    // In the looping modes people ask for other things than the mission does.
    if (ui.mode !== "command" && !same(asked, ui.mission?.goal ?? "")) return;
    const { ok } = checkFinal(final, driver.state);
    // Somebody who asked for another thing did not fail the mission.
    const own = [ui.mission!.goal ?? "", ...ui.mission!.suggest, ...ui.mission!.recorded.map((r) => r.text)];
    if (!ok && !own.some((t) => same(t, asked))) return;
    fireUi("mission.result", { ok, failures: ok ? [] : unmet(final, driver.state) });
  };

  const react: { [K in EventType]?: (d: EventMap[K]) => void } = {
    command: () => { restUntil = 0; doc = null; verdict = null; viewport.floor.clear(); viewport.robot.light("thinking"); set({ phase: "planning" }); },
    plan: (d) => { doc = d; },
    verdict: (v) => { verdict = v; if (v.ok && doc?.kind === "plan") land(); },
    ask: () => set({ phase: "asking" }),
    answer: () => set({ phase: "planning" }),
    refuse: () => { viewport.robot.light("off"); set({ phase: "rejected" }); },
    "confirm.request": ({ path }) => {
      if (path !== "steps") return;
      viewport.robot.light("ready");
      if (source === "manual") queueMicrotask(() => session.confirm(true));
      else set({ phase: "preview" });
    },
    "step.start": ({ path }) => { viewport.robot.light("running"); viewport.floor.run(path); set({ phase: "running" }); },
    "step.end": () => viewport.floor.run(null),
    observation: (o) => { sensors = o.sensors; fireUi("sensors", sensors); },
    telemetry: (t) => { sensors = t.sensors; fireUi("sensors", sensors); },
    "shield.stop": (s) => {
      viewport.robot.light("stopped");
      viewport.floor.stopMarker(s.pose ?? driver.state.pose, s.message_mk, s.rule);
      if (s.fatal) set({ locked: true });
    },
    "plan.end": ({ status, rule, actions }) => {
      // Откажи before the first step: nothing happened, so there is no result to show.
      if (status === "aborted" && rule === "R10" && actions === 0 && ui.phase !== "running") {
        viewport.floor.clear();
        viewport.robot.light("off");
        return set({ phase: "idle" });
      }
      if (status === "rejected") { viewport.robot.light("off"); land(); }
      else viewport.floor.settle();
      if (ui.mode !== "command") { restUntil = performance.now() + TEMPO.rest_ms; return set({ phase: "planning" }); }
      set({ phase: status === "rejected" ? "rejected" : "done" });
      if (status !== "rejected") { if (status === "completed") viewport.robot.light("off"); finish(); }
    },
    cycle: () => { viewport.robot.light("thinking"); set({ phase: "planning" }); },
    "goal.end": ({ status, say }) => { if (ui.sound) speaker.say(say); if (status !== "stopped") viewport.robot.light("off");
      // The model could not be reached: nothing was tried, so there is nothing to judge.
      if (ui.phase === "unavailable") return;
      set({ phase: "done" });
      queueMicrotask(finish); // after the robot's own claim
    },
    say: ({ text }) => { if (source !== "manual" && ui.sound) speaker.say(text); },
    error: ({ code }) => {
      // One unreadable answer does not end a loop: it looks again, and goal.end says when it gives up.
      if (code.startsWith("S") || (code === "P02" && ui.mode !== "command")) return;
      viewport.robot.light("off");
      set({ phase: ["P01", "P05", "P08"].includes(code) ? "unavailable" : "rejected" });
      if (code === "P01") set({ model: { ...ui.model, status: "down" } });
    },
  };
  const sink = (e: Event) => {
    if (e.type !== "telemetry") events.push(e);
    (react[e.type] as ((d: unknown) => void) | undefined)?.(e.data);
    fire(e.type, e.data, e);
    fire("*", e);
    viewport.invalidate();
  };

  // ---------------------------------------------------------------- loading and resetting
  async function openWorld(id: string, mission: Mission | null) {
    await halt();
    await session?.end();
    world = data.world(id);
    pack = data.pack(world.packs[0]!);
    events = [];
    driver = createSimDriver(world, pack, {
      gate: pacer.gate,
      ...(mission?.setup ? { setup: mission.setup } : {}),
      ...(pack.camera ? { renderImage: async () => {
        // the tempo's rest; simulator time stands still meanwhile, so no sensor-age rule notices
        await new Promise((r) => setTimeout(r, Math.max(0, restUntil - performance.now())));
        const image = await viewport.robotEye(pack.camera!.width, pack.camera!.height);
        fireUi("frame", image);
        return image;
      } } : {}),
    });
    session = createSession({ pack, driver, requestPlan, clock: driver.clock, sink });
    viewport.bind(() => driver.state);
    await viewport.load(world, pack);
    restart(mission, mission?.setup);
  }
  /** Same room, fresh start. */
  function restart(mission: Mission | null, to: Setup | undefined) {
    setup = to;
    doc = verdict = null;
    driver.reset(to ?? {}); // without an argument the driver goes back to the setup it was created with
    viewport.floor.clear();
    viewport.robot.light("off");
    // A mission that only gives a goal starts in goal mode; the script beside it runs as a command.
    set({ mission, phase: "idle", edited: false, recorded: false, selection: null, mode: mission?.goal ? "goal" : "command" });
    fireUi("scene", { world, pack, mission });
    void readSensors();
  }
  /** Ends whatever runs. The log keeps it as what it was: a person stopped the robot. */
  let busy: Promise<void> | null = null;
  async function halt() {
    if (!busy) return;
    session.estop();
    await busy;
    session.reset();
    set({ locked: false });
  }
  function run(go: () => Promise<void>) {
    if (busy) return;
        busy = go().catch((err: unknown) => console.error(err)).finally(() => {
      busy = null;
      replay = null;
      if (ui.phase === "planning" || ui.phase === "running") set({ phase: "idle" });
      void readSensors();
    });
  }
  function ask(text: string, from: Source, mode: Mode = ui.mode) {
    if (busy || ui.locked) return;
    source = from;
    asked = text;
    set({ recorded: from === "recorded" && replay ? replay.by : false, mode });
    run(() => (mode === "command" ? session.command(text, from) : session[mode](text, from).finally(endGoal)));
  }
  /** Frees the one goal slot of the public server. A recorded goal never took it. */
  function endGoal() {
    if (source !== "recorded") void fetch("/api/goal/end", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ session: session.id }) }).catch(() => {});
  }
  // A page that is reloaded or closed during a run would hold the slot for another 90 s. Stop first: a reload cancels
  // the open request, and the planner's retry of it would take the slot again just after it was released.
  addEventListener("pagehide", () => {
    if (!busy || ui.mode === "command" || source === "recorded") return;
    session.estop();
    navigator.sendBeacon("/api/goal/end", new Blob([JSON.stringify({ session: session.id })], { type: "application/json" }));
  });
  const example = (text: string): Recorded | null => {
    const e = pack.examples.find((x) => same(x.text, text));
    return e ? { text: e.text, answer: e.answer, source: "team" } : null;
  };

  // A run brings the camera to the robot and gives the room back afterwards, unless the visitor is holding the camera.
  let brought = false;
  watchers.add((now, prev) => {
    if (now.phase === prev?.phase || source === "manual") return;
    if (now.phase === "running" && viewport.view === "iso") { brought = true; viewport.setView("follow"); }
    else if (brought && now.phase !== "running" && now.phase !== "planning") { brought = false; if (viewport.view === "follow") viewport.setView("iso"); }
  });

  // A robot with a camera shows its eye all the time, idle included; driving it by hand is the visitor's own view.
  watchers.add((now) => viewport.peek(!!pack.camera && (source !== "manual" || ["planning", "asking", "running"].includes(now.phase))));

  const app: App = {
    get pack() { return pack; },
    get world() { return world; },
    get sim() { return driver.state; },
    get sensors() { return sensors; },
    get ui() { return ui; },
    get events() { return events; },
    viewport,
    catalog: { worlds: data.worldList, missions: data.missions },
    on: (type, fn) => on(type, fn as Any),
    onAny: (fn) => on("*", fn as unknown as Any),
    onUi: (type, fn) => on("ui:" + type, fn as Any),
    watch: (fn) => { watchers.add(fn); fn(ui, null); return () => void watchers.delete(fn); },
    do: {
      send: (text, from) => ask(text, from),
      answer: (text) => session.answer(text),
      confirm: (ok) => session.confirm(ok),
      estop: () => { session.estop(); set({ locked: true }); viewport.robot.light("stopped"); },
      resetStop: () => { session.reset(); set({ locked: false }); viewport.robot.light("off"); },
      resetScene: () => void halt().then(() => restart(ui.mission, setup)),
      recordedFor: (text) => (ui.edited ? null : ui.mission?.recorded.find((r) => same(r.text, text)) ?? null) ?? example(text),
      useRecorded: (text) => void halt().then(() => {
        const r = app.do.recordedFor(text);
        if (!r) return;
        replay = { answers: [r.answer], by: r.source, model: r.model ?? null };
        ask(text, "recorded", "command");
      }),
      manual: (move) => {
        if (busy || ui.locked) return;
        const turn = move === "left" || move === "right";
        const hit = Object.entries(pack.capabilities).find(([, c]) => turn ? c.motion.kind === "rotate" : c.motion.kind === "translate" && c.motion.direction === (move === "back" ? "backward" : "forward"));
        if (!hit) return;
        const [action, cap] = hit;
        const by = (cap.motion as { by: string }).by;
        const value = turn ? (move === "left" ? 15 : -15) : 0.25;
        replay = { answers: [{ v: 1, kind: "plan", say: cap.title_mk, steps: [{ op: "do", action, args: { [by]: value } }] }], by: "team", model: null };
        ask(cap.title_mk, "manual", "command");
      },
      openWorld: (id) => void openWorld(id, null),
      openMission: (id) => {
        const mission = data.missions.find((m) => m.id === id) ?? null;
        layout = -1;
        if (mission && mission.world !== world.id) void openWorld(mission.world, mission);
        else void halt().then(() => restart(mission, mission?.setup));
      },
      shuffle: () => void halt().then(() => {
        const all = ui.mission?.layouts;
        if (!all?.length) return;
        layout = (layout + 1) % all.length;
        restart(ui.mission, all[layout]);
      }),
      runScript: () => void halt().then(() => {
        const r = ui.mission?.recorded[0];
        if (!r) return;
        restart(ui.mission, currentSetup());
        replay = { answers: [r.answer], by: r.source, model: r.model ?? null };
        ask(r.text, "recorded", "command");
      }),
      runModel: () => void halt().then(() => {
        const goal = ui.mission?.goal;
        if (!goal) return;
        restart(ui.mission, currentSetup());
        ask(goal, "text", "goal");
      }),
      runRecordedGoal: () => void halt().then(() => {
        const m = ui.mission, r = m?.recorded_goal;
        if (!m?.goal || !r) return;
        layout = r.layout;
        restart(m, m.layouts?.[r.layout]);
        replay = { answers: structuredClone(r.answers), by: r.source, model: r.model ?? null };
        ask(m.goal, "recorded", "goal");
      }),
      move: (id, to) => {
        const ok = driver.move(id, to);
        if (ok) { set({ edited: true }); if (!busy) void readSensors(); viewport.invalidate(); }
        return ok;
      },
      setBattery: (pct) => { driver.setBattery(pct); if (!busy) void readSensors(); },
      setMode: (mode) => { if (!busy) set({ mode }); },
      setPaused: (paused) => { pacer.pause(paused); set({ paused }); },
      setSpeed: (speed) => { pacer.speed(speed); set({ speed }); },
      step: () => pacer.step(),
      select: (selection) => { set({ selection }); viewport.select(selection); viewport.floor.focus(selection); },
      toggleHidden: (id) => {
        const hidden = new Set(ui.hidden);
        if (!hidden.delete(id)) hidden.add(id);
        if (id === "safety" || id === "sketch") viewport.floor.show(id, !hidden.has(id));
        set({ hidden });
        viewport.hide(hidden);
      },
      setView: (v) => viewport.setView(v),
      setSound: (sound) => { localStorage.setItem("sound", sound ? "on" : "off"); if (!sound) speaker.stop(); set({ sound }); },
      downloadLog: () => void session.log().then((records) => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([records.map((r) => JSON.stringify(r)).join("\n") + "\n"], { type: "application/jsonl" }));
        a.download = `dnevnik-${session.id}.jsonl`;
        a.click();
        URL.revokeObjectURL(a.href);
      }),
      speak: (text) => speaker.say(text),
    },
  };

  /** The room as the visitor left it, with the robot and the objects back where they started. */
  function currentSetup(): Setup {
    return {
      ...setup,
      pose: setup?.pose ?? world.start,
      obstacles: Object.fromEntries(driver.state.obstacles.filter((o) => !o.fixed).map(({ id, x, y, heading_deg }) => [id, { x, y, heading_deg }])),
    };
  }

  const health = async () => {
    try {
      const h = (await (await fetch("/api/health")).json()) as { gateway?: string; model?: string | null };
      set({ model: { status: h.gateway === "up" ? "live" : "down", name: h.model ?? null } });
    } catch {
      set({ model: { status: "down", name: null } });
    }
  };

  const mission = data.missions.find((m) => m.id === start.mission) ?? null;
  await openWorld(mission?.world ?? start.world, mission);
  void health();
  setInterval(() => void health(), 30_000);
  return app;
}
