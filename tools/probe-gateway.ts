// Runs the "Gateway test" table from docs/FRAMEWORK.md against the configured gateway and
// prints the result as markdown. The key is never printed, not even inside an error body.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePack } from "../src/core/pack.ts";
import { specialiseSchema } from "../src/core/schema.ts";

const env = process.env;
const base = (env.GATEWAY_BASE_URL ?? "").replace(/\/+$/, "");
const key = env.GATEWAY_API_KEY ?? "";
const model = env.MODEL_CHAT ?? "";
const timeoutMs = Number(env.PLANNER_TIMEOUT_MS ?? 20000) * 3; // a thinking model is slow on the first call
const maxTokens = Math.max(Number(env.PLANNER_MAX_TOKENS ?? 800), 300);

const root = fileURLToPath(new URL("../", import.meta.url));
const packFile = `${process.argv[2] ?? readdirSync(join(root, "packs")).filter((n) => n.endsWith(".yaml")).sort()[0]?.replace(/\.yaml$/, "") ?? "classroom-rover"}.yaml`;
const pack = parsePack(readFileSync(join(root, "packs", packFile), "utf8"));
// The server sends the specialised schema, so that is what the probe must try.
const planSchema = specialiseSchema(pack, "goal");

if (!base || !key || !model) {
  console.error("probe: set GATEWAY_BASE_URL, GATEWAY_API_KEY and MODEL_CHAT in .env first (see .env.example)");
  process.exit(1);
}

const redact = (s: string): string => (key ? s.replaceAll(key, "***") : s);
const short = (s: string): string => redact(s).replace(/\s+/g, " ").slice(0, 140);

type Answer = { status: number; text: string; type: string };

