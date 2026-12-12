// The robot as it looks. The simulator knows a circle and a point in front of it; everything here
// (wheels, arm, fingers, light) is drawn from that state and nothing here feeds back into it.
import {
  BoxGeometry, CatmullRomCurve3, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, SphereGeometry, TorusGeometry, TubeGeometry, Vector3,
  type Object3D,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import URDFLoader, { type URDFRobot } from "urdf-loader";
import type { Pack } from "../core/types.ts";
import { DROP_AHEAD_M, type SimState } from "../sim/sim.ts";
import type { WorldEntity } from "../sim/world.ts";
import type { RobotModel } from "./contracts.ts";

const WHEEL_R = 0.033;
const TRACK = 0.288;
/** URDF's origin is the wheel axle. The plates, and the circle the simulator checks, are centred this far behind it. */
const AXLE_X = 0.064;

// OpenMANIPULATOR-X in the vertical plane, metres, from the URDF. Angles below are absolute: 0 is level, up is positive.
const SHOULDER = { x: -0.08, z: 0.1875 }; // joint2, from the axle
const L1 = Math.hypot(0.024, 0.128);
const L1_REST = Math.atan2(0.128, 0.024); // where link 3 points when joint2 is 0
const L2 = 0.124;
const HAND = 0.126; // joint4 to the middle of the finger pads
const LIMIT = { q2: [-1.79, 1.57], q3: [-0.94, 1.38], q4: [-1.79, 2.04] } as const;
const FINGER_REST = 0.021; // half the gap when gripper_left_joint is 0
const OPEN = 0.019;

type Arm = { yaw: number; q2: number; q3: number; q4: number };
type Hand = { x: number; z: number; pitch: number }; // finger pads, from the axle; pitch up is positive

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));
const span = (t: number, from: number, to: number): number => clamp01((t - from) / (to - from));
const inOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const settle = (t: number): number => 1 + 2.1 * (t - 1) ** 3 + 1.1 * (t - 1) ** 2; // a little past, then back
const bezier = (a: number, b: number, c: number, t: number): number => lerp(lerp(a, b, t), lerp(b, c, t), t);
const wrap = (deg: number, turn = 360): number => ((((deg + turn / 2) % turn) + turn) % turn) - turn / 2;
const inside = (v: number, [lo, hi]: readonly [number, number]): boolean => v >= lo && v <= hi;

const fromAngles = (yaw: number, a1: number, a2: number, hand: number): Arm => ({
  yaw, q2: L1_REST - a1, q3: a1 - a2 - L1_REST, q4: a2 - hand,
});
/** Looking ahead with its hand level, clear of the lidar, so it reads as a creature that is listening. */
const HOME = fromAngles(0, 2.36, 0.62, -0.3);

/** Elbow-up joint angles that put the finger pads at h, or null when the arm cannot get there. */
function solve(h: Hand, yaw: number): Arm | null {
  const wx = h.x - HAND * Math.cos(h.pitch) - SHOULDER.x;
  const wz = h.z - HAND * Math.sin(h.pitch) - SHOULDER.z;
  const d = Math.hypot(wx, wz);
  if (d > L1 + L2 || d < Math.abs(L1 - L2)) return null;
  const a1 = Math.atan2(wz, wx) + Math.acos((d * d + L1 * L1 - L2 * L2) / (2 * d * L1));
  const a2 = Math.atan2(wz - L1 * Math.sin(a1), wx - L1 * Math.cos(a1));
  const arm = fromAngles(yaw, a1, a2, h.pitch);
  return inside(arm.q2, LIMIT.q2) && inside(arm.q3, LIMIT.q3) && inside(arm.q4, LIMIT.q4) ? arm : null;
}

/** The steepest hand that still reaches a point near the floor; creep is how far the base must lean in to get there. */
function reachFor(ahead: number, z: number): { hand: Hand; creep: number } {
  for (let creep = 0; creep < 0.12; creep += 0.004) {
    for (let pitch = -0.95; pitch <= -0.3; pitch += 0.05) {
      const hand = { x: ahead - creep, z, pitch };
      if (solve(hand, 0)) return { hand, creep };
    }
  }
  return { hand: { x: 0.25, z, pitch: -0.4 }, creep: Math.max(0, ahead - 0.25) };
}

