import { afterEach, describe, expect, test } from "vitest";
import { createServer, type Server } from "node:http";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync as read } from "node:fs";
import YAML from "yaml";
import { canonicalJson } from "../src/core/audit.ts";
import { msg } from "../src/core/messages.mk.ts";
import { httpRequestPlan } from "../src/core/planner.ts";
import { createGateway, type JsonMode } from "../src/server/gateway.ts";
import { createApp, type AppConfig } from "../src/server/routes.ts";
import { createPolicy, stepsFromChunk } from "../src/server/policy.ts";
import type { Pack } from "../src/core/types.ts";

const KEY = "SENTINEL-KEY-must-never-leak";
const UPSTREAM_BODY = "UPSTREAM-SECRET-BODY";
const UPSTREAM_HEADER = "UPSTREAM-SECRET-HEADER";
const PLAN_JSON = '{"v":1,"kind":"plan","say":"Ќе возам.","steps":[{"op":"do","action":"drive","args":{"distance_m":1}}]}';

const packYaml = read(new URL("../packs/classroom-rover.yaml", import.meta.url), "utf8");
const pack = YAML.parse(packYaml) as Pack;

type Hit = { path: string; auth: string; body: string; type: string };
type Reply = { status: number; body: string; type?: string; headers?: Record<string, string> };
type Handler = (hit: Hit) => Promise<Reply> | Reply;

const chatOk = (content: string, finish = "stop"): Reply => ({
  status: 200,
  body: JSON.stringify({ model: "qwen-test", note: UPSTREAM_BODY, choices: [{ finish_reason: finish, message: { content, reasoning_content: "secret thoughts" } }] }),
});

const defaultHandler: Handler = (hit) => {
  if (hit.path.endsWith("/chat/completions")) return chatOk(PLAN_JSON);
  if (hit.path.endsWith("/models")) return { status: 200, body: JSON.stringify({ data: [{ id: "qwen-test" }] }) };
  if (hit.path.endsWith("/audio/transcriptions")) return { status: 200, body: JSON.stringify({ text: " Оди напред. " }) };
  if (hit.path.endsWith("/audio/speech")) return { status: 200, body: "MP3BYTES", type: "audio/mpeg" };
  return { status: 404, body: JSON.stringify({ error: UPSTREAM_BODY }) };
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  closers.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections(); // keep-alive sockets otherwise hold teardown for seconds
        server.close(() => r());
      }),
  );
  return `http://127.0.0.1:${port}`;
};

