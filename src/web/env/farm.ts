// An apple orchard on a floating block of ground: three rows of slender spindles on wire, and a strip of grass around.
// True metres throughout; src/web/scale.ts shrinks the whole group, so only the shadow camera needs ctx.unit.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { EnvironmentLoader } from "../contracts.ts";
import type { Obstacle, WorldEntity } from "../../sim/world.ts";
import { disposeTree } from "./room.ts";
import type { SimState } from "../../sim/sim.ts";

const GRASS = "#79866b", MOWN = "#879374", EARTH = "#8a7b62";
/** Grass around the farm, and how deep the cut through the ground shows. */
const PAD = 1.3, DEPTH = 1.5;
const GREENS = ["#4a7443", "#58844b", "#689356", "#7ba263"];
const WET = new THREE.Color("#2b6b63"); // blue stone, dulled: a wet leaf, not teal paint
const APPLE = "#c8323a", STRAW = "#d9a521", WHITE = "#fbfcfb";
const TAU = Math.PI * 2;

/** Deterministic jitter: the same orchard every reload. */
const rnd = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

const texture = (w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture => {
  const el = document.createElement("canvas");
  [el.width, el.height] = [w, h];
  draw(el.getContext("2d")!);
  const t = new THREE.CanvasTexture(el);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

const lambert = (color: string, opacity = 1) =>
  new THREE.MeshLambertMaterial({ color, ...(opacity < 1 ? { transparent: true, opacity, depthWrite: false } : {}) });

/** Grass, the mown alleys, the bare strip under each row and the wheel tracks on the headland. */
function groundPlan(size: { x: number; y: number }, rows: readonly Obstacle[]): THREE.Group {
  const g = new THREE.Group();
  const blotch = texture(256, 256, (c) => {
    c.fillStyle = "#f2f2f2";
    c.fillRect(0, 0, 256, 256);
    const r = rnd(7);
    for (let i = 0; i < 90; i++) {
      const x = r() * 256, y = r() * 256, rad = 14 + r() * 46;
      const grad = c.createRadialGradient(x, y, 0, x, y, rad);
      const v = r() < 0.5 ? 228 : 255;
      grad.addColorStop(0, "rgba(" + v + "," + v + "," + v + ",0.35)");
      grad.addColorStop(1, "rgba(" + v + "," + v + "," + v + ",0)");
      c.fillStyle = grad;
      c.beginPath();
      c.arc(x, y, rad, 0, TAU);
      c.fill();
    }
  });
  blotch.wrapS = blotch.wrapT = THREE.RepeatWrapping;
  const w = size.x + 2 * PAD, d = size.y + 2 * PAD, mid = [size.x / 2, size.y / 2] as const;
  const top = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshLambertMaterial({ color: GRASS, map: blotch }));
  top.position.set(...mid, -0.03);
  top.receiveShadow = true;
  // The cut sides: turf, dark topsoil, subsoil with stones.
  const soil = texture(1024, 128, (c) => {
    const r = rnd(5);
    for (const [y, tone] of [[0, "#6f7d60"], [10, "#5d4c3c"], [48, "#8a7458"], [100, "#a08b6d"]] as const) {
      c.fillStyle = tone;
      c.beginPath();
      c.moveTo(0, 128);
      for (let x = 0; x <= 1024; x += 8) c.lineTo(x, y && y + Math.sin((x / 1024) * TAU * 5 + y) * 3 + Math.sin((x / 1024) * TAU * 17) * 1.5);
      c.lineTo(1024, 128);
      c.fill();
    }
    for (let i = 0; i < 130; i++) {
      c.fillStyle = r() < 0.5 ? "rgba(255,245,225,0.22)" : "rgba(40,28,18,0.2)";
      c.beginPath();
      c.ellipse(r() * 1024, 34 + r() * 90, 2 + r() * 6, 1.5 + r() * 3, r() * 3, 0, TAU);
      c.fill();
    }
  });
  soil.wrapS = THREE.RepeatWrapping;
  soil.anisotropy = 8;
  const sides = ([[w, 0, -d / 2, 0], [d, w / 2, 0, 1], [w, 0, d / 2, 2], [d, -w / 2, 0, 3]] as const).map(([len, x, y, turn]) => {
    const geo = new THREE.PlaneGeometry(len, DEPTH), uv = geo.attributes["uv"] as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (uv.getX(i) * len) / 12);
    return geo.rotateX(Math.PI / 2).rotateZ((turn * Math.PI) / 2).translate(mid[0] + x, mid[1] + y, -0.03 - DEPTH / 2);
  });
  const cut = new THREE.Mesh(mergeGeometries(sides), new THREE.MeshLambertMaterial({ map: soil }));
  // It floats: a soft shadow well below it.
  const soft = texture(256, 256, (c) => {
    const grad = c.createRadialGradient(128, 128, 20, 128, 128, 128);
    grad.addColorStop(0, "rgba(30,58,43,0.34)");
    grad.addColorStop(1, "rgba(30,58,43,0)");
    c.fillStyle = grad;
    c.fillRect(0, 0, 256, 256);
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.45, d * 1.45), new THREE.MeshBasicMaterial({ map: soft, transparent: true, depthWrite: false, toneMapped: false }));
  shadow.position.set(...mid, -DEPTH - 1.6);
  shadow.renderOrder = -10;
  g.add(top, cut, shadow);

  const flat = (parts: THREE.BufferGeometry[], color: string, z: number, opacity = 1) => {
    const m = new THREE.Mesh(mergeGeometries(parts), lambert(color, opacity));
    m.position.z = z;
    m.receiveShadow = opacity === 1;
    g.add(m);
  };
  const alleys = [1.75, 5.25, 8.75, 12.25].map((x) => new THREE.PlaneGeometry(2.3, 11.4).translate(x, size.y / 2 - 0.5, 0));
  flat(alleys, MOWN, -0.025);
  flat(rows.map((o) => new THREE.PlaneGeometry(1.0, o.d + 0.6).translate(o.x, o.y, 0)), EARTH, -0.02);
  const tracks = [1.35, 2.05].map((y) => new THREE.PlaneGeometry(13.6, 0.24).translate(size.x / 2, y, 0));
  flat(tracks, "#7a6c55", -0.015, 0.5);
  return g;
}

