// One icon set for the workbench: 16 px grid, 1.5 stroke, round joins. An SVG sprite would save nothing at this size.
const PATHS = {
  chevron: "M6 4l4 4-4 4",
  down: "M4 6l4 4 4-4",
  world: "M2.5 3h11v10h-11zM2.5 8h4M9.5 8h4M8 3v2.5",
  mission: "M4 14V2.5M4 3h8l-2 2.75L12 8.5H4",
  select: "M3.5 2.5l9 4.2-3.9 1.4-1.6 4z",
  move: "M8 2v12M2 8h12M6.3 3.7 8 2l1.7 1.7M6.3 12.3 8 14l1.7-1.7M3.7 6.3 2 8l1.7 1.7M12.3 6.3 14 8l-1.7 1.7",
  top: "M3 3h10v10H3zM3 8h10M8 3v10",
  iso: "M8 2l5.2 3v6L8 14l-5.2-3V5zM8 8l5.2-3M8 8v6M8 8 2.8 5",
  follow: "M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M6 6h4v4H6z",
  camera: "M2 5h8.5v6H2zM10.5 7.2 14 5.4v5.2l-3.5-1.8",
  sketch: "M2.5 4v5M13.5 4v5M2.5 6.5h11M4.7 5 2.5 6.5 4.7 8M11.3 5l2.2 1.5L11.3 8M4 12.5h8",
  shield: "M8 2l5 1.8v3.7c0 3.1-2 5.2-5 6.5-3-1.3-5-3.4-5-6.5V3.8z",
  reset: "M3.2 6.2A5.2 5.2 0 1 1 2.8 8.6M3 2.8v3.5h3.5",
  play: "M5 3l8 5-8 5z",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  step: "M4 3.5l6 4.5-6 4.5zM12.2 3.5v9",
  stop: "M5.4 2h5.2L14 5.4v5.2L10.6 14H5.4L2 10.6V5.4zM6 6h4v4H6z",
  drive: "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM2.7 7.3 6.5 8M13.3 7.3 9.5 8M8 9.5v4",
  robot: "M3 6.5h10v5H3zM5 11.5v1.7M11 11.5v1.7M8 6.5V4.2h3.2M6 9h.01M10 9h.01",
  action: "M2.5 4h2l1 1.2h2L8.5 4h5v7h-5l-1 1.2h-2L4.5 11h-2z",
  sensor: "M3 8h.01M6 5.2a4 4 0 0 1 0 5.6M8.5 3.2a7 7 0 0 1 0 9.6",
  autonomy: "M12.5 5.5A5 5 0 0 0 3.3 6.4M3.5 10.5a5 5 0 0 0 9.2-.9M12.8 2.8v2.9H9.9M3.2 13.2v-2.9h2.9",
  box: "M2.5 4.5h11v7h-11zM2.5 7.5h11",
  cube: "M8 2.8l4.5 2.6v5.2L8 13.2l-4.5-2.6V5.4zM8 8l4.5-2.6M8 8v5.2M8 8 3.5 5.4",
  zone: "M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3zM8 7.990h.01",
  wall: "M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6 3.5v3M10 6.5v3M6 9.5v3",
  eye: "M1.8 8S4 4 8 4s6.2 4 6.2 4-2.2 4-6.2 4-6.2-4-6.2-4zM8 6.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z",
  eyeOff: "M2 8s.9-1.6 2.6-2.8M6.7 4.1C7.1 4 7.5 4 8 4c4 0 6.2 4 6.2 4s-.7 1.2-2 2.3M9.5 11.8c-.5.1-1 .2-1.5.2-4 0-6.2-4-6.2-4M2.8 2.8l10.4 10.4",
  lock: "M4 7.2h8v6H4zM5.7 7.2V5.3a2.3 2.3 0 0 1 4.6 0v1.9",
  tools: "M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6M10 3v3M6 10v3",
  download: "M8 2.5v7.3M5 7l3 3 3-3M3 13.2h10",
  check: "M3.5 8.5l3 3 6-7",
  cross: "M4 4l8 8M12 4l-8 8",
  up: "M8 13V3.5M4 7.2l4-4 4 4",
  back: "M8 3v9.5M4 8.8l4 4 4-4",
  left: "M12.5 12.5V9A3.5 3.5 0 0 0 9 5.5H3.5M6.2 2.8 3.5 5.5l2.7 2.7",
  right: "M3.5 12.5V9A3.5 3.5 0 0 1 7 5.5h5.5M9.8 2.8l2.7 2.7-2.7 2.7",
} as const;
export type IconName = keyof typeof PATHS;

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
