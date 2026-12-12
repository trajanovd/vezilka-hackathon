import { ZERO_HASH } from "./audit.ts";
import type { AuditRecord, DoStep, Entity, EventMap, Mode, Observation, PlanDoc, Pose, Scalar, Step, Violation } from "./types.ts";

export type EpisodeAction = {
  path: string;
  action: string;
  args: Record<string, Scalar>;
  /** "incomplete": the log ends before the step did. */
  status: "done" | "stopped" | "failed" | "incomplete";
  rule: string | null;
  duration_ms: number;
  distance_m: number;
};

export type EpisodeTurn = {
  /** null when the log ends before the observation, or a plan arrived without one. */
  observation: { sensors: Observation["sensors"]; pose: Pose | null; entities: Entity[] } | null;
  /** The question-and-answer pairs the planner had when it made this plan (PlanInput.clarifications). */
  clarifications: { question: string; answer: string }[];
  plan: PlanDoc | null;
  verdict: { ok: boolean; violations: Violation[]; worst: { actions: number; distance_m: number } } | null;
  actions: EpisodeAction[];
};

export type EpisodeOutcome =
  | "completed"
  | "aborted"
  | "rejected"
  | "declined"
  | "done"
  | "refused"
  | "budget"
  | "stopped"
  | "failed"
  | "ask"
  | "incomplete";

export type Episode = {
  episode: string;
  pack: { id: string; version: string };
  mode: Mode;
  command: string;
  turns: EpisodeTurn[];
  outcome: EpisodeOutcome;
  head: string;
};

type Run = {
  ep: Episode;
  turn: EpisodeTurn | null;
  planEnd: EpisodeOutcome | null;
  goalEnd: EpisodeOutcome | null;
  declined: boolean;
  preview: boolean;
  /** the last of ask, refuse and error; an answer clears a pending ask */
  last: "ask" | "refused" | "failed" | null;
  clarifications: { question: string; answer: string }[];
  asked: string | null;
};

function outcomeOf(r: Run): EpisodeOutcome {
  if (r.ep.mode !== "command") return r.goalEnd ?? "incomplete"; // goal and vla both end on goal.end
  if (r.declined) return "declined";
  return r.planEnd ?? r.last ?? "incomplete";
}

/** The do step a path such as "steps/0/body/1" points at (section 6.2 builds them). */
function stepAt(plan: PlanDoc | null, path: string): DoStep | null {
  if (plan === null || plan.kind !== "plan") return null;
  const parts = path.split("/");
  if (parts[0] !== "steps") return null;
  let list: Step[] = plan.steps;
  for (let i = 1; ; ) {
    const at = Number(parts[i]);
    const step = Number.isInteger(at) ? list[at] : undefined;
    if (!step) return null;
    i++;
    if (i >= parts.length) return step.op === "do" ? step : null;
    const key = parts[i];
    i++;
    if (step.op === "repeat" && key === "body") list = step.body;
    else if (step.op === "if" && key === "then") list = step.then;
    else if (step.op === "if" && key === "else") list = step.else;
    else return null;
  }
}

