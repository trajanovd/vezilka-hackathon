import { afterEach, expect, test } from "vitest";
import { WebSocketServer, WebSocket } from "ws";
import express from "express";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { AuditRecord, Clock, Event, Pack, Session } from "../src/core/types.ts";
import { verifyLog } from "../src/core/audit.ts";
import { parsePack } from "../src/core/pack.ts";
import { createSession } from "../src/core/session.ts";
import { createWsDriver } from "../src/server/ws-driver.ts";
import { robotRouter } from "../src/server/robot-sessions.ts";
import { startMockRobot } from "../tools/mock-robot.ts";

const realPack = parsePack(await readFile(join(import.meta.dirname, "..", "packs", "classroom-rover.yaml"), "utf8"));
const real: Clock = { now: () => Date.now() };

// The driver reads only pack.id, so the tests do not need a parsed pack.
const pack = { id: "classroom-rover" } as unknown as Pack;
const clock: Clock = { now: () => tick_now };
let tick_now = 1000;

type Peer = {
  send: (o: unknown) => void;
  raw: (s: string | Buffer) => void;
  close: () => void;
  onClose: (fn: () => void) => void;
};
const closers: (() => void)[] = [];

/** A scripted robot: the handler sees every server message and answers by hand. */
async function fakeRobot(handler: (m: Record<string, unknown>, peer: Peer) => void) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((r) => server.once("listening", r));
  const sockets: WebSocket[] = [];
  server.on("connection", (socket) => {
    sockets.push(socket);
    const peer: Peer = {
      send: (o) => socket.send(JSON.stringify(o)),
      raw: (s) => socket.send(s),
      close: () => socket.close(),
      onClose: (fn) => socket.once("close", fn),
    };
    socket.on("error", () => {});
    socket.on("message", (data) => handler(JSON.parse(String(data)) as Record<string, unknown>, peer));
  });
  closers.push(() => {
    for (const s of sockets) s.terminate();
    server.close();
  });
  return { url: "ws://127.0.0.1:" + (server.address() as AddressInfo).port, server };
}

afterEach(async () => {
  for (const close of closers.splice(0)) close();
});

const helloBack = (peer: Peer) =>
  peer.send({ op: "hello", capabilities: ["drive", "turn"], sensors: ["bumper", "battery_pct"] });
const telemetry = (id: number, state: string, t: number, extra: Record<string, unknown> = {}) => ({
  op: "telemetry",
  t,
  sensors: { bumper: false, battery_pct: 87 },
  pose: { x: 0.5, y: 0.5, heading_deg: 0 },
  action: { id, state, ...extra },
});

test("connect sends hello with the pack id and returns the robot's lists", async () => {
  const seen: Record<string, unknown>[] = [];
  const { url } = await fakeRobot((m, peer) => {
    seen.push(m);
    if (m.op === "hello") helloBack(peer);
  });
  const d = createWsDriver(url, pack, clock);
  expect(d.id).toBe("ws:" + new URL(url).host);
  expect(await d.connect()).toEqual({ capabilities: ["drive", "turn"], sensors: ["bumper", "battery_pct"] });
  expect(seen[0]).toEqual({ op: "hello", pack: "classroom-rover", v: 1 });
  await d.disconnect();
});

