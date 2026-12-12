import { expect, test } from "vitest";
import { createPacer } from "./pacer.ts";

/** Runs the pacer against a fake 60 Hz display and counts the steps it releases. */
async function steps(ms: number, set: (p: ReturnType<typeof createPacer>) => void) {
  let t = 1000, n = 0;
  let queue: (() => void)[] = [];
  const pacer = createPacer(() => t, (fn) => queue.push(fn));
  set(pacer);
  void (async () => { for (;;) { await pacer.gate(); n++; } })();
  for (const end = t + ms; t < end; t += 1000 / 60) {
    const now = queue;
    queue = [];
    now.forEach((fn) => fn());
    for (let i = 0; i < 20; i++) await null; // let the simulator take the steps it was given
  }
  return { n, pacer };
}

test("one second at 1x is twenty steps, at 4x eighty", async () => {
  expect((await steps(1000, () => {})).n).toBeGreaterThanOrEqual(18);
  expect((await steps(1000, () => {})).n).toBeLessThanOrEqual(21);
  const fast = (await steps(1000, (p) => p.speed(4))).n;
  expect(fast).toBeGreaterThanOrEqual(76);
  expect(fast).toBeLessThanOrEqual(82);
});
test("paused releases nothing", async () => {
  expect((await steps(1000, (p) => p.pause(true))).n).toBe(0);
});
