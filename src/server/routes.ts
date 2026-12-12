// Every public HTTP route. The link is public, so each request is checked at the boundary and
// no upstream header or body is ever echoed back.
import { createHash, createHmac } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import express, { type NextFunction, type Request, type Response } from "express";
import { canonicalJson } from "../core/audit.ts";
import { msg } from "../core/messages.mk.ts";
import type { PlanDelta } from "../core/planner.ts";
import { THINK_ALOUD, buildMessages } from "../core/prompt.ts";
import { specialiseSchema } from "../core/schema.ts";
import type { Budget, Observation, Pack, PlanInput, PlanResponse, RequestPlan, Scalar, Violation } from "../core/types.ts";
import type { Gateway } from "./gateway.ts";
import type { Policy } from "./policy.ts";

export type PackEntry = { pack: Pack; yaml: string };
export type WorldEntry = { yaml: string; title_mk: string; packs: string[] };
export type MissionEntry = { yaml: string; title_mk: string; world: string };

export type AppConfig = {
  packs: Map<string, PackEntry>;
  worlds: Map<string, WorldEntry>;
  missions: Map<string, MissionEntry>;
  /** null: the gateway is not configured. The server still runs; /api/plan answers P01. */
  gateway: Gateway | null;
  /** When set, vla mode is driven by this policy instead of the chat model. */
  policy?: Policy | null;
  auditKey: string | null;
  /** Built site, served at / when it exists. */
  distDir: string | null;
  dataDir: string;
  /** Mounted at /api/robot (section 9.2). It answers 404 without a shared secret. */
  robot?: express.Router | null;
  now?: () => number;
  log?: (line: string) => void;
};

type ErrorCode = "P01" | "P05" | "P06" | "P07" | "P08" | "S04";

const LEASE_MS = 90_000;
const RATE_PER_MIN = 120; // a vla run looks about every two seconds, and a venue shares one address
const MAX_TEXT = 500;
const MAX_TTS_TEXT = 300;
const MAX_IMAGE_B64 = 280_000; // 200 kB of JPEG in base64
const AUDIO_TYPES = new Set(["audio/webm", "audio/mp4", "audio/ogg", "audio/wav", "audio/x-wav", "audio/wave"]);
const IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const oneLine = (s: string, max: number): string => s.replace(/\s+/g, " ").slice(0, max);

function checkObservation(raw: unknown): { ok: false; reason: string } | { ok: true; obs: PlanInput["observation"] } {
  if (!isObj(raw)) return { ok: false, reason: "observation is missing" };
  if (!isObj(raw.sensors)) return { ok: false, reason: "observation.sensors is missing" };
  const sensorEntries = Object.entries(raw.sensors);
  if (sensorEntries.length > 50) return { ok: false, reason: "too many sensors" };
  const sensors: Record<string, Scalar | null> = {};
  for (const [name, value] of sensorEntries) {
    if (name.length > 60) return { ok: false, reason: "sensor name too long" };
    if (value === null || typeof value === "boolean" || isNum(value) || (typeof value === "string" && value.length <= 100)) {
      sensors[name] = value as Scalar | null;
    } else return { ok: false, reason: `sensor ${name} has no usable value` };
  }
  let pose: Observation["pose"] = null;
  if (raw.pose !== null && raw.pose !== undefined) {
    const p = raw.pose;
    if (!isObj(p) || !isNum(p.x) || !isNum(p.y) || !isNum(p.heading_deg)) return { ok: false, reason: "pose is malformed" };
    pose = { x: p.x, y: p.y, heading_deg: p.heading_deg };
  }
  if (!Array.isArray(raw.entities)) return { ok: false, reason: "observation.entities is missing" };
  if (raw.entities.length > 50) return { ok: false, reason: "too many entities" };
  const entities: Observation["entities"] = [];
  for (const e of raw.entities) {
    if (!isObj(e) || !isStr(e.id, 80) || !isStr(e.kind, 40) || !isStr(e.name_mk, 120)) return { ok: false, reason: "entity is malformed" };
    const out: Observation["entities"][number] = { id: e.id, kind: e.kind, name_mk: e.name_mk };
    for (const key of ["x", "y", "distance_m", "bearing_deg", "w_m", "d_m"] as const) {
      const v = e[key];
      if (v === undefined) continue;
      if (!isNum(v)) return { ok: false, reason: `entity ${e.id}.${key} is not a number` };
      out[key] = v;
    }
    if (e.note !== undefined) {
      if (!isStr(e.note, 160)) return { ok: false, reason: `entity ${e.id}.note is not a short text` };
      out.note = e.note;
    }
    entities.push(out);
  }
  return { ok: true, obs: { t: isNum(raw.t) ? raw.t : 0, sensors, pose, entities } };
}

