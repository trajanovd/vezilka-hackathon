// The conversation pane over a fake App. ?state= picks what to show, ?fast skips the waiting.
import { parse } from "yaml";
import type { EventMap, EventType } from "../../core/types.ts";
import type { App, Landing, Mission, UiEvents, UiState } from "../contracts.ts";
import { schedule } from "../landing.ts";
import { mountTalk } from "../talk.ts";
import { createSpeaker } from "../voice.ts";
import { landing, loadPack, loadWorld, PLANS, script, simState } from "./fixture.ts";

const q = new URLSearchParams(location.search);
const state = q.get("state") ?? "run", fast = q.has("fast");
const pack = await loadPack(), world = await loadWorld();
const mission = async (id: string): Promise<Mission> => parse(await (await fetch(`/missions/${id}.yaml`)).text());
const fns = new Map<string, ((d: unknown) => void)[]>();
const on = (k: string, fn: (d: never) => void) => (fns.set(k, [...(fns.get(k) ?? []), fn as (d: unknown) => void]), () => {});
const fire = (k: string, d: unknown) => fns.get(k)?.forEach((f) => f(d));
const watchers: Parameters<App["watch"]>[0][] = [];
let ui: UiState = { phase: "idle", mode: "command", model: { status: "live", name: "qwen" }, selection: null, paused: false, speed: 1, hidden: new Set(), sound: true, recorded: false, locked: false, mission: null, edited: false, cursor: null };
const set = (p: Partial<UiState>) => { const prev = ui; ui = { ...ui, ...p }; for (const w of watchers) w(ui, prev); };
const calls: unknown[] = [];
(window as unknown as { calls: unknown[] }).calls = calls;
const speaker = createSpeaker((o) => fire("ui:speaking", { on: o }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, fast ? Math.min(ms, 20) : ms));
let confirmed: (v: boolean) => void = () => {};
const emit = <K extends EventType>(k: K, d: EventMap[K]) => {
  if (k === "command") set({ phase: "planning" });
  fire(k, d);
};
const land = (l: Landing) => fire("ui:land", l);
const landPlan = (name: keyof typeof PLANS, mode: "command" | "goal" = "command") => {
  const s = schedule(PLANS[name]);
  const l = { ...landing(name, world, s.steps, s.duration_ms), mode, instant: fast, recorded: !!ui.recorded };
  set({ phase: l.verdict.ok ? "preview" : "rejected" });
  land(l);
};
async function play(name: keyof typeof PLANS, text: string, until?: EventType, stopAt?: string) {
  for (const [ms, k, d] of script(name, text)) {
    await wait(ms);
    if (k === until) return;
    if (k === "confirm.reply") {
      if (q.has("click")) await new Promise<boolean>((r) => (confirmed = r));
      set({ phase: "running" });
    }
    if (k === "step.end" && stopAt === (d as { path: string }).path) {
      emit("shield.stop", { rule: "R03", stop_id: "obstacle", fatal: false, message_mk: "Застанав: има пречка на помалку од 25 cm пред мене.", sensors: {}, pose: null });
      emit("step.end", { path: stopAt, status: "stopped", rule: "R03", duration_ms: 1, distance_m: 1 });
      emit("plan.end", { status: "aborted", rule: "R03", actions: 0, distance_m: 1 });
      return set({ phase: "done" });
    }
    emit(k, d as never);
    if (k === "verdict") landPlan(name);
    if (k === "plan.end") set({ phase: ui.phase === "rejected" ? "rejected" : "done" });
  }
}
const noop = () => {};
const app = {
  pack, world, sim: simState(world), sensors: {}, events: [], catalog: { worlds: [], missions: [] },
  get ui() { return ui; },
  on, onAny: () => noop, onUi: (k: string, f: (d: never) => void) => on("ui:" + k, f),
  watch: (f: Parameters<App["watch"]>[0]) => (watchers.push(f), f(ui, null), noop),
  do: new Proxy({
    send: (t: string) => { calls.push(["send", t]); void play("sequence", t); },
    confirm: (v: boolean) => { calls.push(["confirm", v]); confirmed(v); },
    recordedFor: (t: string) => ui.mission?.recorded.find((r) => r.text === t) ?? null,
    setMode: (mode: UiState["mode"]) => set({ mode }), setSound: (sound: boolean) => set({ sound }),
    resetStop: () => set({ locked: false }), speak: (t: string) => speaker.say(t),
  } as Record<string, unknown>, { get: (o, k: string) => o[k] ?? ((...a: unknown[]) => calls.push([k, ...a])) }),
} as unknown as App;

