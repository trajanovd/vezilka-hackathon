// A Macedonian primary-school classroom as an architect's section model. The room itself is modelled and
// lit in Blender (art/classroom.py); what can be moved is built here, so it fits whatever size the world file gives.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { EnvironmentLoader } from "../contracts.ts";
import type { Obstacle } from "../../sim/world.ts";
import { cutaway, daylight, disposeTree, slab } from "./room.ts";

const FILES = "/env/classroom/";
const HEIGHT = 2.4; // H in art/classroom.py
const SUN = new THREE.Vector3(-0.8, 0.28, 0.55).normalize(); // TO_SUN there
const FRAME = "#4d7767", TOP = "#ddd8cb", PLY = "#b9ab92", WOOD = "#c9b894";

/** Boxes and tubes in one geometry with vertex colours: one draw call for a piece of furniture. */
function furniture(build: (k: { box: (c: string, w: number, d: number, h: number, x: number, y: number, z: number) => void; tube: (c: string, r: number, ...p: [number, number, number][]) => void }) => void): THREE.Object3D {
  const parts: THREE.BufferGeometry[] = [], edges: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, c: string) => {
    const { r, g: gr, b } = new THREE.Color(c);
    const n = g.attributes.position!.count;
    g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(Array.from({ length: n }, () => [r, gr, b]).flat()), 3));
    parts.push(g.toNonIndexed());
  };
  build({
    box(c, w, d, h, x, y, z) {
      const g = new THREE.BoxGeometry(w, d, h).translate(x, y, z);
      edges.push(new THREE.EdgesGeometry(g));
      add(g, c);
    },
    tube(c, r, ...p) {
      const path = new THREE.CurvePath<THREE.Vector3>();
      const v = p.map((q) => new THREE.Vector3(...q));
      // Bent steel tube: every inner corner is a short bend.
      let from = v[0]!;
      for (let i = 1; i < v.length; i++) {
        const here = v[i]!, next = v[i + 1];
        if (!next) { path.add(new THREE.LineCurve3(from, here)); break; }
        const bend = Math.min(0.045, here.distanceTo(v[i - 1]!) / 2, here.distanceTo(next) / 2);
        const a = here.clone().lerp(v[i - 1]!, bend / here.distanceTo(v[i - 1]!)), b = here.clone().lerp(next, bend / here.distanceTo(next));
        path.add(new THREE.LineCurve3(from, a));
        path.add(new THREE.QuadraticBezierCurve3(a, here, b));
        from = b;
      }
      add(new THREE.TubeGeometry(path, 24 * v.length, r, 8), c);
    },
  });
  const mesh = new THREE.Mesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62 }));
  mesh.castShadow = mesh.receiveShadow = true;
  const lines = new THREE.LineSegments(mergeGeometries(edges), new THREE.LineBasicMaterial({ color: "#1a232e", transparent: true, opacity: 0.45 }));
  return new THREE.Group().add(mesh, lines);
}

/** The two-seat school desk: green steel tube, a pale top with a pencil groove, a shelf for the bag. */
const desk = ({ w, d, h }: Obstacle) => furniture(({ box, tube }) => {
  const r = 0.013, x = w / 2 - 0.07, y = d / 2 - r, top = h - 0.026;
  box(TOP, w, d, 0.02, 0, 0, h - 0.01);
  box(PLY, w - 0.004, d - 0.004, 0.012, 0, 0, h - 0.026);
  box("#a79b84", w * 0.82, 0.016, 0.0016, 0, d / 2 - 0.045, h);
  for (const s of [-1, 1]) {
    tube(FRAME, r, [s * x, -y + 0.03, top], [s * x, -y, r], [s * x, y, r], [s * x, y - 0.03, top]);
    tube(FRAME, r * 0.8, [s * x, -y + 0.02, h * 0.72], [s * x, y - 0.02, h * 0.72]);
  }
  tube(FRAME, r, [-x, y - 0.014, h * 0.4], [x, y - 0.014, h * 0.4]);
  box(PLY, 2 * x - 0.02, d * 0.62, 0.01, 0, 0.02, h * 0.72);
  // An open notebook and a pencil, so the box reads as a pupil's place.
  box("#f7f9fb", 0.2, 0.14, 0.004, -w * 0.22, -d * 0.08, h + 0.002);
  box("#7f97ad", 0.206, 0.146, 0.002, -w * 0.22, -d * 0.08, h + 0.0005);
  box("#5b7083", 0.15, 0.2, 0.012, w * 0.26, -d * 0.05, h + 0.006);
  tube("#3c5c8a", 0.0035, [-w * 0.06, -d * 0.2, h + 0.004], [-w * 0.02, d * 0.1, h + 0.004]);
});

/** A small chair: the same tube, a wooden seat and back. Faces -y. */
const chair = ({ w, d, h }: Obstacle) => furniture(({ box, tube }) => {
  const r = 0.011, x = w / 2 - 0.03, y = d / 2 - r, seat = h * 0.54;
  for (const s of [-1, 1]) {
    tube(FRAME, r, [s * x, -y, r], [s * x, -y + 0.03, seat - 0.015], [s * x, y - 0.06, seat - 0.015], [s * x, y - 0.01, h - 0.02]);
    tube(FRAME, r, [s * x, y - 0.06, seat - 0.02], [s * x, y, r]);
    tube(FRAME, r * 0.8, [s * x, -y + 0.012, seat * 0.35], [s * x, y - 0.02, seat * 0.35]);
  }
  tube(FRAME, r * 0.8, [-x, y - 0.02, seat * 0.35], [x, y - 0.02, seat * 0.35]);
  box(WOOD, w - 0.02, d * 0.84, 0.016, 0, -d * 0.06, seat);
  box(WOOD, w - 0.03, 0.014, h * 0.2, 0, y - 0.03, h - h * 0.12);
});

const load: EnvironmentLoader = async ({ world: { size_m: size }, renderer }) => {
  const textures = new THREE.TextureLoader();
  const baked = async (name: string) => {
    const map = await textures.loadAsync(`${FILES}${name}.webp`);
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false; // glTF's convention
    map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return new THREE.MeshBasicMaterial({ map, toneMapped: false });
  };
  const [room, n, s, w, e, katedra, floor] = await Promise.all([new GLTFLoader().loadAsync(FILES + "room.glb"), ...["n", "s", "w", "e", "desk", "floor"].map(baked)] as const);
  const glass = new THREE.MeshBasicMaterial({ color: "#e9f3fa", transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
  const looks: Record<string, THREE.Material> = { n: n!, s: s!, w: w!, e: e!, desk: katedra!, floor: floor!, glass };
  room.scene.traverse((o) => {
    if (o instanceof THREE.Mesh) o.material = looks[o.name] ?? o.material;
  });
  room.scene.getObjectByName("floor")!.position.z = -0.001;
  const walls = cutaway(size, HEIGHT, { n: [n!], s: [s!], w: [w!, glass], e: [e!] }, renderer);
  const group = new THREE.Group().add(room.scene, walls.caps, slab(size, "#cfc4ab"), daylight(size, SUN));
  return {
    group,
    skin: (o) => (/клупа|desk/i.test(o.name_mk + o.id) ? desk(o) : /стол|chair/i.test(o.name_mk + o.id) ? chair(o) : null),
    update: walls.update,
    background: ["#dbe4ec", "#f5f8fa"],
    home: { position: [5.1, -4.9, 5.3], target: [1.95, 1.5, 0.55] },
    paper: "paper-squared",
    dispose: () => disposeTree(group),
  };
};
export default load;
