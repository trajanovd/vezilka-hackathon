/// <reference types="vite/client" />
import "./viewport.css";
import {
  Box3, BoxGeometry, BufferAttribute, CanvasTexture, CircleGeometry, Color, ConeGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, MOUSE, NeutralToneMapping, OrthographicCamera, PCFShadowMap,
  PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator, Raycaster, RingGeometry, Scene, ShaderMaterial, Shape, ShapeGeometry,
  SRGBColorSpace, TOUCH, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget,
  type BufferGeometry, type Object3D,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Head, Image, Pack, Pose } from "../core/types.ts";
import type { SimState } from "../sim/sim.ts";
import type { Obstacle, World, WorldEntity } from "../sim/world.ts";
import type { Environment, FloorDrawing, RobotModel, ViewName, Viewport, ViewportDeps } from "./contracts.ts";
import { icon } from "./icons.ts";
import { metres } from "./scale.ts";
import { createViewCube } from "./viewcube.ts";

const INK = "#1a232e", SELECT = "#1565e0", HOVER = "#ef8a1f", AXIS = { x: "#d9363e", y: "#2e9e5b", z: "#2f6fde" };
const FOV = 32;
/** Narrow enough that handing over to the orthographic camera cannot be seen. */
const FLAT_FOV = 2;
const DEG = Math.PI / 180;
const VIEW_MS = 300;
const SNAP_M = 0.05, SNAP_DEG = 15;
/** Layer for whatever is outlined: drawn once more as a flat mask. */
const OUTLINED = 5;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const turn = (from: number, to: number) => ((((to - from + 180) % 360) + 360) % 360) - 180;
const snap = (v: number, step: number) => Math.round(v / step) * step;

/** Where a camera stands: looking at x, y, z from az and pol, with h metres of the target plane filling the height. */
type Shot = { x: number; y: number; z: number; az: number; pol: number; h: number; fov: number };
type Place = { x: number; y: number; heading_deg: number };

// ---------------------------------------------------------------- materials and small geometry

/** A solid with its edges inked as CAD draws them: in the shader, so any bevel and any size stays one draw call. */
function inked(color: string, half: Vector3, bevel: number): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color, roughness: 0.72, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms["uHalf"] = { value: half };
    s.uniforms["uBevel"] = { value: bevel };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vAt;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvAt = position;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vAt; uniform vec3 uHalf; uniform float uBevel;")
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>
        vec3 gap = uHalf - abs(vAt);
        float lo = min(gap.x, min(gap.y, gap.z)), hi = max(gap.x, max(gap.y, gap.z));
        float edge = gap.x + gap.y + gap.z - lo - hi - uBevel * 0.3;
        float px = max(0.6 * length(fwidth(vAt)), 1e-6);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.102, 0.137, 0.180), 0.85 * (1.0 - smoothstep(0.7, 1.7, edge / px)));`);
  };
  return m;
}

function cube(size: number, color: string): Mesh {
  const bevel = size * 0.09;
  return new Mesh(new RoundedBoxGeometry(size, size, size, 3, bevel), inked(color, new Vector3(size / 2, size / 2, size / 2), bevel));
}

function plainBox(o: Obstacle): Object3D {
  const g = new Group(), m = new Mesh(new BoxGeometry(o.w, o.d, o.h), inked(o.color, new Vector3(o.w / 2, o.d / 2, o.h / 2), 0));
  m.position.z = o.h / 2;
  return g.add(m);
}

/** A marking painted on the floor: a thin wash of colour, a crisp ring, and its name along the near side. */
function zone(e: WorldEntity): Mesh {
  const N = 1024, r = N / 2, c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d")!;
  g.translate(r, r);
  const ring = (at: number, width: number, alpha: number) => {
    g.globalAlpha = alpha;
    g.lineWidth = width;
    g.beginPath();
    g.arc(0, 0, at, 0, Math.PI * 2);
    g.stroke();
  };
  g.fillStyle = g.strokeStyle = e.color;
  g.globalAlpha = 0.24;
  g.beginPath();
  g.arc(0, 0, r - 4, 0, Math.PI * 2);
  g.fill();
  ring(r - 18, 28, 1);
  ring(r * 0.52, 5, 0.75);
  const name = e.name_mk.toLocaleUpperCase("mk"), at = r * 0.665;
  let size = 148;
  const spaced = () => [...name].map((ch) => g.measureText(ch).width + size * 0.05);
  const font = () => (g.font = `600 ${size}px "IBM Plex Sans", sans-serif`);
  font();
  const room = at * 2.75, want = spaced().reduce((a, b) => a + b, 0);
  size = Math.min(size, (size * room) / want);
  font();
  const widths = spaced();
  let a = Math.PI / 2 + widths.reduce((x, y) => x + y, 0) / 2 / at;
  g.globalAlpha = 1;
  g.fillStyle = `#${new Color(e.color).lerp(new Color(INK), 0.45).getHexString()}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  [...name].forEach((ch, i) => {
    a -= widths[i]! / 2 / at;
    g.save();
    g.translate(Math.cos(a) * at, Math.sin(a) * at);
    g.rotate(a - Math.PI / 2);
    g.fillText(ch, 0, 0);
    g.restore();
    a -= widths[i]! / 2 / at;
  });
  const map = new CanvasTexture(c);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const m = new Mesh(new CircleGeometry(e.radius_m ?? 0.3, 72), new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.renderOrder = 2;
  return m;
}

const tint = (g: BufferGeometry, color: string) => {
  const c = new Color(color), n = g.getAttribute("position").count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  g.deleteAttribute("uv");
  return g.setAttribute("color", new BufferAttribute(a, 3));
};

