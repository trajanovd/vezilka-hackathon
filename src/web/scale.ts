// The viewport draws a model on a table: line widths, cameras and light are tuned for a robot about 0.44 m wide.
// A bigger robot in a bigger place is drawn at the size that brings it there, like any architect's model.
// Only this file knows about it. The simulator, the safety layer, the prompts and every label stay in true metres.
import { Group } from "three";
import type { Pack, Plan, Pose, Rect, Step } from "../core/types.ts";
import type { SimState } from "../sim/sim.ts";
import type { World } from "../sim/world.ts";
import type { EnvironmentLoader, Landing, Viewport, ViewportDeps } from "./contracts.ts";

/** True metres in one drawn unit. The classroom is 1. */
let unit = 1;
export const metres = (drawn: number): string => (drawn * unit).toFixed(2).replace(".", ",");
const scaleOf = (pack: Pack) => Math.max(1, pack.robot.radius_m / 0.22);

const at = <T extends { x: number; y: number }>(p: T, k: number): T => ({ ...p, x: p.x / k, y: p.y / k });
const rect = <T extends Rect>(r: T, k: number): T => ({ ...r, x_min: r.x_min / k, x_max: r.x_max / k, y_min: r.y_min / k, y_max: r.y_max / k });
const box = <T extends { x: number; y: number; w: number; d: number; h: number }>(o: T, k: number): T => ({ ...at(o, k), w: o.w / k, d: o.d / k, h: o.h / k });
const thing = <T extends { x: number; y: number; size_m?: number; radius_m?: number }>(e: T, k: number): T => ({
  ...at(e, k), ...(e.size_m === undefined ? {} : { size_m: e.size_m / k }), ...(e.radius_m === undefined ? {} : { radius_m: e.radius_m / k }),
});
const isLength = (sensor: string) => sensor.endsWith("_m");

function drawnWorld(w: World, k: number): World {
  return { ...w, size_m: { x: w.size_m.x / k, y: w.size_m.y / k }, start: at(w.start, k), obstacles: w.obstacles.map((o) => box(o, k)), entities: w.entities.map((e) => thing(e, k)) };
}
function drawnPack(p: Pack, k: number): Pack {
  const b = p.sim?.body;
  return {
    ...p,
    robot: { ...p.robot, radius_m: p.robot.radius_m / k },
    sensors: Object.fromEntries(Object.entries(p.sensors).map(([id, s]) => [id, s.type === "number" && isLength(id) ? { ...s, min: s.min / k, max: s.max / k } : s])),
    camera: p.camera && { ...p.camera, ...(p.camera.height_m ? { height_m: p.camera.height_m / k } : {}) },
    safety: {
      ...p.safety,
      geofence: p.safety.geofence && rect(p.safety.geofence, k),
      ...(p.safety.no_go_zones ? { no_go_zones: p.safety.no_go_zones.map((z) => rect(z, k)) } : {}),
      stop_when: p.safety.stop_when.map((r) => (isLength(r.when.sensor) ? { ...r, when: { ...r.when, value: (r.when.value as number) / k } } : r)),
    },
    ...(p.sim && b ? { sim: { ...p.sim, body: { ...b, length_m: b.length_m / k, width_m: b.width_m / k, height_m: b.height_m / k } } } : {}),
  };
}
const drawnState = (s: SimState, k: number): SimState => ({ ...s, pose: at(s.pose, k), entities: s.entities.map((e) => thing(e, k)), obstacles: s.obstacles.map((o) => box(o, k)) });

function drawnSteps(steps: readonly Step[], pack: Pack, k: number): Step[] {
  return steps.map((s): Step => {
    if (s.op === "if") return { ...s, then: drawnSteps(s.then, pack, k), else: drawnSteps(s.else, pack, k) };
    if (s.op === "repeat") return { ...s, body: drawnSteps(s.body, pack, k) };
    const m = pack.capabilities[s.action]?.motion;
    return m?.kind === "translate" ? { ...s, args: { ...s.args, [m.by]: Number(s.args[m.by]) / k } } : s;
  });
}
export const drawnLanding = (l: Landing, pack: Pack, k: number): Landing => ({
  ...l, doc: { ...l.doc, steps: drawnSteps(l.doc.steps, pack, k) } as Plan,
  verdict: { ...l.verdict, trace: l.verdict.trace.map((t) => ({ ...t, pose: typeof t.pose === "string" ? t.pose : at(t.pose, k) })) }, from: at(l.from, k), entities: l.entities.map((e) => thing(e, k)),
});

/** An environment is written in true metres and wrapped here; only its lights must know the unit (ctx.unit). */
const drawnEnvironment = (load: EnvironmentLoader, world: World, pack: Pack, k: number): EnvironmentLoader => async (ctx) => {
  const env = await load({ ...ctx, world, pack, unit: k });
  const shrink = (o: Group) => (o.scale.setScalar(1 / k), o);
  return {
    ...env,
    group: shrink(new Group().add(env.group)),
    skin: (o) => { const real = world.obstacles.find((x) => x.id === o.id), s = real && env.skin(real); return s ? new Group().add(shrink(new Group().add(s))) : null; },
    ...(env.entity ? { entity: (e) => { const real = world.entities.find((x) => x.id === e.id), s = real && env.entity!(real); return s ? new Group().add(shrink(new Group().add(s))) : null; } } : {}),
    ...(env.height === undefined ? {} : { height: env.height / k }),
    ...(env.chase ? { chase: { ...env.chase, h: env.chase.h / k, z: env.chase.z / k } } : {}),
    home: { position: env.home.position.map((v) => v / k) as [number, number, number], target: env.home.target.map((v) => v / k) as [number, number, number] },
  };
};

/** Wraps makeViewport so that everything outside keeps talking in true metres. */
export function inMetres(make: (deps: ViewportDeps) => Viewport): (deps: ViewportDeps) => Viewport {
  return (deps) => {
    let world: World | null = null, pack: Pack | null = null;
    const vp = make({
      ...deps,
      move: (id, to) => deps.move(id, at(to, 1 / unit)),
      cursor: (c) => deps.cursor(c && at(c, 1 / unit)),
      distance: () => { const d = deps.distance(); return d === null ? null : d / unit; },
      loadEnvironment: (id) => (unit === 1 ? deps.loadEnvironment(id) : drawnEnvironment(deps.loadEnvironment(id), world!, pack!, unit)),
    });
    const { load, bind } = vp;
    vp.load = (w, p) => {
      [world, pack, unit] = [w, p, scaleOf(p)];
      return unit === 1 ? load(w, p) : load(drawnWorld(w, unit), drawnPack(p, unit));
    };
    vp.bind = (state) => bind(() => (unit === 1 ? state() : drawnState(state(), unit)));
    // load() makes a new floor each time, so its methods are wrapped when they are asked for.
    return new Proxy(vp, {
      get(t, key) {
        const v = Reflect.get(t, key) as unknown;
        if (key !== "floor" || unit === 1) return v;
        const floor = v as Viewport["floor"];
        return { ...floor, land: (l: Landing) => floor.land(drawnLanding(l, pack!, unit)), stopMarker: (p: Pose, m: string, r: string) => floor.stopMarker(at(p, unit), m, r) };
      },
    });
  };
}
