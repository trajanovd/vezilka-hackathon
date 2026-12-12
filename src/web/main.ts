import "./tokens.css";
import { Object3D } from "three";
import { createApp } from "./app.ts";
import { createFloor } from "./floor.ts";
import { createRobot } from "./robot.ts";
import { mountMind } from "./mind.ts";
import { mountShell } from "./shell.ts";
import { mountTalk } from "./talk.ts";
import { createViewport } from "./viewport.ts";

Object3D.DEFAULT_UP.set(0, 0, 1);
const q = new URLSearchParams(location.search);
const el = (id: string) => document.getElementById(id)!;
// ?embed leaves only the room and the robot, for the landing page.
document.body.classList.toggle("embed", q.has("embed"));

try {
  const app = await createApp((deps) => createViewport(el("viewport"), deps, { robot: createRobot, floor: createFloor }), {
    world: q.get("world") ?? "classroom",
    mission: q.has("world") ? null : (q.get("mission") ?? "order"),
  });
  if (!q.has("embed")) {
    const side = el("side");
    let paper = "";
    const dress = () => {
      if (paper) side.classList.remove(paper);
      if ((paper = app.viewport.paper)) side.classList.add(paper);
    };
    dress();
    app.onUi("scene", dress);
    mountShell(app);
    mountTalk(el("side"), app);
    mountMind(el("mind"), app);
    // One steady camera behind the robot. A new scene starts in the room view, so it is set again.
    const follow = () => requestAnimationFrame(() => app.do.setView("follow"));
    follow();
    app.onUi("scene", follow);
    // The loop is the point, and it looks: every goal runs as VLA (camera + sensors only), never a one-shot command.
    const loop = app.pack.autonomy.vla.enabled ? "vla" : "goal";
    app.watch((ui) => { if (ui.mode !== loop && !["planning", "running", "preview", "asking"].includes(ui.phase)) app.do.setMode(loop); });
  }
  const play = q.get("play");
  if (play) app.do.useRecorded(play);
  if (import.meta.env.DEV) Object.assign(window, { app });
} catch (err) {
  console.error(err);
  el("viewport").textContent = "Сцената не се вчита. Освежи ја страницата.";
}
