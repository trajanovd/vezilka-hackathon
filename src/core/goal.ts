import { runPlan } from "./executor.ts";
import type { ExecDeps, ExecResult, Guarded, Usage } from "./executor.ts";
import { canPlace, createMemory } from "./memory.ts";
import { msg } from "./messages.mk.ts";
import { plan } from "./planner.ts";
import { validate } from "./validator.ts";
import type {
  Budget,
  Clock,
  Driver,
  Emit,
  EventMap,
  LoopMode,
  Observation,
  Pack,
  Plan,
  PlanInput,
  RequestPlan,
  Scalar,
} from "./types.ts";

export type LoopDeps = {
  /** goal: the model sees entities and the pose. vla: it sees one camera frame and the sensors. */
  mode: LoopMode;
  session: string;
  pack: Pack;
  driver: Driver;
  clock: Clock;
  emit: Emit;
  requestPlan: RequestPlan;
  estopped: () => boolean;
  estopFired: () => Promise<void>;
  askConfirm: (path: string, action: string, args: Record<string, Scalar>) => Promise<boolean>;
  /** emits ask and answer; null when nobody answered in time or the stop button was pressed */
  askPerson: (question: string) => Promise<string | null>;
  /** emits observation; a stop means the robot was stopped and nothing may run */
  observe: (withImage: boolean) => Promise<Guarded<Observation>>;
  signal: AbortSignal;
};

/** Cycles the model is reminded of. With three it forgot what it had already delivered. */
const HISTORY = 8;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** One line per cycle, in the shape of section 4.3. */
function historyLine(n: number, run: ExecResult): string {
  if (run.steps.length === 0) return `cycle ${n}: nothing ran`;
  const parts = run.steps.map((s) => {
    const args = Object.values(s.args)
      .map((v) => (typeof v === "number" ? String(round2(v)) : String(v)))
      .join(", ");
    const head = args === "" ? s.action : `${s.action}(${args})`;
    if (s.status === "done") return `${head} ok`;
    return `${head} stopped by ${s.stop_id ?? s.rule} after ${round2(s.distance_m)} m`;
  });
  return `cycle ${n}: ${parts.join("; ")}`;
}

/**
 * The observe-plan-act loop of section 6.4, for both loop modes. Returns fatal: true when the
 * session must latch until reset(). Budgets, model calls and cycles are counted here; the shield
 * enforces them step by step.
 */