/** Tufts in the strip of grass around the farm, where the robot never drives, and four stakes. */
function edge(size: { x: number; y: number }): THREE.Group {
  const g = new THREE.Group(), r = rnd(31), d = new THREE.Object3D(), c = new THREE.Color();
  const tuft = new THREE.InstancedMesh(new THREE.ConeGeometry(0.022, 0.2, 3).rotateX(Math.PI / 2).translate(0, 0, 0.1), new THREE.MeshLambertMaterial(), 5200);
  for (let i = 0; i < tuft.count; i++) {
    let x = 0, y = 0;
    do [x, y] = [-PAD + 0.05 + r() * (size.x + 2 * PAD - 0.1), -PAD + 0.05 + r() * (size.y + 2 * PAD - 0.1)];
    while (x > 0.5 && x < size.x - 0.5 && y > 0.5 && y < size.y - 0.4);
    d.position.set(x, y, -0.03);
    d.rotation.set(r() * 0.7 - 0.35, r() * 0.7 - 0.35, r() * TAU);
    d.scale.set(1, 1, 0.5 + r() * 0.9);
    d.updateMatrix();
    tuft.setMatrixAt(i, d.matrix);
    tuft.setColorAt(i, c.setHSL(0.23 + r() * 0.06, 0.2 + r() * 0.1, 0.36 + r() * 0.14));
  }
  g.add(tuft);

  // The demo plot is marked, not fenced: four stakes just outside the geofence.
  const stakes = [[0.8, 0.8], [13.2, 0.8], [0.8, 11.8], [13.2, 11.8]].map(([x, y]) =>
    new THREE.BoxGeometry(0.07, 0.07, 0.55).translate(x!, y!, 0.27));
  const posts = new THREE.Mesh(mergeGeometries(stakes), new THREE.MeshLambertMaterial({ color: WHITE }));
  posts.castShadow = true;
  g.add(posts);
  return g;
}

