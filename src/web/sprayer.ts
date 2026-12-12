// The orchard sprayer as it looks: a Clearpath Warthog carrier (STL meshes from its URDF) with our own
// 100 L tank, air-blast fan, nozzle arcs and trap camera. Built in true metres inside a group and scaled
// to the viewport's drawing scale, because state.pose arrives already shrunk.
import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, ConeGeometry,
  CylinderGeometry, Euler, Group, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  Points, PointsMaterial, TorusGeometry, TubeGeometry, CatmullRomCurve3, Vector2, Vector3,
} from "three";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Pack } from "../core/types.ts";
import type { SimState } from "../sim/sim.ts";
import type { WorldEntity } from "../sim/world.ts";
import type { RobotModel } from "./contracts.ts";

// Warthog geometry, from warthog.urdf.xacro. The ground is 0.3 m (one wheel radius) under the wheel centres.
const WHEEL_R = 0.3;
const AXLE_X = 0.457367, AXLE_Y = 0.56821, AXLE_Z = -0.012977;
const BASE_Z = WHEEL_R - 0.025 - AXLE_Z; // base_link, so the wheels stand on z = 0
const MESHES = "/robot-model/warthog/";

const WHITE = "#FBFCFB", LEAF = "#1E3A2B", DARK = "#23282a", STEEL = "#8c959b", RED = "#C8323A", BLUE = "#1493A6";
const TANK_Z = 0.47, TANK_H = 0.42, TANK_R = 0.27; // ~100 L of polyethylene, standing on the deck
const CAM_Z = 1.25;
const NOZZLE_N = 5;
const MIST_N = 320, MIST_LIFE = 0.9;

const M = (x: number, y: number, z: number, e: [number, number, number] = [0, 0, 0]): Matrix4 =>
  new Matrix4().makeRotationFromEuler(new Euler(...e)).setPosition(x, y, z);

/** Ready for mergeGeometries: STL is non-indexed without uv, three's primitives are the opposite. */
function prep(g: BufferGeometry, color: string, m?: Matrix4): BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  out.deleteAttribute("uv");
  if (m) out.applyMatrix4(m);
  const c = new Color(color), n = out.attributes.position!.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  out.setAttribute("color", new BufferAttribute(a, 3));
  if (out !== g) g.dispose();
  return out;
}
const merge = (parts: BufferGeometry[]): BufferGeometry => mergeGeometries(parts, false)!;

/** Where the nozzles sit on one side, bottom to top: out along +y and leaning out as it rises. */
const nozzleAt = (i: number): Vector3 => {
  const t = i / (NOZZLE_N - 1);
  return new Vector3(-0.42, 0.60 + t * 0.30, 0.52 + t * 1.08);
};

function mistSprite(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, "rgba(255,255,255,0.95)");
  g.addColorStop(0.45, "rgba(214,236,238,0.45)");
  g.addColorStop(1, "rgba(214,236,238,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return new CanvasTexture(c);
}