export function createRobot(pack: Pack, invalidate: () => void): RobotModel {
  const body = pack.sim?.body ?? { length_m: 0.3, width_m: 0.25, height_m: 0.14, color: "#F2B134", gripper: false };
  const object = new Group();
  const base = new Group();
  base.position.x = AXLE_X;
  object.add(base);

  const box = boxBody(body, pack.robot.radius_m);
  base.add(box.group);
  const lamp = new MeshBasicMaterial({ color: "#59636e", toneMapped: false });
  const halo = new Mesh(new TorusGeometry(0.5, 0.035, 10, 64), lamp);
  halo.scale.setScalar(0.07);
  halo.position.set(-AXLE_X, 0, body.height_m + 0.012);
  base.add(halo);

  const neck = pack.camera?.ahead_m !== undefined ? post(pack.camera.ahead_m, pack.camera.height_m ?? 0.4) : null;
  if (neck) object.add(neck.group);

  let urdf: URDFRobot | null = null;
  let dead = false;
  const ready = body.model ? loadUrdf(body.model.urdf).then((r) => {
    if (dead) return;
    urdf = r;
    base.remove(box.group);
    base.add(r);
    // Round the lidar's foot on the top plate: seen from every side and above the arm's shadow.
    halo.scale.set(0.094, 0.094, 0.07);
    halo.position.set(-0.024, 0, 0.1035);
    last = null;
    invalidate();
  }) : Promise.resolve();

  // ---- what is shown now
  let last: { x: number; y: number; heading: number; now: number } | null = null;
  let arm: Arm = { ...HOME };
  let finger = OPEN;
  let creep = 0;
  let spin = { left: 0, right: 0 };
  let speed = 0;
  let nod = { at: 0, v: 0 }; // the arm's lag behind the base, rad

  // ---- one grip or release
  type Clip = {
    kind: "attach" | "detach";
    p: number; // shown progress; the simulator's comes in steps of 0.05
    yaw: number;
    grip: Hand;
    creep: number;
    half: number; // finger joint that just touches the object
    spot: { x: number; y: number; z: number };
  };
  let clip: Clip | null = null;
  /** After the simulator's second is over the arm still has to get home, or up into carry. */
  let after: { since: number; from: Arm; finger: number; creep: number; lift: Hand | null } | null = null;
  let carried: { id: string; hand: Hand; yaw: number; half: number; z: number; turn: number } | null = null;
  const headings = new Map<string, number>(); // how each object was last left standing
  let point = { x: 0, y: 0, z: 0, heading_deg: 0 };

  const carryHand = (pitch: number): Hand => ({ x: 0.15, z: 0.235, pitch });

  const begin = (state: SimState, kind: "attach" | "detach", target: string | null): void => {
    const e = state.entities.find((x) => x.id === target);
    const size = e?.size_m ?? 0.06;
    const rad = (state.pose.heading_deg * Math.PI) / 180;
    const ahead0 = pack.robot.radius_m + DROP_AHEAD_M;
    const ex = e?.x ?? state.pose.x + Math.cos(rad) * ahead0;
    const ey = e?.y ?? state.pose.y + Math.sin(rad) * ahead0;
    const fwd = (ex - state.pose.x) * Math.cos(rad) + (ey - state.pose.y) * Math.sin(rad) - AXLE_X - SHOULDER.x;
    const side = -(ex - state.pose.x) * Math.sin(rad) + (ey - state.pose.y) * Math.cos(rad);
    const r = reachFor(Math.hypot(fwd, side) + SHOULDER.x, size / 2);
    clip = {
      kind, p: 0, yaw: Math.atan2(side, fwd), grip: r.hand, creep: r.creep,
      half: Math.min(OPEN, size / 2 - FINGER_REST), spot: { x: ex, y: ey, z: size / 2 },
    };
    after = null;
  };

  const inClip = (c: Clip): void => {
    const hover: Hand = { x: c.grip.x - 0.015, z: c.grip.z + 0.07, pitch: c.grip.pitch };
    const reach = solve(c.grip, c.yaw) ?? arm;
    if (c.kind === "attach") {
      const above = solve(hover, c.yaw) ?? reach;
      const s = inOut(span(c.p, 0.08, 0.76));
      // Draws back a touch before it goes, the way a hand does.
      const wind = Math.sin(Math.PI * span(c.p, 0, 0.3)) * 0.1;
      arm = {
        yaw: lerp(0, c.yaw, inOut(span(c.p, 0.05, 0.5))),
        q2: bezier(HOME.q2, above.q2, reach.q2, s) - wind,
        q3: bezier(HOME.q3, above.q3, reach.q3, s),
        q4: bezier(HOME.q4, above.q4, reach.q4, s) - wind,
      };
      creep = c.creep * inOut(span(c.p, 0.2, 0.76));
      finger = lerp(OPEN, c.half, inOut(span(c.p, 0.78, 0.98)));
      return;
    }
    const held = carried?.hand ?? carryHand(c.grip.pitch);
    const d = span(c.p, 0, 0.55), down = d * d * (3 - 2 * d); // gentler than the reach: it is carrying something
    const up = inOut(span(c.p, 0.74, 1.15));
    const at = (k: "x" | "z"): number => lerp(bezier(held[k], k === "x" ? c.grip.x : hover.z, c.grip[k], down), hover[k], up);
    arm = solve({ x: at("x"), z: at("z"), pitch: lerp(held.pitch, c.grip.pitch, down) }, lerp(carried?.yaw ?? 0, c.yaw, down)) ?? arm;
    creep = c.creep * down * (1 - up);
    finger = lerp(c.half, OPEN, inOut(span(c.p, 0.56, 0.72)));
  };

  const update = (state: SimState, held: WorldEntity | null, now: number): boolean => {
    const dt = last ? Math.min(0.1, Math.max(0, (now - last.now) / 1000)) : 0;
    const act = state.action;
    const binding = body.gripper && (act?.binding === "attach" || act?.binding === "detach") ? act.binding : null;
    let moving = false;

    if (act && binding) {
      if (!clip || clip.kind !== binding || act.progress < clip.p - 0.3) begin(state, binding, act.target);
      const c = clip!;
      c.p += (act.progress - c.p) * (1 - Math.exp(-dt / 0.035));
      inClip(c);
      moving = true;
    } else if (clip) {
      // The simulator is done with it (or was stopped halfway): go on from wherever the arm is.
      const got = held !== null;
      if (got) {
        const gripped = clip.kind === "attach" ? clip : null;
        const hand = carryHand(gripped?.grip.pitch ?? carried?.hand.pitch ?? -0.5);
        if (gripped) carried = { id: held.id, hand, yaw: 0, half: gripped.half, z: gripped.spot.z, turn: headings.get(held.id) ?? 0 };
        after = { since: now, from: arm, finger, creep, lift: gripped ? gripped.grip : null };
      } else {
        after = { since: now, from: arm, finger, creep, lift: null };
        carried = null;
      }
      clip = null;
    } else if ((held?.id ?? null) !== (carried?.id ?? null)) {
      // A reset or a mission that starts with something in the gripper: no film, just the pose.
      after = null;
      carried = held && { id: held.id, hand: carryHand(-0.5), yaw: 0, half: Math.min(OPEN, (held.size_m ?? 0.06) / 2 - FINGER_REST), z: (held.size_m ?? 0.06) / 2, turn: state.pose.heading_deg };
    }

    if (!clip) {
      const rest = carried ? (solve(carried.hand, carried.yaw) ?? HOME) : HOME;
      const t = after ? span(now - after.since, 0, carried ? 520 : 460) : 1;
      if (after && t < 1) {
        const s = carried && after.lift ? settle(t) : inOut(t);
        if (carried && after.lift) {
          const g = after.lift;
          const rise = clamp01(s * 1.25); // up before back, so the object clears the floor it stood on
          arm = solve({ x: lerp(g.x, carried.hand.x, inOut(t)), z: lerp(g.z, carried.hand.z, Math.max(s, rise * t)), pitch: g.pitch }, lerp(after.from.yaw, 0, inOut(t))) ?? arm;
        } else {
          const f = after.from;
          arm = { yaw: lerp(f.yaw, rest.yaw, s), q2: lerp(f.q2, rest.q2, s), q3: lerp(f.q3, rest.q3, s), q4: lerp(f.q4, rest.q4, s) };
        }
        creep = after.creep * (1 - inOut(t));
        finger = lerp(after.finger, carried ? carried.half : OPEN, clamp01(t * 4));
        moving = true;
      } else {
        after = null;
        arm = rest;
        creep = 0;
        finger = carried ? carried.half : OPEN;
      }
    }

    // ---- base: where it is, and wheels that turned by as much as it went
    const rad = (state.pose.heading_deg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const x = state.pose.x + cos * creep, y = state.pose.y + sin * creep;
    if (last) {
      const ahead = (x - last.x) * cos + (y - last.y) * sin;
      const turned = (wrap(state.pose.heading_deg - last.heading) * Math.PI) / 180;
      if (Math.abs(ahead) < 0.2 && Math.abs(turned) < 0.8) {
        spin = { left: spin.left + (ahead - (turned * TRACK) / 2) / WHEEL_R, right: spin.right + (ahead + (turned * TRACK) / 2) / WHEEL_R };
        if (dt > 0) {
          const v = ahead / dt;
          const push = Math.max(-2.5, Math.min(2.5, (v - speed) / Math.max(dt, 1 / 60)));
          speed = v;
          // A lightly damped spring: the hand nods when the base sets off and when it stops.
          for (let i = 0; i < 4; i++) {
            nod.v += (-190 * nod.at - 17 * nod.v - push * 2.2) * (dt / 4);
            nod.at += nod.v * (dt / 4);
          }
          if (Math.abs(nod.at) < 2e-4 && Math.abs(nod.v) < 2e-3) nod = { at: 0, v: 0 };
        }
        if (Math.abs(ahead) > 1e-6 || Math.abs(turned) > 1e-6 || nod.at !== 0) moving = true;
      } else {
        speed = 0;
        nod = { at: 0, v: 0 };
      }
    }
    last = { x, y, heading: state.pose.heading_deg, now };
    object.position.set(x, y, 0);
    object.rotation.z = rad;
    if (neck) neck.head.rotation.set(0, (-state.head.tilt_deg * Math.PI) / 180, (state.head.pan_deg * Math.PI) / 180, "ZYX");

    if (urdf) {
      urdf.setJointValues({
        wheel_left_joint: spin.left, wheel_right_joint: spin.right,
        joint1: arm.yaw, joint2: arm.q2 + nod.at * 0.35, joint3: arm.q3, joint4: arm.q4 + (clip ? 0 : nod.at * 0.65),
        gripper_left_joint: finger,
      });
    }

    // ---- what is in the fingers
    const a1 = L1_REST - arm.q2, a2 = -(arm.q2 + arm.q3), a3 = a2 - arm.q4;
    const out = SHOULDER.x + L1 * Math.cos(a1) + L2 * Math.cos(a2) + HAND * Math.cos(a3);
    const height = SHOULDER.z + L1 * Math.sin(a1) + L2 * Math.sin(a2) + HAND * Math.sin(a3);
    const local = { x: AXLE_X + SHOULDER.x + (out - SHOULDER.x) * Math.cos(arm.yaw), y: (out - SHOULDER.x) * Math.sin(arm.yaw) };
    const grip = state.pose.heading_deg + (arm.yaw * 180) / Math.PI;
    let z = Math.max(height, carried?.z ?? 0.03);
    if (!urdf) {
      z = box.pose(height, finger + FINGER_REST, spin);
      local.x = pack.robot.radius_m + DROP_AHEAD_M;
      local.y = 0;
    }
    if (clip?.kind === "detach" && clip.p > 0.55) {
      // Let go: it stands on the floor while the fingers open and leave.
      point = { ...clip.spot, heading_deg: carried?.turn ?? grip };
    } else {
      if (carried) {
        // Squares up with the fingers the short way round while it is being lifted.
        const off = wrap(carried.turn - grip, 90);
        carried.turn = grip + off * Math.exp(-dt / 0.07);
        headings.set(carried.id, carried.turn);
      }
      point = { x: x + cos * local.x - sin * local.y, y: y + sin * local.x + cos * local.y, z, heading_deg: carried?.turn ?? grip };
    }
    return shine(now) || moving;
  };

  // ---- status light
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
    gripPoint: (out) => void Object.assign(out, point),
    light(m) { mode = m; invalidate(); },
    dispose() {
      dead = true;
      object.traverse((o) => { if (o instanceof Mesh) { o.geometry.dispose(); [o.material].flat().forEach((m) => m.dispose()); } });
      object.removeFromParent();
    },
  };
}

