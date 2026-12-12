// Parsing, one feedback retry and the P-codes. The planner never builds a prompt and never
// talks to a gateway: the caller supplies requestPlan and validate.
import { msg } from "./messages.mk.ts";
import type {
  Emit,
  PlanDoc,
  PlanInput,
  PlanResponse,
  PlanResult,
  RequestPlan,
  Verdict,
  Violation,
} from "./types.ts";

const CLOSE_THINK = /<\/think\s*>/gi;
const OPEN_THINK = /<think[^>]*>/i;

/** Drops reasoning and code fences, then takes the first JSON object. */
export function parseAnswer(raw: string): { ok: true; doc: unknown } | { ok: false; detail: string } {
  let text = raw;
  const closes = [...text.matchAll(CLOSE_THINK)];
  const lastClose = closes[closes.length - 1];
  if (lastClose) {
    // Everything up to the last </think> is reasoning, which may itself contain a draft plan.
    text = text.slice((lastClose.index ?? 0) + lastClose[0].length);
  } else if (OPEN_THINK.test(text)) {
    return { ok: false, detail: "answer is reasoning only: <think> was never closed" };
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, detail: "no JSON object in the answer" };
  try {
    return { ok: true, doc: JSON.parse(text.slice(start, end + 1)) as unknown };
  } catch (e) {
    return { ok: false, detail: `JSON.parse failed: ${(e as Error).message}` };
  }
}

function schemaVerdict(detail: string): Verdict {
  return {
    ok: false,
    violations: [{ rule: "V01", path: "", message_mk: msg("V01"), detail }],
    worst: { actions: 0, distance_m: 0 },
    trace: [],
    skipped: [],
  };
}

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "P05" || code === "P07" || code === "P08" ? code : "P01";
}

export async function plan(args: {
  input: PlanInput;
  requestPlan: RequestPlan;
  /** Works out what the answer leaves to the robot, before it is checked or shown. Throws a sentence for the model. */
  complete?: (doc: unknown) => unknown;
  validate: (doc: unknown) => Verdict;
  emit: Emit;
  maxCalls: 1 | 2;
  signal?: AbortSignal;
}): Promise<PlanResult> {
  const { input, requestPlan, validate, emit, maxCalls, signal } = args;
  let feedback = input.feedback;
  let think = input.think === true;
  let calls = 0;
  let last: { code: string; violations: Violation[] } = { code: "P01", violations: [] };

  for (let attempt = 1; attempt <= maxCalls; attempt++) {
    signal?.throwIfAborted();
    const started = Date.now();
    calls = attempt;
    let res: PlanResponse;
    try {
      res = await requestPlan({ ...input, feedback, think: think || undefined }, signal);
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      const code = errorCode(err);
      emit("planner.call", {
        attempt,
        prompt_sha256: null,
        latency_ms: Date.now() - started,
        model: null,
        raw: null,
        error: `${code}: ${(err as Error)?.message ?? String(err)}`,
      });
      last = { code, violations: [] };
      if (code === "P05" || code === "P07" || code === "P08") break; // busy, occupied, or the same body refused again
      think = false; // an answer that ran out of time thinking would do it again
      continue;
    }

    // finish_reason is not in PlanResponse; the server sends it as an extra field.
    const cutOff = (res as { finish_reason?: unknown }).finish_reason === "length";
    emit("planner.call", {
      attempt,
      prompt_sha256: res.prompt_sha256 ?? null,
      latency_ms: res.latency_ms ?? Date.now() - started,
      model: res.model ?? null,
      raw: res.raw,
      error: cutOff ? "finish_reason=length: the answer was cut off" : null,
    });

    let parsed = parseAnswer(res.raw);
    if (parsed.ok && args.complete) {
      try {
        parsed = { ok: true, doc: args.complete(parsed.doc) };
      } catch (err) {
        parsed = { ok: false, detail: (err as Error).message };
      }
    }
    if (!parsed.ok) {
      const verdict = schemaVerdict(cutOff ? `${parsed.detail}; finish_reason=length` : parsed.detail);
      emit("verdict", verdict);
      last = { code: "P02", violations: verdict.violations };
      feedback = { raw: res.raw, violations: verdict.violations };
      think = false; // reasoning that ran out of room would do it again
      continue;
    }

    const verdict = validate(parsed.doc);
    const schemaBad = verdict.violations.some((v) => v.rule === "V01");
    const doc = parsed.doc as PlanDoc;
    if (!schemaBad) emit("plan", doc);
    // A verdict belongs to a plan or to a rejection; an accepted ask, refuse or done has nothing to check.
    if (!verdict.ok || doc.kind === "plan") emit("verdict", verdict);

    const doneInCommand = verdict.ok && doc.kind === "done" && input.mode === "command";
    if (verdict.ok && !doneInCommand) {
      switch (doc.kind) {
        case "plan":
          return { calls, status: "plan", doc, verdict };
        case "ask":
          return { calls, status: "ask", doc };
        case "refuse":
          return { calls, status: "refuse", doc };
        case "done":
          return { calls, status: "done", doc };
      }
    }

    // V13 again, locally: the validator owns this rule, but the planner must not run a "done"
    // answer in command mode even if the validator let it through.
    const violations = doneInCommand
      ? [{ rule: "V13", path: "", message_mk: msg("V13_done"), detail: 'kind "done" is not allowed in command mode' }]
      : verdict.violations;
    last = { code: schemaBad ? "P02" : "P03", violations };
    feedback = { raw: res.raw, violations };
    // The same question at temperature 0 gets the same wrong plan; a goal can afford a slower answer.
    think = input.mode === "goal";
  }

  const message_mk =
    last.code === "P03"
      ? msg("P03", { violation: last.violations[0]?.message_mk ?? "" })
      : msg(last.code as "P01" | "P02" | "P05" | "P07" | "P08");
  return { calls, status: "failed", code: last.code, message_mk, violations: last.violations };
}