/** Late afternoon from the west, plus sky light. The shadow camera is not scaled with the group. */
function sunlight(size: { x: number; y: number }, unit: number): THREE.Group {
  const sun = new THREE.DirectionalLight("#ffe7bf", 2.3);
  sun.target.position.set(size.x / 2, size.y / 2, 0);
  sun.position.set(size.x / 2 - 16, size.y / 2 - 7, 11);
  sun.castShadow = true;
  const reach = 11 / unit;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1 / unit, far: 44 / unit });
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 3;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.01;
  const sky = new THREE.HemisphereLight("#dbe8f2", "#6a7850", 1.5);
  sky.position.set(0, 0, 1);
  return new THREE.Group().add(sun, sun.target, sky);
}

type Foliage = { mesh: THREE.InstancedMesh; per: number; base: THREE.Color[] };
type Row = { id: string; n: number; amt: number[]; t: number; leaves: Foliage[]; flag: THREE.Mesh };

/** A white-and-straw delta trap: open ends, a sticky floor with the moths that flew in, a number on the south panel. */
function deltaTrap(no: number, moths: number): { group: THREE.Group; flag: THREE.Mesh } {
  const g = new THREE.Group(), inner = new THREE.Group();
  inner.rotation.z = Math.PI / 2; // the open ends face south and north, so the sticky floor can be read from the alley
  g.rotation.x = 0.3; // and it is tipped towards a camera that stands due south at 1.25 m
  const slope = 0.866; // apex 0.2 m over a 0.34 m floor
  const roof = mergeGeometries([
    new THREE.PlaneGeometry(0.3, 0.262).rotateX(slope).translate(0, -0.085, 0.1),
    new THREE.PlaneGeometry(0.3, 0.262).rotateX(-slope).translate(0, 0.085, 0.1),
    new THREE.BoxGeometry(0.008, 0.008, 0.95).translate(0, 0, 0.67),
  ]);
  const shell = new THREE.Mesh(roof, new THREE.MeshStandardMaterial({ color: WHITE, roughness: 0.75, side: THREE.DoubleSide }));
  shell.castShadow = true;
  const sticky = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.4), new THREE.MeshBasicMaterial({
    map: texture(128, 150, (c) => {
      c.fillStyle = "#f6f3ea";
      c.fillRect(0, 0, 128, 150);
      c.fillStyle = STRAW;
      c.fillRect(0, 0, 128, 32);
      c.fillStyle = "#1e3a2b";
      c.font = "bold 22px system-ui, sans-serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("ЗАМКА " + no, 64, 17);
      const r = rnd(moths * 17 + no);
      c.fillStyle = "#2b2a26";
      for (let i = 0; i < moths; i++) {
        const x = 18 + r() * 92, y = 48 + r() * 88, a = r() * TAU;
        c.save();
        c.translate(x, y);
        c.rotate(a);
        for (const s of [-1, 1]) {
          c.beginPath();
          c.ellipse(s * 4, 0, 5.5, 2.6, s * 0.5, 0, TAU);
          c.fill();
        }
        c.restore();
      }
    }),
    side: THREE.DoubleSide, toneMapped: false,
  }));
  // Read: straw under the threshold, apple red at or over it.
  const flag = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.016, 6, 16).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: STRAW, roughness: 0.5 }));
  flag.position.set(0, 0, 0.31);
  flag.visible = false;
  inner.add(shell, sticky);
  g.add(inner, flag);
  return { group: g, flag };
}

