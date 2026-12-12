// npm run prompt:show -- <pack-id> [goal|vla]   prints the system prompt and one user message.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePack } from "../src/core/pack.ts";
import { buildMessages } from "../src/core/prompt.ts";
import type { Mode, Observation, PlanInput, Scalar } from "../src/core/types.ts";

const id = process.argv[2] ?? "";
const argMode = process.argv[3];
const mode: Mode = argMode === "goal" || argMode === "vla" ? argMode : "command";
if (!/^[a-z0-9-]+$/.test(id)) {
  console.error("usage: npm run prompt:show -- <pack-id> [goal|vla]");
  process.exit(1);
}

const root = fileURLToPath(new URL("../", import.meta.url));
const pack = parsePack(readFileSync(join(root, "packs", `${id}.yaml`), "utf8"));

/** A plausible reading for every declared sensor, so the sample looks like a real cycle. */
const sensors: Record<string, Scalar | null> = {};
for (const [name, spec] of Object.entries(pack.sensors)) {
  sensors[name] = spec.type === "number" ? Math.round(((spec.min + spec.max) / 3) * 100) / 100 : spec.type === "enum" ? (spec.values[0] ?? null) : false;
}
const observation: Omit<Observation, "image"> = {
  t: 0,
  sensors,
  pose: pack.pose ? { x: 0.5, y: 0.5, heading_deg: 0 } : null,
  entities: [
    { id: "red_cube", kind: "object", name_mk: "црвена коцка", x: 3, y: 0.6, distance_m: 2.5, bearing_deg: 2 },
    { id: "green_zone", kind: "zone", name_mk: "зелена зона", x: 0.7, y: 2.3, distance_m: 1.8, bearing_deg: 71 },
  ],
};

const input: PlanInput = {
  session: "sample",
  pack_id: pack.id,
  mode,
  text:
    mode === "goal"
      ? "Однеси ја црвената коцка во зелената зона."
      : mode === "vla"
        ? "Најди ја црвената коцка и застани пред неа."
        : (pack.examples[0]?.text ?? "Оди напред еден метар."),
  observation,
  ...(mode === "vla"
    ? { image: { mime: "image/jpeg" as const, data_b64: "PGZyYW1lPg==", width: pack.camera?.width ?? 384, height: pack.camera?.height ?? 288 } }
    : {}),
  ...(mode === "command"
    ? {}
    : {
        left: {
          cycles: pack.autonomy[mode].max_cycles - 2,
          actions: pack.autonomy[mode].max_actions - 4,
          distance_m: pack.autonomy[mode].max_distance_m - 3.8,
          time_s: pack.autonomy[mode].max_time_s - 39,
          model_calls: pack.autonomy[mode].max_model_calls - 2,
        },
        history:
          mode === "vla"
            ? ["cycle 1: turn(+30) ok; drive(0.3) ok"]
            : ["cycle 1: go_to(red_cube) ok; grip ok", "cycle 2: go_to(green_zone) stopped by obstacle after 0.9 m"],
      }),
};

const messages = buildMessages(pack, input);
for (const m of messages) {
  const text = typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n");
  console.log(`=== ${m.role.toUpperCase()} (${mode}, ${text.length} characters) ===\n${text}\n`);
}
