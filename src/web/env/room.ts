// What every room shares: the cut-away walls, the section through the floor slab, and the light that
// falls on whatever moves. A world that is not a room (a field, a substation) can still use slab() and daylight().
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export const WALL = 0.16;
export const CURB = 0.1;
/** The cut faces: dark enough to read as a section, lighter than the ink of the plan drawn on the floor. */
export const INK = "#374553";
export type Side = "n" | "s" | "w" | "e";
type Size = { x: number; y: number };

/** One sun with one shadow map, and sky light. The sun comes from where the baked one does, so shadows agree. */
export function daylight(size: Size, toSun: THREE.Vector3, shadow = 0.2): THREE.Group {
  const g = new THREE.Group();
  const sun = new THREE.DirectionalLight("#fff6e6", 1.9);
  const reach = Math.hypot(size.x, size.y) / 2 + 0.2;
  sun.target.position.set(size.x / 2, size.y / 2, 0);
  sun.position.copy(sun.target.position).addScaledVector(toSun, 6);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 12 });
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 4;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.008;
  const sky = new THREE.HemisphereLight("#eef3f8", "#d2cdc0", 2.1);
  sky.position.set(0, 0, 1);
  const catcher = new THREE.Mesh(new THREE.PlaneGeometry(size.x, size.y), new THREE.ShadowMaterial({ color: "#1b2740", opacity: shadow, depthWrite: false }));
  catcher.position.set(size.x / 2, size.y / 2, 0.0005);
  catcher.receiveShadow = true;
  g.add(sun, sun.target, sky, catcher);
  return g;
}

const canvas = (w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture => {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  draw(el.getContext("2d")!);
  const t = new THREE.CanvasTexture(el);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

const SLAB = 0.18;
/** The floor as a section drawing shows it: finish, screed, hatched concrete; standing on the table with a soft shadow. */
export function slab(size: Size, finish: string): THREE.Group {
  const g = new THREE.Group();
  const px = 128;
  const section = canvas(px, px, (c) => {
    c.fillStyle = "#dfe4e9";
    c.fillRect(0, 0, px, px);
    c.strokeStyle = INK;
    c.lineWidth = 2;
    for (let x = -px; x < px * 2; x += 16) {
      c.beginPath();
      c.moveTo(x, px);
      c.lineTo(x + px, 0);
      c.stroke();
    }
    c.fillStyle = "#f3f5f7";
    c.fillRect(0, 12, px, 22);
    c.fillStyle = finish;
    c.fillRect(0, 0, px, 12);
    c.fillStyle = INK;
    for (const [y, h] of [[0, 3], [11, 2], [33, 3], [px - 5, 5]] as const) c.fillRect(0, y, px, h);
  });
  section.wrapS = THREE.RepeatWrapping;
  section.anisotropy = 8;
  const w = size.x + 2 * WALL, d = size.y + 2 * WALL;
  const sides: THREE.BufferGeometry[] = [];
  for (const [len, x, y, turn] of [[w, 0, -d / 2, 0], [d, w / 2, 0, 1], [w, 0, d / 2, 2], [d, -w / 2, 0, 3]] as const) {
    const geo = new THREE.PlaneGeometry(len, SLAB);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (uv.getX(i) * len) / SLAB);
    sides.push(geo.rotateX(Math.PI / 2).rotateZ((turn * Math.PI) / 2).translate(size.x / 2 + x, size.y / 2 + y, -SLAB / 2));
  }
  g.add(new THREE.Mesh(mergeGeometries(sides), new THREE.MeshBasicMaterial({ map: section, toneMapped: false })));
  const soft = canvas(256, 256, (c) => {
    c.shadowColor = "rgba(27,39,64,0.55)";
    c.shadowBlur = 34;
    c.shadowOffsetX = 1000;
    c.fillRect(58 - 1000, 58, 140, 140);
  });
  const table = new THREE.Mesh(new THREE.PlaneGeometry((w * 256) / 140, (d * 256) / 140), new THREE.MeshBasicMaterial({ map: soft, transparent: true, depthWrite: false, toneMapped: false }));
  table.position.set(size.x / 2 + 0.06, size.y / 2 - 0.06, -SLAB - 0.002);
  table.renderOrder = -10;
  g.add(table);
  return g;
}

/**
 * Walls that stand between the camera and the floor sink to a curb, as if the architect moved the section plane down.
 * Everything above the plane is clipped, decor included, and the cut face is always inked.
 */
export function cutaway(size: Size, height: number, walls: Record<Side, THREE.Material[]>, renderer: THREE.WebGLRenderer) {
  renderer.localClippingEnabled = true;
  const sides = ["n", "s", "w", "e"] as const;
  const caps = new THREE.Group();
  const ink = new THREE.MeshBasicMaterial({ color: INK, toneMapped: false });
  const parts = sides.map((s) => {
    const along = s === "n" || s === "s";
    const cap = new THREE.Mesh(new THREE.PlaneGeometry(along ? size.x + 2 * WALL : WALL, along ? WALL : size.y), ink);
    cap.position.set(
      along ? size.x / 2 : s === "w" ? -WALL / 2 : size.x + WALL / 2,
      along ? (s === "s" ? -WALL / 2 : size.y + WALL / 2) : size.y / 2, height);
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), height);
    for (const m of walls[s]) m.clippingPlanes = [plane];
    // Where a lowered neighbour leaves this wall's end or corner open, that is a cut face too.
    const open = new THREE.MeshBasicMaterial({ color: INK, toneMapped: false, side: THREE.DoubleSide, clippingPlanes: [plane] });
    const y = s === "s" ? 0 : size.y, x = s === "w" ? -WALL / 2 : size.x + WALL / 2;
    const ends = (along ? [[-WALL / 2, y], [size.x + WALL / 2, y]] : [[x, 0], [x, size.y]]).map(([ex, ey]) =>
      new THREE.PlaneGeometry(WALL, height).rotateX(Math.PI / 2).translate(ex!, ey!, height / 2));
    caps.add(cap, new THREE.Mesh(mergeGeometries(ends), open));
    return { s, cap, plane };
  });
  const behind = (s: Side, p: THREE.Vector3) =>
    s === "n" ? p.y > size.y + WALL : s === "s" ? p.y < -WALL : s === "w" ? p.x < -WALL : p.x > size.x + WALL;
  // Each camera keeps its own cut, so a frame drawn from the robot's eye does not disturb the person's view.
  const seen = new WeakMap<THREE.Camera, { t: number; h: number[] }>();
  const at = new THREE.Vector3();
  return {
    caps,
    update(camera: THREE.Camera, now: number): boolean {
      camera.getWorldPosition(at);
      const want = parts.map((p) => (behind(p.s, at) ? CURB : height));
      const was = seen.get(camera);
      const k = was ? 1 - Math.exp(-Math.min(50, now - was.t) / 75) : 1;
      const h = want.map((w, i) => {
        const next = was ? was.h[i]! + (w - was.h[i]!) * k : w;
        return Math.abs(next - w) < 0.004 ? w : next;
      });
      seen.set(camera, { t: now, h });
      parts.forEach((p, i) => {
        p.plane.constant = h[i]!;
        p.cap.position.z = h[i]! + 0.0005;
      });
      return h.some((v, i) => v !== want[i]);
    },
  };
}

export function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    for (const mat of [m.material].flat()) {
      (mat as THREE.MeshBasicMaterial | undefined)?.map?.dispose();
      mat?.dispose();
    }
    (o as THREE.DirectionalLight).shadow?.dispose?.();
  });
}