async function harness(
  over: {
    handler?: Handler;
    timeoutMs?: number;
    jsonMode?: JsonMode;
    auditKey?: string | null;
    withGateway?: boolean;
    upstreamUp?: boolean;
    policy?: (body: Record<string, unknown>) => Reply;
  } = {},
) {
  const hits: Hit[] = [];
  let handler = over.handler ?? defaultHandler;
  const fake = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const hit: Hit = {
        path: req.url ?? "",
        auth: String(req.headers.authorization ?? ""),
        body: Buffer.concat(chunks).toString("utf8"),
        type: String(req.headers["content-type"] ?? ""),
      };
      hits.push(hit);
      let out: Reply;
      try {
        out = await handler(hit);
      } catch {
        out = { status: 500, body: UPSTREAM_BODY };
      }
      if (res.destroyed) return;
      res.writeHead(out.status, { "content-type": out.type ?? "application/json", "x-upstream-secret": UPSTREAM_HEADER, ...(out.headers ?? {}) });
      res.end(out.body);
    });
  });
  const upstream = await listen(fake);
  if (over.upstreamUp === false) await new Promise<void>((r) => fake.close(() => r()));

  const policyHits: Record<string, unknown>[] = [];
  let policyUrl: string | null = null;
  if (over.policy) {
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
        policyHits.push(parsed);
        const out = over.policy!(parsed);
        res.writeHead(out.status, { "content-type": out.type ?? "application/json" });
        res.end(out.body);
      });
    });
    policyUrl = (await listen(srv)) + "/act";
  }

  const dataDir = mkdtempSync(join(tmpdir(), "vezilka-seal-"));
  let clock = Date.now();
  const lines: string[] = [];
  const config: AppConfig = {
    packs: new Map([["classroom-rover", { pack, yaml: packYaml }]]),
    worlds: new Map([["classroom", { yaml: "world: 1\n", title_mk: "Училница", packs: ["classroom-rover"] }]]),
    missions: new Map([["loop", { yaml: "mission: 1\n", title_mk: "Круг", world: "classroom" }]]),
    gateway:
      over.withGateway === false
        ? null
        : createGateway({
            baseUrl: upstream + "/v1",
            apiKey: KEY,
            modelChat: "qwen-chat",
            modelStt: "whisper-mk",
            modelTts: "tts-mk",
            ttsVoice: "mk-1",
            jsonMode: over.jsonMode ?? "schema",
            maxTokens: 800,
            timeoutMs: over.timeoutMs ?? 5000,
            busyWaitsMs: [10, 10],
          }),
    policy: policyUrl ? createPolicy({ url: policyUrl, apiKey: null, timeoutMs: 2000 }) : null,
    auditKey: over.auditKey === undefined ? "audit-secret" : over.auditKey,
    distDir: null,
    dataDir,
    now: () => clock,
    log: (line) => lines.push(line),
  };
  const url = await listen(createServer(createApp(config)));

  const call = async (path: string, init?: RequestInit) => {
    const res = await fetch(url + path, init);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      json = null;
    }
    return { status: res.status, text, json: json as Record<string, { code?: string; message_mk?: string }> | null, headers: res.headers };
  };
  const plan = (body: unknown, headers: Record<string, string> = {}) =>
    call("/api/plan", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  return {
    url,
    hits,
    policyHits,
    lines,
    dataDir,
    call,
    plan,
    chats: () => hits.filter((h) => h.path.endsWith("/chat/completions")),
    setHandler: (h: Handler) => {
      handler = h;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const body = (over: Record<string, unknown> = {}) => ({
  session: "s1",
  pack_id: "classroom-rover",
  mode: "command",
  text: "Оди напред еден метар.",
  observation: { t: 1, sensors: { distance_front_m: 3.3, holding: false }, pose: { x: 0.5, y: 0.5, heading_deg: 0 }, entities: [] },
  ...over,
});
const settle = () => new Promise((r) => setTimeout(r, 40));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("health, catalog and files", () => {
  test("health reports the gateway, the queue and what is configured", async () => {
    const h = await harness();
    const res = await h.call("/api/health");
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, gateway: "up", json_mode: "schema", model: "qwen-chat", queue: 0, goal_busy: false, vla: "model", stt: true, tts: true });
  });

  test("health still answers when the gateway is down or absent", async () => {
    const down = await harness({ upstreamUp: false, timeoutMs: 500 });
    expect((await down.call("/api/health")).json).toMatchObject({ ok: true, gateway: "down" });
    const none = await harness({ withGateway: false });
    expect((await none.call("/api/health")).json).toMatchObject({ ok: true, gateway: "down", stt: false, tts: false, json_mode: null });
  });

  test("catalog lists packs, worlds and missions", async () => {
    const h = await harness();
    expect((await h.call("/api/catalog")).json).toEqual({
      packs: [{ id: "classroom-rover", title_mk: "Училишен ровер" }],
      worlds: [{ id: "classroom", title_mk: "Училница", packs: ["classroom-rover"] }],
      missions: [{ id: "loop", title_mk: "Круг", world: "classroom" }],
    });
  });

  test("the yaml files come from the whitelist, never from a path in the request", async () => {
    const h = await harness();
    const ok = await h.call("/packs/classroom-rover.yaml");
    expect(ok.status).toBe(200);
    expect(ok.text).toBe(packYaml);
    expect(ok.headers.get("content-type")).toContain("text/yaml");
    expect((await h.call("/worlds/classroom.yaml")).status).toBe(200);
    expect((await h.call("/missions/loop.yaml")).status).toBe(200);
    expect((await h.call("/packs/nothing.yaml")).status).toBe(404);
    expect((await h.call("/packs/classroom-rover")).status).toBe(404);
    expect((await h.call("/packs/..%2F..%2Fpackage.json")).status).toBe(404);
  });
});

describe("POST /api/plan", () => {
  test("sends a fixed server-side request and returns only raw, latency, model and finish_reason", async () => {
    const h = await harness();
    const res = await h.plan(body());
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ raw: PLAN_JSON, model: "qwen-test", finish_reason: "stop" });
    expect(Object.keys(res.json ?? {}).sort()).toEqual(["finish_reason", "latency_ms", "model", "prompt_sha256", "raw"]);

    const sent = JSON.parse(h.chats()[0]?.body ?? "{}") as Record<string, unknown>;
    expect(sent).toMatchObject({ model: "qwen-chat", temperature: 0, max_tokens: 800, chat_template_kwargs: { enable_thinking: false } });
    expect((sent.response_format as { type: string }).type).toBe("json_schema");
    expect((sent.messages as { role: string }[]).map((m) => m.role)).toEqual(["system", "user"]);
    expect(h.chats()[0]?.auth).toBe(`Bearer ${KEY}`);
  });

  test("json_object mode sends no schema, text mode sends no response_format", async () => {
    const obj = await harness({ jsonMode: "object" });
    await obj.plan(body());
    expect(JSON.parse(obj.chats()[0]?.body ?? "{}").response_format).toEqual({ type: "json_object" });
    const txt = await harness({ jsonMode: "text" });
    await txt.plan(body());
    expect(JSON.parse(txt.chats()[0]?.body ?? "{}").response_format).toBeUndefined();
  });

  test("a 400 about enable_thinking is retried once without the field, and remembered", async () => {
    const h = await harness();
    h.setHandler((hit) => {
      if (!hit.path.endsWith("/chat/completions")) return defaultHandler(hit);
      const sent = JSON.parse(hit.body) as { chat_template_kwargs?: unknown };
      if (sent.chat_template_kwargs) return { status: 400, body: JSON.stringify({ error: { message: "unknown field chat_template_kwargs.enable_thinking" } }) };
      return chatOk(PLAN_JSON);
    });
    expect((await h.plan(body())).status).toBe(200);
    expect(h.chats().length).toBe(2);
    expect((await h.plan(body())).status).toBe(200);
    expect(h.chats().length).toBe(3); // the second command sends no kwargs at all
  });

  test("thinking is on for a goal that asks for it, and for nothing else", async () => {
    const h = await harness();
    await h.plan(body({ mode: "goal", think: true }));
    await h.plan(body({ mode: "command", think: true }));
    const [goal, command] = h.hits.map((x) => JSON.parse(x.body));
    expect(goal.chat_template_kwargs).toBeUndefined();
    expect(goal.max_tokens).toBeGreaterThan(command.max_tokens);
    expect(command.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test("a 500 from the constrained decoder is asked once more without the schema", async () => {
    let n = 0;
    const h = await harness({ jsonMode: "schema", handler: () => (n++ === 0 ? { status: 500, body: "the reply's grammar rejected a chosen token" } : chatOk(PLAN_JSON)) });
    const res = await h.plan(body());
    expect([res.status, res.json?.raw]).toEqual([200, PLAN_JSON]);
    expect(h.hits.map((x) => JSON.parse(x.body).response_format.type)).toEqual(["json_schema", "json_object"]);
  });

  test("the body is checked at the boundary", async () => {
    const h = await harness();
    const bad: [string, unknown][] = [
      ["no session", body({ session: undefined })],
      ["unknown pack", body({ pack_id: "../packs/other" })],
      ["bad mode", body({ mode: "autopilot" })],
      ["empty text", body({ text: "   " })],
      ["long text", body({ text: "а".repeat(501) })],
      ["no observation", body({ observation: undefined })],
      ["bad sensors", body({ observation: { t: 0, sensors: { a: { nested: true } }, pose: null, entities: [] } })],
      ["bad pose", body({ observation: { t: 0, sensors: {}, pose: { x: "0" }, entities: [] } })],
      ["bad entity", body({ observation: { t: 0, sensors: {}, pose: null, entities: [{ id: 1 }] } })],
      ["huge image", body({ image: { mime: "image/jpeg", data_b64: "A".repeat(300_000), width: 1, height: 1 } })],
      ["bad feedback", body({ feedback: { raw: "x", violations: [{ rule: 1 }] } })],
      ["not an object", "oops"],
    ];
    for (const [label, payload] of bad) {
      const res = await h.plan(payload);
      expect([label, res.status, res.json?.error?.code]).toEqual([label, 400, "P07"]);
      expect(res.json?.error).toMatchObject({ message_mk: msg("P07") });
    }
    expect(h.chats().length).toBe(0);
  });

  test("oversized JSON is a P07, not a stack trace", async () => {
    const h = await harness();
    const res = await h.plan(body({ text: "а", observation: { t: 0, sensors: {}, pose: null, entities: [] }, history: ["x".repeat(500_000)] }));
    expect(res.status).toBe(400);
    expect(res.json?.error?.code).toBe("P07");
    expect(res.text).not.toContain("Error");
  });

  test("upstream 429 is P05, a timeout is 504 P01, and a 401 is a logged configuration error", async () => {
    const busy = await harness({ handler: () => ({ status: 429, body: JSON.stringify({ error: UPSTREAM_BODY }) }) });
    const r429 = await busy.plan(body());
    expect([r429.status, r429.json?.error?.code]).toEqual([429, "P05"]);

    const slow = await harness({ timeoutMs: 150, handler: async (hit) => (await sleep(900), defaultHandler(hit)) });
    const r504 = await slow.plan(body());
    expect([r504.status, r504.json?.error?.code]).toEqual([504, "P01"]);

    const unauth = await harness({ handler: () => ({ status: 401, body: JSON.stringify({ error: UPSTREAM_BODY }) }) });
    const r401 = await unauth.plan(body());
    expect([r401.status, r401.json?.error?.code]).toEqual([502, "P01"]);
    expect(unauth.lines.join("\n")).toContain("CONFIGURATION ERROR");
    expect(unauth.lines.join("\n")).not.toContain(KEY);
  });

  test("an empty answer to the robot's question is still an answer", async () => {
    const h = await harness();
    expect((await h.plan(body({ clarifications: [{ question: "Која?", answer: "" }] }))).status).toBe(200);
  });

  test("a gateway that is busy for a moment is asked again", async () => {
    let n = 0;
    const h = await harness({ handler: (hit) => (hit.path.endsWith("/chat/completions") && n++ === 0 ? { status: 429, body: UPSTREAM_BODY } : defaultHandler(hit)) });
    expect((await h.plan(body())).status).toBe(200);
    expect(h.chats().length).toBe(2);
  });

  test("a client that asks for it gets the answer piece by piece, and the same body at the end", async () => {
    const sse = (...chunks: object[]) => ({ status: 200, type: "text/event-stream", body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
    const delta = (d: object, finish_reason: string | null = null) => ({ model: "m", choices: [{ delta: d, finish_reason }] });
    const raw = '{"v":1}';
    const h = await harness({ jsonMode: "text", handler: () => sse(delta({ reasoning_content: "Размислувам" }), delta({ content: "Гледам. " }), delta({ content: raw }, "stop")) });
    const seen: object[] = [];
    const out = await httpRequestPlan(h.url, (d) => seen.push(d))(body() as never);
    expect(seen).toEqual([{ think: "Размислувам" }, { text: "Гледам. " }, { text: raw }]);
    expect(out).toMatchObject({ raw: "Гледам. " + raw, model: "m", finish_reason: "stop" });
    expect(JSON.parse(h.chats()[0]!.body)).toMatchObject({ stream: true });
    expect(h.chats()[0]!.body).toContain("THINK ALOUD");

    // It breaks after the first piece: still a code and a sentence, and nothing from upstream.
    h.setHandler(() => sse(delta({ content: "Гле" }), { error: { message: UPSTREAM_BODY } }));
    await expect(httpRequestPlan(h.url, () => {})(body() as never)).rejects.toMatchObject({ code: "P01", message: msg("P01") });

    // Nobody asked: one ordinary answer, as before.
    h.setHandler(defaultHandler);
    await h.plan(body());
    expect(JSON.parse(h.chats().at(-1)!.body)).not.toHaveProperty("stream");
  });

  test("a reasoning-only answer with no content is an empty raw, not reasoning_content", async () => {
    const h = await harness({ handler: (hit) => (hit.path.endsWith("/chat/completions") ? { status: 200, body: JSON.stringify({ choices: [{ finish_reason: "length", message: { content: null, reasoning_content: "secret thoughts" } }] }) } : defaultHandler(hit)) });
    const res = await h.plan(body());
    expect(res.json).toMatchObject({ raw: "", finish_reason: "length" });
    expect(res.text).not.toContain("secret thoughts");
  });

  test("a 200 with no choices is P01", async () => {
    const h = await harness({ handler: (hit) => (hit.path.endsWith("/chat/completions") ? { status: 200, body: JSON.stringify({ id: "x" }) } : defaultHandler(hit)) });
    expect((await h.plan(body())).status).toBe(502);
  });

  test("no gateway configured answers P01 and never 500", async () => {
    const h = await harness({ withGateway: false });
    const res = await h.plan(body());
    expect([res.status, res.json?.error?.code]).toEqual([502, "P01"]);
  });
});

describe("the chat queue", () => {
  test("runs one request at a time, in order", async () => {
    const h = await harness();
    const gates: (() => void)[] = [];
    h.setHandler((hit) => {
      if (!hit.path.endsWith("/chat/completions")) return defaultHandler(hit);
      return new Promise<Reply>((resolve) => gates.push(() => resolve(chatOk(PLAN_JSON))));
    });
    const first = h.plan(body({ text: "прва" }));
    await settle();
    const second = h.plan(body({ text: "втора" }));
    await settle();
    const third = h.plan(body({ text: "трета" }));
    await settle();
    expect(h.chats().length).toBe(1);
    gates.shift()?.();
    await first;
    await settle();
    expect(h.chats().length).toBe(2);
    expect(h.chats()[1]?.body).toContain("втора");
    gates.shift()?.();
    await second;
    await settle();
    gates.shift()?.();
    await third;
    expect(h.chats().map((c) => (c.body.includes("прва") ? 1 : c.body.includes("втора") ? 2 : 3))).toEqual([1, 2, 3]);
  });

  test("the ninth waiting request gets P05", async () => {
    const h = await harness();
    const gates: (() => void)[] = [];
    h.setHandler((hit) => {
      if (!hit.path.endsWith("/chat/completions")) return defaultHandler(hit);
      return new Promise<Reply>((resolve) => gates.push(() => resolve(chatOk(PLAN_JSON))));
    });
    const running = h.plan(body({ text: "во тек" }));
    await settle();
    const waiting = Array.from({ length: 8 }, (_, i) => h.plan(body({ text: `чека ${i}` })));
    await settle();
    const refused = await h.plan(body({ text: "преполно" }));
    expect([refused.status, refused.json?.error?.code]).toEqual([429, "P05"]);
    expect((await h.call("/api/health")).json).toMatchObject({ queue: 8 });
    for (let i = 0; i < 9; i += 1) {
      gates.shift()?.();
      await settle();
    }
    await Promise.all([running, ...waiting]);
    expect(h.chats().length).toBe(9);
  });

  test("a client that disconnects leaves the queue", async () => {
    const h = await harness();
    const gates: (() => void)[] = [];
    h.setHandler((hit) => {
      if (!hit.path.endsWith("/chat/completions")) return defaultHandler(hit);
      return new Promise<Reply>((resolve) => gates.push(() => resolve(chatOk(PLAN_JSON))));
    });
    const running = h.plan(body({ text: "во тек" }));
    await settle();
    const ac = new AbortController();
    const leaving = fetch(h.url + "/api/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body({ text: "си оди" })),
      signal: ac.signal,
    }).catch(() => "aborted");
    const staying = h.plan(body({ text: "останува" }));
    await settle();
    ac.abort();
    await leaving;
    await settle();
    gates.shift()?.();
    await running;
    await settle();
    gates.shift()?.();
    await staying;
    expect(h.chats().length).toBe(2);
    expect(h.chats()[1]?.body).toContain("останува");
  });
});

describe("the goal lease", () => {
  test("one session at a time, freed by /api/goal/end", async () => {
    const h = await harness();
    expect((await h.plan(body({ mode: "goal", session: "A" }))).status).toBe(200);
    const b = await h.plan(body({ mode: "goal", session: "B" }));
    expect([b.status, b.json?.error?.code, b.json?.error?.message_mk]).toEqual([409, "P08", msg("P08")]);
    expect((await h.plan(body({ mode: "command", session: "B" }))).status).toBe(200); // command mode is never blocked

    const wrong = await h.call("/api/goal/end", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "B" }) });
    expect(wrong.status).toBe(200);
    expect((await h.plan(body({ mode: "goal", session: "B" }))).status).toBe(409);

    await h.call("/api/goal/end", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "A" }) });
    expect((await h.plan(body({ mode: "goal", session: "B" }))).status).toBe(200);
  });

  test("the lease expires after 90 s of silence and shows in health", async () => {
    const h = await harness();
    await h.plan(body({ mode: "goal", session: "A" }));
    expect((await h.call("/api/health")).json).toMatchObject({ goal_busy: true });
    h.advance(60_000);
    expect((await h.plan(body({ mode: "goal", session: "B" }))).status).toBe(409);
    h.advance(91_000);
    expect((await h.call("/api/health")).json).toMatchObject({ goal_busy: false });
    expect((await h.plan(body({ mode: "goal", session: "B" }))).status).toBe(200);
  });

  test("a bad goal/end body is P07", async () => {
    const h = await harness();
    const res = await h.call("/api/goal/end", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect([res.status, res.json?.error?.code]).toEqual([400, "P07"]);
  });
});

