// The workbench around the viewport: toolbar, scene tree with its inspector, bottom dock, status bar,
// and the phone layout of the same parts. It shows events and calls app.do; it decides nothing.
import "./shell.css";
import { MESSAGES } from "../core/messages.mk.ts";
import type { Event, EventMap, Verdict } from "../core/types.ts";
import type { App, Mission, ViewName } from "./contracts.ts";
import { icon, type IconName } from "./icons.ts";
import { condition, duringText, h, num, renderProperties, short, unitOf, value } from "./properties.ts";

const STEP_M = 0.05;
const MANUAL = { ArrowUp: "forward", ArrowDown: "back", ArrowLeft: "left", ArrowRight: "right" } as const;
const TEACHES: Record<Mission["teaches"], string> = { sequence: "по ред", condition: "ако… тогаш", loop: "повтори", agent: "предизвик" };

type Button = HTMLButtonElement;
const button = (name: IconName | null, label: string, onclick: () => void, props: Record<string, unknown> = {}, text?: string): Button =>
  h("button", { type: "button", class: "tool", "aria-label": label, "data-tip": text === label ? undefined : label, onclick, ...props }, name && icon(name), text && h("span", {}, text));
const pressed = (b: Button, on: boolean) => b.setAttribute("aria-pressed", String(on));
const setText = (el: HTMLElement, t: string) => { if (el.textContent !== t) el.textContent = t; };

