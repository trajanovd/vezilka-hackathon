import type { Plan, Step } from "../core/types.ts";

/** Every step of a plan in reading order, with the path the framework uses for it. */
export function walk(steps: readonly Step[], base = "steps"): { path: string; step: Step }[] {
  return steps.flatMap((step, i) => {
    const path = `${base}/${i}`;
    const inner = step.op === "if" ? [...walk(step.then, path + "/then"), ...walk(step.else, path + "/else")]
      : step.op === "repeat" ? walk(step.body, path + "/body") : [];
    return [{ path, step }, ...inner];
  });
}

/** When each step lands. Longer plans drop faster, so the whole landing stays under two seconds. */
export function schedule(doc: Plan): { steps: { path: string; at_ms: number }[]; duration_ms: number } {
  const all = walk(doc.steps);
  const gap = Math.min(260, 1500 / Math.max(1, all.length));
  return { steps: all.map(({ path }, i) => ({ path, at_ms: 180 + i * gap })), duration_ms: 180 + all.length * gap + 120 };
}
