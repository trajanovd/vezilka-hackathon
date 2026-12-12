// The landing page: the opening of the hero, one reveal, and the sandbox opened full screen in a frame.
// It imports nothing from the sandbox; the full-screen view is the sandbox itself, untouched, in an iframe.
import "./home.css";

const root = document.documentElement;
// The opening is tied to the top of the page, so a reload starts there instead of where the visitor left off.
history.scrollRestoration = "manual";
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
/** In development Vite still serves the sandbox at /; the build moves it to /sandbox/ (vite.config.ts). */
const SANDBOX = import.meta.env.DEV ? "/" : "/sandbox/";
document.querySelector<HTMLAnchorElement>("[data-newtab]")!.href = SANDBOX;

// ---------------------------------------------------------------- the opening
// On load (time): the frames fade in, „Претставуваме“ rises from behind the line. After that everything
// follows the scroll through one value l (0 at the top, END when the stage is fully open), smoothed a little.
// Left alone for 2.4 s, the page glides to the open stage by itself; any input stops the glide. Once open
// and still, the pinned section shortens and the scroll moves back by the same amount, so nothing jumps
// and the opening does not play again.
const hero = document.querySelector<HTMLElement>(".hero")!;
const video = hero.querySelector("video")!;
const introG = hero.querySelector<SVGGElement>(".intro-g")!;
const introPath = hero.querySelector<SVGTextPathElement>(".intro-t textPath")!;
const titleG = hero.querySelector<SVGGElement>(".title-g")!;
const stopA = hero.querySelector<SVGStopElement>("[data-a]")!;
const stopB = hero.querySelector<SVGStopElement>("[data-b]")!;
const punch = hero.querySelector<HTMLElement>(".under")!;
const cue = hero.querySelector<HTMLButtonElement>(".cue")!;

const END = 0.64;
const unit = () => 1.095 * innerHeight; // scroll px per unit of l
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const span = (l: number, a: number, b: number) => clamp01((l - a) / (b - a));
const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const outQuint = (t: number) => 1 - (1 - t) ** 5;
const out = (t: number) => 1 - (1 - t) ** 3;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

let collapsed = false;
let l = 0;
function draw(at: number): void {
  const s = inOut(span(at, 0.06, 0.48));
  hero.style.setProperty("--l1", lerp(27, 6, s).toFixed(3));
  hero.style.setProperty("--l2", lerp(69, 91.5, s).toFixed(3));
  hero.style.setProperty("--tilt", s.toFixed(3));
  hero.style.setProperty("--cue", (1 - span(at, 0.02, 0.08)).toFixed(3));
  // the first word fades and moves on along its arc
  const k = inOut(span(at, 0.06, 0.18));
  introG.style.opacity = (1 - k).toFixed(3);
  introPath.setAttribute("startOffset", (50 + k * 4).toFixed(2) + "%");
  // the title rises out of the line and is uncovered from left to right
  const m = outQuint(span(at, 0.24, 0.58));
  titleG.style.transform = `translateY(${((1 - m) * 150).toFixed(1)}px)`;
  const p = lerp(-0.25, 1.05, m);
  stopA.setAttribute("offset", clamp01(p).toFixed(3));
  stopB.setAttribute("offset", clamp01(p + 0.22).toFixed(3));
  punch.style.opacity = out(span(at, 0.4, 0.62)).toFixed(3);
}

if (reduce) {
  video.pause();
  hero.classList.add("entered", "collapsed");
  collapsed = true;
  l = END;
  draw(END);
} else {
  if (!location.hash) scrollTo(0, 0);
  draw(0);
  requestAnimationFrame(() => requestAnimationFrame(() => hero.classList.add("entered")));
}

// ---------------------------------------------------------------- the glide
let glide: { from: number; to: number; start: number } | null = null;
let idleTimer = 0;
const ease = (t: number) => { // CSS "ease", cubic-bezier(.25,.1,.25,1), solved for x
  let lo = 0, hi = 1, u = t;
  for (let i = 0; i < 20; i++) { u = (lo + hi) / 2; const x = 3 * (1 - u) ** 2 * u * 0.25 + 3 * (1 - u) * u * u * 0.25 + u ** 3; if (x < t) lo = u; else hi = u; }
  return 3 * (1 - u) ** 2 * u * 0.1 + 3 * (1 - u) * u * u + u ** 3;
};
function startGlide(): void {
  if (collapsed) return;
  const to = END * unit();
  if (scrollY >= to - 2) return;
  glide = { from: scrollY, to, start: performance.now() };
}
function stopGlide(): void { glide = null; clearTimeout(idleTimer); }
if (!reduce && !location.hash) idleTimer = window.setTimeout(startGlide, 3000);
for (const type of ["wheel", "touchstart", "keydown", "pointerdown"] as const) addEventListener(type, stopGlide, { passive: true });
cue.addEventListener("click", (e) => { e.stopPropagation(); startGlide(); });
cue.addEventListener("pointerdown", (e) => e.stopPropagation());

