// A pen for drawing on the floor: ribbons and letters with real width in metres, merged into one mesh
// per drawing. GL lines are always a pixel wide, so they would not scale with the plan they measure.
import {
  BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, Group, LinearFilter, LinearMipmapLinearFilter, Mesh,
  NoColorSpace, ShaderMaterial, Vector2, Vector4, type Camera, type IUniform, type WebGLRenderer,
} from "three";

export type P = [x: number, y: number];
/** Entries in the item table of one drawing. Anything past the end shares the last entry. */
export const ITEMS = 64;
/** x: ms when it appears, y: highlight, z: quiet, w: violated. Highlight, quiet and violated run from 0 to 1. */
export type ItemState = Vector4;

export const TONE = { ink: 0, stop: 1, turnsRed: 2, paper: 3, select: 4, disc: 5, number: 6 } as const;
export type Style = {
  item?: number;
  /** ms after the item appears: at the start and at the end of the stroke. */
  t0?: number;
  t1?: number;
  tone?: number;
  /** 0 full ink, 1 pencil, 2 ink that is gone once its item is quiet. */
  light?: number;
  /** Opacity at rest; a highlight brings it to uPeak. */
  alpha?: number;
};

export const add = (a: P, b: P, k = 1): P => [a[0] + b[0] * k, a[1] + b[1] * k];
export const dist = (a: P, b: P): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp = (a: P, b: P, t: number): P => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const unit = (a: P, b: P): P => { const d = dist(a, b) || 1; return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; };
export const left = (u: P): P => [-u[1], u[0]];
export const polar = (c: P, r: number, deg: number): P => [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)];
export const arc = (c: P, r: number, from: number, to: number): P[] => {
  const n = Math.max(2, Math.ceil(Math.abs(to - from) / 6));
  return Array.from({ length: n + 1 }, (_, i) => polar(c, r, from + ((to - from) * i) / n));
};

// ---------------------------------------------------------------- letters

/** Two signs drawn by hand below, filed under characters no label uses. */
export const LOCK = "#";
export const SPEECH = "&";
const CHARS = " 0123456789,.°×≈·-−:„“/()" + "АБВГДЃЕЖЗЅИЈКЛЉМНЊОПРСТЌУФХЦЧЏШ" + "абвгдѓежзѕијклљмнњопрстќуфхцчџш" + "RVScm%<>=" + LOCK + SPEECH;
const EM = 80, CW = 64, CH = 104, BASE = 78, COLS = 16, ROWS = Math.ceil(CHARS.length / COLS);
/** Plex Mono's advance, in ems. */
export const ADVANCE = 0.6;
let atlas: CanvasTexture | null = null;

/** Red holds the halo, green the letter, so one texture serves every colour. */
function letters(invalidate: () => void): CanvasTexture {
  if (atlas) return atlas;
  const canvas = document.createElement("canvas");
  canvas.width = COLS * CW;
  canvas.height = ROWS * CH;
  const g = canvas.getContext("2d")!;
  const draw = () => {
    g.globalCompositeOperation = "source-over";
    g.fillStyle = "#000";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.globalCompositeOperation = "lighter";
    g.font = `500 ${EM}px "IBM Plex Mono", monospace`;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    g.lineJoin = g.lineCap = "round";
    [...CHARS].forEach((ch, i) => {
      g.save();
      g.beginPath();
      g.rect((i % COLS) * CW, Math.floor(i / COLS) * CH, CW, CH);
      g.clip();
      g.translate((i % COLS) * CW + CW / 2, Math.floor(i / COLS) * CH + BASE);
      const shape = new Path2D();
      if (ch === LOCK) {
        shape.roundRect(-20, -32, 40, 32, 5);
        const hoop = new Path2D("M -12 -32 V -42 A 12 12 0 0 1 12 -42 V -32");
        for (const [color, w] of [["#f00", 20], ["#0f0", 7]] as const) { g.strokeStyle = color; g.lineWidth = w; g.stroke(hoop); }
      } else if (ch === SPEECH) shape.addPath(new Path2D("M -22 -50 H 22 V -14 H 0 L -12 0 V -14 H -22 Z"));
      g.strokeStyle = "#f00";
      g.lineWidth = 14;
      g.fillStyle = "#0f0";
      if (ch === LOCK || ch === SPEECH) { g.stroke(shape); g.fill(shape); } else { g.strokeText(ch, 0, 0); g.fillText(ch, 0, 0); }
      g.restore();
    });
  };
  draw();
  atlas = new CanvasTexture(canvas);
  atlas.colorSpace = NoColorSpace;
  atlas.minFilter = LinearMipmapLinearFilter;
  atlas.magFilter = LinearFilter;
  atlas.anisotropy = 8;
  void document.fonts.load(`500 ${EM}px "IBM Plex Mono"`, CHARS).then(() => { draw(); atlas!.needsUpdate = true; invalidate(); });
  return atlas;
}

