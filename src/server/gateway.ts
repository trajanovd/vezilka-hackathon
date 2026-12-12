// The only place that talks to the LiteLLM/vLLM gateway. One chat request at a time per key,
// because the whole venue shares one key. The API key never leaves this file.
import { setTimeout as sleep } from "node:timers/promises";
import type { PlanDelta } from "../core/planner.ts";
import type { ChatMessage } from "../core/prompt.ts";

export type JsonMode = "schema" | "object" | "text";

export type GatewaySettings = {
  baseUrl: string;
  apiKey: string;
  modelChat: string;
  modelStt: string;
  modelTts: string;
  ttsVoice: string;
  jsonMode: JsonMode;
  maxTokens: number;
  timeoutMs: number;
  /** How long to wait before each new try when another process holds the same key. */
  busyWaitsMs?: number[];
};

export type FailureCode = "P01" | "P05" | "P06";
export type GatewayFailure = Error & { code: FailureCode; status: number; reason: string };

export type ChatResult = { raw: string; finishReason: string | null; model: string | null; latencyMs: number };

export type Gateway = {
  chat(messages: ChatMessage[], schema: object | null, signal?: AbortSignal, think?: boolean, onDelta?: (d: PlanDelta) => void): Promise<ChatResult>;
  transcribe(audio: Uint8Array, contentType: string, signal?: AbortSignal): Promise<string>;
  speak(text: string, signal?: AbortSignal): Promise<{ contentType: string; body: ReadableStream<Uint8Array> }>;
  /** Never throws and never blocks a route: a cached GET /models. */
  status(): Promise<{ up: boolean; models: string[] }>;
  queued(): number;
  info(): { jsonMode: JsonMode; model: string; stt: boolean; tts: boolean };
};

const MAX_WAITING = 8;
const STATUS_CACHE_MS = 15_000;
const THINK_TIMEOUT_MS = 80_000; // a reasoned goal answer; below the 90 s goal lease
const AUDIO_EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "mp4",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
};

export function failure(code: FailureCode, status: number, reason: string): GatewayFailure {
  return Object.assign(new Error(reason), { code, status, reason });
}

/** Keeps the upstream body out of the answer: only the status reaches the visitor. */
function upstreamFailure(status: number, body: string, redact: (s: string) => string = (s) => s): GatewayFailure {
  if (status === 429) return failure("P05", 429, "upstream 429 (gateway busy)");
  if (status === 401 || status === 403 || status === 404) {
    return failure("P01", 502, `CONFIGURATION ERROR: upstream ${status}; check GATEWAY_BASE_URL, GATEWAY_API_KEY and the model ids`);
  }
  return failure("P01", 502, `upstream ${status}: ${redact(body).slice(0, 200).replace(/\s+/g, " ")}`);
}