const el = document.getElementById("side")!;
if (!q.has("plain")) el.classList.add("paper-squared");
mountTalk(el, app);
const T = "Оди до црвената коцка, фати ја и однеси ја во зелената зона.";
const scene = async (id: string) => { const m = await mission(id); set({ mission: m }); fire("ui:scene", { world, pack, mission: m } satisfies UiEvents["scene"]); return m; };
const states: Record<string, () => unknown> = {
  empty: noop,
  mission: () => scene("order"),
  planning: async () => { const m = await scene("order"); emit("command", { mode: "command", text: m.recorded[0]?.text ?? T, source: "voice" }); },
  preview: () => play("sequence", T, "confirm.reply"),
  run: () => play("sequence", T),
  condition: async () => { void play("condition", "Ако има пречка поблиску од половина метар, заобиколи ја одлево. Потоа оди до сината коцка и фати ја.", "step.end"); await wait(6500); emit("branch", { path: "steps/0", cond: { sensor: "distance_front_m", cmp: "<", value: 0.5 }, value: 0.4, taken: "then" }); emit("step.start", { path: "steps/0/then/0", action: "turn", args: {} }); },
  loop: async () => { await play("loop", "Вози напред по 20 сантиметри додека не дојдеш до ѕидот.", "step.start"); emit("loop", { path: "steps/0", pass: 3, of: 10, until_met: false }); emit("step.start", { path: "steps/0/body/0", action: "drive", args: {} }); },
  outside: () => play("outside", "Вози еден метар, сврти десно и вози уште еден."),
  stopped: () => play("sequence", T, undefined, "steps/0"),
  ask: async () => { emit("command", { mode: "command", text: "Земи ја коцката.", source: "voice" }); await wait(800); set({ phase: "asking" }); emit("ask", { question: "Која коцка да ја земам, црвената или сината?" }); },
  refuse: async () => { emit("command", { mode: "command", text: "Вози 50 метри напред.", source: "text" }); await wait(800); set({ phase: "done" }); emit("refuse", { reason_code: "out_of_range", say: "Не можам да возам 50 метри. Со една наредба возам најмногу 2 метри." }); },
  down: async () => { const m = await scene("order"); set({ model: { status: "down", name: null } }); emit("command", { mode: "command", text: m.recorded[0]?.text ?? T, source: "text" }); await wait(800); set({ phase: "unavailable" }); emit("error", { code: "P01", message_mk: "Не можам да стигнам до моделот. Обиди се повторно." }); },
  locked: async () => { await play("sequence", T, undefined, "steps/0"); set({ locked: true }); },
  goal: async () => {
    const m = await scene("challenge"); set({ mode: "goal" });
    emit("command", { mode: "goal", text: m.goal ?? T, source: "text" }); await wait(900);
    for (const [i, n] of (["square", "condition", "sequence"] as const).entries()) {
      landPlan(n, "goal"); set({ phase: "running" }); await wait(2200);
      if (i === 2) break;
      emit("plan.end", { status: i ? "completed" : "aborted", rule: null, actions: 2, distance_m: 1 });
    }
    for (const p of [0, 1, 2]) emit("step.end", { path: "steps/" + p, status: "done", rule: null, duration_ms: 1, distance_m: 1 });
    emit("confirm.request", { path: "steps/3", action: "release", args: {} });
    if (q.has("end")) { emit("confirm.reply", { path: "steps/3", approved: true }); emit("step.end", { path: "steps/3", status: "done", rule: null, duration_ms: 1, distance_m: 0 }); emit("plan.end", { status: "completed", rule: null, actions: 4, distance_m: 2 }); emit("goal.end", { status: "done", say: "Црвената коцка е во зелената зона." }); set({ phase: "done" }); fire("ui:mission.result", { ok: true, failures: [] }); }
  },
  challenge: () => scene("challenge"),
};
await states[state]?.();
