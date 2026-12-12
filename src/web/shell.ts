// The tools in the VLA bar: the few a demo needs. It shows state and calls app.do; it decides nothing.
import "./shell.css";
import type { App } from "./contracts.ts";
import { icon, type IconName } from "./icons.ts";
import { h } from "./properties.ts";

type Button = HTMLButtonElement;
const button = (name: IconName | null, label: string, onclick: () => void, props: Record<string, unknown> = {}, text?: string): Button =>
  h("button", { type: "button", class: "tool", "aria-label": label, "data-tip": text === label ? undefined : label, onclick, ...props }, name && icon(name), text && h("span", {}, text));
const setText = (el: HTMLElement, t: string) => { if (el.textContent !== t) el.textContent = t; };

// ---------------------------------------------------------------- the tools

const modelStatus = (m: App["ui"]["model"]): (Node | string)[] => [
  h("i", { class: "dot", "data-status": m.status }),
  { live: "Модел во живо", down: "Моделот е недостапен", unknown: "Модел…" }[m.status],
];

function mountTools(el: HTMLElement, app: App) {
  const reset = button("reset", "Врати ја сцената", () => app.do.resetScene());
  const model = h("span", { class: "model" });
  const stopText = h("span", {}, "СТОП");
  const stop = h("button", { type: "button", class: "stop", onclick: () => (app.ui.locked ? app.do.resetStop() : app.do.estop()) }, icon("stop"), stopText);

  el.append(model, reset, stop);
  // A click must not take the keyboard away: after it, Space still means СТОП.
  el.addEventListener("mousedown", (e) => { if ((e.target as Element).closest("button")) e.preventDefault(); });

  app.watch((ui) => {
    reset.toggleAttribute("data-edited", ui.edited);
    stop.toggleAttribute("data-locked", ui.locked);
    setText(stopText, ui.locked ? "Потврди и продолжи" : "СТОП");
    stop.title = ui.locked ? "Провери го роботот, па потврди." : "Застани веднаш (празно место)";
    model.replaceChildren(...modelStatus(ui.model));
  });
}

export function mountShell(app: App): void {
  mountTools(document.getElementById("toolbar")!, app);
  addEventListener("keydown", (e) => {
    const at = e.target as HTMLElement;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || at.closest("input, textarea, select, [contenteditable]")) return;
    if (e.code === "Space" && !at.closest("button, summary, a")) {
      e.preventDefault();
      if (!e.repeat && !app.ui.locked) app.do.estop();
    }
  });
}