export async function runLoop(text: string, deps: LoopDeps): Promise<{ fatal: boolean }> {
  const { pack, emit, clock, driver, mode } = deps;
  const g = pack.autonomy[mode];
  const vla = mode === "vla";
  const usage: Usage = { actions: 0, distance_m: 0 };
  const timeFrom = clock.now();
  const history: string[] = [];
  const clarifications: { question: string; answer: string }[] = [];
  let cycles = 0;
  let modelCalls = 0;
  let failures = 0;
  let spoke = false;
  const memory = vla && canPlace(pack) ? createMemory(pack) : null;

  const end = (status: EventMap["goal.end"]["status"], say: string, fatal = false): { fatal: boolean } => {
    emit("goal.end", { status, say });
    return { fatal };
  };

  const left = (): Budget => ({
    cycles: g.max_cycles - cycles,
    actions: g.max_actions - usage.actions,
    distance_m: round2(g.max_distance_m - usage.distance_m),
    time_s: round2(g.max_time_s - (clock.now() - timeFrom) / 1000),
    model_calls: g.max_model_calls - modelCalls,
  });

  for (;;) {
    if (cycles >= g.max_cycles) return end("budget", msg("goal_budget"));
    const n = cycles + 1;
    const l = left();
    emit("cycle", { n, left: l });
    if (l.actions <= 0 || l.distance_m <= 0 || l.time_s <= 0 || l.model_calls <= 0) {
      return end("budget", msg("goal_budget"));
    }

    const seen = await deps.observe(vla || (g.send_image && pack.camera !== null));
    if (!seen.ok) return end("stopped", seen.stop.message_mk, seen.stop.fatal);
    const obs = seen.value;

    const { image, head, ...rest } = obs;
    if (vla && !image) {
      // driving on sensors alone is not what the person asked for, and the model cannot see
      emit("error", { code: "S04", message_mk: msg("S04") });
      return end("failed", msg("S04"));
    }
    const input: PlanInput = {
      session: deps.session,
      pack_id: pack.id,
      mode,
      text,
      observation: vla ? { ...rest, entities: [], pose: null } : rest,
      history: history.slice(-HISTORY),
      left: l,
      ...(image ? { image } : {}),
      ...(!vla && failures > 0 ? { think: true } : {}),
      ...(memory && obs.pose ? { memory: memory.text(obs.pose, head) } : {}),
      ...(clarifications.length > 0 ? { clarifications } : {}),
    };

    let result, aim = "";
    try {
      result = await plan({
        input,
        requestPlan: deps.requestPlan,
        complete: (raw) => {
          const doc = raw as Plan | null;
          if (!memory || !obs.pose || doc?.kind !== "plan" || !Array.isArray(doc.steps)) return raw;
          memory.keep(doc, obs.pose, head, n);
          const full = memory.expand(doc, obs.pose);
          aim = full.note;
          return full.doc;
        },
        validate: (doc) =>
          // the model never sees entities, but the shield and the validator use the real pose
          validate(doc, {
            pack,
            mode,
            obs: vla ? { ...obs, entities: [] } : obs,
            left: {
              actions: l.actions,
              distance_m: Math.min(l.distance_m, g.max_plan_distance_m ?? Number.POSITIVE_INFINITY),
            },
          }),
        emit,
        maxCalls: vla ? 1 : l.model_calls >= 2 ? 2 : 1,
        signal: deps.signal,
      });
    } catch (err) {
      if (!deps.signal.aborted) throw err;
      return end("stopped", msg("R01"), true); // the stop button aborted the planner; it announced itself
    }
    modelCalls += result.calls;

    if (result.status === "done") return end("done", result.doc.say);
    if (result.status === "refuse") {
      emit("refuse", { reason_code: result.doc.reason_code, say: result.doc.say });
      return end("refused", result.doc.say);
    }
    if (result.status === "ask") {
      if (clarifications.length >= 2) {
        emit("error", { code: "P04", message_mk: msg("P04") });
        return end("failed", msg("P04"));
      }
      const answer = await deps.askPerson(result.doc.question);
      if (answer === null) return end("stopped", msg("goal_no_answer"), deps.estopped());
      clarifications.push({ question: result.doc.question, answer });
      history.push(`cycle ${n}: asked „${result.doc.question}“, answer „${answer}“`);
      cycles++;
      continue;
    }
    if (result.status === "failed") {
      emit("error", { code: result.code, message_mk: result.message_mk });
      if (result.code === "P05" || result.code === "P08") return end("failed", result.message_mk);
      failures++;
      const first = vla ? result.violations[0] : undefined;
      history.push(first ? `cycle ${n}: rejected: ${first.detail}` : `cycle ${n}: no plan (${result.code})`);
      if (failures >= g.max_consecutive_failures) return end("failed", msg("goal_failed"));
      cycles++;
      continue;
    }

    // one spoken sentence per vla step would never stop talking: say the first one only
    if (!vla || !spoke) emit("say", { text: result.doc.say });
    spoke = true;
    const exec: ExecDeps = {
      pack,
      mode,
      driver,
      clock,
      emit,
      usage,
      limits: { actions: g.max_actions, distance_m: g.max_distance_m, max_time_ms: g.max_time_s * 1000 },
      timeFrom,
      estopped: deps.estopped,
      estopFired: deps.estopFired,
      askConfirm: deps.askConfirm,
    };
    const run = await runPlan(result.doc, result.verdict, exec);
    const now = memory && run.steps.some((s) => pack.capabilities[s.action]?.effects) ? await deps.observe(false) : null;
    history.push(historyLine(n, run).replace(": ", `: ${aim}`) + (now?.ok && now.value.pose ? memory!.after(run, now.value.pose) : ""));
    if (run.status === "completed") failures = 0;
    else if (run.stop?.fatal === true) return end("stopped", run.stop.message_mk, true);
    else failures++;
    if (failures >= g.max_consecutive_failures) return end("failed", msg("goal_failed"));
    cycles++;
  }
}
