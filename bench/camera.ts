// A headless robot's-eye camera: one ray per pixel against the simulator's plain state.
// It exists so that vla mode can be measured in Node. The web page draws its own, nicer frames.

import { crc32, deflateSync } from "node:zlib";
import type { Image, Pack } from "../src/core/types.ts";
import type { SimState } from "../src/sim/sim.ts";
import type { World } from "../src/sim/world.ts";

type Rgb = [number, number, number];
type Box = { x: number; y: number; w: number; d: number; h: number; rad: number; color: Rgb };

const WALL_M = 1.2;
const FLOOR: Rgb = [206, 204, 196];
const WALL: Rgb = [226, 230, 234];
const SKY: Rgb = [244, 247, 250];

const hex = (c: string): Rgb => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Rgb;
const shade = (c: Rgb, k: number): Rgb => c.map((v) => Math.round(v * k)) as Rgb;

/** Distance along the ray to a box standing on the floor, and which side was hit (0 x, 1 y, 2 top). */
function hitBox(b: Box, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): [number, number] | null {
  const c = Math.cos(b.rad), s = Math.sin(b.rad);
  const px = (ox - b.x) * c + (oy - b.y) * s, py = -(ox - b.x) * s + (oy - b.y) * c;
  const vx = dx * c + dy * s, vy = -dx * s + dy * c;
  let near = 1e-6, far = Infinity, side = 0;
  const slabs: [number, number, number, number][] = [[px, vx, -b.w / 2, b.w / 2], [py, vy, -b.d / 2, b.d / 2], [oz, dz, 0, b.h]];
  for (const [axis, [p, v, lo, hi]] of slabs.entries()) {
    if (Math.abs(v) < 1e-9) {
      if (p < lo || p > hi) return null;
      continue;
    }
    const a = (lo - p) / v, z = (hi - p) / v;
    if (Math.min(a, z) > near) (near = Math.min(a, z)), (side = axis);
    far = Math.min(far, Math.max(a, z));
    if (near > far) return null;
  }
  return near > 1e-6 ? [near, side] : null;
}

function png(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const rows = Buffer.alloc((width * 3 + 1) * height); // each row starts with filter 0
  for (let y = 0; y < height; y++) rows.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}

export function createCamera(world: World, pack: Pack): (state: SimState) => Promise<Image> {
  const cam = pack.camera;
  if (!cam?.hfov_deg || !cam.height_m) throw new Error("pack " + pack.id + " has no camera with hfov_deg and height_m");
  const { width, height, height_m } = cam;
  const focal = width / 2 / Math.tan((cam.hfov_deg * Math.PI) / 360);
  return async (state) => {
    const heading = (state.pose.heading_deg * Math.PI) / 180, yaw = heading + (state.head.pan_deg * Math.PI) / 180, tilt = (state.head.tilt_deg * Math.PI) / 180;
    const fx = Math.cos(yaw), fy = Math.sin(yaw), at = cam.ahead_m ?? 0.1; // the same default as the web page
    const ox = state.pose.x + Math.cos(heading) * at, oy = state.pose.y + Math.sin(heading) * at;
    const boxes: Box[] = state.obstacles.map((o) => ({ ...o, rad: (o.heading_deg * Math.PI) / 180, color: hex(o.color) }));
    const discs: { x: number; y: number; r: number; color: Rgb }[] = [];
    for (const e of state.entities) {
      if (e.id === state.held) continue; // in the gripper, above the lens
      if (e.kind === "zone") discs.push({ x: e.x, y: e.y, r: e.radius_m ?? 0, color: hex(e.color) });
      else {
        const s = e.size_m ?? 0;
        boxes.push({ x: e.x, y: e.y, w: s, d: s, h: s, rad: 0, color: hex(e.color) });
      }
    }
    const { x: X, y: Y } = world.size_m;
    const t = 0.1; // the room's four walls, just outside its edges
    for (const [x, y, w, d] of [[X / 2, -t / 2, X, t], [X / 2, Y + t / 2, X, t], [-t / 2, Y / 2, t, Y], [X + t / 2, Y / 2, t, Y]] as const) {
      boxes.push({ x, y, w, d, h: WALL_M, rad: 0, color: WALL });
    }
    const rgb = new Uint8Array(width * height * 3);
    for (let v = 0; v < height; v++) {
      const up = (height / 2 - v - 0.5) / focal, dz = Math.sin(tilt) + up * Math.cos(tilt), ahead = Math.cos(tilt) - up * Math.sin(tilt);
      for (let u = 0; u < width; u++) {
        const left = (width / 2 - u - 0.5) / focal;
        const dx = fx * ahead - fy * left, dy = fy * ahead + fx * left;
        let best = Infinity, color = SKY;
        if (dz < 0) {
          best = -height_m / dz;
          const x = ox + dx * best, y = oy + dy * best;
          color = discs.find((d) => Math.hypot(x - d.x, y - d.y) <= d.r)?.color ?? FLOOR;
        }
        for (const b of boxes) {
          const hit = hitBox(b, ox, oy, height_m, dx, dy, dz);
          if (hit && hit[0] < best) (best = hit[0]), (color = shade(b.color, [0.82, 0.92, 1][hit[1]]!));
        }
        rgb.set(color, (v * width + u) * 3);
      }
    }
    return { mime: "image/png", data_b64: Buffer.from(png(width, height, rgb)).toString("base64"), width, height };
  };
}
