// The VLA loop as one card: the robot's live camera, the four stages as a short list, and one detail area
// that shows only the stage at work. Everything shown comes from session events; the card decides nothing.
import type { Plan, Scalar, Step } from "../core/types.ts";
import { calm, h, kindOf, mk } from "./blocks.ts";
import type { App, Mount } from "./contracts.ts";
import "./mind.css";

/** Every "do" step in reading order, with the path the executor reports for it. */
function steps(list: readonly Step[], base = "steps"): { path: string; action: string; args: Record<string, Scalar> }[] {
  return list.flatMap((s, i) => {
    const path = `${base}/${i}`;
    if (s.op === "do") return [{ path, action: s.action, args: s.args }];
    if (s.op === "if") return [...steps(s.then, path + "/then"), ...steps(s.else, path + "/else")];
    return steps(s.body, path + "/body");
  });
}

/** Restart a CSS animation that hangs on a class. */
const replay = (el: Element, cls: string) => {
  el.classList.remove(cls);
  void (el as HTMLElement).offsetWidth;
  el.classList.add(cls);
};

/** A stage stays lit at least this long, so a person can read it before the light moves on. */
const DWELL = 1200;

export const mountMind: Mount = (el, app: App) => {
  el.classList.add("mind");

  // ---------------------------------------------------------------- the camera: a hole in the card, the viewport draws through it
  const idle = h("p", "m-empty", "Камерата се вклучува кога роботот работи.");
  const slot = h("div", "m-slot", h("span", "m-cam-tag", "CAM"), idle);

  // ---------------------------------------------------------------- the list: a phase and a few words, nothing more
  type Stage = { row: HTMLElement; pane: HTMLElement; time: HTMLElement };
  const stage = (n: number, title: string, what: string, ...pane: Node[]): Stage => {
    const time = h("span", "m-time");
    const row = h("li", "m-stage", h("span", "m-dot", h("b", "", String(n))), h("h4", "", title), h("small", "", what), time);
    return { row, time, pane: h("div", "m-pane", h("p", "m-pane-h", `${n} · ${title}`), ...pane) };
  };

  // 1 perception
  const pic = h("div", "m-pic", h("span", "m-empty", "уште нема слика"));
  const readings = h("dl", "m-read");
  const target = h("p", "m-target");
  const see = stage(1, "Перцепција", "камерата гледа", h("div", "m-vision", pic, readings), target);
  // 2 the model
  const think = h("pre", "m-think");
  const said = h("p", "m-said");
  const mind = stage(2, "Јазичен модел", "Vezilka LLM одлучува", think, said);
  // 3 the check
  const planText = h("p", "m-plan");
  const verdict = h("div", "m-verdict");
  const loopRules = app.pack.autonomy.vla;
  const rules = h("p", "m-foot", `Правила: најмногу ${loopRules.max_plan_actions} дејства и ${mk(loopRules.max_plan_distance_m ?? app.pack.autonomy.plan.max_distance_m)} m во еден циклус.`);
  const check = stage(3, "Проверка", "безбедносни правила", planText, verdict, rules);
  // 4 action
  const tiles = h("ol", "m-steps");
  const act = stage(4, "Акција", "роботот дејствува", tiles, h("p", "m-foot", "Драјвер: симулација. Истиот циклус вози и вистински робот."));
  const all = [see, mind, check, act];

  // the detail area when no stage works: before a goal, and at its end
  const restText = h("p", "m-rest-t");
  const rest = h("div", "m-pane m-rest", restText);

  const head = h("h3", "", "VLA циклус");
  const state = h("span", "m-state");
  const detail = h("div", "m-detail", rest, ...all.map((s) => s.pane));
  el.append(h("section", "m-card", slot, h("div", "m-rail",
    h("div", "m-rh", head, state),
    h("ol", "m-stages", ...all.map((s) => s.row), h("li", "m-again", "↺ повторува до целта")),
    detail)));

  // ---------------------------------------------------------------- the live camera sits exactly in the slot
  const vp = document.getElementById("viewport")!;
  const place = () => {
    const peek = vp.querySelector<HTMLElement>(".vp-peek");
    if (!peek) return;
    const a = slot.getBoundingClientRect(), b = vp.getBoundingClientRect();
    Object.assign(peek.style, { left: `${a.left - b.left + slot.clientLeft}px`, top: `${a.top - b.top + slot.clientTop}px`, width: `${slot.clientWidth}px`, height: `${slot.clientHeight}px`, bottom: "auto" });
    app.viewport.invalidate();
  };
  new ResizeObserver(place).observe(slot);
  addEventListener("resize", place);
  requestAnimationFrame(place);

  // ---------------------------------------------------------------- the light: forward one stage at a time, never faster than DWELL
  let want = 0, lit = 0, movedAt = 0, pumpT = 0, reachedMax = 0;
  const failed = new Set<number>();
  const paint = () => {
    all.forEach((s, i) => {
      const k = i + 1;
      s.row.classList.toggle("on", k === lit);
      s.row.classList.toggle("done", lit === 5 ? k <= 4 && reachedMax >= k : k < lit);
      s.row.classList.toggle("fail", failed.has(k) && (k < lit || k === lit || lit === 5));
      s.pane.classList.toggle("show", k === lit);
    });
    rest.classList.toggle("show", lit === 0 || lit === 5);
  };
  const pump = () => {
    clearTimeout(pumpT);
    if (want === lit) return;
    if (want < lit || calm()) lit = want;
    else {
      const wait = movedAt + DWELL - performance.now();
      if (lit !== 0 && wait > 0) return void (pumpT = window.setTimeout(pump, wait));
      lit = want === 5 ? 5 : lit + 1;
    }
    movedAt = performance.now();
    paint();
    if (want !== lit) pumpT = window.setTimeout(pump, DWELL);
  };
  const go = (n: 0 | 1 | 2 | 3 | 4 | 5) => {
    if (n <= 4) reachedMax = Math.max(reachedMax, n);
    want = n;
    pump();
  };
  const status = (text: string, live = false) => {
    state.textContent = text;
    state.hidden = !text;
    state.classList.toggle("live", live);
  };

  // ---------------------------------------------------------------- sensors, always live; a changed value flashes
  let shown: Record<string, string> = {};
  const paintSensors = (values: Record<string, Scalar | null>) => {
    const next: Record<string, string> = {};
    readings.replaceChildren(...Object.entries(app.pack.sensors).flatMap(([id, s]) => {
      const x = values[id];
      const unit = s.type === "number" ? s.unit : "";
      const text = x === null || x === undefined ? "—" : typeof x === "boolean" ? (x ? "да" : "не") : typeof x === "number" ? `${mk(unit === "%" ? Math.round(x) : x)} ${unit}`.trim() : String(x);
      next[id] = text;
      return [h("dt", "", s.title_mk), h("dd", id in shown && shown[id] !== text ? "chg" : "", text)];
    }));
    shown = next;
  };
  app.onUi("sensors", paintSensors);
  paintSensors(app.sensors);

  // ---------------------------------------------------------------- a new cycle starts over
  let since = 0, timer = 0, gotThink = false, answer = "";
  const fresh = () => {
    failed.clear();
    reachedMax = 0;
    all.forEach((s) => (s.time.textContent = ""));
    think.textContent = "";
    said.textContent = "";
    answer = "";
    gotThink = false;
    planText.textContent = "";
    verdict.replaceChildren();
    tiles.replaceChildren();
    target.textContent = "";
    target.className = "m-target";
  };
  const clear = () => {
    stopClock();
    fresh();
    pic.replaceChildren(h("span", "m-empty", "уште нема слика"));
    head.textContent = "VLA циклус";
    status("чека цел");
    restText.textContent = "Избери цел во разговорот. Роботот го повторува циклусот: гледа, размислува, проверува и дејствува, сè додека не ја исполни целта.";
    restText.className = "m-rest-t";
    go(0);
  };

  let cycle = 0;
  const begin = () => {
    fresh();
    head.textContent = `Циклус ${cycle || 1}`;
  };
  app.on("command", () => {
    cycle = 0;
    fresh();
    restText.textContent = "Целта е поставена. Камерата ја зема првата слика…";
    restText.className = "m-rest-t";
    go(0);
  });
  // In VLA the last result stays up while the robot rests; the next frame opens the new cycle.
  app.on("cycle", ({ n }) => {
    cycle = n;
    if (app.ui.mode !== "vla") { begin(); go(0); }
  });

  /** The frame leaves the camera and lands in the perception stage, so the eye follows what the model is given. */
  const fly = (src: string) => {
    if (calm()) return;
    const a = slot.getBoundingClientRect(), b = pic.getBoundingClientRect();
    if (!a.width || !b.width) return;
    const ghost = document.createElement("img");
    ghost.src = src;
    ghost.className = "m-fly";
    Object.assign(ghost.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px` });
    document.body.append(ghost);
    ghost.animate([
      { transform: "none", opacity: 1 },
      { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width}, ${b.height / a.height})`, opacity: 0.9 },
    ], { duration: 650, easing: "cubic-bezier(0.5, 0, 0.2, 1)" }).finished.then(() => ghost.remove(), () => ghost.remove());
  };

  app.onUi("frame", (image) => {
    const src = `data:${image.mime};base64,${image.data_b64}`;
    begin();
    startClock();
    replay(slot, "snap");
    const img = h("img", "");
    img.src = src;
    img.alt = "Сликата што ја доби моделот";
    pic.replaceChildren(img, h("i", "m-scan"));
    go(1);
    setTimeout(() => { fly(src); replay(pic, "scanning"); }, 200);
    // the app is already planning when the frame arrives: the light moves on to the model after its dwell
    if (app.ui.phase === "planning") go(2);
  });

  // ---------------------------------------------------------------- the model at work, with its clock
  const live = (on: boolean) => { mind.row.classList.toggle("live", on); mind.pane.classList.toggle("live", on); };
  function startClock() {
    clearInterval(timer);
    since = performance.now();
    live(true);
    const recorded = app.ui.recorded;
    status(recorded ? "снимен одговор" : "размислува", !recorded);
    if (!recorded) timer = window.setInterval(() => (mind.time.textContent = `${Math.floor((performance.now() - since) / 1000)} с`), 250);
  }
  const stopClock = () => {
    if (!since) return;
    clearInterval(timer);
    live(false);
    if (!app.ui.recorded) mind.time.textContent = `${Math.max(1, Math.round((performance.now() - since) / 1000))} с`;
    since = 0;
  };
  app.watch((ui, before) => {
    // without a camera frame, the model is the first stage that works
    if (ui.mode !== "vla" && ui.phase === "planning" && before?.phase !== "planning") { startClock(); go(2); }
    else if (ui.phase !== "planning" && before?.phase === "planning") stopClock();
    if (ui.phase === "running") status("извршува", true);
    idle.hidden = !!app.pack.camera && (ui.mode === "vla" || ["planning", "asking", "running"].includes(ui.phase));
  });

  app.onUi("thought", (d) => {
    if ("think" in d) {
      gotThink = true;
      think.append(d.think);
      think.scrollTop = think.scrollHeight;
    } else {
      // The answer is prose, then the plan as JSON: show the prose; the plan goes to the check.
      answer += d.text;
      const at = answer.indexOf("{");
      said.textContent = (at < 0 ? answer : answer.slice(0, at)).trim();
      said.classList.toggle("planning", at >= 0);
    }
  });

  // ---------------------------------------------------------------- the plan arrives, is checked, and runs
  const label = (s: { action: string; args: Record<string, Scalar> }) => {
    const title = app.pack.capabilities[s.action]?.title_mk ?? s.action;
    const bits = Object.entries(s.args).map(([k, x]) =>
      typeof x === "number" ? `${mk(x)}${k.endsWith("_deg") ? "°" : k.endsWith("_m") ? " m" : ""}` : app.world.entities.find((e) => e.id === x)?.name_mk ?? String(x));
    return [title, ...bits].join(" ");
  };
  const rows = new Map<string, { li: HTMLElement; note: HTMLElement }>();

  app.onUi("land", (l) => {
    stopClock();
    const doc: Plan = l.doc;
    const list = steps(doc.steps);
    said.textContent = doc.say;
    said.classList.remove("planning");
    if (!gotThink) think.textContent = l.recorded ? "Снимен одговор: моделот не беше повикан." : "";

    // what the model said it saw, on the picture
    if (l.mode === "vla" && doc.see !== undefined) {
      pic.querySelector(".aim")?.remove();
      if (doc.see) {
        const at = h("i", "aim");
        at.style.cssText = `left:${doc.see.x * 100}%;top:${doc.see.y * 100}%`;
        pic.append(at);
        target.textContent = "Целта е во кадарот: кругот е местото што го посочи моделот.";
        target.className = "m-target yes";
      } else {
        target.textContent = "Целта не е во кадарот: бара.";
        target.className = "m-target no";
      }
    }

    // the check
    const ok = l.verdict.ok;
    planText.replaceChildren(h("span", "", "План од моделот: "), h("b", "", list.map(label).join(" → ") || "—"));
    verdict.replaceChildren(h("span", "m-stamp " + (ok ? "ok" : "no"), ok ? "✓ Дозволено" : "✗ Одбиено"),
      h("span", "m-stamp-note", ok ? `најмногу ${l.verdict.worst.actions} дејства, ${mk(l.verdict.worst.distance_m)} m` : `${l.verdict.violations[0]?.message_mk ?? ""} Моделот пробува пак.`));
    status(ok ? "проверува" : "одбиено", ok);
    if (ok) failed.delete(3);
    else failed.add(3);
    go(3);
    if (!ok) return;

    // the action, as the chat's tiles
    rows.clear();
    tiles.replaceChildren(...list.map((s, i) => {
      const note = h("span", "m-note");
      const li = h("li", "", h("span", "m-what", label(s)), note);
      li.dataset.kind = kindOf(s.action, app.pack);
      li.style.setProperty("--i", String(i));
      rows.set(s.path, { li, note });
      return li;
    }));
  });

  app.on("step.start", ({ path }) => {
    for (const [p, r] of rows) r.li.classList.toggle("run", p === path);
    go(4);
  });
  app.on("step.end", ({ path, status: s, duration_ms, distance_m }) => {
    const r = rows.get(path);
    if (!r) return;
    r.li.classList.remove("run");
    r.li.classList.add(s === "done" ? "done" : "stop");
    r.note.textContent = s === "done" ? `${mk(Math.round(duration_ms / 100) / 10)} с${distance_m > 0.005 ? ` · ${mk(distance_m)} m` : ""}` : "запре";
    if (s !== "done") failed.add(4);
  });
  app.on("shield.stop", () => failed.add(4));
  app.on("error", ({ code }) => { if (code[0] === "P") failed.add(2); });
  app.on("goal.end", ({ status: s, say }) => {
    go(5);
    status(s === "done" ? "готово" : "крај");
    restText.textContent = s === "done" ? `✓ Целта е исполнета. ${say}` : say;
    restText.className = "m-rest-t " + (s === "done" ? "yes" : "no");
  });

  app.onUi("scene", clear);
  clear();
};
