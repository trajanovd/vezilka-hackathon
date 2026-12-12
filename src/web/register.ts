// Регистар на третмани: one line per orchard row, live from the simulator. What was measured, what was
// decided and how much went out — the paper a grower keeps, written by the robot as it works.
import { h } from "./blocks.ts";
import type { Mount } from "./contracts.ts";

const num = (v: number, d = 1) => v.toFixed(d).replace(".", ",");
const SLOTS = 10; // ten slots is as many moths as the figure needs to stay readable
const TRAP_M = 0.9; // close enough to a trap that the robot is reading this one
const BOM = String.fromCharCode(0xfeff); // without it Excel reads the Cyrillic as mojibake
const WORD = { unread: "непрочитано", reading: "се чита", under: "под праг", due: "чека прскање", spraying: "се прска", done: "испрскано" };

export const mountRegister: Mount = (el, app) => {
  const tbody = h("tbody", "");
  const note = h("span", "");
  const foot = h("div", "reg-foot");
  const head = h("tr", "", ...["Ред", "Замка", "Одлука", "Литри", "Дрвја"].map((t) => h("th", "", t)));
  const det = h("details", "reg", h("summary", "reg-sum", "Регистар на третмани", note), h("table", "", h("thead", "", head), tbody), foot,
    h("p", "reg-honest", "Симулација со пример бројки. Не е службен документ."));
  // A phone or a short window keeps the ledger folded to its head, so the ready goals stay in sight until work starts.
  const roomy = () => innerHeight > 760 && innerWidth > 900;
  det.open = roomy();

  // What the robot is busy with: the trap it is reading, or the row it is spraying.
  let busy: { kind: "read" | "spray"; row: string | null } | null = null;
  const rowsOf = () => app.sim.obstacles.filter((o) => o.trees);
  const near = (kind: "read" | "spray"): string | null => {
    const p = app.sim.pose;
    if (kind === "read") return app.sim.entities.find((e) => e.trap && Math.hypot(e.x - p.x, e.y - p.y) <= TRAP_M)?.trap?.row ?? null;
    const reach = app.sim.field?.conditions.reach_m ?? 2;
    return rowsOf().filter((o) => Math.abs(o.x - p.x) <= reach).sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))[0]?.id ?? null;
  };

  const csv = () => {
    const f = app.sim.field!, date = new Date().toISOString().slice(0, 10);
    const name = (id: string) => rowsOf().find((o) => o.id === id)?.name_mk ?? id;
    const sec = (t: number) => num(t / 1000, 1) + " с";
    const rows = [
      ["Датум", "Ред", "Штетник", "Пеперутки", "Праг", "Препарат", "Литри", "Дрвја", "Ветер m/s", "Почеток", "Крај", "Забелешка"],
      ...f.register.map((r) => [date, name(r.row), f.conditions.pest_mk, String(r.moths), String(f.conditions.threshold), f.conditions.product_mk,
        num(r.litres, 2), `${r.trees}/${r.of}`, num(f.conditions.wind_mps), sec(r.from_t), sec(r.to_t), "симулација, пример бројки"]),
    ];
    // The figures carry decimal commas, so every field is quoted.
    return BOM + rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(",")).join("\r\n") + "\r\n";
  };
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv()], { type: "text/csv;charset=utf-8" }));
    a.download = "registar-tretmani.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  function paint() {
    const f = app.sim.field;
    if (!f) return void el.replaceChildren(); // only the farm keeps a register
    const rows = rowsOf();
    let unread = 0;
    tbody.replaceChildren(...rows.map((o) => {
      const count = f.counts[o.id], wet = f.wet[o.id] ?? [], done = wet.filter(Boolean).length;
      const line = f.register.find((r) => r.row === o.id);
      const over = count !== undefined && count >= f.conditions.threshold;
      const state = busy?.kind === "read" && busy.row === o.id ? "reading"
        : count === undefined ? "unread"
        : !over ? "under"
        : done >= wet.length ? "done"
        : done > 0 || (busy?.kind === "spray" && busy.row === o.id) ? "spraying"
        : "due";
      if (state === "unread") unread++;
      const slots = Array.from({ length: SLOTS }, (_, i) =>
        h("i", "reg-slot" + (count !== undefined && i < Math.min(count, SLOTS) ? (over ? " on over" : " on") : "") + (i + 1 === f.conditions.threshold ? " mark" : "")));
      const bar = h("span", "reg-bar", h("i", ""));
      (bar.firstElementChild as HTMLElement).style.width = `${wet.length ? (done / wet.length) * 100 : 0}%`;
      const tr = h("tr", "reg-row",
        h("td", "", o.name_mk),
        h("td", "", h("span", "reg-trap", ...slots)),
        h("td", "", h("span", "reg-d", WORD[state])),
        h("td", "num", line ? num(line.litres) + " L" : "–"),
        h("td", "num", `${done} / ${wet.length}`, ...(state === "spraying" ? [bar] : [])));
      tr.dataset.d = state;
      return tr;
    }));
    const used = f.register.reduce((s, r) => s + r.litres, 0);
    const whole = rows.reduce((s, o) => s + f.conditions.l_per_m * o.d, 0);
    foot.hidden = used <= 0;
    if (used > 0) {
      const b = h("button", "", "Преземи CSV");
      b.type = "button";
      b.onclick = download;
      foot.replaceChildren(h("span", "", h("b", "", num(used) + " L"), " наместо ", h("b", "", num(whole) + " L"), " за целиот насад"), b);
    }
    note.textContent = unread ? `${unread} непрочитани` : `резервоар ${num(f.tank_l)} L`;
    if (!det.isConnected) el.replaceChildren(det);
  }

  // The ticks that exist: a step boundary, every observation, and the clock while one long action runs.
  app.on("step.start", ({ action }) => {
    const bound = app.pack.sim?.bindings[action];
    const kind = bound === "inspect" ? "read" : bound === "spray" ? "spray" : null;
    busy = kind ? { kind, row: near(kind) } : null;
    paint();
  });
  app.on("step.end", () => { busy = null; paint(); });
  app.onUi("sensors", paint);
  app.onUi("land", paint);
  app.onUi("scene", () => { det.open = roomy(); paint(); });
  let timer = 0;
  app.watch((ui) => {
    clearInterval(timer);
    if (ui.phase !== "running") return;
    det.open = true;
    timer = window.setInterval(paint, 250);
  });
  paint();
};
