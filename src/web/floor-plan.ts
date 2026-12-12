// From a plan and the validator's trace to a dimensioned technical sketch. The trace says where the robot
// will be. After a loop with "until" it cannot say, so the sketch repeats the first pass in pencil, up to where
// the distance as it is now would end the loop. Otherwise only the place of the lettering is decided here.
import { insideRect, outsideBy, grow } from "../core/geometry.ts";
import { evalCond } from "../core/cond.ts";
import type { Cond, DoStep, Pack, Pose, Rect, Step } from "../core/types.ts";
import type { Obstacle, World } from "../sim/world.ts";
import type { Landing } from "./contracts.ts";
import { walk } from "./landing.ts";
import { metres } from "./scale.ts";
import { ADVANCE, LOCK, Pen, SPEECH, TONE, add, arc, dist, left, lerp, polar, unit, type P, type Style } from "./floor-ink.ts";

/** Items that are not steps. */
export const START = 61, VERDICT = 62, GHOST = 63;
/** The gripper holds and releases this far ahead of the robot's edge (src/sim/sim.ts). */
const GRIP_AHEAD = 0.1;
// Sized to be read from the home view, where a metre of floor is about 150 pixels.
const STROKE = 0.009, THIN = 0.0026, EM = 0.135;
const BALLOON = 0.082;


export type PlanDrawing = {
  pen: Pen;
  band: Pen;
  /** Item of every do step, by path. */
  item: Map<string, number>;
  /** Strokes of a step that can start from either arm of an "if" before it: one item per arm. */
  alts: { item: number; path: string; via: string }[];
  /** The item of the step that was rejected. */
  bad: number | null;
  /** What a rejected path crossed. */
  crossed: { fence: "x_min" | "x_max" | "y_min" | "y_max" } | { zone: string } | null;
  /** Where the robot ends up, and whether that is an estimate. */
  end: At | null;
};

/** via: the arm of an "if" this place was reached through, such as "steps/0/then". */
type At = { p: P; deg: number; via?: string; guess?: boolean };
type Mark = { path: string; n: number; step: DoStep; froms: At[]; to: At | null; ok: boolean; pass: number };

/** Share of the way from a to b at which the segment first leaves (or enters) the rectangle; null when it never does. */
export function crossing(a: P, b: P, r: Rect, leaving: boolean): number | null {
  const ts = [0, 1];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx) ts.push((r.x_min - a[0]) / dx, (r.x_max - a[0]) / dx);
  if (dy) ts.push((r.y_min - a[1]) / dy, (r.y_max - a[1]) / dy);
  const inside = (t: number) => insideRect(r, a[0] + dx * t, a[1] + dy * t);
  // The state changes only at a side's line, so the middles between the sorted crossings decide it.
  const s = ts.filter((t) => t >= 0 && t <= 1).sort((x, y) => x - y);
  for (let i = 0; i + 1 < s.length; i++) if (s[i + 1]! - s[i]! > 1e-9 && inside((s[i]! + s[i + 1]!) / 2) !== leaving) return s[i]!;
  return null;
}