// ---------------------------------------------------------------- the camera's post

/** A bent tube beside the arm with a small camera on top that turns and tilts. Its lens is where the robot's picture is taken from. */
function post(x: number, z: number) {
  const group = new Group(), head = new Group();
  const dark = new MeshStandardMaterial({ color: "#2a2f35", roughness: 0.55 }), shell = new MeshStandardMaterial({ color: "#f4f6f8", roughness: 0.4 });
  const add = (to: Object3D, g: Mesh["geometry"], m: MeshStandardMaterial, px: number, py: number, pz: number): Mesh => {
    const mesh = new Mesh(g, m);
    mesh.position.set(px, py, pz);
    mesh.castShadow = true;
    to.add(mesh);
    return mesh;
  };
  const bend = new CatmullRomCurve3([[x - 0.03, 0.1, 0.09], [x - 0.03, 0.1, z * 0.6], [x - 0.025, 0.07, z - 0.07], [x - 0.02, 0.01, z - 0.045], [x - 0.02, 0, z - 0.02]].map(([a, b, c]) => new Vector3(a, b, c)));
  add(group, new TubeGeometry(bend, 32, 0.006, 10), dark, 0, 0, 0);
  head.position.set(x, 0, z);
  add(head, new RoundedBoxGeometry(0.045, 0.075, 0.042, 4, 0.012), shell, -0.02, 0, 0);
  add(head, new CylinderGeometry(0.014, 0.016, 0.012, 24), dark, 0.006, 0, 0).rotation.z = Math.PI / 2;
  group.add(head);
  return { group, head };
}