// ---------------------------------------------------------------- one loop: glide, follow, hand over
// The page cannot be scrolled past the open stage until the opening has played (a hard flick of the wheel
// would otherwise skip it), and the opening never plays faster than about 1.3 s.
function collapse(): void {
  if (collapsed) return;
  collapsed = true;
  glide = null;
  clearTimeout(idleTimer);
  const before = hero.offsetHeight;
  hero.classList.add("collapsed");
  scrollTo(0, Math.max(0, scrollY - (before - hero.offsetHeight)));
}
if (!reduce && location.hash) { l = END; collapse(); }

let last = performance.now();
let stillSince = performance.now();
let lastY = scrollY;
function tick(now: number): void {
  const dt = Math.min(64, now - last);
  last = now;
  const end = END * unit();
  if (glide) {
    const t = clamp01((now - glide.start) / 3200);
    scrollTo(0, lerp(glide.from, glide.to, ease(t)));
    if (t >= 1) glide = null;
  } else if (!collapsed && scrollY > end + 1) {
    scrollTo(0, end);
  }
  if (scrollY !== lastY) { lastY = scrollY; stillSince = now; }
  const target = collapsed ? END : Math.min(END, scrollY / unit());
  const eased = l + (target - l) * (1 - Math.exp(-dt / 70));
  l = collapsed ? eased : Math.min(eased, l + (dt / 1000) * 0.5);
  if (Math.abs(target - l) < 0.0004) l = target;
  draw(l);
  // open and still for 220 ms: shorten the pinned part and move the scroll back by the same amount
  if (!collapsed && l >= END - 0.004 && scrollY >= end - 2 && now - stillSince > 220) collapse();
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------------------------------------------------------------- the cycle: one station works at a time, as in the sandbox's card
const cycle = document.querySelector<HTMLElement>("[data-cycle]");
if (cycle && !reduce) {
  const stations = [...cycle.querySelectorAll<HTMLElement>(".station")];
  let at = -1;
  let beat = 0;
  const step = (): void => {
    at = (at + 1) % (stations.length + 1); // after the last station, one beat on "повторува до целта"
    stations.forEach((s, i) => { s.classList.toggle("on", i === at); s.classList.toggle("done", i < at); });
    cycle.classList.toggle("again", at === stations.length);
  };
  new IntersectionObserver(([entry]) => {
    clearInterval(beat);
    if (entry!.isIntersecting) { step(); beat = window.setInterval(step, 1500); }
  }, { threshold: 0.35 }).observe(cycle);
}

// ---------------------------------------------------------------- the paragraph comes in once
const reveal = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add("seen"); reveal.unobserve(e.target); }
}, { rootMargin: "0px 0px -12% 0px" });
for (const el of document.querySelectorAll<HTMLElement>("[data-reveal]")) {
  el.classList.add("reveal");
  reveal.observe(el);
}

// ---------------------------------------------------------------- the sandbox, full screen
const stage = document.querySelector<HTMLButtonElement>("[data-open]")!;
const app = document.querySelector<HTMLElement>(".app")!;
const frame = app.querySelector("iframe")!;

/** The app grows out of the picture it replaces, so the visitor sees where it came from. */
function grow(from: DOMRect, back = false): Promise<void> {
  if (reduce) return Promise.resolve();
  const sx = from.width / innerWidth, sy = from.height / innerHeight;
  const small = `translate(${from.left}px, ${from.top}px) scale(${sx}, ${sy})`;
  const frames = back ? [{ transform: "none", borderRadius: "0" }, { transform: small, borderRadius: "14px" }] : [{ transform: small, borderRadius: "14px" }, { transform: "none", borderRadius: "0" }];
  return app.animate(frames, { duration: 650, easing: "cubic-bezier(0.7, 0, 0.2, 1)" }).finished.then(() => {});
}
async function openApp(): Promise<void> {
  const from = stage.getBoundingClientRect();
  app.hidden = false;
  root.classList.add("locked");
  if (!frame.src) frame.src = SANDBOX;
  await app.requestFullscreen?.().catch(() => {});
  await grow(from);
  frame.focus();
}
async function closeApp(): Promise<void> {
  if (app.hidden) return;
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  stage.scrollIntoView({ block: "center" });
  await grow(stage.getBoundingClientRect(), true);
  app.hidden = true;
  root.classList.remove("locked");
  stage.focus({ preventScroll: true });
}
stage.addEventListener("click", () => void openApp());
app.querySelector("[data-close]")!.addEventListener("click", () => void closeApp());
// Leaving full screen with Esc closes the app as well.
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && !app.hidden) void closeApp(); });
addEventListener("keydown", (e) => { if (e.key === "Escape" && !app.hidden && !document.fullscreenElement) void closeApp(); });
