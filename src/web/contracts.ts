// What the parts of the sandbox agree on. Types only.
// Space: metres, Z up, x right and y up on the floor plan, heading 0 along +x, positive turns left.
// This is the frame of the simulator and of URDF, so nothing is ever converted. Object3D.DEFAULT_UP is
// set to +Z once, in main.ts, before any three.js object is made.
import type { Object3D, PerspectiveCamera, OrthographicCamera, WebGLRenderer } from "three";
import type { PlanDelta } from "../core/planner.ts";
import type { Event, EventMap, EventType, Image, Mode, Observation, Pack, Plan, Pose, Source, Verdict } from "../core/types.ts";
import type { Obstacle, World, WorldEntity } from "../sim/world.ts";
import type { SimState } from "../sim/sim.ts";

// ---------------------------------------------------------------- environments

/**
 * What a place looks like. One per world id, in src/web/env/<id>.ts. Everything a world looks like
 * lives here: ground, boundary (walls, a field edge, a fence), light, decor, furniture.
 * The simulator never reads it. Rule: anything solid standing on drivable floor must be an obstacle
 * in the world file and drawn by skin(); decor stays on walls, overhead or outside the geofence.
 */
export interface Environment {
  /** Ground, boundary, decor and lights. */
  group: Object3D;
  /** The look of one obstacle, centred on x = y = 0 with its base at z = 0 and inside w × d × h. null: plain CAD box. */
  skin(o: Obstacle): Object3D | null;
  /** The look of one entity, at its own place on the ground. null or missing: a cube, or a painted disc for a zone. */
  entity?(e: WorldEntity): Object3D | null;
  /** Called before each draw with the simulator's state, for what changes while the robot works. True while it moves. */
  sync?(s: SimState, now: number): boolean;
  /** An open field: no table, no grid, and this is how tall the home view must be, whatever stands on the horizon. */
  height?: number;
  /** How the camera follows the robot here: from where, how many metres of the place it shows, and how high above the robot's feet it aims. Without it, from where the visitor looks. */
  chase?: { az: number; pol: number; h: number; z: number };
  /** Called before each draw: cut away what stands between the camera and the floor. True while it is still fading. */
  update(camera: PerspectiveCamera | OrthographicCamera, now: number): boolean;
  /** Page background behind the canvas, top to bottom. */
  background: [string, string];
  /** The isometric home view. */
  home: { position: [number, number, number]; target: [number, number, number] };
  /** Class on the conversation pane, so each world has its own paper. */
  paper: string;
  dispose(): void;
}
export type EnvironmentLoader = (ctx: { world: World; pack: Pack; renderer: WebGLRenderer; invalidate(): void; unit?: number }) => Promise<Environment>;

// ---------------------------------------------------------------- robot

export interface RobotModel {
  /** Origin on the floor under the robot's centre, +x forward. */
  object: Object3D;
  /** Resolves when the detailed model replaced the box, or rejects and the box stays. */
  ready: Promise<void>;
  /** Pose, wheels, arm and gripper from simulator state. held is the entity in the gripper, if any. Returns true while something still moves. */
  update(state: SimState, held: WorldEntity | null, now: number): boolean;
  /** World position and heading of the held object, so it can be drawn in the fingers. */
  gripPoint(out: { x: number; y: number; z: number; heading_deg: number }): void;
  /** The status light: off, thinking, ok, running, speaking, stopped. */
  light(mode: "off" | "thinking" | "ready" | "running" | "speaking" | "stopped"): void;
  dispose(): void;
}

// ---------------------------------------------------------------- the landing (SANDBOX.md 7.3)

/** One plan arriving: blocks and sketch read the same schedule, so each segment is drawn as its block lands. */
export type Landing = {
  doc: Plan;
  verdict: Verdict;
  /** Every step of the document in reading order, "if" and "repeat" included. at_ms from started_at. */
  steps: { path: string; at_ms: number }[];
  /** When the last step has landed; the verdict stamps on at this moment. Under 2000. */
  duration_ms: number;
  /** performance.now() when it began. */
  started_at: number;
  from: Pose;
  entities: WorldEntity[];
  mode: Mode;
  recorded: boolean;
  /** prefers-reduced-motion: everything appears at once. */
  instant: boolean;
};

