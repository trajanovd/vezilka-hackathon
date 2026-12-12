// Everything drawn on the floor: the plan as a dimensioned sketch, and the limits from the pack.
// SANDBOX.md 7.3 and 8. It reads the verdict, the pack and the simulator; it decides nothing.
import { BufferGeometry, Color, Float32BufferAttribute, Group, Mesh, ShaderMaterial } from "three";
import { evalCond } from "../core/cond.ts";
import { grow } from "../core/geometry.ts";
import type { Cond, Pack, Pose, Rect } from "../core/types.ts";
import type { SimState } from "../sim/sim.ts";
import type { World } from "../sim/world.ts";
import type { FloorDrawing, Landing } from "./contracts.ts";
import { walk } from "./landing.ts";
import { ITEMS, Pen, TONE, add, discard, dist, polar, type P, type Style } from "./floor-ink.ts";
import { GHOST, START, VERDICT, drawPlan, type PlanDrawing } from "./floor-plan.ts";
import { metres } from "./scale.ts";

const SIDES = ["y_min", "x_max", "y_max", "x_min"] as const;
/** Safety items: the four fence sides, the rest of the fence, then one per no-go zone. */
const FENCE = 4, ZONE = 5;
const corners = (r: Rect): P[] => [[r.x_min, r.y_min], [r.x_max, r.y_min], [r.x_max, r.y_max], [r.x_min, r.y_max]];
const inside = (r: Rect, w: World): Rect => ({ x_min: Math.max(0, r.x_min), y_min: Math.max(0, r.y_min), x_max: Math.min(w.size_m.x, r.x_max), y_max: Math.min(w.size_m.y, r.y_max) });

