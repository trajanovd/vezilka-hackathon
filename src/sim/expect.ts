// The outcome checks a mission (SANDBOX.md 9) or a benchmark case (FRAMEWORK.md 11.1) asserts
// against simulator state after a run.
import type { Pose } from "../core/types.ts";
import type { SimState } from "./sim.ts";
import { wrapDeg } from "./sim.ts";

export type Final = {
  pose?: Pose & { tol_m: number; tol_deg: number };
  holding?: boolean;
  entity_in_zone?: { entity: string; zone: string };
  /** Exactly these rows were sprayed whole, and no tree of any other row. */
  rows_sprayed?: string[];
};

export function checkFinal(final: Final, state: SimState): { ok: boolean; failures: string[] } {
  const failures: string[] = [];

  if (final.pose) {
    const want = final.pose;
    const off = Math.hypot(state.pose.x - want.x, state.pose.y - want.y);
    if (!(off <= want.tol_m)) {
      failures.push(
        `pose: (${state.pose.x.toFixed(3)}, ${state.pose.y.toFixed(3)}) is ${off.toFixed(3)} m from ` +
          `(${want.x}, ${want.y}), tolerance ${want.tol_m} m`,
      );
    }
    const turn = Math.abs(wrapDeg(state.pose.heading_deg - want.heading_deg));
    if (!(turn <= want.tol_deg)) {
      failures.push(
        `pose: heading ${state.pose.heading_deg.toFixed(1)}° is ${turn.toFixed(1)}° from ${want.heading_deg}°, ` +
          `tolerance ${want.tol_deg}°`,
      );
    }
  }

  if (final.holding !== undefined) {
    const holding = state.held !== null;
    if (holding !== final.holding) {
      failures.push(`holding: expected ${final.holding}, the robot holds ${state.held ?? "nothing"}`);
    }
  }

  if (final.entity_in_zone) {
    const { entity, zone } = final.entity_in_zone;
    const e = state.entities.find((x) => x.id === entity);
    const z = state.entities.find((x) => x.id === zone);
    if (!e) failures.push(`entity_in_zone: the world has no entity "${entity}"`);
    else if (!z || z.kind !== "zone" || z.radius_m === undefined) {
      failures.push(`entity_in_zone: the world has no zone "${zone}"`);
    } else {
      const off = Math.hypot(e.x - z.x, e.y - z.y);
      if (off > z.radius_m) {
        failures.push(`entity_in_zone: "${entity}" is ${off.toFixed(3)} m from "${zone}", radius ${z.radius_m} m`);
      }
    }
  }

  if (final.rows_sprayed) {
    for (const [row, wet] of Object.entries(state.field?.wet ?? {})) {
      const n = wet.filter(Boolean).length, want = final.rows_sprayed.includes(row);
      if (want ? n < wet.length : n > 0) failures.push(`rows_sprayed: ${row} has ${n} of ${wet.length} trees sprayed, expected ${want ? "all" : "none"}`);
    }
  }

  return { ok: failures.length === 0, failures };
}
