// Server-side sessions for a real robot (docs/FRAMEWORK.md 9.2). These move hardware:
// every request carries the shared secret, the robot's address must be allowed, and one
// robot_url has at most one session. Events go out over SSE, records into <logDir>/<id>.jsonl.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import express, { type Request, type Response } from "express";
import type { AuditRecord, Clock, Driver, Event, Pack, RequestPlan, Session, Source } from "../core/types.ts";
import { lintDriver } from "../core/pack.ts";
import { createSession } from "../core/session.ts";
import { createWsDriver } from "./ws-driver.ts";

// messages.mk.ts has no sentences for these operator-only answers (see report).
const DENIED = "Нема дозвола за овој робот.";
const NO_SESSION = "Нема таква сесија.";
const NO_PACK = "Нема таков пакет на серверот.";
const BAD_URL = "Адресата на роботот не е дозволена.";
const BUSY_URL = "Овој робот веќе има сесија.";
const BAD_ROBOT = "Роботот не одговара како што бара пакетот.";
const NO_ROBOT = "Не можам да се поврзам со роботот.";
const BAD_TEXT = "Наредбата е празна или предолга (најмногу 500 знаци).";
const BAD_BODY = "Барањето не е исправно.";
const NO_LOG = "Серверот не може да го запише дневникот.";

const TICKET_MS = 30_000;
const HEARTBEAT_MS = 15_000;
const SOURCES: Source[] = ["text", "voice", "recorded", "manual"];

type Options = {
  packs: Map<string, Pack>;
  logDir: string;
  secret: string | null;
  requestPlan: RequestPlan;
  allowedHosts?: string[];
};

type Live = {
  id: string;
  key: string;
  session: Session;
  driver: Driver;
  /** Everything the session logged, for SSE replay. */
  events: Event[];
  /** telemetry is not logged and arrives at 20 Hz, so only the newest one is replayed. */
  telemetry: Event | null;
  clients: Set<Response>;
  heartbeat: ReturnType<typeof setInterval>;
  /** Resolves once every record handed over so far is on disk. */
  drain: () => Promise<unknown>;
};

const clock: Clock = { now: () => Date.now() };

const fail = (res: Response, status: number, code: string, message_mk: string, extra?: unknown): void => {
  res.status(status).json({ error: { code, message_mk, detail: extra } });
};

/** Constant-time over the digests, so the two secrets need not be the same length. */
function sameSecret(given: string, wanted: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(wanted).digest();
  return timingSafeEqual(a, b);
}

/** ws:// or wss://, no credentials, host on the allow list. Returns the key one session is kept under. */
function robotKey(raw: unknown, allowed: Set<string>): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (!allowed.has(url.hostname)) return null;
  return url.protocol + "//" + url.host + url.pathname;
}