// ---------------------------------------------------------------- shaders

const HEAD = /* glsl */ `
  uniform vec4 uItem[${ITEMS}];
  uniform float uNow, uFade, uBold, uBlue, uPeak;
  uniform vec3 uTone[5];
  attribute vec4 a;      // side or direction, half width or mode, item, ms
  attribute vec3 b;      // tone, light, alpha
  varying vec4 vColor;
  varying float vT;
  void ink(vec4 it) {
    int tone = int(b.x + 0.5);
    float hl = it.y, bad = it.w;
    vec3 dark = uTone[0], stop = uTone[1], pale = mix(uTone[0], uTone[2], 0.62), paper = uTone[3], blue = uTone[4];
    vec3 c = tone == 1 ? stop : tone == 2 ? mix(dark, stop, bad) : tone == 3 ? paper : tone == 4 ? blue
      : tone == 5 ? mix(paper, stop, bad) : tone == 6 ? mix(dark, paper, bad) : dark;
    bool brief = b.y > 1.5;
    float calm = max(it.z * 0.9, brief ? 0.0 : b.y) * (1.0 - hl) * (1.0 - bad);
    if (tone == 0 || tone == 2 || tone == 6) c = mix(c, pale, calm);
    if (tone == 0 || tone == 2) c = mix(c, blue, hl * uBlue * (1.0 - bad));
    if (tone == 5) c = mix(c, blue, hl * uBlue);
    if (tone == 6) c = mix(c, paper, hl * uBlue);
    vColor = vec4(c, mix(b.z, uPeak, max(hl, bad)) * uFade * (brief ? 1.0 - it.z : 1.0));
    vT = uNow - it.x - a.w;
  }`;