/** Walks the document beside the trace and says, for each move, where it starts and ends. */
function marks(l: Landing, pack: Pack, front: number | null): Mark[] {
  const out: Mark[] = [];
  const number = new Map(walk(l.doc.steps).filter((s) => s.step.op === "do").map((s, i) => [s.path, i + 1]));
  const trace = l.verdict.trace;
  let k = 0;
  const near = (a: At, b: At) => dist(a.p, b.p) < 0.02;

  const doStep = (step: DoStep, path: string, froms: At[], pass: number): At[] => {
    const entry = trace[k]?.path === path ? trace[k++] : undefined;
    const motion = pack.capabilities[step.action]?.motion;
    const target = motion?.kind === "goto" ? l.entities.find((e) => e.id === step.args[motion.target]) : undefined;
    const pose: Pose | null = entry && entry.pose !== "unknown" && motion && motion.kind !== "none" ? entry.pose : null;
    let to: At | null = pose && { p: [pose.x, pose.y], deg: pose.heading_deg };
    const first = entry && !pose && pass > 0 && motion?.kind !== "goto" ? out.find((m) => m.path === path) : undefined;
    if (first?.to && first.froms[0] && froms[0]) {
      const a = first.froms[0], now = froms[0], turn = now.deg - a.deg, ahead = polar([0, 0], 1, turn), dx = first.to.p[0] - a.p[0], dy = first.to.p[1] - a.p[1];
      to = { p: add(add(now.p, ahead, dx), left(ahead), dy), deg: first.to.deg + turn, guess: true };
    }
    // After a go_to the validator no longer knows the pose, but the step says how far it goes from our own estimate.
    if (!to && entry && froms[0] && (motion?.kind === "translate" || motion?.kind === "rotate")) {
      const { p, deg } = froms[0], by = Number(step.args[motion.by]);
      if (Number.isFinite(by)) to = motion.kind === "rotate" ? { p, deg: deg + by, guess: true } : { p: polar(p, motion.direction === "backward" ? -by : by, deg), deg, guess: true };
    }
    // A go_to is checked to the target itself; the robot stops in front of it, facing it.
    const from = froms[0];
    if (target && from && entry && (!to || dist(to.p, [target.x, target.y]) < 0.06)) {
      const goal: P = [target.x, target.y], stand = target.kind === "zone" && !pack.sim?.body.gripper ? (target.radius_m ?? 0) / 2 : pack.robot.radius_m + GRIP_AHEAD, d = dist(from.p, goal), u = unit(from.p, goal);
      to = { p: lerp(from.p, goal, Math.max(0, d - stand) / (d || 1)), deg: (Math.atan2(u[1], u[0]) * 180) / Math.PI };
    }
    out.push({ path, n: number.get(path)!, step, froms, to, ok: entry?.ok ?? true, pass });
    return !motion || motion.kind === "none" || !to ? froms : [to];
  };
  /** Would the loop end here? Known only straight ahead of where the distance was read. Past the fence the shield ends it. */
  const over = (until: Cond, { p, deg }: At): boolean => {
    const u = polar([0, 0], 1, l.from.heading_deg), d: P = [p[0] - l.from.x, p[1] - l.from.y], fence = pack.safety.geofence;
    const same = Math.abs(d[0] * -u[1] + d[1] * u[0]) < 0.05 && Math.abs(((deg - l.from.heading_deg + 540) % 360) - 180) < 2;
    if (same && front !== null && evalCond(until, { distance_front_m: front - d[0] * u[0] - d[1] * u[1] })) return true;
    return !!fence && !insideRect(fence, p[0], p[1]);
  };
  const run = (steps: Step[], base: string, froms: At[], pass: number): At[] => {
    steps.forEach((step, i) => {
      const path = `${base}/${i}`;
      if (step.op === "do") froms = doStep(step, path, froms, pass);
      else if (step.op === "if") {
        const a = run(step.then, path + "/then", froms, pass), b = run(step.else, path + "/else", froms, pass);
        froms = a.length && b.length && near(a[0]!, b[0]!) ? a : [...a.map((x) => ({ ...x, via: path + "/then" })), ...b.map((x) => ({ ...x, via: path + "/else" }))];
      } else {
        const more = () => trace[k]?.path.startsWith(path + "/body/");
        for (let p = 0; p < step.times && (p === 0 || more()); p++) {
          if (p > 0 && step.until && froms[0] && over(step.until, froms[0])) break;
          froms = run(step.body, path + "/body", froms, pass + p);
        }
        while (step.until && more()) k++;
      }
    });
    return froms;
  };
  run(l.doc.steps, "steps", [{ p: [l.from.x, l.from.y], deg: l.from.heading_deg }], 0);
  return out;
}