const detail = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function robotRouter(options: Options): express.Router {
  // An empty secret is no secret: a blank value in .env must not open the router.
  const secret = options.secret === null || options.secret === "" ? null : options.secret;
  const allowed = new Set(options.allowedHosts ?? ["127.0.0.1", "localhost"]);
  const live = new Map<string, Live>();
  const byRobot = new Map<string, string>(); // robot key -> session id, "" while connecting
  const tickets = new Map<string, { session: string; expires: number }>();
  const router = express.Router();

  const sseWrite = (res: Response, e: Event): void => {
    res.write("data: " + JSON.stringify(e) + "\n\n");
  };

  /** Not an audit event: a failure of the HTTP layer itself, under its own SSE event name. */
  const sseFault = (s: Live, detail: string): void => {
    for (const client of s.clients) client.write("event: fault\ndata: " + JSON.stringify({ detail }) + "\n\n");
  };

  async function remove(s: Live, end: boolean): Promise<void> {
    live.delete(s.id);
    if (byRobot.get(s.key) === s.id) byRobot.delete(s.key);
    clearInterval(s.heartbeat);
    try {
      if (end) await s.session.end();
    } finally {
      await s.driver.disconnect();
      await s.session.log(); // every record has been handed to record() once this resolves
      await s.drain();
      for (const client of s.clients) client.end();
      s.clients.clear();
    }
  }

  // Order matters: with no secret the whole router does not exist, and nothing is parsed
  // before the caller is known.
  router.use((req, res, next) => {
    if (secret === null) {
      res.status(404).end();
      return;
    }
    const given = req.header("x-robot-secret");
    if (typeof given === "string" && sameSecret(given, secret)) {
      next();
      return;
    }
    // EventSource cannot send headers, so the events route also takes a one-time ticket.
    const ticket = typeof req.query["ticket"] === "string" ? req.query["ticket"] : null;
    if (ticket !== null && req.method === "GET") {
      const held = tickets.get(ticket);
      tickets.delete(ticket);
      if (held !== undefined && held.expires > Date.now() && req.path === "/sessions/" + held.session + "/events") {
        next();
        return;
      }
    }
    fail(res, 401, "unauthorized", DENIED);
  });

  router.use(express.json({ limit: "32kb" }));

  router.post("/sessions", async (req, res) => {
    const body = (req.body ?? {}) as { pack_id?: unknown; robot_url?: unknown };
    const pack = typeof body.pack_id === "string" ? options.packs.get(body.pack_id) : undefined;
    if (pack === undefined) {
      fail(res, 400, "no_pack", NO_PACK);
      return;
    }
    const key = robotKey(body.robot_url, allowed);
    if (key === null) {
      fail(res, 400, "bad_robot_url", BAD_URL);
      return;
    }
    if (byRobot.has(key)) {
      fail(res, 409, "robot_busy", BUSY_URL);
      return;
    }
    byRobot.set(key, ""); // reserved before the await, so two requests cannot both connect
    try {
      await mkdir(options.logDir, { recursive: true }); // no log, no robot
    } catch (err) {
      byRobot.delete(key);
      fail(res, 500, "no_log_dir", NO_LOG, detail(err));
      return;
    }
    const driver = createWsDriver(body.robot_url as string, pack, clock);
    try {
      const reported = await driver.connect();
      const issues = lintDriver(pack, reported);
      if (issues.length > 0) {
        byRobot.delete(key);
        await driver.disconnect();
        fail(res, 409, "robot_mismatch", BAD_ROBOT, issues);
        return;
      }
      // The session's own id names the log file, so records are buffered until it exists.
      let logPath: string | null = null;
      let s: Live | null = null;
      const pending: AuditRecord[] = [];
      const io = { writes: Promise.resolve() as Promise<unknown> };
      let logBroken = false;
      const flush = (): void => {
        if (logPath === null || pending.length === 0) return;
        const path = logPath;
        const batch = pending.splice(0).map((r) => JSON.stringify(r) + "\n").join("");
        io.writes = io.writes.then(() => appendFile(path, batch)).catch((err: unknown) => {
          // An unlogged session is the one thing this framework must not run: stop the robot.
          // Latched, because the estop's own record cannot be written either.
          if (logBroken) return;
          logBroken = true;
          s?.session.estop();
          if (s !== null) sseFault(s, "the audit log could not be written: " + detail(err));
        });
      };
      const events: Event[] = [];
      const state: { telemetry: Event | null; clients: Set<Response> } = { telemetry: null, clients: new Set() };
      const session = createSession({
        pack,
        driver,
        requestPlan: options.requestPlan,
        clock,
        sink: (e) => {
          if (e.type === "telemetry") state.telemetry = e;
          else events.push(e);
          for (const client of state.clients) sseWrite(client, e);
        },
        record: (r) => {
          pending.push(r);
          flush();
        },
      });
      logPath = join(options.logDir, session.id + ".jsonl");
      flush();
      const heartbeat = setInterval(() => {
        for (const client of state.clients) client.write(": keep-alive\n\n");
      }, HEARTBEAT_MS);
      heartbeat.unref();
      s = {
        id: session.id,
        key,
        session,
        driver,
        events,
        get telemetry() {
          return state.telemetry;
        },
        clients: state.clients,
        heartbeat,
        drain: () => io.writes,
      };
      live.set(s.id, s);
      byRobot.set(key, s.id);
      res.status(201).json({ session: s.id, driver: driver.id, capabilities: reported.capabilities });
    } catch (err) {
      byRobot.delete(key);
      await driver.disconnect();
      fail(res, 502, "robot_unreachable", NO_ROBOT, detail(err));
    }
  });

  const found = (req: Request, res: Response): Live | null => {
    const s = live.get(String(req.params["id"] ?? ""));
    if (s === undefined) {
      fail(res, 404, "no_session", NO_SESSION);
      return null;
    }
    return s;
  };

  router.post("/sessions/:id/ticket", (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    for (const [t, held] of tickets) if (held.expires <= Date.now()) tickets.delete(t);
    const ticket = randomUUID();
    tickets.set(ticket, { session: s.id, expires: Date.now() + TICKET_MS });
    res.json({ ticket, expires_in_s: TICKET_MS / 1000 });
  });

  router.post("/sessions/:id/command", (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    const body = (req.body ?? {}) as { mode?: unknown; text?: unknown; source?: unknown };
    const mode = body.mode;
    if (mode !== "command" && mode !== "goal" && mode !== "vla") {
      fail(res, 400, "bad_mode", BAD_BODY);
      return;
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (text === "" || text.length > 500) {
      fail(res, 400, "P07", BAD_TEXT);
      return;
    }
    const source = SOURCES.find((x) => x === body.source);
    if (source === undefined) {
      fail(res, 400, "bad_source", BAD_BODY);
      return;
    }
    const run =
      mode === "goal"
        ? s.session.goal(text, source)
        : mode === "vla"
          ? s.session.vla(text, source)
          : s.session.command(text, source);
    // A command takes minutes; its result is the event stream, not this response.
    run.catch((err: unknown) => sseFault(s, detail(err)));
    res.status(202).json({ accepted: true });
  });

  router.post("/sessions/:id/answer", (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    const text = (req.body ?? {}) as { text?: unknown };
    if (typeof text.text !== "string" || text.text.length > 500) {
      fail(res, 400, "bad_answer", BAD_TEXT);
      return;
    }
    s.session.answer(text.text);
    res.status(204).end();
  });

  router.post("/sessions/:id/confirm", (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    const body = (req.body ?? {}) as { approved?: unknown };
    if (typeof body.approved !== "boolean") {
      fail(res, 400, "bad_confirm", BAD_BODY);
      return;
    }
    s.session.confirm(body.approved);
    res.status(204).end();
  });

  // Needs no body: a stop button must work with an empty POST.
  router.post("/sessions/:id/estop", (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    s.session.estop();
    res.status(204).end();
  });

  router.post("/sessions/:id/reset", (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    s.session.reset();
    res.status(204).end();
  });

  router.get("/sessions/:id/events", (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.flushHeaders(); // a stream with nothing to replay must still look open
    for (const e of s.events) sseWrite(res, e);
    if (s.telemetry !== null) sseWrite(res, s.telemetry);
    s.clients.add(res);
    req.on("close", () => s.clients.delete(res));
  });

  router.get("/sessions/:id/log", async (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    const records = await s.session.log();
    res.type("application/jsonl").send(records.map((r) => JSON.stringify(r) + "\n").join(""));
  });

  // 9.2 has no way to end a session, but one robot_url holds one session, so without this
  // a lost robot stays locked out until the server restarts (see report).
  router.delete("/sessions/:id", async (req, res) => {
    const s = found(req, res);
    if (s === null) return;
    await remove(s, true);
    res.status(204).end();
  });

  return router;
}