const RIBBON = /* glsl */ `${HEAD}
  attribute vec2 nrm;
  uniform float uHalo;
  varying float vD, vHw;
  void main() {
    vec4 it = uItem[int(a.z + 0.5)];
    ink(it);
    bool fill = a.y > 99.0;
    float hw = fill ? a.y : a.y * (1.0 + uBold * max(it.y, b.x == 2.0 ? it.w : 0.0)) + uHalo;
    vD = fill ? 0.0 : a.x * (hw + 0.008);
    vHw = fill && uHalo > 0.0 ? 0.0 : hw;
    vec3 p = position;
    p.xy += nrm * vD;
    if (uHalo > 0.0) vColor = vec4(uTone[3], vColor.a * 0.5);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;
const RIBBON_F = /* glsl */ `
  varying vec4 vColor; varying float vT, vD, vHw;
  void main() {
    if (vT < 0.0 || vHw == 0.0) discard;
    float w = max(fwidth(vD), 1e-6), hw = max(vHw, 0.55 * w);
    float cover = 1.0 - smoothstep(hw - 0.5 * w, hw + 0.5 * w, abs(vD));
    gl_FragColor = vec4(vColor.rgb, vColor.a * cover * min(1.0, vT / 70.0 + 0.15));
    if (gl_FragColor.a < 0.004) discard;
    #include <colorspace_fragment>
  }`;
// Letters turn to face whoever is looking: text along a line flips end for end, upright text takes
// the nearest of the four directions.
const TEXT = /* glsl */ `${HEAD}
  attribute vec2 local, uv0;
  uniform vec2 uUp;
  varying vec2 vUv;
  void main() {
    ink(uItem[int(a.z + 0.5)]);
    vec2 d = vec2(cos(a.x), sin(a.x));
    if (a.y < 0.5) { if (dot(vec2(-d.y, d.x), uUp) < -0.03) d = -d; }
    else { vec2 u = abs(uUp.x) > abs(uUp.y) ? vec2(sign(uUp.x), 0.0) : vec2(0.0, sign(uUp.y)); d = vec2(u.y, -u.x); }
    vUv = uv0;
    vec3 p = position;
    p.xy += d * local.x + vec2(-d.y, d.x) * local.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;
const TEXT_F = /* glsl */ `
  uniform sampler2D uAtlas; uniform vec3 uTone[5];
  varying vec4 vColor; varying float vT; varying vec2 vUv;
  void main() {
    vec2 s = texture2D(uAtlas, vUv).rg;
    float on = vT < 0.0 ? 0.0 : min(1.0, vT / 120.0), halo = smoothstep(0.15, 0.6, s.r) * 0.8;
    // On a filled disc the letter is paper coloured and needs no halo of the same colour.
    if (distance(vColor.rgb, uTone[3]) < 0.15) halo = 0.0;
    gl_FragColor = vec4(mix(uTone[3], vColor.rgb, max(s.g, step(halo, 0.0))), max(halo, s.g) * vColor.a * on);
    if (gl_FragColor.a < 0.004) discard;
    #include <colorspace_fragment>
  }`;

// Ink, stop, pencil, paper, selection: the values of tokens.css.
const TONES = ["#1a232e", "#d02b2b", "#b4bec8", "#fbfcfd", "#1565e0"].map((c) => new Color(c));

// ---------------------------------------------------------------- the pen

export class Pen {
  readonly items: ItemState[] = Array.from({ length: ITEMS }, () => new Vector4(-1e6, 0, 0, 0));
  readonly uniforms = {
    uItem: { value: this.items }, uNow: { value: 0 }, uFade: { value: 1 }, uBold: { value: 0.8 }, uBlue: { value: 1 }, uPeak: { value: 1 },
    uTone: { value: TONES }, uUp: { value: new Vector2(0, 1) },
  };
  #r = { p: [] as number[], n: [] as number[], a: [] as number[], b: [] as number[], layers: [[], [], []] as number[][] };
  #t = { p: [] as number[], l: [] as number[], a: [] as number[], b: [] as number[], uv: [] as number[], i: [] as number[] };

  #vertex(at: P, n: P, side: number, hw: number, s: Style, t: number, z = 0): number {
    const r = this.#r;
    r.p.push(at[0], at[1], z);
    r.n.push(n[0], n[1]);
    r.a.push(side, hw, Math.min(s.item ?? 0, ITEMS - 1), t);
    r.b.push(s.tone ?? TONE.ink, s.light ?? 0, s.alpha ?? 1);
    return r.p.length / 3 - 1;
  }

  /** A stroke through the points, hw metres to each side. Grows from t0 to t1. */
  line(pts: P[], hw: number, s: Style = {}, layer = 0, closed = false): this {
    const n = pts.length, t0 = s.t0 ?? 0, t1 = s.t1 ?? t0;
    const run = [0];
    for (let i = 1; i < n; i++) run.push(run[i - 1]! + dist(pts[i - 1]!, pts[i]!));
    const total = run[n - 1]! || 1;
    let last = -1;
    for (let i = 0; i < n; i++) {
      const before = i > 0 ? unit(pts[i - 1]!, pts[i]!) : closed ? unit(pts[n - 2]!, pts[0]!) : unit(pts[0]!, pts[1]!);
      const after = i < n - 1 ? unit(pts[i]!, pts[i + 1]!) : closed ? unit(pts[0]!, pts[1]!) : before;
      const m = left(unit([0, 0], add(before, after)));
      const k = 1 / Math.max(0.35, m[0] * -before[1] + m[1] * before[0]);
      const t = t0 + ((t1 - t0) * run[i]!) / total;
      const v = this.#vertex(pts[i]!, [m[0] * k, m[1] * k], 1, hw, s, t);
      this.#vertex(pts[i]!, [m[0] * k, m[1] * k], -1, hw, s, t);
      if (last >= 0) this.#r.layers[layer]!.push(last, last + 1, v, v, last + 1, v + 1);
      last = v;
    }
    return this;
  }

  /** on and off in metres. The dashes are fitted so the stroke starts and ends with one. */
  dashed(a: P, b: P, hw: number, on: number, off: number, s: Style = {}): this {
    const d = dist(a, b), n = Math.max(1, Math.round((d + off) / (on + off))), k = d / (n * (on + off) - off);
    const t0 = s.t0 ?? 0, t1 = s.t1 ?? t0;
    if (d < 1e-6) return this;
    for (let i = 0; i < n; i++) {
      const from = (i * (on + off) * k) / d, to = from + (on * k) / d;
      this.line([lerp(a, b, from), lerp(a, b, to)], hw, { ...s, t0: t0 + (t1 - t0) * from, t1: t0 + (t1 - t0) * to });
    }
    return this;
  }

  circle(c: P, r: number, hw: number, s: Style = {}, layer = 0): this {
    return this.line(arc(c, r, 0, 360), hw, s, layer, true);
  }

  /** A filled convex shape. at gives each corner its own moment, so a fill can grow too. */
  fill(pts: P[], s: Style = {}, layer = 1, at?: (p: P) => number, z = 0): this {
    const first = pts.map((p) => this.#vertex(p, [0, 0], 0, 1000, s, at ? at(p) : (s.t0 ?? 0), z))[0]!;
    for (let i = 2; i < pts.length; i++) this.#r.layers[layer]!.push(first, first + i - 1, first + i);
    return this;
  }

  /** A slim drafting arrowhead, 3:1. */
  arrow(tip: P, u: P, length: number, s: Style = {}): this {
    const back = add(tip, u, -length), n = left(u);
    return this.fill([tip, add(back, n, length / 6), add(back, n, -length / 6)], s, 0);
  }

  /**
   * angle: direction of the text in degrees, or null for upright. dx and dy move it in its own frame,
   * so "above the line" stays above when the text turns to the camera.
   */
  text(str: string, at: P, em: number, angle: number | null, s: Style & { dx?: number; dy?: number; align?: "center" | "left" } = {}): this {
    const t = this.#t, w = (CW / EM) * em, h = (CH / EM) * em, chars = [...str];
    let x = (s.dx ?? 0) - (s.align === "left" ? 0 : (chars.length * ADVANCE * em) / 2) + (ADVANCE * em) / 2;
    // The anchor is the middle of a capital letter, not the baseline.
    const base = (s.dy ?? 0) - ((CH - BASE) / EM) * em - 0.35 * em;
    for (const ch of chars) {
      const cell = CHARS.indexOf(ch), v = t.p.length / 3;
      if (cell > 0) {
        const u0 = (cell % COLS) / COLS, v1 = 1 - Math.floor(cell / COLS) / ROWS;
        for (const [i, j] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
          t.p.push(at[0], at[1], 0);
          t.l.push(x - w / 2 + i * w, base + j * h);
          t.a.push(((angle ?? 0) * Math.PI) / 180, angle === null ? 1 : 0, Math.min(s.item ?? 0, ITEMS - 1), s.t0 ?? 0);
          t.b.push(s.tone ?? TONE.ink, s.light ?? 0, s.alpha ?? 1);
          t.uv.push(u0 + i / COLS, v1 - (1 - j) / ROWS);
        }
        t.i.push(v, v + 1, v + 2, v, v + 2, v + 3);
      }
      x += ADVANCE * em;
    }
    return this;
  }

  /** order: render order of the halo. Lines are at +1, discs at +6 and letters at +7, so a trace fits under the numbers. flat: overlapping fills do not add up. */
  build(order: number, invalidate: () => void, opts: { halo?: boolean; flat?: boolean } = {}): Group {
    const group = new Group();
    const r = this.#r, t = this.#t;
    const mesh = (attrs: Record<string, [number[], number]>, index: number[], vertexShader: string, fragmentShader: string, at: number, extra: Record<string, IUniform>) => {
      const g = new BufferGeometry();
      for (const [name, [data, size]] of Object.entries(attrs)) g.setAttribute(name, new Float32BufferAttribute(data, size));
      g.setIndex(index);
      const material = new ShaderMaterial({
        vertexShader, fragmentShader, uniforms: { ...this.uniforms, ...extra }, transparent: true, depthWrite: !!opts.flat, side: 2,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false,
      });
      const m = new Mesh(g, material);
      m.frustumCulled = false;
      m.renderOrder = at;
      group.add(m);
      return m;
    };
    if (r.p.length) {
      const attrs: Record<string, [number[], number]> = { position: [r.p, 3], nrm: [r.n, 2], a: [r.a, 4], b: [r.b, 3] };
      const lines = r.layers[0]!, discs = [...r.layers[1]!, ...r.layers[2]!];
      if (opts.halo !== false) mesh(attrs, [...lines, ...discs], RIBBON, RIBBON_F, order, { uHalo: { value: 0.007 } });
      if (lines.length) mesh(attrs, lines, RIBBON, RIBBON_F, order + 1, { uHalo: { value: 0 } });
      if (discs.length) mesh(attrs, discs, RIBBON, RIBBON_F, order + 6, { uHalo: { value: 0 } });
    }
    if (t.p.length) {
      const m = mesh({ position: [t.p, 3], local: [t.l, 2], a: [t.a, 4], b: [t.b, 3], uv0: [t.uv, 2] }, t.i, TEXT, TEXT_F, order + 7, { uAtlas: { value: letters(invalidate) } });
      m.onBeforeRender = (_: WebGLRenderer, __: unknown, camera: Camera) => {
        // The camera's up direction on the floor, in this drawing's own frame.
        const c = camera.matrixWorld.elements, e = m.matrixWorld.elements;
        this.uniforms.uUp.value.set(c[4]! * e[0]! + c[5]! * e[1]!, c[4]! * e[4]! + c[5]! * e[5]!);
        (m.material as ShaderMaterial).uniformsNeedUpdate = true;
      };
    }
    return group;
  }
}

export function discard(g: Group | null): void {
  g?.removeFromParent();
  g?.traverse((o) => { if (o instanceof Mesh) { o.geometry.dispose(); (o.material as ShaderMaterial).dispose(); } });
}