/** X, Y and Z at the world origin, one draw call. */
function triad(): Mesh {
  const L = 0.3, arm = (color: string) => [tint(new CylinderGeometry(0.0045, 0.0045, L, 10).translate(0, L / 2, 0), color), tint(new ConeGeometry(0.014, 0.05, 16).translate(0, L + 0.02, 0), color)];
  const x = arm(AXIS.x).map((g) => g.rotateZ(-Math.PI / 2)), y = arm(AXIS.y), z = arm(AXIS.z).map((g) => g.rotateX(Math.PI / 2));
  const m = new Mesh(mergeGeometries([...x, ...y, ...z]), new MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  m.position.z = 0.006;
  return m;
}

/** 0.1 m and 0.5 m lines. Each axis fades out before its lines get closer than a few pixels, so it cannot moiré. */
function grid(world: World, inside: boolean): Mesh {
  const { x, y } = world.size_m, reach = inside ? 0 : 3;
  const m = new Mesh(
    new PlaneGeometry(x + 2 * reach, y + 2 * reach),
    new ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      uniforms: { uSize: { value: new Vector2(x, y) }, uInside: { value: inside ? 1 : 0 } },
      vertexShader: `varying vec2 vAt; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vAt = w.xy; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `varying vec2 vAt; uniform vec2 uSize; uniform float uInside;
        float lines(float cell, float px) {
          vec2 g = vAt / cell, w = fwidth(g), d = abs(fract(g - 0.5) - 0.5) / w;
          vec2 a = (1.0 - smoothstep(px - 0.5, px + 0.5, d)) * (1.0 - smoothstep(0.10, 0.28, w));
          return max(a.x, a.y);
        }
        void main() {
          vec2 out2 = max(max(-vAt, vAt - uSize), 0.0);
          float away = length(out2);
          if (uInside < 0.5 && away <= 0.0) discard;
          float a = max(lines(0.1, 0.5) * mix(0.16, 0.08, uInside), lines(0.5, 0.7) * mix(0.30, 0.20, uInside));
          a *= 1.0 - smoothstep(0.1, 2.4, away);
          gl_FragColor = vec4(0.36, 0.43, 0.51, a);
        }`,
    }),
  );
  m.position.set(x / 2, y / 2, 0.0015);
  m.renderOrder = 1;
  return m;
}

/** Arrows along X and Y and a ring to turn with, flat on the floor and always on top. Sized per selection. */
function gizmo() {
  const root = new Group();
  const flat = (g: BufferGeometry, color: string, kind: string, hit = false) => {
    const m = new Mesh(g, new MeshBasicMaterial({ color, toneMapped: false, transparent: true, depthTest: false, depthWrite: false, opacity: hit ? 0 : 1 }));
    m.renderOrder = 50;
    m.userData = { kind };
    root.add(m);
    return m;
  };
  const arrow = () => new ShapeGeometry(new Shape([[0, -0.035], [0.62, -0.035], [0.62, -0.14], [1, 0], [0.62, 0.14], [0.62, 0.035], [0, 0.035]].map(([x, y]) => new Vector2(x, y))));
  const parts = {
    x: [flat(arrow(), AXIS.x, "x"), flat(new PlaneGeometry(1.3, 0.5).translate(0.6, 0, 0), AXIS.x, "x", true)],
    y: [flat(arrow().rotateZ(Math.PI / 2), AXIS.y, "y"), flat(new PlaneGeometry(0.5, 1.3).translate(0, 0.6, 0), AXIS.y, "y", true)],
    ring: [flat(new RingGeometry(0.985, 1.015, 96), AXIS.z, "rot"), flat(new RingGeometry(0.88, 1.12, 48), AXIS.z, "rot", true)],
    knob: flat(new CircleGeometry(1, 32), AXIS.z, "rot"),
  };
  return {
    root,
    place(at: Place, radius: number, arm: number, turns: boolean) {
      root.position.set(at.x, at.y, 0.004);
      const start = radius + arm * 0.22;
      for (const m of parts.x) m.position.x = start;
      for (const m of parts.y) m.position.y = start;
      for (const m of [...parts.x, ...parts.y]) m.scale.setScalar(arm);
      for (const m of parts.ring) m.scale.setScalar(radius + arm * 0.1);
      const a = at.heading_deg * DEG, r = radius + arm * 0.1;
      parts.knob.scale.setScalar(arm * 0.11);
      // The handle sits at the back of the heading, clear of both arrows when the heading is 0.
      parts.knob.position.set(-Math.cos(a) * r, -Math.sin(a) * r, 0);
      for (const m of [...parts.ring, parts.knob]) m.visible = turns;
    },
    light(kind: string | null) {
      for (const m of root.children as Mesh<BufferGeometry, MeshBasicMaterial>[]) {
        if (m.material.opacity > 0) m.material.opacity = !kind || m.userData["kind"] === kind ? 1 : 0.35;
      }
    },
  };
}

/** The outline: whatever sits on the OUTLINED layer is drawn as a flat mask and its rim is composited on top. */
function outliner(renderer: WebGLRenderer) {
  const target = new WebGLRenderTarget(1, 1, { samples: 4 });
  const mask = { sel: new MeshBasicMaterial({ color: 0x00ff00, toneMapped: false }), hov: new MeshBasicMaterial({ color: 0xff0000, toneMapped: false }) };
  const rgb = (hex: string) => new Vector3(...new Color(hex).convertLinearToSRGB().toArray());
  const quad = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      uniforms: { uMask: { value: target.texture }, uStep: { value: new Vector2() }, uSel: { value: rgb(SELECT) }, uHov: { value: rgb(HOVER) } },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform sampler2D uMask; uniform vec2 uStep; uniform vec3 uSel; uniform vec3 uHov;
        void main() {
          vec2 here = texture2D(uMask, vUv).rg, rim = vec2(0.0);
          for (int i = 0; i < 16; i++) {
            float a = float(i) * 0.3926991;
            rim = max(rim, texture2D(uMask, vUv + vec2(cos(a), sin(a)) * uStep).rg);
          }
          rim *= 1.0 - here;
          gl_FragColor = rim.g > 0.02 ? vec4(uSel, rim.g) : vec4(uHov, rim.r);
        }`,
    }),
  );
  quad.frustumCulled = false;
  const size = new Vector2(), old = new Color();
  return {
    draw(scene: Scene, camera: PerspectiveCamera | OrthographicCamera, selected: Object3D | null, hovered: Object3D | null) {
      if (!selected && !hovered) return;
      renderer.getDrawingBufferSize(size);
      if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
      const { background, environment } = scene, layers = camera.layers.mask, shadows = renderer.shadowMap.autoUpdate;
      renderer.getClearColor(old);
      const alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
      scene.background = scene.environment = null;
      renderer.shadowMap.autoUpdate = renderer.autoClear = false;
      renderer.setClearColor(0, 0);
      renderer.setRenderTarget(target);
      renderer.clear();
      camera.layers.set(OUTLINED);
      for (const [o, m] of [[hovered, mask.hov], [selected, mask.sel]] as const) {
        if (!o) continue;
        o.traverse((c) => c.layers.enable(OUTLINED));
        scene.overrideMaterial = m;
        renderer.render(scene, camera);
        o.traverse((c) => c.layers.disable(OUTLINED));
      }
      scene.overrideMaterial = null;
      scene.background = background;
      scene.environment = environment;
      camera.layers.mask = layers;
      renderer.setRenderTarget(null);
      renderer.setClearColor(old, alpha);
      const px = 2 * renderer.getPixelRatio();
      quad.material.uniforms["uStep"]!.value.set(px / size.x, px / size.y);
      renderer.render(quad, camera);
      renderer.autoClear = auto;
      renderer.shadowMap.autoUpdate = shadows;
    },
  };
}

function backdrop([top, bottom]: [string, string]): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 256;
  const g = c.getContext("2d")!, fill = g.createLinearGradient(0, 0, 0, 256);
  fill.addColorStop(0, top);
  fill.addColorStop(1, bottom);
  g.fillStyle = fill;
  g.fillRect(0, 0, 4, 256);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

const free = (root: Object3D) =>
  root.traverse((o) => {
    const m = o as Mesh;
    m.geometry?.dispose();
    for (const x of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) {
      (x as MeshBasicMaterial).map?.dispose();
      x.dispose();
    }
  });

