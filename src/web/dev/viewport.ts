// Harness for the viewport lane. ?env=1 uses the real environment, ?robot=1 and ?floor=1 the real models, ?drive=1 runs the simulator.
import { BoxGeometry, DirectionalLight, Group, HemisphereLight, Mesh, MeshStandardMaterial, Object3D, PlaneGeometry } from "three";
Object3D.DEFAULT_UP.set(0, 0, 1);
import "../tokens.css";
import { createSimDriver } from "../../sim/sim-driver.ts";
import { parseWorld, type World } from "../../sim/world.ts";
import type { Environment, EnvironmentLoader, FloorDrawing, RobotModel } from "../contracts.ts";
import { loadPack } from "./fixture.ts";

const q = new URLSearchParams(location.search);
const { createViewport } = await import("../viewport.ts");
const pack = await loadPack();
const world = parseWorld(await (await fetch("/worlds/classroom.yaml")).text());

function defaultLights(world: World): Group {
  const g = new Group(), sun = new DirectionalLight("#fff6e6", 2.4), { x, y } = world.size_m, r = Math.hypot(x, y) / 2 + 0.4;
  sun.position.set(x / 2 - 3, y / 2 - 2, 6);
  sun.target.position.set(x / 2, y / 2, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 14 });
  sun.shadow.radius = 3;
  sun.shadow.normalBias = 0.01;
  const sky = new HemisphereLight("#eef4fa", "#c9c2b4", 1.5);
  sky.position.set(0, 0, 1);
  return g.add(sun, sun.target, sky);
}

const plainEnv: EnvironmentLoader = async ({ world: w }): Promise<Environment> => {
  const group = defaultLights(w), f = new Mesh(new PlaneGeometry(w.size_m.x, w.size_m.y), new MeshStandardMaterial({ color: "#e9e4da", roughness: 1 }));
  f.position.set(w.size_m.x / 2, w.size_m.y / 2, 0);
  f.receiveShadow = true;
  group.add(f);
  return { group, skin: () => null, update: () => false, background: ["#dfe6ed", "#f7f9fb"], home: { position: [5.2, -4.2, 4.4], target: [2, 1.4, 0.2] }, paper: "", dispose() {} };
};
const stubRobot = (): RobotModel => {
  const object = new Group(), m = new Mesh(new BoxGeometry(0.281, 0.306, 0.14), new MeshStandardMaterial({ color: "#f2b134" }));
  m.position.z = 0.09;
  m.castShadow = true;
  object.add(m);
  return {
    object, ready: Promise.resolve(), light() {}, dispose() {},
    update(s) {
      const moved = object.position.x !== s.pose.x || object.position.y !== s.pose.y || object.rotation.z !== (s.pose.heading_deg * Math.PI) / 180;
      object.position.set(s.pose.x, s.pose.y, 0);
      object.rotation.z = (s.pose.heading_deg * Math.PI) / 180;
      p = s.action?.binding === "attach" ? s.action.progress : s.action?.binding === "detach" ? 1 - s.action.progress : s.held ? 1 : 0;
      return moved;
    },
    gripPoint(o) {
      o.x = object.position.x + Math.cos(object.rotation.z) * 0.32;
      o.y = object.position.y + Math.sin(object.rotation.z) * 0.32;
      o.z = p < 0.5 ? 0.03 + (0.5 - p) * 0.4 : 0.03 + (p - 0.5) * 0.3;
      o.heading_deg = (object.rotation.z * 180) / Math.PI;
    },
  };
};
let p = 0;
const stubFloor = (): FloorDrawing => ({ group: new Group(), setPack() {}, land() {}, run() {}, settle() {}, stopMarker() {}, clear() {}, focus() {}, update: () => false, show() {} });

const driver = createSimDriver(world, pack, { gate: () => new Promise((r) => setTimeout(r, 50)) });
const vp = createViewport(document.getElementById("v")!, {
  pick: (id) => vp.select(id),
  move: (id, to) => driver.move(id, to),
  cursor() {},
  distance: () => null,
  loadEnvironment: (id) => (q.has("env") ? async (c) => (await import("../env/index.ts")).environment(id)(c) : plainEnv),
}, {
  robot: q.has("robot") ? (await import("../robot.ts")).createRobot : stubRobot,
  floor: q.has("floor") ? ((await import.meta.glob("../floor.ts")["../floor.ts"]!()) as typeof import("../floor.ts")).createFloor : stubFloor,
});
await vp.load(world, pack);
vp.bind(() => driver.state);
Object.assign(window, { vp, driver });
const act = async (name: string, args = {}) => {
  await driver.start(name, args);
  while ((await driver.tick()).state === "running");
};
Object.assign(window, { act, reload: () => vp.load(world, pack) });
if (q.get("view")) vp.setView(q.get("view") as never);
if (q.get("select")) vp.select(q.get("select"));
if (q.has("drive")) {
  await act("go_to", { target: "red_cube" });
  await act("grip");
  await act("go_to", { target: "green_zone" });
  await act("release");
}