describe("the rate limit", () => {
  test("120 a minute per IP across plan, stt and tts", async () => {
    const h = await harness();
    const ip = { "x-forwarded-for": "203.0.113.7" };
    for (let i = 0; i < 120; i += 1) {
      const res = await h.plan(body(), ip);
      expect(res.status).toBe(200);
    }
    const blocked = await h.plan(body(), ip);
    expect([blocked.status, blocked.json?.error?.code]).toEqual([429, "P05"]);
    const tts = await h.call("/api/tts", { method: "POST", headers: { "content-type": "application/json", ...ip }, body: JSON.stringify({ text: "Здраво" }) });
    expect(tts.status).toBe(429);
    const other = await h.plan(body(), { "x-forwarded-for": "203.0.113.8" });
    expect(other.status).toBe(200);
    h.advance(61_000);
    expect((await h.plan(body(), ip)).status).toBe(200);
  });
});

describe("speech", () => {
  const audio = new Uint8Array([1, 2, 3, 4, 5]);

  test("stt forwards multipart with a matching extension, model and language", async () => {
    const h = await harness();
    const res = await h.call("/api/stt", { method: "POST", headers: { "content-type": "audio/webm;codecs=opus" }, body: audio });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ text: "Оди напред." });
    const hit = h.hits.find((x) => x.path.endsWith("/audio/transcriptions"));
    expect(hit?.type).toContain("multipart/form-data");
    expect(hit?.body).toContain('filename="speech.webm"');
    expect(hit?.body).toContain("whisper-mk");
    expect(hit?.body).toContain('name="language"');
    expect(hit?.body).toContain("mk");
  });

  test("every accepted audio type keeps its extension", async () => {
    const h = await harness();
    for (const [type, ext] of [["audio/mp4", "mp4"], ["audio/ogg;codecs=opus", "ogg"], ["audio/wav", "wav"]] as const) {
      const res = await h.call("/api/stt", { method: "POST", headers: { "content-type": type }, body: audio });
      expect([type, res.status]).toEqual([type, 200]);
      expect(h.hits.filter((x) => x.path.endsWith("/audio/transcriptions")).at(-1)?.body).toContain(`speech.${ext}`);
    }
  });

  test("an empty transcript is P06, a wrong type and an empty body are P07", async () => {
    const empty = await harness({ handler: (hit) => (hit.path.endsWith("/audio/transcriptions") ? { status: 200, body: JSON.stringify({ text: "  " }) } : defaultHandler(hit)) });
    const res = await empty.call("/api/stt", { method: "POST", headers: { "content-type": "audio/webm" }, body: audio });
    expect([res.status, res.json?.error?.code, res.json?.error?.message_mk]).toEqual([422, "P06", msg("P06")]);

    const h = await harness();
    expect((await h.call("/api/stt", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(400);
    expect((await h.call("/api/stt", { method: "POST", headers: { "content-type": "audio/webm" }, body: new Uint8Array() })).status).toBe(400);
    const big = await h.call("/api/stt", { method: "POST", headers: { "content-type": "audio/webm" }, body: new Uint8Array(3_000_000) });
    expect([big.status, big.json?.error?.code]).toEqual([400, "P07"]);
  });

  test("tts streams the audio through with the upstream type", async () => {
    const h = await harness();
    const res = await h.call("/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Здраво" }) });
    expect(res.status).toBe(200);
    expect(res.text).toBe("MP3BYTES");
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("x-upstream-secret")).toBeNull();
    expect(JSON.parse(h.hits.at(-1)?.body ?? "{}")).toMatchObject({ model: "tts-mk", voice: "mk-1", input: "Здраво" });
  });

  test("a non-audio upstream type is replaced and long text is refused", async () => {
    const html = await harness({ handler: (hit) => (hit.path.endsWith("/audio/speech") ? { status: 200, body: "<html>", type: "text/html" } : defaultHandler(hit)) });
    const res = await html.call("/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Здраво" }) });
    expect(res.headers.get("content-type")).toBe("audio/mpeg");

    const h = await harness();
    const long = await h.call("/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "а".repeat(301) }) });
    expect([long.status, long.json?.error?.code]).toEqual([400, "P07"]);
  });
});