/** Everything a public request may set. Anything else (model, temperature, prompt) is server-side. */
export function checkPlanInput(
  raw: unknown,
  packs: Map<string, PackEntry>,
): { ok: false; reason: string; code?: ErrorCode } | { ok: true; input: PlanInput; pack: Pack } {
  if (!isObj(raw)) return { ok: false, reason: "body is not an object" };
  if (!isStr(raw.session, 100)) return { ok: false, reason: "session is missing" };
  if (!isStr(raw.pack_id, 80)) return { ok: false, reason: "pack_id is missing" };
  const entry = packs.get(raw.pack_id);
  if (!entry) return { ok: false, reason: `unknown pack_id ${JSON.stringify(raw.pack_id.slice(0, 40))}` };
  if (raw.mode !== "command" && raw.mode !== "goal" && raw.mode !== "vla") return { ok: false, reason: "mode must be command, goal or vla" };
  if (typeof raw.text !== "string" || raw.text.trim() === "" || raw.text.length > MAX_TEXT) {
    return { ok: false, reason: "text is empty or longer than 500 characters" };
  }
  const obs = checkObservation(raw.observation);
  if (!obs.ok) return obs;

  // In vla the model sees the frame and the sensors only: safety keeps the pose, the model never gets it.
  const observation = raw.mode === "vla" ? { ...obs.obs, pose: null, entities: [] } : obs.obs;
  const input: PlanInput = { session: raw.session, pack_id: raw.pack_id, mode: raw.mode, text: raw.text, observation };

  if (raw.image !== undefined && raw.image !== null) {
    const img = raw.image;
    if (!isObj(img) || typeof img.mime !== "string" || !IMAGE_TYPES.has(img.mime) || !isStr(img.data_b64, MAX_IMAGE_B64) || !isNum(img.width) || !isNum(img.height)) {
      return { ok: false, reason: "image is malformed, not jpeg or png, or larger than 200 kB" };
    }
    input.image = { mime: img.mime as "image/jpeg" | "image/png", data_b64: img.data_b64, width: img.width, height: img.height };
  }
  if (raw.mode === "vla" && !input.image) return { ok: false, reason: "vla needs one camera frame", code: "S04" };
  if (raw.clarifications !== undefined) {
    if (!Array.isArray(raw.clarifications) || raw.clarifications.length > 2) return { ok: false, reason: "too many clarifications" };
    input.clarifications = raw.clarifications.map((c) => {
      if (!isObj(c) || !isStr(c.question, MAX_TEXT) || typeof c.answer !== "string" || c.answer.length > MAX_TEXT) throw badBody("clarification is malformed");
      return { question: c.question, answer: c.answer };
    });
  }
  if (raw.history !== undefined) {
    if (!Array.isArray(raw.history)) return { ok: false, reason: "history is not an array" };
    input.history = raw.history.slice(-8).map((h) => {
      if (typeof h !== "string") throw badBody("history line is not a string");
      return oneLine(h, 300);
    });
  }
  if (raw.mode === "goal" && raw.think === true) input.think = true;
  if (raw.mode === "vla" && raw.memory !== undefined) {
    // Names in it were written by the model about the person's words, so it is data like the instruction.
    if (!isStr(raw.memory, 2000)) return { ok: false, reason: "memory is not a short text" };
    input.memory = raw.memory.replace(/<{2,}/g, "<").replace(/>{2,}/g, ">");
  }
  if (raw.left !== undefined) {
    const l = raw.left;
    if (!isObj(l) || !isNum(l.cycles) || !isNum(l.actions) || !isNum(l.distance_m) || !isNum(l.time_s) || !isNum(l.model_calls)) {
      return { ok: false, reason: "left is malformed" };
    }
    input.left = { cycles: l.cycles, actions: l.actions, distance_m: l.distance_m, time_s: l.time_s, model_calls: l.model_calls } satisfies Budget;
  }
  if (raw.feedback !== undefined) {
    const f = raw.feedback;
    if (!isObj(f) || typeof f.raw !== "string" || !Array.isArray(f.violations) || f.violations.length > 10) {
      return { ok: false, reason: "feedback is malformed" };
    }
    const violations: Violation[] = [];
    for (const v of f.violations) {
      if (!isObj(v) || typeof v.rule !== "string" || typeof v.path !== "string" || typeof v.detail !== "string" || typeof v.message_mk !== "string") {
        return { ok: false, reason: "feedback violation is malformed" };
      }
      violations.push({ rule: oneLine(v.rule, 10), path: oneLine(v.path, 60), message_mk: oneLine(v.message_mk, 200), detail: oneLine(v.detail, 200) });
    }
    input.feedback = { raw: f.raw.slice(0, 4000), violations };
  }
  return { ok: true, input, pack: entry.pack };
}

