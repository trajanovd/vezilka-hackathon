import type { Cond, Observation } from "./types.ts";

/**
 * Reads one sensor and compares it. null means "cannot tell": the sensor is missing, has no
 * reading, or the comparison does not fit the value. Callers must not treat null as false.
 */
export function evalCond(cond: Cond, sensors: Observation["sensors"]): boolean | null {
  if (!Object.hasOwn(sensors, cond.sensor)) return null;
  const v = sensors[cond.sensor];
  if (v === null || v === undefined) return null;
  if (typeof v !== typeof cond.value) return null; // a reading of another type says nothing
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  if (cond.cmp === "==") return v === cond.value;
  if (cond.cmp === "!=") return v !== cond.value;
  if (typeof v !== "number" || typeof cond.value !== "number") return null;
  if (!Number.isFinite(cond.value)) return null;
  switch (cond.cmp) {
    case "<":
      return v < cond.value;
    case "<=":
      return v <= cond.value;
    case ">":
      return v > cond.value;
    case ">=":
      return v >= cond.value;
  }
}