/** One episode per command, as section 8.3. Pure: it only reads the records. */
export function exportEpisodes(records: AuditRecord[]): Episode[] {
  const episodes: Episode[] = [];
  const head = records.length > 0 ? (records[records.length - 1] as AuditRecord).hash : ZERO_HASH;
  let pack = { id: "", version: "" };
  let n = 0;
  let run: Run | null = null;

  const close = (): void => {
    if (run) run.ep.outcome = outcomeOf(run);
    run = null;
  };

  /** A plan or verdict always belongs to a turn; a retry starts a new turn on the observation it was planned from. */
  const turnFor = (slot: "plan" | "verdict" | null): EpisodeTurn | null => {
    if (!run) return null;
    const open = run.turn;
    if (!open || (slot === "plan" && open.plan !== null) || (slot === "verdict" && open.verdict !== null)) {
      run.turn = { observation: open?.observation ?? null, clarifications: run.clarifications.slice(), plan: null, verdict: null, actions: [] };
      run.ep.turns.push(run.turn);
    }
    return run.turn;
  };

  for (const r of records) {
    if (r === null || typeof r !== "object") continue;
    switch (r.type) {
      case "session.start": {
        const d = r.data as EventMap["session.start"];
        pack = { id: d.pack?.id ?? "", version: d.pack?.version ?? "" };
        break;
      }
      case "command": {
        close();
        n++;
        const d = r.data as EventMap["command"];
        const ep: Episode = {
          episode: `${r.session}/${n}`,
          pack,
          mode: d.mode,
          command: d.text,
          turns: [],
          outcome: "incomplete",
          head,
        };
        episodes.push(ep);
        run = { ep, turn: null, planEnd: null, goalEnd: null, declined: false, preview: false, last: null, clarifications: [], asked: null };
        break;
      }
      case "observation": {
        if (!run) break;
        const d = r.data as EventMap["observation"];
        run.turn = { observation: { sensors: d.sensors, pose: d.pose, entities: d.entities }, clarifications: run.clarifications.slice(), plan: null, verdict: null, actions: [] };
        run.ep.turns.push(run.turn);
        break;
      }
      case "plan": {
        const turn = turnFor("plan");
        if (turn) turn.plan = r.data as PlanDoc;
        break;
      }
      case "verdict": {
        const turn = turnFor("verdict");
        if (turn) {
          const d = r.data as EventMap["verdict"];
          turn.verdict = { ok: d.ok, violations: d.violations, worst: d.worst };
        }
        break;
      }
      case "ask":
        if (run) {
          run.last = "ask";
          run.asked = (r.data as EventMap["ask"]).question;
        }
        break;
      case "answer":
        if (run) {
          run.clarifications.push({ question: run.asked ?? "", answer: (r.data as EventMap["answer"]).text });
          run.asked = null;
          if (run.last === "ask") run.last = null;
        }
        break;
      case "refuse":
        if (run) run.last = "refused";
        break;
      case "error":
        if (run) run.last = "failed";
        break;
      case "confirm.request": {
        const d = r.data as EventMap["confirm.request"];
        if (run && d.path === "steps" && d.action === null) run.preview = true;
        break;
      }
      case "confirm.reply": {
        const d = r.data as EventMap["confirm.reply"];
        if (run && run.preview && d.path === "steps" && !d.approved) run.declined = true;
        break;
      }
      case "step.start": {
        const turn = turnFor(null);
        if (turn) {
          const d = r.data as EventMap["step.start"];
          turn.actions.push({ path: d.path, action: d.action, args: d.args, status: "incomplete", rule: null, duration_ms: 0, distance_m: 0 });
        }
        break;
      }
      case "step.end": {
        const turn = turnFor(null);
        if (!turn) break;
        const d = r.data as EventMap["step.end"];
        // A loop repeats paths, so fill the latest step with this path that is still open.
        let open: EpisodeAction | null = null;
        for (let i = turn.actions.length - 1; i >= 0; i--) {
          const a = turn.actions[i] as EpisodeAction;
          if (a.path === d.path && a.status === "incomplete") {
            open = a;
            break;
          }
        }
        // A step the shield blocked before it started has no step.start, so read its action off the plan.
        if (!open) {
          const step = stepAt(turn.plan, d.path);
          open = { path: d.path, action: step?.action ?? "", args: step?.args ?? {}, status: "incomplete", rule: null, duration_ms: 0, distance_m: 0 };
          turn.actions.push(open);
        }
        open.status = d.status;
        open.rule = d.rule;
        open.duration_ms = d.duration_ms;
        open.distance_m = d.distance_m;
        break;
      }
      case "plan.end":
        if (run) run.planEnd = (r.data as EventMap["plan.end"]).status;
        break;
      case "goal.end":
        if (run) run.goalEnd = (r.data as EventMap["goal.end"]).status;
        break;
      default:
        break;
    }
  }
  close();
  return episodes;
}

/** One row per executed step, for fine-tuning a vision-language-action model. */
export type VlaStep = {
  episode: string;
  /** 1-based within the episode */
  step: number;
  instruction: string;
  image_sha256: string;
  sensors: Observation["sensors"];
  action: string;
  args: Record<string, Scalar>;
  /** the last executed step of the episode */
  done: boolean;
  /** the episode reached goal.end "done" */
  success: boolean;
  /** the rule that stopped the step, null when it finished */
  stopped: string | null;
};

/**
 * The executed steps of every vla run and of goal runs that sent a camera frame.
 * A step that never started and a rejected plan are left out; a step the shield stopped stays in.
 * The frames themselves are not in the log: it keeps only their SHA-256 (SessionDeps.frame, off by default).
 */
export function exportVlaSteps(records: AuditRecord[]): VlaStep[] {
  const rows: VlaStep[] = [];
  type Frame = { image_sha256: string; sensors: Observation["sensors"] };
  let episode = "";
  let instruction = "";
  let n = 0;
  let loop = false; // the run is in goal or vla mode
  let first = rows.length; // where this run's rows start
  /** the latest observation that carried a frame, and the one the plan now running was made from */
  let seen: Frame | null = null;
  let planned: Frame | null = null;
  let open: VlaStep | null = null;

  const closeRun = (): void => {
    const last = rows[rows.length - 1];
    if (last && rows.length > first) last.done = true;
    open = null;
  };

  for (const r of records) {
    if (r === null || typeof r !== "object") continue;
    switch (r.type) {
      case "command": {
        closeRun();
        const d = r.data as EventMap["command"];
        n++;
        episode = `${r.session}/${n}`;
        instruction = d.text;
        loop = d.mode !== "command";
        first = rows.length;
        seen = null;
        planned = null;
        break;
      }
      case "observation": {
        const d = r.data as EventMap["observation"];
        if (d.image) seen = { image_sha256: d.image.sha256, sensors: d.sensors };
        break;
      }
      case "plan":
        planned = seen;
        break;
      case "step.start": {
        if (!loop || planned === null) break;
        const d = r.data as EventMap["step.start"];
        open = {
          episode,
          step: rows.length - first + 1,
          instruction,
          image_sha256: planned.image_sha256,
          sensors: planned.sensors,
          action: d.action,
          args: d.args,
          done: false,
          success: false,
          stopped: null,
        };
        rows.push(open);
        break;
      }
      case "step.end": {
        const d = r.data as EventMap["step.end"];
        if (open && d.status !== "done") open.stopped = d.rule ?? d.status;
        open = null;
        break;
      }
      case "goal.end": {
        const done = (r.data as EventMap["goal.end"]).status === "done";
        for (let i = first; i < rows.length; i++) (rows[i] as VlaStep).success = done;
        break;
      }
      default:
        break;
    }
  }
  closeRun();
  return rows;
}

