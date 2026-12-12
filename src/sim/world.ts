// A world file (FRAMEWORK.md 7.3 plus the optional tile map, rooms and fixed/pushable flags
// of SANDBOX.md 3.3) parsed into plain data. Pure: no node, no DOM.
import { parse as parseYaml } from "yaml";
import type { Pose } from "../core/types.ts";

/** A box the robot cannot pass. x,y is its centre; w runs along x, d along y, then heading_deg turns it. */
export type Obstacle = {
  id: string;
  name_mk: string;
  x: number;
  y: number;
  w: number;
  d: number;
  h: number;
  color: string;
  heading_deg: number;
  /** Part of the building: the visitor may not move it. Wall tiles are fixed. */
  fixed: boolean;
  /** A row of this many plants along d, so the simulator knows which of them were sprayed. */
  trees?: number;
};

/** kind "object" carries size_m (its width; collision radius size_m / 2), kind "zone" carries radius_m. */
export type WorldEntity = {
  id: string;
  kind: string;
  name_mk: string;
  x: number;
  y: number;
  color: string;
  size_m?: number;
  radius_m?: number;
  grippable: boolean;
  pushable: boolean;
  fixed: boolean;
  /** An insect trap: the row (an obstacle id) it stands for, and what hangs in it until somebody reads it. */
  trap?: { row: string; moths: number };
};

/** What a sprayer needs to know about the field. */
export type FieldConditions = {
  wind_mps: number;
  tank_l: number;
  /** Moths in one trap from which a row is treated. */
  threshold: number;
  /** Litres for one metre of one row, seen from one side. */
  l_per_m: number;
  /** How far from the robot's centre the nozzles still reach a row. */
  reach_m: number;
  /** What is sprayed, as the register names it. */
  product_mk: string;
  pest_mk: string;
};

/** x,y is the lower-left corner here, unlike obstacles and entities. Drawing only. */
export type Room = { id: string; title_mk: string; x: number; y: number; w: number; d: number };

export type World = {
  world: 1;
  id: string;
  title_mk: string;
  size_m: { x: number; y: number };
  start: Pose;
  packs: string[];
  obstacles: Obstacle[];
  entities: WorldEntity[];
  rooms: Room[];
  field?: FieldConditions;
};

