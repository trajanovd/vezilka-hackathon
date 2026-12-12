// What the robot remembers between two camera frames. The model sees one picture, forgets the one before and is poor
// at angles. So the model only points at things; this file does the geometry and keeps where each thing is.
// It uses nothing but the frame, the camera's data and the robot's own odometry: never the map.
import type { ExecResult } from "./executor.ts";
import type { DoStep, Head, Pack, Plan, Pose, Seen } from "./types.ts";

/** The one action that is not in the pack: the loop turns it into a turn and a drive before anything checks the plan. */
export const APPROACH = "approach";
type Place = { what: string; x: number; y: number; cycle: number };

const DEG = Math.PI / 180;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const wrap = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
const side = (deg: number): string => (Math.abs(deg) < 5 ? "straight ahead" : Math.abs(deg) > 170 ? "behind you" : `${Math.round(Math.abs(deg))} degrees ${deg > 0 ? "left" : "right"}`);
/** "сината коцка" and "сина коцка" are one thing: Macedonian puts the article at the end of the word. */
const key = (what: string): string => what.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).map((w) => w.slice(0, 3)).join(" ");

const byMotion = (pack: Pack, kind: "rotate" | "forward" | "backward"): { name: string; by: string; min: number; max: number } | null => {
  for (const [name, cap] of Object.entries(pack.capabilities)) {
    const m = cap.motion;
    if (kind === "rotate" ? m.kind !== "rotate" : m.kind !== "translate" || m.direction !== kind) continue;
    const by = (m as { by: string }).by, spec = cap.params[by];
    if (spec?.type === "number" || spec?.type === "integer") return { name, by, min: spec.min, max: spec.max };
  }
  return null;
};

/** Placing a thing needs a lens, a height to measure from, and odometry to keep it. */
export const canPlace = (pack: Pack): boolean =>
  pack.pose && pack.camera?.hfov_deg !== undefined && pack.camera.height_m !== undefined && byMotion(pack, "rotate") !== null && byMotion(pack, "forward") !== null;
/** The action that moves only the camera, if the robot has one. */
export const lookAction = (pack: Pack): string | null => Object.entries(pack.sim?.bindings ?? {}).find(([, b]) => b === "look")?.[0] ?? null;
const rest = (pack: Pack): Head => ({ pan_deg: 0, tilt_deg: pack.camera?.tilt_deg ?? 0 });

/** Where the floor is at a point of the frame, in the frame the odometry counts in. */
export function placeOf(pack: Pack, pose: Pose, head: Head, at: Seen): { x: number; y: number } {
  const cam = pack.camera!, f = cam.width / 2 / Math.tan((cam.hfov_deg! * DEG) / 2);
  const left = -((at.x - 0.5) * cam.width) / f, up = -((at.y - 0.5) * cam.height) / f, t = head.tilt_deg * DEG;
  const ahead = Math.cos(t) - up * Math.sin(t), rise = Math.sin(t) + up * Math.cos(t);
  // At or above the horizon there is no floor to measure: far away, in that direction.
  const k = Math.min(rise < -0.02 ? cam.height_m! / -rise : Infinity, 4 / Math.hypot(ahead, left));
  const a = (pose.heading_deg + head.pan_deg) * DEG, h = pose.heading_deg * DEG, fwd = cam.ahead_m ?? 0;
  return {
    x: pose.x + fwd * Math.cos(h) + k * (ahead * Math.cos(a) - left * Math.sin(a)),
    y: pose.y + fwd * Math.sin(h) + k * (ahead * Math.sin(a) + left * Math.cos(a)),
  };
}