// ---------------------------------------------------------------- TurtleBot3

/** One material for the whole robot: colour and occlusion come per vertex, and the colour's alpha is roughness. */
function paint(): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ vertexColors: true, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vColor.a;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vColor.a < 0.35 ? 0.75 : 0.0;");
  };
  return m;
}

async function loadUrdf(path: string): Promise<URDFRobot> {
  const url = "/" + path;
  const root = url.slice(0, url.lastIndexOf("/"));
  const gltf = new GLTFLoader();
  const material = paint();
  const meshes: Promise<unknown>[] = [];
  const loader = new URDFLoader();
  loader.packages = (pkg) => `package:${pkg}`;
  loader.loadMeshCb = (file, _manager, _material, done) => {
    const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.stl$/i, ".glb");
    meshes.push(gltf.loadAsync(`${root}/meshes/${name}`).then(({ scene }) => {
      const mesh = scene.children[0] as Mesh;
      mesh.material = material;
      mesh.castShadow = mesh.receiveShadow = true;
      done(mesh);
    }));
  };
  const robot = await loader.loadAsync(url);
  if (meshes.length === 0) throw new Error(`${url} is not a robot`); // a server may answer a missing file with a page
  await Promise.all(meshes);
  // The file marks the point between the fingers with a small red box.
  robot.traverse((o) => { if (o instanceof Mesh && o.material !== material) o.visible = false; });
  return robot;
}