/** One row: slender spindles on three wires, with the row's trap hanging on its south end. */
function rowSkin(o: Obstacle, trap: WorldEntity | undefined): { group: THREE.Group; row: Row } {
  const g = new THREE.Group();
  const n = o.trees ?? 7, step = o.d / n, r = rnd(Math.round(o.x * 97) + n);
  const d = new THREE.Object3D(), c = new THREE.Color();
  const at = (i: number) => -o.d / 2 + step * (i + 0.5);
  const radius = (t: number) => 0.12 + 0.46 * Math.pow(1 - t, 0.7);

  const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.06, 2.35, 6).rotateX(Math.PI / 2).translate(0, 0, 1.17), new THREE.MeshStandardMaterial({ color: "#6d5c48", roughness: 0.95 }), n);
  trunk.castShadow = true;
  for (let i = 0; i < n; i++) {
    d.position.set((r() - 0.5) * 0.06, at(i), 0);
    d.rotation.set(0, 0, r() * 0.4);
    d.scale.set(1, 1, 0.95 + r() * 0.12);
    d.updateMatrix();
    trunk.setMatrixAt(i, d.matrix);
  }

  // Foliage: a dark core of small clumps under many leaf cards whose normals point outward, so the light reads soft.
  const leafMap = texture(128, 128, (cv) => {
    for (let i = 0; i < 14; i++) {
      const x = 12 + r() * 104, y = 12 + r() * 104, l = 16 + r() * 16, a = r() * TAU;
      cv.save();
      cv.translate(x, y);
      cv.rotate(a);
      cv.fillStyle = ["#ffffff", "#dfe6da", "#c3cfbd"][Math.floor(r() * 3)]!; // shade only: the green comes from each card's tint
      cv.beginPath();
      cv.ellipse(0, 0, l, l * 0.42, 0, 0, TAU);
      cv.fill();
      cv.restore();
    }
  });
  const card = new THREE.MeshLambertMaterial({ map: leafMap, alphaTest: 0.45, side: THREE.DoubleSide });
  // A card seen from behind keeps its outward normal. three.js flips it, and half of the tree goes black.
  card.onBeforeCompile = (s) => void (s.fragmentShader = s.fragmentShader.replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal = normalize( vNormal );"));
  const leaves: Foliage[] = [];
  for (const [geo, per, mat] of [
    [new THREE.IcosahedronGeometry(0.1, 0), 14, new THREE.MeshLambertMaterial({ flatShading: true })],
    [new THREE.PlaneGeometry(0.24, 0.19), 120, card],
  ] as const) {
    const mesh = new THREE.InstancedMesh(geo, mat, n * per);
    mesh.castShadow = true;
    const base: THREE.Color[] = [];
    const aim = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < per; j++) {
        const t = Math.pow(r(), 0.8), a = r() * TAU, rad = radius(t) * (per > 100 ? 0.55 + 0.45 * r() : 0.2 + 0.5 * r());
        d.position.set(Math.cos(a) * rad + (r() - 0.5) * 0.05, at(i) + Math.sin(a) * rad * 0.8, 0.55 + t * 2.1);
        if (per > 100) {
          aim.set(Math.cos(a), Math.sin(a) * 0.8, 0.6 * r()).normalize().add(d.position);
          d.lookAt(aim);
          d.rotateZ(r() * TAU);
        } else d.rotation.set(r() * TAU, r() * TAU, r() * TAU);
        d.scale.setScalar(0.72 + r() * 0.55);
        d.updateMatrix();
        const k = i * per + j;
        mesh.setMatrixAt(k, d.matrix);
        base[k] = c.set(GREENS[Math.floor(r() * 4)]!).offsetHSL(0, (r() - 0.5) * 0.05, (r() - 0.5) * 0.05).clone();
        mesh.setColorAt(k, base[k]!);
      }
    }
    leaves.push({ mesh, per, base });
  }

  const apples = new THREE.InstancedMesh(new THREE.SphereGeometry(0.033, 7, 5), new THREE.MeshStandardMaterial({ color: APPLE, roughness: 0.42 }), n * 9);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 9; j++) {
      const t = 0.1 + r() * 0.7, a = r() * TAU, rad = radius(t) * 0.92;
      d.position.set(Math.cos(a) * rad, at(i) + Math.sin(a) * rad * 0.8, 0.7 + t * 1.8);
      d.updateMatrix();
      apples.setMatrixAt(i * 9 + j, d.matrix);
    }
  }

  const end = o.d / 2 - 0.05;
  const frame = new THREE.Mesh(mergeGeometries([
    new THREE.BoxGeometry(0.09, 0.09, 2.7).translate(0, -end, 1.35),
    new THREE.BoxGeometry(0.09, 0.09, 2.7).translate(0, end, 1.35),
    ...[0.75, 1.5, 2.25].map((z) => new THREE.BoxGeometry(0.012, 2 * end, 0.012).translate(0, 0, z)),
  ]), new THREE.MeshStandardMaterial({ color: "#9e9382", roughness: 0.8 }));
  frame.castShadow = true;
  g.add(trunk, leaves[0]!.mesh, leaves[1]!.mesh, apples, frame);

  const t = deltaTrap(Number(trap?.id.match(/\d+/)?.[0] ?? 1), trap?.trap?.moths ?? 0);
  t.group.position.set(0, -o.d / 2 - 0.15, 1.26); // the camera stands 1.3 m south at 1.25 m and looks at the number
  g.add(t.group);
  return { group: g, row: { id: o.id, n, amt: Array(n).fill(0), t: 0, leaves, flag: t.flag } };
}

