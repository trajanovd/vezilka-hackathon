import "./tokens.css";
import "./farm.css";
import { Object3D } from "three";
import { createApp } from "./app.ts";
import { createFloor } from "./floor.ts";
import { createRobot } from "./robot.ts";
import { createSprayer } from "./sprayer.ts";
import { mountMind } from "./mind.ts";
import { mountShell } from "./shell.ts";
import { mountSwitch } from "./switch.ts";
import { mountTalk } from "./talk.ts";
import { createViewport } from "./viewport.ts";

Object3D.DEFAULT_UP.set(0, 0, 1);
const q = new URLSearchParams(location.search);
const el = (id: string) => document.getElementById(id)!;
// ?embed leaves only the room and the robot, for the landing page.
document.body.classList.toggle("embed", q.has("embed"));

try {
  const app = await createApp((deps) => createViewport(el("viewport"), deps, { robot: (pack, invalidate) => (pack.sim?.body.gripper ? createRobot : createSprayer)(pack, invalidate), floor: createFloor }), {
    world: q.get("world") ?? "classroom",
    mission: q.has("world") ? null : (q.get("mission") ?? "order"),
  });
  if (!q.has("embed")) {
    const side = el("side");
    let paper = "";
    const dress = () => {
      if (paper) side.classList.remove(paper);
      if ((paper = app.viewport.paper)) side.classList.add(paper);
      el("app").dataset.world = app.world.id; // farm.css dresses the panels by world
    };
    dress();
    app.onUi("scene", dress);
    mountShell(app);
    mountTalk(el("side"), app);
    mountMind(el("mind"), app);
    mountSwitch(app);
    // One steady camera behind the robot. A new scene starts in the room view, so it is set again.
    const follow = () => requestAnimationFrame(() => app.do.setView("follow"));
    follow();
    app.onUi("scene", follow);
    // The loop is the point: the pack says whether it looks (VLA, camera only) or works from the map and a picture.
    // Read on every change, so a switch to another world follows its pack.
    app.watch((ui) => {
      const loop = app.pack.autonomy.vla.enabled ? "vla" : "goal";
      if (ui.mode !== loop && !["planning", "running", "preview", "asking"].includes(ui.phase)) app.do.setMode(loop);
    });
  }
  const play = q.get("play");
  if (play) app.do.useRecorded(play);
  if (import.meta.env.DEV) Object.assign(window, { app });
} catch (err) {
  console.error(err);
  el("viewport").textContent = "Сцената не се вчита. Освежи ја страницата.";
}