export function createSprayer(pack: Pack, invalidate: () => void): RobotModel {
  const scale = pack.robot.radius_m / 0.8; // the pack arrives shrunk; the model is drawn in true metres
  const object = new Group();
  const model = new Group();
  model.scale.setScalar(scale);
  object.add(model);
  const base = new Group(); // base_link: everything of the carrier hangs here
  base.position.z = BASE_Z;
  model.add(base);

  const paint = new MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.08 });
  const add = (g: BufferGeometry, parent = base, mat: MeshStandardMaterial = paint): Mesh => {
    const m = new Mesh(g, mat);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  // ---- the kit we built: tank, fan, nozzle arcs, mast. One merged mesh, plus what moves.
  const kit: BufferGeometry[] = [];
  const profile = ([[0, 0], [0.19, 0], [0.25, 0.05], [TANK_R, 0.11], [TANK_R, 0.31], [0.25, 0.37], [0.18, TANK_H], [0.07, TANK_H]] as [number, number][])
    .map(([r, z]) => new Vector2(r, z));
  const tankShell = add(
    prep(new LatheGeometry(profile, 36).rotateX(Math.PI / 2).translate(0.05, 0, TANK_Z), WHITE),
    base,
    new MeshStandardMaterial({ color: WHITE, roughness: 0.22, transparent: true, opacity: 0.42, vertexColors: true }),
  );
  tankShell.castShadow = false; // a translucent shell casting a solid shadow reads as a drum
  const liquid = add(prep(new CylinderGeometry(0.245, 0.235, 1, 28).rotateX(Math.PI / 2).translate(0, 0, 0.5), BLUE), base,
    new MeshStandardMaterial({ color: BLUE, roughness: 0.15, transparent: true, opacity: 0.85, vertexColors: true }));
  liquid.position.set(0.05, 0, TANK_Z + 0.02);
  liquid.castShadow = false;
  kit.push(prep(new CylinderGeometry(0.075, 0.075, 0.055, 18), LEAF, M(0.05, 0, TANK_Z + TANK_H + 0.02, [Math.PI / 2, 0, 0])));
  for (const z of [0.12, 0.3]) kit.push(prep(new TorusGeometry(TANK_R + 0.005, 0.014, 6, 30), STEEL, M(0.05, 0, TANK_Z + z, [Math.PI / 2, 0, 0])));

  // Air-blast fan: a round shroud with a grille, behind the tank, blowing out through the deflector above.
  const FAN = new Vector3(-0.46, 0, 0.84);
  const axisX: [number, number, number] = [0, 0, Math.PI / 2];
  kit.push(prep(new CylinderGeometry(0.34, 0.34, 0.3, 28, 1, true), LEAF, M(FAN.x, 0, FAN.z, axisX)));
  kit.push(prep(new TorusGeometry(0.345, 0.022, 8, 28), WHITE, M(FAN.x + 0.15, 0, FAN.z, axisX)));
  kit.push(prep(new TorusGeometry(0.19, 0.016, 6, 24), STEEL, M(FAN.x + 0.15, 0, FAN.z, axisX)));
  for (let i = 0; i < 6; i++) kit.push(prep(new BoxGeometry(0.012, 0.016, 0.66), STEEL, M(FAN.x + 0.15, 0, FAN.z, [(i * Math.PI) / 6, 0, Math.PI / 2])));
  kit.push(prep(new CylinderGeometry(0.44, 0.44, 0.52, 24, 1, true, 2.5, 1.4), WHITE, M(FAN.x - 0.04, 0, FAN.z, [0, 0, Math.PI / 2])));
  const blades = add(prep(merge([0, 1, 2, 3, 4].map((i) =>
    prep(new BoxGeometry(0.03, 0.26, 0.09), STEEL, M(0, 0, 0, [(i * 2 * Math.PI) / 5, 0, 0]).multiply(M(0, 0.17, 0, [0, 0.5, 0]))),
  )), STEEL));
  blades.position.copy(FAN).add(new Vector3(0.06, 0, 0));
  blades.rotation.z = Math.PI / 2;

  // Nozzle arcs, both sides, reaching 1.6 m: the boom, its nozzles and the hose from the tank.
  for (const s of [1, -1]) {
    const pts = Array.from({ length: NOZZLE_N }, (_, i) => { const p = nozzleAt(i); return new Vector3(p.x, s * p.y, p.z); });
    const boom = new CatmullRomCurve3([new Vector3(pts[0]!.x, s * 0.3, 0.46), ...pts, new Vector3(pts[4]!.x, s * 0.93, 1.66)]);
    kit.push(prep(new TubeGeometry(boom, 24, 0.024, 7), STEEL));
    for (const p of pts) kit.push(prep(new CylinderGeometry(0.014, 0.026, 0.07, 10), LEAF, M(p.x, p.y + s * 0.045, p.z)));
    const hose = new CatmullRomCurve3([new Vector3(0.05, s * 0.12, TANK_Z + 0.04), new Vector3(-0.3, s * 0.3, 0.56), new Vector3(pts[0]!.x, s * 0.3, 0.47)]);
    kit.push(prep(new TubeGeometry(hose, 18, 0.018, 6), DARK));
  }

  // The mast: the trap camera at the pack's camera height and a GNSS puck over it.
  kit.push(prep(new CylinderGeometry(0.032, 0.032, 0.95, 12), WHITE, M(0.6, 0, 0.9, [Math.PI / 2, 0, 0])));
  kit.push(prep(new BoxGeometry(0.1, 0.15, 0.095), LEAF, M(0.6, 0, CAM_Z)));
  kit.push(prep(new CylinderGeometry(0.032, 0.032, 0.03, 14), DARK, M(0.655, 0, CAM_Z, axisX)));
  kit.push(prep(new CylinderGeometry(0.078, 0.085, 0.04, 20), WHITE, M(0.6, 0, 1.42, [Math.PI / 2, 0, 0])));
  kit.push(prep(new CylinderGeometry(0.02, 0.02, 0.09, 10), STEEL, M(0.6, 0, 1.37, [Math.PI / 2, 0, 0])));
  add(merge(kit));

  // ---- status light, same modes and colours as the classroom robot
  const lamp = new MeshBasicMaterial({ color: "#59636e", toneMapped: false });
  const ring = new Mesh(new TorusGeometry(0.075, 0.018, 8, 36), lamp);
  ring.position.set(0.6, 0, 1.32);
  base.add(ring);

  // ---- a plain body until the meshes are here
  const stub = add(merge([
    prep(new BoxGeometry(1.35, 0.7, 0.3), WHITE, M(0, 0, 0.025)),
    ...[1, -1].map((s) => prep(new BoxGeometry(1.34, 0.28, 0.6), DARK, M(0, s * AXLE_Y, 0.2))),
  ]));

  const wheels: Mesh[] = [];
  let dead = false;
  const loader = new STLLoader();
  const ready = Promise.all(["chassis", "e-stop", "fenders", "rocker", "wheel"].map((n) => loader.loadAsync(MESHES + n + ".stl")))
    .then(([chassis, estop, fenders, rocker, wheel]) => {
      if (dead) return;
      base.remove(stub);
      stub.geometry.dispose();
      const parts = [prep(chassis!, WHITE, M(0, 0, 0.025)), prep(estop!, RED, M(0, 0, 0.025))];
      for (const s of [1, -1]) {
        parts.push(prep(rocker!.clone(), DARK, M(0, s * AXLE_Y, 0.025, [0, 0, (s * Math.PI) / 2])));
        parts.push(prep(fenders!.clone(), WHITE, M(0, s * AXLE_Y, 0.025, [0, 0, (s * Math.PI) / 2])));
      }
      add(merge(parts));
      const tyre = prep(wheel!, DARK, M(0, 0, 0, [0, 0, Math.PI / 2]));
      for (const sx of [1, -1]) for (const sy of [1, -1]) {
        const m = add(tyre, base);
        m.position.set(sx * AXLE_X, sy * AXLE_Y, 0.025 + AXLE_Z);
        wheels.push(m);
      }
      invalidate();
    });

  // ---- the scan light while it reads a trap
  const beam = new Mesh(new ConeGeometry(0.22, 1.5, 20, 1, true).rotateZ(-Math.PI / 2).translate(0.75, 0, 0),
    new MeshBasicMaterial({ color: "#eaf6f6", transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending }));
  beam.position.set(0.66, 0, CAM_Z);
  beam.visible = false;
  base.add(beam);

  // ---- the mist: world-space particles, so the cloud stays where it was sprayed
  const pos = new Float32Array(MIST_N * 3), col = new Float32Array(MIST_N * 4);
  const vel = new Float32Array(MIST_N * 3), age = new Float32Array(MIST_N).fill(Infinity);
  const mistGeo = new BufferGeometry();
  mistGeo.setAttribute("position", new BufferAttribute(pos, 3));
  mistGeo.setAttribute("color", new BufferAttribute(col, 4));
  const sprite = mistSprite();
  const mist = new Points(mistGeo, new PointsMaterial({
    size: 0.4 * scale, map: sprite, vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true,
  }));
  mist.frustumCulled = false;
  mist.matrixAutoUpdate = false;
  object.add(mist);
  let next = 0;
  const spawn = (x: number, y: number, z: number, side: number, rad: number): void => {
    const i = next = (next + 1) % MIST_N;
    const c = Math.cos(rad), s = Math.sin(rad);
    const jx = (Math.random() - 0.5) * 0.1, jz = (Math.random() - 0.5) * 0.06;
    pos[i * 3] = x + jx * c * scale;
    pos[i * 3 + 1] = y + jx * s * scale;
    pos[i * 3 + 2] = z + jz * scale;
    // Out of the nozzle sideways, with a little drift back and up; everything in drawn units.
    const out = (0.9 + Math.random() * 0.7) * side, up = 0.35 + Math.random() * 0.5;
    vel[i * 3] = (-out * s - 0.25 * c) * scale;
    vel[i * 3 + 1] = (out * c - 0.25 * s) * scale;
    vel[i * 3 + 2] = up * scale;
    age[i] = 0;
  };

  let last: { x: number; y: number; heading: number; now: number } | null = null;
  let spin = { left: 0, right: 0 }, fan = 0, fanRate = 0, level = 1;
  const point = { x: 0, y: 0, z: 0, heading_deg: 0 };
  const wrap = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

  /** Which sides have a row that is due and beside us right now: rows are axis-aligned, x across. */
  const spraySides = (state: SimState): number[] => {
    const f = state.field;
    if (!f) return [];
    const out: number[] = [];
    const reach = f.conditions.reach_m * scale;
    const rad = (state.pose.heading_deg * Math.PI) / 180;
    for (const o of state.obstacles) {
      if (!o.trees || (f.counts[o.id] ?? 0) < f.conditions.threshold) continue;
      const dx = o.x - state.pose.x, dy = o.y - state.pose.y;
      const lateral = -dx * Math.sin(rad) + dy * Math.cos(rad); // the row's offset to the robot's left
      if (Math.abs(lateral) > reach || Math.abs(dy) > o.d / 2) continue; // only between its first and last tree
      const side = lateral > 0 ? 1 : -1;
      if (!out.includes(side)) out.push(side);
    }
    return out;
  };

  const update = (state: SimState, _held: WorldEntity | null, now: number): boolean => {
    const dt = last ? Math.min(0.1, Math.max(0, (now - last.now) / 1000)) : 0;
    const rad = (state.pose.heading_deg * Math.PI) / 180;
    let moving = false;

    if (last) {
      const ahead = (state.pose.x - last.x) * Math.cos(rad) + (state.pose.y - last.y) * Math.sin(rad);
      const turned = (wrap(state.pose.heading_deg - last.heading) * Math.PI) / 180;
      if (Math.abs(ahead) < 0.5 && Math.abs(turned) < 0.8) {
        const m = ahead / scale; // drawn units back to the metres the wheels rolled
        spin = { left: spin.left + (m - turned * AXLE_Y) / WHEEL_R, right: spin.right + (m + turned * AXLE_Y) / WHEEL_R };
        if (Math.abs(ahead) > 1e-6 || Math.abs(turned) > 1e-6) moving = true;
      }
    }
    last = { x: state.pose.x, y: state.pose.y, heading: state.pose.heading_deg, now };
    object.position.set(state.pose.x, state.pose.y, 0);
    object.rotation.z = rad;
    for (let i = 0; i < wheels.length; i++) wheels[i]!.rotation.y = i < 2 ? spin.left : spin.right;

    const act = state.action;
    const spraying = act?.binding === "spray" && act.phases[act.i]?.kind === "translate";
    const f = state.field;
    if (f) {
      const want = Math.max(0, Math.min(1, f.tank_l / f.conditions.tank_l));
      if (Math.abs(want - level) > 1e-4) { level = want; moving = true; }
      liquid.scale.z = Math.max(0.02, level) * (TANK_H - 0.06);
    }
    fanRate += ((spraying ? 26 : 0) - fanRate) * Math.min(1, dt * 3);
    fan += fanRate * dt;
    blades.rotation.x = fan;
    if (fanRate > 0.05) moving = true;

    const sides = spraying ? spraySides(state) : [];
    for (const side of sides) {
      for (let k = 0; k < 4; k++) {
        const p = nozzleAt(Math.floor(Math.random() * NOZZLE_N));
        const lx = p.x * scale, ly = side * p.y * scale;
        spawn(state.pose.x + lx * Math.cos(rad) - ly * Math.sin(rad), state.pose.y + lx * Math.sin(rad) + ly * Math.cos(rad), p.z * scale, side, rad);
      }
    }
    let alive = 0;
    for (let i = 0; i < MIST_N; i++) {
      if (age[i]! > MIST_LIFE) { col[i * 4 + 3] = 0; continue; }
      age[i] = age[i]! + dt;
      const t = age[i]! / MIST_LIFE;
      const drag = Math.exp(-dt / 0.45);
      vel[i * 3] = vel[i * 3]! * drag;
      vel[i * 3 + 1] = vel[i * 3 + 1]! * drag;
      vel[i * 3 + 2] = vel[i * 3 + 2]! * drag - 0.75 * scale * dt; // rises, then settles on the leaves
      pos[i * 3] = pos[i * 3]! + vel[i * 3]! * dt;
      pos[i * 3 + 1] = pos[i * 3 + 1]! + vel[i * 3 + 1]! * dt;
      pos[i * 3 + 2] = pos[i * 3 + 2]! + vel[i * 3 + 2]! * dt;
      col[i * 4] = 0.93; col[i * 4 + 1] = 0.97; col[i * 4 + 2] = 0.98;
      col[i * 4 + 3] = Math.min(1, t * 6) * (1 - t) * 0.7;
      alive++;
    }
    mistGeo.attributes.position!.needsUpdate = true;
    mistGeo.attributes.color!.needsUpdate = true;
    object.updateMatrix();
    mist.matrix.copy(object.matrix).invert(); // the particles hold world places; undo the robot's pose
    if (alive > 0) moving = true;

    const glass = beam.material as MeshBasicMaterial;
    const target = act?.binding === "inspect" ? 0.16 : 0;
    if (Math.abs(target - glass.opacity) > 1e-3) {
      glass.opacity += (target - glass.opacity) * Math.min(1, dt * 6);
      moving = true;
    }
    beam.visible = glass.opacity > 0.005;

    point.x = state.pose.x; point.y = state.pose.y; point.z = 0; point.heading_deg = state.pose.heading_deg;
    return shine(now) || moving;
  };

  let mode: Parameters<RobotModel["light"]>[0] = "off";
  const COLORS = { off: "#59636e", thinking: "#3f8cff", ready: "#35c777", running: "#ffd25e", speaking: "#ffffff", stopped: "#d02b2b" } as const;
  const shine = (now: number): boolean => {
    const beat = mode === "thinking" ? 0.62 + 0.38 * Math.sin(now / 320)
      : mode === "speaking" ? 0.6 + 0.4 * Math.abs(Math.sin(now / 95) * Math.sin(now / 261)) : 1;
    lamp.color.set(COLORS[mode]).multiplyScalar(beat);
    return mode === "thinking" || mode === "speaking";
  };
  shine(0);

  return {
    object, ready, update,
    gripPoint: (out) => void Object.assign(out, point), // no gripper: whatever it carries sits at its centre
    light(m) { mode = m; invalidate(); },
    dispose() {
      dead = true;
      sprite.dispose();
      object.traverse((o) => {
        if (o instanceof Mesh || o instanceof Points) { o.geometry.dispose(); [o.material].flat().forEach((m) => m.dispose()); }
      });
      object.removeFromParent();
    },
  };
}