/** A button with a list under it. The browser's popover does the closing, the layering and Escape. */
function menu(name: IconName, label: string, items: () => { title: string; detail?: string; tag?: string; checked: boolean; disabled?: boolean; pick(): void }[]) {
  const text = h("span", {}, "");
  const trigger = h("button", { type: "button", class: "tool menu", "aria-label": label, "aria-haspopup": "menu" }, icon(name), text, icon("down"));
  const list = h("div", { class: "menu-list", role: "menu", "aria-label": label, popover: "auto" });
  trigger.popoverTargetElement = list;
  list.addEventListener("beforetoggle", (e) => {
    const open = (e as ToggleEvent).newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const r = trigger.getBoundingClientRect();
    list.style.left = Math.min(r.left, innerWidth - 348) + "px";
    list.style.top = r.bottom + 10 + "px";
    list.replaceChildren(...items().map((i) =>
      h("button", { type: "button", role: "menuitemradio", "aria-checked": String(i.checked), disabled: i.disabled, onclick: () => { list.hidePopover(); i.pick(); } },
        i.checked && icon("check"), h("strong", {}, i.title), i.tag && h("em", {}, i.tag), i.detail && h("small", {}, i.detail))));
  });
  list.addEventListener("toggle", (e) => {
    if ((e as ToggleEvent).newState === "open") (list.querySelector<HTMLElement>("[aria-checked=true]") ?? list.querySelector<HTMLElement>("button:enabled"))?.focus();
  });
  list.onkeydown = (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...list.querySelectorAll<HTMLElement>("button:enabled")];
    all[(all.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  };
  return { trigger, list, text };
}

// ---------------------------------------------------------------- toolbar

function mountToolbar(el: HTMLElement, app: App, tool: { get(): "select" | "move"; set(t: "select" | "move"): void; changed(fn: () => void): void }, root: HTMLElement) {
  const worlds = menu("world", "Сцена", () => app.catalog.worlds.map((w) => ({ title: w.title_mk, tag: w.live ? undefined : "наскоро", disabled: !w.live, checked: w.id === app.world.id, pick: () => app.do.openWorld(w.id) })));
  const missions = menu("mission", "Мисија", () => [
    { title: "Слободна сцена", detail: "Без задача. Зборувај со роботот како сакаш.", checked: !app.ui.mission, pick: () => app.do.openMission(null) },
    ...app.catalog.missions.map((m) => ({ title: m.title_mk, tag: TEACHES[m.teaches], detail: m.lesson_mk, checked: app.ui.mission?.id === m.id, pick: () => app.do.openMission(m.id) })),
  ]);

  const select = button("select", "Избери", () => tool.set("select"), {}, "Избери");
  const move = button("move", "Помести", () => tool.set("move"), {}, "Помести");
  const views = ([["iso", "iso", "Изометрија"], ["top", "top", "Одозгора"], ["follow", "follow", "Следи го роботот"], ["robot", "camera", "Очи на роботот"]] as [ViewName, IconName, string][])
    .map(([v, i, label]) => button(i, label, () => app.do.setView(v)));
  const safety = button("shield", "Безбедност на подот", () => app.do.toggleHidden("safety"));
  const sketch = button("sketch", "Скица на планот", () => app.do.toggleHidden("sketch"));
  const drive = button("drive", "Рачно возење (стрелките на тастатура)", () => pressed(drive, root.toggleAttribute("data-pad")), { "aria-pressed": "false" });
  const reset = button("reset", "Врати ја сцената", () => app.do.resetScene(), {}, "Врати ја сцената");

  const play = button("pause", "Паузирај", () => app.do.setPaused(!app.ui.paused));
  const step = button("step", "Еден чекор од 50 ms", () => app.do.step());
  const speeds = [0.5, 1, 2, 4].map((s) => ({ s, b: h("button", { type: "button", role: "radio", class: "speed num", "aria-label": `Брзина ${short(s)}×`, onclick: () => app.do.setSpeed(s) }, short(s) + "×") }));
  const speedGroup = h("div", { class: "segmented", role: "radiogroup", "aria-label": "Брзина на симулацијата" }, ...speeds.map((x) => x.b));
  speedGroup.onkeydown = (e) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = d && speeds[speeds.findIndex((x) => x.s === app.ui.speed) + d];
    if (next) { app.do.setSpeed(next.s); next.b.focus(); e.preventDefault(); }
  };

  const model = h("span", { class: "model" });
  const stopText = h("span", {}, "СТОП");
  const stop = h("button", { type: "button", class: "stop", onclick: () => (app.ui.locked ? app.do.resetStop() : app.do.estop()) }, icon("stop"), stopText);
  const more = button("tools", "Алатки", () => pressed(more, root.toggleAttribute("data-tools")), { class: "tool phone-only", "aria-pressed": "false" });

  el.append(
    h("div", { class: "group" }, worlds.trigger, missions.trigger), model,
    h("div", { class: "strip" },
      h("div", { class: "group", role: "group", "aria-label": "Алатки" }, select, move),
      h("div", { class: "group", role: "group", "aria-label": "Погледи" }, ...views),
      h("div", { class: "group", role: "group", "aria-label": "Слоеви" }, safety, sketch),
      h("div", { class: "group" }, drive, reset),
      h("div", { class: "group sim", role: "group", "aria-label": "Симулација" }, play, step, speedGroup)),
    more, stop, worlds.list, missions.list);
  // A click must not take the keyboard away: after it, Space still means СТОП and the arrows still drive.
  el.addEventListener("mousedown", (e) => { if ((e.target as Element).closest("button")) e.preventDefault(); });

  const tools = () => {
    pressed(select, tool.get() === "select");
    pressed(move, tool.get() === "move");
    move.disabled = !movable(app);
  };
  tool.changed(tools);
  app.watch((ui) => {
    setText(worlds.text, app.world.title_mk);
    setText(missions.text, ui.mission?.title_mk ?? "Слободна сцена");
    missions.trigger.title = ui.mission?.lesson_mk ?? "";
    pressed(safety, !ui.hidden.has("safety"));
    pressed(sketch, !ui.hidden.has("sketch"));
    play.replaceChildren(icon(ui.paused ? "play" : "pause"));
    play.setAttribute("aria-label", ui.paused ? "Продолжи" : "Паузирај");
    play.dataset.tip = ui.paused ? "Продолжи" : "Паузирај";
    step.disabled = !ui.paused;
    for (const { s, b } of speeds) { b.setAttribute("aria-checked", String(s === ui.speed)); b.tabIndex = s === ui.speed ? 0 : -1; }
    reset.toggleAttribute("data-edited", ui.edited);
    stop.toggleAttribute("data-locked", ui.locked);
    setText(stopText, ui.locked ? "Потврди и продолжи" : "СТОП");
    stop.title = ui.locked ? "Провери го роботот, па потврди." : "Застани веднаш (празно место)";
    model.replaceChildren(...modelStatus(ui.model));
    tools();
  });
}

const modelStatus = (m: App["ui"]["model"]): (Node | string)[] => [
  h("i", { class: "dot", "data-status": m.status }),
  "Модел: " + { live: "во живо", down: "недостапен", unknown: "проверувам…" }[m.status],
];

const movable = (app: App) => {
  const id = app.ui.selection;
  const t = app.sim.obstacles.find((o) => o.id === id) ?? app.sim.entities.find((e) => e.id === id);
  return t && !t.fixed ? t : null;
};

// ---------------------------------------------------------------- tree and inspector

type TreeNode = { id: string; label: string; icon?: IconName; swatch?: string; detail?: string; live?: () => string; eye?: string; locked?: boolean; run?: () => void; children?: TreeNode[]; closed?: boolean };