describe("POST /api/seal", () => {
  test("signs the count and the head, and keeps the line on disk", async () => {
    const h = await harness();
    const sent = { session: "s1", records: 42, head: "a".repeat(64) };
    const res = await h.call("/api/seal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sent) });
    expect(res.status).toBe(200);
    const out = res.json as unknown as { sealed_at: string; mac: string };
    const expected = createHmac("sha256", "audit-secret").update(canonicalJson({ ...sent, sealed_at: out.sealed_at })).digest("hex");
    expect(out.mac).toBe(expected);
    const stored = readFileSync(join(h.dataDir, "seals.jsonl"), "utf8").trim();
    expect(JSON.parse(stored)).toEqual({ ...sent, sealed_at: out.sealed_at, mac: out.mac });
  });

  test("503 without AUDIT_KEY, 400 on a malformed body", async () => {
    const none = await harness({ auditKey: null });
    const res = await none.call("/api/seal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "s", records: 1, head: "h" }) });
    expect(res.status).toBe(503);
    expect((res.json as unknown as { error: { message_mk: string } }).error.message_mk).toContain("клуч");

    const h = await harness();
    for (const bad of [{}, { session: "s" }, { session: "s", records: -1, head: "h" }, { session: "s", records: 1.5, head: "h" }]) {
      const out = await h.call("/api/seal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bad) });
      expect([JSON.stringify(bad), out.status]).toEqual([JSON.stringify(bad), 400]);
    }
  });
});

describe("nothing upstream leaks to the visitor", () => {
  test("no answer carries the key, an upstream body or an upstream header", async () => {
    const cases: { label: string; handler?: Handler; run: (h: Awaited<ReturnType<typeof harness>>) => Promise<{ status: number; text: string; headers: Headers }> }[] = [
      { label: "ok", run: (h) => h.plan(body()) },
      { label: "401", handler: () => ({ status: 401, body: JSON.stringify({ error: UPSTREAM_BODY, key: KEY }) }), run: (h) => h.plan(body()) },
      { label: "500", handler: () => ({ status: 500, body: UPSTREAM_BODY + " " + KEY }), run: (h) => h.plan(body()) },
      { label: "garbage", handler: () => ({ status: 200, body: "not json " + KEY }), run: (h) => h.plan(body()) },
      { label: "stt 500", handler: () => ({ status: 500, body: UPSTREAM_BODY }), run: (h) => h.call("/api/stt", { method: "POST", headers: { "content-type": "audio/webm" }, body: new Uint8Array([1]) }) },
      { label: "tts 500", handler: () => ({ status: 500, body: UPSTREAM_BODY }), run: (h) => h.call("/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Здраво" }) }) },
      { label: "health", run: (h) => h.call("/api/health") },
    ];
    for (const c of cases) {
      const h = await harness({ handler: c.handler });
      const res = await c.run(h);
      const seen = res.text + " " + [...res.headers.entries()].flat().join(" ");
      expect([c.label, seen.includes(KEY), seen.includes(UPSTREAM_BODY), seen.includes(UPSTREAM_HEADER)]).toEqual([c.label, false, false, false]);
      // the server log may name the status and a short reason, never the key
      expect([c.label, h.lines.join("\n").includes(KEY)]).toEqual([c.label, false]);
    }
  });
});