function badBody(reason: string): Error {
  return Object.assign(new Error(reason), { badBody: true });
}

/** One model call, by the chat model or, in vla mode with a policy configured, by the policy. */
async function runPlan(
  config: AppConfig,
  pack: Pack,
  input: PlanInput,
  signal?: AbortSignal,
  onDelta?: (d: PlanDelta) => void,
): Promise<PlanResponse & { finish_reason: string | null }> {
  if (input.mode === "vla" && config.policy) {
    if (!input.image) throw Object.assign(new Error("vla needs one camera frame"), { code: "S04", status: 400 });
    const out = await config.policy.act({ pack, instruction: input.text, image: input.image, sensors: input.observation.sensors, signal });
    return { raw: out.raw, latency_ms: out.latencyMs, model: "policy", finish_reason: null };
  }
  const gateway = config.gateway;
  if (!gateway) throw Object.assign(new Error("the gateway is not configured"), { code: "P01", status: 502 });
  const messages = buildMessages(pack, input);
  const { jsonMode } = gateway.info();
  // A constrained answer has no room for anything but the JSON.
  if (onDelta && jsonMode === "text") messages[0]!.content += THINK_ALOUD;
  const schema = jsonMode === "schema" ? specialiseSchema(pack, input.mode) : null;
  const out = await gateway.chat(messages, schema, signal, input.think, onDelta);
  return {
    raw: out.raw,
    latency_ms: out.latencyMs,
    model: out.model ?? undefined,
    prompt_sha256: createHash("sha256").update(JSON.stringify(messages)).digest("hex"),
    finish_reason: out.finishReason,
  };
}

