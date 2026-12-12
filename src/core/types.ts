// The contract between every part of the framework. docs/FRAMEWORK.md explains each type.
// Types only: no runtime code, no imports.

export type Scalar = number | boolean | string;
export type Cmp = "<" | "<=" | ">" | ">=" | "==" | "!=";
export type Cond = { sensor: string; cmp: Cmp; value: Scalar };
/** vla: the goal loop driven by camera frames alone. The model never sees entities or pose. */
export type Mode = "command" | "goal" | "vla";
export type LoopMode = "goal" | "vla";

// ---------------------------------------------------------------- skill pack (section 2)

export type ParamSpec =
  | { type: "number" | "integer"; unit: string; min: number; max: number }
  | { type: "enum"; values: string[] }
  | { type: "boolean" }
  | { type: "string"; max_length: number }
  | { type: "entity"; kinds: string[] };

export type Motion =
  | { kind: "none" }
  | { kind: "translate"; by: string; direction: "forward" | "backward" }
  | { kind: "rotate"; by: string }
  | { kind: "goto"; target: string; max_distance_m: number };

export type Capability = {
  title_mk: string;
  description: string;
  block_mk: string;
  params: Record<string, ParamSpec>;
  motion: Motion;
  timeout_s: number;
  requires?: (Cond & { message_mk: string })[];
  effects?: Record<string, Scalar>;
};

export type SensorSpec = { title_mk: string; description: string; latched?: boolean } & (
  | { type: "number"; unit: string; min: number; max: number }
  | { type: "boolean" }
  | { type: "enum"; values: string[] }
);

export type StopRule = {
  id: string;
  when: Cond;
  during: string[] | "*";
  fatal: boolean;
  message_mk: string;
};

export type Rect = { x_min: number; x_max: number; y_min: number; y_max: number };

/** An area the robot's body must not enter. Checks grow the rectangle by robot.radius_m. */
export type NoGoZone = Rect & { id: string; title_mk: string };

export type SimBody = {
  length_m: number;
  width_m: number;
  height_m: number;
  color: string;
  gripper: boolean;
  speed_mps?: number; // default 0.26
  turn_dps?: number; // default 90
  gripper_max_m?: number; // widest object the gripper closes on; default 0.08
  /** Drawing only. The simulator never reads it. */
  model?: { urdf: string; joints: Record<string, string> };
};

/** Limits of an observe-plan-act loop. */
export type LoopAutonomy = {
  enabled: boolean;
  max_cycles: number;
  max_plan_actions: number;
  /** Most metres one plan may travel before the robot looks again. */
  max_plan_distance_m?: number;
  /** vla: metres from the robot's centre to a thing the gripper can take, or to where it puts one down. */
  stand_m?: number;
  max_actions: number;
  max_time_s: number;
  max_distance_m: number;
  max_model_calls: number;
  max_consecutive_failures: number;
  send_image: boolean; // must be true in vla
  confirm: string[] | "*";
  forbid: string[];
};

export type Pack = {
  pack: 1;
  id: string;
  version: string;
  title_mk: string;
  robot: { description: string; radius_m: number };
  capabilities: Record<string, Capability>;
  sensors: Record<string, SensorSpec>;
  pose: boolean;
  /** hfov_deg and height_m tell a vision model how to turn pixels into angles and metres. */
  camera: { width: number; height: number; hfov_deg?: number; height_m?: number; /** ahead of the robot's centre */ ahead_m?: number; /** how far the head looks up; negative is down */ tilt_deg?: number } | null;
  safety: {
    geofence: Rect | null; // the robot's centre stays inside
    no_go_zones?: NoGoZone[];
    stop_when: StopRule[];
    max_sensor_age_ms: number;
  };
  autonomy: {
    plan: { max_actions: number; max_repeat: number; max_depth: number; max_distance_m: number };
    command: {
      confirm: string[] | "*";
      /** true: an accepted plan waits for one confirm() before its first step. */
      preview?: boolean;
    };
    goal: LoopAutonomy;
    vla: LoopAutonomy;
  };
  planner: {
    notes: string[];
    vla_notes?: string[]; // used instead of notes in vla
  };
  vocabulary: { mk: string[]; means: string }[];
  examples: { text: string; answer: PlanDoc; note?: string }[];
  sim?: { body: SimBody; bindings: Record<string, "attach" | "detach" | "wait" | "say" | "inspect" | "spray" | "look"> };
};

export type LintIssue = { rule: string; path: string; detail: string };

