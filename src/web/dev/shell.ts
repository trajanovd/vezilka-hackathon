// Harness for the workbench panels: a fake App over the fixture. ?run=<plan> plays a scripted command.
import "../tokens.css";
import type { Event, EventType, Scalar } from "../../core/types.ts";
import type { App, Mission, UiEvents, UiState } from "../contracts.ts";
import { mountShell } from "../shell.ts";
import { loadPack, loadWorld, PLANS, script, simState } from "./fixture.ts";

const q = new URLSearchParams(location.search);
const pack = await loadPack();
const world = await loadWorld();
const sim = simState(world);
const sensors: Record<string, Scalar | null> = { distance_front_m: 3.36, holding: false, object_in_reach: false, bumper: false, battery_pct: 100 };
const mission = (id: string, title_mk: string, teaches: Mission["teaches"], lesson_mk: string): Mission => ({ mission: 1, id, world: "classroom", title_mk, teaches, lesson_mk, suggest: [], expect: {}, recorded: [] });
const missions = [
  mission("m1", "Мисија 1 · По ред", "sequence", "Програма се чекори по ред, и редот е важен."),
  mission("m2", "Мисија 2 · Ако… тогаш", "condition", "Една програма, две ситуации: роботот избира според тоа што го мери."),
  mission("m3", "Мисија 3 · Повтори", "loop", "Повторувањето го кажува истото еднаш наместо десет пати, и секогаш има граница."),
  mission("m4", "Скрипта или модел", "agent", "Истата програма застанува штом ќе се смени собата. Моделот прави нов план."),
];
let ui: UiState = { phase: "idle", mode: (q.get("mode") as "goal") ?? "command", model: { status: "live", name: "qwen" }, selection: q.get("select"), paused: false, speed: 1, hidden: new Set(), sound: true, recorded: false, locked: q.has("locked"), mission: missions[0]!, edited: false, cursor: { x: 1.25, y: 0.6 } };
const watchers: ((ui: UiState, prev: UiState | null) => void)[] = [], any: ((e: Event) => void)[] = [], typed: [string, (d: never, e: Event) => void][] = [], uis: [string, (d: never) => void][] = [];
const set = (patch: Partial<UiState>) => { const prev = ui; ui = { ...ui, ...patch }; watchers.forEach((f) => f(ui, prev)); };
const say = <K extends keyof UiEvents>(k: K, d: UiEvents[K]) => uis.forEach(([t, f]) => t === k && f(d as never));
const events: Event[] = [];
const emit = (type: EventType, data: unknown) => { const e = { seq: events.length + 1, ts: new Date().toISOString(), session: "dev", type, data } as Event; events.push(e); typed.forEach(([t, f]) => t === type && f(data as never, e)); any.forEach((f) => f(e)); };
const calls: string[] = [];
const spy = (name: string) => (...a: unknown[]) => { calls.push(name + "(" + a.map((x) => JSON.stringify(x)).join(",") + ")"); };

const app = {
  pack, world, sim, sensors, events, viewport: {}, get ui() { return ui; },
  catalog: { worlds: [{ id: "classroom", title_mk: "Училница", live: true }, { id: "farm", title_mk: "Оранжерија", live: false }, { id: "energy", title_mk: "Трафостаница", live: false }], missions },
  on: (t: string, f: never) => { typed.push([t, f]); return () => {}; }, onAny: (f: never) => { any.push(f); return () => {}; }, onUi: (t: string, f: never) => { uis.push([t, f]); return () => {}; },
  watch: (f: never) => { watchers.push(f); (f as (u: UiState, p: null) => void)(ui, null); return () => {}; },
  do: new Proxy({
    select: (id: string | null) => set({ selection: id }), setPaused: (paused: boolean) => set({ paused }), setSpeed: (speed: number) => set({ speed }),
    toggleHidden: (id: string) => { const s = new Set(ui.hidden); if (!s.delete(id)) s.add(id); set({ hidden: s }); },
    estop: () => set({ locked: true }), resetStop: () => set({ locked: false }), setBattery: (v: number) => { sim.battery_pct = v; sensors.battery_pct = v; },
    openMission: (id: string | null) => { set({ mission: missions.find((m) => m.id === id) ?? null }); say("scene", { world, pack, mission: ui.mission }); },
    move: (id: string, to: { x: number; y: number; heading_deg?: number }) => { spy("move")(id, to); if (to.x < 0.1 || to.x > 3.9 || to.y < 0.1 || to.y > 2.9) return false; Object.assign(sim.obstacles.find((o) => o.id === id) ?? sim.entities.find((e) => e.id === id)!, to); set({ edited: true }); return true; },
  } as Record<string, unknown>, { get: (t, k: string) => (...a: unknown[]) => { if (k !== "move") spy(k)(...a); return (t[k] as ((...a: unknown[]) => unknown) | undefined)?.(...a); } }),
} as unknown as App;
Object.assign(globalThis, { app, calls, emit, set });

document.getElementById("viewport")!.style.background = "linear-gradient(#e4eaf0, #f7f9fb)";
document.getElementById("side")!.style.background = "#fff";
mountShell(app);

const run = q.get("run") as keyof typeof PLANS | null;
if (run) {
  const path = PLANS[run];
  emit("session.start", { pack: { id: pack.id, version: pack.version, sha256: "ab" }, driver: "sim", framework: "0.1" });
  for (const [delay, type, data] of script(run, path.say)) {
    await new Promise((r) => setTimeout(r, delay / Number(q.get("fast") ?? 1)));
    if (type === "step.start") set({ phase: "running" });
    emit(type, data);
    sim.t += delay;
  }
  if (q.has("stop")) emit("shield.stop", { rule: "R03", stop_id: "obstacle", fatal: false, message_mk: pack.safety.stop_when[0]!.message_mk, sensors, pose: sim.pose });
  set({ phase: "done" });
}
