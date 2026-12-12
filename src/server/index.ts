// Reads the environment, loads the data files once, then listens. Nothing here is imported by tests.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { PackError, parsePack } from "../core/pack.ts";
import type { Pack } from "../core/types.ts";
import { createGateway, type JsonMode } from "./gateway.ts";
import { createPolicy } from "./policy.ts";
import { createApp, localRequestPlan, type AppConfig, type MissionEntry, type PackEntry, type WorldEntry } from "./routes.ts";
import { robotRouter } from "./robot-sessions.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const env = process.env;

function readYamlDir(dir: string): Map<string, { yaml: string; raw: Record<string, unknown> }> {
  const out = new Map<string, { yaml: string; raw: Record<string, unknown> }>();
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".yaml")).sort()) {
    const yaml = readFileSync(join(dir, name), "utf8");
    out.set(name.slice(0, -5), { yaml, raw: (YAML.parse(yaml) ?? {}) as Record<string, unknown> });
  }
  return out;
}

const packs = new Map<string, PackEntry>();
for (const [id, { yaml }] of readYamlDir(join(root, "packs"))) {
  try {
    packs.set(id, { pack: parsePack(yaml), yaml });
  } catch (e) {
    console.error(`pack ${id} does not lint, so the server will not start:`);
    for (const issue of e instanceof PackError ? e.issues : []) console.error(`  ${issue.rule} ${issue.path}: ${issue.detail}`);
    if (!(e instanceof PackError)) console.error(`  ${(e as Error).message}`);
    process.exit(1);
  }
}
if (packs.size === 0) {
  console.error("no packs in packs/, so there is nothing to serve");
  process.exit(1);
}

const worlds = new Map<string, WorldEntry>();
for (const [id, { yaml, raw }] of readYamlDir(join(root, "worlds"))) {
  worlds.set(id, { yaml, title_mk: String(raw.title_mk ?? id), packs: Array.isArray(raw.packs) ? raw.packs.map(String) : [] });
}
const missions = new Map<string, MissionEntry>();
for (const [id, { yaml, raw }] of readYamlDir(join(root, "missions"))) {
  missions.set(id, { yaml, title_mk: String(raw.title_mk ?? id), world: String(raw.world ?? "") });
}

/** An empty or commented-out value would otherwise become 0 or NaN and break every call. */
function positive(name: string, fallback: number): number {
  const raw = env[name];
  const value = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`${name}=${raw} is not a positive number`);
    process.exit(1);
  }
  return value;
}

const jsonMode = ((): JsonMode => {
  const given = env.PLANNER_JSON_MODE ?? "schema";
  if (given === "schema" || given === "object" || given === "text") return given;
  console.warn(`PLANNER_JSON_MODE=${given} is not schema|object|text, using schema`);
  return "schema";
})();

const missing = ["GATEWAY_BASE_URL", "GATEWAY_API_KEY", "MODEL_CHAT"].filter((name) => !env[name]);
const gateway =
  missing.length > 0
    ? null
    : createGateway({
        baseUrl: env.GATEWAY_BASE_URL ?? "",
        apiKey: env.GATEWAY_API_KEY ?? "",
        modelChat: env.MODEL_CHAT ?? "",
        modelStt: env.MODEL_STT ?? "",
        modelTts: env.MODEL_TTS ?? "",
        ttsVoice: env.TTS_VOICE ?? "",
        jsonMode,
        maxTokens: positive("PLANNER_MAX_TOKENS", 800),
        timeoutMs: positive("PLANNER_TIMEOUT_MS", 20000),
      });
if (!gateway) console.warn(`the gateway is not configured (${missing.join(", ")}): /api/health says down and /api/plan answers P01`);
// POLICY_URL swaps the chat model for a real VLA policy in vla mode; nothing else changes.
const policy = env.POLICY_URL
  ? createPolicy({ url: env.POLICY_URL, apiKey: env.POLICY_API_KEY || null, timeoutMs: positive("PLANNER_TIMEOUT_MS", 20000) })
  : null;
if (!env.AUDIT_KEY) console.warn("AUDIT_KEY is not set: /api/seal answers 503");

const dist = join(root, "dist");
const config: AppConfig = {
  packs,
  worlds,
  missions,
  gateway,
  policy,
  auditKey: env.AUDIT_KEY || null,
  distDir: existsSync(dist) ? dist : null,
  dataDir: join(root, "data"),
};
config.robot = robotRouter({
  packs: new Map<string, Pack>([...packs].map(([id, e]) => [id, e.pack])),
  logDir: join(root, "data", "logs"),
  secret: env.ROBOT_SECRET || null, // an empty value means "no robot routes", not "empty secret"
  requestPlan: localRequestPlan(config),
  allowedHosts: (env.ROBOT_HOSTS || undefined)?.split(",").map((h) => h.trim()).filter(Boolean),
});

const port = positive("PORT", 8080);
createApp(config).listen(port, "0.0.0.0", () => {
  console.log(
    `vezilka server on http://0.0.0.0:${port} | packs ${[...packs.keys()].join(", ")} | worlds ${worlds.size} | missions ${missions.size} | ` +
      `gateway ${gateway ? jsonMode : "not configured"} | vla ${policy ? "policy" : "model"} | site ${config.distDir ? "dist/" : "not built"}`,
  );
});
