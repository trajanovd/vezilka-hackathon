import type { Camera } from "three";

type Dir = readonly [x: number, y: number, z: number];
/** Each face: its name, outward normal, the world direction of its right edge and of its top edge. */
const FACES: [string, Dir, Dir, Dir][] = [
  ["ГОРЕ", [0, 0, 1], [1, 0, 0], [0, 1, 0]],
  ["ПРЕД", [0, -1, 0], [1, 0, 0], [0, 0, 1]],
  ["ДЕСНО", [1, 0, 0], [0, 1, 0], [0, 0, 1]],
  ["ЗАД", [0, 1, 0], [-1, 0, 0], [0, 0, 1]],
  ["ЛЕВО", [-1, 0, 0], [0, -1, 0], [0, 0, 1]],
];
const HALF = 31;
const AXES: [string, Dir][] = [["X", [1, 0, 0]], ["Y", [0, 1, 0]], ["Z", [0, 0, 1]]];

/** The CAD view cube. go() gets the direction to look from: a face, an edge or a corner of the cube. */
export function createViewCube(go: (from: Dir) => void): { el: HTMLElement; update(camera: Camera): void } {
  const el = document.createElement("div");
  el.className = "viewcube";
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", "Погледи");
  const body = el.appendChild(document.createElement("div"));
  body.className = "viewcube-body";

  for (const [name, n, right, up] of FACES) {
    const face = body.appendChild(document.createElement("div"));
    face.className = "viewcube-face";
    face.dataset["n"] = n.join();
    // Columns: the face's CSS x (right), CSS y (down), outward, and where its centre sits.
    const c = [right, up.map((v) => -v), n, n.map((v) => v * HALF)];
    face.style.transform = `matrix3d(${c.map((v, i) => [...v, i === 3 ? 1 : 0].join()).join()}) translate(-50%, -50%)`;
    for (const v of [1, 0, -1]) {
      for (const u of [-1, 0, 1]) {
        const dir = [0, 1, 2].map((i) => n[i]! + u * right[i]! + v * up[i]!) as unknown as Dir;
        const b = face.appendChild(document.createElement("button"));
        b.type = "button";
        b.dataset["dir"] = dir.join();
        if (u === 0 && v === 0) b.textContent = name;
        else {
          b.tabIndex = -1;
          b.setAttribute("aria-hidden", "true");
        }
        // Nothing looks from below the floor: the lower rim of a side face is the face itself.
        b.onclick = () => go(dir[2] < 0 ? n : dir);
      }
    }
  }
  // A corner belongs to three faces, so hovering it lights all three pieces.
  const light = (e: Event) => {
    const dir = (e.target as HTMLElement).dataset["dir"];
    for (const b of body.querySelectorAll("button")) b.classList.toggle("lit", e.type === "pointerover" && b.dataset["dir"] === dir);
  };
  body.addEventListener("pointerover", light);
  body.addEventListener("pointerout", light);

  const axes = AXES.map(([name, d]) => {
    const line = el.appendChild(document.createElement("i"));
    line.className = `viewcube-axis axis-${name.toLowerCase()}`;
    const tag = el.appendChild(document.createElement("span"));
    tag.className = `viewcube-letter axis-${name.toLowerCase()}`;
    tag.textContent = name;
    return { line, tag, d };
  });

  let last = "";
  return {
    el,
    update(camera) {
      const m = camera.matrixWorldInverse.elements;
      // World to camera, with y turned down as CSS has it.
      const r = [m[0]!, -m[1]!, m[2]!, m[4]!, -m[5]!, m[6]!, m[8]!, -m[9]!, m[10]!].map((v) => Math.round(v * 1e4) / 1e4);
      const key = r.join();
      if (key === last) return;
      last = key;
      body.style.transform = `matrix3d(${r[0]},${r[1]},${r[2]},0,${r[3]},${r[4]},${r[5]},0,${r[6]},${r[7]},${r[8]},0,0,0,0,1)`;
      const px = (w: number[]) => [0, 1, 2].map((i) => w[0]! * r[i]! + w[1]! * r[3 + i]! + w[2]! * r[6 + i]!) as [number, number, number];
      const o = px([-HALF - 7, -HALF - 7, -HALF - 7]);
      for (const { line, tag, d } of axes) {
        const to = px(d.map((v) => -HALF - 7 + v * (2 * HALF + 12)));
        line.style.width = `${Math.hypot(to[0] - o[0], to[1] - o[1])}px`;
        line.style.zIndex = o[2] + to[2] > 0 ? "1" : "-1";
        tag.style.zIndex = to[2] > o[2] || o[2] > 0 ? "1" : "-1";
        line.style.transform = `translate(${o[0]}px, ${o[1]}px) rotate(${Math.atan2(to[1] - o[1], to[0] - o[0])}rad)`;
        tag.style.transform = `translate(-50%, -50%) translate(${o[0] + (to[0] - o[0]) * 1.13}px, ${o[1] + (to[1] - o[1]) * 1.13}px)`;
      }
      for (const f of body.querySelectorAll<HTMLElement>(".viewcube-face")) {
        const n = f.dataset["n"]!.split(",").map(Number);
        const facing = px(n)[2];
        f.style.visibility = facing > 0.02 ? "visible" : "hidden";
      }
    },
  };
}