// ---------------------------------------------------------------- plan language (section 3)

export type DoStep = { op: "do"; action: string; args: Record<string, Scalar> };
export type IfStep = { op: "if"; cond: Cond; then: Step[]; else: Step[] };
export type RepeatStep = { op: "repeat"; times: number; until?: Cond; body: Step[] };
export type Step = DoStep | IfStep | RepeatStep;

/** Where the target is in the camera frame, 0..1 from the top left. For an object: where it meets the floor. */
export type Seen = { what?: string; x: number; y: number };
/** see is vla only: the model says what it looked at before it acts. null: the target is not in the frame. */
export type Plan = { v: 1; kind: "plan"; see?: Seen | null; /** vla: other things in the frame that will be needed later. */ also?: Seen[]; say: string; steps: Step[] };
export type Ask = { v: 1; kind: "ask"; question: string };
export type RefuseReason = "unsafe" | "not_capable" | "out_of_range" | "not_understood";
export type Refuse = { v: 1; kind: "refuse"; reason_code: RefuseReason; say: string };
export type Done = { v: 1; kind: "done"; say: string };
export type PlanDoc = Plan | Ask | Refuse | Done;

// ---------------------------------------------------------------- driver (section 7)

export type Head = { pan_deg: number; tilt_deg: number };
export type Pose = { x: number; y: number; heading_deg: number };

export type Entity = {
  id: string;
  kind: string;
  name_mk: string;
  x?: number;
  y?: number;
  distance_m?: number;
  bearing_deg?: number; // relative to the robot's heading, positive is left
  /** Extent along x and y, for kind "obstacle": a known box the robot must drive around. */
  w_m?: number;
  d_m?: number;
  /** What the robot already knows about it, in a few English words for the model. */
  note?: string;
};

export type Image = { mime: "image/jpeg" | "image/png"; data_b64: string; width: number; height: number };

export type Observation = {
  /** ms on the session's injected clock. A driver whose robot has its own clock restamps on receipt. */
  t: number;
  sensors: Record<string, Scalar | null>; // null: no reading
  pose: Pose | null;
  entities: Entity[];
  image?: Image;
  /** Where the camera's head points, from the robot's front: pan positive to the left, tilt positive up. */
  head?: Head;
};

export type Tick = { obs: Observation; state: "running" | "done" | "failed"; error?: string };

export interface Driver {
  readonly id: string;
  connect(): Promise<{ capabilities: string[]; sensors: string[] }>;
  observe(withImage: boolean): Promise<Observation>;
  start(action: string, args: Record<string, Scalar>): Promise<void>; // resolves when accepted
  tick(): Promise<Tick>;
  stop(): Promise<void>; // idempotent; a pending tick() must not hang after it
  disconnect(): Promise<void>;
}

export type Clock = { now(): number }; // ms

// ---------------------------------------------------------------- validator (section 5)

export type Left = { actions: number; distance_m: number };

export type Ctx = {
  pack: Pack;
  mode: Mode;
  /** null only in lint: V08, V14 and V15 are skipped. */
  obs: Observation | null;
  left: Left;
};

export type Violation = { rule: string; path: string; message_mk: string; detail: string };

/** One motion the validator predicted, in execution order. A loop body repeats its path once per pass. */
export type TracePoint = { path: string; pose: Pose | "unknown"; ok: boolean };

export type Verdict = {
  ok: boolean;
  violations: Violation[]; // at most 10
  worst: { actions: number; distance_m: number };
  trace: TracePoint[]; // robot pose after each do step
  skipped: string[]; // rule ids that could not be checked on paper, e.g. ["V15"]
};

// ---------------------------------------------------------------- planner (section 4)

export type Budget = {
  cycles: number;
  actions: number;
  distance_m: number;
  time_s: number;
  model_calls: number;
};

/** Body of POST /api/plan. */
export type PlanInput = {
  session: string;
  pack_id: string;
  mode: Mode;
  text: string;
  observation: Omit<Observation, "image">;
  image?: Image;
  clarifications?: { question: string; answer: string }[];
  history?: string[]; // goal and vla, last 3 cycles, one line each
  left?: Budget; // goal and vla
  feedback?: { raw: string; violations: Violation[] };
  /** goal only: the last cycle was stopped or rejected, so a slower, reasoned answer is worth the wait. */
  think?: boolean;
  /** vla only: what the robot remembers (memory.ts), as text: where the head points, what was seen where, where it has not looked. */
  memory?: string;
};

