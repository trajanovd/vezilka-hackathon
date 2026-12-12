// The conversation with the robot (SANDBOX.md 2.4, 6, 7.3). Everything shown comes from session events;
// the pane decides nothing and calls app.do for every action.
import type { Source, Verdict } from "../core/types.ts";
import { calm, ghostBlocks, h, icon, mk, renderBlocks } from "./blocks.ts";
import type { App, BlockView, Landing, Mission, Mount } from "./contracts.ts";
import { recordVoice, type Recording } from "./voice.ts";
import "./talk.css";

const I = {
  mic: "M8 1.8a2 2 0 0 1 2 2v3.6a2 2 0 0 1-4 0V3.8a2 2 0 0 1 2-2zM3.6 7.2a4.4 4.4 0 0 0 8.8 0M8 11.6v2.6",
  send: "M2.6 8h10.4M8.8 3.8 13 8l-4.2 4.2",
  enter: "M13 4v4.4H3.6M6.4 5.4 3.4 8.4l3 3",
  sound: "M2.4 6.2v3.6h2.4L8.2 13V3L4.8 6.2zM10.6 5.8a3 3 0 0 1 0 4.4M12.4 3.8a6 6 0 0 1 0 8.4",
  mute: "M2.4 6.2v3.6h2.4L8.2 13V3L4.8 6.2zM11 6.2l3.4 3.6M14.4 6.2 11 9.8",
  tick: "M3 8.6 6.4 12 13 4.6",
  cross: "M4 4l8 8M12 4l-8 8",
  stop: "M5.3 2h5.4L14 5.3v5.4L10.7 14H5.3L2 10.7V5.3zM5.6 8h4.8",
  shuffle: "M2.4 4.6h2.2c3.4 0 3.4 6.8 6.8 6.8h2M2.4 11.4h2.2c1.2 0 2-.8 2.6-1.8M8.8 6.4c.6-1 1.400-1.800 2.600-1.800h2M11.800 2.800l1.800 1.800-1.800 1.800M11.800 9.600l1.800 1.800-1.800 1.800",
};

type Card = { el: HTMLElement; view: BlockView; after: HTMLElement; summary: HTMLElement | null; verdict: Verdict };
type Turn = { el: HTMLElement; text: string; source: Source; card: Card | null; cards: number; calls: number; steps: number; stop: string | null; step: { name: string; args: Record<string, unknown>; held: string | null }; shown: Set<string>; landed: boolean; cancelled: boolean };