// ---------------------------------------------------------------- the box, for packs without a model and until it loads

function boxBody(b: { length_m: number; width_m: number; height_m: number; color: string; gripper: boolean }, radius_m: number) {
  const group = new Group();
  group.position.x = -AXLE_X; // the box is centred where the simulator's circle is
  const add = (parent: Object3D, g: Mesh["geometry"], m: MeshStandardMaterial, x: number, y: number, z: number): Mesh => {
    const mesh = new Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const shell = new MeshStandardMaterial({ color: b.color, roughness: 0.45 });
  const dark = new MeshStandardMaterial({ color: "#2a2f35", roughness: 0.7 });
  const clear = WHEEL_R * 0.7;
  add(group, new RoundedBoxGeometry(b.length_m, b.width_m * 0.8, b.height_m - clear, 4, 0.018), shell, 0, 0, clear + (b.height_m - clear) / 2);
  add(group, new RoundedBoxGeometry(0.012, b.width_m * 0.55, b.height_m * 0.32, 3, 0.005), dark, b.length_m / 2, 0, b.height_m * 0.66);
  const eye = new SphereGeometry(0.009, 16, 12);
  for (const y of [-0.035, 0.035]) add(group, eye, new MeshStandardMaterial({ color: "#dfe7ee", roughness: 0.2 }), b.length_m / 2 + 0.005, y, b.height_m * 0.66);
  const tyre = new CylinderGeometry(WHEEL_R, WHEEL_R, b.width_m * 0.1, 32);
  const hub = new BoxGeometry(WHEEL_R * 1.2, b.width_m * 0.104, WHEEL_R * 0.35);
  const wheels = [1, -1].map((s) => {
    const w = new Group();
    w.position.set(AXLE_X * 0.6, s * b.width_m * 0.45, WHEEL_R);
    add(w, tyre, dark, 0, 0, 0);
    add(w, hub, shell, 0, 0, 0);
    group.add(w);
    return w;
  });
  const hand = new Group();
  const from = b.length_m / 2, to = radius_m + DROP_AHEAD_M + 0.03;
  const fingers = [1, -1].map((s) => add(hand, new RoundedBoxGeometry(to - from, 0.01, 0.03, 2, 0.004), dark, (from + to) / 2, s * 0.04, 0));
  add(hand, new RoundedBoxGeometry(0.02, 0.12, 0.035, 2, 0.005), dark, from + 0.012, 0, 0);
  hand.visible = b.gripper;
  group.add(hand);
  return {
    group,
    /** Returns how high the fork is, which is as high as a box can lift. */
    pose(height: number, half: number, spin: { left: number; right: number }): number {
      hand.position.z = Math.min(Math.max(height, 0.03), b.height_m * 0.4);
      fingers.forEach((f, i) => (f.position.y = (i ? -1 : 1) * (half + 0.005)));
      wheels[0]!.rotation.y = spin.left;
      wheels[1]!.rotation.y = spin.right;
      return hand.position.z;
    },
  };
}