export type PlanResponse = {
  raw: string;
  latency_ms?: number;
  model?: string;
  prompt_sha256?: string;
};

/**
 * One model call. Rejects with an Error carrying "code" (PlanErrorCode) when no answer came back;
 * an Error without a code counts as P01.
 */
export type RequestPlan = (input: PlanInput, signal?: AbortSignal) => Promise<PlanResponse>;

// P01 unreachable, P05 busy, P07 bad text, P08 another goal is running on this server
export type PlanErrorCode = "P01" | "P05" | "P07" | "P08";

export type PlanResult = { calls: number } & (
  | { status: "plan"; doc: Plan; verdict: Verdict }
  | { status: "ask"; doc: Ask }
  | { status: "refuse"; doc: Refuse }
  | { status: "done"; doc: Done }
  | { status: "failed"; code: string; message_mk: string; violations: Violation[] }
);

// ---------------------------------------------------------------- session and events (section 6)

export type Source = "text" | "voice" | "recorded" | "manual";

export type EventMap = {
  "session.start": { pack: { id: string; version: string; sha256: string }; driver: string; framework: string };
  command: { mode: Mode; text: string; source: Source };
  observation: {
    sensors: Observation["sensors"];
    pose: Pose | null;
    entities: Entity[];
    image: { sha256: string; width: number; height: number } | null;
  };
  "planner.call": {
    attempt: number;
    prompt_sha256: string | null;
    latency_ms: number;
    model: string | null;
    raw: string | null;
    error: string | null;
  };
  plan: PlanDoc;
  verdict: Verdict;
  ask: { question: string };
  answer: { text: string };
  refuse: { reason_code: RefuseReason; say: string };
  /** path "steps" with action null asks about the whole plan (autonomy.command.preview). */
  "confirm.request": { path: string; action: string | null; args: Record<string, Scalar> };
  "confirm.reply": { path: string; approved: boolean };
  "step.start": { path: string; action: string; args: Record<string, Scalar> };
  branch: { path: string; cond: Cond; value: Scalar; taken: "then" | "else" };
  loop: { path: string; pass: number; of: number; until_met: boolean };
  telemetry: { pose: Pose | null; sensors: Observation["sensors"] };
  "shield.stop": {
    rule: string;
    stop_id: string | null;
    fatal: boolean;
    message_mk: string;
    sensors: Observation["sensors"];
    pose: Pose | null;
  };
  "step.end": {
    path: string;
    status: "done" | "stopped" | "failed";
    rule: string | null;
    duration_ms: number;
    distance_m: number;
  };
  "plan.end": {
    status: "completed" | "aborted" | "rejected";
    rule: string | null;
    actions: number;
    distance_m: number;
  };
  cycle: { n: number; left: Budget };
  "goal.end": { status: "done" | "refused" | "budget" | "stopped" | "failed"; say: string };
  say: { text: string };
  error: { code: string; message_mk: string };
  "session.end": { records: number; head: string }; // both count the log before this record
};

export type EventType = keyof EventMap;

/** telemetry is not logged: it carries the seq of the last logged event and does not advance it. */
export type Event = {
  [K in EventType]: { seq: number; ts: string; session: string; type: K; data: EventMap[K] };
}[EventType];

export type Emit = <K extends EventType>(type: K, data: EventMap[K]) => void;

export interface Session {
  readonly id: string;
  command(text: string, source: Source): Promise<void>;
  goal(text: string, source: Source): Promise<void>;
  /** Vision-language-action: one camera frame, one or two small actions, look again. */
  vla(text: string, source: Source): Promise<void>;
  answer(text: string): void;
  confirm(approved: boolean): void;
  estop(): void;
  reset(): void;
  /** Every record so far, with hashes. */
  log(): Promise<AuditRecord[]>;
  end(): Promise<void>;
}

export type SessionDeps = {
  pack: Pack;
  driver: Driver;
  requestPlan: RequestPlan;
  clock: Clock;
  sink: (e: Event) => void;
  /** Called with each hashed record, in order. The server appends it to a file. */
  record?: (r: AuditRecord) => void;
  /** Called with every camera frame sent to the model. Off by default: the log keeps only the hash. */
  frame?: (sha256: string, image: Image) => void;
};

// ---------------------------------------------------------------- audit log (section 8)

export type AuditRecord = {
  seq: number;
  ts: string;
  session: string;
  type: Exclude<EventType, "telemetry">;
  data: unknown;
  prev: string;
  hash: string;
};