/** Where lettering already is. The cost of a place is how much it covers. */
class Sheet {
  #spots: [number, number, number, number][] = [];
  readonly world: World;
  constructor(world: World) { this.world = world; }
  add(p: P, r: number, weight: number): void { this.#spots.push([p[0], p[1], r, weight]); }
  addLine(a: P, b: P, r: number, weight: number): void {
    const n = Math.ceil(dist(a, b) / 0.05);
    for (let i = 0; i <= n; i++) this.add(lerp(a, b, n ? i / n : 0), r, weight);
  }
  addBox(o: Obstacle): void {
    const u = polar([0, 0], 1, o.heading_deg), v = left(u);
    for (let x = -o.w / 2; x <= o.w / 2 + 0.01; x += 0.08) for (let y = -o.d / 2; y <= o.d / 2 + 0.01; y += 0.08) this.add(add(add([o.x, o.y], u, x), v, y), 0.06, 6);
  }
  cost(p: P, r: number): number {
    const { x, y } = this.world.size_m;
    let c = p[0] < 0.06 || p[1] < 0.06 || p[0] > x - 0.06 || p[1] > y - 0.06 ? 4 : 0;
    for (const [sx, sy, sr, w] of this.#spots) c += w * Math.max(0, 1 - Math.hypot(sx - p[0], sy - p[1]) / (sr + r));
    return c;
  }
  costLine(a: P, b: P, r: number): number {
    const n = Math.max(1, Math.ceil(dist(a, b) / 0.05));
    let c = 0;
    for (let i = 0; i <= n; i++) c += this.cost(lerp(a, b, i / n), r);
    return c;
  }
}

const best = <T>(all: T[], cost: (t: T) => number): T => {
  let win = all[0], low = Infinity;
  for (const t of all) { const c = cost(t); if (c < low) { low = c; win = t; } }
  return win as T;
};

export function drawPlan(l: Landing, pack: Pack, world: World, obstacles: readonly Obstacle[], front: number | null = null): PlanDrawing {
  const pen = new Pen(), band = new Pen();
  band.uniforms.uPeak.value = 0.15;
  const all = marks(l, pack, front);
  const item = new Map<string, number>();
  for (const m of all) if (!item.has(m.path)) item.set(m.path, Math.min(item.size, START - 1));
  const passes = new Map<string, number>();
  for (const t of l.verdict.trace) passes.set(t.path, (passes.get(t.path) ?? 0) + 1);
  const open = walk(l.doc.steps).filter(({ step }) => step.op === "repeat" && step.until).map(({ path }) => path + "/body/");
  const times = (path: string) => { const n = passes.get(path) ?? 1; return n > 1 ? `${open.some((p) => path.startsWith(p)) ? "до " : ""}${n}× ` : ""; };
  const R = pack.robot.radius_m;
  const kindOf = (m: Mark) => pack.capabilities[m.step.action]?.motion.kind ?? "none";
  const moves = (m: Mark) => kindOf(m) === "translate" || kindOf(m) === "goto";
  const confirm = pack.autonomy[l.mode].confirm;
  const bad = l.verdict.ok ? undefined : (all.find((m) => !m.ok) ?? all.find((m) => m.path === l.verdict.violations[0]?.path));
  let crossed: PlanDrawing["crossed"] = null;
  const alts: PlanDrawing["alts"] = [];

  const sheet = new Sheet(world);
  for (const o of obstacles) sheet.addBox(o);
  for (const e of l.entities) if (e.kind !== "zone") sheet.add([e.x, e.y], 0.07, 4);
  for (const m of all) if (m.to && moves(m)) for (const f of m.froms) sheet.addLine(f.p, m.to.p, 0.03, 1.5);
  // Every place something happens, so lettering of one step does not sit on the next one's.
  for (const m of all) if (m.to && moves(m)) sheet.add(m.to.p, BALLOON, 5);

  // ---- start: a centre mark, as on a drill plan
  const s0: P = [l.from.x, l.from.y];
  sheet.add(s0, R, 5); // the robot itself stands here
  pen.circle(s0, 0.03, THIN * 1.3, { item: START }).line([add(s0, [-0.06, 0]), add(s0, [0.06, 0])], THIN, { item: START }).line([add(s0, [0, -0.06]), add(s0, [0, 0.06])], THIN, { item: START });

  let depth = 0;
  const strip = (a: P, b: P, it: number, t0: number, t1: number, light: boolean) => {
    const u = unit(a, b), deg = (Math.atan2(u[1], u[0]) * 180) / Math.PI, d = dist(a, b) || 1;
    // Each strip lies a hair under the one before and writes depth, so crossings do not darken.
    band.fill([...arc(a, R, deg + 90, deg + 270), ...arc(b, R, deg - 90, deg + 90)], { item: it, tone: TONE.ink, alpha: light ? 0.035 : 0.06 }, 1,
      (p) => t0 + (t1 - t0) * Math.min(1, Math.max(0, ((p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1]) / d)), -0.00025 * depth++);
  };

  const dimension = (a: P, b: P, label: string, st: Style, opts: { side?: 1 | -1; tone?: number; min?: number } = {}) => {
    const u = unit(a, b), n = left(u), d = dist(a, b), deg = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
    const w = label.length * ADVANCE * EM;
    const inside = d > w + 0.03, roomy = d > 0.2;
    const places = [0.15, 0.22, 0.3, 0.38].flatMap((o) => (opts.side ? [opts.side] : [1, -1] as const).flatMap((s) => (inside ? [0] : [0, 1, -1]).map((shift) => ({ o: o * s, shift }))));
    const at = ({ o, shift }: { o: number; shift: number }) => add(add(lerp(a, b, 0.5), n, o), u, shift * (d / 2 + w / 2 + 0.07));
    const pick = best(places, (c) => {
      const mid = at(c), up = add(mid, n, Math.sign(c.o) * 0.04);
      return Math.abs(c.o) * 2.2 + Math.abs(c.shift) * 0.1 + sheet.costLine(add(up, u, -w / 2), add(up, u, w / 2), 0.045) * 1.4 + sheet.costLine(add(a, n, c.o), add(b, n, c.o), 0.012);
    });
    const { o } = pick, s = Math.sign(o), A = add(a, n, o), B = add(b, n, o), mid = at(pick);
    const tone = opts.tone ?? TONE.ink, t0 = st.t0 ?? 0;
    const thin = { ...st, tone, t1: undefined };
    for (const [from, to] of [[a, A], [b, B]] as const) pen.line([add(from, n, s * 0.03), add(to, n, s * 0.022)], THIN, { ...thin, t0, t1: t0 + 70 });
    const line = { ...thin, t0: t0 + 60, t1: t0 + 150 };
    if (roomy) {
      pen.line([lerp(A, B, 0.5), A], THIN, line).line([lerp(A, B, 0.5), B], THIN, line);
      pen.arrow(A, [-u[0], -u[1]], 0.045, { ...thin, t0: t0 + 150 }).arrow(B, u, 0.045, { ...thin, t0: t0 + 150 });
    } else {
      // Too short for arrows between the extension lines: they point in from outside.
      pen.line([add(A, u, -0.09), add(B, u, 0.09)], THIN, line).arrow(A, u, 0.04, { ...thin, t0: t0 + 150 }).arrow(B, [-u[0], -u[1]], 0.04, { ...thin, t0: t0 + 150 });
    }
    if (pick.shift) pen.line([pick.shift > 0 ? B : A, add(mid, u, (pick.shift * w) / 2)], THIN, line);
    pen.text(label, mid, EM, deg, { ...st, tone, t0: t0 + 170, dy: EM * 0.56 });
    sheet.addLine(A, B, 0.015, 1.2);
    for (const side of [1, -1]) sheet.addLine(add(add(mid, n, side * 0.04), u, -w / 2), add(add(mid, n, side * 0.04), u, w / 2), 0.035, side === s ? 5 : 2);
  };

  /** A numbered balloon, as on an assembly drawing, with what the step does beside it. */
  const balloon = (m: Mark, at: P, t0: number, light: number, note = "") => {
    const it = item.get(m.path)!;
    const locked = confirm === "*" || confirm.includes(m.step.action);
    pen.fill(arc(at, BALLOON, 0, 345), { item: it, tone: TONE.disc, t0, light }, 1);
    pen.circle(at, BALLOON, THIN * 1.5, { item: it, tone: TONE.turnsRed, t0, light }, 2);
    pen.text(String(m.n), at, m.n > 9 ? 0.1 : 0.122, null, { item: it, tone: TONE.number, t0, light });
    const beside = (locked ? LOCK : "") + note;
    if (beside) {
      pen.text(beside, at, 0.118, null, { item: it, t0: t0 + 60, light, dx: BALLOON + 0.018, align: "left" });
      sheet.addLine(at, add(at, [BALLOON + beside.length * 0.052, 0]), 0.035, 4);
    }
    sheet.add(at, BALLOON + 0.02, 6);
  };
  const around = (c: P, radii: number[], avoid: number[] = []): P[] =>
    radii.flatMap((r) => Array.from({ length: 16 }, (_, i) => i * 22.5).filter((a) => avoid.every((v) => Math.abs(((a - v + 540) % 360) - 180) > 25)).map((a) => polar(c, r, a)));

  const measured = new Set<string>();
  let failed = false;
  for (const m of all) {
    const it = item.get(m.path)!, kind = kindOf(m), cap = pack.capabilities[m.step.action];
    const later = m.pass > 0, delay = Math.min(m.pass, 8) * 45;
    const base: Style = { item: it, light: later ? 0.75 : 0 };
    const from = m.froms[0];
    // Nothing after a rejected step could ever happen, so it is not on the floor.
    if (!from || failed) continue;

    if (moves(m) && m.to) {
      const to = m.to;
      m.froms.forEach((f, branch) => {
        const st = { ...base };
        if (m.froms.length > 1 && f.via) {
          st.item = Math.min(item.size + alts.length, START - 1);
          alts.push({ item: st.item, path: m.path, via: f.via });
        }
        const a = f.p, d = dist(a, to.p);
        if (d < 0.01) return;
        const u = unit(a, to.p);
        let b = to.p, turn: number | null = null;
        if (m === bad && branch === 0) {
          const v = l.verdict.violations.find((x) => x.path === m.path) ?? l.verdict.violations[0];
          const fence = pack.safety.geofence;
          const out = fence && crossing(a, to.p, fence, true);
          const zone = (pack.safety.no_go_zones ?? []).map((z) => ({ z, t: crossing(a, to.p, grow(z, R), false) })).filter((x) => x.t !== null).sort((x, y) => x.t! - y.t!)[0];
          if (v?.rule === "V16" && zone) { turn = zone.t; crossed = { zone: zone.z.id }; }
          else if (out !== null && fence) {
            turn = out;
            const over = { x_min: fence.x_min - to.p[0], x_max: to.p[0] - fence.x_max, y_min: fence.y_min - to.p[1], y_max: to.p[1] - fence.y_max };
            crossed = { fence: (Object.keys(over) as (keyof Rect)[]).reduce((p, q) => (over[q] > over[p] ? q : p)) };
          }
          // Far outside there is no floor left to draw on.
          const size = world.size_m, reach = crossing(a, to.p, { x_min: -0.45, y_min: -0.45, x_max: size.x + 0.45, y_max: size.y + 0.45 }, true);
          if (reach !== null) b = lerp(a, to.p, reach);
          if (turn !== null) turn = (turn * d) / (dist(a, b) || 1);
        }
        const t0 = delay, t1 = delay + (later ? 90 : 240);
        strip(a, b, st.item!, t0, t1, later);
        const stroke = (p: P, q: P, s: Style) => (kind === "goto" ? pen.dashed(p, q, STROKE, 0.07, 0.038, s) : pen.line([p, q], STROKE, s));
        const stop = add(b, u, turn === null && !later ? -BALLOON : 0);
        if (turn === null) stroke(a, stop, { ...st, t0, t1, tone: m === bad ? TONE.turnsRed : TONE.ink });
        else {
          const x = lerp(a, b, turn);
          stroke(a, x, { ...st, t0, t1: t0 + (t1 - t0) * turn });
          stroke(x, b, { ...st, t0: t0 + (t1 - t0) * turn, t1, tone: TONE.turnsRed });
          const arm = 0.065, v = { item: VERDICT, tone: TONE.stop };
          for (const k of [45, 135]) pen.line([polar(b, -arm, k), polar(b, arm, k)], STROKE * 1.35, { ...v, t0: 60, t1: 160 }, 2);
          const fence = pack.safety.geofence;
          if (crossed && "fence" in crossed && fence) {
            const side = crossed.fence, edge = side[0] === "x" ? ([fence[side], to.p[1]] as P) : ([to.p[0], fence[side]] as P);
            const by = outsideBy(fence, to.p[0], to.p[1]);
            const end = side[0] === "x" ? ([b[0], edge[1]] as P) : ([edge[0], b[1]] as P);
            dimension(edge, end, `${metres(by)} надвор`, { item: VERDICT, t0: 160 }, { tone: TONE.stop });
          }
        }
        if (!later && turn === null && !(kind === "goto" && d < 0.12)) pen.arrow(add(stop, u, -0.004), u, 0.06, { ...st, t0: t1, tone: m === bad ? TONE.turnsRed : TONE.ink });
        if (later) pen.line([add(b, left(u), -0.028), add(b, left(u), 0.028)], THIN * 1.4, { ...st, t0: t1 });
        const key = [a, to.p].map((p) => p.map((v) => v.toFixed(2)).join()).sort().join("|");
        if (!later && turn === null && !measured.has(key)) {
          measured.add(key);
          dimension(a, to.p, times(m.path) + (kind === "goto" ? "≈" : "") + metres(d), { ...st, t0: t1, light: st.item === it ? st.light : 2 });
        }
      });
      if (!later) {
        const a = m.froms[0]!.p, over = m === bad && crossed;
        // A rejected move never ends, so its number sits on the part that was still allowed.
        balloon(m, over ? lerp(a, to.p, Math.min(0.5, 0.5 * (crossing(a, to.p, pack.safety.geofence ?? { x_min: -9, x_max: 99, y_min: -9, y_max: 99 }, true) ?? 1))) : to.p, 230, base.light!);
      }
    } else if (kind === "rotate" && m.to) {
      const given = cap?.motion.kind === "rotate" ? m.step.args[cap.motion.by] : undefined;
      const turn = typeof given === "number" ? given : ((m.to.deg - from.deg + 540) % 360) - 180;
      if (later || Math.abs(turn) < 1) continue;
      const c = from.p, a0 = from.deg, a1 = a0 + turn, mid = a0 + turn / 2, s = Math.sign(turn);
      const r = best([0.16, 0.2, 0.24], (q) => q + arc(c, q, a0, a1).reduce((sum, p) => sum + sheet.cost(p, 0.02), 0) * 0.1);
      for (const deg of [a0, a1]) pen.dashed(polar(c, BALLOON + 0.015, deg), polar(c, r + 0.05, deg), THIN, 0.03, 0.012, { ...base, t0: 0, t1: 60 });
      // The arrowhead bends with the arc: its base sits where the stroke ends.
      const head = Math.min(Math.abs(turn) / 2, (0.05 / r) * 57.3), n = passes.get(m.path)!;
      pen.line(arc(c, r, a0, a1 - s * head * 0.6), THIN * 1.6, { ...base, t0: 40, t1: 220 });
      const tip = polar(c, r, a1);
      pen.arrow(tip, unit(polar(c, r, a1 - s * head), tip), 0.05, { ...base, t0: 220 });
      const label = `${times(m.path)}${String(Math.round(Math.abs(turn) * 10) / 10).replace(".", ",")}°`, w = label.length * ADVANCE * EM * 0.92;
      for (const p of arc(c, r, a0, a1)) sheet.add(p, 0.02, 1.2);
      const places = [r, r + 0.1, r + 0.16, r + 0.24].flatMap((q) => [0, 18, -18, 36, -36, 60, -60].map((off) => ({ off, p: polar(c, q, mid + off), q })));
      const at = best(places, ({ off, p, q }) => Math.abs(off) * 0.012 + (q - r) * 3 + sheet.cost(p, BALLOON) * (q === r ? 0.7 : 1) + sheet.costLine(add(p, [BALLOON, 0]), add(p, [BALLOON + w, 0]), 0.035) * 1.2);
      balloon(m, at.p, 180, base.light!, label);
    } else if (!later) {
      // Nothing moves over the floor: a balloon on a leader line, as a part is called out.
      const c = from.p, binding = pack.sim?.bindings[m.step.action];
      const jaws = binding === "attach" || binding === "detach";
      const spot = jaws ? polar(c, R + GRIP_AHEAD, from.deg) : c;
      if (jaws) {
        const open = binding === "detach", u = polar([0, 0], 1, from.deg), v = left(u), half = open ? 0.075 : 0.05;
        for (const s of [1, -1]) {
          const o = add(spot, v, s * half), lip = open ? 0.018 : -0.018;
          pen.line([add(add(o, u, -0.05), v, s * 0.018), add(o, u, -0.035), add(o, u, 0.03), add(add(o, u, 0.045), v, s * lip)], STROKE * 0.7, { ...base, t0: 0, t1: 120 });
        }
        if (open) {
          const q = 0.032, corner = (i: number, j: number) => add(add(spot, u, i * q), v, j * q);
          for (const [a, b] of [[corner(-1, -1), corner(1, -1)], [corner(1, -1), corner(1, 1)], [corner(1, 1), corner(-1, 1)], [corner(-1, 1), corner(-1, -1)]] as const) pen.dashed(a, b, THIN, 0.018, 0.01, { ...base, t0: 100, t1: 180 });
        }
        sheet.add(spot, 0.08, 4);
      }
      const gap = jaws ? 0.085 : BALLOON, note = binding === "say" ? SPEECH : binding === "wait" ? `${String(Object.values(m.step.args)[0] ?? "").replace(".", ",")} с` : "";
      const p = best(around(spot, jaws ? [0.17, 0.22, 0.28] : [0.2, 0.26, 0.33], [from.deg + 180, ...(jaws ? [from.deg] : [])]), (q) => dist(q, spot) * 2 + sheet.cost(q, BALLOON + 0.02) + (note ? sheet.cost(add(q, [0.12, 0]), 0.06) : 0) + sheet.costLine(lerp(spot, q, 0.6), q, 0.01) * 0.4);
      const w = unit(spot, p);
      pen.line([add(spot, w, gap), add(p, w, -BALLOON)], THIN, { ...base, t0: 80, t1: 160 });
      balloon(m, p, 160, base.light!, note);
      sheet.addLine(spot, p, 0.012, 1);
    }
    if (m === bad) failed = true;
  }

  // ---- the robot at the end, in plan view
  const end = all.filter((m) => m.to && m.ok).at(-1)?.to;
  if (end && l.verdict.ok) {
    const g: Style = { item: GHOST, tone: TONE.ink, alpha: 0.9 }, u = polar([0, 0], 1, end.deg), v = left(u);
    const local = (x: number, y: number) => add(add(end.p, u, x), v, y);
    const body = pack.sim?.body, hl = (body?.length_m ?? R) / 2, hw = (body?.width_m ?? R) / 2, k = 0.04;
    pen.circle(end.p, R, THIN * 1.6, { ...g, light: end.guess ? 0.6 : 0, t0: 0, t1: 380 });
    pen.line([local(hl - k, -hw), local(hl, -hw + k), local(hl, hw - k), local(hl - k, hw), local(-hl + k, hw), local(-hl, hw - k), local(-hl, -hw + k), local(-hl + k, -hw), local(hl - k, -hw)], THIN, { ...g, light: 0.5, t0: 120, t1: 420 }, 0, true);
    // Chain lines through the centre, and a notch that says which way it faces.
    for (const [a, b] of [[local(-R - 0.05, 0), local(R + 0.02, 0)], [local(0, -R - 0.05), local(0, R + 0.05)]] as const) pen.dashed(a, b, THIN * 0.8, 0.07, 0.02, { ...g, light: 0.5, t0: 260, t1: 420 });
    pen.fill([local(R + 0.055, 0), local(R + 0.008, 0.032), local(R + 0.008, -0.032)], { ...g, t0: 420 }, 0);
  }
  return { pen, band, item, alts, bad: bad ? item.get(bad.path)! : null, crossed, end: end ?? null };
}