export interface FloorDrawing {
  group: Object3D;
  /** Fence, no-go zones, stop distance: everything that comes from the pack. */
  setPack(pack: Pack, world: World): void;
  land(l: Landing): void;
  /** Highlight what is being driven; null when nothing is. */
  run(path: string | null): void;
  /** The run ended: the sketch fades to a thin trace of where the robot went. */
  settle(): void;
  stopMarker(at: Pose, message: string, rule: string): void;
  clear(): void;
  /** Highlight one safety item in the viewport: "fence", "zone:<id>", "stop:<id>" or null. */
  focus(id: string | null): void;
  /** Per frame: robot pose for the trace, sensor ray and stop bar. Returns true while it animates. */
  update(state: SimState, distance_front_m: number | null, now: number): boolean;
  /** "safety" is fence, zones, ray and stop bar; "sketch" is the plan. */
  show(layer: "safety" | "sketch", on: boolean): void;
}

// ---------------------------------------------------------------- viewport

export type ViewName = "iso" | "top" | "front" | "right" | "back" | "left" | "robot" | "follow" | "fit";

export interface Viewport {
  /** Replaces the world, its environment, the robot and the floor drawing. */
  load(world: World, pack: Pack): Promise<void>;
  readonly robot: RobotModel;
  readonly floor: FloorDrawing;
  /** The state to draw from now on; read on every frame. */
  bind(state: () => SimState): void;
  /** Ask for a redraw. With nothing moving and no invalidate, nothing is drawn. */
  invalidate(): void;
  setView(v: ViewName): void;
  /** The robot's camera, live, in a corner of the scene. */
  peek(on: boolean): void;
  /** "free" once the visitor has turned the camera themselves. */
  readonly view: ViewName | "free";
  /** The loaded environment's paper. */
  readonly paper: string;
  select(id: string | null): void;
  hide(ids: ReadonlySet<string>): void;
  /** The robot's eye at the pack's camera size, as JPEG. */
  robotEye(width: number, height: number): Promise<Image>;
}
/** What the viewport tells the app. */
export type ViewportDeps = {
  pick(id: string | null): void;
  /** Asks the simulator to move something. False: refused, the gizmo snaps back. */
  move(id: string, to: { x: number; y: number; heading_deg?: number }): boolean;
  cursor(at: { x: number; y: number } | null): void;
  /** The distance sensor's latest reading, for floor.update(). */
  distance(): number | null;
  loadEnvironment(id: string): EnvironmentLoader;
};

// ---------------------------------------------------------------- app: what panels read and call

export type Phase = "idle" | "planning" | "preview" | "rejected" | "asking" | "running" | "done" | "unavailable";

export type UiState = {
  phase: Phase;
  mode: Mode;
  model: { status: "unknown" | "live" | "down"; name: string | null };
  /** "robot", an obstacle or entity id, "fence", "zone:<id>", "stop:<id>", "cap:<action>", "sensor:<id>", "autonomy", or null */
  selection: string | null;
  paused: boolean;
  speed: number; // 0.5, 1, 2, 4
  hidden: ReadonlySet<string>; // "safety", "sketch", obstacle and entity ids
  sound: boolean;
  /** Who wrote the answer on screen when the model was not called: a recording of it, or the team. */
  recorded: false | "model" | "team";
  /** A fatal stop is latched until resetStop(). */
  locked: boolean;
  mission: Mission | null;
  /** The visitor moved something since the last reset. */
  edited: boolean;
  cursor: { x: number; y: number } | null;
};

export type Mission = {
  mission: 1;
  id: string;
  world: string;
  title_mk: string;
  teaches: "sequence" | "condition" | "loop" | "agent";
  lesson_mk: string;
  setup?: {
    pose?: Pose;
    holding?: string;
    entities?: Record<string, { x: number; y: number }>;
    obstacles?: Record<string, { x: number; y: number; heading_deg?: number }>;
  };
  suggest: string[];
  /** Instructions for the camera mode, where the robot knows only what it sees. */
  look?: string[];
  goal?: string;
  /** Rearranged rooms for "Размести ја сцената", used in turn. */
  layouts?: NonNullable<Mission["setup"]>[];
  /** A goal run answer by answer, for when the model is away. Plays only in its own layout. */
  recorded_goal?: { layout: number; answers: unknown[]; source: "model" | "team"; model?: string; date?: string };
  expect: { final?: Record<string, unknown> };
  /** source says who wrote the answer: "model" is a real recording, "team" is written by us and labelled so. */
  recorded: { text: string; answer: unknown; source: "model" | "team"; model?: string; date?: string }[];
};