// ---------------------------------------------------------------- the viewport

export function createViewport(
  el: HTMLElement,
  deps: ViewportDeps,
  make: { robot: typeof import("./robot.ts").createRobot; floor: typeof import("./floor.ts").createFloor },
): Viewport {
  el.classList.add("vp");
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  // Neutral keeps a colour below the highlights exactly as written, which baked light and the tokens both need.
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.info.autoReset = false;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "3D поглед на сцената");
  el.append(canvas);
  const over = el.appendChild(document.createElement("div"));
  over.className = "vp-over";
  const tag = over.appendChild(document.createElement("div"));
  tag.className = "vp-tag";
  const dims = over.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
  dims.classList.add("vp-dims");
  const finder = over.appendChild(document.createElement("div"));
  finder.className = "vp-finder";
  finder.innerHTML = "<span>Очи на роботот</span>";
  const peep = over.appendChild(document.createElement("div"));
  peep.className = "vp-peek";
  peep.innerHTML = "<span>Камера во живо</span>";

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentRotation.x = Math.PI / 2;
  scene.environmentIntensity = 0.3;
  pmrem.dispose();

  const persp = new PerspectiveCamera(FOV, 1, 0.05, 60), ortho = new OrthographicCamera(-1, 1, 1, -1, 0.1, 60), eye = new PerspectiveCamera(48, 4 / 3, 0.02, 30);
  let camera: PerspectiveCamera | OrthographicCamera = persp;
  const controls = new OrbitControls<PerspectiveCamera | OrthographicCamera>(persp, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.14, zoomToCursor: true, zoomSpeed: 1.6, rotateSpeed: 0.75, screenSpacePanning: false, maxPolarAngle: 89 * DEG, minDistance: 0.5, maxDistance: 16, minZoom: 0.15, maxZoom: 12 });
  controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN };
  controls.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };

  const handles = gizmo(), outline = outliner(renderer), axes = triad();
  handles.root.visible = false;
  scene.add(axes, handles.root);

  let world: World | null = null, pack: Pack | null = null, env: Environment | null = null, robot: RobotModel | null = null, floor: FloorDrawing | null = null;
  let top = 1.1; // of the tallest thing in the environment, so the home view shows it whole
  let lines: Group | null = null, source: (() => SimState) | null = null, loading = 0;
  const bodies = new Map<string, Object3D>(); // obstacles and entities by id
  let shape = ""; // what the bodies were built from
  let hidden: ReadonlySet<string> = new Set();
  let selected: string | null = null, hovered: string | null = null;
  let dirty = true, frames = 0;
  const invalidate = () => void (dirty = true);
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  // -------------------------------------------------------------- state between two simulation steps

  type Sample = { t: number; pose: Pose; held: string | null; action: SimState["action"]; at: Map<string, Place> };
  const sample = (s: SimState): Sample => ({
    t: s.t, pose: { ...s.pose }, held: s.held, action: s.action && { ...s.action },
    at: new Map([...s.entities, ...s.obstacles].map((e) => [e.id, { x: e.x, y: e.y, heading_deg: "heading_deg" in e ? e.heading_deg : 0 }])),
  });
  /** The last few steps, and the simulated moment being drawn: a step or so behind the newest, so there is always one to move towards. */
  let steps: Sample[] = [], head = 0, rate = 1, arrived = 0, shown: Sample | null = null;
  const same = (a: Place, b: Place) => a.x === b.x && a.y === b.y && a.heading_deg === b.heading_deg;
  const mix = (a: Place, b: Place, t: number): Place =>
    Math.hypot(b.x - a.x, b.y - a.y) > 0.25 ? b : { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), heading_deg: a.heading_deg + turn(a.heading_deg, b.heading_deg) * t };

  /** True while something moved. */
  function blend(s: SimState, now: number, dt: number): boolean {
    const next = sample(s), last = steps.at(-1);
    let changed = false;
    if (!last || s.t < last.t || Math.hypot(s.pose.x - last.pose.x, s.pose.y - last.pose.y) > 0.5) {
      steps = [next];
      head = s.t;
      changed = true;
    } else if (s.t > last.t) {
      if (now - arrived < 200) rate = lerp(rate, (s.t - last.t) / Math.max(1, now - arrived), 0.15);
      steps.push(next);
      arrived = now;
    } else if (!same(next.pose, last.pose) || next.held !== last.held || [...next.at].some(([id, p]) => !last.at.has(id) || !same(p, last.at.get(id)!))) {
      // Somebody moved a thing while time stood still: show it at once.
      steps = [next];
      changed = true;
    }
    const newest = steps.at(-1)!, due = Math.min(newest.t, newest.t + (now - arrived) * rate - 50 - 16 * rate);
    if (head < newest.t) {
      head = Math.min(newest.t, head + dt * 1000 * rate);
      head = Math.min(newest.t, Math.max(steps[0]!.t, head + (due - head) * 0.08));
      if (newest.t - head < 0.5) head = newest.t;
      changed = true;
    }
    while (steps.length > 1 && steps[1]!.t <= head) steps.shift();
    const a = steps[0]!, b = steps[1] ?? a, k = b.t > a.t ? (head - a.t) / (b.t - a.t) : 1;
    const goesOn = a.action && b.action && a.action.name === b.action.name && a.action.progress <= b.action.progress;
    shown = {
      t: head, pose: mix(a.pose, b.pose, k), held: a.held,
      action: a === b ? a.action
        : a.action && !goesOn ? { ...a.action, progress: lerp(a.action.progress, 1, k) }
        : b.action && { ...b.action, progress: lerp(a.action?.progress ?? 0, b.action.progress, k) },
      at: new Map([...newest.at].map(([id, p]) => [id, drag?.id === id || !a.at.has(id) ? p : mix(a.at.get(id)!, b.at.get(id)!, k)])),
    };
    return changed;
  }

  // -------------------------------------------------------------- what stands in the room

  function build(s: SimState) {
    const key = JSON.stringify([...s.obstacles.map((o) => [o.id, o.w, o.d, o.h, o.color, o.name_mk]), ...s.entities.map((e) => [e.id, e.kind, e.size_m, e.radius_m, e.color, e.name_mk])]);
    if (key === shape) return;
    shape = key;
    for (const o of bodies.values()) {
      scene.remove(o);
      free(o);
    }
    bodies.clear();
    const add = (id: string, o: Object3D) => {
      o.userData["id"] = id;
      bodies.set(id, o);
      scene.add(o);
    };
    for (const o of s.obstacles) {
      const body = env?.skin(o) ?? plainBox(o);
      body.traverse((c) => void (c.castShadow = c.receiveShadow = true));
      add(o.id, body);
    }
    for (const e of s.entities) {
      const own = env?.entity?.(e);
      if (own) add(e.id, own);
      else if (e.kind === "zone") add(e.id, zone(e));
      else {
        const m = cube(e.size_m ?? 0.06, e.color);
        m.castShadow = m.receiveShadow = true;
        add(e.id, m);
      }
    }
    dirty = true;
  }

  const grip = { x: 0, y: 0, z: 0, heading_deg: 0 };
  /** Where each object was last put down, turned as the fingers left it. The simulator keeps no heading for objects. */
  const turned = new Map<string, number>();
  let left: string | null = null, down = false, low = Infinity, carried: string | null = null, gripping: string | null = null;

  /** Which object the fingers have hold of on screen. The simulator switches when the action ends, the fingers as they leave the floor. */
  function holding(s: SimState): string | null {
    const b = s.action?.binding, moving = b === "attach" || b === "detach" ? b : null;
    if (moving !== gripping) {
      gripping = moving;
      down = false;
      low = Infinity;
    }
    if (!moving) return s.held;
    const id = moving === "attach" ? s.action!.target : s.held;
    down ||= grip.z < (thing(id)?.top ?? 0) / 2 + 0.012;
    if (down) low = Math.min(low, grip.z);
    return (moving === "attach") === (down && grip.z > low + 0.002) ? id : null;
  }

  function place(s: SimState) {
    const at = shown!.at;
    robot!.gripPoint(grip);
    const before = carried;
    carried = holding(s);
    // Just put down: it stays where the fingers left it until the simulator says the same.
    if (before && !carried) left = before;
    if (gripping !== "detach") left = null;
    for (const e of s.entities) {
      const o = bodies.get(e.id)!, half = (e.size_m ?? 0) / 2;
      if (e.kind === "zone") {
        const p = at.get(e.id)!;
        o.position.set(p.x, p.y, 0.003);
        continue;
      }
      if (carried === e.id) {
        o.position.set(grip.x, grip.y, Math.max(half, grip.z));
        o.rotation.z = grip.heading_deg * DEG;
        turned.set(e.id, grip.heading_deg);
      } else if (left !== e.id) {
        const p = at.get(e.id)!;
        o.position.set(p.x, p.y, env?.entity ? 0 : half);
        o.rotation.z = (turned.get(e.id) ?? 0) * DEG;
      }
    }
    for (const b of s.obstacles) {
      const p = at.get(b.id)!;
      bodies.get(b.id)!.position.set(p.x, p.y, 0);
      bodies.get(b.id)!.rotation.z = p.heading_deg * DEG;
    }
    for (const [id, o] of bodies) o.visible = !hidden.has(id);
    const p = wish();
    if (p) {
      const o = bodies.get(p.id)!;
      o.position.x = p.x;
      o.position.y = p.y;
      if (s.obstacles.some((b) => b.id === p.id)) o.rotation.z = p.heading_deg * DEG;
    }
  }

  // -------------------------------------------------------------- moving things

  type Thing = { e: Obstacle | WorldEntity; reach: number; turns: boolean; top: number };
  function thing(id: string | null): Thing | null {
    const s = source?.();
    const o = s?.obstacles.find((x) => x.id === id);
    if (o) return { e: o, reach: Math.hypot(o.w, o.d) / 2, turns: true, top: o.h };
    const e = s?.entities.find((x) => x.id === id);
    return e ? { e, reach: e.radius_m ?? ((e.size_m ?? 0) * Math.SQRT2) / 2, turns: false, top: e.size_m ?? 0 } : null;
  }
  const movable = (id: string | null) => {
    const t = thing(id);
    return t && !t.e.fixed && source?.().held !== id && carried !== id ? t : null;
  };
  const placeOf = (e: Obstacle | WorldEntity): Place => ({ x: e.x, y: e.y, heading_deg: "heading_deg" in e ? e.heading_deg : 0 });

  type Drag = { id: string; kind: "x" | "y" | "xy" | "rot"; start: Place; grab: Vector3; plane: Plane; want: Place; ok: boolean; live: boolean; px: [number, number] };
  let drag: Drag | null = null;
  /** A refused drop on its way back to where the simulator still has it. */
  let back: { id: string; from: Place; at: number } | null = null;
  function wish(): (Place & { id: string }) | null {
    if (drag?.live && !drag.ok) return { id: drag.id, ...drag.want };
    if (!back) return null;
    const now = performance.now(), t = (now - back.at) / 340, e = thing(back.id)?.e;
    if (t >= 1 || !e) {
      back = null;
      return null;
    }
    const home = placeOf(e), k = 1 - (1 - Math.min(1, t * 2)) ** 3, shake = Math.sin(t * Math.PI * 7) * (1 - t) * 0.014;
    return { id: back.id, x: lerp(back.from.x, home.x, k) + shake, y: lerp(back.from.y, home.y, k), heading_deg: back.from.heading_deg + turn(back.from.heading_deg, home.heading_deg) * k };
  }

  const ray = new Raycaster(), pointer = new Vector2(), hit = new Vector3(), ground = new Plane(new Vector3(0, 0, 1), 0);
  ray.layers.enableAll();
  function aim(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
    ray.setFromCamera(pointer, camera);
  }
  function under(): { id: string; point: Vector3 } | null {
    const all = [...bodies.values(), ...(robot ? [robot.object] : [])].filter((o) => o.visible);
    for (const h of ray.intersectObjects(all, true)) {
      for (let o: Object3D | null = h.object; o; o = o.parent) {
        if (o === robot?.object) return { id: "robot", point: h.point };
        if (o.userData["id"]) return { id: o.userData["id"] as string, point: h.point };
      }
    }
    return null;
  }

  function pull(e: PointerEvent) {
    const d = drag!;
    aim(e);
    if (!ray.ray.intersectPlane(d.plane, hit)) return;
    const snapping = !e.altKey, want = { ...d.start };
    if (d.kind === "rot") {
      const a = Math.atan2(hit.y - d.start.y, hit.x - d.start.x) - Math.atan2(d.grab.y - d.start.y, d.grab.x - d.start.x);
      const h = d.start.heading_deg + a / DEG;
      want.heading_deg = turn(0, snapping ? snap(h, SNAP_DEG) : h);
    } else {
      const x = d.start.x + hit.x - d.grab.x, y = d.start.y + hit.y - d.grab.y;
      if (d.kind !== "y") want.x = snapping ? snap(x, SNAP_M) : x;
      if (d.kind !== "x") want.y = snapping ? snap(y, SNAP_M) : y;
      want.x = Math.round(want.x * 1e4) / 1e4;
      want.y = Math.round(want.y * 1e4) / 1e4;
    }
    if (same(want, d.want)) return;
    d.want = want;
    const turns = thing(d.id)?.turns;
    d.ok = deps.move(d.id, turns ? want : { x: want.x, y: want.y });
    dirty = true;
  }

  let press: { x: number; y: number; at: number; id: string | null } | null = null;
  const fingers = new Set<number>();
  // Capture, so a drag can switch the orbit off before the orbit controls see the same press.
  el.addEventListener("pointerdown", (e) => {
    if (e.target !== canvas) return;
    fingers.add(e.pointerId);
    if (fingers.size > 1) return void (press = null);
    if (e.button !== 0) {
      if (view === "follow") view = "free";
      return;
    }
    if (view === "robot") return;
    aim(e);
    const part = handles.root.visible ? ray.intersectObject(handles.root).find((h) => h.object.visible) : undefined;
    const body = part ? null : under();
    press = { x: e.clientX, y: e.clientY, at: performance.now(), id: body?.id ?? null };
    // A finger orbits until the object was tapped, so nobody moves furniture by accident.
    const id = part ? selected : body && (e.pointerType === "mouse" || body.id === selected) ? body.id : null;
    const t = movable(id);
    if (!t) return;
    const start = placeOf(t.e);
    const plane = new Plane(new Vector3(0, 0, 1), part ? 0 : -body!.point.z);
    const grab = ray.ray.intersectPlane(plane, new Vector3());
    if (!grab) return;
    drag = { id: id!, kind: part ? (part.object.userData["kind"] as Drag["kind"]) : "xy", start, grab, plane, want: start, ok: true, live: !!part, px: [e.clientX, e.clientY] };
    back = null;
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    if (part) handles.light(drag.kind);
    dirty = true;
  }, { capture: true });
  canvas.addEventListener("pointermove", (e) => {
    if (drag) {
      if (!drag.live && Math.hypot(e.clientX - drag.px[0], e.clientY - drag.px[1]) > 4) {
        drag.live = true;
        if (selected !== drag.id) deps.pick(drag.id);
      }
      if (drag.live) pull(e);
      el.style.cursor = "grabbing";
      return;
    }
    aim(e);
    if (world) {
      const at = ray.ray.intersectPlane(ground, hit);
      deps.cursor(at && at.x >= 0 && at.y >= 0 && at.x <= world.size_m.x && at.y <= world.size_m.y ? { x: at.x, y: at.y } : null);
    }
    if (e.pointerType !== "mouse" || e.buttons) return;
    const part = handles.root.visible ? ray.intersectObject(handles.root).find((h) => h.object.visible) : undefined;
    handles.light((part?.object.userData["kind"] as string | undefined) ?? null);
    const id = part || view === "robot" ? null : (under()?.id ?? null);
    el.style.cursor = part || movable(id) ? "grab" : id ? "pointer" : "";
    if (id !== hovered || part) dirty = true;
    hovered = id;
  });
  const drop = (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    const d = drag;
    drag = null;
    if (d) {
      controls.enabled = view !== "robot";
      handles.light(null);
      el.style.cursor = "";
      if (d.live && !d.ok && !calm.matches) back = { id: d.id, from: d.want, at: performance.now() };
      dirty = true;
    }
    const p = press;
    press = null;
    if (e.type === "pointerup" && p && !d?.live && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 8 && performance.now() - p.at < 500) deps.pick(p.id);
  };
  canvas.addEventListener("pointerup", drop);
  canvas.addEventListener("pointercancel", drop);
  canvas.addEventListener("pointerleave", () => {
    deps.cursor(null);
    if (hovered) dirty = true;
    hovered = null;
  });
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (drag) {
      const { id, start } = drag;
      drag = null;
      controls.enabled = true;
      handles.light(null);
      deps.move(id, thing(id)?.turns ? start : { x: start.x, y: start.y });
      dirty = true;
    } else if (view === "robot") setView("iso");
    else if (selected) deps.pick(null);
  });

  // -------------------------------------------------------------- cameras

  let view: ViewName | "free" = "iso";
  let glide: { a: Shot; b: Shot; at: number; ms: number; flat: boolean } | null = null;

  function shot(): Shot {
    const t = controls.target, d = camera.position.clone().sub(t), len = d.length() || 1;
    const h = camera === ortho ? (ortho.top - ortho.bottom) / ortho.zoom : 2 * len * Math.tan((persp.fov * DEG) / 2);
    return { x: t.x, y: t.y, z: t.z, az: Math.atan2(d.y, d.x) / DEG, pol: Math.acos(Math.min(1, d.z / len)) / DEG, h, fov: camera === ortho ? FLAT_FOV : persp.fov };
  }
  /** Stands the perspective camera, or the orthographic one, where the shot says. */
  function stand(s: Shot, flat: boolean) {
    camera = controls.object = flat ? ortho : persp;
    const len = flat ? 20 : s.h / 2 / Math.tan((s.fov * DEG) / 2), pol = Math.max(0.02, s.pol) * DEG, az = s.az * DEG;
    controls.target.set(s.x, s.y, s.z);
    camera.position.set(s.x + len * Math.sin(pol) * Math.cos(az), s.y + len * Math.sin(pol) * Math.sin(az), s.z + len * Math.cos(pol));
    camera.lookAt(controls.target);
    if (flat) ortho.zoom = (ortho.top - ortho.bottom) / s.h;
    else {
      persp.fov = s.fov;
      persp.near = Math.max(0.03, len - 12);
      persp.far = len + 20;
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  function fly(b: Shot, flat: boolean, ms = VIEW_MS) {
    const a = shot();
    b.az = a.az + turn(a.az, b.az);
    // From straight above the bearing means nothing to the eye, so take the new one at once.
    if (a.pol < 1 && b.pol > 1) a.az = b.az;
    glide = calm.matches || ms === 0 ? null : { a, b, at: performance.now(), ms, flat };
    if (!glide) stand(b, flat);
    controls.enabled = !glide;
    hovered = null;
    dirty = true;
  }

  /** What the panes leave free, in screen units of -1 to 1: its centre and its half size. The page states it as scroll-padding. */
  function clear() {
    const css = getComputedStyle(el), px = (v: string) => parseFloat(v) || 0, w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
    const [l, r, t, b] = [px(css.scrollPaddingLeft) / w, px(css.scrollPaddingRight) / w, px(css.scrollPaddingTop) / h, px(css.scrollPaddingBottom) / h] as const;
    return { x: l - r, y: b - t, w: Math.max(0.2, 1 - l - r), h: Math.max(0.2, 1 - t - b) };
  }

  /** The shot from a bearing that shows a box whole in the free part of the screen, found by trying: project, centre, step back. resize() puts the centre there. */
  function fit(box: Box3, az: number, pol: number, fov: number, margin = 1.06): Shot {
    const c = box.getCenter(new Vector3()), free = clear(), aspect = persp.aspect, probe = new PerspectiveCamera(fov, aspect, 0.01, 1000);
    const s: Shot = { x: c.x, y: c.y, z: c.z, az, pol, h: box.getSize(new Vector3()).length(), fov }, v = new Vector3();
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    for (let n = 0; n < 12; n++) {
      const len = s.h / 2 / Math.tan((fov * DEG) / 2), p = Math.max(0.02, pol) * DEG, a = az * DEG;
      probe.position.set(s.x + len * Math.sin(p) * Math.cos(a), s.y + len * Math.sin(p) * Math.sin(a), s.z + len * Math.cos(p));
      probe.lookAt(s.x, s.y, s.z);
      probe.updateMatrixWorld();
      let l = 9, r = -9, b = 9, t = -9;
      for (const k of corners) {
        v.copy(k).project(probe);
        l = Math.min(l, v.x); r = Math.max(r, v.x); b = Math.min(b, v.y); t = Math.max(t, v.y);
      }
      v.set(((l + r) / 2) * (s.h / 2) * aspect, ((b + t) / 2) * (s.h / 2), 0).applyQuaternion(probe.quaternion);
      s.x += v.x; s.y += v.y; s.z += v.z;
      s.h *= Math.max((r - l) / 2 / free.w, (t - b) / 2 / free.h) * margin;
    }
    return s;
  }
  /** Where the follow camera aims: at the robot, but in an open field no nearer the edge than keeps the field in the picture. */
  const aimAt = (p: Pose): { x: number; y: number } => {
    if (!env?.chase) return { x: p.x, y: p.y };
    const keep = (v: number, size: number, m: number) => Math.min(Math.max(v, Math.min(m, size / 2)), size - Math.min(m, size / 2));
    const { h } = env.chase, { x, y } = world!.size_m;
    return { x: keep(p.x, x, h * Math.min(0.42, 0.3 * persp.aspect)), y: keep(p.y, y, h * 0.36) }; // a phone sees a narrow strip
  };
  const room = (top: number) => new Box3(new Vector3(-0.18, -0.18, -0.12), new Vector3(world!.size_m.x + 0.18, world!.size_m.y + 0.18, top));
  function home(): { az: number; pol: number; z: number } {
    const { position: p, target: t } = env!.home, d = new Vector3(p[0] - t[0], p[1] - t[1], p[2] - t[2]);
    return { az: Math.atan2(d.y, d.x) / DEG, pol: Math.acos(d.z / d.length()) / DEG, z: t[2] };
  }

  function setView(v: ViewName) {
    if (!world || !env) return;
    const h = home();
    const wasEye = view === "robot";
    view = v;
    finder.classList.toggle("on", v === "robot");
    cubeView.el.hidden = v === "robot";
    if (wasEye) stand(fit(room(top), h.az, h.pol, FOV), false);
    if (v === "robot") {
      glide = null;
      controls.enabled = false;
    } else if (v === "top") fly(fit(room(0), -90, 0, FLAT_FOV, 1.12), true);
    else if (v === "follow") {
      const p = shown?.pose ?? world.start, now = shot();
      fly({ ...aimAt(p), z: 0.12, az: now.pol < 20 ? h.az : now.az, pol: 58, h: 4.2, ...env.chase, fov: FOV }, false, 600);
    } else if (v === "fit") {
      const o = selected === "robot" ? robot!.object : selected ? bodies.get(selected) : null, now = shot();
      const box = o ? new Box3().setFromObject(o).expandByScalar(0.35) : room(1.1);
      fly(fit(box, now.az, now.pol, camera === ortho ? FLAT_FOV : FOV), camera === ortho);
    } else if (v === "iso") fly(fit(room(top), h.az, h.pol, FOV), false);
    // Tipped a little, because a true elevation would hide the robot behind the cut wall.
    else fly(fit(room(1.1), { front: -90, right: 0, back: 90, left: 180 }[v], 66, FLAT_FOV, 1.1), true);
    dirty = true;
  }

  const cubeView = createViewCube(([x, y, z]) => {
    if (z === 1 && !x && !y) return setView("top");
    if (z === 0 && (!x || !y)) return setView(x === 1 ? "right" : x === -1 ? "left" : y === 1 ? "back" : "front");
    if (!world) return;
    view = "free";
    finder.classList.remove("on");
    fly(fit(room(1.1), Math.atan2(y, x) / DEG, z ? (x && y ? 54.7 : 45) : 80, FOV), false);
  });
  // Any other view leaves the robot: this is the way back to it.
  const chase = document.createElement("button");
  chase.type = "button";
  chase.className = "vp-chase";
  chase.append(icon("follow"), "Следи го роботот");
  chase.onclick = () => setView("follow");
  el.append(cubeView.el, chase);

  /** The robot's camera where the pack says it is, pointing where its head points: places are worked out with the same numbers (memory.ts). */
  function seat(p: Pose, h: Head) {
    const at = pack?.camera?.ahead_m ?? 0.1, z = pack?.camera?.height_m ?? 0.1;
    const yaw = (p.heading_deg + h.pan_deg) * DEG, tilt = h.tilt_deg * DEG;
    eye.position.set(p.x + Math.cos(p.heading_deg * DEG) * at, p.y + Math.sin(p.heading_deg * DEG) * at, z);
    eye.lookAt(eye.position.x + Math.cos(yaw) * Math.cos(tilt), eye.position.y + Math.sin(yaw) * Math.cos(tilt), z + Math.sin(tilt));
    eye.updateMatrixWorld();
  }
  /** The head as drawn: it swings to where the simulator has already put it. */
  let gaze: Head = { pan_deg: 0, tilt_deg: 0 };
  function swing(to: Head, dt: number): boolean {
    const off = Math.abs(to.pan_deg - gaze.pan_deg) + Math.abs(to.tilt_deg - gaze.tilt_deg);
    const k = off < 0.3 || calm.matches ? 1 : 1 - Math.exp(-dt / 0.12);
    gaze = { pan_deg: lerp(gaze.pan_deg, to.pan_deg, k), tilt_deg: lerp(gaze.tilt_deg, to.tilt_deg, k) };
    return off > 0;
  }

  /** The lens the pack describes: what the model gets is what the visitor sees. */
  function lens(p: Pose, aspect: number, h = gaze) {
    seat(p, h);
    eye.aspect = aspect;
    eye.fov = (2 * Math.atan(Math.tan(((pack?.camera?.hfov_deg ?? 62.2) * DEG) / 2) / aspect)) / DEG;
    eye.updateProjectionMatrix();
  }
  function inset(now: number) {
    const w = peep.clientWidth, h = peep.clientHeight, x = peep.offsetLeft + peep.clientLeft, y = el.clientHeight - peep.offsetTop - peep.clientTop - h;
    lens(shown!.pose, w / h);
    env!.update(eye, now);
    renderer.shadowMap.autoUpdate = false;
    renderer.setViewport(x, y, w, h);
    renderer.setScissor(x, y, w, h);
    renderer.setScissorTest(true);
    bare(() => renderer.render(scene, eye));
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, el.clientWidth, el.clientHeight);
    renderer.shadowMap.autoUpdate = true;
    env!.update(camera, now);
  }

  /** Moves the camera for this frame. True while it is still moving. */
  function steer(now: number, dt: number): boolean {
    if (glide) {
      const { a, b, at, ms, flat } = glide, t = Math.min(1, (now - at) / ms), k = ease(t);
      if (view === "follow" && shown) {
        Object.assign(b, aimAt(shown.pose));
      }
      const s = { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k), az: lerp(a.az, b.az, k), pol: lerp(a.pol, b.pol, k), h: a.h * (b.h / a.h) ** k, fov: lerp(a.fov, b.fov, k) };
      if (t < 1) stand(s, false);
      else {
        glide = null;
        stand(b, flat);
        controls.enabled = true;
      }
      return true;
    }
    if (view === "robot") return false;
    let moved = false;
    if (view === "follow" && shown) {
      const t = controls.target, k = 1 - Math.exp(-dt * 2.6), to = aimAt(shown.pose), dx = (to.x - t.x) * k, dy = (to.y - t.y) * k;
      if (Math.hypot(dx, dy) > 2e-5) {
        t.x += dx; t.y += dy;
        camera.position.x += dx; camera.position.y += dy;
        moved = true;
      }
    }
    if (controls.update(dt)) moved = true;
    if (moved && world) {
      // Panning must not lose the room.
      const t = controls.target, x = Math.min(Math.max(t.x, -0.5), world.size_m.x + 0.5) - t.x, y = Math.min(Math.max(t.y, -0.5), world.size_m.y + 0.5) - t.y, z = Math.min(Math.max(t.z, 0), 1.2) - t.z;
      for (const p of [t, camera.position]) p.set(p.x + x, p.y + y, p.z + z);
    }
    return moved;
  }

  // -------------------------------------------------------------- labels and dimensions over the picture

  const spot = new Vector3();
  const screen = (x: number, y: number, z: number): [number, number] => {
    spot.set(x, y, z).project(camera);
    return [((spot.x + 1) / 2) * el.clientWidth, ((1 - spot.y) / 2) * el.clientHeight];
  };
  function annotate() {
    const id = drag?.live ? null : (hovered ?? selected), t = thing(id);
    const name = id === "robot" ? pack!.title_mk : t?.e.name_mk;
    tag.classList.toggle("on", !!name && view !== "robot");
    if (name && id) {
      const o = id === "robot" ? robot!.object : bodies.get(id)!;
      const [x, y] = screen(o.position.x, o.position.y, id === "robot" ? 0.4 : (t!.e as WorldEntity).kind === "zone" ? 0 : o.position.z + (id === carried ? 0.04 : t!.top - ((t!.e as WorldEntity).size_m ?? 0) / 2));
      tag.textContent = name;
      tag.dataset["state"] = id === selected ? "selected" : "hover";
      tag.style.transform = `translate(-50%, -100%) translate(${Math.round(x)}px, ${Math.round(y - 10)}px)`;
    }

    let out = "";
    const d = drag?.live ? drag : null, moving = d && thing(d.id);
    if (d && moving && world && shown) {
      const p = d.want, a = p.heading_deg * DEG, e = moving.e;
      const [hx, hy] = "w" in e
        ? [(Math.abs(Math.cos(a)) * e.w + Math.abs(Math.sin(a)) * e.d) / 2, (Math.abs(Math.sin(a)) * e.w + Math.abs(Math.cos(a)) * e.d) / 2]
        : [e.radius_m ?? e.size_m! / 2, e.radius_m ?? e.size_m! / 2];
      const line = (x0: number, y0: number, x1: number, y1: number, text: string) => {
        const [ax, ay] = screen(x0, y0, 0.01), [bx, by] = screen(x1, y1, 0.01), len = Math.hypot(bx - ax, by - ay);
        if (len < 4) return;
        const ux = (bx - ax) / len, uy = (by - ay) / len, head = Math.min(9, len / 3);
        const tip = (x: number, y: number, s: number) => `M${x} ${y}l${s * ux * head - uy * 3} ${s * uy * head + ux * 3}l${uy * 6} ${-ux * 6}z`;
        const cx = (ax + bx) / 2, cy = (ay + by) / 2, w = text.length * 7.3 + 12;
        out += `<path class="halo" d="M${ax} ${ay}L${bx} ${by}"/><path class="rule" d="M${ax} ${ay}L${bx} ${by}"/><path class="tip" d="${tip(ax, ay, 1)}${tip(bx, by, -1)}"/>`;
        out += `<rect x="${cx - w / 2}" y="${cy - 10}" width="${w}" height="20" rx="3"/><text x="${cx}" y="${cy + 4}">${text}</text>`;
      };
      if (d.kind === "rot") {
        const [x, y] = screen(p.x, p.y, moving.top), text = `${String(Math.round(p.heading_deg * 10) / 10).replace(".", ",").replace("-", "−")}°`;
        out += `<rect x="${x - 28}" y="${y - 36}" width="56" height="20" rx="3"/><text x="${x}" y="${y - 22}">${text}</text>`;
      } else {
        const L = p.x - hx, Rr = world.size_m.x - p.x - hx, B = p.y - hy, T = world.size_m.y - p.y - hy;
        if (L <= Rr) line(0, p.y, p.x - hx, p.y, metres(L));
        else line(p.x + hx, p.y, world.size_m.x, p.y, metres(Rr));
        if (B <= T) line(p.x, 0, p.x, p.y - hy, metres(B));
        else line(p.x, p.y + hy, p.x, world.size_m.y, metres(T));
        // To the robot: the clear gap between its round footprint and the object's nearest face.
        const q = shown.pose, dx = q.x - p.x, dy = q.y - p.y, c = Math.cos(a), s = Math.sin(a), u = dx * c + dy * s, v = -dx * s + dy * c;
        let nx = 0, ny = 0;
        if ("w" in e) {
          const cu = Math.min(Math.max(u, -e.w / 2), e.w / 2), cv = Math.min(Math.max(v, -e.d / 2), e.d / 2);
          nx = cu * c - cv * s; ny = cu * s + cv * c;
        } else {
          const len = Math.hypot(dx, dy) || 1;
          nx = (dx / len) * hx; ny = (dy / len) * hx;
        }
        const gx = dx - nx, gy = dy - ny, far = Math.hypot(gx, gy), r = pack!.robot.radius_m;
        if (far > r) line(p.x + nx, p.y + ny, q.x - (gx / far) * r, q.y - (gy / far) * r, metres(far - r));
      }
    }
    if (dims.innerHTML !== out) dims.innerHTML = out;
    dims.classList.toggle("refused", !!d && !d.ok);
  }

  // -------------------------------------------------------------- frames

  function resize() {
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight), keep = world && !glide && (view === "iso" || view === "top");
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    persp.aspect = w / h;
    Object.assign(ortho, { left: -2 * persp.aspect, right: 2 * persp.aspect, top: 2, bottom: -2 });
    // What the camera aims at lands in the middle of the free part, not behind a pane.
    const free = clear();
    for (const c of [persp, ortho]) c.setViewOffset(w, h, (-free.x * w) / 2, (free.y * h) / 2, w, h);
    if (keep) {
      const still = calm.matches, v = view as ViewName;
      setView(v);
      if (glide && !still) stand(glide.b, glide.flat), (glide = null), (controls.enabled = true);
    }
    dirty = true;
  }
  new ResizeObserver(resize).observe(el);

  /** The picture only: no drawing aids. */
  function bare<T>(draw: () => T, inHand = carried): T {
    // What the gripper holds would fill the frame.
    const aids = [lines, axes, handles.root, floor?.group, inHand ? bodies.get(inHand) : null].filter((o) => !!o).map((o) => [o, o.visible] as const), shell = robot!.object.visible;
    for (const [o] of aids) o.visible = false;
    robot!.object.visible = false;
    try {
      return draw();
    } finally {
      for (const [o, v] of aids) o.visible = v;
      robot!.object.visible = shell;
    }
  }

  let last = 0;
  function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!source || !env || !robot || !floor || !world) return;
    const s = source();
    build(s);
    let busy = blend(s, now, dt);
    busy = swing(s.head, dt) || busy;
    const drawn: SimState = { ...s, pose: shown!.pose, action: shown!.action, held: shown!.held, head: gaze };
    const inHand = drawn.held ?? (drawn.action?.binding === "attach" ? drawn.action.target : null), held = s.entities.find((e) => e.id === inHand) ?? null;
    busy = robot.update(drawn, held, now) || busy;
    busy = floor.update(drawn, deps.distance(), now) || busy;
    busy = steer(now, dt) || busy || !!back;
    const through = view === "robot" ? eye : camera;
    if (view === "robot") lens(shown!.pose, persp.aspect);
    busy = env.update(through, now) || busy;
    busy = env.sync?.(s, now) || busy;
    if (!busy && !dirty) return;
    dirty = false;
    frames++;
    place(drawn);

    const pick = movable(selected), arm = (shot().h * 62) / el.clientHeight;
    handles.root.visible = !!pick && view !== "robot" && !back;
    if (pick) handles.place(drag?.live ? drag.want : placeOf(pick.e), Math.max(pick.reach + 0.02, arm * 0.35), arm, pick.turns);
    // Zone names turn to the side the reader is on.
    const side = Math.round((shot().az + 90) / 90) * 90 * DEG;
    for (const e of s.entities) if (e.kind === "zone") bodies.get(e.id)!.rotation.z = camera === ortho && shot().pol < 1 ? 0 : side;

    renderer.info.reset();
    if (view === "robot") bare(() => renderer.render(scene, eye));
    else {
      renderer.render(scene, camera);
      const body = (id: string | null) => (id === "robot" ? robot!.object : id ? (bodies.get(id) ?? null) : null);
      outline.draw(scene, camera, body(selected), hovered !== selected ? body(drag ? null : hovered) : null);
      if (peep.classList.contains("on")) inset(now);
    }
    annotate();
    cubeView.update(camera);
    chase.hidden = view === "follow";
  }
  requestAnimationFrame(frame);
  if (import.meta.env.DEV) Object.assign(window, { __viewport: { get frames() { return frames; }, info: renderer.info, scene, shot, get camera() { return camera; } } });

  return {
    async load(w, p) {
      const turnNo = ++loading;
      await document.fonts.load('600 40px "IBM Plex Sans"', "ЗОНА").catch(() => undefined);
      const next = await deps.loadEnvironment(w.id)({ world: w, pack: p, renderer, invalidate });
      if (turnNo !== loading) return next.dispose(); // another world was opened meanwhile
      if (env) {
        scene.remove(env.group);
        env.dispose();
      }
      if (robot) {
        scene.remove(robot.object);
        robot.dispose();
      }
      for (const o of [floor?.group, lines]) if (o) scene.remove(o), free(o);
      world = w;
      pack = p;
      env = next;
      robot = make.robot(p, invalidate);
      const drawing = (floor = make.floor(invalidate));
      drawing.setPack(p, w);
      // Around the room the grid lies on the table the model stands on, not at floor height.
      const table = grid(w, false), extent = new Box3().setFromObject(env.group);
      table.position.z = Math.min(0, extent.min.z) + 0.001;
      top = env.height ?? extent.max.z;
      lines = new Group();
      if (env.height === undefined) lines.add(grid(w, true), table);
      scene.add(env.group, robot.object, drawing.group, lines);
      (scene.background as CanvasTexture | null)?.dispose();
      scene.background = backdrop(env.background);
      el.style.background = `linear-gradient(${env.background.join()})`;
      shape = "";
      steps = [];
      shown = null;
      selected = hovered = carried = null;
      turned.clear();
      resize();
      const h = home();
      view = "iso";
      stand(fit(room(top), h.az, h.pol, FOV), false);
      glide = null;
      controls.enabled = true;
      dirty = true;
    },
    get robot() { return robot!; },
    get floor() { return floor!; },
    get paper() { return env?.paper ?? ""; },
    get view() { return view; },
    bind(state) {
      source = state;
      steps = [];
      shown = null;
      dirty = true;
    },
    invalidate,
    setView,
    peek(on) {
      if (on !== peep.classList.contains("on")) dirty = true;
      peep.classList.toggle("on", on);
    },
    select(id) {
      selected = id;
      floor?.focus(id && /^(fence$|zone:|stop:)/.test(id) ? id : null);
      dirty = true;
    },
    hide(ids) {
      hidden = ids;
      floor?.show("safety", !ids.has("safety"));
      floor?.show("sketch", !ids.has("sketch"));
      dirty = true;
    },
    async robotEye(width, height): Promise<Image> {
      if (!source || !env || !robot) throw new Error("robotEye before load");
      const out = document.createElement("canvas");
      out.width = width;
      out.height = height;
      const size = renderer.getDrawingBufferSize(new Vector2()), k = Math.min(1, size.x / width, size.y / height), w = Math.floor(width * k), h = Math.floor(height * k), ratio = renderer.getPixelRatio();
      const s = source();
      lens(s.pose, width / height, s.head);
      // The screen trails the simulator by a step, and the model must not: a cube gripped just now is not on the floor any more.
      const trailing = s.entities.flatMap((e) => {
        const o = e.kind === "zone" ? undefined : bodies.get(e.id);
        if (!o) return [];
        const was = o.position.clone();
        o.position.set(e.x, e.y, env?.entity ? 0 : (e.size_m ?? 0) / 2);
        return [() => o.position.copy(was)];
      });
      const now = performance.now();
      env.update(eye, now);
      renderer.setViewport(0, 0, w / ratio, h / ratio);
      renderer.setScissor(0, 0, w / ratio, h / ratio);
      renderer.setScissorTest(true);
      bare(() => renderer.render(scene, eye), s.held);
      for (const back of trailing) back();
      // The drawing buffer is only readable until the browser paints, so copy it in this same task.
      out.getContext("2d")!.drawImage(canvas, 0, size.y - h, w, h, 0, 0, width, height);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, size.x / ratio, size.y / ratio);
      env.update(view === "robot" ? eye : camera, now);
      dirty = true;
      return { mime: "image/jpeg", data_b64: out.toDataURL("image/jpeg", 0.7).split(",")[1]!, width, height };
    },
  };
}