const FRAME = { mime: "image/jpeg" as const, data_b64: "AAAA", width: 384, height: 288 };

describe("vla mode", () => {
  test("needs one camera frame", async () => {
    const h = await harness();
    const res = await h.plan(body({ mode: "vla", image: undefined }));
    expect([res.status, res.json?.error?.code, res.json?.error?.message_mk]).toEqual([400, "S04", msg("S04")]);
    expect(h.chats().length).toBe(0);
  });

  test("the model sees the frame and the sensors, never the pose or the entities", async () => {
    const h = await harness();
    const res = await h.plan(
      body({
        mode: "vla",
        image: FRAME,
        observation: { t: 1, sensors: { distance_front_m: 1.2, holding: false }, pose: { x: 1, y: 2, heading_deg: 30 }, entities: [{ id: "red_cube", kind: "object", name_mk: "црвена коцка" }] },
      }),
    );
    expect(res.status).toBe(200);
    const sent = JSON.parse(h.chats()[0]?.body ?? "{}") as { messages: { role: string; content: unknown }[]; response_format?: { json_schema?: { schema?: unknown } } };
    const user = sent.messages[1]?.content as { type: string; text?: string; image_url?: { url: string } }[];
    expect(user[0]?.text).toContain("SENSORS");
    expect(user[0]?.text).not.toContain("red_cube");
    expect(user[0]?.text).not.toContain("heading_deg");
    expect(user[1]?.image_url?.url).toBe("data:image/jpeg;base64,AAAA");
    expect(JSON.stringify(sent.response_format?.json_schema?.schema)).not.toContain("go_to");
  });

  test("a png frame is accepted, another type is not", async () => {
    const h = await harness();
    expect((await h.plan(body({ mode: "vla", image: { ...FRAME, mime: "image/png" } }))).status).toBe(200);
    const bad = await h.plan(body({ mode: "vla", image: { ...FRAME, mime: "image/gif" } }));
    expect([bad.status, bad.json?.error?.code]).toEqual([400, "P07"]);
  });

  test("vla and goal share the one-run lease", async () => {
    const h = await harness();
    expect((await h.plan(body({ mode: "goal", session: "A" }))).status).toBe(200);
    expect((await h.plan(body({ mode: "vla", session: "B", image: FRAME }))).status).toBe(409);
    await h.call("/api/goal/end", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "A" }) });
    expect((await h.plan(body({ mode: "vla", session: "B", image: FRAME }))).status).toBe(200);
    expect((await h.plan(body({ mode: "goal", session: "A" }))).status).toBe(409);
  });

  test("health says which driver vla uses", async () => {
    expect((await harness()).call("/api/health").then((r) => r.json)).resolves.toMatchObject({ vla: "model" });
    const withPolicy = await harness({ policy: () => ({ status: 200, body: "{}" }) });
    expect((await withPolicy.call("/api/health")).json).toMatchObject({ vla: "policy" });
  });
});