const WALL_COLOR = "#B4ADA1";
const OBSTACLE_COLOR = "#9C7B5B";
const ENTITY_COLOR = "#CCCCCC";

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates everything and throws one Error naming every problem. */
export function parseWorld(yamlText: string): World {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (e) {
    throw new Error(`world: not valid YAML: ${(e as Error).message}`);
  }
  if (!isRec(raw)) throw new Error("world: the file must be a mapping");

  const problems: string[] = [];
  const bad = (path: string, detail: string): void => void problems.push(`${path}: ${detail}`);
  const num = (v: unknown, path: string, min?: number): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      bad(path, `must be a number, got ${JSON.stringify(v) ?? "nothing"}`);
      return 0;
    }
    if (min !== undefined && v < min) bad(path, `must be at least ${min}, got ${v}`);
    return v;
  };
  const str = (v: unknown, path: string): string => {
    if (typeof v !== "string" || v === "") {
      bad(path, "must be a non-empty string");
      return "";
    }
    return v;
  };
  const text = (v: unknown, dflt: string): string => (typeof v === "string" && v !== "" ? v : dflt);
  const flag = (v: unknown, path: string, dflt: boolean): boolean => {
    if (v === undefined || v === null) return dflt;
    if (typeof v !== "boolean") {
      bad(path, "must be true or false");
      return dflt;
    }
    return v;
  };
  const rec = (v: unknown, path: string): Record<string, unknown> => {
    if (!isRec(v)) {
      bad(path, "must be a mapping");
      return {};
    }
    return v;
  };
  const arr = (v: unknown, path: string): unknown[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      bad(path, "must be a list");
      return [];
    }
    return v;
  };

  if (raw["world"] !== 1) bad("world", "must be 1");
  const id = str(raw["id"], "id");
  const title_mk = str(raw["title_mk"], "title_mk");

  const sizeRaw = rec(raw["size_m"], "size_m");
  const size_m = { x: num(sizeRaw["x"], "size_m.x", 0.1), y: num(sizeRaw["y"], "size_m.y", 0.1) };

  const startRaw = rec(raw["start"], "start");
  const start: Pose = {
    x: num(startRaw["x"], "start.x"),
    y: num(startRaw["y"], "start.y"),
    heading_deg: num(startRaw["heading_deg"], "start.heading_deg"),
  };
  if (start.x < 0 || start.x > size_m.x || start.y < 0 || start.y > size_m.y) {
    bad("start", `(${start.x}, ${start.y}) is outside the world`);
  }

  const packs = arr(raw["packs"], "packs").map((v, i) => str(v, `packs[${i}]`));
  if (packs.length === 0) bad("packs", "must name at least one pack");

  const obstacles: Obstacle[] = [];

  // Wall tiles become ordinary fixed obstacle boxes; a horizontal run becomes one box.
  const tiles = raw["tiles"];
  if (tiles !== undefined) {
    const tile_m = raw["tile_m"] === undefined ? null : num(raw["tile_m"], "tile_m", 0.01);
    const rows = arr(tiles, "tiles").map((v, i) => str(v, `tiles[${i}]`));
    if (tile_m === null) bad("tiles", "needs tile_m");
    const cols = rows[0]?.length ?? 0;
    rows.forEach((row, i) => {
      if (row.length !== cols) bad(`tiles[${i}]`, `has ${row.length} characters, row 0 has ${cols}`);
      if (/[^#.]/.test(row)) bad(`tiles[${i}]`, "may only hold '#' and '.'");
    });
    if (tile_m !== null && rows.length > 0) {
      if (Math.abs(cols * tile_m - size_m.x) > 1e-9) {
        bad("tiles", `${cols} columns of ${tile_m} m is ${cols * tile_m} m, but size_m.x is ${size_m.x}`);
      }
      if (Math.abs(rows.length * tile_m - size_m.y) > 1e-9) {
        bad("tiles", `${rows.length} rows of ${tile_m} m is ${rows.length * tile_m} m, but size_m.y is ${size_m.y}`);
      }
      // The first row is the top of the plan, so row 0 is the largest y.
      rows.forEach((row, r) => {
        for (let c = 0; c < row.length; c++) {
          if (row[c] !== "#") continue;
          let end = c;
          while (row[end + 1] === "#") end++;
          const run = end - c + 1;
          obstacles.push({
            id: `wall_${r}_${c}`,
            name_mk: "ѕид",
            x: (c + run / 2) * tile_m,
            y: (rows.length - 1 - r + 0.5) * tile_m,
            w: run * tile_m,
            d: tile_m,
            h: 1.2,
            color: WALL_COLOR,
            heading_deg: 0,
            fixed: true,
          });
          c = end;
        }
      });
    }
  }

  for (const [i, v] of arr(raw["obstacles"], "obstacles").entries()) {
    const o = rec(v, `obstacles[${i}]`);
    const oid = str(o["id"], `obstacles[${i}].id`);
    obstacles.push({
      id: oid,
      name_mk: text(o["name_mk"], oid),
      x: num(o["x"], `obstacles[${i}].x`),
      y: num(o["y"], `obstacles[${i}].y`),
      w: num(o["w"], `obstacles[${i}].w`, 0.001),
      d: num(o["d"], `obstacles[${i}].d`, 0.001),
      h: o["h"] === undefined ? 0.5 : num(o["h"], `obstacles[${i}].h`, 0),
      color: text(o["color"], OBSTACLE_COLOR),
      heading_deg: o["heading_deg"] === undefined ? 0 : num(o["heading_deg"], `obstacles[${i}].heading_deg`),
      fixed: flag(o["fixed"], `obstacles[${i}].fixed`, false),
      ...(o["trees"] === undefined ? {} : { trees: num(o["trees"], `obstacles[${i}].trees`, 1) }),
    });
  }

  const trapOf = (t: Record<string, unknown>, path: string) => {
    const row = str(t["row"], `${path}.row`);
    if (!obstacles.some((x) => x.id === row && x.trees)) bad(`${path}.row`, `"${row}" is not a row of trees`);
    return { row, moths: num(t["moths"], `${path}.moths`, 0) };
  };
  const entities: WorldEntity[] = [];
  for (const [i, v] of arr(raw["entities"], "entities").entries()) {
    const o = rec(v, `entities[${i}]`);
    const eid = str(o["id"], `entities[${i}].id`);
    const kind = o["kind"];
    if (kind !== "object" && kind !== "zone") {
      bad(`entities[${i}].kind`, `must be "object" or "zone", got ${JSON.stringify(kind)}`);
      continue;
    }
    const grippable = flag(o["grippable"], `entities[${i}].grippable`, false);
    entities.push({
      id: eid,
      kind,
      name_mk: text(o["name_mk"], eid),
      x: num(o["x"], `entities[${i}].x`),
      y: num(o["y"], `entities[${i}].y`),
      color: text(o["color"], ENTITY_COLOR),
      ...(kind === "object"
        ? { size_m: num(o["size_m"], `entities[${i}].size_m`, 0.001) }
        : { radius_m: num(o["radius_m"], `entities[${i}].radius_m`, 0.001) }),
      grippable,
      pushable: flag(o["pushable"], `entities[${i}].pushable`, grippable),
      fixed: flag(o["fixed"], `entities[${i}].fixed`, false),
      ...(o["trap"] === undefined ? {} : { trap: trapOf(rec(o["trap"], `entities[${i}].trap`), `entities[${i}].trap`) }),
    });
  }
  const f = raw["field"] === undefined ? null : rec(raw["field"], "field");
  const field: FieldConditions | null = f && {
    wind_mps: num(f["wind_mps"], "field.wind_mps", 0),
    tank_l: num(f["tank_l"], "field.tank_l", 0),
    threshold: num(f["threshold"], "field.threshold", 1),
    l_per_m: num(f["l_per_m"], "field.l_per_m", 0),
    reach_m: num(f["reach_m"], "field.reach_m", 0.1),
    product_mk: str(f["product_mk"], "field.product_mk"),
    pest_mk: str(f["pest_mk"], "field.pest_mk"),
  };

  const rooms: Room[] = arr(raw["rooms"], "rooms").map((v, i) => {
    const o = rec(v, `rooms[${i}]`);
    return {
      id: str(o["id"], `rooms[${i}].id`),
      title_mk: str(o["title_mk"], `rooms[${i}].title_mk`),
      x: num(o["x"], `rooms[${i}].x`),
      y: num(o["y"], `rooms[${i}].y`),
      w: num(o["w"], `rooms[${i}].w`, 0),
      d: num(o["d"], `rooms[${i}].d`, 0),
    };
  });

  const seen = new Set<string>(["robot"]);
  for (const bid of [...obstacles.map((o) => o.id), ...entities.map((e) => e.id), ...rooms.map((r) => r.id)]) {
    if (bid !== "" && seen.has(bid)) bad("ids", `"${bid}" is used twice ("robot" is reserved)`);
    seen.add(bid);
  }

  if (problems.length > 0) throw new Error(`world ${typeof raw["id"] === "string" ? raw["id"] : "?"}: ${problems.join("; ")}`);
  return { world: 1, id, title_mk, size_m, start, packs, obstacles, entities, rooms, ...(field ? { field } : {}) };
}
