import { canonicalJson, createAuditLog, sha256Hex } from "./audit.ts";
import { guardCall, runPlan, stopDriver } from "./executor.ts";
import type { ExecDeps, Guarded, GuardDeps, Usage } from "./executor.ts";
import { runLoop } from "./goal.ts";
import { msg } from "./messages.mk.ts";
import { lintDriver } from "./pack.ts";
import { plan } from "./planner.ts";
import { validate } from "./validator.ts";
import type {
  AuditRecord,
  Emit,
  Event,
  EventMap,
  EventType,
  LoopMode,
  Mode,
  Observation,
  PlanInput,
  Scalar,
  Session,
  SessionDeps,
  Source,
} from "./types.ts";

/** The observation event never carries image data, only its hash. */
async function observationEvent(obs: Observation): Promise<EventMap["observation"]> {
  let image: EventMap["observation"]["image"] = null;
  if (obs.image) {
    const raw = atob(obs.image.data_b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    image = { sha256: await sha256Hex(bytes), width: obs.image.width, height: obs.image.height };
  }
  return { sensors: obs.sensors, pose: obs.pose, entities: obs.entities, image };
}

const FRAMEWORK = "vezilka-robots 0.1.0";
/** Waits for a person are wall time: a paused simulation must not shorten them. */
const CONFIRM_MS = 30_000;
const ANSWER_MS = 60_000;
const PREVIEW_MS = 600_000;
const MAX_TEXT = 500;
/** A robot that never answers connect must not leave the first command pending for ever. */
const CONNECT_MS = 10_000;
const CLARIFY_ROUNDS = 2;

/** Rejects when the promise has not settled within ms of wall time. */
async function limitWall<T>(call: Promise<T>, ms: number, why: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call,
      new Promise<never>((_res, reject) => {
        timer = setTimeout(() => reject(new Error(why)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    void call.catch(() => undefined); // an abandoned call must not raise an unhandled rejection
  }
}

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export function createSession(deps: SessionDeps): Session {
  const { pack, driver, clock } = deps;
  const id = crypto.randomUUID();
  const log = createAuditLog(deps.record);
  let seq = 0;
  /** A sink or audit failure must not stop the robot: it is kept and thrown once the flow ends. */
  let failure: unknown = null;
  let running = false;
  let latched: "estop" | "fatal" | null = null;
  let last: Observation | null = null;
  let gate = deferred<void>();
  let abort: AbortController | null = null;
  let waitingConfirm: ((approved: boolean) => void) | null = null;
  let waitingAnswer: ((text: string | null) => void) | null = null;

  const emit: Emit = (type, data) => {
    const telemetry = type === "telemetry";
    // JSON turns NaN and Infinity into null, "no reading". The log refuses to hash them, and one refused
    // event would break the sequence and silence the log for the rest of the session.
    const clean: unknown = telemetry ? data : JSON.parse(JSON.stringify(data));
    const event = {
      seq: telemetry ? seq - 1 : seq,
      ts: new Date().toISOString(),
      session: id,
      type: type as EventType,
      data: clean,
    } as Event;
    if (!telemetry) {
      try {
        log.append(event);
        seq++; // only a logged event uses a number, so the chain has no hole
      } catch (err) {
        if (failure === null) failure = err;
      }
    }
    try {
      deps.sink(event);
    } catch (err) {
      if (failure === null) failure = err;
    }
  };

  const surface = (): void => {
    if (failure === null) return;
    const err = failure;
    failure = null;
    throw err;
  };

  const ready = (async () => {
    const reported = await limitWall(driver.connect(), CONNECT_MS, "driver.connect did not answer in 10 s");
    const issues = lintDriver(pack, reported);
    if (issues.length > 0) {
      throw new Error(issues.map((i) => `${i.rule} ${i.path}: ${i.detail}`).join("; "));
    }
    emit("session.start", {
      pack: { id: pack.id, version: pack.version, sha256: await sha256Hex(canonicalJson(pack)) },
      driver: driver.id,
      framework: FRAMEWORK,
    });
  })().catch((err: unknown) => {
    emit("error", { code: "R11", message_mk: msg("R11") });
    throw new Error(`${msg("R11")} ${(err as Error)?.message ?? String(err)}`);
  });
  ready.catch(() => {}); // command() rethrows it; an unhandled rejection would crash the host

  function wall<T>(ms: number, value: T, person: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      person,
      new Promise<T>((res) => {
        timer = setTimeout(() => res(value), ms);
      }),
      gate.promise.then(() => value),
    ]).finally(() => clearTimeout(timer));
  }

  async function askConfirm(
    path: string,
    action: string | null,
    args: Record<string, Scalar>,
    ms: number,
  ): Promise<boolean> {
    if (latched !== null) return false;
    const d = deferred<boolean>();
    waitingConfirm = d.resolve; // before emit: a sink may answer synchronously
    emit("confirm.request", { path, action, args });
    const approved = await wall(ms, false, d.promise);
    waitingConfirm = null;
    emit("confirm.reply", { path, approved });
    return approved;
  }

  async function askPerson(question: string): Promise<string | null> {
    const d = deferred<string | null>();
    waitingAnswer = d.resolve; // before emit: a sink may answer synchronously
    emit("ask", { question });
    const text = await wall<string | null>(ANSWER_MS, null, d.promise);
    waitingAnswer = null;
    if (text !== null) emit("answer", { text });
    return text;
  }

  const guardDeps: GuardDeps = { pack, clock, estopFired: () => gate.promise };

  const announce = (stop: { rule: string; stop_id: string | null; fatal: boolean; message_mk: string }): void =>
    emit("shield.stop", { ...stop, sensors: last?.sensors ?? {}, pose: last?.pose ?? null });

  /** Stops the robot on wall time. false: the stop was lost, which is fatal and must be announced. */
  async function stopRobot(): Promise<boolean> {
    if (await stopDriver(driver)) return true;
    latched = "fatal";
    return false;
  }

  const lostStop = (): void => announce({ rule: "R11", stop_id: null, fatal: true, message_mk: msg("R11") });

  /**
   * Reads the robot and logs it, racing the call against the stop button and the staleness
   * watchdog. null means the robot was stopped and nothing may run.
   */
  async function observe(withImage: boolean): Promise<Guarded<Observation>> {
    const r = await guardCall(() => driver.observe(withImage), guardDeps);
    if (!r.ok) {
      if (r.stop.rule === "R01") return r; // the stop button stopped the robot and announced itself
      const ok = await stopRobot();
      announce(r.stop);
      if (!ok) lostStop();
      latched = "fatal";
      return r;
    }
    last = r.value;
    const logged = await observationEvent(r.value);
    emit("observation", logged);
    if (r.value.image && logged.image) {
      try {
        deps.frame?.(logged.image.sha256, r.value.image);
      } catch (err) {
        if (failure === null) failure = err; // a broken viewer must not stop the robot
      }
    }
    return r;
  }

  const execDeps = (mode: Mode, usage: Usage, limits: ExecDeps["limits"], timeFrom: number): ExecDeps => ({
    pack,
    mode,
    driver,
    clock,
    emit,
    usage,
    limits,
    timeFrom,
    estopped: () => latched !== null, // a lost stop turns the latch fatal: the shield must still see it
    estopFired: () => gate.promise,
    askConfirm: (path, action, args) => askConfirm(path, action, args, CONFIRM_MS),
  });

  async function runCommand(text: string, signal: AbortSignal): Promise<void> {
    const clarifications: { question: string; answer: string }[] = [];
    for (let round = 0; ; round++) {
      const seen = await observe(false);
      if (!seen.ok) return;
      const obs = seen.value;
      const left = { actions: pack.autonomy.plan.max_actions, distance_m: pack.autonomy.plan.max_distance_m };
      const { image, ...rest } = obs;
      const input: PlanInput = {
        session: id,
        pack_id: pack.id,
        mode: "command",
        text,
        observation: rest,
        ...(clarifications.length > 0 ? { clarifications } : {}),
      };
      let result;
      try {
        result = await plan({
          input,
          requestPlan: deps.requestPlan,
          validate: (doc) => validate(doc, { pack, mode: "command", obs, left }),
          emit,
          maxCalls: 2,
          signal,
        });
      } catch (err) {
        if (!signal.aborted) throw err;
        emit("plan.end", { status: "aborted", rule: "R01", actions: 0, distance_m: 0 });
        return; // the stop button aborted the planner and announced itself
      }

      if (result.status === "ask") {
        if (round >= CLARIFY_ROUNDS) {
          emit("error", { code: "P04", message_mk: msg("P04") });
          return;
        }
        const answer = await askPerson(result.doc.question);
        if (answer === null) {
          if (latched === null) emit("error", { code: "P04", message_mk: msg("P04") });
          return;
        }
        clarifications.push({ question: result.doc.question, answer });
        continue;
      }
      if (result.status === "refuse") {
        emit("refuse", { reason_code: result.doc.reason_code, say: result.doc.say });
        emit("say", { text: result.doc.say });
        return;
      }
      if (result.status === "failed") {
        emit("error", { code: result.code, message_mk: result.message_mk });
        if (result.code === "P03") emit("plan.end", { status: "rejected", rule: null, actions: 0, distance_m: 0 });
        return;
      }
      if (result.status === "done") {
        emit("error", { code: "P02", message_mk: msg("P02") }); // "done" is not a command-mode answer
        return;
      }

      emit("say", { text: result.doc.say });
      if (pack.autonomy.command.preview === true) {
        const approved = await askConfirm("steps", null, {}, PREVIEW_MS);
        if (!approved) {
          const rule = latched !== null ? "R01" : "R10";
          emit("plan.end", { status: "aborted", rule, actions: 0, distance_m: 0 });
          return;
        }
      }
      const usage: Usage = { actions: 0, distance_m: 0 };
      const limits = {
        actions: pack.autonomy.plan.max_actions,
        distance_m: pack.autonomy.plan.max_distance_m,
        max_time_ms: null,
      };
      const run = await runPlan(result.doc, result.verdict, execDeps("command", usage, limits, clock.now()));
      if (run.stop?.fatal === true) latched = "fatal";
      return;
    }
  }

  /** goal and vla are the same loop with different limits and a different observation. */
  async function loop(mode: LoopMode, text: string, source: Source): Promise<void> {
    if (!(await accept(mode, text))) return surface();
    const controller = new AbortController();
    abort = controller;
    try {
      emit("command", { mode, text, source });
      const out = await runLoop(text, {
        mode,
        session: id,
        pack,
        driver,
        clock,
        emit,
        requestPlan: deps.requestPlan,
        estopped: () => latched !== null,
        estopFired: () => gate.promise,
        askConfirm: (path, action, args) => askConfirm(path, action, args, CONFIRM_MS),
        askPerson,
        observe,
        signal: controller.signal,
      });
      if (out.fatal) latched = "fatal";
    } finally {
      running = false;
      abort = null;
    }
    surface();
  }

  /** Shared guards. false means the call was refused and an error event says why. */
  async function accept(mode: Mode, text: string): Promise<boolean> {
    if (running) {
      emit("error", { code: "S01", message_mk: msg("S01") });
      return false;
    }
    if (latched !== null) {
      emit("error", { code: "S02", message_mk: msg("S02") });
      return false;
    }
    if ((mode === "goal" || mode === "vla") && !pack.autonomy[mode].enabled) {
      emit("error", { code: "S03", message_mk: msg("S03") });
      return false;
    }
    if (text.trim().length === 0 || text.length > MAX_TEXT) {
      emit("error", { code: "P07", message_mk: msg("P07") });
      return false;
    }
    running = true;
    try {
      await ready;
    } catch (err) {
      running = false;
      emit("error", { code: "R11", message_mk: msg("R11") });
      throw err; // the Error carries what connect or lintDriver said
    }
    return true;
  }

  return {
    id,
    async command(text: string, source: Source): Promise<void> {
      if (!(await accept("command", text))) return surface();
      const controller = new AbortController();
      abort = controller;
      try {
        emit("command", { mode: "command", text, source });
        await runCommand(text, controller.signal);
      } finally {
        running = false;
        abort = null;
      }
      surface();
    },
    goal(text: string, source: Source): Promise<void> {
      return loop("goal", text, source);
    },
    vla(text: string, source: Source): Promise<void> {
      return loop("vla", text, source);
    },
    answer(text: string): void {
      waitingAnswer?.(text);
    },
    confirm(approved: boolean): void {
      waitingConfirm?.(approved);
    },
    estop(): void {
      latched = "estop";
      emit("shield.stop", {
        rule: "R01",
        stop_id: null,
        fatal: true,
        message_mk: msg("R01"),
        sensors: last?.sensors ?? {},
        pose: last?.pose ?? null,
      });
      gate.resolve(); // ends every wait and every driver race in flight
      abort?.abort(new Error(msg("R01")));
      // the shield stops the robot through the executor too, but a press must not wait for a loop
      void stopRobot().then((ok) => {
        if (!ok) lostStop();
      });
    },
    reset(): void {
      if (running) return; // a latch is only cleared between commands
      latched = null;
      gate = deferred<void>();
    },
    log(): Promise<AuditRecord[]> {
      return log.records();
    },
    async end(): Promise<void> {
      emit("session.end", await log.head());
      await driver.disconnect();
      surface();
    },
  };
}
