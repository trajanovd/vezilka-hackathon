// Decides when the simulator may take its next 50 ms step. Speed changes how many steps run in a
// second, never their size, so a run at 4x ends exactly where a run at 1x does.
const STEP_MS = 50;

export function createPacer(now = () => performance.now(), frame: (fn: () => void) => void = (fn) => void requestAnimationFrame(fn)) {
  let waiter: (() => void) | null = null;
  let budget = 0, rate = 1, paused = false, hold = 0, last = 0, ticking = false;

  const release = () => {
    if (!waiter || budget < STEP_MS) return;
    budget -= STEP_MS;
    const go = waiter;
    waiter = null;
    go();
  };
  const tick = () => {
    const t = now(), dt = Math.min(t - last, 250); // a tab that was in the background does not jump ahead
    last = t;
    if (!paused && t >= hold) budget = Math.min(budget + dt * rate, STEP_MS + dt * rate);
    release();
    if (waiter) frame(tick);
    else ticking = false;
  };
  return {
    gate: () => new Promise<void>((resolve) => {
      waiter = resolve;
      // Steps owed from this same frame run now; otherwise 4x would need a 80 Hz display.
      if (!paused && now() >= hold && budget >= STEP_MS) return release();
      if (!ticking) { ticking = true; if (now() - last > 250) last = now(); frame(tick); }
    }),
    pause: (p: boolean) => { paused = p; },
    speed: (s: number) => { rate = s; },
    holdUntil: (t: number) => { hold = t; },
    /** One step while paused. */
    step: () => { if (paused) { budget = STEP_MS; release(); } },
  };
}
