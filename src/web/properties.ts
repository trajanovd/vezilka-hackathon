// Својства: what the selected node of the tree is, as numbers. Everything is read from the pack, the
// world and the simulator; the only thing a visitor can write goes through app.do.
import type { App } from "./contracts.ts";
import type { Cmp, Cond, ParamSpec, Scalar, StopRule } from "../core/types.ts";

// ---------------------------------------------------------------- shared by the workbench panels

type Child = Node | string | null | undefined | false;
/** Element with properties and children. "class", "aria-*", "data-*" and "role" are set as attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (/^(class|role|for|aria-|data-|lang|popover|style)/.test(k)) el.setAttribute(k, v === true ? "" : String(v));
    else (el as unknown as Record<string, unknown>)[k] = v;
  }
  el.append(...children.filter((c): c is Node | string => !!c || c === ""));
  return el;
}

/** Macedonian decimal comma and a real minus sign. */
export const num = (v: number, digits = 2): string => v.toFixed(digits).replace(/^-(?=[0,]*$)/, "").replace("-", "−").replace(".", ",");
/** As short as the number allows: 0,25 but 2. */
export const short = (v: number): string => String(Math.round(v * 1000) / 1000).replace("-", "−").replace(".", ",");
const CMP: Record<Cmp, string> = { "<": "<", "<=": "≤", ">": ">", ">=": "≥", "==": "=", "!=": "≠" };
export const value = (v: Scalar | null | undefined, unit = ""): string =>
  v === null || v === undefined ? "нема" : typeof v === "boolean" ? (v ? "да" : "не") : typeof v === "number" ? short(v) + (unit ? " " + unit : "") : v;
export const unitOf = (app: App, sensor: string): string => {
  const s = app.pack.sensors[sensor];
  return s?.type === "number" ? s.unit : "";
};
export const condition = (app: App, c: Cond): string =>
  `${app.pack.sensors[c.sensor]?.title_mk ?? c.sensor} ${CMP[c.cmp]} ${value(c.value, unitOf(app, c.sensor))}`;
export const duringText = (app: App, r: StopRule): string =>
  r.during === "*" ? "сите дејства" : r.during.map((a) => app.pack.capabilities[a]?.title_mk ?? a).join(", ");

// ---------------------------------------------------------------- inspector

const row = (label: string, ...v: Child[]) => h("div", { class: "prop" }, h("dt", {}, label), h("dd", {}, ...v));
const group = (title: string, ...rows: Child[]) => h("section", { class: "prop-group" }, h("h3", {}, title), h("dl", {}, ...rows));
const note = (text: string) => h("p", { class: "prop-note" }, text);
const mono = (text: string) => h("span", { class: "num" }, text);

const range = (p: ParamSpec): string => {
  switch (p.type) {
    case "number": case "integer": return `${short(p.min)} до ${short(p.max)} ${p.unit}`;
    case "enum": return p.values.join(", ");
    case "boolean": return "да или не";
    case "string": return `текст, најмногу ${p.max_length} знаци`;
    case "entity": return p.kinds.map((k) => (k === "object" ? "предмет" : k === "zone" ? "зона" : k)).join(" или ");
  }
};

/** Accepts 1,25 and 1.25. NaN when it is not a number. */
export const parseNumber = (text: string): number => (/^[−-]?\d+([.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace("−", "-").replace(",", ".")) : NaN);

type Live = { el: HTMLElement; refresh(): void };

function numberField(label: string, unit: string, read: () => number, commit: (v: number) => boolean, step: number, digits: number): Live {
  const input = h("input", { type: "text", inputMode: "decimal", class: "num", "aria-label": `${label}, ${unit}`, autocomplete: "off" });
  const error = h("span", { class: "prop-error", role: "alert" });
  const show = () => { input.value = num(read(), digits); };
  const fail = (text: string) => { input.setAttribute("aria-invalid", "true"); error.textContent = text; };
  const clear = () => { input.removeAttribute("aria-invalid"); error.textContent = ""; };
  const apply = (v: number) => {
    if (Number.isNaN(v)) return fail("Внеси број, на пример 1,25.");
    if (!commit(v)) return fail("Таму нема место. Избери друга вредност.");
    clear();
    show();
  };
  const typed = () => { if (input.value !== num(read(), digits)) apply(parseNumber(input.value)); else clear(); };
  input.onfocus = () => input.select();
  input.onblur = () => { typed(); if (input.hasAttribute("aria-invalid")) { show(); input.removeAttribute("aria-invalid"); } };
  input.onkeydown = (e) => {
    if (e.key === "Enter") { typed(); input.select(); }
    if (e.key === "Escape") { show(); clear(); input.blur(); e.stopPropagation(); }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      apply(Math.round((read() + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1)) * 1000) / 1000);
    }
  };
  show();
  return {
    el: h("div", { class: "prop" }, h("dt", {}, label), h("dd", {}, h("span", { class: "field" }, input, h("i", {}, unit)), error)),
    refresh: () => { if (document.activeElement !== input) show(); },
  };
}

