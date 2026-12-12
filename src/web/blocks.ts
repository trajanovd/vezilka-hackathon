import type { Cond, DoStep, Mode, Pack, Plan, Scalar, Step } from "../core/types.ts";
import type { BlockState, BlockView, Landing, RenderBlocks } from "./contracts.ts";
import "./blocks.css";

type Named = readonly { id: string; name_mk: string; color?: string }[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...kids);
  return el;
}
const SVG = "http://www.w3.org/2000/svg";
const s = (tag: string, attrs: Record<string, string>) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
export const icon = (d: string, cls = "i") => {
  const el = s("svg", { viewBox: "0 0 16 16", class: cls, "aria-hidden": "true" });
  el.append(s("path", { d }));
  return el;
};
const TICK = "M3 8.6 6.4 12 13 4.6";
const LOCK = "M4.2 7.2h7.6v6H4.2zM5.7 7V5.2a2.3 2.3 0 0 1 4.6 0V7";
const AGAIN = "M12.800 6.600A5 5 0 1 0 13 9.400M13.200 3.400v3.400H9.800";
const STOP = "M5.3 2h5.4L14 5.3v5.4L10.7 14H5.3L2 10.7V5.3zM5.6 8h4.8";

/** One executed step as a line of Python, with the names the pack gives its actions and parameters. */
export const python = (s: { action: string; args: Record<string, Scalar> }): string =>
  `robot.${s.action}(${Object.entries(s.args).map(([k, v]) => `${k}=${typeof v === "number" ? Math.round(v * 100) / 100 : typeof v === "boolean" ? (v ? "True" : "False") : JSON.stringify(v)}`).join(", ")})`;
/** 0.5 → 0,5 */
export const mk = (n: number) => String(Math.round(n * 100) / 100).replace(".", ",").replace("-", "−");

// ---------------------------------------------------------------- the shape

const Q = 22; // one square of the notebook; every height is a multiple of it
const R = 7;
const NOTCH = 14;
const DIP = "c3 0 3.5 6 7 6h10c3.5 0 4 -6 7 -6"; // left to right, 24 wide
const TAB = "c-3 0 -3.5 6 -7 6h-10c-3.5 0 -4 -6 -7 -6"; // right to left

/**
 * Outline of one block, y down. mouths are the openings a C-block wraps around; [] is a plain block.
 * The notch and the tab are the same curve, so a block's tab fills the notch of the one below.
 */
export function outline(w: number, height: number, mouths: readonly { top: number; bottom: number }[]): string {
  let d = `M0 ${R}Q0 0 ${R} 0H${NOTCH}${DIP}H${w - R}Q${w} 0 ${w} ${R}`;
  for (const { top, bottom } of mouths) {
    d += `V${top - R}Q${w} ${top} ${w - R} ${top}H${Q + NOTCH + 24}${TAB}H${Q + R}Q${Q} ${top} ${Q} ${top + R}`;
    d += `V${bottom - R}Q${Q} ${bottom} ${Q + R} ${bottom}H${Q + NOTCH}${DIP}H${w - R}Q${w} ${bottom} ${w} ${bottom + R}`;
  }
  return d + `V${height - R}Q${w} ${height} ${w - R} ${height}H${NOTCH + 24}${TAB}H${R}Q0 ${height} 0 ${height - R}Z`;
}

function shape(blk: HTMLElement, hatch: string): void {
  const paths = ["edge", "face", "hatch", "rim"].map((c) => s("path", { class: "blk-" + c, ...(c === "hatch" ? { fill: `url(#${hatch})` } : {}) }));
  const svg = s("svg", { class: "blk-shape", "aria-hidden": "true" });
  svg.append(...paths);
  blk.prepend(svg);
  const head = blk.querySelector<HTMLElement>(":scope > .blk-head")!;
  const line = head.firstElementChild as HTMLElement;
  const arms = [...blk.querySelectorAll<HTMLElement>(":scope > .blk-arm")];
  const draw = () => {
    if (!head.offsetWidth) return;
    head.style.minHeight = Math.max(2, Math.ceil((line.offsetHeight + 3) / Q)) * Q + "px";
    const d = outline(head.offsetWidth, blk.offsetHeight, arms.map((a) => ({ top: a.offsetTop, bottom: a.offsetTop + a.offsetHeight })));
    for (const p of paths) p.setAttribute("d", d);
  };
  const ro = new ResizeObserver(draw);
  ro.observe(blk);
  ro.observe(line);
}