test("pings about every 200 ms", async () => {
  let pings = 0;
  const { url } = await fakeRobot((m, peer) => {
    if (m.op === "hello") helloBack(peer);
    if (m.op === "ping") pings += 1;
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await new Promise((r) => setTimeout(r, 700));
  await d.disconnect();
  expect(pings).toBeGreaterThanOrEqual(3);
  const after = pings;
  await new Promise((r) => setTimeout(r, 400));
  expect(pings).toBe(after); // no pings after disconnect
});

test("observe and tick restamp t with the session clock", async () => {
  const { url } = await fakeRobot((m, peer) => {
    if (m.op === "hello") helloBack(peer);
    if (m.op === "observe")
      peer.send({ op: "observation", t: 500, sensors: { bumper: false }, pose: null, entities: [] });
    if (m.op === "start") peer.send(telemetry(Number(m.id), "running", 600));
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  tick_now = 4242;
  const obs = await d.observe(false);
  expect(obs.t).toBe(4242);
  expect(obs.sensors).toEqual({ bumper: false });
  tick_now = 5000;
  await d.start("drive", { distance_m: 0.5 });
  const t = await d.tick();
  expect(t.state).toBe("running");
  expect(t.obs.t).toBe(5000);
  expect(t.obs.pose).toEqual({ x: 0.5, y: 0.5, heading_deg: 0 });
  await d.disconnect();
});

test("telemetry of an older action is ignored", async () => {
  let peerRef: Peer | null = null;
  const { url } = await fakeRobot((m, peer) => {
    peerRef = peer;
    if (m.op === "hello") helloBack(peer);
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await d.start("drive", { distance_m: 0.1 });
  await d.start("turn", { angle_deg: 90 }); // id 2
  const pending = d.tick();
  peerRef!.send(telemetry(1, "done", 700)); // stale
  peerRef!.send(telemetry(2, "running", 800, {}));
  expect((await pending).state).toBe("running");
  await d.disconnect();
});

test("buffers the newest sample but never drops a terminal one", async () => {
  let peerRef: Peer | null = null;
  const { url } = await fakeRobot((m, peer) => {
    peerRef = peer;
    if (m.op === "hello") helloBack(peer);
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await d.start("drive", { distance_m: 0.1 });
  peerRef!.send(telemetry(1, "running", 100, {}));
  peerRef!.send({ ...telemetry(1, "running", 200), sensors: { battery_pct: 50 } });
  await new Promise((r) => setTimeout(r, 30));
  expect((await d.tick()).obs.sensors).toEqual({ battery_pct: 50 }); // newest kept
  peerRef!.send(telemetry(1, "done", 300));
  peerRef!.send(telemetry(1, "running", 400, {}));
  await new Promise((r) => setTimeout(r, 30));
  expect((await d.tick()).state).toBe("done"); // terminal survives a later running sample
  await d.disconnect();
});

test("a closed socket rejects the pending tick and every later call", async () => {
  const { url } = await fakeRobot((m, peer) => {
    if (m.op === "hello") helloBack(peer);
    if (m.op === "start") setTimeout(() => peer.close(), 20);
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await d.start("drive", { distance_m: 2 });
  await expect(d.tick()).rejects.toThrow(/closed the connection/);
  await expect(d.tick()).rejects.toThrow(/closed the connection/);
  await expect(d.observe(false)).rejects.toThrow(/closed the connection/);
  await expect(d.start("turn", { angle_deg: 10 })).rejects.toThrow();
  // A robot that is gone cannot confirm a stop, so stop() rejects and the executor reads R11.
  await expect(d.stop()).rejects.toThrow(/closed the connection/);
  await d.disconnect();
});

test("a malformed message is an error, not ignored", async () => {
  const { url } = await fakeRobot((m, peer) => {
    if (m.op === "hello") helloBack(peer);
    if (m.op === "start") peer.raw('{"op":"telemetry","t":1,"sensors":{"bumper":"yes"},"pose":{"x":0},"action":{"id":1,"state":"running"}}');
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await d.start("drive", { distance_m: 0.1 });
  await expect(d.tick()).rejects.toThrow(/pose without y/);
  await d.disconnect();
});

test("telemetry whose t goes backwards kills the driver", async () => {
  let peerRef: Peer | null = null;
  const { url } = await fakeRobot((m, peer) => {
    peerRef = peer;
    if (m.op === "hello") helloBack(peer);
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await d.start("drive", { distance_m: 0.1 });
  peerRef!.send(telemetry(1, "running", 5000));
  await new Promise((r) => setTimeout(r, 20));
  await d.tick();
  const pending = d.tick();
  peerRef!.send(telemetry(1, "running", 4000));
  await expect(pending).rejects.toThrow(/backwards/);
  await d.disconnect();
});

test("stop releases a pending tick and resolves on the robot's ack", async () => {
  const sent: string[] = [];
  const { url } = await fakeRobot((m, peer) => {
    sent.push(String(m.op));
    if (m.op === "hello") helloBack(peer);
    if (m.op === "start") peer.send(telemetry(Number(m.id), "running", 100));
    if (m.op === "stop") setTimeout(() => peer.send(telemetry(1, "failed", 200, { error: "stopped" })), 10);
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await d.start("drive", { distance_m: 2 });
  await d.tick();
  const pending = d.tick();
  await d.stop();
  await d.stop(); // idempotent
  const released = await pending;
  expect(released.state).toBe("failed");
  expect(sent).toContain("stop");
  await d.disconnect();
});

test("stop rejects when the robot never acknowledges, and drops the link", async () => {
  let closed = false;
  const { url } = await fakeRobot((m, peer) => {
    if (m.op === "hello") helloBack(peer);
    peer.onClose(() => (closed = true));
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await d.start("drive", { distance_m: 2 });
  await expect(d.stop()).rejects.toThrow(/acknowledge stop/);
  // The pings must stop too: the robot's dead-man is the last thing that can halt it.
  await new Promise((r) => setTimeout(r, 100));
  expect(closed).toBe(true);
  await d.disconnect();
});

// ---------------------------------------------------------------- the mock robot

test("the mock robot drives through the ws driver", async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const d = createWsDriver("ws://127.0.0.1:" + robot.port, realPack, real);
  const reported = await d.connect();
  expect(reported.capabilities).toContain("drive");
  expect((await d.observe(false)).pose).toEqual({ x: 0.5, y: 0.5, heading_deg: 0 });
  await d.start("drive", { distance_m: 0.1 });
  let last = await d.tick();
  let samples = 1;
  while (last.state === "running" && samples < 200) {
    last = await d.tick();
    samples += 1;
  }
  expect(last.state).toBe("done");
  expect(samples).toBeGreaterThan(2); // telemetry at 20 Hz, not one jump
  expect(robot.state.pose.x).toBeCloseTo(0.6, 2);
  await d.disconnect();
  await robot.close();
});

test("killing the pings stops the robot within 0.6 s", async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const raw = new WebSocket("ws://127.0.0.1:" + robot.port);
  closers.push(() => raw.terminate());
  await new Promise((r) => raw.once("open", r));
  raw.send(JSON.stringify({ op: "hello", pack: realPack.id, v: 1 }));
  raw.send(JSON.stringify({ op: "start", id: 1, action: "drive", args: { distance_m: 2 } }));
  await new Promise((r) => setTimeout(r, 300)); // no pings from here on
  expect(robot.state.pose.x).toBeGreaterThan(0.5); // it did move
  await new Promise((r) => setTimeout(r, 300));
  const frozen = robot.state.pose.x;
  expect(frozen).toBeLessThan(0.65); // 0.26 m/s for at most 0.5 s
  await new Promise((r) => setTimeout(r, 300));
  expect(robot.state.pose.x).toBe(frozen);
  raw.terminate();
  await robot.close();
});

test("stop during motion halts the mock robot and resolves", async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const d = createWsDriver("ws://127.0.0.1:" + robot.port, realPack, real);
  await d.connect();
  await d.start("drive", { distance_m: 2 });
  await d.tick();
  await d.tick();
  await d.stop();
  const stopped = robot.state.pose.x;
  expect(stopped).toBeGreaterThan(0.5);
  await new Promise((r) => setTimeout(r, 200));
  expect(robot.state.pose.x).toBe(stopped);
  await d.disconnect();
  await robot.close();
});

// ---------------------------------------------------------------- session over the real-robot path

const drivePlan = (distance_m: number) =>
  JSON.stringify({ v: 1, kind: "plan", say: "Ќе возам.", steps: [{ op: "do", action: "drive", args: { distance_m } }] });

test("a whole plan runs through createSession and the ws driver", { timeout: 20_000 }, async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const d = createWsDriver("ws://127.0.0.1:" + robot.port, realPack, real);
  const events: Event[] = [];
  let session: Session | null = null;
  session = createSession({
    pack: realPack,
    driver: d,
    requestPlan: async () => ({ raw: drivePlan(0.3) }),
    clock: real,
    sink: (e) => {
      events.push(e);
      // The pack previews every plan. The reply must not be synchronous: session.ts installs the
      // waiter after emit() returns, so a confirm from inside the sink is lost.
      if (e.type === "confirm.request") setTimeout(() => session?.confirm(true), 0);
    },
  });
  await session.command("Оди напред 30 сантиметри.", "text");
  const types = events.map((e) => e.type);
  expect(types).toContain("plan");
  expect(types).toContain("verdict");
  expect(types).toContain("step.start");
  const end = events.find((e) => e.type === "plan.end");
  expect(end?.data).toMatchObject({ status: "completed" });
  expect(robot.state.pose.x).toBeCloseTo(0.8, 1);
  await session.end();
  await robot.close();
});

// ---------------------------------------------------------------- the router

async function serve(secret: string | null, extra: Partial<Parameters<typeof robotRouter>[0]> = {}) {
  const logDir = await mkdtemp(join(tmpdir(), "robot-log-"));
  const app = express();
  app.use(
    "/api/robot",
    robotRouter({
      packs: new Map([[realPack.id, realPack]]),
      logDir,
      secret,
      requestPlan: async () => ({ raw: drivePlan(0.3) }),
      ...extra,
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  closers.push(() => server.close());
  const port = (server.address() as AddressInfo).port;
  return { base: "http://127.0.0.1:" + port + "/api/robot", logDir, server };
}

const post = (url: string, secret: string | null, body?: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret === null ? {} : { "x-robot-secret": secret }) },
    body: JSON.stringify(body ?? {}),
  });

test("the router answers 404 everywhere when it has no secret", async () => {
  const { base } = await serve(null);
  expect((await post(base + "/sessions", "anything", { pack_id: realPack.id })).status).toBe(404);
  expect((await fetch(base + "/sessions/x/events")).status).toBe(404);
});

test("a missing or wrong secret is 401", async () => {
  const { base } = await serve("s3cret");
  expect((await post(base + "/sessions", null, {})).status).toBe(401);
  expect((await post(base + "/sessions", "wrong", {})).status).toBe(401);
  expect((await post(base + "/sessions", "wrong-and-much-longer", {})).status).toBe(401);
  const res = await post(base + "/sessions", "s3cret", { pack_id: "nope", robot_url: "ws://127.0.0.1:1/" });
  expect(res.status).toBe(400); // past the secret, into the body
});

test("a robot on a host that is not allowed is refused", async () => {
  const { base } = await serve("s3cret");
  const outside = await post(base + "/sessions", "s3cret", { pack_id: realPack.id, robot_url: "ws://robot.example.com/" });
  expect(outside.status).toBe(400);
  expect(await outside.json()).toMatchObject({ error: { code: "bad_robot_url" } });
  const notWs = await post(base + "/sessions", "s3cret", { pack_id: realPack.id, robot_url: "http://127.0.0.1:9090/" });
  expect(notWs.status).toBe(400);
  const allowed = await serve("s3cret", { allowedHosts: ["robot.local"] });
  const local = await post(allowed.base + "/sessions", "s3cret", { pack_id: realPack.id, robot_url: "ws://127.0.0.1:9090/" });
  expect(local.status).toBe(400);
});

test("a session replays its events over SSE and keeps one robot_url", async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const { base, logDir } = await serve("s3cret");
  const robot_url = "ws://127.0.0.1:" + robot.port + "/";
  const made = await post(base + "/sessions", "s3cret", { pack_id: realPack.id, robot_url });
  expect(made.status).toBe(201);
  const { session } = (await made.json()) as { session: string };

  const again = await post(base + "/sessions", "s3cret", { pack_id: realPack.id, robot_url });
  expect(again.status).toBe(409); // one session per robot

  // EventSource cannot send the header, so the stream takes a one-time ticket.
  const { ticket } = (await (await post(base + "/sessions/" + session + "/ticket", "s3cret")).json()) as { ticket: string };
  const replay = await readSse(base + "/sessions/" + session + "/events?ticket=" + ticket, 1);
  expect(replay).toContain('"type":"session.start"');
  expect((await fetch(base + "/sessions/" + session + "/events?ticket=" + ticket)).status).toBe(401); // single use

  const log = await (await fetch(base + "/sessions/" + session + "/log", { headers: { "x-robot-secret": "s3cret" } })).text();
  expect(log).toContain('"session.start"');
  expect((await post(base + "/sessions/" + session + "/estop", "s3cret")).status).toBe(204);
  const gone = await fetch(base + "/sessions/" + session, { method: "DELETE", headers: { "x-robot-secret": "s3cret" } });
  expect(gone.status).toBe(204);
  expect((await post(base + "/sessions/" + session + "/estop", "s3cret")).status).toBe(404);
  const written = await readFile(join(logDir, session + ".jsonl"), "utf8");
  expect(written.trim().split("\n").length).toBeGreaterThanOrEqual(2); // session.start and session.end
  // The robot_url is free again once the session is gone.
  expect((await post(base + "/sessions", "s3cret", { pack_id: realPack.id, robot_url })).status).toBe(201);
  await robot.close();
});

/** Reads an SSE stream until it has seen want frames, then gives up the connection. */
async function readSse(url: string, want: number): Promise<string> {
  const res = await fetch(url);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.split("\n\n").length <= want) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  await reader.cancel();
  return text;
}

test("the mock robot refuses to start once the dead-man has fired", async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const raw = new WebSocket("ws://127.0.0.1:" + robot.port);
  closers.push(() => raw.terminate());
  const failures: string[] = [];
  raw.on("message", (data) => {
    const m = JSON.parse(String(data)) as { op: string; action?: { state: string; error?: string } };
    if (m.op === "telemetry" && m.action?.state === "failed") failures.push(m.action.error ?? "");
  });
  await new Promise((r) => raw.once("open", r));
  raw.send(JSON.stringify({ op: "hello", pack: realPack.id, v: 1 }));
  await new Promise((r) => setTimeout(r, 700)); // no pings: the dead-man fires
  const before = robot.state.pose.x;
  raw.send(JSON.stringify({ op: "start", id: 1, action: "drive", args: { distance_m: 1 } }));
  await new Promise((r) => setTimeout(r, 300));
  expect(robot.state.pose.x).toBe(before);
  expect(failures.join(" ")).toContain("no ping");
  raw.terminate();
  await robot.close();
});

test("a command and its confirm go over HTTP, and a later stream replays the run", { timeout: 25_000 }, async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const { base, logDir } = await serve("s3cret");
  const robot_url = "ws://127.0.0.1:" + robot.port + "/";
  const made = await post(base + "/sessions", "s3cret", { pack_id: realPack.id, robot_url });
  expect(made.status).toBe(201);
  const { session } = (await made.json()) as { session: string };
  const stream = base + "/sessions/" + session + "/events?ticket=";

  let confirmed = false;
  const live = await watchSse(stream + (await ticketFor(base, session)), /plan\.end/, async (text) => {
    if (!confirmed && text.includes('"confirm.request"')) {
      confirmed = true;
      expect((await post(base + "/sessions/" + session + "/confirm", "s3cret", { approved: true })).status).toBe(204);
    }
    if (!confirmed && text.includes('"session.start"')) {
      expect((await post(base + "/sessions/" + session + "/command", "s3cret", { mode: "command", text: "Вози напред 30 сантиметри.", source: "text" })).status).toBe(202);
    }
  });
  expect(live).toContain('"step.start"');
  expect(live).toContain('"completed"');
  expect(robot.state.pose.x).toBeCloseTo(0.8, 1);

  // A stream that opens afterwards sees the whole run replayed.
  const replay = await watchSse(stream + (await ticketFor(base, session)), /plan\.end/);
  expect(replay).toContain('"session.start"');
  expect(replay).toContain('"verdict"');

  expect((await post(base + "/sessions/" + session + "/command", "s3cret", { mode: "command", text: "x", source: "nonsense" })).status).toBe(400);
  const gone = await fetch(base + "/sessions/" + session, { method: "DELETE", headers: { "x-robot-secret": "s3cret" } });
  expect(gone.status).toBe(204);

  const records = (await readFile(join(logDir, session + ".jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as AuditRecord);
  expect(await verifyLog(records)).toEqual({ ok: true });
  expect(records[records.length - 1]?.type).toBe("session.end");
  await robot.close();
});

async function ticketFor(base: string, session: string): Promise<string> {
  const res = await post(base + "/sessions/" + session + "/ticket", "s3cret");
  return ((await res.json()) as { ticket: string }).ticket;
}

/** Reads an SSE stream until it matches, calling back with everything read so far. */
async function watchSse(url: string, until: RegExp, onText?: (text: string) => Promise<void> | void): Promise<string> {
  const res = await fetch(url);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!until.test(text)) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value);
    if (onText) await onText(text);
  }
  await reader.cancel();
  return text;
}

test("the bumper halts the mock robot without the server", async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const d = createWsDriver("ws://127.0.0.1:" + robot.port, realPack, real);
  await d.connect();
  await d.start("back", { distance_m: 0.5 }); // the wall is 0.5 m behind, the body 0.22 m wide
  let last = await d.tick();
  let n = 1;
  while (last.state === "running" && n < 200) {
    last = await d.tick();
    n += 1;
  }
  expect(last.state).toBe("failed");
  expect(last.error).toBe("bumper"); // the agent's own stop, not the server's
  expect(robot.state.pose.x).toBeGreaterThan(0.2);
  const stopped = robot.state.pose.x;
  await new Promise((r) => setTimeout(r, 200));
  expect(robot.state.pose.x).toBe(stopped);
  await d.disconnect();
  await robot.close();
});

test("a log it cannot write stops the robot once, not in a loop", async () => {
  const robot = await startMockRobot({ port: 0 });
  closers.push(() => void robot.close());
  const { base, logDir } = await serve("s3cret");
  const made = await post(base + "/sessions", "s3cret", {
    pack_id: realPack.id,
    robot_url: "ws://127.0.0.1:" + robot.port + "/",
  });
  const { session } = (await made.json()) as { session: string };
  await rm(logDir, { recursive: true, force: true });
  expect((await post(base + "/sessions/" + session + "/estop", "s3cret")).status).toBe(204);
  await new Promise((r) => setTimeout(r, 300));
  const log = await (await fetch(base + "/sessions/" + session + "/log", { headers: { "x-robot-secret": "s3cret" } })).text();
  expect(log.trim().split("\n").length).toBeLessThan(6);
  await robot.close();
});

// ---------------------------------------------------------------- camera frames (vla mode)

const PNG_1x1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
const frame = { mime: "image/png", data_b64: PNG_1x1, width: 1, height: 1 };

test("observe(true) passes the camera frame on", async () => {
  const asked: unknown[] = [];
  const { url } = await fakeRobot((m, peer) => {
    if (m.op === "hello") helloBack(peer);
    if (m.op === "observe") {
      asked.push(m.image);
      peer.send({
        op: "observation",
        t: 10,
        sensors: { bumper: false },
        pose: null,
        entities: [],
        ...(m.image === true ? { image: frame } : {}),
      });
    }
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  expect((await d.observe(false)).image).toBeUndefined();
  expect((await d.observe(true)).image).toEqual(frame);
  expect(asked).toEqual([false, true]);
  await d.disconnect();
});

test.each([
  ["a frame in another format", { ...frame, mime: "image/gif" }, /neither jpeg nor png/],
  ["a frame over 200 kB", { ...frame, data_b64: "A".repeat(300_000) }, /over 200 kB/],
  ["a frame without pixel sizes", { ...frame, width: 0 }, /width in pixels/],
])("%s is an error, not ignored", async (_name, image, expected) => {
  const { url } = await fakeRobot((m, peer) => {
    if (m.op === "hello") helloBack(peer);
    if (m.op === "observe") peer.send({ op: "observation", t: 10, sensors: {}, pose: null, entities: [], image });
  });
  const d = createWsDriver(url, pack, clock);
  await d.connect();
  await expect(d.observe(true)).rejects.toThrow(expected);
  await d.disconnect();
});

test("the mock robot sends a rendered frame when the server asks for one", async () => {
  const robot = await startMockRobot({
    port: 0,
    renderImage: async () => ({ mime: "image/png", data_b64: PNG_1x1, width: 1, height: 1 }),
  });
  closers.push(() => void robot.close());
  const d = createWsDriver("ws://127.0.0.1:" + robot.port, realPack, real);
  await d.connect();
  expect((await d.observe(false)).image).toBeUndefined();
  const seen = await d.observe(true);
  expect(seen.image).toEqual(frame);
  expect(seen.pose).toEqual({ x: 0.5, y: 0.5, heading_deg: 0 }); // safety still gets the real pose
  await d.disconnect();
  await robot.close();
});

// Unskip once src/core/session.ts has vla(): it does not exist yet (another agent is adding it).
test("vla mode runs camera frames through createSession and the ws driver", async () => {
  const robot = await startMockRobot({
    port: 0,
    renderImage: async () => ({ mime: "image/png", data_b64: PNG_1x1, width: 1, height: 1 }),
  });
  closers.push(() => void robot.close());
  const d = createWsDriver("ws://127.0.0.1:" + robot.port, realPack, real);
  const events: Event[] = [];
  const answers = [
    JSON.stringify({ v: 1, kind: "plan", say: "Возам малку.", steps: [{ op: "do", action: "drive", args: { distance_m: 0.1 } }] }),
    JSON.stringify({ v: 1, kind: "done", say: "Готово." }),
  ];
  const seen: { image: boolean; keys: string[] }[] = [];
  const session = createSession({
    pack: realPack,
    driver: d,
    clock: real,
    requestPlan: async (input) => {
      seen.push({ image: input.image !== undefined, keys: Object.keys(input.observation) });
      return { raw: answers.shift() ?? answers[answers.length - 1]! };
    },
    sink: (e) => events.push(e),
  });
  await session.vla("Оди напред малку.", "text");
  expect(seen[0]?.image).toBe(true); // the model sees a frame
  expect(robot.state.pose.x).toBeGreaterThan(0.5);
  expect(events.map((e) => e.type)).toContain("step.start");
  await session.end();
  await robot.close();
});