const button = (cls: string, label: string, run: () => void, ...extra: Node[]) => {
  const b = h("button", cls, label, ...extra);
  b.type = "button";
  b.onclick = run;
  return b;
};
const actions = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "дејство" : "дејства"}`;
const written = (r: { source: "model" | "team"; model?: string; date?: string } | null | undefined) =>
  r?.source === "team" ? "напишано од тимот" : ["снимен одговор", r?.model, r?.date].filter(Boolean).join(" · ");
const offer = (r: { source: "model" | "team" } | null) => (r?.source === "team" ? "Користи одговор од тимот" : "Користи снимен одговор");

/** Camera frames and the model's private notes are drawn by mind.ts; the chat keeps what was said and the plan. */
const TRACE_ELSEWHERE = true;
/** The loop always looks (VLA), so the Цел/Гледај switch is not shown. Set true to bring it back. */
const SHOW_MODES = false;

export const mountTalk: Mount = (el, app) => {
  el.classList.add("talk");

  // ---------------------------------------------------------------- frame
  const badge = h("span", "talk-badge");
  const sound = button("icon-btn", "", () => app.do.setSound(!app.ui.sound));
  const top = h("div", "challenge");
  const page = h("div", "page");
  const thread = h("div", "thread", page);
  thread.tabIndex = 0;
  thread.setAttribute("role", "log");
  thread.setAttribute("aria-label", "Разговор со роботот");
  const live = h("div", "visually-hidden");
  live.setAttribute("role", "status");
  const foot = h("div", "composer");
  el.replaceChildren(h("header", "talk-head", h("h2", "", "Разговор"), badge, sound), top, thread, foot, live);

  let turn: Turn | null = null;
  const bottom = (force = false) => {
    if (force || thread.scrollHeight - thread.scrollTop - thread.clientHeight < 240) thread.scrollTo({ top: thread.scrollHeight, behavior: calm() ? "auto" : "smooth" });
  };
  // Messages under blocks and the chip row arrive after the scroll began. During a run the running block decides instead.
  const grown = new ResizeObserver(() => app.ui.phase !== "running" && page.classList.contains("started") && bottom());
  grown.observe(page);
  grown.observe(thread);
  const add = (...nodes: Node[]) => {
    (turn ??= open("", "text")).el.append(...nodes);
    bottom();
  };

  // ---------------------------------------------------------------- pieces
  const face = () => {
    const el = h("span", "face");
    el.innerHTML = '<svg viewBox="0 0 22 22" aria-hidden="true"><path class="face-puck" d="M7.500 2.500h7v3h-7z"/><rect class="face-head" x="1.500" y="5" width="19" height="14.500" rx="4.500"/><rect class="face-screen" x="4" y="8" width="14" height="8" rx="3"/><path class="face-eyes" d="M8.200 11v2M13.800 11v2"/></svg>';
    return el;
  };
  const says = (text: string, cls = "") => {
    turn?.shown.add(text);
    for (const old of page.querySelectorAll(".say.latest")) old.classList.remove("latest");
    return h("p", "say latest " + cls, face(), text);
  };
  const stamp = (kind: "ok" | "no" | "soft", label: string, ...notes: string[]) => {
    const mark = h("span", "stamp", ...(kind === "soft" ? [] : [icon(kind === "ok" ? I.tick : I.cross)]), label);
    return h("div", "verdict " + kind, mark, h("span", "verdict-note", ...notes.map((n) => h("span", "", n))));
  };
  const outcome = (kind: "ok" | "no" | "soft", text: string) => {
    live.textContent = text;
    return h("p", "outcome " + kind, icon(kind === "ok" ? I.tick : kind === "no" ? I.stop : I.cross), text);
  };

  function open(text: string, source: Source): Turn {
    const el = h("section", "turn");
    // Holding an arrow key makes many one-step commands; only the last stays on the page.
    if (source === "manual" && turn?.source === "manual") turn.el.remove();
    page.append(el);
    page.classList.add("started");
    if (text) el.append(h("div", "bubble" + (source === "manual" ? " small" : ""), ...(source === "voice" ? [icon(I.mic)] : []), source === "manual" ? "Рачно: " + text : text));
    return (turn = { el, text, source, card: null, cards: 0, calls: 0, steps: 0, stop: null, step: { name: "", args: {}, held: null }, shown: new Set(), landed: false, cancelled: false });
  }

  // ---------------------------------------------------------------- the model at work
  /** One answer while it is written: private notes small and folded away after, the sentences meant for the person in full. */
  type Note = { el: HTMLElement; head: HTMLElement; work: HTMLDetailsElement; aloud: HTMLElement; text: string; since: number };
  let note: Note | null = null;
  function think() {
    // The reasoning is shown in the agent's stack (mind.ts), not in the chat.
    if (TRACE_ELSEWHERE || note || app.ui.recorded) return;
    page.querySelector(".ghosts")?.remove();
    const head = h("p", "note-head", "Размислува…"), aloud = h("div", "aloud");
    const work = h("details", "work", h("summary", "", "Белешки на моделот"), h("pre", ""));
    work.open = true;
    work.hidden = true;
    note = { el: h("div", "note live", head, work, aloud), head, work, aloud, text: "", since: performance.now() };
    add(note.el);
  }
  app.onUi("thought", (d) => {
    think();
    if (!note) return;
    if ("think" in d) {
      note.work.hidden = false;
      const pre = note.work.lastElementChild!;
      pre.append(d.think);
      pre.scrollTop = pre.scrollHeight;
    } else {
      note.text += d.text;
      const [said = "", plan] = note.text.split("{", 1).concat(note.text.includes("{") ? "plan" : []);
      note.aloud.replaceChildren(...said.split("\n").filter((l) => l.trim()).map((l) => h("p", "", l.trim())));
      if (plan) note.head.textContent = "Ги пишува наредбите…";
    }
    bottom();
  });
  /** The answer is complete, or nobody waits for it any more. */
  function settle(): HTMLElement[] {
    const n = note;
    note = null;
    if (!n) return [];
    n.el.classList.remove("live");
    n.work.open = false;
    n.head.textContent = `Размислуваше ${Math.max(1, Math.round((performance.now() - n.since) / 1000))} с`;
    if (n.work.hidden && !n.aloud.childElementCount) n.el.remove();
    return n.el.isConnected ? [n.el] : [];
  }
  /** Asked again after an answer that could not be used: say why. */
  const again = (why: string) =>
    setTimeout(() => {
      if (app.ui.phase !== "planning" || note || turn?.landed) return;
      add(outcome("soft", why + " Размислува пак."));
      think();
    }, 60);
  // The loop's own cycle number, so the chat and the VLA card count the same way (a rejected plan is a cycle too).
  let cycleN = 0;
  app.on("command", () => (cycleN = 0));
  app.on("cycle", ({ n }) => (cycleN = n));
  app.on("cycle", think);
  app.on("verdict", (v) => {
    if (!v.ok) again(v.violations[0]?.rule === "V01" ? "Одговорот не беше јасен." : `Проверката не го дозволи планот: ${v.violations[0]?.message_mk ?? ""}`);
  });

  /** What one finished action did, measured by the robot and not promised by the model. */
  const did = (d: { distance_m: number; duration_ms: number }): string => {
    const { name, args, held } = turn!.step, motion = app.pack.capabilities[name]?.motion, time = `${mk(Math.round(d.duration_ms / 100) / 10)} с`;
    if (motion?.kind === "rotate") return `Се сврте ${mk(Math.abs(Number(args[motion.by])))}° ${Number(args[motion.by]) < 0 ? "надесно" : "налево"} · ${time}`;
    if (motion && motion.kind !== "none") return `Помина ${mk(d.distance_m)} m · ${time}`;
    const now = app.sim.held, named = (id: string | null) => app.sim.entities.find((e) => e.id === id)?.name_mk ?? "";
    return now !== held ? (now ? `Ја држи: ${named(now)}` : `Пуштено: ${named(held)}`) : time;
  };

  // ---------------------------------------------------------------- a plan arrives
  const recordedLabel = (text: string) => {
    const m = app.ui.mission;
    return written(app.ui.mode === "goal" && m?.recorded_goal ? m.recorded_goal : (app.do.recordedFor(text) ?? m?.recorded.find((r) => r.text === text)));
  };
  function land(l: Landing) {
    const t = turn ?? open("", "text");
    const { verdict: v, doc } = l;
    const view = renderBlocks(doc, app.pack, l.entities, l.mode);
    const goal = l.mode !== "command";
    const after = h("div", "after");
    const no = v.violations[0];
    const placed = no && l.steps.some((s) => no.path === s.path || no.path.startsWith(s.path + "/"));
    const result = v.ok
      ? stamp("ok", "Дозволено", `најмногу ${actions(v.worst.actions)}`, `најмногу ${mk(v.worst.distance_m)} m пат`)
      : stamp("no", "Одбиено", "Роботот не се помрдна.");
    const tag = l.recorded ? [h("p", "tag", recordedLabel(t.text))] : [];
    const body = [...(frame ? [frame] : []), ...settle(), says(doc.say), ...tag, view.el, result, ...(no && !placed ? [h("p", "outcome no", icon(I.stop), no.message_mk)] : []), after];

    // The model names the point it acts on before it chooses a step, so show it on the picture.
    if (frame && doc.see) {
      const at = h("i", "aim");
      at.style.cssText = `left: ${doc.see.x * 100}%; top: ${doc.see.y * 100}%`;
      frame.firstElementChild!.append(at);
      frame.lastElementChild!.textContent = "Кругот е местото што го посочи моделот";
    }
    if (t.card) fold(t.card);
    t.cards++;
    let card: HTMLElement, summary: HTMLElement | null = null;
    if (goal) {
      summary = h("summary", "", h("b", "", `Циклус ${cycleN || t.cards}`), h("span", "", doc.say));
      const d = h("details", "card cycle", summary, ...body);
      d.open = true;
      card = d;
    } else card = h("div", "card", ...body);
    t.card = { el: card, view, after, summary, verdict: v };
    frame = null;
    t.landed = true;
    t.steps = 0;
    t.stop = null;
    add(card);
    bottom(true);
    view.land(l);

    const reveal = () => {
      result.classList.add("in");
      after.classList.add("in");
      live.textContent = v.ok ? `Дозволено. Најмногу ${actions(v.worst.actions)} и ${mk(v.worst.distance_m)} m пат.` : `Одбиено. ${no?.message_mk ?? ""} Роботот не се помрдна.`;
      bottom();
    };
    if (l.instant) {
      result.classList.add("still");
      reveal();
    } else setTimeout(reveal, Math.max(0, l.started_at + l.duration_ms - performance.now()));
  }
  const fold = (c: Card) => {
    if (c.el instanceof HTMLDetailsElement) c.el.open = false;
  };

  // ---------------------------------------------------------------- session events
  app.on("command", (c) => {
    page.querySelector(".ghosts")?.remove();
    open(c.text, c.source);
    bottom(true);
  });
  app.on("planner.call", ({ error }) => {
    if (turn) turn.calls++, (turn.landed = false);
    if (error) settle(), again("Моделот не одговори.");
    else if (note) note.el.classList.remove("live");
    paint();
  });
  /** The picture the model is looking at. It waits on the page and moves into the card of the step chosen from it. */
  let frame: HTMLElement | null = null;
  app.onUi("frame", (image) => {
    if (TRACE_ELSEWHERE || !turn) return;
    frame?.remove();
    const img = h("img", "");
    img.src = `data:${image.mime};base64,${image.data_b64}`;
    img.alt = "Слика од камерата на роботот";
    img.width = image.width;
    img.height = image.height;
    frame = h("figure", "seen", h("div", "pic", img), h("figcaption", "", "Ова го гледа моделот"));
    if (note) note.el.before(frame);
    else add(frame);
    bottom(true);
  });
  app.on("plan", () => {
    if (turn) turn.landed = false;
  });
  app.onUi("land", land);
  app.on("ask", ({ question }) => {
    const input = h("input", "");
    input.placeholder = "Твојот одговор";
    input.setAttribute("aria-label", "Твојот одговор");
    const form = h("form", "reply", input, h("button", "btn go", "Одговори"));
    form.onsubmit = (e) => {
      e.preventDefault();
      if (input.value.trim()) app.do.answer(input.value.trim());
    };
    add(h("p", "tag", "Роботот прашува"), says(question), form);
    input.focus({ preventScroll: true });
  });
  app.on("answer", ({ text }) => {
    page.querySelector(".reply")?.remove();
    add(h("div", "bubble", text));
  });
  app.on("refuse", ({ say }) => {
    add(says(say), stamp("soft", "Роботот одби", "Роботот не се помрдна."));
    turn!.el.lastElementChild!.classList.add("in");
    live.textContent = "Роботот одби. " + say;
  });

  let countdown = 0;
  app.on("confirm.request", ({ path }) => {
    const card = turn?.card;
    if (!card) return;
    if (path === "steps") {
      card.after.replaceChildren(h("div", "choose", button("btn go", "Изврши", () => app.do.confirm(true), icon(I.enter)), button("btn", "Откажи", () => app.do.confirm(false))));
    } else {
      card.view.set(path, "confirm");
      const left = h("span", "left");
      const row = h("div", "choose ask-step", button("btn go", "Дозволи", () => app.do.confirm(true)), button("btn", "Одбиј", () => app.do.confirm(false)), left);
      const until = performance.now() + 30_000; // R10: no answer in 30 s counts as no
      const tick = () => (left.textContent = `уште ${Math.max(0, Math.ceil((until - performance.now()) / 1000))} с`);
      tick();
      countdown = window.setInterval(tick, 250);
      card.view.el.querySelector(`[data-path="${path}"]`)?.append(row);
      live.textContent = "Роботот чека дозвола.";
    }
    bottom(true);
  });
  app.on("confirm.reply", ({ approved, path }) => {
    clearInterval(countdown);
    turn?.el.querySelector(".choose")?.remove();
    if (!approved && path === "steps" && turn) {
      turn.cancelled = true;
      add(outcome("soft", "Откажано. Роботот не се помрдна."));
    }
  });
  app.on("step.start", ({ path, action, args }) => {
    if (turn) turn.steps++, (turn.step = { name: action, args, held: app.sim.held });
    turn?.card?.view.set(path, "running");
    paint();
  });
  app.on("branch", ({ path, taken }) => {
    const view = turn?.card?.view;
    view?.set(path, "running");
    view?.set(`${path}/${taken}`, "running");
    view?.set(`${path}/${taken === "then" ? "else" : "then"}`, "skipped");
  });
  app.on("loop", ({ path, pass, of, until_met }) => {
    if (!until_met) turn?.card?.view.pass(path, pass, of);
  });
  app.on("shield.stop", ({ message_mk }) => {
    if (turn) turn.stop = message_mk;
  });
  app.on("step.end", ({ path, status, ...d }) => {
    if (!turn?.card) return;
    if (status === "done") turn.card.view.set(path, "done", did(d));
    else {
      turn.card.view.set(path, "stopped", turn.stop ?? undefined);
      if (turn.stop) turn.shown.add(turn.stop);
    }
  });
  app.on("plan.end", ({ status }) => {
    if (!turn || turn.cancelled || status === "rejected") return;
    const { card, stop } = turn;
    if (!card) return;
    if (status === "aborted" && stop && !turn.shown.has(stop)) card.after.append(outcome("no", stop));
    else if (status === "aborted") card.after.append(outcome("no", "Запре. Останатите дејства не се извршени."));
    else if (!card.summary) card.after.append(outcome("ok", "Готово."));
    card.summary?.prepend(icon(status === "completed" ? I.tick : I.stop, "i " + status));
    bottom();
  });
  app.on("goal.end", ({ status, say }) => {
    if (turn?.card) fold(turn.card);
    const claim = status === "done";
    if (claim) add(h("p", "tag", "Роботот вели дека целта е исполнета"));
    if (!turn?.shown.has(say)) add(claim ? says(say) : outcome(status === "refused" ? "soft" : "no", say));
  });
  app.on("say", ({ text }) => {
    if (turn && !turn.shown.has(text)) add(says(text));
  });
  app.on("error", ({ code, message_mk }) => {
    if (code === "P02" && app.ui.mode !== "command") return void add(outcome("soft", "Моделот не одговори јасно. Прашувам пак."));
    const t = turn ?? open("", "text");
    t.shown.add(message_mk); // a loop repeats it when it ends
    const retry = ["P01", "P02", "P05", "P08"].includes(code) && t.text;
    const goal = app.ui.mode === "goal" && app.ui.mission?.recorded_goal;
    const ways = [
      ...(goal ? [button("btn go", goal.source === "team" ? "Гледај пример од тимот" : "Гледај снимено извршување", () => app.do.runRecordedGoal())] : app.do.recordedFor(t.text) ? [button("btn go", offer(app.do.recordedFor(t.text)), () => app.do.useRecorded(t.text))] : []),
      ...(retry ? [button("btn", "Обиди се повторно", () => app.do.send(t.text, "text"))] : []),
    ];
    add(outcome("soft", message_mk), ...(ways.length && code[0] === "P" ? [h("div", "choose", ...ways)] : []));
  });
  app.onUi("mission.result", ({ ok, failures }) => {
    if (last) score[last][ok ? 0 : 1]++;
    last = null;
    add(h("div", "result " + (ok ? "ok" : "no"), h("b", "", ok ? "Задачата е исполнета" : "Задачата уште не е исполнета"), ...(ok ? [] : failures.map((f) => h("span", "", f)))));
    live.textContent = ok ? "Задачата е исполнета." : "Задачата уште не е исполнета.";
    paintChallenge();
  });
  app.onUi("speaking", ({ on }) => el.classList.toggle("speaking", on));

  // ---------------------------------------------------------------- an empty page
  const suggestions = (): string[] => {
    const m = app.ui.mission;
    if (app.ui.mode === "vla") return m?.look ?? (m?.goal ? [m.goal] : []);
    return app.ui.mode === "goal" && m?.goal ? [m.goal] : m?.suggest.length ? m.suggest : app.pack.examples.map((e) => e.text);
  };
  const ask = (text: string) => {
    if (busy()) return;
    history.push(text);
    app.do.send(text, "text");
  };
  function blank() {
    turn = null;
    clearInterval(countdown);
    const m = app.ui.mission;
    page.classList.remove("started");
    page.classList.toggle("free", !m);
    page.replaceChildren(
      // The title greets the visitor and leaves with the first goal (talk.css hides .intro once the page has started).
      h("div", "intro", h("h3", "", "Примена на VLA рамка во образованието"), ...(m ? [h("p", "", m.lesson_mk)] : [])),
      h("div", "tries", h("span", "", "Пробај:"), ...suggestions().map((s) => button("try", s, () => ask(s)))),
    );
  }

  // ---------------------------------------------------------------- the challenge (SANDBOX.md 13)
  const score = { script: [0, 0] as [number, number], model: [0, 0] as [number, number] };
  let last: keyof typeof score | null = null;
  let scored: Mission | null = null;
  function paintChallenge() {
    const m = app.ui.mission;
    top.hidden = m?.teaches !== "agent";
    if (top.hidden || !m) return;
    if (scored !== m) {
      score.script = [0, 0];
      score.model = [0, 0];
      scored = m;
    }
    const down = app.ui.model.status === "down" && m.recorded_goal;
    const side = (key: keyof typeof score, title: string, note: string, run: () => void) => {
      const [won, lost] = score[key];
      const b = button("side " + key, "", run, h("b", "", title), h("span", "side-note", note), h("span", "side-score", `${won}/${won + lost}`));
      b.disabled = busy();
      b.setAttribute("aria-label", `${title}: ${note}. Успешни ${won} од ${won + lost}`);
      return b;
    };
    const shuffle = button("btn wide", "Размести ја сцената", () => app.do.shuffle(), icon(I.shuffle));
    shuffle.disabled = busy();
    top.replaceChildren(
      h("div", "sides",
        side("script", "Скрипта", "исти чекори", () => ((last = "script"), app.do.runScript())),
        down
          ? side("model", "Модел", written(m.recorded_goal).split(" · ")[0]!, () => ((last = null), app.do.runRecordedGoal()))
          : side("model", "Модел", "гледа и планира", () => ((last = "model"), app.do.runModel()))),
      shuffle,
    );
  }

  // ---------------------------------------------------------------- command box
  const history: string[] = [];
  let at = 0;
  let spoken = false;
  const state = h("p", "state");
  const chips = h("div", "chips");
  const box = h("textarea", "");
  box.rows = 1;
  box.maxLength = 500;
  box.setAttribute("aria-label", "Наредба за роботот");
  const modes = h("div", "modes");
  modes.setAttribute("role", "radiogroup");
  modes.setAttribute("aria-label", "Начин на работа");
  const mode = (["command", "goal", "vla"] as const).map((m) => {
    const b = button("", { command: "Наредба", goal: "Цел", vla: "Гледај" }[m], () => app.do.setMode(m));
    b.setAttribute("role", "radio");
    modes.append(b);
    return [m, b] as const;
  });
  const mic = h("button", "mic", icon(I.mic));
  mic.type = "button";
  modes.hidden = !SHOW_MODES;
  if (!SHOW_MODES) mic.style.marginLeft = "auto";
  const send = button("btn go send", "Прати", () => submit(), icon(I.send));
  const unlock = h("div", "unlock", h("p", "", "Роботот е запрен. Провери ја сцената пред да продолжиш."), button("btn go wide", "Потврди и продолжи", () => app.do.resetStop()));
  const bar = h("div", "box", box, h("div", "box-row", modes, mic, send));
  foot.append(state, chips, bar, unlock);

  const busy = () => ["planning", "running", "preview"].includes(app.ui.phase) || app.ui.locked;
  function submit() {
    const text = box.value.trim();
    if (!text) {
      if (app.ui.phase === "preview") app.do.confirm(true);
      return;
    }
    const source: Source = spoken ? "voice" : "text";
    if (app.ui.phase === "asking") app.do.answer(text);
    // A new command while a plan waits means the person changed their mind.
    else if (app.ui.phase === "planning" || app.ui.phase === "running" || app.ui.locked) return;
    else {
      if (app.ui.phase === "preview") app.do.confirm(false);
      history.push(text);
      at = history.length;
      setTimeout(() => app.do.send(text, source));
    }
    box.value = "";
    spoken = false;
  }
  box.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && (!box.value || box.value === history[at])) {
      const next = at + (e.key === "ArrowUp" ? -1 : 1);
      if (next < 0 || next > history.length) return;
      e.preventDefault();
      at = next;
      box.value = history[at] ?? "";
    }
  };
  box.oninput = () => {
    if (!box.value) spoken = false;
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && app.ui.phase === "preview" && e.target === document.body) app.do.confirm(true);
  });

  // Hold to talk, or tap once to start and once to end.
  let recording: Promise<Recording> | null = null;
  let pressed = 0;
  const listen = () => {
    if (recording) return;
    state.textContent = "Слушам…";
    mic.classList.add("on");
    recording = recordVoice((v) => mic.style.setProperty("--level", String(v)), () => {
      mic.classList.remove("on");
      state.textContent = "Го препознавам говорот…";
    });
    recording
      .then((r) => r.text)
      .then((text) => {
        box.value = text;
        spoken = true;
        recording = null; // paint leaves the line alone while a recording is open
        paint();
        box.focus();
      })
      .catch((e: Error) => (state.textContent = e.message))
      .finally(() => {
        mic.classList.remove("on");
        recording = null;
      });
  };
  const hush = () => void recording?.then((r) => r.stop(), () => {});
  mic.onpointerdown = (e) => {
    if (recording) return void (pressed = 0), hush();
    mic.setPointerCapture(e.pointerId);
    pressed = performance.now();
    listen();
  };
  mic.onpointerup = () => {
    if (pressed && performance.now() - pressed > 400) hush();
  };
  mic.onclick = (e) => {
    if (e.detail === 0) recording ? hush() : listen();
  };

  // ---------------------------------------------------------------- what is happening now
  let since = 0;
  let timer = 0;
  function paint() {
    const { phase, model, recorded } = app.ui;
    if (recording) return;
    const busyText =
      phase === "planning"
        ? recorded ? (recorded === "team" ? "Одговор напишан од тимот" : "Снимен одговор") : `Моделот прави план… ${Math.floor((performance.now() - since) / 1000)} с · обид ${Math.min(2, (turn?.calls ?? 0) + 1)} од 2`
        : phase === "running" ? `Се извршува дејство ${Math.max(1, turn?.steps ?? 1)} од ${Math.max(turn?.steps ?? 1, turn?.card?.verdict.worst.actions ?? 1)}`
        : phase === "asking" ? "Роботот чека одговор"
        : phase !== "preview" && model.status === "down" ? "Моделот е недостапен"
        : "";
    state.textContent = busyText;
  }
  app.watch((ui, prev) => {
    if (ui.phase === "planning" && prev?.phase !== "planning") {
      since = performance.now();
      if (turn) turn.calls = 0;
      clearInterval(timer);
      timer = window.setInterval(paint, 500);
      queueMicrotask(() => {
        if (app.ui.phase !== "planning") return;
        if (ui.mode !== "command") return;
        if (!ui.recorded) think();
        const ghost = ghostBlocks();
        const text = turn?.text ?? "";
        if (!ui.recorded && app.do.recordedFor(text)) ghost.append(button("btn quiet", offer(app.do.recordedFor(text)), () => app.do.useRecorded(text)));
        add(ghost);
      });
    } else if (ui.phase !== "planning") {
      clearInterval(timer);
      page.querySelector(".ghosts")?.remove();
      settle();
    }
    if (ui.phase !== "asking") page.querySelector(".reply")?.remove();

    badge.textContent = ui.recorded ? recordedLabel(turn?.text ?? "").split(" · ")[0]! : "";
    sound.replaceChildren(icon(ui.sound ? I.sound : I.mute));
    sound.setAttribute("aria-label", ui.sound ? "Исклучи звук" : "Вклучи звук");
    sound.setAttribute("aria-pressed", String(ui.sound));
    for (const [m, b] of mode) {
      b.setAttribute("aria-checked", String(ui.mode === m));
      b.hidden = m === "command" || !app.pack.autonomy[m].enabled;
    }
    box.placeholder = ui.phase === "asking" ? "Одговори му на роботот…" : ui.mode === "goal" ? "Кажи што сакаш да се постигне…" : ui.mode === "vla" ? "Роботот знае само што гледа…" : "Напиши или кажи…";
    mic.setAttribute("aria-label", "Зборувај");
    send.disabled = ui.phase === "planning" || ui.phase === "running";
    bar.hidden = chips.hidden = ui.locked;
    unlock.hidden = !ui.locked;
    const free = ui.phase === "idle" || ui.phase === "done" || ui.phase === "rejected";
    chips.hidden ||= !free || !page.classList.contains("started");
    chips.replaceChildren(...suggestions().map((s) => button("", s, () => ask(s))));
    if (!page.classList.contains("started") && (ui.mode !== prev?.mode || ui.mission !== prev?.mission)) blank();
    paint();
    paintChallenge();
  });
  app.onUi("scene", blank);
  blank();
};