function sceneTree(app: App): TreeNode {
  const { pack, world } = app;
  const fixed = world.obstacles.filter((o) => o.fixed);
  const loose = world.obstacles.filter((o) => !o.fixed);
  const of = (kind: string) => world.entities.filter((e) => e.kind === kind);
  const thing = (t: { id: string; name_mk: string; color: string; fixed: boolean }): TreeNode => ({ id: t.id, label: t.name_mk, swatch: t.color, eye: t.id, locked: t.fixed });
  const caps = Object.entries(pack.capabilities), sensors = Object.entries(pack.sensors);
  const safety: TreeNode[] = [
    ...(pack.safety.geofence ? [{ id: "fence", label: "Ограда" }] : []),
    ...(pack.safety.no_go_zones ?? []).map((z) => ({ id: "zone:" + z.id, label: z.title_mk, detail: "забранета зона" })),
    ...pack.safety.stop_when.map((r) => ({ id: "stop:" + r.id, label: condition(app, r.when) })),
  ];
  const list = (id: string, label: string, name: IconName, children: TreeNode[], closed = false): TreeNode[] =>
    children.length ? [{ id, label, icon: name, detail: String(children.length), children, closed }] : [];
  return { id: "#scene", label: world.title_mk, icon: "world", children: [
    { id: "robot", label: pack.title_mk, icon: "robot", children: [
      ...list("#caps", "Дејства", "action", caps.map(([id, c]) => ({ id: "cap:" + id, label: c.title_mk, locked: pack.autonomy.command.confirm === "*" || pack.autonomy.command.confirm.includes(id) })), true),
      ...list("#sensors", "Сензори", "sensor", sensors.map(([id, s]) => ({ id: "sensor:" + id, label: s.title_mk, live: () => {
        const v = app.sensors[id];
        return typeof v === "number" && s.type === "number" ? num(v, s.unit === "%" ? 0 : 2) + " " + s.unit : value(v);
      } }))),
      ...list("#safety", "Безбедност", "shield", safety).map((n) => ({ ...n, detail: undefined, eye: "safety" })),
      { id: "autonomy", label: "Самостојност", icon: "autonomy" },
    ] },
    ...list("#obstacles", "Пречки", "box", loose.map(thing)),
    ...list("#objects", "Предмети", "cube", of("object").map(thing)),
    ...list("#zones", "Зони", "zone", of("zone").map(thing)),
    ...list("#walls", "Ѕидови", "wall", fixed.map(thing), true),
  ] };
}