let hatches = 0;
function hatchDefs(): [string, Node] {
  const id = "blk-hatch-" + ++hatches;
  const svg = s("svg", { width: "0", height: "0", class: "blk-defs", "aria-hidden": "true" });
  const p = s("pattern", { id, width: "9", height: "9", patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
  p.append(s("rect", { width: "3.5", height: "9" }));
  svg.append(p);
  return [id, svg];
}

// ---------------------------------------------------------------- words and chips

const chip = (text: string, color?: string, kind?: string) => {
  const el = h("span", "chip", text);
  if (color) {
    const dot = h("i", "chip-dot" + (kind === "zone" ? " round" : ""));
    dot.style.background = color;
    el.prepend(dot);
  }
  return el;
};

/** A block_mk template as words and chips. A degree sign or quotes next to a value go into its chip. */
function words(template: string, slot: (param: string) => HTMLElement): Node[] {
  return template.split(/(„?\{\w+\}[°%“]?)/).filter(Boolean).map((t) => {
    const m = /^(„?)\{(\w+)\}([°%“]?)$/.exec(t);
    if (!m) return h("span", "", t.trim());
    const el = slot(m[2]!);
    el.prepend(m[1]!);
    el.append(m[3]!);
    el.normalize();
    return el;
  });
}

function value(v: Scalar | undefined, isEntity: boolean, entities: Named): HTMLElement {
  if (v === undefined) return chip("?");
  if (typeof v === "number") return chip(mk(v));
  if (typeof v === "boolean") return chip(v ? "да" : "не");
  const e = isEntity ? (entities.find((x) => x.id === v) as (Named[number] & { kind?: string }) | undefined) : undefined;
  return e ? chip(e.name_mk, e.color ?? "var(--ink-2)", e.kind) : chip(v);
}

const CMP = { "<": "<", "<=": "≤", ">": ">", ">=": "≥", "==": "=", "!=": "≠" } as const;
function condition(c: Cond, pack: Pack): Node {
  const spec = pack.sensors[c.sensor];
  const unit = spec?.type === "number" ? " " + spec.unit : "";
  const v = typeof c.value === "number" ? mk(c.value) + unit : typeof c.value === "boolean" ? (c.value ? "да" : "не") : c.value;
  return h("span", "cond", h("span", "", spec?.title_mk ?? c.sensor), h("b", "", CMP[c.cmp]), chip(v));
}

export function kindOf(action: string, pack: Pack): "move" | "grip" | "other" | "unknown" {
  const cap = pack.capabilities[action];
  if (!cap) return "unknown";
  if (cap.motion.kind !== "none") return "move";
  const binding = pack.sim?.bindings[action];
  return binding === "attach" || binding === "detach" ? "grip" : "other";
}

// ---------------------------------------------------------------- one block

type Part = { item: HTMLElement; blk: HTMLElement; note: HTMLElement };
function block(kind: string, path: string, hatch: string, label: Node[], rest: Node[] = []): Part {
  const marks = h("span", "blk-marks");
  const blk = h("div", "blk", h("div", "blk-head", h("div", "blk-line", ...label, marks)), ...rest);
  blk.dataset.kind = kind;
  shape(blk, hatch);
  const note = h("div", "blk-note");
  const item = h("div", "blk-item", blk, note);
  item.setAttribute("role", "listitem");
  item.dataset.path = path;
  item.dataset.state = "waiting";
  return { item, blk, note };
}

/** One action of the pack as the block it becomes, with the allowed range in each chip. */
export function renderCapability(action: string, pack: Pack): HTMLElement {
  const cap = pack.capabilities[action];
  const [hatch, defs] = hatchDefs();
  const label = cap
    ? words(cap.block_mk, (p) => {
        const spec = cap.params[p];
        if (spec?.type === "number" || spec?.type === "integer") return chip(`${mk(spec.min)} … ${mk(spec.max)}`);
        return chip(spec?.type === "entity" ? "предмет или зона" : spec?.type === "enum" ? spec.values.join(" / ") : "…");
      })
    : [h("span", "", "непознато дејство")];
  return h("div", "blocks blocks-one", defs, block(kindOf(action, pack), action, hatch, label).item);
}

// ---------------------------------------------------------------- a plan

export const renderBlocks: RenderBlocks = (plan: Plan, pack: Pack, entities: Named, mode: Mode): BlockView => {
  const parts = new Map<string, Part>();
  const arms = new Map<string, HTMLElement>();
  const [hatch, defs] = hatchDefs();
  const locked = pack.autonomy[mode].confirm;
  let n = 0;

  const arm = (steps: readonly Step[], path: string) => {
    const el = h("div", "blk-arm", ...steps.map((step, i) => one(step, `${path}/${i}`)));
    if (!steps.length) el.classList.add("empty");
    arms.set(path, el);
    return el;
  };
  function one(step: Step, path: string): HTMLElement {
    let part: Part;
    if (step.op === "do") {
      part = action(step, path);
    } else if (step.op === "if") {
      part = block("if", path, hatch, [h("span", "", "ако"), condition(step.cond, pack), h("span", "", "тогаш")],
        [arm(step.then, path + "/then"), h("div", "blk-mid", "инаку"), arm(step.else, path + "/else"), h("div", "blk-foot")]);
    } else {
      const times = chip(mk(step.times));
      part = block("repeat", path, hatch,
        step.until ? [h("span", "", "повтори најмногу"), times, h("span", "", "пати,"), h("span", "", "додека не"), condition(step.until, pack)] : [h("span", "", "повтори"), times, h("span", "", "пати")],
        [arm(step.body, path + "/body"), h("div", "blk-foot")]);
    }
    parts.set(path, part);
    return part.item;
  }
  function action(step: DoStep, path: string): Part {
    const number = h("span", "blk-n", String(++n));
    const cap = pack.capabilities[step.action];
    const label = cap
      ? words(cap.block_mk, (p) => value(step.args[p], cap.params[p]?.type === "entity", entities))
      : [h("span", "", "непознато дејство"), chip(step.action)];
    const part = block(kindOf(step.action, pack), path, hatch, label);
    part.item.prepend(number);
    if (locked === "*" || locked.includes(step.action)) part.item.classList.add("needs-ok");
    return part;
  }

  const el = h("div", "blocks", defs, ...plan.steps.map((step, i) => one(step, `steps/${i}`)));
  el.setAttribute("role", "list");

  const marks = (p: Part) => p.blk.querySelector(":scope > .blk-head .blk-marks")!;
  const set = (path: string, state: BlockState, message?: string) => {
    const a = arms.get(path);
    if (a) {
      a.dataset.state = state;
      if (state === "skipped") for (const [key] of parts) if (key.startsWith(path + "/")) set(key, "skipped");
      return;
    }
    const p = parts.get(path);
    if (!p) return;
    p.item.dataset.state = state;
    p.item.toggleAttribute("aria-current", state === "running");
    p.note.textContent = message ?? "";
    marks(p).replaceChildren(...(state === "done" ? [icon(TICK, "i tick")] : state === "stopped" ? [icon(STOP)] : p.item.classList.contains("needs-ok") ? [icon(LOCK, "i lock")] : []));
    if (state === "running" || state === "confirm" || state === "stopped") p.item.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" });
  };
  for (const path of parts.keys()) set(path, "waiting");

  return {
    el,
    set,
    pass(path, i, of) {
      const p = parts.get(path);
      if (!p) return;
      p.item.dataset.state = "running";
      p.blk.querySelector(":scope > .blk-foot")!.replaceChildren(h("span", "blk-pass", icon(AGAIN), `${i} / ${of}`));
      for (const key of parts.keys()) if (key.startsWith(path + "/body/")) set(key, "waiting");
      for (const [key, a] of arms) if (key.startsWith(path + "/body/")) delete a.dataset.state;
    },
    land(l: Landing) {
      const wait = (at: number) => Math.max(0, l.started_at + at - performance.now());
      const instant = l.instant || calm();
      if (!instant)
        for (const { path, at_ms } of l.steps)
          parts.get(path)?.item.animate(
            [
              // From below and the side, so it never crosses the blocks already there; it bumps the one above and settles.
              { transform: "translate(46px, 40px) rotate(6deg)", opacity: 0, easing: "cubic-bezier(.4,0,.9,.7)" },
              { opacity: 1, offset: 0.3 },
              { transform: "translateY(-4px)", offset: 0.62, easing: "ease-out" },
              { transform: "translateY(2px)", offset: 0.82, easing: "ease-in-out" },
              { transform: "none" },
            ],
            { duration: 300, delay: wait(at_ms - 180), fill: "backwards" },
          );
      if (l.verdict.ok) return;
      setTimeout(() => {
        let bad = false;
        for (const { path } of l.steps) {
          const v = l.verdict.violations.find((x) => x.path === path || (x.path.startsWith(path + "/") && !l.steps.some((y) => y.path.length > path.length && x.path.startsWith(y.path))));
          if (v) {
            set(path, "rejected", v.message_mk);
            if (!bad && !instant) parts.get(path)!.blk.animate({ transform: [0, -7, 6, -4, 3, 0].map((x) => `translateX(${x}px)`) }, { duration: 380, easing: "ease-out" });
            bad = true;
          } else if (bad) set(path, "dim");
        }
      }, instant ? 0 : wait(l.duration_ms));
    },
  };
};

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Empty outlines while the model thinks. */
export function ghostBlocks(): HTMLElement {
  const svg = s("svg", { class: "blk-ghosts", viewBox: "0 0 260 135", width: "260", height: "135", "aria-hidden": "true" });
  [196, 112, 168].forEach((w, i) => {
    const p = s("path", { d: outline(w, 44, []), transform: `translate(1 ${1 + i * 44})` });
    (p as SVGElement).style.animationDelay = i * 0.18 + "s";
    svg.append(p);
  });
  return h("div", "ghosts", svg as unknown as Node);
}