export function createMemory(pack: Pack) {
  const places = new Map<string, Place>();
  const gazes: number[] = []; // directions of the frames taken, from the odometry's zero
  const stand = pack.autonomy.vla.stand_m ?? pack.robot.radius_m;
  const look = lookAction(pack), half = (pack.camera?.hfov_deg ?? 0) / 2;
  let carrying: string | null = null;
  let taken = { x: 0, y: 0 };

  const from = (pose: Pose, p: { x: number; y: number }) => ({
    d: Math.hypot(p.x - pose.x, p.y - pose.y),
    deg: wrap(Math.atan2(p.y - pose.y, p.x - pose.x) / DEG - pose.heading_deg),
  });

  return {
    /** The block of text the model gets with the frame. */
    text(pose: Pose, head: Head = rest(pack)): string {
      gazes.push(pose.heading_deg + head.pan_deg);
      const out = [`CAMERA NOW\nIt points ${side(head.pan_deg)}${head.tilt_deg ? `, ${Math.abs(head.tilt_deg)} degrees ${head.tilt_deg < 0 ? "down" : "up"}` : ""}.`];
      const known = [...places.values()].map((p) => {
        const { d, deg } = from(pose, p);
        return `- ${p.what}: ${side(deg)}, ${r2(d)} m (seen in cycle ${p.cycle})`;
      });
      out.push(known.length ? `MEMORY (from where you stand now)\n${known.join("\n")}` : "MEMORY\nNothing seen yet.");
      if (carrying) out.push(`IN THE GRIPPER\n${carrying}`);
      if (look) {
        const open = [0, 90, 180, -90].filter((d) => !gazes.some((g) => Math.abs(wrap(g - pose.heading_deg - d)) <= half * 0.8));
        out.push(open.length
          ? `NOT LOOKED AT YET\n${open.map((d) => `${side(d)}: ${look} pan_deg ${d}`).join("; ")}`
          : "NOT LOOKED AT YET\nNothing: you have seen all four sides from here.");
      }
      return out.join("\n");
    },

    /** Keeps what the model pointed at. A name without a point is no sighting: it is dropped, also from the answer. */
    keep(doc: Plan, pose: Pose, head: Head = rest(pack), cycle = 0): void {
      const points = (s: Seen | null | undefined): s is Seen => typeof s?.x === "number" && typeof s.y === "number";
      if (!points(doc.see)) doc.see = null;
      if (Array.isArray(doc.also)) doc.also = doc.also.filter(points);
      for (const s of [doc.see, ...(doc.also ?? [])]) {
        if (s?.what) places.set(key(s.what), { what: s.what, ...placeOf(pack, pose, head, s), cycle });
      }
    },

    /** approach(what) as the turn and the drive it stands for. Throws a sentence for the model when it cannot be done. */
    expand(doc: Plan, pose: Pose): { doc: Plan; note: string } {
      const at = doc.steps.findIndex((s) => s.op === "do" && s.action === APPROACH);
      if (at < 0) return { doc, note: "" };
      const args = (doc.steps[at] as DoStep).args, what = String(args.what ?? ""), p = places.get(key(what));
      if (!p) throw new Error(`approach: "${what}" is neither in see, also nor MEMORY; look for it first`);
      const turn = byMotion(pack, "rotate")!, fwd = byMotion(pack, "forward")!, back = byMotion(pack, "backward");
      const { d, deg } = from(pose, p), stop = typeof args.stop_m === "number" ? clamp(args.stop_m, 0, 2) : stand;
      // From afar a place is a guess: stop short of it and look again.
      const far = d - stop > 0.9, most = Math.min(fwd.max, pack.autonomy.vla.max_plan_distance_m ?? fwd.max);
      const way = clamp(d - stop - (far ? 0.35 : 0), -(back?.max ?? 0), most);
      const steps: DoStep[] = [];
      if (Math.abs(deg) >= 2 && d > 0.1) steps.push({ op: "do", action: turn.name, args: { [turn.by]: Math.round(deg) } });
      if (way >= fwd.min) steps.push({ op: "do", action: fwd.name, args: { [fwd.by]: r2(way) } });
      else if (back && way <= -back.min) steps.push({ op: "do", action: back.name, args: { [back.by]: r2(-way) } });
      // Whatever comes after (grip, release) only makes sense on arrival.
      const then = far || way === most ? [] : doc.steps.slice(at + 1);
      let note = `approach(${p.what}): `;
      if (steps.length + then.length === 0) {
        // Already there. A look down shows the model so, where a rejection would only confuse the person.
        note += `you are already there, ${r2(d)} m from it; `;
        if (look) steps.push({ op: "do", action: look, args: { pan_deg: 0, tilt_deg: -50 } });
        else throw new Error(note + "do the next thing");
      }
      return { doc: { ...doc, steps: [...doc.steps.slice(0, at), ...steps, ...then] }, note };
    },

    /** What the gripper took or put down, and a note about it for the history. */
    after(run: ExecResult, pose: Pose): string {
      const spot = { x: pose.x + stand * Math.cos(pose.heading_deg * DEG), y: pose.y + stand * Math.sin(pose.heading_deg * DEG) };
      const near = (max: number, not = "") => [...places.values()].filter((p) => key(p.what) !== not).map((p) => ({ p, d: Math.hypot(p.x - spot.x, p.y - spot.y) })).filter((n) => n.d <= max).sort((a, b) => a.d - b.d)[0];
      let note = "";
      for (const s of run.steps) {
        const holds = s.status === "done" ? pack.capabilities[s.action]?.effects?.holding : undefined;
        if (holds === true) {
          const got = near(0.5)?.p;
          if (got) places.delete(key(got.what));
          carrying = got?.what ?? "a thing";
          taken = spot;
          note = `. You now hold ${carrying}`;
        } else if (holds === false && carrying) {
          const where = near(1, key(carrying));
          note = `. ${carrying} is put down, ${r2(Math.hypot(spot.x - taken.x, spot.y - taken.y))} m from where you took it${where ? ` and ${r2(where.d)} m from the middle of ${where.p.what}` : ""}`;
          places.set(key(carrying), { what: carrying, ...spot, cycle: 0 });
          carrying = null;
        }
      }
      return note;
    },
  };
}