export function createApp(config: AppConfig): express.Express {
  const now = config.now ?? Date.now;
  const log = config.log ?? ((line: string) => console.log(line));
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  const fail = (res: Response, status: number, code: ErrorCode, reason: string): void => {
    log(`[api] ${status} ${code} ${reason}`);
    res.status(status).json({ error: { code, message_mk: msg(code) } });
  };

  // ---- per-IP rate limit, in memory, across plan, stt and tts
  const hits = new Map<string, number[]>();
  const rateLimit = (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip ?? "unknown";
    const t = now();
    if (hits.size > 5000) hits.clear(); // ponytail: crude cap; a real limiter if the demo ever needs one
    const window = (hits.get(ip) ?? []).filter((at) => t - at < 60_000);
    if (window.length >= RATE_PER_MIN) {
      hits.set(ip, window);
      fail(res, 429, "P05", `rate limit: ${ip}`);
      return;
    }
    window.push(t);
    hits.set(ip, window);
    next();
  };

  // ---- one live goal run at a time
  let lease: { session: string; at: number } | null = null;
  const leaseAlive = (t: number): boolean => lease !== null && t - lease.at <= LEASE_MS;
  const takeLease = (session: string): boolean => {
    const t = now();
    if (!leaseAlive(t)) lease = null;
    if (lease && lease.session !== session) return false;
    lease = { session, at: t };
    return true;
  };

  const clientSignal = (res: Response): AbortSignal => {
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) ac.abort(new Error("client disconnected"));
    });
    return ac.signal;
  };

  // ---- POST /api/plan
  app.post("/api/plan", rateLimit, express.json({ limit: "400kb" }), async (req, res) => {
    let checked;
    try {
      checked = checkPlanInput(req.body, config.packs);
    } catch (e) {
      fail(res, 400, "P07", (e as Error).message);
      return;
    }
    if (!checked.ok) {
      fail(res, 400, checked.code ?? "P07", checked.reason);
      return;
    }
    const { input, pack } = checked;
    if (input.mode !== "command" && !takeLease(input.session)) {
      fail(res, 409, "P08", "the goal lease is held by another session");
      return;
    }
    if (!config.gateway && !(input.mode === "vla" && config.policy)) {
      fail(res, 502, "P01", "the gateway is not configured");
      return;
    }
    const signal = clientSignal(res);
    // A client that asks for it watches the answer being written: one JSON line per piece, then the usual body.
    const onDelta = req.headers.accept !== "application/x-ndjson" ? undefined : (d: PlanDelta): void => {
      if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" });
      res.write(JSON.stringify(d) + "\n");
    };
    try {
      const out = await runPlan(config, pack, input, signal, onDelta);
      if (input.mode !== "command") takeLease(input.session); // a slow answer must not eat the lease
      if (res.headersSent) res.end(JSON.stringify(out));
      else res.json(out);
    } catch (err) {
      if (signal.aborted) {
        log("[api] plan abandoned: client disconnected");
        return;
      }
      const f = err as { code?: ErrorCode; status?: number; reason?: string };
      const code = f.code ?? "P01";
      const reason = f.reason ?? `chat failed: ${(err as Error).message}`;
      if (!res.headersSent) return fail(res, f.status ?? 502, code, reason);
      log(`[api] mid-answer ${code} ${reason}`);
      res.end(JSON.stringify({ error: { code, message_mk: msg(code) } }));
    }
  });

  // ---- POST /api/goal/end
  app.post("/api/goal/end", express.json({ limit: "2kb" }), (req, res) => {
    const session = (req.body as { session?: unknown } | undefined)?.session;
    if (!isStr(session, 100)) {
      fail(res, 400, "P07", "session is missing");
      return;
    }
    if (lease?.session === session) lease = null;
    res.json({ ok: true });
  });

  // ---- POST /api/stt
  app.post("/api/stt", rateLimit, express.raw({ type: () => true, limit: "2mb" }), async (req, res) => {
    const contentType = String(req.headers["content-type"] ?? "");
    const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!AUDIO_TYPES.has(mime)) {
      fail(res, 400, "P07", `unsupported audio type ${mime || "(none)"}`);
      return;
    }
    const body: unknown = req.body;
    if (!(body instanceof Uint8Array) || body.length === 0) {
      fail(res, 400, "P07", "the audio body is empty");
      return;
    }
    const gateway = config.gateway;
    if (!gateway) {
      fail(res, 502, "P01", "the gateway is not configured");
      return;
    }
    const signal = clientSignal(res);
    try {
      res.json({ text: await gateway.transcribe(body, contentType, signal) });
    } catch (err) {
      if (signal.aborted) return;
      const f = err as { code?: ErrorCode; status?: number; reason?: string };
      fail(res, f.status ?? 502, f.code ?? "P01", f.reason ?? `stt failed: ${(err as Error).message}`);
    }
  });

  // ---- POST /api/tts
  app.post("/api/tts", rateLimit, express.json({ limit: "8kb" }), async (req, res) => {
    const text = (req.body as { text?: unknown } | undefined)?.text;
    if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TTS_TEXT) {
      fail(res, 400, "P07", "the text is empty or longer than 300 characters");
      return;
    }
    const gateway = config.gateway;
    if (!gateway) {
      fail(res, 502, "P01", "the gateway is not configured");
      return;
    }
    const signal = clientSignal(res);
    try {
      const audio = await gateway.speak(text, signal);
      res.setHeader("content-type", audio.contentType);
      res.setHeader("cache-control", "no-store");
      await pipeline(Readable.fromWeb(audio.body as unknown as NodeReadableStream<Uint8Array>), res);
    } catch (err) {
      if (signal.aborted) return;
      if (res.headersSent) {
        log(`[api] tts broke mid-stream: ${(err as Error).message}`);
        res.destroy();
        return;
      }
      const f = err as { code?: ErrorCode; status?: number; reason?: string };
      fail(res, f.status ?? 502, f.code ?? "P01", f.reason ?? `tts failed: ${(err as Error).message}`);
    }
  });

  // ---- POST /api/seal
  app.post("/api/seal", rateLimit, express.json({ limit: "8kb" }), async (req, res) => {
    const body = req.body as { session?: unknown; records?: unknown; head?: unknown } | undefined;
    if (!isStr(body?.session, 100) || !Number.isInteger(body?.records) || (body.records as number) < 0 || !isStr(body?.head, 200)) {
      fail(res, 400, "P07", "the seal body is malformed");
      return;
    }
    if (!config.auditKey) {
      // messages.mk.ts has no sentence for a missing server key (see report).
      log("[api] 503 seal: AUDIT_KEY is not set");
      res.status(503).json({ error: { code: "no_audit_key", message_mk: "Серверот не може да потпише дневник: нема клуч." } });
      return;
    }
    const sealed = { session: body.session, records: body.records as number, head: body.head, sealed_at: new Date(now()).toISOString() };
    const mac = createHmac("sha256", config.auditKey).update(canonicalJson(sealed)).digest("hex");
    try {
      await mkdir(config.dataDir, { recursive: true });
      await appendFile(join(config.dataDir, "seals.jsonl"), JSON.stringify({ ...sealed, mac }) + "\n");
    } catch (e) {
      log(`[api] seal not stored: ${(e as Error).message}`);
      fail(res, 502, "P01", "the seal could not be stored");
      return;
    }
    res.json({ sealed_at: sealed.sealed_at, mac });
  });

  // ---- GET /api/health
  app.get("/api/health", async (_req, res) => {
    const gateway = config.gateway;
    const info = gateway?.info() ?? null;
    const status = gateway ? await gateway.status() : { up: false, models: [] };
    res.json({
      ok: true,
      gateway: status.up ? "up" : "down",
      json_mode: info?.jsonMode ?? null,
      model: info?.model ?? null,
      queue: gateway?.queued() ?? 0,
      goal_busy: leaseAlive(now()),
      vla: config.policy ? "policy" : "model",
      stt: info?.stt ?? false,
      tts: info?.tts ?? false,
    });
  });

  // ---- GET /api/catalog
  app.get("/api/catalog", (_req, res) => {
    res.json({
      packs: [...config.packs].map(([id, e]) => ({ id, title_mk: e.pack.title_mk })),
      worlds: [...config.worlds].map(([id, w]) => ({ id, title_mk: w.title_mk, packs: w.packs })),
      missions: [...config.missions].map(([id, m]) => ({ id, title_mk: m.title_mk, world: m.world })),
    });
  });

  // ---- the data files, from the whitelist read at startup: no path ever comes from a request
  const serveYaml =
    (files: Map<string, { yaml: string }>) =>
    (req: Request, res: Response): void => {
      const name = String(req.params.file ?? "");
      const entry = name.endsWith(".yaml") ? files.get(name.slice(0, -5)) : undefined;
      if (!entry) {
        res.status(404).type("text/plain; charset=utf-8").send("not found");
        return;
      }
      res.type("text/yaml; charset=utf-8").send(entry.yaml);
    };
  app.get("/packs/:file", serveYaml(config.packs));
  app.get("/worlds/:file", serveYaml(config.worlds));
  app.get("/missions/:file", serveYaml(config.missions));

  if (config.robot) app.use("/api/robot", config.robot);
  if (config.distDir) app.use(express.static(config.distDir));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (err as { type?: string }).type;
    if (type === "entity.too.large" || type === "entity.parse.failed" || type === "encoding.unsupported" || (err as { badBody?: boolean }).badBody) {
      fail(res, 400, "P07", `bad request body: ${type ?? (err as Error).message}`);
      return;
    }
    log(`[api] 500 ${(err as Error)?.message ?? "unknown error"}`);
    if (res.headersSent) res.destroy();
    else res.status(500).json({ error: { code: "P01", message_mk: msg("P01") } });
  });

  return app;
}

/** requestPlan for code running inside this process (section 9.2), without the HTTP hop. */
export function localRequestPlan(config: AppConfig): RequestPlan {
  return async (input: PlanInput, signal?: AbortSignal): Promise<PlanResponse> => {
    const checked = checkPlanInput(input, config.packs);
    if (!checked.ok) throw Object.assign(new Error(checked.reason), { code: checked.code ?? "P07" });
    return (await runPlan(config, checked.pack, checked.input, signal)) as PlanResponse;
  };
}