export function createGateway(settings: GatewaySettings, now: () => number = Date.now): Gateway {
  const base = settings.baseUrl.replace(/\/+$/, "");
  const auth = { authorization: `Bearer ${settings.apiKey}` };
  // The key must not reach the server log through an upstream error body either.
  const redact = (s: string): string => (settings.apiKey ? s.replaceAll(settings.apiKey, "***") : s);
  // Remembered for the process: some gateways reject the field instead of ignoring it.
  let sendThinkingOff = true;
  let busy = false;
  const waiting: { resolve: () => void; reject: (e: unknown) => void; signal?: AbortSignal; off: () => void }[] = [];
  let statusCache: { at: number; up: boolean; models: string[] } | null = null;

  async function acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!busy) {
      busy = true;
      return;
    }
    if (waiting.length >= MAX_WAITING) throw failure("P05", 429, `chat queue full (${waiting.length} waiting)`);
    await new Promise<void>((resolve, reject) => {
      const entry = { resolve, reject, signal, off: () => {} };
      const onAbort = (): void => {
        const i = waiting.indexOf(entry);
        if (i >= 0) waiting.splice(i, 1);
        reject(signal?.reason);
      };
      entry.off = () => signal?.removeEventListener("abort", onAbort);
      signal?.addEventListener("abort", onAbort, { once: true });
      waiting.push(entry);
    });
  }

  function release(): void {
    const next = waiting.shift();
    if (!next) {
      busy = false;
      return;
    }
    next.off();
    next.resolve();
  }

  /** The timeout starts here, so time spent waiting in the queue does not count. */
  async function send(path: string, init: RequestInit, signal?: AbortSignal, timeoutMs = settings.timeoutMs): Promise<Response> {
    const timer = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timer]) : timer;
    try {
      return await fetch(base + path, { ...init, headers: { ...auth, ...(init.headers ?? {}) }, signal: combined });
    } catch (e) {
      if (timer.aborted) throw failure("P01", 504, `timeout after ${timeoutMs} ms on ${path}`);
      if (signal?.aborted) throw signal.reason;
      throw failure("P01", 502, `cannot reach the gateway: ${(e as Error).message}`);
    }
  }

  async function readText(res: Response, path: string, signal?: AbortSignal): Promise<string> {
    try {
      return await res.text();
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw failure("P01", 502, `broken answer from ${path}: ${(e as Error).message}`);
    }
  }

  /** Passes every piece on as it arrives and returns the whole in the shape of an ordinary answer. */
  async function readStream(res: Response, onDelta: (d: PlanDelta) => void, signal?: AbortSignal): Promise<{ status: number; text: string }> {
    let rest = "";
    let content = "";
    let model: unknown;
    let finish_reason: unknown = null;
    try {
      for await (const piece of res.body!.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>) as unknown as AsyncIterable<string>) {
        const lines = (rest + piece).split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) {
          const data = line.startsWith("data:") ? line.slice(5).trim() : "";
          if (data === "" || data === "[DONE]") continue;
          const chunk = JSON.parse(data) as {
            error?: unknown;
            model?: unknown;
            choices?: { delta?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }[];
          };
          if (chunk.error) return { status: 500, text: data };
          model ??= chunk.model;
          const choice = chunk.choices?.[0];
          const { content: text, reasoning_content: think } = choice?.delta ?? {};
          if (typeof think === "string" && think !== "") onDelta({ think });
          if (typeof text === "string" && text !== "") {
            content += text;
            onDelta({ text });
          }
          finish_reason = choice?.finish_reason ?? finish_reason;
        }
      }
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw failure("P01", 502, `broken stream: ${(e as Error).message}`);
    }
    return { status: 200, text: JSON.stringify({ model, choices: [{ finish_reason, message: { content } }] }) };
  }

  function responseFormat(schema: object | null): Record<string, unknown> {
    if (settings.jsonMode === "schema" && schema) {
      return { response_format: { type: "json_schema", json_schema: { name: "plan", strict: true, schema } } };
    }
    if (settings.jsonMode === "object" || (settings.jsonMode === "schema" && !schema)) {
      return { response_format: { type: "json_object" } };
    }
    return {};
  }

  async function chatCall(messages: ChatMessage[], schema: object | null, signal?: AbortSignal, think = false, onDelta?: (d: PlanDelta) => void): Promise<ChatResult> {
    const started = now();
    let format = responseFormat(schema);
    const body = (): string =>
      JSON.stringify({
        model: settings.modelChat,
        temperature: 0,
        max_tokens: think ? settings.maxTokens * 6 : settings.maxTokens,
        messages,
        ...(sendThinkingOff && !think ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        ...format,
        ...(onDelta ? { stream: true } : {}),
      });
    const post = async (): Promise<{ status: number; text: string }> => {
      const res = await send("/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: body() }, signal, think ? Math.max(THINK_TIMEOUT_MS, settings.timeoutMs) : undefined);
      if (onDelta && res.ok && res.headers.get("content-type")?.includes("text/event-stream")) return readStream(res, onDelta, signal);
      return { status: res.status, text: await readText(res, "/chat/completions", signal) };
    };

    let out = await post();
    // Our own calls wait in line, so this is another program on the same key. It is gone in seconds.
    for (const ms of settings.busyWaitsMs ?? [2000, 4000, 8000]) {
      if (out.status !== 429) break;
      await sleep(ms, undefined, { signal });
      out = await post();
    }
    if (out.status === 400 && sendThinkingOff && /enable_thinking|chat_template_kwargs/i.test(out.text)) {
      sendThinkingOff = false;
      out = await post();
    }
    if (out.status === 500 && schema && /grammar/i.test(out.text)) {
      // The gateway's constrained decoder trips on some answers and would trip again. V01 still checks the shape.
      format = responseFormat(null);
      out = await post();
    }
    if (out.status < 200 || out.status >= 300) throw upstreamFailure(out.status, out.text, redact);

    let json: { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[]; model?: unknown };
    try {
      json = JSON.parse(out.text) as typeof json;
    } catch {
      throw failure("P01", 502, "the gateway answered with something that is not JSON");
    }
    const choice = json.choices?.[0];
    if (!choice) throw failure("P01", 502, "the gateway answered without choices");
    // reasoning_content is deliberately ignored: only the real answer may become a plan.
    const content = choice.message?.content;
    return {
      raw: typeof content === "string" ? content : "",
      finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
      model: typeof json.model === "string" ? json.model : settings.modelChat,
      latencyMs: now() - started,
    };
  }

  return {
    async chat(messages, schema, signal, think, onDelta) {
      await acquire(signal);
      try {
        return await chatCall(messages, schema, signal, think, onDelta);
      } finally {
        release();
      }
    },

    async transcribe(audio, contentType, signal) {
      const ext = AUDIO_EXT[contentType.split(";")[0]?.trim().toLowerCase() ?? ""] ?? "webm";
      const form = new FormData();
      form.append("file", new File([audio as BlobPart], `speech.${ext}`, { type: contentType }));
      form.append("model", settings.modelStt);
      form.append("language", "mk");
      const res = await send("/audio/transcriptions", { method: "POST", body: form }, signal);
      const text = await readText(res, "/audio/transcriptions", signal);
      if (!res.ok) throw upstreamFailure(res.status, text, redact);
      let json: { text?: unknown };
      try {
        json = JSON.parse(text) as typeof json;
      } catch {
        throw failure("P01", 502, "the transcription answer is not JSON");
      }
      const out = typeof json.text === "string" ? json.text.trim() : "";
      if (out === "") throw failure("P06", 422, "empty transcript");
      return out;
    },

    async speak(text, signal) {
      const res = await send(
        "/audio/speech",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: settings.modelTts, voice: settings.ttsVoice, input: text }),
        },
        signal,
      );
      if (!res.ok) throw upstreamFailure(res.status, await readText(res, "/audio/speech", signal), redact);
      const body = res.body;
      if (!body) throw failure("P01", 502, "the speech answer has no body");
      const type = res.headers.get("content-type") ?? "";
      return { contentType: type.startsWith("audio/") ? type : "audio/mpeg", body };
    },

    async status() {
      if (statusCache && now() - statusCache.at < STATUS_CACHE_MS) return { up: statusCache.up, models: statusCache.models };
      let up = false;
      let models: string[] = [];
      try {
        const res = await fetch(base + "/models", { headers: auth, signal: AbortSignal.timeout(Math.min(settings.timeoutMs, 5000)) });
        up = res.ok;
        if (res.ok) {
          const json = (await res.json()) as { data?: { id?: unknown }[] };
          models = (json.data ?? []).map((m) => String(m.id)).filter((id) => id !== "undefined");
        }
      } catch {
        up = false; // a down gateway must not break /api/health
      }
      statusCache = { at: now(), up, models };
      return { up, models };
    },

    queued: () => waiting.length,
    info: () => ({
      jsonMode: settings.jsonMode,
      model: settings.modelChat,
      stt: settings.modelStt !== "",
      tts: settings.modelTts !== "",
    }),
  };
}