function mountTree(el: HTMLElement, app: App): () => void {
  const tree = h("div", { class: "tree", role: "tree", "aria-label": "Сцена и пакет на роботот" });
  const inspector = h("div", { class: "inspector", role: "region", "aria-label": "Својства" });
  el.append(h("h2", { class: "panel-title" }, "Сцена"), tree, h("h2", { class: "panel-title" }, "Својства"), inspector);

  const items = new Map<string, { item: HTMLElement; row: HTMLElement; eye: Button | null; node: TreeNode; parent: string | null }>();
  const open = new Map<string, boolean>(); // survives a scene reset
  let live: (() => void)[] = [];
  let refresh = () => {};

  const toggle = (id: string, on: boolean) => {
    open.set(id, on);
    items.get(id)?.item.setAttribute("aria-expanded", String(on));
  };
  const focus = (id: string) => {
    for (const [k, v] of items) v.row.tabIndex = k === id ? 0 : -1;
    items.get(id)?.row.focus();
  };
  const build = (node: TreeNode, depth: number, parent: string | null): HTMLElement => {
    const hideId = node.eye;
    const eye = hideId ? h("button", { type: "button", class: "eye", tabIndex: -1, onclick: (e: MouseEvent) => { e.stopPropagation(); app.do.toggleHidden(hideId); } }) : null;
    const detail = node.live || node.detail ? h("span", { class: node.live ? "detail num" : "detail" }, node.detail ?? "") : null;
    if (node.live && detail) live.push(() => setText(detail, node.live!()));
    const row = h("div", { class: "row", style: `--depth:${depth}`, tabIndex: parent === null ? 0 : -1 },
      node.children ? h("span", { class: "twist", onclick: (e: MouseEvent) => { e.stopPropagation(); toggle(node.id, !open.get(node.id)); } }, icon("chevron")) : h("span", { class: "twist" }),
      node.icon ? icon(node.icon) : node.swatch ? h("i", { class: "swatch", style: `background:${node.swatch}` }) : null,
      h("span", { class: "name" }, node.label), node.locked && icon("lock"), detail, eye);
    row.onclick = () => { focus(node.id); act(node.id); };
    const item = h("div", { role: "treeitem", "aria-label": node.label, "aria-level": String(depth + 1) }, row);
    items.set(node.id, { item, row, eye, node, parent });
    if (node.children) {
      if (!open.has(node.id)) open.set(node.id, !node.closed);
      item.setAttribute("aria-expanded", String(open.get(node.id)));
      item.append(h("div", { role: "group" }, ...node.children.map((c) => build(c, depth + 1, node.id))));
    }
    return item;
  };
  const act = (id: string) => (id.startsWith("#") ? toggle(id, !open.get(id)) : app.do.select(id));

  tree.onkeydown = (e) => {
    const id = [...items].find(([, v]) => v.row === document.activeElement)?.[0];
    if (!id) return;
    const { node, parent, eye } = items.get(id)!;
    const visible = [...items.keys()].filter((k) => { for (let p = items.get(k)!.parent; p; p = items.get(p)!.parent) if (!open.get(p)) return false; return true; });
    const at = visible.indexOf(id);
    const go = (k: string | null | undefined) => { if (k) focus(k); };
    switch (e.key) {
      case "ArrowDown": go(visible[at + 1]); break;
      case "ArrowUp": go(visible[at - 1]); break;
      case "Home": go(visible[0]); break;
      case "End": go(visible.at(-1)); break;
      case "ArrowRight": if (node.children) { if (open.get(id)) go(node.children[0]?.id); else toggle(id, true); } break;
      case "ArrowLeft": if (node.children && open.get(id)) toggle(id, false); else go(parent); break;
      case "Enter": act(id); break;
      case "h": case "х": eye?.click(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const draw = () => {
    items.clear();
    live = [];
    tree.replaceChildren(build(sceneTree(app), 0, null));
    mark();
  };
  const mark = () => {
    const { selection, hidden } = app.ui;
    for (const [id, { item, row, eye, node, parent }] of items) {
      const on = id === selection;
      item.setAttribute("aria-selected", String(on));
      if (on) {
        for (let p = parent; p; p = items.get(p)!.parent) toggle(p, true);
        row.scrollIntoView({ block: "nearest" });
      }
      if (eye) {
        const off = hidden.has(node.eye!);
        eye.replaceChildren(icon(off ? "eyeOff" : "eye"));
        eye.setAttribute("aria-label", (off ? "Прикажи: " : "Сокриј: ") + node.label);
        row.toggleAttribute("data-hidden", off);
      }
    }
  };
  draw();
  app.onUi("scene", () => { draw(); refresh = renderProperties(inspector, app); });
  app.watch((ui, prev) => {
    if (!prev || prev.selection !== ui.selection || prev.hidden !== ui.hidden) mark();
    if (!prev || prev.selection !== ui.selection) refresh = renderProperties(inspector, app);
  });
  return () => { live.forEach((f) => f()); refresh(); };
}

// ---------------------------------------------------------------- bottom dock

const time = (ms: number) => `${Math.floor(ms / 60000)}:${num((ms / 1000) % 60).padStart(5, "0")}`;

/** One event as one line a person can read. */
function summary(app: App, e: Event): string {
  const cap = (a: string) => app.pack.capabilities[a]?.title_mk ?? a;
  const args = (a: Record<string, unknown>) => Object.values(a).map((v) => (typeof v === "number" ? short(v) : app.world.entities.find((x) => x.id === v)?.name_mk ?? String(v))).join(", ");
  switch (e.type) {
    case "session.start": return `${e.data.pack.id} ${e.data.pack.version} · ${e.data.driver}`;
    case "command": return `„${e.data.text}“ · ${{ text: "напишано", voice: "кажано", recorded: "снимено", manual: "рачно" }[e.data.source]}`;
    case "observation": return `${e.data.entities.filter((x) => (x.kind as string) !== "obstacle").length} предмети и зони` + (e.data.image ? ` · слика ${e.data.image.width}×${e.data.image.height} ${e.data.image.sha256.slice(0, 8)}` : "");
    case "planner.call": return `обид ${e.data.attempt} · ${e.data.model ?? "без модел"} · ${num(e.data.latency_ms / 1000, 1)} s` + (e.data.error ? ` · ${e.data.error}` : "");
    case "plan": return e.data.kind === "ask" ? e.data.question : e.data.say;
    case "verdict": return e.data.ok ? `дозволено · најлош случај: ${e.data.worst.actions} дејства, ${num(e.data.worst.distance_m, 1)} m` : `одбиено · ${e.data.violations.map((v) => v.rule).join(", ")}`;
    case "ask": return e.data.question;
    case "answer": case "say": return e.data.text;
    case "refuse": case "goal.end": return ("status" in e.data ? e.data.status + " · " : "") + e.data.say;
    case "confirm.request": return e.data.action ? `${e.data.path} · ${cap(e.data.action)}` : "целиот план";
    case "confirm.reply": return `${e.data.path} · ${e.data.approved ? "одобрено" : "одбиено"}`;
    case "step.start": return `${e.data.path} · ${cap(e.data.action)} ${args(e.data.args)}`;
    case "step.end": return `${e.data.path} · ${{ done: "готово", stopped: "запрено", failed: "неуспешно" }[e.data.status]} · ${num(e.data.duration_ms / 1000, 1)} s, ${num(e.data.distance_m)} m`;
    case "branch": return `${e.data.path} · ${condition(app, e.data.cond)} · е ${value(e.data.value, unitOf(app, e.data.cond.sensor))} → ${e.data.taken === "then" ? "тогаш" : "инаку"}`;
    case "loop": return `${e.data.path} · повторување ${e.data.pass} од ${e.data.of}`;
    case "shield.stop": return `${e.data.stop_id ?? e.data.rule} · ${e.data.message_mk}`;
    case "plan.end": return `${{ completed: "завршен", aborted: "прекинат", rejected: "одбиен" }[e.data.status]}${e.data.rule ? " · " + e.data.rule : ""} · ${e.data.actions} дејства, ${num(e.data.distance_m)} m`;
    case "cycle": return `циклус ${e.data.n} · остануваат ${e.data.left.model_calls} повици, ${e.data.left.actions} дејства`;
    case "error": return `${e.data.code} · ${e.data.message_mk}`;
    case "session.end": return `${e.data.records} записи · ${e.data.head.slice(0, 12)}`;
    case "telemetry": return "";
  }
}

const table = (cls: string, head: string[], rows: (string | Node)[][]) =>
  h("table", { class: cls }, h("thead", {}, h("tr", {}, ...head.map((t) => h("th", { scope: "col" } as Record<string, unknown>, t)))), h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map((c) => h("td", {}, c))))));

