import { evalCond } from "./cond.ts";
import { msg } from "./messages.mk.ts";
import { onTick, preStep } from "./shield.ts";
import type { BudgetState, Stop } from "./shield.ts";
import type {
  Capability,
  Clock,
  DoStep,
  Driver,
  Emit,
  IfStep,
  Mode,
  Observation,
  Pack,
  Plan,
  RepeatStep,
  Scalar,
  Step,
  Verdict,
} from "./types.ts";

/** Running totals, shared across the cycles of one goal. The executor adds to them. */
export type Usage = { actions: number; distance_m: number };

export type ExecDeps = {
  pack: Pack;
  mode: Mode;
  driver: Driver;
  clock: Clock;
  emit: Emit;
  usage: Usage;
  /** max_time_ms null in command mode: R07 is a goal-mode rule */
  limits: { actions: number; distance_m: number; max_time_ms: number | null };
  /** clock.now() when the goal started; only used for R07 */
  timeFrom: number;
  estopped: () => boolean;
  /** resolves when the stop button is pressed; never rejects */
  estopFired: () => Promise<void>;
  /** owns the confirm.request and confirm.reply events and the 30 s wall-time wait */
  askConfirm: (path: string, action: string, args: Record<string, Scalar>) => Promise<boolean>;
  /** wall-time between watchdog checks */
  watchdogMs?: number;
  /** wall time a driver.stop() may take before it counts as lost */
  stopWaitMs?: number;
};

export type StepOutcome = {
  path: string;
  action: string;
  args: Record<string, Scalar>;
  status: "done" | "stopped";
  rule: string | null;
  stop_id: string | null;
  distance_m: number;
};

export type ExecResult = {
  status: "completed" | "aborted";
  stop: Stop | null;
  actions: number;
  distance_m: number;
  steps: StepOutcome[];
};

export type Guarded<T> = { ok: true; value: T } | { ok: false; stop: Stop };

/** What guardCall needs; ExecDeps satisfies it. */
export type GuardDeps = { pack: Pack; clock: Clock; estopFired: () => Promise<void>; watchdogMs?: number };

const stopOf = (rule: string, message_mk: string, fatal: boolean): Stop => ({ rule, stop_id: null, fatal, message_mk });

/** wall-time between watchdog checks */
const WATCHDOG_MS = 20;
/** wall time a driver.stop() may take before it counts as lost */
const STOP_WAIT_MS = 1000;

/**
 * Races one driver call against the stop button and a watchdog that fires when the injected clock
 * has advanced past max_sensor_age_ms since the call was made. A call that throws is R11.
 * onLate is given the call that lost the race and may still be accepted later.
 */
export async function guardCall<T>(
  call: () => Promise<T>,
  deps: GuardDeps,
  onLate?: (pending: Promise<T>) => void,
): Promise<Guarded<T>> {
  const from = deps.clock.now();
  let pending: Promise<T>;
  try {
    pending = call();
  } catch {
    return { ok: false, stop: stopOf("R11", msg("R11"), true) };
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  let answered = false;
  const answer = pending.then(
    (value): Guarded<T> => {
      answered = true;
      return { ok: true, value };
    },
    (): Guarded<T> => {
      answered = true;
      return { ok: false, stop: stopOf("R11", msg("R11"), true) };
    },
  );
  try {
    return await Promise.race([
      answer,
      new Promise<Guarded<T>>((res) => {
        timer = setInterval(() => {
          if (!(deps.clock.now() - from <= deps.pack.safety.max_sensor_age_ms)) {
            res({ ok: false, stop: stopOf("R09", msg("R09"), true) });
          }
        }, deps.watchdogMs ?? WATCHDOG_MS);
      }),
      deps.estopFired().then((): Guarded<T> => ({ ok: false, stop: stopOf("R01", msg("R01"), true) })),
    ]);
  } finally {
    clearInterval(timer);
    if (!answered && onLate) onLate(pending);
  }
}

/** Stops the robot on wall time, whatever the simulation clock does. false: the stop was lost (R11). */
export async function stopDriver(driver: Driver, waitMs = STOP_WAIT_MS): Promise<boolean> {
  let call: Promise<void>;
  try {
    call = driver.stop();
  } catch {
    return false; // a driver that throws on stop has lost the robot
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    call.then(
      () => "ok" as const,
      () => "error" as const,
    ),
    new Promise<"lost">((res) => {
      timer = setTimeout(() => res("lost"), waitMs);
    }),
  ]);
  clearTimeout(timer);
  return outcome === "ok";
}

