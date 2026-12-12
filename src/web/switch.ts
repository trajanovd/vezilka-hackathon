// The two worlds as one switch over the room: a click opens the first mission of the other world.
// It decides nothing else: the world, the pack and the loop mode all follow the mission that app opens.
import { h, icon } from "./blocks.ts";
import type { App } from "./contracts.ts";

const WORLDS = [
  { id: "classroom", title_mk: "Образование", d: "M2.2 4.2h11.6v7.2H2.2zM5.4 13.6h5.2M8 4.2V2.4" },
  { id: "farm", title_mk: "Земјоделство", d: "M2.6 13.6V7.2L8 3l5.4 4.2v6.4M6.3 13.6V9.6h3.4v4" },
] as const;

/** Opening a world halts whatever runs, so a switch during a goal stops it; a second click waits for the new scene. */
export function mountSwitch(app: App): void {
  let waiting = 0;
  const buttons = WORLDS.map((w) => {
    const first = app.catalog.missions.find((m) => m.world === w.id) ?? null;
    const b = h("button", "wsw-b", icon(w.d), h("span", "", w.title_mk));
    b.type = "button";
    if (!first) b.title = "Светот сè уште се подготвува.";
    b.onclick = () => {
      if (!first || waiting || app.world.id === w.id) return;
      waiting = performance.now();
      paint();
      app.do.openMission(first.id);
      setTimeout(() => { waiting = 0; paint(); }, 4000); // a world that fails to load must not lock the switch
    };
    return { ...w, b, first };
  });
  const group = h("div", "wsw-g", ...buttons.map((x) => x.b));
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Избери свет");
  document.getElementById("app")!.append(h("div", "wsw", group));

  function paint() {
    for (const { id, b, first } of buttons) {
      b.setAttribute("aria-pressed", String(app.world.id === id));
      b.disabled = !first || waiting > 0;
    }
  }
  // The scene says what is open, so a direct ?mission=orchard is marked right too, and the URL stays in step.
  app.onUi("scene", ({ mission }) => {
    waiting = 0;
    paint();
    if (mission) history.replaceState(null, "", `?mission=${mission.id}`);
  });
  paint();
}