/** Session events, plus what only the interface knows. */
export type UiEvents = {
  land: Landing;
  /** A new world, mission or reset: panels start over. */
  scene: { world: World; pack: Pack; mission: Mission | null };
  "mission.result": { ok: boolean; failures: string[] };
  sensors: Observation["sensors"];
  /** What the robot's camera just saw and sent to the model. */
  frame: Image;
  /** The model's answer while it is being written. */
  thought: PlanDelta;
  /** Speech started or ended. */
  speaking: { on: boolean };
};

export interface App {
  readonly pack: Pack;
  readonly world: World;
  /** Live simulator state. Read only. */
  readonly sim: SimState;
  /** Latest reading of every sensor, also when nothing runs. Changes are announced by the "sensors" ui event. */
  readonly sensors: Observation["sensors"];
  readonly ui: Readonly<UiState>;
  readonly viewport: Viewport;
  /** Ids and titles for the scene and mission pickers. */
  readonly catalog: { worlds: { id: string; title_mk: string; live: boolean }[]; missions: Mission[] };
  /** Every session event so far, telemetry left out. */
  readonly events: readonly Event[];

  /** All return an unsubscribe function. */
  on<K extends EventType>(type: K, fn: (data: EventMap[K], e: Event) => void): () => void;
  onAny(fn: (e: Event) => void): () => void;
  onUi<K extends keyof UiEvents>(type: K, fn: (data: UiEvents[K]) => void): () => void;
  /** Runs fn now and after every change of ui. */
  watch(fn: (ui: Readonly<UiState>, prev: Readonly<UiState> | null) => void): () => void;

  do: {
    send(text: string, source: Source): void; // a command or a goal, by ui.mode
    answer(text: string): void;
    confirm(approved: boolean): void; // Изврши / Откажи for a plan, Дозволи / Одбиј for a step
    estop(): void;
    resetStop(): void;
    resetScene(): void;
    useRecorded(text: string): void;
    /** The recorded answer for this text in the current setup, if there is one. */
    recordedFor(text: string): Mission["recorded"][number] | null;
    manual(move: "forward" | "back" | "left" | "right"): void;
    openWorld(id: string): void;
    openMission(id: string | null): void;
    shuffle(): void; // Размести ја сцената
    runScript(): void; // the mission's recorded answer, replayed
    runModel(): void; // the mission's goal, live
    runRecordedGoal(): void; // the mission's recorded_goal, in its own layout
    move(id: string, to: { x: number; y: number; heading_deg?: number }): boolean;
    setBattery(pct: number): void;
    setMode(m: Mode): void;
    setPaused(p: boolean): void;
    setSpeed(s: number): void;
    step(): void; // one 50 ms step while paused
    select(id: string | null): void;
    toggleHidden(id: string): void;
    setView(v: ViewName): void;
    setSound(on: boolean): void;
    downloadLog(): void;
    speak(text: string): void;
  };
}

/** A panel: fills el and keeps itself up to date from app. */
export type Mount = (el: HTMLElement, app: App) => void;

// ---------------------------------------------------------------- blocks (SANDBOX.md 7)

export type BlockState = "waiting" | "running" | "done" | "skipped" | "confirm" | "stopped" | "rejected" | "dim";
export interface BlockView {
  el: HTMLElement;
  set(path: string, state: BlockState, message?: string): void;
  /** Loop counter: 3 / 10. */
  pass(path: string, n: number, of: number): void;
  /** Drop the blocks in on the landing's schedule. */
  land(l: Landing): void;
}
export type RenderBlocks = (plan: Plan, pack: Pack, entities: readonly { id: string; name_mk: string; color?: string }[], mode: Mode) => BlockView;
