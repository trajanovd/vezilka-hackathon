// Local testing only: an OpenAI-compatible gateway that answers chat with Claude Haiku through this
// machine's own Claude Code login, so a test does not compete for the organisers' key.
// Speech is passed on to the real gateway from .env. Not for the public site.
//
//   npx tsx --env-file=.env tools/claude-gateway.ts
//   GATEWAY_BASE_URL=http://127.0.0.1:8098/v1 MODEL_CHAT=claude-haiku-5-5 PLANNER_JSON_MODE=text npx tsx --env-file=.env src/server/index.ts
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import type { PlanDelta } from "../src/core/planner.ts";
import type { ChatMessage, ContentPart } from "../src/core/prompt.ts";

const MODEL = "claude-haiku-5-5";
const PORT = Number(process.env.CLAUDE_GATEWAY_PORT ?? 8098);
const upstream = (process.env.GATEWAY_BASE_URL ?? "").replace(/\/+$/, "");

type Block = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

function blocks(content: string | ContentPart[]): Block[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.map((part): Block => {
    if (part.type === "text") return part;
    const [, media_type = "image/jpeg", data = ""] = /^data:([^;]+);base64,(.*)$/s.exec(part.image_url.url) ?? [];
    return { type: "image", source: { type: "base64", media_type, data } };
  });
}

/** One process, one answer. A rejected answer comes back as text, because the CLI only takes user turns. */
function ask(messages: ChatMessage[], think: boolean, signal: AbortSignal, onDelta: (d: PlanDelta) => void): Promise<string> {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content as string).join("\n");
  const content = messages
    .filter((m) => m.role !== "system")
    .flatMap((m) => (m.role === "assistant" ? [{ type: "text" as const, text: `YOUR PREVIOUS ANSWER\n${m.content as string}` }] : blocks(m.content)));
  // Without this session's own variables the CLI starts as an ordinary, separate call. The gateway key stays here too.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|GATEWAY_|AUDIT_|POLICY_|ROBOT_)/.test(k)));
  env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL = "1"; // or the notes shown to the pupil are about tools it does not have
  if (!think) env.MAX_THINKING_TOKENS = "0";
  const args = ["-p", "--model", MODEL, "--safe-mode", "--tools", "", "--no-session-persistence", "--system-prompt", system];
  args.push("--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages");
  args.push("--settings", JSON.stringify({ showThinkingSummaries: true }));
  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, { cwd: tmpdir(), env, signal, stdio: ["pipe", "pipe", "inherit"] });
    let result: { is_error?: boolean; result?: string } | null = null;
    createInterface({ input: child.stdout }).on("line", (line) => {
      const e = JSON.parse(line) as { type: string; event?: { delta?: { thinking?: string; text?: string } } };
      if (e.type === "result") result = e as typeof result;
      const delta = e.event?.delta;
      if (delta?.thinking) onDelta({ think: delta.thinking });
      if (delta?.text) onDelta({ text: delta.text });
    });
    child.on("error", reject);
    child.on("close", () => {
      if (!result || result.is_error) reject(new Error(result?.result ?? "claude gave no result"));
      else resolve(result.result ?? "");
    });
    child.stdin.on("error", () => {}); // an aborted child closes its stdin; "close" or "error" reports it
    child.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
  });
}

createServer((req, res) => {
  const json = (status: number, body: object): void => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  void (async () => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const body = Buffer.concat(parts);
    if (req.url === "/v1/models") return json(200, { data: [{ id: MODEL }] });
    if (req.url === "/v1/chat/completions") {
      const ask_ = JSON.parse(body.toString()) as { messages: ChatMessage[]; stream?: boolean; chat_template_kwargs?: { enable_thinking?: boolean } };
      const think = ask_.chat_template_kwargs?.enable_thinking !== false;
      const started = Date.now();
      const send = (delta: object): void => {
        if (!ask_.stream) return;
        if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ model: MODEL, choices: [{ delta }] })}\n\n`);
      };
      const content = await ask(ask_.messages, think, gone.signal, (d) => send("think" in d ? { reasoning_content: d.think } : { content: d.text }));
      console.log(`${Date.now() - started} ms${think ? " (thinking)" : ""} ${content.replace(/\s+/g, " ")}`);
      if (ask_.stream) return void res.end(`data: ${JSON.stringify({ model: MODEL, choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return json(200, { model: MODEL, choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] });
    }
    if (!req.url?.startsWith("/v1/audio/") || !upstream) return json(404, { error: "not here" });
    const answer = await fetch(upstream + req.url.slice(3), {
      method: "POST",
      headers: { authorization: req.headers.authorization ?? "", "content-type": req.headers["content-type"] ?? "" },
      body,
      signal: gone.signal,
    });
    res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "" });
    res.end(Buffer.from(await answer.arrayBuffer()));
  })().catch((e: Error) => {
    if (gone.signal.aborted) return;
    console.error(e.message);
    if (res.headersSent) res.end(`data: ${JSON.stringify({ error: e.message })}\n\n`);
    else json(502, { error: e.message });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`${MODEL} on http://127.0.0.1:${PORT}/v1`));
