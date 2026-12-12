// The pill over the room: the few tools a demo needs. It shows state and calls app.do; it decides nothing.
import "./shell.css";
import type { App, Mission } from "./contracts.ts";
import { icon, type IconName } from "./icons.ts";
import { h } from "./properties.ts";

const TEACHES: Record<Mission["teaches"], string> = { sequence: "по ред", condition: "ако… тогаш", loop: "повтори", agent: "предизвик" };

type Button = HTMLButtonElement;
const button = (name: IconName | null, label: string, onclick: () => void, props: Record<string, unknown> = {}, text?: string): Button =>
  h("button", { type: "button", class: "tool", "aria-label": label, "data-tip": text === label ? undefined : label, onclick, ...props }, name && icon(name), text && h("span", {}, text));
const setText = (el: HTMLElement, t: string) => { if (el.textContent !== t) el.textContent = t; };

/** A button with a list under it. The browser's popover does the closing, the layering and Escape. */
function menu(name: IconName, label: string, items: () => { title: string; detail?: string; tag?: string; checked: boolean; disabled?: boolean; pick(): void }[]) {
  const text = h("span", {}, "");
  const trigger = h("button", { type: "button", class: "tool menu", "aria-label": label, "aria-haspopup": "menu" }, icon(name), text, icon("down"));
  const list = h("div", { class: "menu-list", role: "menu", "aria-label": label, popover: "auto" });
  trigger.popoverTargetElement = list;
  list.addEventListener("beforetoggle", (e) => {
    const open = (e as ToggleEvent).newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const r = trigger.getBoundingClientRect();
    list.style.left = Math.min(r.left, innerWidth - 348) + "px";
    list.style.top = r.bottom + 10 + "px";
    list.replaceChildren(...items().map((i) =>
      h("button", { type: "button", role: "menuitemradio", "aria-checked": String(i.checked), disabled: i.disabled, onclick: () => { list.hidePopover(); i.pick(); } },
        i.checked && icon("check"), h("strong", {}, i.title), i.tag && h("em", {}, i.tag), i.detail && h("small", {}, i.detail))));
  });
  list.addEventListener("toggle", (e) => {
    if ((e as ToggleEvent).newState === "open") (list.querySelector<HTMLElement>("[aria-checked=true]") ?? list.querySelector<HTMLElement>("button:enabled"))?.focus();
  });
  list.onkeydown = (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...list.querySelectorAll<HTMLElement>("button:enabled")];
    all[(all.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  };
  return { trigger, list, text };
}

// ---------------------------------------------------------------- the pill

const modelStatus = (m: App["ui"]["model"]): (Node | string)[] => [
  h("i", { class: "dot", "data-status": m.status }),
  { live: "Модел во живо", down: "Моделот е недостапен", unknown: "Модел…" }[m.status],
];

function mountPill(el: HTMLElement, app: App) {
  const missions = menu("mission", "Мисија", () => app.catalog.missions.map((m) => ({ title: m.title_mk, tag: TEACHES[m.teaches], detail: m.lesson_mk, checked: app.ui.mission?.id === m.id, pick: () => app.do.openMission(m.id) })));
  const reset = button("reset", "Врати ја сцената", () => app.do.resetScene());
  const play = button("pause", "Паузирај", () => app.do.setPaused(!app.ui.paused));
  const model = h("span", { class: "model" });
  const stopText = h("span", {}, "СТОП");
  const stop = h("button", { type: "button", class: "stop", onclick: () => (app.ui.locked ? app.do.resetStop() : app.do.estop()) }, icon("stop"), stopText);

  el.append(missions.trigger, h("i", { class: "sep" }), reset, play, h("i", { class: "sep" }), model, stop, missions.list);
  // A click must not take the keyboard away: after it, Space still means СТОП.
  el.addEventListener("mousedown", (e) => { if ((e.target as Element).closest("button")) e.preventDefault(); });

  app.watch((ui) => {
    setText(missions.text, ui.mission?.title_mk ?? "Мисија");
    missions.trigger.title = ui.mission?.lesson_mk ?? "";
    play.replaceChildren(icon(ui.paused ? "play" : "pause"));
    play.setAttribute("aria-label", ui.paused ? "Продолжи" : "Паузирај");
    play.dataset.tip = ui.paused ? "Продолжи" : "Паузирај";
    reset.toggleAttribute("data-edited", ui.edited);
    stop.toggleAttribute("data-locked", ui.locked);
    setText(stopText, ui.locked ? "Потврди и продолжи" : "СТОП");
    stop.title = ui.locked ? "Провери го роботот, па потврди." : "Застани веднаш (празно место)";
    model.replaceChildren(...modelStatus(ui.model));
  });
}

export function mountShell(app: App): void {
  mountPill(document.getElementById("toolbar")!, app);
  addEventListener("keydown", (e) => {
    const at = e.target as HTMLElement;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || at.closest("input, textarea, select, [contenteditable]")) return;
    if (e.code === "Space" && !at.closest("button, summary, a")) {
      e.preventDefault();
      if (!e.repeat && !app.ui.locked) app.do.estop();
    }
  });
}