const liveRow = (label: string, read: () => string): Live => {
  const out = mono(read());
  return { el: row(label, out), refresh: () => { const t = read(); if (out.textContent !== t) out.textContent = t; } };
};

/** Fills el for the current selection; returns what to call to refresh live numbers. */
export function renderProperties(el: HTMLElement, app: App): () => void {
  const id = app.ui.selection;
  const { pack, world } = app;
  const live: Live[] = [];
  const L = (l: Live) => { live.push(l); return l.el; };
  const out: Child[] = [];
  const title = (name: string, kind: string, swatch?: string) =>
    out.push(h("header", { class: "prop-head" }, swatch && h("i", { class: "swatch", style: `background:${swatch}` }), h("strong", {}, name), h("span", {}, kind)));

  const thing = world.obstacles.find((o) => o.id === id) ?? world.entities.find((e) => e.id === id);
  const [prefix, rest] = id?.includes(":") ? [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)] : [id, ""];

  if (!id) {
    out.push(h("p", { class: "prop-empty" }, "Избери нешто во сцената или во дрвото за да ги видиш неговите мерки."));
  } else if (thing) {
    const now = () => app.sim.obstacles.find((o) => o.id === id) ?? app.sim.entities.find((e) => e.id === id) ?? thing;
    const heading = () => { const t = now(); return "heading_deg" in t ? t.heading_deg : 0; };
    const obstacle = "w" in thing;
    title(thing.name_mk, obstacle ? (thing.fixed ? "дел од градбата" : "пречка") : thing.kind === "zone" ? "зона" : "предмет", thing.color);
    const to = (p: { x?: number; y?: number; heading_deg?: number }) =>
      app.do.move(id, { x: p.x ?? now().x, y: p.y ?? now().y, ...(obstacle ? { heading_deg: p.heading_deg ?? heading() } : {}) });
    out.push(group("Положба",
      ...(thing.fixed
        ? [L(liveRow("X", () => num(now().x, 3) + " m")), L(liveRow("Y", () => num(now().y, 3) + " m"))]
        : [L(numberField("X", "m", () => now().x, (x) => to({ x }), 0.05, 3)), L(numberField("Y", "m", () => now().y, (y) => to({ y }), 0.05, 3)),
          obstacle && L(numberField("Насока", "°", heading, (heading_deg) => to({ heading_deg }), 15, 0))]),
      !obstacle && app.sim && L(liveRow("До роботот", () => num(Math.hypot(now().x - app.sim.pose.x, now().y - app.sim.pose.y)) + " m"))));
    out.push(group("Големина", ...(obstacle
      ? [row("Ширина", mono(num(thing.w) + " m")), row("Длабочина", mono(num(thing.d) + " m")), row("Висина", mono(num(thing.h) + " m"))]
      : [thing.size_m !== undefined && row("Страна", mono(num(thing.size_m) + " m")), thing.radius_m !== undefined && row("Радиус", mono(num(thing.radius_m) + " m"))])));
    out.push(group("Својства", row("Ознака", h("code", {}, thing.id)),
      !obstacle && thing.kind === "object" && row("Може да се фати", value(thing.grippable)),
      !obstacle && thing.kind === "object" && row("Може да се турка", value(thing.pushable)),
      !obstacle && thing.kind === "object" && L(liveRow("Во фаќалката", () => value(app.sim.held === id)))));
    if (obstacle) out.push(note("Роботот не може да мине низ ова. Сензорот за растојание го гледа."));
  } else if (id === "robot") {
    const body = pack.sim?.body;
    title(pack.title_mk, `${pack.id} ${pack.version}`, body?.color);
    const slider = h("input", { type: "range", min: "0", max: "100", step: "1", "aria-label": "Батерија во проценти" });
    slider.oninput = () => app.do.setBattery(Number(slider.value));
    const pct = mono("");
    const battery: Live = { el: h("div", { class: "prop wide" }, h("dt", {}, "Батерија"), h("dd", {}, slider, pct)), refresh: () => {
      const b = Math.round(app.sim.battery_pct);
      if (document.activeElement !== slider || Number(slider.value) !== b) slider.value = String(b);
      slider.style.setProperty("--fill", b + "%");
      pct.textContent = b + " %";
    } };
    out.push(group("Положба", L(liveRow("X", () => num(app.sim.pose.x, 3) + " m")), L(liveRow("Y", () => num(app.sim.pose.y, 3) + " m")),
      L(liveRow("Насока", () => num(app.sim.pose.heading_deg, 1) + "°")),
      L(liveRow("Носи", () => app.sim.entities.find((e) => e.id === app.sim.held)?.name_mk ?? "ништо"))));
    out.push(group("Состојба", L(battery)));
    const low = pack.safety.stop_when.find((r) => r.when.sensor === "battery_pct");
    if (low) out.push(note(`Спушти ја батеријата под ${value(low.when.value)} % и роботот ќе застане.`));
    out.push(group("Мерки", body && row("Должина × ширина", mono(`${num(body.length_m)} × ${num(body.width_m)} m`)), row("Радиус", mono(num(pack.robot.radius_m) + " m")),
      body && row("Брзина", mono(`${num(body.speed_mps ?? 0.26)} m/s`)), body && row("Вртење", mono(`${short(body.turn_dps ?? 90)} °/s`)),
      body?.gripper && row("Фаќа до", mono(num(body.gripper_max_m ?? 0.08) + " m"))));
    out.push(note("Роботот се движи само преку наредби. Секоја минува низ проверката."));
  } else if (prefix === "cap") {
    const cap = pack.capabilities[rest];
    if (cap) {
      title(cap.title_mk, rest);
      const block = h("div", { class: "prop-block" }, h("code", {}, cap.block_mk));
      import("./blocks.ts").then((m) => block.replaceChildren(m.renderCapability(rest, pack)), () => {}); // the text stays if blocks fail to load
      out.push(block);
      const params = Object.entries(cap.params);
      if (params.length) out.push(group("Параметри", ...params.map(([k, p]) => row(k, mono(range(p))))));
      const locked = (c: string[] | "*") => c === "*" || c.includes(rest);
      const by = cap.motion;
      out.push(group("Ограничувања",
        row("Движење", { none: "нема", translate: "праволиниско", rotate: "вртење на место", goto: "право до целта" }[by.kind]),
        by.kind === "goto" && row("Најдалеку", mono(short(by.max_distance_m) + " m")),
        row("Најдолго трае", mono(short(cap.timeout_s) + " s")),
        row("Бара дозвола", locked(pack.autonomy.command.confirm) ? "секогаш" : locked(pack.autonomy.goal.confirm) ? "во режим Цел" : "не"),
        pack.autonomy.goal.forbid.includes(rest) && row("Режим Цел", "не е дозволено")));
      if (cap.requires?.length) out.push(group("Услови пред почеток", ...cap.requires.map((r) => h("div", { class: "prop wide" }, h("dt", {}, condition(app, r)), h("dd", { class: "quote" }, `„${r.message_mk}“`)))));
    }
  } else if (prefix === "sensor") {
    const s = pack.sensors[rest];
    if (s) {
      const unit = unitOf(app, rest);
      title(s.title_mk, rest);
      const big = h("output", { class: "reading num" });
      out.push(big);
      live.push({ el: big, refresh: () => {
        const v = app.sensors[rest];
        const t = v === undefined || v === null ? "нема мерење" : typeof v === "number" ? num(v, unit === "%" ? 0 : 2) + " " + unit : value(v);
        if (big.textContent !== t) big.textContent = t;
      } });
      out.push(group("Мерење", row("Тип", s.type === "number" ? "број" : s.type === "boolean" ? "да или не" : "избор"),
        s.type === "number" && row("Опсег", mono(`${short(s.min)} до ${short(s.max)} ${s.unit}`)), row("Се памети", value(s.latched ?? false))));
      const watch = pack.safety.stop_when.filter((r) => r.when.sensor === rest);
      if (watch.length) out.push(group("Го следат правилата", ...watch.map((r) => h("div", { class: "prop wide" }, h("dt", {}, condition(app, r.when)), h("dd", { class: "quote" }, `„${r.message_mk}“`)))));
    }
  } else if (id === "fence" && pack.safety.geofence) {
    const f = pack.safety.geofence;
    title("Ограда", "безбедност");
    out.push(group("Граници", row("X", mono(`${num(f.x_min)} до ${num(f.x_max)} m`)), row("Y", mono(`${num(f.y_min)} до ${num(f.y_max)} m`))));
    out.push(note("Центарот на роботот останува внатре. План што излегува надвор се одбива пред роботот да се помрдне."));
  } else if (prefix === "zone") {
    const z = pack.safety.no_go_zones?.find((z) => z.id === rest);
    if (z) {
      title(z.title_mk, "забранета зона");
      out.push(group("Правоаголник", row("X", mono(`${num(z.x_min)} до ${num(z.x_max)} m`)), row("Y", mono(`${num(z.y_min)} до ${num(z.y_max)} m`)), row("Растојание од работ", mono(num(pack.robot.radius_m) + " m"))));
      out.push(note("План што минува низ зоната се одбива. Ако роботот сепак ѝ се приближи, застанува на работ."));
    }
  } else if (prefix === "stop") {
    const r = pack.safety.stop_when.find((r) => r.id === rest);
    if (r) {
      title("Застани ако", r.id);
      out.push(h("div", { class: "reading num" }, condition(app, r.when)));
      out.push(group("Правило", h("div", { class: "prop wide" }, h("dt", {}, "Важи за"), h("dd", {}, duringText(app, r))), row("По застанување", r.fatal ? "чека човек да потврди" : "може нова наредба")));
      out.push(h("p", { class: "prop-note quote" }, `„${r.message_mk}“`));
    }
  } else if (id === "autonomy") {
    const a = pack.autonomy;
    title("Самостојност", "ограничувања");
    out.push(group("Еден план", row("Дејства", mono(short(a.plan.max_actions))), row("Пат", mono(short(a.plan.max_distance_m) + " m")), row("Повторувања", mono(short(a.plan.max_repeat))), row("Нивоа едно во друго", mono(short(a.plan.max_depth)))));
    out.push(group("Режим Наредба", row("Чека на Изврши", value(a.command.preview ?? false))));
    const names = (l: string[] | "*") => (l === "*" ? "сите" : l.map((c) => pack.capabilities[c]?.title_mk ?? c).join(", ") || "ништо");
    out.push(a.goal.enabled
      ? group("Режим Цел", row("Циклуси", mono(short(a.goal.max_cycles))), row("Повици до моделот", mono(short(a.goal.max_model_calls))), row("Дејства", mono(short(a.goal.max_actions))), row("Пат", mono(short(a.goal.max_distance_m) + " m")),
        row("Време", mono(short(a.goal.max_time_s) + " s")), row("Неуспеси по ред", mono(short(a.goal.max_consecutive_failures))), row("Бара дозвола за", names(a.goal.confirm)), row("Забрането", names(a.goal.forbid)))
      : note("Овој робот нема дозвола за автономен режим."));
  }
  el.replaceChildren(...out.filter((c): c is Node => c instanceof Node));
  const refresh = () => live.forEach((l) => l.refresh());
  refresh();
  return refresh;
}
