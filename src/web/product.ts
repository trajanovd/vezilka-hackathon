// The landing page's product section. Its only motion besides the videos: a faint dot field behind the text that drifts slowly,
// like a fluid, and fades out before it reaches the videos. It runs only while the section is on screen.
// "Reduce motion" gets a still field and still videos.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
if (still) for (const v of document.querySelectorAll<HTMLVideoElement>(".product video")) { v.removeAttribute("autoplay"); v.pause(); }

const canvas = document.querySelector<HTMLCanvasElement>(".product canvas.dots")!;
const section = canvas.parentElement!;
const g = canvas.getContext("2d")!;
const GAP = 22;
let w = 0, h = 0, visible = true, running = false;

const size = () => {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  w = section.clientWidth;
  h = section.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
};

const paint = (t: number) => {
  g.clearRect(0, 0, w, h);
  g.fillStyle = "#a39a8c";
  // brightest behind the text, gone before the videos
  const cx = w * 0.2, cy = h * 0.5, rx = w * 0.55, ry = h * 0.85;
  for (let y = GAP / 2; y < h; y += GAP) {
    for (let x = GAP / 2; x < w; x += GAP) {
      const fade = Math.min(1, (0.8 - Math.hypot((x - cx) / rx, (y - cy) / ry)) / 0.6);
      if (fade <= 0) continue;
      // two slow crossing waves: the dots swell and sway a little, never more than a few pixels
      const wave = 0.5 + 0.5 * Math.sin(x * 0.011 + t * 0.55) * Math.cos(y * 0.015 - t * 0.4);
      g.globalAlpha = fade * (0.25 + 0.6 * wave);
      g.beginPath();
      g.arc(x + Math.sin(y * 0.02 + t * 0.5) * 2.5, y + Math.cos(x * 0.02 + t * 0.4) * 2.5, 0.9 + 0.6 * wave, 0, Math.PI * 2);
      g.fill();
    }
  }
};

const frame = (ms: number) => {
  paint(ms / 1000);
  if (visible && !still) requestAnimationFrame(frame);
  else running = false;
};
const start = () => { if (!running) { running = true; requestAnimationFrame(frame); } };

size();
new ResizeObserver(() => { size(); if (still || !visible) paint(performance.now() / 1000); }).observe(section);
new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; if (visible) start(); }).observe(section);
start();

export {}; // a module, so its names stay its own