function httpError(code: string, message: string): Error {
  const err = new Error(message);
  (err as { code?: string }).code = code;
  return err;
}

/** A piece of an answer while the model writes it: its reasoning, or the answer itself. */
export type PlanDelta = { think: string } | { text: string };

/** Every line but the last is a piece; the last is the body of an ordinary answer. */
async function readDeltas(res: Response, onDelta: (d: PlanDelta) => void): Promise<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return rest;
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) onDelta(JSON.parse(line) as PlanDelta);
  }
}

/** requestPlan for a browser (or any client) talking to this project's own server. With onDelta the answer is also delivered piece by piece. */
export function httpRequestPlan(baseUrl: string, onDelta?: (d: PlanDelta) => void): RequestPlan {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/plan`;
  return async (input: PlanInput, signal?: AbortSignal): Promise<PlanResponse> => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(onDelta ? { accept: "application/x-ndjson" } : {}) },
      body: JSON.stringify(input),
      signal,
    });
    const pieces = onDelta && res.headers.get("content-type")?.startsWith("application/x-ndjson");
    const text = pieces ? await readDeltas(res, onDelta) : await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null; // a proxy's HTML error page
    }
    const err = (body as { error?: { code?: unknown; message_mk?: unknown } } | null)?.error;
    if (!res.ok || err) {
      const code = err?.code === "P05" || err?.code === "P07" || err?.code === "P08" ? err.code : "P01";
      const message = typeof err?.message_mk === "string" ? err.message_mk : msg("P01");
      throw httpError(code, message);
    }
    const ok = body as { raw?: unknown; latency_ms?: unknown; model?: unknown; prompt_sha256?: unknown; finish_reason?: unknown } | null;
    if (typeof ok?.raw !== "string") throw httpError("P01", msg("P01"));
    const out: PlanResponse & { finish_reason?: string } = { raw: ok.raw };
    if (typeof ok.latency_ms === "number") out.latency_ms = ok.latency_ms;
    if (typeof ok.model === "string") out.model = ok.model;
    if (typeof ok.prompt_sha256 === "string") out.prompt_sha256 = ok.prompt_sha256;
    if (typeof ok.finish_reason === "string") out.finish_reason = ok.finish_reason;
    return out;
  };
}