function bar(label: string, used: number, max: number, unit: string, digits: number) {
  const over = used > max;
  return h("div", { class: "bar", "data-over": over }, h("span", {}, label),
    h("i", {}, h("b", { style: `width:${Math.min(100, (used / max) * 100)}%` })),
    h("span", { class: "num" }, `${num(used, digits)} / ${short(max)}${unit}`), over && h("em", {}, "над дозволеното"));
}

/** Short names for the shield's own rules; what each says to a person is in messages.mk.ts. */
const SHIELD: [keyof typeof MESSAGES, string, boolean][] = [
  ["R01", "копчето СТОП", true], ["R02", "услов пред почеток", false], ["R04", "ограда", false], ["R12", "забранета зона", false], ["R05", "дејството трае предолго", false], ["R06", "потрошени дејства", false],
  ["R07", "потрошено време", false], ["R08", "потрошено растојание", false], ["R09", "нема свежи сензори", true], ["R10", "нема дозвола", false], ["R11", "изгубена врска", true], ["R13", "дејството не успеа", false],
];

function mountDock(el: HTMLElement, app: App, root: HTMLElement): () => void {
  const log = h("div", { class: "log", tabIndex: 0, role: "log", "aria-label": "Дневник", "aria-live": "off" });
  const check = h("div", { class: "check" });
  const sensors = h("div", {});
  const source = h("pre", { class: "yaml", tabIndex: 0, lang: "en" });
  const count = h("span", { class: "num badge" }, "0");
  const flag = h("i", { class: "flag" });
  const download = button("download", "Преземи дневник", () => app.do.downloadLog(), {}, "Преземи дневник");
  const tabs: { id: string; label: string; panel: HTMLElement; extra?: HTMLElement }[] = [
    { id: "log", label: "Дневник", panel: h("div", { class: "log-panel" }, log), extra: count },
    { id: "check", label: "Проверка", panel: check, extra: flag },
    { id: "sensors", label: "Сензори", panel: sensors },
    { id: "pack", label: "Пакет", panel: source },
  ];
  let current = "log";
  const heads = tabs.map((t) => h("button", { type: "button", role: "tab", id: "tab-" + t.id, "aria-controls": "panel-" + t.id, onclick: () => {
    const same = current === t.id;
    current = t.id;
    if (same || !root.hasAttribute("data-dock")) root.toggleAttribute("data-dock");
    show();
  } }, t.label, t.extra));
  const fold = button("chevron", "Отвори или затвори", () => { root.toggleAttribute("data-dock"); show(); }, { class: "tool fold" });
  const bar_ = h("div", { class: "dock-bar" }, h("div", { class: "tabs", role: "tablist", "aria-label": "Дневник и проверка" }, ...heads), download, fold);
  bar_.onkeydown = (e) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d || !heads.includes(document.activeElement as Button)) return;
    const i = (tabs.findIndex((t) => t.id === current) + d + tabs.length) % tabs.length;
    current = tabs[i]!.id;
    show();
    heads[i]!.focus();
    e.stopPropagation();
  };
  for (const t of tabs) { t.panel.id = "panel-" + t.id; t.panel.setAttribute("role", "tabpanel"); t.panel.setAttribute("aria-labelledby", "tab-" + t.id); }
  el.append(bar_, h("div", { class: "dock-body" }, ...tabs.map((t) => t.panel)));
  const show = () => {
    const open = root.hasAttribute("data-dock");
    fold.setAttribute("aria-expanded", String(open));
    tabs.forEach((t, i) => {
      const on = t.id === current;
      heads[i]!.setAttribute("aria-selected", String(on));
      heads[i]!.tabIndex = on ? 0 : -1;
      t.panel.hidden = !on;
    });
    if (current === "check") flag.removeAttribute("data-on");
    log.scrollTop = log.scrollHeight;
  };

  // log
  const line = (e: Event) => {
    if (e.type === "telemetry") return;
    const atEnd = log.scrollTop + log.clientHeight > log.scrollHeight - 30;
    const bad = e.type === "shield.stop" || e.type === "error" || (e.type === "verdict" && !e.data.ok);
    const d = h("details", { "data-bad": bad }, h("summary", {}, h("span", {}, String(e.seq)), h("span", {}, time(app.sim.t)), h("span", {}, e.type), h("span", {}, summary(app, e))));
    d.ontoggle = () => { if (d.open && d.children.length < 2) d.append(h("pre", {}, JSON.stringify(e.data, null, 2))); };
    log.append(d);
    setText(count, String(log.childElementCount));
    if (atEnd) log.scrollTop = log.scrollHeight;
  };
  app.events.forEach(line);

  // check
  let attempts: { verdict: Verdict; n: number }[] = [];
  let fired: EventMap["shield.stop"] | null = null;
  const drawCheck = () => {
    const { pack, ui } = app;
    const plan = pack.autonomy.plan;
    const maxActions = ui.mode !== "command" ? Math.min(plan.max_actions, pack.autonomy[ui.mode].max_plan_actions) : plan.max_actions;
    const verdicts = attempts.length === 0
      ? [h("p", { class: "empty" }, "Тука се гледа зошто еден план е дозволен или одбиен. Дај му наредба на роботот.")]
      : attempts.map(({ verdict: v, n }) => h("section", { class: "attempt", "data-ok": v.ok },
        h("h3", {}, icon(v.ok ? "check" : "cross"), v.ok ? "Дозволено" : "Одбиено", attempts.length > 1 && h("small", {}, `обид ${n} од ${attempts.length}`)),
        h("div", { class: "bars" }, h("h4", {}, "Најлош случај"), bar("Дејства", v.worst.actions, maxActions, "", 0), bar("Пат", v.worst.distance_m, plan.max_distance_m, " m", 1)),
        ...v.violations.map((x) => h("div", { class: "violation" }, h("code", {}, x.rule), h("code", {}, x.path), h("p", {}, x.message_mk), h("small", { lang: "en" }, x.detail))),
        v.skipped.length > 0 && h("p", { class: "prop-note" }, `Не може да се провери однапред: ${v.skipped.join(", ")}. Штитот го следи за време на движењето.`)));
    const row = (rule: string, what: string, during: string, fatal: boolean, on: boolean) => {
      const tr = h("tr", { "data-fired": on }, h("td", {}, h("code", {}, rule)), h("td", {}, what), h("td", {}, during), h("td", {}, on ? "застана" : fatal ? "чека потврда" : "застанува"));
      return tr;
    };
    const rows = [
      ...pack.safety.stop_when.map((r) => row("R03", condition(app, r.when), duringText(app, r), r.fatal, fired?.stop_id === r.id)),
      ...SHIELD.map(([id, name, fatal]) => row(id, name, "сите дејства", fatal, fired?.rule === id)),
    ];
    const shield = table("grid", ["Правило", "Кога", "Важи за", "Тогаш"], []);
    shield.tBodies[0]!.append(...rows);
    check.replaceChildren(h("div", { class: "verdicts" }, h("h2", {}, "Пред движење"), ...verdicts),
      h("div", { class: "shield" }, h("h2", {}, "За време на движење"), fired && h("p", { class: "fired" }, icon("stop"), fired.message_mk), shield));
  };
  const freshCheck = () => { attempts = []; fired = null; drawCheck(); };
  app.on("command", freshCheck);
  app.on("cycle", freshCheck);
  app.on("verdict", (v) => { attempts.push({ verdict: v, n: attempts.length + 1 }); if (!v.ok) flag.toggleAttribute("data-on", current !== "check"); drawCheck(); });
  app.on("shield.stop", (s) => { fired = s; flag.toggleAttribute("data-on", current !== "check"); drawCheck(); });

  // sensors
  let live: (() => void)[] = [];
  const drawSensors = () => {
    live = [];
    sensors.replaceChildren(table("grid", ["Сензор", "Вредност", "", "Опсег", "Го следи"], Object.entries(app.pack.sensors).map(([id, s]) => {
      const out = h("span", { class: "num strong" });
      const level = h("b", {});
      live.push(() => {
        const v = app.sensors[id];
        setText(out, typeof v === "number" && s.type === "number" ? num(v, s.unit === "%" ? 0 : 2) + " " + s.unit : value(v));
        level.style.width = typeof v === "number" && s.type === "number" ? Math.max(0, Math.min(100, ((v - s.min) / (s.max - s.min)) * 100)) + "%" : v === true ? "100%" : "0";
      });
      const rules = app.pack.safety.stop_when.filter((r) => r.when.sensor === id);
      return [s.title_mk, out, h("i", { class: "level" }, level), s.type === "number" ? h("span", { class: "num" }, `${short(s.min)}–${short(s.max)} ${s.unit}`) : s.type === "boolean" ? "да, не" : s.values.join(", "), rules.map((r) => condition(app, r.when)).join("; ") || "—"];
    })));
  };

  const drawPack = async () => {
    const id = app.pack.id;
    const res = await fetch(`/packs/${id}.yaml`).catch(() => null);
    const text = res?.ok ? await res.text() : null;
    if (id !== app.pack.id) return;
    source.replaceChildren(...(text === null ? ["Датотеката на пакетот не може да се вчита. Освежи ја страницата."] : text.trimEnd().split("\n").map(yamlLine)));
  };

  const scene = () => { freshCheck(); drawSensors(); void drawPack(); };
  scene();
  app.onUi("scene", scene);
  app.onAny(line);
  show();
  return () => { if (root.hasAttribute("data-dock") && current === "sensors") live.forEach((f) => f()); };
}

