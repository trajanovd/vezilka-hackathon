// Worlds, packs and missions are files in the repository. Adding a file adds it here; no code changes.
import { parse } from "yaml";
import { parsePack } from "../core/pack.ts";
import type { Pack } from "../core/types.ts";
import { parseWorld, type World } from "../sim/world.ts";
import type { Mission } from "./contracts.ts";

const raw = (files: Record<string, unknown>) =>
  new Map(Object.entries(files).map(([path, text]) => [/([^/]+)\.yaml$/.exec(path)![1]!, text as string]));
// Vite reads these calls at build time, so their options must be written out in each one.
const worlds = raw(import.meta.glob("../../worlds/*.yaml", { query: "?raw", import: "default", eager: true }));
const packs = raw(import.meta.glob("../../packs/*.yaml", { query: "?raw", import: "default", eager: true }));
const missionFiles = raw(import.meta.glob("../../missions/*.yaml", { query: "?raw", import: "default", eager: true }));

const need = (map: Map<string, string>, id: string, what: string) => {
  const text = map.get(id);
  if (text === undefined) throw new Error(`no ${what} "${id}"`);
  return text;
};
export const world = (id: string): World => parseWorld(need(worlds, id, "world"));
export const packSource = (id: string): string => need(packs, id, "pack");
export const pack = (id: string): Pack => parsePack(packSource(id));

const ORDER = ["order", "condition", "loop", "challenge"];
const place = (id: string) => (ORDER.indexOf(id) + 1 || 99);
export const missions: Mission[] = [...missionFiles.values()].map((t) => parse(t) as Mission).sort((a, b) => place(a.id) - place(b.id));

/** The two worlds still being designed. A world file with the same id takes the place of its line. */
const SOON = [{ id: "farm", title_mk: "Земјоделство" }, { id: "energy", title_mk: "Енергетика" }];
export const worldList = [
  ...[...worlds.keys()].map((id) => ({ id, title_mk: world(id).title_mk, live: true })),
  ...SOON.filter((s) => !worlds.has(s.id)).map((s) => ({ ...s, live: false })),
];