/** 45 degree hatching of a rectangle, leaving out another one. */
function hatch(pen: Pen, r: Rect, gap: number, hw: number, s: Style, hole?: Rect): void {
  const cut = (q: Rect, c: number): [number, number] => [Math.max(q.x_min, c - q.y_max), Math.min(q.x_max, c - q.y_min)];
  const at = (x: number, c: number): P => [x, c - x];
  for (let c = r.x_min + r.y_min + gap / 2; c < r.x_max + r.y_max; c += gap) {
    const [a, b] = cut(r, c), [h0, h1] = hole ? cut(hole, c) : [b, b];
    for (const [from, to] of h1 > h0 ? [[a, h0], [h1, b]] : [[a, b]]) if (to! - from! > 0.004) pen.line([at(from!, c), at(to!, c)], hw, s);
  }
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function createFloor(invalidate: () => void): FloorDrawing {
  const group = new Group(), safety = new Group(), sketch = new Group(), ray = new Group(), trail = new Group();
  // Enough above the floor to clear the grid and painted zones, too little to see from the side.
  safety.position.z = 0.0035;
  sketch.position.z = trail.position.z = 0.005;
  safety.add(ray);
  group.add(safety, sketch, trail);

  let pack: Pack | null = null, world: World | null = null, state: SimState | null = null, reading: number | null = null;
  let last = 0;

  // ---------------------------------------------------------------- values that ease towards a target
  /** What each item should become: highlight, quiet, violated. */
  type Target = { y: number; z: number; w: number };
  const rest = (): Target[] => Array.from({ length: ITEMS }, () => ({ y: 0, z: 0, w: 0 }));
  const ease = (pen: Pen, targets: Target[], k: number): boolean => {
    let moving = false;
    targets.forEach((t, i) => {
      const v = pen.items[i]!;
      for (const c of ["y", "z", "w"] as const) {
        if (v[c] === t[c]) continue;
        v[c] += (t[c] - v[c]) * k;
        if (Math.abs(t[c] - v[c]) < 0.01) v[c] = t[c]; else moving = true;
      }
    });
    return moving;
  };

  // ---------------------------------------------------------------- safety
  let limits = new Pen(), limitsT = rest(), limitsG: Group | null = null, walls: Mesh<BufferGeometry, ShaderMaterial> | null = null;
  let beam = new Pen(), beamT = rest(), bars: { id: string; at: number; item: number }[] = [], number: Group | null = null, shown = "", numberPen = new Pen();
  let focused: string | null = null;

  function setPack(p: Pack, w: World): void {
    clear();
    pack = p; world = w; state = null; focused = null;
    discard(limitsG);
    for (const c of [...ray.children]) discard(c as Group);
    walls?.removeFromParent(); walls?.geometry.dispose(); walls?.material.dispose(); walls = null;
    number = null; shown = "";
    limits = new Pen(); limitsT = rest();
    limits.uniforms.uNow.value = 1e7; limits.uniforms.uBlue.value = 0; limits.uniforms.uBold.value = 0.9;
    const R = p.robot.radius_m, f = p.safety.geofence, zones = p.safety.no_go_zones ?? [], room: Rect = { x_min: 0, y_min: 0, x_max: w.size_m.x, y_max: w.size_m.y };

    if (f) {
      hatch(limits, room, 0.055, 0.0011, { item: FENCE, alpha: 0.16 }, f);
      const c = corners(f);
      SIDES.forEach((_, i) => limits.line([c[i]!, c[(i + 1) % 4]!], 0.0032, { item: i, tone: TONE.turnsRed, alpha: 0.62 }));
      const o = corners(grow(f, R));
      o.forEach((a, i) => limits.dashed(a, o[(i + 1) % 4]!, 0.0015, 0.05, 0.035, { item: FENCE, alpha: 0.3 }));
      // Overall size, in the margin where nothing else is ever drawn.
      const s = { item: FENCE, alpha: 0.6 }, m = 0.105;
      const size = (a: P, b: P, value: number, deg: number) => {
        const u = polar([0, 0], 1, deg), mid: P = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], half = 0.17;
        limits.line([a, add(mid, u, -half)], 0.0013, s).line([add(mid, u, half), b], 0.0013, s).arrow(a, [-u[0], -u[1]], 0.05, s).arrow(b, u, 0.05, s).text(metres(value), mid, 0.08, deg, s);
      };
      if (f.y_min > 0.2) size([f.x_min, f.y_min - m], [f.x_max, f.y_min - m], f.x_max - f.x_min, 0);
      if (f.x_min > 0.2) size([f.x_min - m, f.y_min], [f.x_min - m, f.y_max], f.y_max - f.y_min, 90);
    }

    const wall = { p: [] as number[], h: [] as number[], z: [] as number[] };
    zones.slice(0, ITEMS - ZONE).forEach((z, i) => {
      if (w.obstacles.some((o) => o.id === z.id)) return; // a zone that is a solid thing: the thing itself shows it
      const item = ZONE + i, r = inside(z, w), c = corners(r);
      hatch(limits, r, 0.07, 0.0042, { item, tone: TONE.stop, alpha: 0.3 });
      const g = inside(grow(z, R), w), q = corners(g);
      c.forEach((a, k) => {
        const b = c[(k + 1) % 4]!, on = (u: P, v: P, e: Rect) => (u[0] === v[0] && (u[0] === e.x_min || u[0] === e.x_max)) || (u[1] === v[1] && (u[1] === e.y_min || u[1] === e.y_max));
        limits.line([a, b], 0.0035, { item, tone: TONE.stop, alpha: 0.7 });
        if (!on(q[k]!, q[(k + 1) % 4]!, room)) limits.dashed(q[k]!, q[(k + 1) % 4]!, 0.002, 0.05, 0.035, { item, tone: TONE.stop, alpha: 0.42 });
        if (on(a, b, room)) return; // the room's own wall is there
        wall.p.push(a[0], a[1], 0, b[0], b[1], 0, b[0], b[1], 1, a[0], a[1], 0, b[0], b[1], 1, a[0], a[1], 1);
        wall.h.push(0, 0, 1, 0, 1, 1);
        wall.z.push(item, item, item, item, item, item);
      });
      // Along the side that faces the middle of the room, where a robot would come from.
      const mid: P = [(r.x_min + r.x_max) / 2, (r.y_min + r.y_max) / 2], to: P = [w.size_m.x / 2 - mid[0], w.size_m.y / 2 - mid[1]];
      const label = `${z.title_mk} · забрането`;
      const across = Math.abs(to[0]) / (r.x_max - r.x_min) > Math.abs(to[1]) / (r.y_max - r.y_min);
      const at: P = across ? [to[0] > 0 ? r.x_max + 0.07 : r.x_min - 0.07, mid[1]] : [mid[0], to[1] > 0 ? r.y_max + 0.07 : r.y_min - 0.07];
      limits.text(label, at, 0.07, across ? 90 : 0, { item, tone: TONE.stop, alpha: 0.85 });
    });
    limitsG = limits.build(10, invalidate);
    safety.add(limitsG);
    if (wall.p.length) {
      const g = new BufferGeometry();
      for (const [name, data, n] of [["position", wall.p, 3], ["h", wall.h, 1], ["item", wall.z, 1]] as const) g.setAttribute(name, new Float32BufferAttribute(data, n));
      walls = new Mesh(g, new ShaderMaterial({
        transparent: true, depthWrite: false, side: 2, toneMapped: false,
        uniforms: { uItem: limits.uniforms.uItem, uColor: { value: new Color("#d02b2b") } },
        vertexShader: `uniform vec4 uItem[${ITEMS}]; attribute float h, item; varying float vH, vHl;
          void main() { vec4 it = uItem[int(item + 0.5)]; vHl = max(it.y, it.w); vH = h; gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy, position.z * mix(0.09, 0.2, vHl), 1.0); }`,
        fragmentShader: `uniform vec3 uColor; varying float vH, vHl;
          void main() { float top = smoothstep(1.0 - 1.5 * fwidth(vH), 1.0, vH); gl_FragColor = vec4(uColor, mix(0.16, 0.34, vHl) * (1.0 - vH) + 0.02 + top * mix(0.3, 0.8, vHl));
          #include <colorspace_fragment>
          }`,
      }));
      walls.renderOrder = 50;
      safety.add(walls);
    }

    // The beam is drawn once at full length; its clock is the distance, so a reading reveals that much of it.
    beam = new Pen(); beamT = rest(); numberPen = new Pen();
    beam.items[0]!.x = 0;
    beam.uniforms.uBlue.value = numberPen.uniforms.uBlue.value = 0;
    numberPen.uniforms.uNow.value = 1e7;
    const spec = p.sensors["distance_front_m"], max = Math.min(spec?.type === "number" ? spec.max : 4, Math.hypot(w.size_m.x, w.size_m.y));
    bars = p.safety.stop_when.filter((r) => r.when.sensor === "distance_front_m" && typeof r.when.value === "number").map((r, i) => ({ id: r.id, at: r.when.value as number, item: 1 + i }));
    ray.visible = spec !== undefined;
    beam.dashed([R, 0], [R + max, 0], 0.0018, 0.022, 0.02, { t0: 0, t1: max * 1000, alpha: 0.5 });
    // The sensor covers the whole width of the robot, so its edges are drawn too.
    for (const y of [-R, R]) beam.dashed([R, y], [R + max, y], 0.0014, 0.022, 0.04, { t0: 0, t1: max * 1000, alpha: 0.28 });
    for (const b of bars) {
      const x = R + b.at, s = { item: b.item, tone: TONE.turnsRed, alpha: 0.7 };
      beam.line([[x - 0.02, -R], [x, -R], [x, R], [x - 0.02, R]], 0.004, s);
    }
    ray.add(beam.build(13, invalidate));
    applyFocus();
  }

  function applyFocus(): void {
    if (!pack) return;
    for (let i = 0; i <= FENCE; i++) limitsT[i]!.y = focused !== "fence" ? 0 : i < FENCE ? 1 : 0.4;
    (pack.safety.no_go_zones ?? []).forEach((z, i) => { const t = limitsT[ZONE + i]; if (t) t.y = focused === `zone:${z.id}` ? 1 : 0; });
    for (const b of bars) beamT[b.item]!.y = focused === `stop:${b.id}` ? 1 : 0;
    invalidate();
  }

  // ---------------------------------------------------------------- the sketch
  let plan: PlanDrawing | null = null, planT = rest(), started = 0, landed = 0, rejected = false;
  let active: string | null = null, lit: number[] = [], fading = false;
  let ifs: { path: string; cond: Cond }[] = [];
  const parts: Group[] = [];

  function land(l: Landing): void {
    if (!pack || !world) return;
    clear();
    plan = drawPlan(l, pack, world, state?.obstacles ?? world.obstacles, reading);
    ifs = walk(l.doc.steps).flatMap(({ path, step }) => (step.op === "if" ? [{ path, cond: step.cond }] : []));
    planT = rest();
    started = l.started_at;
    rejected = !l.verdict.ok;
    landed = l.duration_ms + 700;
    const when = new Map(l.steps.map((s) => [s.path, s.at_ms]));
    const put = (item: number, at: number) => { plan!.pen.items[item]!.x = plan!.band.items[item]!.x = l.instant ? -1e6 : at; };
    for (const [path, item] of plan.item) put(item, when.get(path) ?? 0);
    for (const { path, item } of plan.alts) put(item, when.get(path) ?? 0);
    put(START, 0);
    put(GHOST, l.duration_ms);
    put(VERDICT, l.duration_ms);
    // A guess from the sensors as they are now, so the likely arm is in ink. The run corrects it.
    const sensors = { distance_front_m: reading, holding: state ? state.held !== null : null, battery_pct: state?.battery_pct ?? null, bumper: state?.bumper ?? null };
    for (const { path, cond } of ifs) { const yes = evalCond(cond, sensors); if (yes !== null) pencil(path, yes ? "else" : "then"); }
    parts.push(plan.band.build(18, invalidate, { halo: false, flat: true }), plan.pen.build(20, invalidate));
    parts[0]!.position.z = -0.002; // the band writes depth; the ink must stay clear of it
    sketch.add(...parts);
    invalidate();
  }
  /** Draws one arm of an "if" as pencil, and the other as ink. */
  function pencil(path: string, arm: "then" | "else"): void {
    const paths = [...(plan?.item ?? []), ...(plan?.alts ?? []).map((a) => [a.via + "/", a.item] as const)];
    for (const [p, item] of paths) if (p.startsWith(path + "/")) planT[item]!.z = p.startsWith(`${path}/${arm}/`) ? 1 : 0;
  }
  const itemsOf = (path: string): number[] => {
    const main = plan?.item.get(path), alt = (plan?.alts ?? []).filter((a) => a.path === path && planT[a.item]!.z === 0);
    return [...(main === undefined ? [] : [main]), ...alt.map((a) => a.item)];
  };
  function run(path: string | null): void {
    if (active !== path) for (const i of lit.splice(0)) Object.assign(planT[i]!, { y: 0, z: 1 });
    if (path !== null && active !== path) {
      tracing = true;
      for (const { path: p } of ifs) {
        if (path.startsWith(p + "/then/")) pencil(p, "else");
        if (path.startsWith(p + "/else/")) pencil(p, "then");
      }
      lit = itemsOf(path);
      for (const i of lit) Object.assign(planT[i]!, { y: 1, z: 0 });
      planT[GHOST]!.z = 0.6;
    }
    active = path;
    invalidate();
  }
  function settle(): void {
    run(null);
    tracing = false;
    fading = true;
    invalidate();
  }
  function dropPlan(): void {
    for (const p of parts.splice(0)) discard(p);
    plan = null; active = null; lit = []; fading = false; rejected = false;
    for (const t of limitsT) t.w = 0;
  }
  function clear(): void {
    dropPlan();
    tracing = false; path.length = 0;
    discard(trace); trace = null;
    discard(stop); discard(pulse); stop = pulse = null;
    invalidate();
  }

  // ---------------------------------------------------------------- where the robot really went
  const path: P[] = [];
  let tracing = false, trace: Group | null = null;
  function trackTrace(pose: Pose): void {
    const p: P = [pose.x, pose.y], prev = path.at(-1);
    if (prev && dist(prev, p) < 0.012) return;
    // Straight runs need no points in between.
    const before = path.at(-2);
    if (before && prev && Math.abs((prev[0] - before[0]) * (p[1] - prev[1]) - (prev[1] - before[1]) * (p[0] - prev[0])) < 1e-7) path.pop();
    path.push(p);
    if (path.length < 2) return;
    discard(trace);
    // ponytail: rebuilt every 12 mm of driving; a growing buffer if runs get much longer than 8 m.
    const pen = new Pen();
    pen.uniforms.uNow.value = 1e7;
    trace = pen.line(path, 0.0034, { tone: TONE.select }).build(23, invalidate);
    trail.add(trace);
  }

  // ---------------------------------------------------------------- where it was stopped
  let stop: Group | null = null, pulse: Group | null = null, stopPen = new Pen(), pulsePen = new Pen(), stoppedAt = 0;
  function stopMarker(at: Pose, message: string, rule: string): void {
    discard(stop); discard(pulse);
    const R = (pack?.robot.radius_m ?? 0.2) + 0.035, c: P = [at.x, at.y], s: Style = { tone: TONE.stop };
    stopPen = new Pen(); pulsePen = new Pen();
    // Eight sides, as on the road sign.
    const eight = (r: number): P[] => Array.from({ length: 9 }, (_, i) => polar([0, 0], r, 22.5 + i * 45));
    stopPen.line(eight(R).map((p) => add(c, p)), 0.0075, { ...s, t1: 220 }, 0, true);
    const words = message.replace(/^Застанав:\s*/, "").split(" "), lines = [""];
    for (const word of words) { if ((lines.at(-1) + word).length > 26) lines.push(""); lines[lines.length - 1] += word + " "; }
    stopPen.text(`СТОП · ${rule}`, c, 0.12, null, { ...s, t0: 160, dy: -R - 0.11 });
    lines.forEach((line, i) => stopPen.text(line.trim(), c, 0.085, null, { ...s, t0: 260, dy: -R - 0.23 - i * 0.105 }));
    pulsePen.line(eight(R), 0.006, s, 0, true);
    stop = stopPen.build(32, invalidate);
    pulse = pulsePen.build(30, invalidate, { halo: false });
    pulse.position.set(at.x, at.y, 0);
    trail.add(stop, pulse);
    stoppedAt = performance.now();
    // The plan is over. It steps back so the reason can be read.
    run(null);
    for (const t of planT) Object.assign(t, { y: 0, z: 1 });
    invalidate();
  }

  // ---------------------------------------------------------------- every frame
  function update(s: SimState, distance: number | null, now: number): boolean {
    state = s; reading = distance;
    const k = reduced() ? 1 : 1 - Math.exp(-Math.min(60, now - last) / 85);
    last = now;
    let moving = false;

    if (plan) {
      const t = now - started;
      plan.pen.uniforms.uNow.value = plan.band.uniforms.uNow.value = t;
      if (rejected && t > (plan.pen.items[VERDICT]?.x ?? 0)) {
        if (plan.bad !== null) planT[plan.bad]!.w = 1;
        if (plan.crossed && "fence" in plan.crossed) limitsT[SIDES.indexOf(plan.crossed.fence)]!.w = 1;
        else if (plan.crossed) { const id = plan.crossed.zone, i = (pack?.safety.no_go_zones ?? []).findIndex((z) => z.id === id); if (i >= 0) limitsT[ZONE + i]!.w = 1; }
      }
      moving = ease(plan.pen, planT, k) || t < landed;
      plan.pen.items.forEach((v, i) => plan!.band.items[i]!.set(v.x, v.y, v.z, 0));
      if (fading) {
        const f = plan.pen.uniforms.uFade;
        f.value += -f.value * k * 0.5;
        plan.band.uniforms.uFade.value = f.value;
        moving = true;
        if (f.value < 0.02) dropPlan();
      }
    }
    if (tracing) trackTrace(s.pose);

    const size = pack?.robot.radius_m ?? 0.2;
    ray.position.set(s.pose.x, s.pose.y, 0);
    ray.rotation.z = (s.pose.heading_deg * Math.PI) / 180;
    beam.uniforms.uNow.value = distance === null ? -1 : distance * 1000;
    for (const b of bars) { beam.items[b.item]!.x = -1e6; beamT[b.item]!.w = distance !== null && distance < b.at * 1.25 ? 1 : 0; }
    const text = distance === null ? "" : metres(distance);
    if (text !== shown) {
      shown = text;
      discard(number);
      numberPen = new Pen();
      numberPen.uniforms.uBlue.value = 0; numberPen.uniforms.uNow.value = 1e7;
      number = text ? numberPen.text(text, [0, 0], 0.06, 90, { alpha: 0.75 }).line([[0, -0.045], [0, 0.045]], 0.0022, { alpha: 0.7 }).build(14, invalidate) : null;
      if (number) ray.add(number);
    }
    if (number) { number.position.x = size + (distance ?? 0); for (const c of number.children) if (c.renderOrder === 21) c.position.x = -0.06; }
    moving = ease(beam, beamT, k) || ease(limits, limitsT, k) || moving;

    if (stop) {
      const t = now - stoppedAt;
      stopPen.uniforms.uNow.value = reduced() ? 1e7 : t;
      const p = Math.min(1, t / 900);
      pulsePen.uniforms.uNow.value = 1e7;
      pulsePen.uniforms.uFade.value = reduced() ? 0 : (1 - p) ** 2 * 0.8;
      pulse!.scale.setScalar(1 + 0.75 * (1 - (1 - p) ** 3));
      moving ||= t < 1000;
    }
    return moving;
  }

  return {
    group, setPack, land, run, settle, stopMarker, clear, update,
    focus(id) { focused = id; applyFocus(); },
    show(layer, on) { if (layer === "safety") safety.visible = on; else sketch.visible = on; invalidate(); },
  };
}