/** Colours one YAML line: comment, key, string, number. Enough for a pack; not a parser. */
function yamlLine(text: string): HTMLElement {
  const el = h("div", {});
  const token = /(#.*$)|("(?:[^"\\]|\\.)*")|([\w-]+(?=:(?:\s|$)))|(\b(?:true|false|null)\b|(?<![\w.-])-?\d+(?:\.\d+)*(?![\w.-]))/g;
  let at = 0;
  for (const m of text.matchAll(token)) {
    el.append(text.slice(at, m.index), h("span", { class: m[1] ? "c" : m[2] ? "s" : m[3] ? "k" : "n" }, m[0]));
    at = m.index + m[0].length;
  }
  el.append(text.slice(at) || (at === 0 ? " " : ""));
  return el;
}

// ---------------------------------------------------------------- status bar

function mountStatus(el: HTMLElement, app: App): () => void {
  const cell = (label: string, cls = "") => { const v = h("span", { class: "num" }); const c = h("span", { class: "cell " + cls }, label && h("span", {}, label), v); return { c, v }; };
  const x = cell("X"), y = cell("Y"), grid = cell("мрежа"), t = cell("време");
  const budget = h("span", { class: "budgets" });
  const hint = h("span", { class: "hint" });
  const model = h("span", { class: "cell model" });
  grid.v.textContent = num(STEP_M) + " m";
  el.append(x.c, y.c, grid.c, t.c, budget, hint, model);

  // Distance of finished steps comes from step.end; the running one is measured from the pose until it ends.
  let used = { actions: 0, distance: 0 }, running = 0, last = app.sim.pose, left: EventMap["cycle"] | null = null, worst: Verdict["worst"] | null = null;
  const zero = () => { used = { actions: 0, distance: 0 }; running = 0; left = null; worst = null; };
  app.on("command", zero);
  app.onUi("scene", zero);
  app.on("verdict", (v) => { worst = v.worst; });
  app.on("cycle", (c) => { left = c; used = { actions: 0, distance: 0 }; });
  app.on("step.start", () => { running = 0; last = { ...app.sim.pose }; });
  app.on("step.end", (s) => { used.distance += s.distance_m; running = 0; if (s.status === "done") used.actions++; });

  const meters = new Map<string, { el: HTMLElement; v: HTMLElement; b: HTMLElement; w: HTMLElement }>();
  const meter = (key: string, label: string, now: number, max: number, text: string, plan = 0) => {
    let m = meters.get(key);
    if (!m) {
      const v = h("span", { class: "num" }), b = h("b", {}), w = h("u", {});
      m = { el: h("span", { class: "cell meter" }, h("span", {}, label), h("i", {}, w, b), v), v, b, w };
      meters.set(key, m);
      budget.append(m.el);
    }
    m.el.hidden = false;
    setText(m.v, text);
    m.b.style.width = Math.min(100, (now / max) * 100) + "%";
    m.w.style.width = Math.min(100, (plan / max) * 100) + "%";
    m.el.toggleAttribute("data-over", Math.max(now, plan) > max);
  };
  app.watch((ui) => model.replaceChildren(...modelStatus(ui.model)));

  return () => {
    const { ui, sim, pack } = app;
    setText(x.v, ui.cursor ? num(ui.cursor.x, 3) : "—");
    setText(y.v, ui.cursor ? num(ui.cursor.y, 3) : "—");
    setText(t.v, time(sim.t));
    t.c.toggleAttribute("data-paused", ui.paused);
    if (ui.phase === "running") running += Math.hypot(sim.pose.x - last.x, sim.pose.y - last.y);
    last = { ...sim.pose };
    const distance = used.distance + running;
    for (const m of meters.values()) m.el.hidden = true;
    if (ui.mode !== "command") {
      const g = pack.autonomy[ui.mode], l = left?.left;
      const spent = (max: number, rest: number | undefined, now = 0) => (rest === undefined ? 0 : max - rest) + now;
      const show = (key: string, label: string, now: number, max: number, d: number, unit = "") => meter(key, label, now, max, `${num(now, d)}/${short(max)}${unit}`);
      show("g.cycles", "циклуси", spent(g.max_cycles, l?.cycles), g.max_cycles, 0);
      show("g.calls", "повици", spent(g.max_model_calls, l?.model_calls), g.max_model_calls, 0);
      show("g.actions", "дејства", spent(g.max_actions, l?.actions, used.actions), g.max_actions, 0);
      show("g.path", "пат", spent(g.max_distance_m, l?.distance_m, distance), g.max_distance_m, 1, " m");
      show("g.time", "време", spent(g.max_time_s, l?.time_s), g.max_time_s, 0, " s");
    } else {
      const p = pack.autonomy.plan;
      meter("actions", "дејства", used.actions, p.max_actions, `${used.actions}/${p.max_actions}`, worst?.actions);
      meter("path", "пат", distance, p.max_distance_m, `${num(distance, 1)}/${short(p.max_distance_m)} m`, worst?.distance_m);
    }
    setText(hint, ui.locked ? "Роботот е запрен" : ui.paused ? "Паузирано" : ui.recorded === "team" ? "напишано од тимот" : ui.recorded ? "снимен одговор" : "");
  };
}

// ---------------------------------------------------------------- everything together

export function mountShell(app: App): void {
  const $ = (id: string) => document.getElementById(id)!;
  const root = $("app");

  let tool: "select" | "move" = "select";
  const listeners: (() => void)[] = [];
  const tools = { get: () => tool, set: (t: typeof tool) => { tool = t; $("viewport").dataset.tool = t; listeners.forEach((f) => f()); }, changed: (f: () => void) => { listeners.push(f); } };
  mountToolbar($("toolbar"), app, tools, root);
  app.watch(() => { if (tool === "move" && !movable(app)) tools.set("select"); });

  const tick = [mountTree($("tree"), app), mountDock($("dock"), app, root), mountStatus($("status"), app)];
  // Numbers change many times a second; ten refreshes are as many as can be read.
  setInterval(() => tick.forEach((f) => f()), 100);
  tick.forEach((f) => f());

  // Panels fold away from the edge of the viewport.
  const flap = (side: "tree" | "side", label: string) => {
    const b = h("button", { type: "button", class: "flap", "data-side": side, "aria-label": label, "aria-expanded": "true", "aria-controls": side, title: label }, icon("chevron"));
    b.onclick = () => b.setAttribute("aria-expanded", String(!root.toggleAttribute("data-no-" + side)));
    return b;
  };
  const pad = h("div", { class: "pad", role: "group", "aria-label": "Рачно возење" },
    ...([["forward", "up", "Напред 25 cm"], ["left", "left", "Сврти лево 15°"], ["right", "right", "Сврти десно 15°"], ["back", "back", "Назад 25 cm"]] as const)
      .map(([m, i, label]) => h("button", { type: "button", "data-move": m, "aria-label": label, title: label, onclick: () => app.do.manual(m) }, icon(i))));
  pad.addEventListener("mousedown", (e) => e.preventDefault());

  // On a phone the same three panels are the tabs of one sheet.
  const sheet = h("div", { id: "sheet", role: "tablist", "aria-label": "Панели" });
  const tabs = ([["side", "Разговор"], ["tree", "Сцена"], ["dock", "Дневник"]] as const).map(([id, label]) =>
    h("button", { type: "button", role: "tab", "aria-controls": id, onclick: () => openTab(id) }, label));
  const openTab = (id: string) => {
    root.dataset.tab = id;
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t.getAttribute("aria-controls") === id)));
    root.querySelector(`#${id} [aria-selected=true] > .row`)?.scrollIntoView({ block: "nearest" });
  };
  sheet.append(...tabs);
  openTab("side");
  root.append(flap("tree", "Сцена"), flap("side", "Разговор"), pad, sheet);

  addEventListener("keydown", (e) => {
    const at = e.target as HTMLElement;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || at.closest("input, textarea, select, [contenteditable]")) return;
    if (e.code === "Space" && !at.closest("button, summary, a")) {
      e.preventDefault();
      if (!e.repeat && !app.ui.locked) app.do.estop();
      return;
    }
    if (!(e.key in MANUAL) || e.altKey || at.closest("[role=tree], [role=tablist], [role=radiogroup], [role=menu], .log, .yaml")) return;
    e.preventDefault();
    const thing = tool === "move" ? movable(app) : null;
    if (thing) {
      const d = STEP_M * (e.shiftKey ? 10 : 1);
      const dx = e.key === "ArrowRight" ? d : e.key === "ArrowLeft" ? -d : 0, dy = e.key === "ArrowUp" ? d : e.key === "ArrowDown" ? -d : 0;
      app.do.move(thing.id, { x: Math.round((thing.x + dx) * 1000) / 1000, y: Math.round((thing.y + dy) * 1000) / 1000, ...("heading_deg" in thing ? { heading_deg: thing.heading_deg } : {}) });
    } else if (!e.repeat) app.do.manual(MANUAL[e.key as keyof typeof MANUAL]);
  });
}