describe("a policy instead of the chat model", () => {
  const chunk = { actions: [[0.2, 10, 0], [0.2, 10, 0], [0.2, 0, 1]], dt_s: 0.5, done: false };

  test("the chunk becomes a plan the validator can check, and the chat model is never called", async () => {
    const h = await harness({ policy: () => ({ status: 200, body: JSON.stringify(chunk) }) });
    const res = await h.plan(body({ mode: "vla", image: FRAME, text: "Најди коцка." }));
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ model: "policy", finish_reason: null });
    const doc = JSON.parse((res.json as unknown as { raw: string }).raw) as { kind: string; say: string; steps: { action: string; args: Record<string, number> }[] };
    expect(doc.kind).toBe("plan");
    expect(doc.steps).toEqual([
      { op: "do", action: "turn", args: { angle_deg: 10 } },
      { op: "do", action: "drive", args: { distance_m: 0.3 } },
      { op: "do", action: "grip", args: {} },
    ]);
    expect(doc.say).toContain("сврти");
    expect(h.chats().length).toBe(0);
    expect(h.policyHits[0]).toEqual({ instruction: "Најди коцка.", image_b64: "AAAA", mime: "image/jpeg", sensors: { distance_front_m: 3.3, holding: false } });
  });

  test("done from the policy is a done document", async () => {
    const h = await harness({ policy: () => ({ status: 200, body: JSON.stringify({ ...chunk, done: true }) }) });
    const res = await h.plan(body({ mode: "vla", image: FRAME }));
    expect(JSON.parse((res.json as unknown as { raw: string }).raw)).toMatchObject({ v: 1, kind: "done" });
  });

  test("anything odd from the policy is P01", async () => {
    for (const bad of ["not json", JSON.stringify({ actions: [] }), JSON.stringify({ actions: [[1, 2]], dt_s: 1 }), JSON.stringify({ actions: [[1, 2, "x"]], dt_s: 1 }), JSON.stringify({ actions: [[1, 1, 0]], dt_s: 0 }), JSON.stringify({ actions: Array.from({ length: 101 }, () => [0, 0, 0]), dt_s: 1 })]) {
      const h = await harness({ policy: () => ({ status: 200, body: bad }) });
      const res = await h.plan(body({ mode: "vla", image: FRAME }));
      expect([bad.slice(0, 20), res.status, res.json?.error?.code]).toEqual([bad.slice(0, 20), 502, "P01"]);
    }
    const broken = await harness({ policy: () => ({ status: 500, body: "boom" }) });
    expect((await broken.plan(body({ mode: "vla", image: FRAME }))).status).toBe(502);
  });

  test("the integration drops what is below the robot's smallest step and finds actions by motion kind", () => {
    const tiny = () => stepsFromChunk(pack, { rows: [[0.001, 0.01, 0]], dt_s: 0.1, done: false });
    expect(tiny).toThrow(/smallest step/);
    const back = stepsFromChunk(pack, { rows: [[-0.4, 0, 0]], dt_s: 1, done: false }) as { steps: { action: string; args: Record<string, number> }[] };
    expect(back.steps).toEqual([{ op: "do", action: "back", args: { distance_m: 0.4 } }]);
    // nothing is clamped: an out-of-range policy answer is rejected by the validator, not repaired here
    const wild = stepsFromChunk(pack, { rows: [[5, 400, 0]], dt_s: 1, done: false }) as { steps: { action: string; args: Record<string, number> }[] };
    expect(wild.steps).toEqual([
      { op: "do", action: "turn", args: { angle_deg: 400 } },
      { op: "do", action: "drive", args: { distance_m: 5 } },
    ]);
    const grip = stepsFromChunk(pack, { rows: [[0, 0, 0], [0, 0, 1]], dt_s: 0.1, done: false }) as { steps: { action: string }[] };
    expect(grip.steps).toEqual([{ op: "do", action: "grip", args: {} }]);
    const release = stepsFromChunk(pack, { rows: [[0, 0, 1], [0, 0, 0]], dt_s: 0.1, done: false }) as { steps: { action: string }[] };
    expect(release.steps).toEqual([{ op: "do", action: "release", args: {} }]);
  });
});

describe("a broken tts backend", () => {
  test("fails cleanly as P01 and sends no audio", async () => {
    const h = await harness({ handler: (hit) => (hit.path.endsWith("/audio/speech") ? { status: 500, body: JSON.stringify({ error: "synthesis failed (backend returned empty audio)" }) } : defaultHandler(hit)) });
    const res = await h.call("/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Здраво" }) });
    expect([res.status, res.json?.error?.code, res.json?.error?.message_mk]).toEqual([502, "P01", msg("P01")]);
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});
