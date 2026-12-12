// The landing page: the opening of the hero, one reveal, and the sandbox opened full screen in a frame.
// It imports nothing from the sandbox; the full-screen view is the sandbox itself, untouched, in an iframe.
import "./home.css";

const root = document.documentElement;
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
/** In development Vite still serves the sandbox at /; the build moves it to /sandbox/ (vite.config.ts). */
const SANDBOX = import.meta.env.DEV ? "/" : "/sandbox/";
document.querySelector<HTMLAnchorElement>("[data-newtab]")!.href = SANDBOX;

// ---------------------------------------------------------------- the opening
// On load the three frames come up and „Претставуваме“ rises in the middle. Then the first part of the
// scroll, while the hero is pinned, slides the side frames out and opens the middle one to the full
// screen; the title comes in at the end. The value follows the scroll with a little lag, so it glides.
const hero = document.querySelector<HTMLElement>(".hero")!;
const video = hero.querySelector("video")!;
if (reduce) {
  video.pause();
  hero.classList.add("loaded", "said", "opening", "titled");
} else {
  if (!location.hash) scrollTo(0, 0);
  requestAnimationFrame(() => hero.classList.add("loaded"));
  setTimeout(() => hero.classList.add("said"), 700);
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
let shown = 0;
function tick(): void {
  const range = Math.max(1, hero.offsetHeight - innerHeight);
  // the opening uses the first 75 % of the pinned scroll; the rest holds the open title before the page moves on
  const target = reduce ? 1 : smooth(clamp01((scrollY - hero.offsetTop) / (range * 0.75)));
  shown += (target - shown) * 0.14;
  if (Math.abs(target - shown) < 0.0005) shown = target;
  hero.style.setProperty("--e", shown.toFixed(4));
  hero.classList.toggle("opening", shown > 0.04);
  hero.classList.toggle("titled", shown > 0.82);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------------------------------------------------------------- the paragraph comes in once
const reveal = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add("seen"); reveal.unobserve(e.target); }
}, { rootMargin: "0px 0px -12% 0px" });
for (const el of document.querySelectorAll<HTMLElement>(".lead, .fine, .try h2, .stage")) {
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
