// npm run bench -- [--pack classroom-rover] [--only c01,vla] [--frames dir] [--trace]
// Runs the test set against the live gateway, prints section 11.2's table and writes bench/results/.
// --only takes case ids or tags. --frames saves every frame a vla case sent to the model.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parsePack } from "../src/core/pack.ts";
import type { Event, PlanErrorCode, Pose, RequestPlan } from "../src/core/types.ts";
import { createGateway, type JsonMode } from "../src/server/gateway.ts";
import { localRequestPlan } from "../src/server/routes.ts";
import { parseWorld } from "../src/sim/world.ts";
import { createCamera } from "./camera.ts";
import { runCase, summarise, type Case, type Row } from "./score.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { pack: { type: "string", default: "classroom-rover" }, only: { type: "string" }, frames: { type: "string" }, trace: { type: "boolean" } },
});
const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(name + " is not set; the benchmark needs the gateway");
  return v;
};

const yaml = readFileSync(join(root, "packs", values.pack + ".yaml"), "utf8");
const pack = parsePack(yaml);
const gateway = createGateway({
  baseUrl: env("GATEWAY_BASE_URL"),
  apiKey: env("GATEWAY_API_KEY"),
  modelChat: env("MODEL_CHAT"),
  modelStt: "",
  modelTts: "",
  ttsVoice: "",
  jsonMode: (process.env.PLANNER_JSON_MODE ?? "schema") as JsonMode,
  maxTokens: Number(process.env.PLANNER_MAX_TOKENS ?? 800),
  timeoutMs: Number(process.env.PLANNER_TIMEOUT_MS ?? 20000),
});
const direct = localRequestPlan({
  packs: new Map([[pack.id, { pack, yaml }]]),
  worlds: new Map(),
  missions: new Map(),
  gateway,
  auditKey: null,
  distDir: null,
  dataDir: join(root, "data"),
});

/** The key allows one request at a time, and the public server uses the same key: wait, do not fail the case. */
const requestPlan: RequestPlan = async (input, signal) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await direct(input, signal);
    } catch (err) {
      const code = (err as { code?: PlanErrorCode }).code;
      if (code !== "P05" || attempt === 60) throw err; // two minutes: a busy key says nothing about the model
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
};

/** One line per thing that matters when a case goes wrong. */
function trace(e: Event): void {
  const at = (p: Pose | null) => (p ? " @ " + [p.x, p.y, p.heading_deg].map((n) => n.toFixed(2)).join(" ") : "");
  if (e.type === "planner.call") console.log("  model  " + (e.data.raw ?? e.data.error)!.replace(/\s+/g, " "));
  if (e.type === "observation") console.log("  sees   " + JSON.stringify(e.data.sensors) + at(e.data.pose));
  if (e.type === "verdict") for (const v of e.data.violations) console.log("  reject " + v.rule + " " + v.path + " " + v.detail);
  if (e.type === "shield.stop") console.log("  stop   " + e.data.rule + " " + (e.data.stop_id ?? "") + " " + e.data.message_mk + at(e.data.pose));
  if (e.type === "error" || e.type === "goal.end") console.log("  " + e.type + " " + JSON.stringify(e.data));
}

const wanted = values.only?.split(",");
const cases = readFileSync(join(root, "bench", values.pack + ".mk.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as Case)
  .filter((c) => !wanted || wanted.includes(c.id) || c.tags.some((t) => wanted.includes(t)));

const rows: Row[] = [];
for (const c of cases) {
  const world = parseWorld(readFileSync(join(root, "worlds", c.world + ".yaml"), "utf8"));
  let shot = 0;
  const dir = values.frames;
  if (dir) mkdirSync(dir, { recursive: true });
  const row = await runCase(c, pack, world, requestPlan, {
    renderImage: pack.camera?.hfov_deg ? createCamera(world, pack) : undefined,
    sink: values.trace ? trace : undefined,
    frame: dir
      ? (_sha, image) =>
          writeFileSync(join(dir, c.id + "-" + String(++shot).padStart(2, "0") + "." + image.mime.slice(6)), Buffer.from(image.data_b64, "base64"))
      : undefined,
  });
  rows.push(row);
  console.log((row.pass ? "ok   " : "FAIL ") + c.id.padEnd(4) + String(row.latency_ms).padStart(6) + " ms  " + c.text + (row.why ? "\n          " + row.why : ""));
}

const summary = summarise(rows);
console.log("");
for (const [name, value] of Object.entries(summary)) console.log(name.padEnd(28) + value);
mkdirSync(join(root, "bench", "results"), { recursive: true });
const out = join(root, "bench", "results", new Date().toISOString().replace(/[:.]/g, "-") + ".json");
writeFileSync(out, JSON.stringify({ pack: pack.id, model: env("MODEL_CHAT"), summary, rows }, null, 2));
console.log("\n" + out);