function commanded(cap: Capability | undefined, step: DoStep): number {
  const m = cap?.motion;
  if (!m) return 0;
  if (m.kind === "translate") {
    const v = step.args[m.by];
    return typeof v === "number" && Number.isFinite(v) ? Math.abs(v) : 0;
  }
  if (m.kind === "goto") return m.max_distance_m; // unknown without pose: assume the worst
  return 0;
}

/**
 * Runs one accepted plan. The only entry point to motion: a plan without an accepting verdict
 * throws before the driver is touched.
 */
export async function runPlan(plan: Plan, verdict: Verdict, deps: ExecDeps): Promise<ExecResult> {
  if (verdict.ok !== true) throw new Error("runPlan: refused, the verdict does not accept this plan");
  const { pack, driver, clock, emit, usage } = deps;
  const confirmList = pack.autonomy[deps.mode].confirm;
  const actions0 = usage.actions;
  const distance0 = usage.distance_m;
  const steps: StepOutcome[] = [];
  let stopped: Stop | null = null;
  // read through a function: TypeScript does not track the assignments made inside the closures below
  const current = (): Stop | null => stopped;
  let last: Observation | null = null;
  let halting: Promise<boolean> | null = null;

  const budget = (): BudgetState => ({
    actions: usage.actions,
    max_actions: deps.limits.actions,
    distance_m: usage.distance_m,
    max_distance_m: deps.limits.distance_m,
    time_ms: clock.now() - deps.timeFrom,
    max_time_ms: deps.limits.max_time_ms,
  });

  /** One stop path for the whole plan: every caller waits for the same stop and sees its outcome. */
  function haltDriver(): Promise<boolean> {
    if (!halting) halting = stopDriver(driver, deps.stopWaitMs);
    return halting;
  }

  function emitStop(s: Stop): void {
    emit("shield.stop", {
      rule: s.rule,
      stop_id: s.stop_id,
      fatal: s.fatal,
      message_mk: s.message_mk,
      sensors: last?.sensors ?? {},
      pose: last?.pose ?? null,
    });
  }

  /** Stops the robot and records the stop. R01 is announced by estop() itself, exactly once. */
  async function halt(s: Stop): Promise<void> {
    stopped = s;
    const ok = await haltDriver();
    if (s.rule === "R01") return; // the stop button owns its report, lost stop included
    emitStop(s);
    if (!ok) {
      const lost = stopOf("R11", msg("R11"), true);
      emitStop(lost);
      stopped = lost;
    }
  }

  /** A reading older than max_sensor_age_ms must not pick a branch or end a loop. */
  const stale = (obs: Observation): boolean => !(clock.now() - obs.t <= pack.safety.max_sensor_age_ms);

  async function tryObserve(): Promise<Guarded<Observation>> {
    const r = await guardCall(() => driver.observe(false), deps);
    if (r.ok) last = r.value;
    return r;
  }

  async function endStep(
    s: Stop,
    path: string,
    action: string,
    args: Record<string, Scalar>,
    startedAt: number | null,
    distance_m: number,
  ): Promise<void> {
    await halt(s);
    if (startedAt !== null) usage.actions += 1; // a step stopped midway still used an action
    emit("step.end", {
      path,
      status: "stopped",
      rule: s.rule,
      duration_ms: startedAt === null ? 0 : clock.now() - startedAt,
      distance_m,
    });
    steps.push({ path, action, args, status: "stopped", rule: s.rule, stop_id: s.stop_id, distance_m });
  }

  async function runDo(step: DoStep, path: string): Promise<void> {
    const cap = pack.capabilities[step.action];
    const title = cap?.title_mk ?? step.action;
    const check = (obs: Observation): Stop | null =>
      preStep({ pack, step, path, obs, now: clock.now(), estop: deps.estopped(), budget: budget() });

    let seen = await tryObserve();
    if (!seen.ok) return await endStep(seen.stop, path, step.action, step.args, null, 0);
    let bad = check(seen.value);
    if (bad) return await endStep(bad, path, step.action, step.args, null, 0);

    if (confirmList === "*" || confirmList.includes(step.action)) {
      const approved = await deps.askConfirm(path, step.action, step.args);
      if (deps.estopped()) return await endStep(stopOf("R01", msg("R01"), true), path, step.action, step.args, null, 0);
      if (!approved) {
        return await endStep(stopOf("R10", msg("R10", { title }), false), path, step.action, step.args, null, 0);
      }
      // the observation is up to 30 s old now: look again before moving
      seen = await tryObserve();
      if (!seen.ok) return await endStep(seen.stop, path, step.action, step.args, null, 0);
      bad = check(seen.value);
      if (bad) return await endStep(bad, path, step.action, step.args, null, 0);
    }

    emit("step.start", { path, action: step.action, args: step.args });
    const startedAt = clock.now();
    const startPose = seen.value.pose;
    let prev: Observation = seen.value;
    let travel = 0;
    /** Without pose the distance cannot be measured, so the commanded distance is charged in full. */
    const settle = (): number => {
      if (pack.pose) return travel;
      const d = commanded(cap, step);
      usage.distance_m += d;
      return travel + d;
    };

    const accepted = await guardCall(() => driver.start(step.action, step.args), deps, (pending) => {
      // a start that lost the race may still be accepted after the stop was sent
      void haltDriver();
      void pending.then(() => stopDriver(driver, deps.stopWaitMs), () => undefined);
    });
    if (!accepted.ok) return await endStep(accepted.stop, path, step.action, step.args, startedAt, 0);

    for (;;) {
      const t = await guardCall(() => driver.tick(), deps);
      if (!t.ok) return await endStep(t.stop, path, step.action, step.args, startedAt, settle());
      const tick = t.value;
      if (pack.pose && prev.pose && tick.obs.pose) {
        const d = Math.hypot(tick.obs.pose.x - prev.pose.x, tick.obs.pose.y - prev.pose.y);
        travel += d;
        usage.distance_m += d;
      }
      prev = tick.obs;
      last = tick.obs;
      emit("telemetry", { pose: tick.obs.pose, sensors: tick.obs.sensors });
      const bump = onTick({
        pack,
        step,
        obs: tick.obs,
        now: clock.now(),
        estop: deps.estopped(),
        startedAt,
        startPose,
        budget: budget(),
        state: tick.state,
      });
      if (bump) return await endStep(bump, path, step.action, step.args, startedAt, settle());
      if (tick.state === "done") break;
    }

    usage.actions += 1;
    const distance_m = settle();
    emit("step.end", { path, status: "done", rule: null, duration_ms: clock.now() - startedAt, distance_m });
    steps.push({ path, action: step.action, args: step.args, status: "done", rule: null, stop_id: null, distance_m });
  }

  async function runIf(step: IfStep, path: string): Promise<void> {
    const seen = await tryObserve();
    if (!seen.ok) return await halt(seen.stop);
    if (stale(seen.value)) return await halt(stopOf("R09", msg("R09"), true));
    const value = evalCond(step.cond, seen.value.sensors);
    if (value === null) return await halt(stopOf("R09", msg("R09"), true)); // a condition never guesses
    const taken = value ? "then" : "else";
    emit("branch", { path, cond: step.cond, value: seen.value.sensors[step.cond.sensor]!, taken });
    await runList(value ? step.then : step.else, `${path}/${taken}`);
  }

  async function runRepeat(step: RepeatStep, path: string): Promise<void> {
    for (let pass = 1; pass <= step.times; pass++) {
      const until = step.until;
      if (until) {
        const seen = await tryObserve();
        if (!seen.ok) return await halt(seen.stop);
        if (stale(seen.value)) return await halt(stopOf("R09", msg("R09"), true));
        const met = evalCond(until, seen.value.sensors);
        if (met === null) return await halt(stopOf("R09", msg("R09"), true));
        if (met) {
          emit("loop", { path, pass, of: step.times, until_met: true });
          return;
        }
      }
      emit("loop", { path, pass, of: step.times, until_met: false });
      await runList(step.body, `${path}/body`);
      if (current()) return;
    }
  }

  async function runList(list: Step[], path: string): Promise<void> {
    for (let i = 0; i < list.length; i++) {
      if (current()) return; // a failed step ends the plan; nothing is skipped and continued
      const step = list[i];
      if (!step) continue;
      const at = `${path}/${i}`;
      if (step.op === "do") await runDo(step, at);
      else if (step.op === "if") await runIf(step, at);
      else await runRepeat(step, at);
    }
  }

  await runList(plan.steps, "steps");
  const end = current();
  const actions = usage.actions - actions0;
  const distance_m = usage.distance_m - distance0;
  const status = end ? "aborted" : "completed";
  emit("plan.end", { status, rule: end?.rule ?? null, actions, distance_m });
  return { status, stop: end, actions, distance_m, steps };
}
