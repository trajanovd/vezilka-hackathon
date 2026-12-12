// A robot agent on the headless simulator, in real time. It speaks the WebSocket protocol of
// docs/FRAMEWORK.md 7.4 and is the reference for a real agent: read the three duties below.
//
//   npx tsx tools/mock-robot.ts --port 9090 --world classroom --pack classroom-rover
//
// The three duties no server-side code can replace (7.4):
//   1. dead-man stop: no ping for 500 ms -> halt all motion;
//   2. local stops: the bumper halts motion without asking the server;
//   3. own limits: the agent clamps what it was told to what the hardware allows,
//      and holds the calibration (distance_scale, turn_scale) so the pack stays in true metres.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { AddressInfo } from "node:net";
import type { Image, Scalar } from "../src/core/types.ts";
import { parsePack } from "../src/core/pack.ts";
import { parseWorld } from "../src/sim/world.ts";
import { createSimDriver } from "../src/sim/sim-driver.ts";
import type { SimState } from "../src/sim/sim.ts";

const DEADMAN_MS = 500;
const STEP_MS = 50;

export type MockOptions = {
  port?: number;
  host?: string;
  world?: string;
  pack?: string;
  /** Real wheels slip; a real agent tunes these until 1 m is 1 m and 90 degrees is 90 degrees. */
  calibration?: { distance_scale: number; turn_scale: number };
  /** The camera. A real agent grabs a frame here; headless there is none unless a test draws one. */
  renderImage?: (state: SimState) => Promise<Image>;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Monotonic: the server rejects telemetry whose t goes backwards, and a wall clock can step back. */
const now = (): number => Math.round(performance.now());

const id = (name: string, what: string): string => {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("mock-robot: " + what + " \"" + name + "\" is not an id");
  return name;
};

const repoFile = (dir: string, name: string): string =>
  readFileSync(join(import.meta.dirname, "..", dir, name + ".yaml"), "utf8");

export async function startMockRobot(
  options: MockOptions = {},
): Promise<{ port: number; state: SimState; close: () => Promise<void> }> {
  const pack = parsePack(repoFile("packs", id(options.pack ?? "classroom-rover", "pack")));
  const world = parseWorld(repoFile("worlds", id(options.world ?? "classroom", "world")));
  const scale = options.calibration ?? { distance_scale: 1, turn_scale: 1 };
  // The simulator is this robot's hardware: its speed and turn limits are the agent's own limits,
  // and it blocks a move into an obstacle whatever the server asks for.
  const sim = createSimDriver(world, pack, { gate: () => sleep(STEP_MS), renderImage: options.renderImage });
  const reported = await sim.connect();

  const server = new WebSocketServer({ host: options.host ?? "127.0.0.1", port: options.port ?? 9090 });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  let client: WebSocket | null = null;
  let current: number | null = null;
  let deadman: ReturnType<typeof setTimeout> | null = null;
  let lastPing = 0;

  const send = (msg: Record<string, unknown>): void => {
    if (client && client.readyState === client.OPEN) client.send(JSON.stringify(msg));
  };

  const telemetry = async (actionId: number, state: string, error?: string): Promise<void> => {
    const obs = await sim.observe(false);
    send({
      op: "telemetry",
      t: now(),
      sensors: obs.sensors,
      pose: obs.pose,
      action: error === undefined ? { id: actionId, state } : { id: actionId, state, error },
    });
  };

  const observation = async (withImage = false): Promise<void> => {
    const obs = await sim.observe(withImage);
    send({
      op: "observation",
      t: now(),
      sensors: obs.sensors,
      pose: obs.pose,
      entities: obs.entities,
      ...(obs.image ? { image: obs.image } : {}),
    });
  };

  /** Duty 1 and 2 both end here: motion stops first, the server is told afterwards. */
  async function halt(why: string): Promise<void> {
    const actionId = current;
    current = null; // the run loop's remaining samples are dropped
    await sim.stop();
    if (actionId !== null) await telemetry(actionId, "failed", why);
    else await observation(); // an ack for a stop with nothing running
  }

  function armDeadman(): void {
    lastPing = now();
    if (deadman) clearTimeout(deadman);
    deadman = setTimeout(() => {
      void halt("no ping for " + DEADMAN_MS + " ms");
    }, DEADMAN_MS);
  }

  async function run(actionId: number, action: string, args: Record<string, Scalar>): Promise<void> {
    current = actionId;
    try {
      await sim.start(action, scaled(action, args));
    } catch (err) {
      current = null;
      await telemetry(actionId, "failed", err instanceof Error ? err.message : String(err));
      return;
    }
    while (current === actionId) {
      const tick = await sim.tick();
      if (current !== actionId) return; // halted meanwhile; halt() sent the terminal sample
      if (tick.obs.sensors["bumper"] === true && tick.state === "running") {
        await halt("bumper");
        return;
      }
      await telemetry(actionId, tick.state, tick.error);
      if (tick.state !== "running") {
        current = null;
        return;
      }
    }
  }

  /** Duty 3: calibration lives in the agent, so the pack keeps describing the task in true units. */
  function scaled(action: string, args: Record<string, Scalar>): Record<string, Scalar> {
    const motion = pack.capabilities[action]?.motion;
    if (!motion || motion.kind === "none" || motion.kind === "goto") return args;
    const factor = motion.kind === "translate" ? scale.distance_scale : scale.turn_scale;
    const value = args[motion.by];
    if (typeof value !== "number" || factor === 1) return args;
    return { ...args, [motion.by]: value * factor };
  }

  function handle(raw: unknown): void {
    const m = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    switch (m.op) {
      case "ping":
        armDeadman();
        return;
      case "hello":
        send({ op: "hello", capabilities: reported.capabilities, sensors: reported.sensors });
        return;
      case "observe":
        void observation(m.image === true);
        return;
      case "stop":
        void halt("stopped");
        return;
      case "start": {
        const actionId = m.id;
        const action = m.action;
        const args = typeof m.args === "object" && m.args !== null ? (m.args as Record<string, Scalar>) : null;
        if (typeof actionId !== "number" || typeof action !== "string" || args === null) {
          client?.close(1008, "bad start");
          return;
        }
        if (current !== null) {
          void telemetry(actionId, "failed", "another action is running");
          return;
        }
        // Duty 1 again: the dead-man has already fired, so do not start moving on a dead link.
        if (now() - lastPing > DEADMAN_MS) {
          void telemetry(actionId, "failed", "no ping for " + DEADMAN_MS + " ms");
          return;
        }
        void run(actionId, action, args);
        return;
      }
      default:
        client?.close(1008, "unknown op");
    }
  }

  server.on("connection", (socket) => {
    if (client !== null) {
      socket.close(1013, "one server at a time"); // a robot takes orders from one place only
      return;
    }
    client = socket;
    armDeadman();
    socket.on("error", () => {});
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        socket.close(1003, "binary");
        return;
      }
      try {
        handle(JSON.parse(String(data)));
      } catch {
        socket.close(1008, "not JSON");
      }
    });
    socket.on("close", () => {
      if (client === socket) client = null;
      if (deadman) clearTimeout(deadman);
      deadman = null;
      void halt("the server is gone"); // duty 1 again: a lost link stops the wheels
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    state: sim.state,
    close: async () => {
      if (deadman) clearTimeout(deadman);
      await sim.stop();
      client?.terminate();
      client = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

if (process.argv[1]?.endsWith("mock-robot.ts")) {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf("--" + name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const port = flag("port");
  const robot = await startMockRobot({
    port: port === undefined ? 9090 : Number(port),
    host: flag("host") ?? "127.0.0.1",
    world: flag("world"),
    pack: flag("pack"),
  });
  console.log("mock robot on ws://" + (flag("host") ?? "127.0.0.1") + ":" + robot.port);
}
