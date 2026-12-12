// ?sheet=grip|release : eight moments of one action. ?cam=side|front|iso|top|back&t=<n> : one large view. ?box : no model.
import {
  BoxGeometry, Color, DirectionalLight, EdgesGeometry, HemisphereLight, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, NeutralToneMapping, Object3D, PCFShadowMap,
  PMREMGenerator, PerspectiveCamera, PlaneGeometry, Scene, Vector3, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createState, startAction, step } from "../../sim/sim.ts";
import { createRobot } from "../robot.ts";
import { loadPack, loadWorld } from "./fixture.ts";
Object3D.DEFAULT_UP.set(0, 0, 1);
const q = new URLSearchParams(location.search);
const pack = await loadPack(), world = await loadWorld();
if (q.has("box")) delete pack.sim!.body.model;
const r = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
r.setPixelRatio(devicePixelRatio); r.setSize(innerWidth, innerHeight); r.shadowMap.enabled = true; r.shadowMap.type = PCFShadowMap;
r.toneMapping = NeutralToneMapping; r.autoClear = false; document.body.append(r.domElement);
const scene = new Scene(); scene.background = new Color("#e4eaf0");
scene.environment = new PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentRotation.x = Math.PI / 2; scene.environmentIntensity = 0.5;
const sun = new DirectionalLight("#fff4e2", 2.6); sun.position.set(0.3, -1.2, 2.2); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 5; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.002;
Object.assign(sun.shadow.camera, { left: -0.8, right: 0.8, top: 0.8, bottom: -0.8, near: 0.1, far: 5 });
scene.add(sun, sun.target, new HemisphereLight("#eef4ff", "#b9ad98", 1.1));
const floor = new Mesh(new PlaneGeometry(6, 6), new MeshStandardMaterial({ color: "#d9d2c4", roughness: 0.95 })); floor.receiveShadow = true; scene.add(floor);
const robot = createRobot(pack, () => {}); scene.add(robot.object);
await robot.ready;
const heading = Number(q.get("h") ?? 0), side = Number(q.get("side") ?? 0), fwd = Number(q.get("fwd") ?? 0.32);
const at = (a: number, f: number, s: number) => ({ x: 1.5 + Math.cos(a) * f - Math.sin(a) * s, y: 1 + Math.sin(a) * f + Math.cos(a) * s });
const state = createState(world, pack, { pose: { x: 1.5, y: 1, heading_deg: heading }, entities: { red_cube: at((heading * Math.PI) / 180, fwd, side) } });
state.obstacles.length = 0;
sun.position.add(new Vector3(1.5, 1, 0)); sun.target.position.set(1.5, 1, 0);
const cube = new Mesh(new BoxGeometry(0.06, 0.06, 0.06), new MeshStandardMaterial({ color: "#D9412B", roughness: 0.6 })); cube.castShadow = cube.receiveShadow = true;
cube.add(new LineSegments(new EdgesGeometry(cube.geometry), new LineBasicMaterial({ color: "#1a232e" }))); scene.add(cube);
let now = 1000, turn = 0;
const g = { x: 0, y: 0, z: 0, heading_deg: 0 };
function frame(ms: number) { // 60 fps frames over 50 ms steps
  for (let t = 0; t < ms; t += 50) {
    if (state.action) step(state, world, pack);
    for (let k = 0; k < 3; k++) { now += 50 / 3; robot.update(state, state.entities.find((e) => e.id === state.held) ?? null, now); }
  }
  const e = state.entities[0]!;
  if (state.held) { robot.gripPoint(g); cube.position.set(g.x, g.y, g.z); turn = g.heading_deg; } else cube.position.set(e.x, e.y, 0.03);
  cube.rotation.z = (turn * Math.PI) / 180;
}
const CAMS: Record<string, [number, number, number, number, number, number]> = { // from, to; in the robot's frame
  side: [0.1, -1.05, 0.28, 0.08, 0, 0.13], front: [1.15, -0.35, 0.32, 0.05, 0, 0.12], iso: [0.72, -0.72, 0.62, 0.05, 0, 0.1],
  top: [0.05, -0.01, 1.3, 0.05, 0, 0], back: [-0.8, 0.6, 0.55, 0, 0, 0.1], close: [0.5, -0.34, 0.3, 0.06, 0, 0.12], grip: [0.5, -0.3, 0.14, 0.28, 0, 0.05], fronttop: [0.62, 0.0, 0.16, 0.2, 0, 0.06] };
function draw(name: string, vx: number, vy: number, w: number, h: number) {
  const c = CAMS[name]!, cam = new PerspectiveCamera(30, w / h, 0.01, 20);
  cam.position.copy(new Vector3(c[0], c[1], c[2]).applyMatrix4(robot.object.matrixWorld)); cam.up.set(0, 0, 1); cam.lookAt(new Vector3(c[3], c[4], c[5]).applyMatrix4(robot.object.matrixWorld));
  r.setViewport(vx, vy, w, h); r.setScissor(vx, vy, w, h); r.setScissorTest(true); r.clear(); r.render(scene, cam);
}
robot.light((q.get("light") ?? "ready") as "ready");
frame(50);
const sheet = q.get("sheet"), cam = q.get("cam") ?? "iso";
if (sheet) {
  const moments = sheet === "grip" ? [0, 250, 250, 200, 150, 150, 200, 450] : [0, 250, 200, 150, 100, 150, 150, 550];
  if (sheet === "release") { startAction(state, world, pack, "grip", {}); frame(1800); startAction(state, world, pack, "drive", { distance_m: 0.3 }); frame(2500); }
  startAction(state, world, pack, sheet, {});
  const w = innerWidth / 4, h = innerHeight / 2;
  moments.forEach((ms, i) => { if (ms) frame(ms); robot.object.updateMatrixWorld(true); draw(cam, (i % 4) * w, i < 4 ? h : 0, w, h); });
} else {
  for (const a of (q.get("do") ?? "").split(",").filter(Boolean)) { const [n, ms, d] = a.split(":"); startAction(state, world, pack, n!, d ? { distance_m: Number(d), angle_deg: Number(d) } : {}); frame(Number(ms)); }
  robot.object.updateMatrixWorld(true);
  draw(cam, 0, 0, innerWidth, innerHeight);
}
console.log("info", r.info.render.triangles, r.info.render.calls);