/** Lanes, ends, traps and base: quiet ground marks, drawn around 0,0 because the viewport places them. */
function marker(e: WorldEntity): THREE.Object3D {
  const rad = Math.max(0.2, e.radius_m ?? 0.3);
  const geo = mergeGeometries([new THREE.RingGeometry(rad - 0.025, rad, 32), new THREE.CircleGeometry(0.04, 12)]);
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: e.color, transparent: true, opacity: 0.42, depthWrite: false, toneMapped: false }));
  m.position.z = 0.002;
  return m;
}

const load: EnvironmentLoader = async ({ world, unit = 1 }) => {
  const size = world.size_m;
  const rows = new Map<string, Row>();
  const skins: THREE.Object3D[] = [];
  const group = new THREE.Group().add(groundPlan(size, world.obstacles.filter((o) => o.trees)), edge(size), sunlight(size, unit));
  const tint = new THREE.Color();

  const sync = (s: SimState, now: number): boolean => {
    let moving = false;
    for (const row of rows.values()) {
      const wet = s.field?.wet[row.id] ?? [];
      const k = row.t ? 1 - Math.exp(-Math.min(80, now - row.t) / 320) : 1;
      row.t = now;
      for (let i = 0; i < row.n; i++) {
        const want = wet[i] ? 1 : 0;
        if (row.amt[i] === want) continue;
        const next = Math.abs(want - row.amt[i]!) < 0.01 ? want : row.amt[i]! + (want - row.amt[i]!) * k;
        row.amt[i] = next;
        moving ||= next !== want;
        for (const f of row.leaves) {
          for (let j = 0; j < f.per; j++) {
            const at = i * f.per + j;
            f.mesh.setColorAt(at, tint.copy(f.base[at]!).lerp(WET, next * 0.42));
          }
          f.mesh.instanceColor!.needsUpdate = true;
        }
      }
      const count = s.field?.counts[row.id];
      row.flag.visible = count !== undefined;
      if (count !== undefined) (row.flag.material as THREE.MeshStandardMaterial).color.set(count >= (s.field?.conditions.threshold ?? 5) ? APPLE : STRAW);
    }
    return moving;
  };

  return {
    group,
    height: 3.2, // a field, not a room: no grid
    skin: (o) => {
      if (!o.trees) return null;
      const made = rowSkin(o, world.entities.find((e) => e.trap?.row === o.id));
      rows.set(o.id, made.row);
      skins.push(made.group);
      return made.group;
    },
    entity: marker,
    sync,
    update: () => false,
    background: ["#d5e1dc", "#f3f7f5"],
    home: { position: [-5.0, -13.0, 13.0], target: [7.0, 6.3, 0.5] },
    chase: { az: -108, pol: 60, h: 15, z: 0 },
    paper: "paper-field",
    dispose: () => {
      for (const o of [group, ...skins]) disposeTree(o);
      rows.clear();
    },
  };
};
export default load;
