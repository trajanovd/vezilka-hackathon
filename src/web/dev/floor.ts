// ?plan=sequence|condition|loop|square|outside|zone &view=home|top|side|close &t=ms (freeze the landing) &play
// &run=n (in step n) &settle &stop &focus=fence|zone:..|stop:.. &d=metres
import "../tokens.css";
import * as THREE from "three";
import { createFloor } from "../floor.ts";
import { schedule } from "../landing.ts";
import { PLANS, VERDICTS, landing, loadPack, loadWorld, simState } from "./fixture.ts";
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const q = new URLSearchParams(location.search), name = (q.get("plan") ?? "sequence") as keyof typeof PLANS;
const [pack, world] = await Promise.all([loadPack(), loadWorld()]);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
const scene = new THREE.Scene(), view = q.get("view") ?? "home", aspect = innerWidth / innerHeight;
const camera = view === "top" ? new THREE.OrthographicCamera(-1.75 * aspect, 1.75 * aspect, 1.75, -1.75, 0.1, 20) : new THREE.PerspectiveCamera(32, aspect, 0.05, 50);
if (view === "top") { camera.up.set(0, 1, 0); camera.position.set(2, 1.5, 8); camera.lookAt(2, 1.5, 0); }
else if (view === "side") { camera.position.set(7.2, 1.2, 4); camera.lookAt(2, 1.5, 0); }
else if (view === "close") { camera.position.set(2.2, -1.1, 1.9); camera.lookAt(1.6, 0.9, 0); }
else { camera.position.set(3.9, -3.9, 4.6); camera.lookAt(2, 1.35, 0); }
// Parquet-like strips with a light patch, so the ink is judged on something as busy as the real floor.
const c = document.createElement("canvas"); c.width = 1024; c.height = 768;
const g = c.getContext("2d")!;
for (let x = 0; x < 64; x++) for (let y = 0; y < 9; y++) { g.fillStyle = `hsl(36 ${22 + ((x * 7 + y * 3) % 5) * 2}% ${79 + ((x * 13 + y * 29) % 7)}%)`; g.fillRect(x * 16, y * 96 - (x % 2) * 48, 16, 96); }
g.fillStyle = "#fff7"; g.save(); g.transform(1, 0, -0.5, 1, 420, 0); g.fillRect(0, 250, 150, 360); g.fillRect(170, 250, 150, 360); g.restore();
const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
const ground = new THREE.Mesh(new THREE.PlaneGeometry(world.size_m.x, world.size_m.y), new THREE.MeshBasicMaterial({ map: tex }));
ground.position.set(2, 1.5, 0); scene.add(ground);
for (const o of world.obstacles) { const m = new THREE.Mesh(new THREE.BoxGeometry(o.w, o.d, o.h), new THREE.MeshBasicMaterial({ color: "#b7a68f", transparent: true, opacity: 0.55 })); m.position.set(o.x, o.y, o.h / 2); m.renderOrder = 60; scene.add(m); }
for (const e of world.entities) if (e.size_m) { const m = new THREE.Mesh(new THREE.BoxGeometry(e.size_m, e.size_m, e.size_m), new THREE.MeshBasicMaterial({ color: e.color })); m.position.set(e.x, e.y, e.size_m / 2); scene.add(m); }
else { const m = new THREE.Mesh(new THREE.CircleGeometry(e.radius_m, 48), new THREE.MeshBasicMaterial({ color: e.color, transparent: true, opacity: 0.45 })); m.position.set(e.x, e.y, 0.001); scene.add(m); }

const floor = createFloor(() => {});
scene.add(floor.group);
floor.setPack(pack, world);
const state = simState(world), d = Number(q.get("d") ?? 3.28);
floor.update(state, d, performance.now());
const { steps, duration_ms } = schedule(PLANS[name]), l = landing(name, world, steps, duration_ms);
const freeze = q.get("t");
if (freeze === null && !q.has("play")) l.instant = true;
if (!q.has("empty")) floor.land(l);
const done = Number(q.get("run") ?? 0), trace = VERDICTS[name].trace;
if (q.has("run")) {
  let at = { ...world.start };
  for (let i = 0; i <= done; i++) {
    const to = trace[i]!; floor.run(to.path);
    const end = to.pose === "unknown" ? at : to.pose, part = i === done ? 0.6 : 1;
    for (let k = 0; k <= 60; k++) { state.pose = { x: at.x + ((end.x - at.x) * k * part) / 60, y: at.y + ((end.y - at.y) * k * part) / 60, heading_deg: end.heading_deg }; floor.update(state, d, performance.now()); }
    at = end;
  }
}
if (q.has("settle")) floor.settle();
if (q.has("stop")) floor.stopMarker(state.pose, "Застанав: има пречка на помалку од 25 cm пред мене.", "R03");
floor.focus(q.get("focus"));
Object.assign(window, { floor, renderer, state });
const frame = () => {
  floor.update(state, d, freeze === null ? performance.now() : l.started_at + Number(freeze));
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
};
frame();
