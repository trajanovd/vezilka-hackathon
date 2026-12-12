// The landing page: the hero's intro and scroll, the section ticks, the field marquee and the live sandbox window.
// It imports nothing from the sandbox; the window is the sandbox itself, in an iframe, untouched.
import "./home.css";

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
/** In development Vite still serves the sandbox at /; the build moves it to /sandbox/ (vite.config.ts). */
const SANDBOX = import.meta.env.DEV ? "/" : "/sandbox/";
for (const a of document.querySelectorAll<HTMLAnchorElement>("a[data-sandbox]")) a.href = SANDBOX;

// ---------------------------------------------------------------- hero
const hero = document.querySelector<HTMLElement>(".hero")!;
const mid = hero.querySelector<HTMLElement>(".panel-mid")!;

/** A ragged left and right edge, like torn paper. The seed keeps it the same on every visit. */
function torn(seed: number, amp: number): string {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const n = 60, left: string[] = [], right: string[] = [];
  for (let i = 0; i <= n; i++) {
    const y = ((i / n) * 100).toFixed(2);
    left.push(`${(rnd() * amp).toFixed(1)}px ${y}%`);
    right.push(`calc(100% - ${(rnd() * amp).toFixed(1)}px) ${y}%`);
  }
  return `polygon(${[...left, ...right.reverse()].join(",")})`;
}
const paper = document.createElement("div");
paper.className = "paper";
paper.setAttribute("aria-hidden", "true");
paper.style.clipPath = torn(7, 9);
mid.style.clipPath = torn(11, 6);
mid.before(paper);

if (!reduce) {
  document.body.classList.add("intro");
  setTimeout(() => document.body.classList.remove("intro"), 1500);
}

let queued = false;
function onScroll(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const range = Math.max(1, hero.offsetHeight - innerHeight);
    const p = reduce ? 0 : Math.min(1, Math.max(0, scrollY / range));
    hero.style.setProperty("--p", p.toFixed(4));
    document.body.classList.toggle("past-hero", scrollY > hero.offsetHeight - 70);
    if (scrollY > 40) document.body.classList.remove("intro");
  });
}
addEventListener("scroll", onScroll, { passive: true });
addEventListener("resize", onScroll);
onScroll();

// ---------------------------------------------------------------- section ticks
const ticks = [...document.querySelectorAll<HTMLAnchorElement>(".ticks a")];
const sections = ticks.map((a) => document.querySelector<HTMLElement>(a.hash)!);
const tickObserver = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const i = sections.indexOf(e.target as HTMLElement);
      ticks.forEach((t, j) => t.classList.toggle("on", j === i));
    }
  },
  { rootMargin: "-45% 0px -50% 0px" },
);
sections.forEach((s) => tickObserver.observe(s));

// ---------------------------------------------------------------- the marquee loops over a second copy of its cards
for (const list of document.querySelectorAll<HTMLElement>("[data-marquee] ul")) {
  for (const li of [...list.children]) {
    const copy = li.cloneNode(true) as HTMLElement;
    copy.setAttribute("aria-hidden", "true");
    list.append(copy);
  }
}

// ---------------------------------------------------------------- the sandbox window
const demo = document.querySelector<HTMLElement>("[data-demo]")!;
const frame = demo.querySelector("iframe")!;
const again = document.querySelector<HTMLButtonElement>(".again")!;
const FRAME_W = 1440;
const fit = () => demo.style.setProperty("--s", String(demo.clientWidth / FRAME_W));
new ResizeObserver(fit).observe(demo);
fit();

/**
 * The recorded command lands as a plan and then waits for „Изврши“, as it does for any visitor.
 * Nobody can click inside the window, so the page presses that button once the plan is on screen.
 */
function pressRun(): void {
  const started = performance.now();
  const look = () => {
    let doc: Document | null = null;
    try { doc = frame.contentDocument; } catch { return; }
    const run = doc && [...doc.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Изврши"));
    if (run) {
      setTimeout(() => { run.click(); again.hidden = false; }, 1400);
      return;
    }
    if (performance.now() - started < 45000) setTimeout(look, 400);
  };
  look();
}
function start(): void {
  again.hidden = true;
  frame.addEventListener("load", pressRun, { once: true });
  frame.src = `${SANDBOX}?play=${encodeURIComponent(demo.dataset.play ?? "")}`;
}
const near = new IntersectionObserver((entries) => {
  if (!entries.some((e) => e.isIntersecting)) return;
  near.disconnect();
  start();
}, { rootMargin: "400px 0px" });
near.observe(demo);
again.addEventListener("click", start);
