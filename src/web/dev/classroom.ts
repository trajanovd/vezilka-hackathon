import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { environment } from "../env/index.ts";
import { loadPack, loadWorld } from "./fixture.ts";
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const q = new URLSearchParams(location.search);
const [pack, world] = await Promise.all([loadPack(), loadWorld()]);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
const env = await environment(q.get("env") ?? world.id)({ world, pack, renderer, invalidate() {} });
document.body.style.background = `linear-gradient(${env.background[0]}, ${env.background[1]})`;
scene.add(env.group);
for (const o of world.obstacles) {
  const s = env.skin(o) ?? new THREE.Mesh(new THREE.BoxGeometry(o.w, o.d, o.h).translate(0, 0, o.h / 2), new THREE.MeshLambertMaterial({ color: o.color }));
  s.position.set(o.x, o.y, 0);
  s.rotation.z = THREE.MathUtils.degToRad(o.heading_deg);
  scene.add(s);
}
for (const e of world.entities) {
  if (e.size_m) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(e.size_m, e.size_m, e.size_m), new THREE.MeshStandardMaterial({ color: e.color }));
    m.position.set(e.x, e.y, e.size_m / 2); m.castShadow = true; scene.add(m);
  } else {
    const m = new THREE.Mesh(new THREE.CircleGeometry(e.radius_m, 64), new THREE.MeshBasicMaterial({ color: e.color, transparent: true, opacity: 0.55, toneMapped: false }));
    m.position.set(e.x, e.y, 0.002); scene.add(m);
  }
}
// A stand-in of the robot's size and colour, to judge how the room treats it.
const bot = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.3, 0.14), new THREE.MeshStandardMaterial({ color: "#F2B134", roughness: 0.6 }));
bot.position.set(0.5, 0.5, 0.09); bot.castShadow = true; scene.add(bot);
let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.05, 60);
const aim = new THREE.Vector3(...env.home.target);
camera.position.set(...env.home.position);
if (q.get("view") === "top") {
  const h = 2.1, w = (h * innerWidth) / innerHeight;
  camera = new THREE.OrthographicCamera(-w, w, h, -h, 0.1, 40);
  camera.up.set(0, 1, 0); camera.position.set(2, 1.5, 10); aim.set(2, 1.5, 0);
}
const cam = q.get("cam")?.split(",").map(Number);
if (cam) { camera.position.set(cam[0]!, cam[1]!, cam[2]!); aim.set(cam[3]!, cam[4]!, cam[5]!); }
if (q.get("fov")) { (camera as THREE.PerspectiveCamera).fov = Number(q.get("fov")); camera.updateProjectionMatrix(); }
camera.lookAt(aim);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(aim);
const eye = new THREE.PerspectiveCamera(60, 4 / 3, 0.02, 20);
Object.assign(window, { go: (x: number, y: number, z: number) => camera.position.set(x, y, z), env, renderer });
renderer.setAnimationLoop((now) => {
  controls.update();
  if (q.has("eye")) { env.update(eye, now); }
  env.update(camera, now);
  renderer.render(scene, camera);
  document.title = `${renderer.info.render.calls} calls ${renderer.info.render.triangles} tris`;
});
