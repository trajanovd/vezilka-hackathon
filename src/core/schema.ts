// The schema the model is constrained with: the generic plan schema narrowed to one pack.
import planSchema from "../../schemas/plan.schema.json" with { type: "json" };
import { APPROACH, canPlace } from "./memory.ts";
import type { Mode, Pack, ParamSpec } from "./types.ts";

type Json = Record<string, unknown>;

function argSchema(spec: ParamSpec, cap?: number): Json {
  if (cap !== undefined && (spec.type === "number" || spec.type === "integer")) {
    return { type: spec.type, minimum: spec.min, maximum: Math.min(spec.max, cap) };
  }
  return plainArgSchema(spec);
}

function plainArgSchema(spec: ParamSpec): Json {
  switch (spec.type) {
    case "number":
      return { type: "number", minimum: spec.min, maximum: spec.max };
    case "integer":
      return { type: "integer", minimum: spec.min, maximum: spec.max };
    case "enum":
      return { type: "string", enum: spec.values };
    case "boolean":
      return { type: "boolean" };
    case "string":
      return { type: "string", maxLength: spec.max_length };
    case "entity":
      return { type: "string", minLength: 1 }; // the ids are only known from the observation; V08 checks them
  }
}

/**
 * One "do" variant per capability, sensors as an enum, no "done" in command mode, and in vla
 * a flat list of do steps only: no branches, no loops, no forbidden action.
 */
export function specialiseSchema(pack: Pack, mode: Mode): object {
  const schema = structuredClone(planSchema) as Json;
  delete schema.$id; // two schemas with one $id cannot share an Ajv instance
  const defs = schema.$defs as Record<string, Json>;
  const vla = mode === "vla" ? pack.autonomy.vla : null;
  const forbidden = new Set(vla?.forbid ?? []);

  defs.do = {
    anyOf: Object.entries(pack.capabilities)
      .filter(([action]) => !forbidden.has(action))
      .map(([action, cap]) => {
      const params = Object.entries(cap.params);
      const distanceCap = vla?.max_plan_distance_m;
      const args: Json = {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(
          params.map(([name, spec]) => [name, argSchema(spec, cap.motion.kind === "translate" && cap.motion.by === name ? distanceCap : undefined)]),
        ),
      };
      if (params.length > 0) args.required = params.map(([name]) => name);
      return {
        type: "object",
        additionalProperties: false,
        required: ["op", "action", "args"],
        properties: { op: { const: "do" }, action: { const: action }, args },
      };
    }),
  };

  if (vla) {
    const plan = defs.plan as Json;
    // In this order: the model commits to where the target is before it chooses an action.
    const place = canPlace(pack);
    const { v, kind, say } = plan.properties as Json;
    const required = ["v", "kind", "see", ...(place ? ["also"] : []), "say", "steps"];
    const variants = (defs.do as { anyOf: Json[] }).anyOf;
    const kindOf = (d: Json): string => {
      const motion = pack.capabilities[((d.properties as Json).action as { const: string }).const]!.motion;
      return motion.kind === "translate" ? motion.direction : motion.kind;
    };
    const turns = variants.filter((d) => kindOf(d) === "rotate");
    const rest = variants.filter((d) => kindOf(d) !== "rotate");
    const one = (items: Json[]): Json => ({ type: "array", minItems: 1, maxItems: 1, items: { anyOf: items } });
    // Left free, the model fills every step: two drives overshoot and two search turns skip half the room.
    const seen: Json[] = [one(variants)];
    if (vla.max_plan_actions >= 2 && turns.length > 0 && rest.length > 0) {
      seen.push({ type: "array", minItems: 2, maxItems: 2, prefixItems: [{ anyOf: turns }, { anyOf: rest }], items: false });
    }
    const approach: Json = {
      type: "object", additionalProperties: false, required: ["op", "action", "args"],
      properties: {
        op: { const: "do" }, action: { const: APPROACH },
        args: { type: "object", additionalProperties: false, required: ["what", "stop_m"], properties: { what: { type: "string", minLength: 1, maxLength: 60 }, stop_m: { type: "number", minimum: 0, maximum: 2 } } },
      },
    };
    const arrive = variants.filter((d) => pack.capabilities[((d.properties as Json).action as { const: string }).const]!.effects);
    if (place) seen.push(one([approach]), { type: "array", minItems: 2, maxItems: 2, prefixItems: [approach, { anyOf: arrive }], items: false });
    const [unseenSpec, spot] = (defs.see as { anyOf: Json[] }).anyOf as [Json, Json];
    const seenSpec = place ? { ...spot, required: ["what", "x", "y"] } : spot;
    const also = place ? { also: { type: "array", maxItems: 6, items: seenSpec } } : {};
    const common = { type: "object", additionalProperties: false, required };
    defs.plan = {
      anyOf: [
        { ...common, properties: { v, kind, see: seenSpec, ...also, say, steps: { anyOf: seen } } },
        // Nothing in sight: look around, work the gripper or go to a remembered place, but without a memory never drive forward blind.
        { ...common, properties: { v, kind, see: unseenSpec, ...also, say, steps: { anyOf: [one(variants.filter((d) => place || kindOf(d) !== "forward")), ...seen.slice(1)] } } },
      ],
    };
    delete defs.see;
    delete defs.do;
    delete defs.steps;
    delete schema.$schema; // prefixItems is newer than the draft the base schema names
    delete defs.step;
    delete defs.if;
    delete defs.repeat;
    delete defs.cond;
    return schema;
  }

  delete ((defs.plan as Json).properties as Json).see;
  delete ((defs.plan as Json).properties as Json).also;
  delete defs.see;
  const cond = defs.cond as Json;
  cond.properties = {
    ...(cond.properties as Json),
    sensor: { type: "string", enum: Object.keys(pack.sensors) },
  };

  if (mode === "command") {
    schema.anyOf = (schema.anyOf as Json[]).filter((ref) => ref.$ref !== "#/$defs/done");
    delete defs.done;
  }
  return schema;
}