async function call(path: string, init: RequestInit): Promise<Answer> {
  try {
    const res = await fetch(base + path, {
      ...init,
      headers: { authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, text: await res.text(), type: res.headers.get("content-type") ?? "" };
  } catch (e) {
    return { status: 0, text: `no answer: ${(e as Error).message}`, type: "" };
  }
}

// Every chat row runs the way the server runs: thinking off, with the same one-time retry.
let sendThinkingOff = true;
async function chat(body: Record<string, unknown>): Promise<Answer> {
  const post = (): Promise<Answer> =>
    call("/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, temperature: 0, ...(sendThinkingOff ? { chat_template_kwargs: { enable_thinking: false } } : {}), ...body }),
    });
  const first = await post();
  if (first.status === 400 && sendThinkingOff && /enable_thinking|chat_template_kwargs/i.test(first.text)) {
    sendThinkingOff = false;
    return post();
  }
  return first;
}

type Choice = { content: string | null; reasoning: boolean; finish: string | null };

function choice(a: Answer): Choice {
  try {
    const json = JSON.parse(a.text) as { choices?: { finish_reason?: unknown; message?: { content?: unknown; reasoning_content?: unknown } }[] };
    const c = json.choices?.[0];
    return {
      content: typeof c?.message?.content === "string" ? c.message.content : null,
      reasoning: typeof c?.message?.reasoning_content === "string" && c.message.reasoning_content !== "",
      finish: typeof c?.finish_reason === "string" ? c.finish_reason : null,
    };
  } catch {
    return { content: null, reasoning: false, finish: null };
  }
}

/** A cut-off answer says nothing about the feature under test. */
const cutOff = (c: Choice): { pass: null; note: string } | null =>
  c.finish === "length" ? { pass: null, note: "inconclusive: finish_reason=length, raise PLANNER_MAX_TOKENS" } : null;

const json = (text: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const BLUE = { messages: [{ role: "user", content: "Одговори со JSON: дали небото е сино?" }], max_tokens: maxTokens };
const ANSWER_SCHEMA = { type: "object", additionalProperties: false, required: ["answer"], properties: { answer: { type: "boolean" } } };
// An 8x8 grey JPEG, so the check is about the gateway and not about a broken image.
const TINY_JPEG =
  "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjExLjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABKAAEAAAAAAAAAAAAAAAAAAAAAAQEAAAAAAAAAAAAAAAAAAAAAEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgACAAIAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AAA//2Q==";

/** 0.3 s of silence as a 16-bit mono wav: enough to see whether the endpoint works. */
function silentWav(ms = 300, rate = 16000): Uint8Array {
  const samples = Math.floor((rate * ms) / 1000);
  const buf = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buf);
  const ascii = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(at + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Uint8Array(buf);
}

type Row = { check: string; how: string; ifFails: string; run: () => Promise<{ pass: boolean | null; note: string }> };

const rows: Row[] = [
  {
    check: "`response_format: json_schema` honoured",
    how: "one-field strict schema",
    ifFails: "set `PLANNER_JSON_MODE=object`",
    run: async () => {
      const a = await chat({ ...BLUE, response_format: { type: "json_schema", json_schema: { name: "t", strict: true, schema: ANSWER_SCHEMA } } });
      const c = choice(a);
      if (a.status !== 200 || c.content === null) return { pass: false, note: `HTTP ${a.status}: ${short(a.text)}` };
      const stop = cutOff(c);
      if (stop) return stop;
      const parsed = json(c.content);
      return { pass: parsed !== null && typeof parsed.answer === "boolean", note: short(c.content) };
    },
  },
  {
    check: "`response_format: json_object` honoured",
    how: "same call with `{\"type\":\"json_object\"}`",
    ifFails: "set `PLANNER_JSON_MODE=text`",
    run: async () => {
      const a = await chat({ ...BLUE, response_format: { type: "json_object" } });
      const c = choice(a);
      if (a.status !== 200 || c.content === null) return { pass: false, note: `HTTP ${a.status}: ${short(a.text)}` };
      const stop = cutOff(c);
      if (stop) return stop;
      return { pass: json(c.content) !== null, note: short(c.content) };
    },
  },
  {
    check: "recursive schema with `anyOf` accepted",
    how: "the specialised plan schema as the response schema",
    ifFails: "use `object` mode; the validator still enforces the schema",
    run: async () => {
      const a = await chat({
        messages: [{ role: "user", content: 'Одговори со JSON план: {"v":1,"kind":"refuse","reason_code":"not_capable","say":"Не можам."}' }],
        max_tokens: maxTokens,
        response_format: { type: "json_schema", json_schema: { name: "plan", strict: true, schema: planSchema } },
      });
      if (a.status !== 200) return { pass: false, note: `HTTP ${a.status}: ${short(a.text)}` };
      const c = choice(a);
      const stop = cutOff(c);
      if (stop) return stop;
      return { pass: json(c.content ?? "") !== null, note: short(c.content ?? "") };
    },
  },
  {
    check: "image input",
    how: "one `image_url` content part",
    ifFails: "goal mode runs on sensors and entities only (`send_image: false`)",
    run: async () => {
      const a = await chat({
        max_tokens: 50,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Што има на сликата? Одговори со една кратка реченица." },
              { type: "image_url", image_url: { url: `data:image/jpeg;base64,${TINY_JPEG}` } },
            ],
          },
        ],
      });
      return { pass: a.status === 200, note: a.status === 200 ? short(choice(a).content ?? "") : `HTTP ${a.status}: ${short(a.text)}` };
    },
  },
  {
    check: "thinking can be switched off",
    how: '`chat_template_kwargs: {"enable_thinking": false}`',
    ifFails: "the parser strips `<think>…</think>` anyway; raise PLANNER_MAX_TOKENS",
    run: async () => {
      const a = await chat({ ...BLUE });
      if (a.status !== 200) return { pass: false, note: `HTTP ${a.status}: ${short(a.text)}` };
      const c = choice(a);
      if (!sendThinkingOff) return { pass: false, note: "the gateway rejects chat_template_kwargs" };
      if (c.content === null || c.content.trim() === "") return { pass: false, note: "no content: the answer was all reasoning" };
      if (c.reasoning) return { pass: false, note: "the model still returns reasoning_content" };
      if (/<\/?think/i.test(c.content)) return { pass: false, note: "answer still holds a think block" };
      const stop = cutOff(c);
      return stop ?? { pass: true, note: short(c.content) };
    },
  },
  {
    check: "speech to text",
    how: "`POST /audio/transcriptions`, 0.3 s wav, `language=mk`",
    ifFails: "convert to wav in the browser, or cut voice",
    run: async () => {
      if (!env.MODEL_STT) return { pass: null, note: "MODEL_STT is not set" };
      const form = new FormData();
      form.append("file", new File([silentWav() as BlobPart], "probe.wav", { type: "audio/wav" }));
      form.append("model", env.MODEL_STT);
      form.append("language", "mk");
      const a = await call("/audio/transcriptions", { method: "POST", body: form });
      return { pass: a.status === 200, note: `HTTP ${a.status}: ${short(a.text)}` };
    },
  },
  {
    check: "text to speech",
    how: "`POST /audio/speech`",
    ifFails: "text only",
    run: async () => {
      if (!env.MODEL_TTS) return { pass: null, note: "MODEL_TTS is not set" };
      const a = await call("/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: env.MODEL_TTS, voice: env.TTS_VOICE ?? "", input: "Здраво, јас сум роботот." }),
      });
      return { pass: a.status === 200 && a.type.startsWith("audio/"), note: `HTTP ${a.status}, ${a.type || "no content-type"}` };
    },
  },
  {
    check: "reachable from outside the venue",
    how: "run this probe again from phone data",
    ifFails: "section 9.5, option B",
    run: async () => ({ pass: null, note: "run by hand from another network" }),
  },
];

const models = await call("/models", { method: "GET" });
const ids = ((): string[] => {
  try {
    return ((JSON.parse(models.text) as { data?: { id?: unknown }[] }).data ?? []).map((m) => String(m.id));
  } catch {
    return [];
  }
})();

const results: { row: Row; pass: boolean | null; note: string }[] = [];
for (const row of rows) {
  const out = await row.run();
  results.push({ row, ...out });
  console.error(`  ${out.pass === null ? "skip" : out.pass ? "ok  " : "fail"}  ${row.check}`);
}

const mark = (pass: boolean | null): string => (pass === null ? "not tested" : pass ? "yes" : "no");
const [schemaRow, objectRow, recursiveRow] = results;
// schema mode is only safe when the specialised schema itself is accepted.
const recommended = schemaRow?.pass && recursiveRow?.pass ? "schema" : objectRow?.pass ? "object" : "text";

console.log(`\n## Gateway test: ${new Date().toISOString().slice(0, 16).replace("T", " ")}\n`);
console.log(`Base URL host: ${new URL(base).host} · chat model: ${model}\n`);
console.log("| Check | How | Result | If it fails |");
console.log("|---|---|---|---|");
for (const r of results) console.log(`| ${r.row.check} | ${r.row.how} | ${mark(r.pass)} — ${r.note.replaceAll("|", "\\|")} | ${r.row.ifFails} |`);
console.log(`\n**PLANNER_JSON_MODE=${recommended}**\n`);
console.log(`GET /models: HTTP ${models.status}${ids.length > 0 ? "" : ` — ${short(models.text)}`}`);
for (const id of ids) console.log(`- ${id}`);
