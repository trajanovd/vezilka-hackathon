# SANDBOX.md: design of the 3D web sandbox

The sandbox is a web page where anyone can give a simulated robot an instruction in Macedonian, by text or by voice, and watch the framework plan it, check it and carry it out. It is for the jury and visitors, who open one link with no login, and for pupils in the classroom world. It exists to make the framework's claim visible: **the model proposes, a deterministic safety layer decides, and every step is logged.**

It looks and behaves like a 3D CAD program: a viewport with a grid and a view cube, a model tree, a properties panel and exact coordinates. On the right is a conversation with the robot: the person types or speaks, the robot answers aloud in Macedonian, and each answer carries the plan as Scratch-style blocks, which is what a pupil would see.

Status: design only, no implementation code. It uses the names in `docs/FRAMEWORK.md` (types, functions, events, endpoints, Macedonian messages). Where the sandbox needed something FRAMEWORK.md did not have, §1.3 lists it as a gap; most of those are now closed in the frozen contract, `src/core/types.ts`.

Where this document makes a choice, the line starts with **Choice** and ends with the reason.

---

## What matters most

Four things carry the demo. Everything else in this document serves them, and the cut list (§12.5) protects them.

| # | What | Section |
|---|---|---|
| 1 | **The robot.** A TurtleBot3 with its arm and gripper: driving, reaching down, picking up, carrying. | §4 |
| 2 | **The conversation.** The person types or speaks Macedonian. The robot answers in text and in a Macedonian voice. | §2.4, §2.6 |
| 3 | **The blocks.** Every answer shows the plan as Scratch-style blocks. | §7 |
| 4 | **The moment they meet.** The blocks drop in one by one while the path is drawn on the floor, then each block lights up as the robot does it. | §7.3 |

The safety drawing (§8) is what makes this more than a toy, and it is never cut. The CAD tools frame all of it and are the first things to go.

---

## 0. Decisions and open points

Decisions made by the team. The document follows all of them.

| Decision | Section |
|---|---|
| The gateway is reachable from the public internet (tested off the faculty network). | §12.3 |
| No RepoRun. One always-on server process on a public host, because the request queue is held in memory. | §12.3 |
| The API key is an environment value on that host. Per-visitor rate limiting and HTTPS. | §12.3 |
| A `docker-compose.yml` stays in the repository so VEZILKA can deploy it on their platform. | §12.3 |
| The sandbox looks and behaves like a CAD program. | §2 |
| The robot is the TurtleBot3 with the OpenMANIPULATOR-X arm and gripper. | §4.1 |
| Blocks are read-only. | §7 |
| **No-go zones.** `no_go_zones` in the skill pack: a list of axis-aligned rectangles, each with an id and a Macedonian label. The validator rejects a plan whose path crosses one; the shield stops the robot at the edge. One zone in the classroom pack. Built after command mode works end to end. | §8 |
| **One click before motion.** In command mode an accepted plan waits for one click, or Enter, before it runs. A rejected plan shows no run control. Goal mode asks only for the actions the pack marks as needing confirmation. | §6 |
| **One key.** Goal mode makes at most 8 model calls per goal, and one call returns either the next plan or that the goal is done or impossible. Only one live goal run at a time on the public link; other visitors get a recorded run, labelled. | §11, §13 |
| **`until` stays** on `repeat`, always with a required maximum count. If it has to be cut, mission 3 is replaced. | §9 |
| The scenario for the judges is a playable classroom scene where a fixed script fails and the model succeeds. | §13 |
| **Three sides are shown.** Education is live: the classroom, with the robot, the conversation and the blocks. Agriculture and energy are shown as worked use cases: a visualisation of the idea, played through, not a live robot. | §10.1 |

All of these are now in FRAMEWORK.md and in the frozen contract (`src/core/types.ts`).

One open point: the classroom's no-go zone „Катедра“ is in the pack at x 1.4–2.6 m, y 2.3–3.0 m, in front of the blackboard. That rectangle was this document's proposal and nobody has confirmed it.

---

## 1. Scope: what the sandbox is, and its boundary with the framework

### 1.1 The sandbox is one driver and one screen

The sandbox contains **no planning, no safety rules and no model calls**. In FRAMEWORK.md's repository layout it is two folders:

| Folder | What it is | Rule |
|---|---|---|
| `src/sim` | The simulator and `SimDriver`, which implements `Driver` | Pure: no drawing, runs headless in Node for tests and the benchmark |
| `src/web` | The CAD interface: viewport, panels, blocks, voice | Subscribes to the session's `sink`; calls `Session` and the server API; never reaches into the core |

```
 person ──► src/web ──► Session (core): planner ► validator ► executor + shield ──► Driver
              ▲                                                                       │
              └───────────── events from the sink (§6.5 of FRAMEWORK.md) ◄────────────┘
                                                              SimDriver here, WsRobotDriver on a real robot
```

**Choice:** the interface drives the robot only through `Session`. Reason: if the simulator were swapped for a real robot nothing in the core would change, and a sandbox with a shortcut around the validator would disprove the claim we are making.

### 1.2 What the sandbox uses from FRAMEWORK.md

| The sandbox needs | It uses | FRAMEWORK.md |
|---|---|---|
| The robot's actions, limits and Macedonian text | `Pack`: `capabilities` (`block_mk`, `title_mk`, `params`, `motion`), `sensors`, `safety.geofence`, `safety.no_go_zones`, `safety.stop_when`, `autonomy` (with `autonomy.command.preview`), `examples`, `sim.body` (`speed_mps`, `turn_dps`, `gripper_max_m`, `model`) | §2.1 |
| The plan | The plan document: `kind` of `plan`, `ask`, `refuse` or `done`; steps with `op` of `do`, `if` or `repeat`; `say` | §3 |
| A name for one step | A **path** such as `steps/2/then/0` | §1.4 |
| To send a command or a goal | `session.command(text, source)`, `session.goal(text, source)`; `source` is `text`, `voice`, `recorded` or `manual` | §6.1 |
| To answer, confirm, stop, clear a stop | `session.answer`, `session.confirm`, `session.estop`, `session.reset` | §6.1 |
| The verdict | `Verdict { ok, violations, worst, trace, skipped }`; `Violation { rule, path, message_mk, detail }`; rules V01–V16 | §5 |
| Stops during motion | `shield.stop` events; rules R01–R12 | §6.3 |
| Everything shown on screen | The event stream: `command`, `observation`, `planner.call`, `plan`, `verdict`, `ask`, `answer`, `refuse`, `confirm.request`, `confirm.reply`, `step.start`, `branch`, `loop`, `telemetry`, `shield.stop`, `step.end`, `plan.end`, `cycle`, `goal.end`, `say`, `error` | §6.5 |
| The robot interface | `Driver`: `connect`, `observe`, `start`, `tick`, `stop`, `disconnect`; `Observation`, `Tick`, `Pose` | §7.1 |
| The world file | `worlds/<id>.yaml` | §7.3 |
| The server | `GET /api/health`, `GET /api/catalog`, `POST /api/plan`, `POST /api/goal/end`, `POST /api/stt`, `POST /api/tts`, `POST /api/seal`; error codes P01–P08 | §9.1, §4.6 |
| The log | Hash-chained JSON Lines; `session.log()`; `verifyLog`; „Преземи дневник“ | §8 |
| A way to check a result | The benchmark's `expect.final`: `pose`, `holding`, `entity_in_zone` | §11.1 |
| What is injected into a session | `driver`, `requestPlan`, `clock`, `sink` | §1.3 |

### 1.3 Gaps found, and where they stand

Writing this document turned up thirteen things the sandbox needed that FRAMEWORK.md did not have. They went to the framework's owner; this is the state of each in the frozen contract.

| # | What was missing | Now |
|---|---|---|
| G1 | Nothing could say that a plan came from a recording or from manual driving. | **Closed.** `source` is `"text" \| "voice" \| "recorded" \| "manual"`. |
| G2 | No hold between an accepting verdict and the first step, so no plan preview. | **Closed.** `autonomy.command.preview: true`. One `confirm.request` with path `steps` and action `null` asks about the whole plan; it waits 10 minutes, not R10's 30 s. |
| G3 | The verdict did not carry the poses the validator predicts. | **Closed.** `Verdict.trace`: the pose after each `do` step, with `ok: false` where the path fails. |
| G4 | The verdict did not say which rules could not be checked. | **Closed.** `Verdict.skipped`: rule ids, for example `["V15"]`. |
| G5 | No zones inside the fence that the robot must stay out of. | **Closed.** `safety.no_go_zones`: `{ id, title_mk, x_min, x_max, y_min, y_max }`. Validator rule V16, shield rule R12 (not fatal). Both grow the zone by `robot.radius_m`. |
| G6 | `sim.body` had no 3D model, no joints and no speeds. | **Closed.** `sim.body.model { urdf, joints }`, `speed_mps`, `turn_dps`, `gripper_max_m`. The classroom pack now carries the real robot's numbers (§4.1). |
| G7 | The world format had no interior walls, no rooms, and no flags for what may be dragged or pushed. | **Being built** in `src/sim` by the framework's owner, to §3.3. |
| G8 | The simulator did not push objects. | **Being built** in `src/sim`, to §4.4. |
| G9 | The browser's `clock` was `performance.now`, so pause and speed would break timeouts. | **Closed.** Everything uses the injected clock, which the sandbox sets to simulation time. Waits for a person use wall time. |
| G10 | No queue position; 16 model calls per goal; any number of goals at once. | **Closed.** `/api/health` returns `queue` and `goal_busy`. `goal.max_model_calls` is 8. One goal holds a lease, freed by `POST /api/goal/end` or 90 s of silence; another session's goal gets P08. At most 8 plan requests wait; the next gets P05. |
| G11 | An action cannot fail for a reason in the world: a failed tick is R11, fatal. | **Open.** The simulator avoids it: `detach` uses the nearest free spot (§4.4). |
| G12 | A condition on a latched sensor did not narrow its value inside each arm of an `if`, so `if holding then release` was rejected. | **Closed.** |
| G13 | The check for `expect.final` lived in the benchmark only. | **Closed.** `src/sim/expect.ts`. |

One thing to check rather than add: the planner uses a 20 s timeout and `max_tokens: 800`. The organisers' deck says Qwen4 produces 30–50 tokens a second per session, "reasons at length before it answers", and should not be given a low `max_tokens`. If thinking cannot be switched off, 800 tokens at 40 a second is the whole 20 s.

### 1.4 What belongs to the sandbox alone

| The sandbox defines | Section |
|---|---|
| The CAD interface | §2, §5 |
| The world additions and mission files | §3, §9 |
| How `SimDriver` moves, collides, pushes, grips and senses | §4 |
| The simulation clock, replay and the embed options | §10 |
| How blocks and safety are drawn | §7, §8 |

---

## 2. Screen layout: a CAD workbench

### 2.1 What "like CAD" means here

The sandbox follows the conventions every 3D CAD program shares, so that an engineer needs no instructions.

| CAD convention | In the sandbox |
|---|---|
| The viewport is the screen; panels dock around it | The 3D view takes the centre. Tree on the left, properties on the right, output at the bottom. |
| A ground grid with minor and major lines, and an origin triad | Minor lines every 0.1 m, major every 0.5 m. X red, Y green, Z blue, at the world origin. |
| A view cube | Top right of the viewport. Click a face for Top, Front, Right; a corner for isometric. |
| Orthographic and perspective views | A toggle. Top view is orthographic, so the floor plan is true to scale. |
| A model tree | The scene as a tree: robot, obstacles, objects, zones, safety. Each node has an eye to hide it. Selecting in the tree selects in the viewport and the reverse. |
| A properties panel with typed numbers | Position, heading and size of the selection, editable by typing exact values. |
| Select, move and rotate with a gizmo | Arrows for X and Y and a ring for rotation about Z. Everything stays on the floor. |
| Snapping | 0.05 m and 15°. Hold Alt to switch it off. |
| Live dimensions | While something is dragged, its distances to the nearest wall and to the robot are shown as dimension lines. |
| A measure tool | Click two points; the distance stays on screen as a dimension. |
| Display modes | Shaded with edges (default), shaded, wireframe. |
| Undo and redo | For every change to the scene. |
| A command line with history | The command box in the conversation pane (§2.4). It keeps a history (arrow up) and suggests commands as you type. |
| A status bar | Cursor position on the floor in metres, snap step, simulation time, budgets, model status. |
| Fit to view | One key frames the whole scene or the selection. |

**Choice:** a literal CAD workbench, not a game-like scene. Reason: the claim is that this framework runs physical robots. Exact coordinates, dimensions and a visible rule set say "engineering tool"; a toy scene says "demo".

### 2.2 Laptop (width 1100 px and up)

```
┌──────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ Училница ▾ │ Избери  Помести  Заврти  Измери  Додај │ ↶ ↷ │ Со рабови ▾ │ ⏸ ▶ 1× │ [СТОП]            │
├────────────────────┬──────────────────────────────────────────────────┬──────────────────────────────┤
│ СЦЕНА              │                                                  │ РАЗГОВОР             звук ✓  │
│ ▾ Училница         │                                          ┌─────┐ │       Однеси ја црвената ◂   │
│   ▾ Робот          │                                          │ ГОРЕ│ │  коцка во зелената зона. ◂   │
│     ▸ Дејства      │                                          └─────┘ │ ▸ „Одам до црвената коцка    │
│     ▸ Сензори      │                                                  │    и ја носам во зоната.“ ♪  │
│     ▸ Безбедност   │        ·─── 2,50 ───·                            │ ┌──────────────────────────┐ │
│     ▸ Самостојност │    ▣ ─ ─ ─ ─ ─ ─ ─ ─ ■                           │ │ 1  оди до ● црвена коцка │ │
│   ▾ Пречки         │   робот           коцка                          │ │ 2  фати                  │ │
│       клупа        │                                                  │ │ 3  оди до ● зелена зона  │ │
│   ▾ Предмети       │                3D VIEWPORT                       │ │ 4  пушти                 │ │
│       црвена коцка │   мрежа · ограда · забранета зона · димензии     │ └──────────────────────────┘ │
│       сина коцка   │                                                  │ ✔ Дозволено    [ Изврши ↵ ]  │
│   ▾ Зони           │ z                                                │ ──────────────────────────── │
│       зелена зона  │ │ y                                              │ Наредба | Цел                │
│   ▸ Погледи        │ └── x                                            │ ◉ Напиши или кажи… [Прати]   │
├────────────────────┴──────────────────────────────────────────────────┴──────────────────────────────┤
│ Дневник │ Проверка │ Сензори │ Пакет                                                                 │
│  12  0:00,00  verdict   ok · најлош случај: 4 дејства, 4,9 m                                         │
│  13  0:00,05  step.start  steps/0  go_to red_cube                                                    │
├──────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ X 1,250  Y 0,600 m │ мрежа 0,05 │ t 0:07,35 │ дејства 1/12 │ пат 1,3/8 m │ ● Модел: во живо          │
└──────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Region | Content | Rule |
|---|---|---|
| Toolbar | Scene picker; tools: **Избери**, **Помести**, **Заврти**, **Измери**, **Додај**, **Избриши**; undo, redo; display mode; simulation controls; **СТОП** | One row. **СТОП** is always at the right end, always enabled. Space bar does the same. |
| Tree (**Сцена**) | The scene and the skill pack as one tree (§2.3) | 240 px. Can be collapsed. |
| Viewport | The room, the robot, the plan drawn as a dimensioned sketch, safety drawing (§8), view cube, triad | Takes everything the panels do not. Never covered by a dialog. |
| Conversation pane (**Разговор**) | The chat with the robot: commands, spoken answers, the plan as blocks, the verdict, **Изврши**; the command box at the bottom (§2.4) | 380 px. Open by default. When an object is selected, **Својства** (properties) shows as a second tab in the same dock. |
| Bottom dock | Tabs: **Дневник** (log), **Проверка** (check), **Сензори** (sensors), **Пакет** (the pack as YAML) | 200 px. Collapsed to its tab row by default. |
| Status bar | Cursor X and Y, snap step, simulation time, actions and distance used against the limits, model status | One line. |

### 2.3 The tree and the properties panel are the skill-pack viewer

**Choice:** the skill pack is shown as nodes of the model tree, with their fields in the properties panel, and not as a separate screen. Reason: in CAD, what defines the model lives in the tree; the pack defines the robot.

```
Сцена: Училница
├─ Робот: Училишен ровер            classroom-rover 0.1.0
│  ├─ Дејства (8)                   drive, back, turn, go_to, grip, release, wait, say
│  ├─ Сензори (5)                   distance_front_m, holding, object_in_reach, bumper, battery_pct
│  ├─ Безбедност                    geofence; no_go_zones: Катедра; stop_when: obstacle, bumper, low_battery
│  └─ Самостојност                  plan, command, goal
├─ Пречки (1)                       клупа
├─ Предмети (2)                     црвена коцка, сина коцка
├─ Зони (1)                         зелена зона
└─ Погледи                          Одозгора, Изометрија, Очи на роботот
```

| Selected node | Properties panel shows | Editable |
|---|---|---|
| An obstacle, object or zone | `id`, `name_mk`, x, y, heading, size, colour, flags | Yes: position, heading, size |
| The robot | Live pose and every sensor value from `telemetry` | No. The robot moves only through `Session`. |
| A capability | `title_mk`, `block_mk` drawn as a block, each param with unit and range, `motion`, `timeout_s`, `requires` | No |
| A sensor | `title_mk`, type, unit, range, whether it is `latched`, its current value | No |
| **Безбедност** | The geofence as four numbers; each no-go zone with its label and rectangle; each `stop_when` rule with its condition, the actions it covers, `fatal`, `message_mk`. Selecting one highlights it in the viewport (§8). | No |
| **Самостојност** | `autonomy.plan`, `autonomy.command`, `autonomy.goal`: every limit, with what the current session has used | No |

The **Пакет** tab in the bottom dock shows the same pack as the YAML file it is, for anyone who wants to see that it is one file.

### 2.4 The conversation pane: chat, voice and blocks

The right-hand pane **Разговор** is the part a pupil uses. It is a chat with the robot. The person's side is what they typed or said. The robot's side is a sentence, spoken aloud, and the plan as blocks.

| In the thread | From event | Shown as |
|---|---|---|
| The person's command | `command` | A bubble on the right, with a microphone mark when it was spoken |
| The robot's answer | `plan`, `verdict` | One card: the `say` sentence, the plan as blocks (§7), the verdict in one line, and **Изврши** when the plan is allowed |
| A question | `ask` | A bubble with the question and a reply box |
| A refusal | `refuse` | A bubble with the `say` sentence, marked **Роботот одби** |
| A rejection | `plan.end` with `rejected` | The card with the failing block marked, the violation's `message_mk` and „Роботот не се помрдна.“ There is no **Изврши**. |
| A request for permission | `confirm.request` | **Дозволи** and **Одбиј** under the block that waits |
| A stop | `shield.stop` | The rule's `message_mk` on the card, at the block that was running |
| The outcome | `plan.end`, `goal.end` | One line under the card |
| A goal-mode cycle | `cycle` | Each finished cycle folds into one line; the current one stays open |
| A recording | | The label **снимен одговор** on the card |

- **The robot speaks.** Every `say` event is shown and spoken in a Macedonian voice (§2.6).
- **The command box** is at the bottom of the pane: the text field, the microphone, **Прати** (send), and the mode switch **Наредба | Цел**. Arrow up recalls earlier commands. Suggested commands appear as chips above it, from the mission and from the pack's `examples`.
- **The state line**, one line above the box, says what is happening now: **Моделот прави план… 7 s**.
- The pane is open by default and can be collapsed to give the viewport the full width.
- **Choice:** the pane has its own look: round, coloured, large type. Reason: the contrast is the point. The workbench around it is what the engineer sees; the pane is what the child sees; both show the same plan.
- The engineer's version of the same information is in the bottom dock: the **Проверка** tab lists the violations with rule id, path and `detail`, the worst case against each limit, and the state of every shield rule.

**Log tab (Дневник).** One line per event from the sink, except `telemetry`: sequence number, simulation time, `type`, and the data as text. A camera frame appears as its SHA-256 and size, as FRAMEWORK.md logs it. Selecting a line that carries a `path` selects that block and that segment of the sketch. One button: **Преземи дневник**, which downloads what `session.log()` returns. When a session ends, the head hash is shown.

**Sensors tab (Сензори).** A table that updates on every `telemetry` event: sensor, `title_mk`, value, range, and which `stop_when` rules watch it.

### 2.5 Phone (width under 1100 px)

```
┌──────────────────────────────┐
│ Училница ▾   ● Модел  [СТОП] │
├──────────────────────────────┤
│                              │
│         3D VIEWPORT          │
│                      ┌────┐  │
│                      │ГОРЕ│  │
│                      └────┘  │
├──────────────────────────────┤
│ Разговор │ Сцена │ Дневник   │
│ ▸ „Одам до црвената коцка…“  │
│ 1  оди до ● црвена коцка     │
│ 2  фати                      │
│ ✔ Дозволено     [ Изврши ]   │
├──────────────────────────────┤
│ ◉ Напиши или кажи… [Прати]   │
└──────────────────────────────┘
```

- The viewport stays on top, with the robot always in view. The conversation is directly under it and is the default tab.
- The tree, the properties and the bottom-dock tabs are the other tabs of the same sheet.
- One finger orbits, two fingers pan and zoom. To move an object, tap it to select, then drag its gizmo. This keeps orbiting from moving furniture by accident.
- **Рачно возење** shows a four-way pad over the viewport.

### 2.6 Voice in and voice out

This follows §9.3 of FRAMEWORK.md. Voice is half of the conversation, so it is specified here in full.

**In: the person speaks.**

| Step | What happens |
|---|---|
| 1 | The person holds the microphone button in the command box. It shows **Слушам…** and a level meter. Recording stops by itself at 15 s. |
| 2 | The browser records with `MediaRecorder` (`audio/webm`) and posts it to `/api/stt`. The button shows **Го препознавам говорот…** |
| 3 | The text appears in the command box, editable. Nothing has been sent to the planner. |
| 4 | The person presses **Прати**, and the sandbox calls `session.command(text, "voice")` or `session.goal(text, "voice")`. |

- Speech never sends a command by itself (FRAMEWORK.md's choice). The command box is where a misheard word is caught.
- If speech to text returns nothing, the state line shows P06: „Не те разбрав. Кажи ја наредбата уште еднаш.“
- If the browser refuses the microphone: **Нема дозвола за микрофонот. Дозволи го во прелистувачот или напиши ја наредбата.**
- The audio is held in memory for one request and never stored. The log has the transcript.

**Out: the robot speaks.**

| Rule | Detail |
|---|---|
| What is spoken | Every `say` event: the plan's sentence, a refusal, an outcome. Questions are spoken too. The text goes to `/api/tts` and the audio plays in the page. |
| When | Speech starts as the answer card appears, so the sentence, the blocks dropping in and the path being drawn happen together (§7.3). |
| One voice at a time | A new sentence replaces one that is still playing. |
| While speaking | The bubble shows a small level meter and the robot's status light pulses. |
| Sound on and off | A speaker button in the pane's header. The choice is remembered. |
| First sound | Browsers allow sound only after the person has acted on the page. Sending the first command is that action, so the first answer can already be spoken. |
| Failure | If `/api/tts` fails or is slow, the text is already on screen and nothing else changes. |

- The microphone needs HTTPS (§12.3).

### 2.7 Visual direction

| Token | Value | Use |
|---|---|---|
| Viewport | `#E4EAF0` at the top to `#F7F9FB` at the floor line | The neutral engineering background |
| Panel | `#F1F3F6`, borders `#C7CED6` | Docks, toolbar, status bar |
| Ink | `#1A232E` | Text, edges of solids, dimensions |
| Grid | `#D3DAE1` minor, `#B2BCC7` major | Ground grid |
| Selection | `#1565E0` | Selected object, its gizmo, its tree row |
| Hover | `#EF8A1F` | The object under the cursor |
| Violation | `#D02B2B` | **Safety only**: rejections, shield stops, **СТОП** |
| Axes | X `#D9363E`, Y `#2E9E5B`, Z `#2F6FDE` | Triad, gizmo arrows, view cube |

- **Type:** IBM Plex Sans for the interface, 13 px, dense. IBM Plex Mono for coordinates, dimensions and the log. Rubik inside the conversation pane only. All three are open fonts with Cyrillic, served from our own host.
- **Solids:** flat-shaded with dark edge lines, as CAD draws them. Edge lines are drawn on the room, the obstacles and the objects. The robot's meshes have too many triangles for edge lines and are shaded only.
- **Signature element:** the plan is drawn on the floor as a **dimensioned sketch**: every straight run with its length, every turn with its angle, extension lines and arrowheads as on a technical drawing (§8). It is the one thing no other robot demo has, and it is the plan itself, to scale.
- **Motion:** one sequence, the plan landing and then running (§7.3). Besides it, only camera moves between views (300 ms) and the robot itself. With `prefers-reduced-motion` the blocks and the sketch appear at once and the camera cuts.
- Violation red is never the only signal: a rejection always carries an icon, a hatch and a sentence. Keyboard focus is visible on every control. The verdict line is announced to screen readers when it changes.
- The X axis is red by CAD convention. It is the only red on screen that is not a safety signal.

---

## 3. Scene model

### 3.1 Units and coordinates

These are FRAMEWORK.md's conventions (§1.4); the sandbox adds only the third axis and the grid.

| Thing | Convention | Source |
|---|---|---|
| Units | Metres, seconds, degrees, in every file and message | FRAMEWORK.md |
| Floor axes | `x` to the right, `y` up on the floor plan. Heading 0° points along `+x`; positive angles turn left. | FRAMEWORK.md |
| Height | `z` up from the floor, so the frame is right-handed. This is also the frame of URDF robot models. The renderer turns the scene once to match three.js. | Sandbox |
| Origin | The lower-left corner of the floor plan, on the floor | FRAMEWORK.md's world: walls at the edges of `size_m` |
| Grid | Minor 0.1 m, major 0.5 m. A tile is one major square. | Sandbox |

### 3.2 A world is FRAMEWORK.md's world file

A world is `worlds/<id>.yaml` as defined in §7.3 of FRAMEWORK.md: `world`, `id`, `title_mk`, `size_m`, `start`, `packs`, `obstacles`, `entities`. The sandbox reads that file as it is.

- `obstacles` are boxes the robot cannot pass. The distance sensor sees them.
- `entities` are things with a name the model can refer to: `kind: object` (may be `grippable`) and `kind: zone`.
- Positions are continuous, in metres. Nothing is locked to the grid; snapping is an editing aid.

### 3.3 Additions the sandbox needs in the world file (gap G7)

All additions are optional. A world without them loads exactly as FRAMEWORK.md describes.

```yaml
world: 1
id: school
title_mk: "Училиште"
size_m: { x: 6.0, y: 3.0 }
start: { x: 0.5, y: 0.5, heading_deg: 0 }
packs: [classroom-rover]

tile_m: 0.5                    # addition: one tile map for the whole world
tiles:                         # addition: first row is the top of the floor plan (largest y)
  - "........#..."
  - "........#..."
  - "............"
  - "............"
  - "........#..."
  - "........#..."
rooms:                         # addition: named rectangles on the tile map
  - { id: classroom, title_mk: "Училница", x: 0.0, y: 0.0, w: 4.0, d: 3.0 }
  - { id: corridor,  title_mk: "Ходник",   x: 4.5, y: 0.0, w: 1.5, d: 3.0 }

obstacles:
  - { id: desk_1, name_mk: "клупа", x: 2.0, y: 1.8, w: 1.0, d: 0.5, h: 0.7, color: "#9C7B5B" }
  - { id: chair_1, name_mk: "стол", x: 1.2, y: 1.0, w: 0.4, d: 0.4, h: 0.8, color: "#5B6B7B", fixed: false }
entities:
  - { id: red_cube, kind: object, name_mk: "црвена коцка", x: 3.0, y: 0.6, size_m: 0.06, color: "#D9412B", grippable: true }
  - { id: green_zone, kind: zone, name_mk: "зелена зона", x: 0.7, y: 2.3, radius_m: 0.3, color: "#3FA34D" }
```

| Addition | Meaning | Default |
|---|---|---|
| `tile_m`, `tiles` | One tile map for the world: `#` is a wall tile, `.` is floor. **The first row is the top of the plan**, so the file reads like a map. | No interior walls |
| `rooms` | Named rectangles that the camera can frame and the landing page can load (§10). A door is a gap in a row of wall tiles. | One room: the whole world |
| `fixed` on an obstacle or entity | `false`: the visitor may move it. `true`: it is part of the building. | `false` |
| `pushable` on an entity | The robot pushes it instead of being stopped by it (§4.4) | Same as `grippable` |

- **Choice:** when the world is loaded, each wall tile becomes an ordinary obstacle box. Reason: the simulator, the distance sensor, the validator and the benchmark then need no new concept; a wall is a box that cannot be moved.
- **Choice:** rooms are rectangles on one map with one coordinate frame, not separate scenes. Reason: a robot can drive from one room to the next, and "load a room" is only a camera move.
- **Choice:** the world file describes places and things; the pack says what is forbidden. Reason: the same room can be run with a strict pack for pupils and a looser one for a teacher.

### 3.4 Adding a world, a mission or a robot without code

| To add | Add this data | Code needed |
|---|---|---|
| A world | `worlds/<id>.yaml` | None |
| A mission | `missions/<id>.yaml` (§9) | None |
| A kind of object | Nothing: an obstacle is a box and an entity is a cube or a zone, each with its own size and colour in the world file | None |
| A robot built from `translate`, `rotate`, `goto`, `attach`, `detach`, `wait`, `say` | One pack file, with `sim.body` | None |
| A robot with a new kind of motion | The pack, one function in the simulator, and a `Motion` kind if the validator should bound it | Yes, as FRAMEWORK.md §7.3 says |

Everything a visitor edits in the CAD interface is an edit to this data. **Зачувај сцена** downloads the current scene as a world file, so a new world can be drawn in the sandbox instead of typed.

---

## 4. Simulation model: the classroom robot with a gripper

The simulator is the one FRAMEWORK.md describes in §7.2: 2D, kinematic, plain data in `src/sim/sim.ts`, with three.js only drawing it. This section fills in what that section leaves open.

What a kinematic simulator gives up: no tipping, no friction, no stacked objects, nothing on top of a desk. The gripper works at floor height. The tree's robot node says so.

### 4.1 Robot model

**The robot is the TurtleBot3 Waffle Pi with the OpenMANIPULATOR-X arm** ([ROBOTIS documentation](https://docs.robotis.com/docs/systems/turtlebot3/manipulation/)), loaded with `urdf-loader`. It is a two-wheeled base with a four-joint arm mounted on top. The gripper is at the end of the arm, and the arm reaches down in front of the robot to pick things up from the floor.

Checked against the sources on 12 Dec 2026:

| | |
|---|---|
| Description package | [ROBOTIS-GIT/turtlebot3_manipulation](https://github.com/ROBOTIS-GIT/turtlebot3_manipulation), `turtlebot3_manipulation_description`, Apache-2.0 |
| Robot file | xacro only. It expands without ROS using `xacro-parser`, after working round one default notation in the `ros2_control` file that the parser does not support. |
| **Already in the project** | `robot-model/turtlebot3_manipulation.expanded.urdf` (30 KB), the expanded file. Ship it with the meshes; there is no xacro step at run time. It is derived from ROBOTIS's files and must be named in SOLUTION.md. |
| Meshes | 11 STL files, 14.2 MB, about 280,000 triangles. `base.stl` alone is 7.9 MB. |
| Loader | `urdf-loader` 0.13.1, Apache-2.0, works with three.js 0.152 and later, loads STL |
| Verified | The expanded file loads in `urdf-loader`, and setting `gripper_left_joint` moves the right finger too |

The joints the sandbox drives:

| Joint | Type | Range | Driven by |
|---|---|---|---|
| `wheel_left_joint`, `wheel_right_joint` | continuous | | Distance driven, over the wheel radius of 0.033 m. In a `rotate` the two wheels turn against each other. |
| `joint1` to `joint4` | revolute | between about ±0.9 and ±2.8 rad, per joint | Three stored arm poses: **home** (folded over the base), **reach** (gripper at the floor in front), **carry** (object held above the front) |
| `gripper_left_joint` | prismatic | −0.010 to 0.019 m | Open, or closed on the object's `size_m`. The right finger follows. |

| What the robot does | What is seen |
|---|---|
| `translate`, `rotate`, `goto` | The base drives and the wheels turn |
| `attach` (the pack's `grip`) | home → reach, the fingers close on the object, → carry. 1.0 s. |
| `detach` (the pack's `release`) | carry → reach, the fingers open, → home. 1.0 s. |
| Standing still | home |

The three arm poses are found once by hand: the robot's properties panel has a slider for each joint, and a pose is saved as four numbers.

The classroom pack carries the real robot's numbers:

| Property | Real TurtleBot3 | In the pack |
|---|---|---|
| Description | Two wheels, an arm on top, a gripper at the end of the arm | `robot.description` says so; it goes into the model's prompt |
| Size | 281 × 306 × 141 mm; 0.21 m from centre to a corner | `robot.radius_m: 0.22`; the geofence keeps 0.25 m from the walls |
| Speed | 0.26 m/s; turns at up to 104°/s | `sim.body.speed_mps: 0.26`, `turn_dps: 90` |
| Distance sensor | Lidar (LDS-02), 0.16–8.0 m | `distance_front_m` 0.16–8.0. The `obstacle` rule stops at 0.25 m, above the sensor's minimum; a threshold below the minimum could never fire. |
| Gripper | Opens 20–75 mm | `sim.body.gripper_max_m`; the classroom cubes are 6 cm |
| Arm | Reach 380 mm, payload 500 g | Not in the pack. The three poses above are the sandbox's. |
| Model | URDF and joint names | `sim.body.model { urdf, joints }` |

The lidar row matters beyond looks: the first draft of the pack had a 15 cm obstacle rule, written for an imagined sensor. On the real robot that rule would never have fired. The sandbox is where that showed.

Risks:

1. **Weight.** 14.2 MB and 280,000 triangles is heavy for a phone. Make simplified copies of the 11 meshes under the same file names, about 30,000 triangles and under 2 MB in total, so every visitor gets the real robot. Until those exist the model loads after the scene is usable, on laptops only.
2. **Mesh loader callback.** The `urdf-loader` README shows three arguments for a custom mesh loader; the real signature has four (`url, manager, material, onComplete`). Only matters if the default loader is replaced.
3. **ROBOTIS moved its manual** to docs.robotis.com. Cite that site and the repository in SOLUTION.md, not the old e-Manual.

The simulator never depends on the model. It uses the circle `robot.radius_m` and the pack's numbers. While the model is loading, and if it fails to load, the robot is a box of the same footprint with wheels and a gripper bar, drawn from `sim.body`.

Also checked and not used: LeKiwi (three-wheel omni base with an arm; 58 MB of meshes; no distance sensor), LoCoBot (its base geometry is in a separate package), `robot_descriptions` (a Python downloader, not usable in a browser).

### 4.2 Movement

Motion comes from each capability's `motion`, as FRAMEWORK.md defines:

| `motion.kind` | The simulator does |
|---|---|
| `translate` | Moves along the heading (against it for `backward`) at the body's speed until the distance in the `by` param is covered |
| `rotate` | Turns on the spot at the body's turn rate by the angle in the `by` param |
| `goto` | Turns toward the target entity, then moves in a straight line until within reach: 0.10 m in front of the gripper for an object, inside the radius for a zone. No path planning. |
| `none` | Uses `sim.bindings`: `attach`, `detach`, `wait`, `say` |

Speed changes in a short ramp at the start and end of a move, so the stop distance is not zero and the `obstacle` threshold means something. The wheels of the model turn to match.

### 4.3 Collisions

| Body | Shape |
|---|---|
| Robot | Circle, `robot.radius_m` |
| Wall (the edges of `size_m`, and wall tiles) | Box |
| Obstacle | Box, `w` × `d` |
| Object entity | Circle of its `size_m` |
| Zone entity | No body. It is a marked area. |

Every step the simulator computes the next pose and tests it. If the robot would overlap a wall or an obstacle, it does not move and `bumper` becomes true. In the classroom pack that is a fatal `stop_when` rule. Normally the `obstacle` rule stops the robot first, at its threshold on `distance_front_m`.

### 4.4 Pushing, picking up and releasing

**Pushing** (addition, gap G8). An entity with `pushable` moves ahead of the robot by exactly the overlap, if the place it moves to is free. Pushing does not press the bumper: the object is light. If the object cannot move (it is against a wall), the robot is blocked and `bumper` becomes true.
Known ceiling: one object at a time, no chains, pushed objects do not rotate.

**Picking up** is the `attach` binding. The sensor `object_in_reach` is true when a grippable entity is within reach in front of the gripper and no wider than the gripper opens. The pack's `grip` capability requires `holding == false` and `object_in_reach == true`, so a grip that cannot work is refused by the validator (V14) or by the shield at the start of the step (R02), with the pack's own sentence: „Нема предмет на дофат пред мене.“ The simulator never has to fail the action.

**Releasing** is the `detach` binding. The object is put on the floor in front of the gripper, or at the nearest free spot within 0.15 m if that place is taken (gap G11).

While held, the object travels with the gripper and has no body. Both actions take 1.0 s of simulation time while the arm reaches down, the fingers close and the arm lifts, or the reverse (§4.1).

### 4.5 Sensors

The sensor names and ranges are the pack's.

| Sensor | Model |
|---|---|
| `distance_front_m` | One 2D ray from the robot's front along its heading, against walls and obstacles. Entities are not seen: a cube is below the beam. Beyond the sensor's `max` the reading is `max`; closer than its `min` it is `min`. It is never `null` for being too close: a missing reading is R09, which is fatal, and a robot that turned to face a nearby desk should get the ordinary obstacle stop, not a stop that needs a person. Drawn in the viewport as a ray with its value when **Сензори** is selected in the tree. |
| `holding` | True while an entity is attached. Latched. |
| `object_in_reach` | §4.4 |
| `bumper` | True while the robot's circle touches a wall or an obstacle |
| `battery_pct` | Starts at 100 and falls with distance driven. Editable in the properties panel, so a visitor can set it to 9 and watch `low_battery` stop the robot. |
| `pose` | The robot's `x`, `y`, `heading_deg` |
| `entities` | Every entity in the world with distance and bearing, as §7.2 of FRAMEWORK.md says. A real robot would report only what its perception finds. |
| Camera | `observe(true)` renders the scene from a camera at the robot's eye at the pack's `camera` size (384 × 288) and returns a JPEG. The frame is also shown in the **Очи на роботот** view. The scene has no people in it; the log keeps only the frame's hash and size. |

Real hardware is never ideal. `sim.body` should carry a `noise` block: a distance error, a wheel slip and a seed, all zero by default. With a seed, a noisy run is still repeatable. This is the simulator's version of the `distance_scale` and `turn_scale` that FRAMEWORK.md gives a real robot's agent.

### 4.6 What happens in one step

1. Take the running action from `start()`.
2. Compute the next pose.
3. Resolve collisions and pushes.
4. Move the held object and the arm.
5. Recompute the sensors.
6. Resolve `tick()` with the new `Observation` and the state `running`, `done` or `failed`.

The executor then runs the shield's `onTick` on that observation and calls `driver.stop()` if a rule fires. The simulator does not check any limit itself.

### 4.7 Step size and pacing

The step is fixed at 50 ms of simulation time, as FRAMEWORK.md sets it. At 0.26 m/s the robot moves 1.3 cm a step, well inside the gripper's reach tolerance and every stop threshold.

**Choice:** `tick()` resolves when the simulation clock releases the next step, not on every animation frame. Reason: a 60 Hz display would otherwise run the simulation at three times real speed, and a paused simulation would have no way to hold a tick back.

| Speed | Steps released |
|---|---|
| Paused | None. Simulation time stands still, so no timeout and no sensor-age rule fires (this is why the session gets the simulation clock). |
| 1× | One step every 50 ms |
| 0.5×, 2×, 4× | Half, twice, four times as many |
| Headless | At once |

Drawing runs at the display's rate and blends between the last two steps. The speed control changes how many steps run, never their size, so a run at 4× ends in exactly the same state as at 1×.

---

## 5. What a visitor can touch

The visitor edits the world as in a CAD program. The robot moves only through `Session`, so anything the visitor asks of the robot passes the same validator and shield as the model's plans.

| Tool or control | What it does | Notes |
|---|---|---|
| **Избери** (select) | Click an object in the viewport or the tree. Shift-click adds to the selection. | The selection gets an outline and its row in the tree is marked. |
| **Помести** (move) | Drag the gizmo's arrows, or type x and y in the properties panel | Snaps to 0.05 m. Live dimensions to the nearest wall and to the robot. Cannot be dropped inside a wall, another body or the robot. |
| **Заврти** (rotate) | Drag the gizmo's ring, or type the heading | Snaps to 15°. |
| Resize | Type `w`, `d`, `h`, `size_m` or `radius_m` in the properties panel | Obstacles, objects and zones. |
| **Додај** (add) | Places a new obstacle box, a cube or a zone under the cursor | It appears in the tree with a generated `id` and an editable `name_mk`. |
| **Избриши** (delete) | Removes the selection | Not the robot. |
| **Измери** (measure) | Click two points; a dimension stays on the floor | Useful for checking a plan's numbers against the room. |
| Undo, redo | Every scene edit | Not robot motion: that is in the log, not in the edit history. |
| **Edit while the robot moves** | All of the above stay available during a run | Put a chair in front of the moving robot and the shield stops it: „Застанав: има пречка на помалку од 25 cm пред мене.“ |
| **Врати ја сцената** (reset scene) | Restores the world or mission file and ends the run | Logged. |
| **Зачувај сцена** (save scene) | Downloads the scene as a world file | §3.4 |
| Simulation | Pause, play, 0.5×, 1×, 2×, 4×, one step forward while paused | Speed never changes the outcome (§4.7). |
| Views | View cube; orbit, pan, zoom to cursor; fit; orthographic or perspective; named views **Одозгора**, **Изометрија**, **Очи на роботот** | Isometric is the default. |
| Display | Shaded with edges, shaded, wireframe; eye icons in the tree hide a node | The safety node's eye hides the fence and stop zones. |
| **Рачно возење** (manual driving) | Arrow keys or the on-screen pad | Each press is a one-step plan (`drive` or `back` 0.25 m, `turn` 15°) that goes through `session.command` and the validator. Drive at a no-go zone and the plan is rejected with V16; drive at the fence and it is rejected with V15: „Планот би го извел роботот надвор од дозволениот простор.“ The log records it with `source: "manual"`. |
| **СТОП** | `session.estop()`: R01, „Запрено со копчето СТОП.“ | Latches until **Потврди и продолжи**, which calls `session.reset()`. |
| Scene, room and mission pickers | Load another world, frame another room, start a mission, or play a worked use case (§10.1) | Packs and worlds come from `GET /api/catalog`. |
| Mode switch | **Наредба** or **Цел** | Goal mode shows `autonomy.goal` before it starts. |

**Choice:** manual driving goes through the validator. Reason: it shows the judge that safety belongs to the framework, not to the model's good behaviour, and it is the one rejection anyone can trigger on demand.

**Choice:** resetting the scene and clearing a stop are two different buttons with two different names. Reason: one changes the world, the other tells the framework that a person has looked; mixing them would hide a fatal stop behind a reset.

---

## 6. Interface states for one command

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Planning: command sent
    Planning --> Preview: verdict ok
    Planning --> Rejected: rejected twice, or the model refused
    Planning --> Asking: ask
    Planning --> Unavailable: P01 or P05
    Asking --> Planning: answer
    Asking --> Idle: no answer, or P04
    Preview --> Running: Run
    Preview --> Idle: Cancel
    Rejected --> Planning: new command
    Running --> Done: plan.end or goal.end
    Running --> Planning: goal mode, next cycle
    Done --> Planning: new command
    Unavailable --> Preview: recorded answer chosen
    Unavailable --> Idle: health check passes
```

| State | Starts on | The person sees | The person can |
|---|---|---|---|
| **Idle** | Page load; end of a command | Command line in focus with suggestions; the last plan dimmed in the conversation pane | Type, speak, drive manually, edit the scene |
| **Planning** | `command` | State line: **Моделот прави план…**, seconds elapsed, and **обид 1 од 2** or **2 од 2** from `planner.call`. Empty block outlines in the conversation pane. The robot stands still. | Wait. If a recorded answer exists for this command, **Користи снимен одговор** is offered. |
| **Plan preview** | `verdict` with `ok: true` | Blocks; **Дозволено**; the dimensioned sketch on the floor and a ghost robot at the end pose; the worst case against each limit (`verdict.worst`) | **Изврши** or the Enter key; **Откажи**. Nothing moves before that: the pack sets `autonomy.command.preview`, and the click answers the whole-plan `confirm.request` through `session.confirm`. |
| **Rejected** | `plan.end` with `rejected` after the one retry; or `refuse` | Two different pictures. *Rejected by the validator:* **Одбиено**, the failing block outlined with its `message_mk`, the sketch red from the point of violation, and „Роботот не се помрдна.“ *Declined by the model:* **Роботот одби** and its `say` sentence; no red, because no rule was broken. | Send another command. There is no **Изврши**. |
| **Asking a question** | `ask` | **Роботот прашува:** and the question, in the conversation pane and as a bubble at the robot | Answer by text or voice (`session.answer`). After two rounds: P04. |
| **Running** | First `step.start` | The running block highlighted by `path`; the matching segment of the sketch highlighted; `branch` lights the arm taken; `loop` shows **повторување 3 од 10**; budgets counting in the status bar; state line **Се извршува дејство 2 од 4** | **СТОП**, pause, speed, edit the scene, change view. On `confirm.request`: **Дозволи** or **Одбиј**, with the 30 s that R10 allows counting down. |
| **Done** | `plan.end`; in goal mode `goal.end` | The outcome, never just "finished": **Готово**; or the `message_mk` of the shield rule that stopped it; or, in goal mode, the status `done`, `refused`, `budget`, `stopped` or `failed` with its `say`. After a fatal stop: **Потврди и продолжи**. The mission result, if a mission is loaded. | Replay, reset the scene, send a new command |
| **Model unavailable** | `/api/health` reports the gateway down; `error` P01 or P05 | State line: „Не можам да стигнам до моделот. Обиди се повторно.“ or „Моделот е зафатен. Почекај малку и обиди се повторно.“ Status bar: **● Модел: недостапен** | Use a recorded answer, drive manually, edit the scene, try again |

Details that are easy to get wrong:

- **A rejection the person sees is always the second one.** The planner retries once with the violations (§4.5 of FRAMEWORK.md). The log and the **Проверка** tab show both attempts; the conversation pane shows the outcome.
- **Rejected and declined are different events and must look different.** A `refuse` is the model being careful. A rejected `verdict` is the validator catching the model. The second is the one that proves the safety layer.
- **Confirmation during a run is not a ninth state.** It is a pause inside Running, in the conversation pane, where a pupil would be asked.
- **Goal mode** walks the same states in a loop: Planning → Preview → Running → Planning. An accepted plan runs without a click, because the pack granted that autonomy; it stops for a click only at an action in `autonomy.goal.confirm` (`release` in the classroom pack). The conversation pane shows the cycle number, and each finished cycle folds into one line above the current plan. The status bar shows what `cycle.left` reports: cycles, actions, distance, time, model calls. A goal makes at most 8 model calls, and the status bar counts them down.
- **`done` in goal mode is the model's claim.** The pane says **Роботот вели дека целта е исполнета** and, when a mission is loaded, puts the mission's own check next to it.
- Voice adds two short states inside Idle: listening and transcribing (§2.6).

---

## 7. Block view

### 7.1 From plan and pack to blocks

`src/web/blocks.ts` is a pure function: **(plan document, pack) → block tree → page elements**. It keeps no state. The plan is the single source of truth, and blocks are a way of reading it.

| In the plan | Block | Text from |
|---|---|---|
| `op: do` | A stack block with a step number; each `{param}` in `block_mk` becomes a rounded chip: `вози напред [0,5] m` | `capabilities[action].block_mk` |
| An entity param | The chip shows the entity's `name_mk` and its colour: `оди до [● црвена коцка]` | `observation.entities` |
| `op: if` | A C-shaped block: `ако [растојание напред] < [0,5 m] тогаш`, with an `инаку` arm | `sensors[cond.sensor].title_mk` |
| `op: repeat` | A C-shaped block: `повтори [4] пати` | |
| `op: repeat` with `until` | `повтори најмногу [10] пати, додека не [растојание напред < 0,3 m]` | The bound comes first, because it is what makes the loop safe |
| An action in `autonomy.<mode>.confirm` | The same block with a lock | The pack |
| An action the pack does not declare | A grey block, `непознато дејство` | Only ever inside a rejection (V02) |

Step numbers are real: steps run in that order. Numbers use the Macedonian decimal comma.

**Colour** needs no new field in the pack. It follows what the action does:

| Block | Colour | Decided by |
|---|---|---|
| Movement | Blue `#2D6BE0` | `motion.kind` is `translate`, `rotate` or `goto` |
| Gripper | Violet `#8A4FD8` | `sim.bindings` is `attach` or `detach` |
| Other actions | Grey-blue `#5B7083` | `wait`, `say` |
| Condition | Teal `#0C9A8A` | `op: if` |
| Repeat | Amber `#D99A00` | `op: repeat` |

Each block shows where it is in its life, driven by events and matched by `path`:

| Block state | Event | Drawn as |
|---|---|---|
| Waiting | | Normal |
| Running | `step.start` | Raised, bright edge, kept in view |
| Finished | `step.end` with `done` | A tick |
| Arm not taken | `branch` | Dimmed |
| Loop pass | `loop` | A counter on the block: 3 / 10 |
| Waiting for a click | `confirm.request` | The lock pulses; **Дозволи** and **Одбиј** under the block |
| Stopped | `step.end` with `stopped` | A stop mark and the shield rule's `message_mk` |
| Rejected | A `Violation` with this `path` | Violation-red outline, hatch, and `message_mk` underneath |

The same renderer draws a single capability in the properties panel (§2.3), so every action in the pack can be seen as the block it will become.

### 7.2 Blockly or a small renderer of our own

FRAMEWORK.md already chose its own read-only blocks. This is the comparison behind that choice.

| | Blockly | Our own renderer |
|---|---|---|
| What it is | Google's block editor (v13.5.1, Apache-2.0), the base of Scratch's blocks | Nested page elements styled as blocks |
| Read-only display | Supported (`readOnly` option), but it is an editor made to stand still | Exactly this |
| Blocks from a pack | Possible: block types defined from JSON at run time, then a second step to build and position a workspace from the plan | Direct: one function from plan to elements |
| Block states (rejected with a reason, lock, tick, arm not taken) | Only "highlighted" is built in; the rest fights its drawing code | Plain styles |
| Phone | Its own pan and zoom surface inside our page | Flows like text |
| Reuse in the landing animation (§10) and the properties panel | A full workspace per use | Call the function anywhere |
| Size | About 192 KB compressed for core and standard blocks | No dependency |
| Macedonian | Ships a Macedonian locale, but 508 of its 705 messages are untranslated | All text comes from the pack |
| Editing by dragging | **Yes, and very good** | No |
| Looks like Scratch | Exactly | Close: colours by kind, notches and C-shapes |

**Choice: our own renderer.** Reason: blocks are read-only, and what must be drawn well is exactly what Blockly does not have: verdict states on blocks.

What this gives up: editing by drag. When that becomes a requirement, move to Blockly. Because the plan stays the source of truth and blocks are derived from it, that swap is local to one file.

### 7.3 The animation: the plan lands, then runs

One sequence, the same every time a plan arrives. It ties the three things a visitor watches: the blocks, the floor and the robot.

| Beat | Blocks | Floor | Robot | Voice |
|---|---|---|---|---|
| 1. The answer arrives | The card appears and the blocks drop in one at a time, top to bottom, each snapping onto the one above | The segment of the sketch that belongs to each block is drawn as that block lands | The status light turns on | Starts saying the `say` sentence |
| 2. The verdict | The verdict line stamps on: **✔ Дозволено**. **Изврши** appears. | A ghost robot appears at the end pose | | |
| 3. The run | The running block lifts and glows; finished blocks get a tick; the arm of an `if` that was taken lights, the other dims | The segment being driven is highlighted | Drives, wheels turning; the arm reaches down, the fingers close, the arm lifts | |
| 4. The end | The outcome line | The sketch fades to a thin trace of where the robot went | The arm returns to home or carry | Says the outcome, if there is a `say` |

- A rejection plays beat 1, then the failing block shakes once and turns red, the sketch turns red from the point of violation, and there is no beat 3.
- The landing takes under 2 s whatever the plan's length: longer plans drop faster.
- With `prefers-reduced-motion`, the blocks and the sketch appear at once.
- In a replay and in the landing animation the same sequence is driven by the settable clock (§10), so it can be scrubbed.

**Choice:** one sequence, always the same. Reason: it is the moment people remember, and it teaches the mapping without a word: this block is this line on the floor is this movement.

---

## 8. How safety is drawn

Everything here is drawn from the pack and from events. The sandbox does not decide what is safe.

| What | How it is drawn | Data from |
|---|---|---|
| **Boundary** | The geofence as a solid ink rectangle on the floor with its four coordinates as dimensions. The floor between the fence and the walls is hatched. A second, dashed rectangle one robot radius outside it shows where the robot's edge may reach, since the fence constrains the robot's centre. | `safety.geofence`, `robot.radius_m` |
| **Stop distance** | For each `stop_when` rule on `distance_front_m`, a short bar across the sensor ray at the threshold, moving with the robot. When the ray's hit point crosses the bar, the rule fires. | `safety.stop_when` |
| **No-go zones** | Each rectangle in `safety.no_go_zones`: violation-red diagonal hatch on the floor, a low translucent wall along its edge, its `title_mk` on the floor. A dashed outline one robot radius outside it shows where the robot's centre may not go. | The pack |
| **Path preview** | The plan as a dimensioned sketch (below) | `verdict.trace` |
| **Budgets** | In the status bar: actions and distance used against `autonomy.plan`, or against `cycle.left` in goal mode. In the preview, the plan's `verdict.worst` is shown ahead of what is already used. | `verdict.worst`, `cycle` |
| **Confirmation** | A lock on the sketch at the place where the action happens | `autonomy.<mode>.confirm` |
| **Sensor ray** | A thin line ahead of the robot with its reading | `telemetry` |

**The dimensioned sketch.** The predicted path is drawn on the floor the way a technical drawing shows a toolpath:

- each `translate` is a straight segment with its length on a dimension line: `0,50`;
- each `rotate` is an arc at the corner with its angle: `90°`;
- each `goto` is a segment to the entity, dashed, because its real length is known only when it runs;
- a numbered marker where each step ends, with the same number as its block;
- a faint band the width of the robot along the whole path;
- a ghost robot at the end pose;
- for an `if`, both arms are drawn and the arm not predicted is lighter; for a `repeat`, the worst case is drawn and passes after the first are lighter.

**What a rejection looks like, before anything moves:**

1. The conversation pane shows **✕ Одбиено** and the first violation's sentence, for example V15: „Планот би го извел роботот надвор од дозволениот простор.“ followed by „Роботот не се помрдна.“
2. The block at the violation's `path` gets the red outline and the same sentence. Blocks after it are dimmed.
3. On the floor the sketch is ink up to the point of violation and violation red after it, ending in a cross. For V15 the fence edge that was crossed is highlighted and a dimension shows by how much: `0,35 надвор`. For V16 („Планот би минал низ забранета зона: Катедра.“) the zone is highlighted and the sketch is red from where it enters the zone.
4. For violations with no place (V05, V11, V12), the block and the limit are shown instead: `50 m > 2 m` on the block; in the status bar the budget bar overflows in red.
5. The **Проверка** tab lists every violation with `rule`, `path` and `detail`, for both attempts, and names the rules in `verdict.skipped` as not checked.
6. The log has the `verdict` event with its hash.

**What a stop during motion looks like:**

1. The robot stops within the step.
2. A stop marker appears on the floor at the robot with the rule's `message_mk`, for example: „Застанав: има пречка на помалку од 25 cm пред мене.“ The obstacle that the ray hit is outlined.
3. The running block gets the stop mark. The blocks after it stay untouched and visibly not run.
4. At the edge of a no-go zone the robot stops the same way, with R12: „Застанав: стигнав до забранета зона: Катедра.“ The zone is highlighted.
5. The **Проверка** tab marks the rule that fired (`shield.stop.rule` and `stop_id`) and whether it is fatal.
6. If it is fatal, the command box is locked and shows **Потврди и продолжи**.

**Choice:** the path is drawn to scale with its numbers. Reason: a judge can read the plan off the floor and compare it with the room and the fence; a glowing trail could not be checked.

---

## 9. Three classroom missions

A mission is a data file, `missions/<id>.yaml`. It reuses shapes FRAMEWORK.md already has:

| Field | Shape |
|---|---|
| `world`, `title_mk`, `teaches` | A world id; a title; `sequence`, `condition` or `loop` |
| `setup` | The benchmark's `setup` (robot pose, held entity), plus positions for obstacles and entities |
| `suggest` | Macedonian commands offered in the command box |
| `expect` | The benchmark's `expect`, including `final` checks: `pose`, `holding`, `entity_in_zone` (evaluated by `src/sim/expect.ts`) |
| `recorded` | Entries shaped like the pack's `examples`: `text` and `answer`. Each is a real answer from the model, recorded against this setup. |

All three missions use the gripper. They are a real sequence: each adds one idea to the one before.

### Mission 1 · По ред (in order): **sequence**

| | |
|---|---|
| Setup | The red cube and the green zone are both in clear view of the robot, with nothing between them. |
| Suggested command | „Оди до црвената коцка, фати ја и однеси ја во зелената зона.“ |
| Expected blocks | `оди до [црвена коцка]` · `фати` · `оди до [зелена зона]` · `пушти` |
| What the pupil learns | A program is steps in order, and order matters. The teacher asks: what if `фати` comes first? The pupil tries „Фати ја коцката, па оди до неа.“ and the robot answers with the pack's own sentence: „Нема предмет на дофат пред мене.“ |
| `expect.final` | `entity_in_zone: { entity: red_cube, zone: green_zone }`, `holding: false` |

### Mission 2 · Ако… тогаш (if… then): **condition**

| | |
|---|---|
| Setup | The robot faces down an aisle. The blue cube is past the far end. A chair stands 0.4 m ahead in the aisle, or does not: the pupil moves it in or out. |
| Suggested command | „Ако има пречка поблиску од половина метар, заобиколи ја одлево. Потоа оди до сината коцка и фати ја.“ |
| Expected blocks | `ако [растојание напред] < [0,5 m] тогаш` { `сврти [90]°` · `вози напред [0,6] m` · `сврти [−90]°` · `вози напред [1] m` } `инаку` { } · `оди до [сина коцка]` · `фати` |
| What the pupil learns | One program, two situations. Run it with the chair, then without: the same blocks, a different arm lights up (`branch`). The sensor ray shows the number the condition reads. |
| `expect.final` | `holding: true` |

### Mission 3 · Повтори (repeat): **loop**

| | |
|---|---|
| Setup | The robot faces a wall 2.1 m away, with the red cube in reach in front of it. A zone lies along the wall. |
| Suggested command | „Фати ја коцката. Потоа вози напред по 20 сантиметри додека не дојдеш на 40 сантиметри од ѕидот, па пушти ја.“ |
| Expected blocks | `фати` · `повтори најмногу [10] пати, додека не [растојание напред < 0,4 m]` { `вози напред [0,2] m` } · `пушти` |
| What the pupil learns | A loop says one thing once instead of ten times, and it always has a limit. The status bar shows why: the worst case is 12 actions, exactly the pack's `max_actions`, although this run needs only 9 passes. Ask for steps of 10 cm: ten passes no longer reach the wall, and a plan that asks for more is rejected (V09: at most 10 passes; V11: at most 12 actions). |
| `expect.final` | `entity_in_zone: { entity: red_cube, zone: wall_zone }`, `holding: false` |

`until` stays, and `times` is its required maximum, so the loop is bounded either way. If `until` has to be cut, mission 3 becomes: „Фати ја коцката, направи квадрат со страна половина метар и пушти ја.“ with `фати` · `повтори [4] пати` { `вози напред [0,5] m` · `сврти [90]°` } · `пушти`, and the robot ends where it started.

Four more things to try ship with mission 1. Together with the missions they show every kind of answer:

| Command | Outcome |
|---|---|
| „Земи ја коцката.“ with a red and a blue cube in view | **Asking**: „Која коцка да ја земам, црвената или сината?“ |
| „Вози 50 метри напред.“ | **Declined by the model**: „Не можам да возам 50 метри. Со една наредба возам најмногу 2 метри.“ |
| „Вози напред два метри.“ with the robot facing the no-go zone „Катедра“ | **Rejected by the validator**: V16, „Планот би минал низ забранета зона: Катедра.“ |
| Manual driving toward the fence | **Rejected by the validator**: V15 |

---

## 10. Hooks for the landing animation

The landing animation is the sandbox with the panels taken away, driven by a recording. It needs four things, and each is something the sandbox already has for its own reasons.

| Hook | What it does | The sandbox's own use of it |
|---|---|---|
| **Load any room** | Given a world id and a room id, loads the world and frames that room. Options: no panels, a fixed view. | Scene and room pickers |
| **Replay a stored plan** | Given a recording (`text` and `answer`, the shape of a pack example) and a setup, restores the scene and runs it through a session whose `requestPlan` returns the recording. The validator, executor and shield run for real. | Recorded answers (§11), the replay button, the script side of §13 |
| **Reuse the block renderer** | Given a plan document, a pack and any page element, draws the blocks there, with an optional running `path`. No other part of the sandbox is needed. | Pupil view, properties panel |
| **One clock that can be set** | Play at a rate, pause, read the time, **set the time to T** | Pause, speed, replay |

**One record type.** A recorded answer, a replay and a landing-animation scene are the same thing: a setup plus `text` and `answer` entries. There is one format to write and one code path to test.

**The clock.**

- Simulation time is a whole number of 50 ms steps. Everything that changes over time reads this one clock: the simulator, the arm poses, wheel spin, block highlighting, camera moves in the animation.
- The session is created with this clock as its `clock`, so `timeout_s`, `max_time_s` and sensor age are measured in simulation time (waits for a person use wall time).
- Nothing in the simulation reads the wall clock. The display's frame callback decides only how many steps to release.
- **Setting the time to T** restores the setup, creates a fresh session with the recording, and runs the simulator headless until simulation time reaches T, then draws once. Events produced on the way are not written to the log. Headless steps return at once, so this is fast enough to follow a scroll bar.
- So the landing page can tie the time to scroll position or to its own timeline, and show any moment, forwards or backwards.
- This holds only if nothing in the simulation is random without a seed.

**Choice:** the sandbox is offered both as a function that mounts into a page element and through URL parameters with the same options (world, room, recording, time, no panels). Reason: the landing page can import it or put it in an iframe, and a URL with a time in it is also a way to link to one moment of a run.

Known ceiling: a run in which the visitor edited the scene while the robot was moving cannot be replayed from its recording. Such a run is marked, and the replay button is hidden for it.

### 10.1 Worked use cases: agriculture and energy

Education is the live side: the classroom of §9 and §13. Agriculture and energy are shown as **worked use cases**: the idea, played through in the sandbox from start to end, without a live robot of their own. This section says how the sandbox shows them. It does not design those worlds.

A worked use case is the same thing as a replay (§10), with a short story around it:

| Part | What it is | Comes from |
|---|---|---|
| The scene | A world file for that domain | §3 |
| The robot | The box body of that domain's pack (`sim.body`), since there is no 3D model for it | §4.1 |
| The story | Two or three commands in Macedonian, each with its answer, played in order | A recording (§10) |
| What plays | The command appears in the conversation, the robot answers aloud, the blocks drop in, the path is drawn, the robot moves: the sequence of §7.3 | §2.4, §7.3 |
| What stays real | The validator, the executor and the shield run on every plan, against that domain's pack | FRAMEWORK.md |
| Control | Play, pause, and a scrub bar over the whole story | The settable clock |

- It is labelled **Работен пример** (worked example) in the pane's header for as long as it plays, and the command box is replaced by the play controls. A visitor cannot mistake it for the live classroom.
- The label also says where each plan came from: **снимен одговор** when it is a real answer from the model, recorded against that pack; **напишано од тимот** (written by the team) when it is not. Reason: the same honesty rule as §11, and a judge will ask.
- **Choice:** a worked use case is a recording in the same sandbox, not a video or a separate page. Reason: it costs a world file, a pack and a recording, it shows that a new domain really is added as data, and the safety layer on screen is the real one.
- When a domain later gets a live robot, the same world and pack are used and only the label goes away.

---

## 11. Failure handling when the model is slow or down

The page must stay worth opening when the model is not there. Everything except writing a new plan works without the gateway: the scene, editing, manual driving, the validator and shield, missions with recorded answers, replay.

| Failure | How it is detected | What the person sees | What still works |
|---|---|---|---|
| The model is slow | `planner.call` has not arrived | Seconds elapsed in the state line. No progress bar: the page cannot know how far along the model is. | Recorded answer, if one exists for this command |
| The model is busy (other visitors' requests are ahead) | `queue` from `/api/health`; `error` P05 when more than 8 are waiting | The number waiting, in the state line. On P05: „Моделот е зафатен. Почекај малку и обиди се повторно.“ | Recorded answers, manual driving |
| The gateway is unreachable, times out or returns 5xx, twice | `error` P01 | „Не можам да стигнам до моделот. Обиди се повторно.“ | As above |
| The gateway is down before anyone types | `/api/health` on load and before each command | **● Модел: недостапен** in the status bar from the start, and recorded answers offered first | As above |
| The answer is not valid JSON, twice | `error` P02 | „Моделот не врати исправен план. Кажи ја наредбата поинаку.“ | Another command |
| The plan is rejected, twice | `plan.end` with `rejected` (P03) | Rejected state (§6) | Another command |
| Too many requests from one visitor | HTTP 429 from the server's rate limit | P05 | Wait; recorded answers |
| Speech to text returns nothing | `error` P06 | „Не те разбрав. Кажи ја наредбата уште еднаш.“ The command box keeps focus. | Typing |
| The microphone is refused | Browser permission | **Нема дозвола за микрофонот. Дозволи го во прелистувачот или напиши ја наредбата.** | Typing |
| Another visitor is running a live goal | `goal_busy` from `/api/health`; `error` P08 | „Друг посетител сега води робот кон цел. Почекај да заврши и обиди се повторно.“ and, under it, a recorded run labelled **снимен одговор** | Command mode, recorded answers, manual driving |
| Goal mode: the model fails mid-run | `goal.end` with `failed` after `max_consecutive_failures` | The robot stays where it is; Done, with what was achieved | Reset, replay of the finished cycles |
| The 3D robot model does not load | Loader error | Nothing: the box body stays | Everything |

**Recorded answers** (FRAMEWORK.md §9.5 calls them „снимен одговор“).

- Sources: the pack's `examples`, and each mission's `recorded` list. Every one is a real answer from the model. None is written by hand.
- A recorded answer replaces only the model call. It is returned by the injected `requestPlan`, so the plan is parsed, validated, executed and shielded live, against the scene as it is now. **The verdict is never recorded.**
- It is always labelled: **снимен одговор** in the conversation pane's header and in the state line, with the model name and the date it was recorded. The log says so too: `source` is `recorded`.
- A mission's recorded answer is offered only in the mission's untouched setup. If the visitor has moved things, the offer reads **Врати ја сцената и користи снимен одговор**. Reason: a plan recorded for another layout would mostly be stopped, and a labelled fallback that fails teaches nothing.
- For goal mode the fallback is a recorded run: the recorded answer of every cycle, replayed in order (§13).

**Choice:** a recording is offered, never switched to silently. Reason: a judge must always know whether they are watching the model or a recording.

---

## 12. Rendering library, performance, hosting and build order

### 12.1 Rendering library

| Option | For | Against |
|---|---|---|
| **three.js**, used directly | FRAMEWORK.md's choice; `urdf-loader` is built on it; it has ready transform gizmos, edge lines and orbit controls, which are most of the CAD look | We write our own scene set-up |
| three.js through React Three Fiber | Declarative scene | Ties the simulation loop to React's rendering, and FRAMEWORK.md uses no UI framework |
| Babylon.js | Gizmos and an inspector built in | Larger; a second 3D stack next to FRAMEWORK.md's |
| A 2D canvas, top-down | Smallest | Not a 3D CAD workbench; no robot's-eye camera for goal mode |

**Choice: three.js used directly, with its own `TransformControls`, `OrbitControls` and `EdgesGeometry`.** Reason: the robot model's loader depends on it, and the three pieces that make a viewport feel like CAD already exist in it.

**Choice:** panels in plain TypeScript and CSS grid, as FRAMEWORK.md's stack says (Vite, no UI framework). Reason: every panel is a function of the event stream; a small store that panels subscribe to is enough.

### 12.2 Performance budget

| Budget | Target |
|---|---|
| Frame rate | 60 a second on a laptop with integrated graphics; 30 on a three-year-old phone |
| First load | The scene on screen within 3 s on venue Wi-Fi; the robot model may arrive after, with the box body until it does |
| Robot model | Simplified meshes: under 2 MB and about 30,000 triangles (§4.1). As published: 14.2 MB, loaded on laptops only. |
| Script | Under 400 KB compressed |
| Scene | Under 100 draw calls. Under 50,000 triangles without the robot; about 80,000 with the simplified robot. |
| Lights | One sun with one shadow map on laptops; a blob shadow on phones |
| Pixel ratio | Capped at 2 |
| Idle | No redraw when nothing moves and the view is still, as CAD viewports do |
| Simulation | Under 0.05 ms a step, so a minute of simulation (1,200 steps) re-runs in under 60 ms for seek |
| Robot camera | Rendered only when `observe(true)` is called, at the pack's `camera` size |

### 12.3 Hosting

The decisions are the team's (§0); this is what they mean for the sandbox.

| Decision | Consequence |
|---|---|
| **One always-on Node process on a public host** serves the built site and the API. Not serverless. | The request queue for the gateway lives in that process's memory. One process means one queue, which is what "one Qwen request per key at a time" needs. A restart empties the queue; visitors waiting get P01 and try again. |
| **The API key is an environment value** on the host: `GATEWAY_API_KEY`. | The browser bundle holds no gateway address and no key. The sandbox only ever calls its own origin, `/api/*`. |
| **The public link is a subdomain of `mindtron.ai`**, for example `vezilka.mindtron.ai`. Not a path under the main site. | The sandbox is served from `/`, so no base path is needed anywhere. The main `mindtron.ai` site is file hosting and cannot run the process; the subdomain's DNS record points at the machine that does (FRAMEWORK.md §9.5). |
| **HTTPS** | Required for the microphone. Terminated by the host or by a proxy in front of the process. |
| **Per-visitor rate limiting** | FRAMEWORK.md sets 30 requests a minute per IP across `/api/plan`, `/api/stt` and `/api/tts`. Behind a proxy the server must read the visitor's address from the forwarded header, or every visitor shares one limit. The sandbox shows a 429 as P05. |
| **`docker-compose.yml` in the repository** | One service that runs the same process, listens on `0.0.0.0`, takes every value from the environment, and sets `cpus` and `mem_limit`. Those are the rules of VEZILKA's platform in the organisers' deck (no `ports`, no `env_file`; what is exposed goes in a `stack.yml`), so VEZILKA can deploy it unchanged. |

- On load the page calls `/api/health` and shows **● Модел: во живо** or **● Модел: недостапен**, with the model name, and whether speech in and speech out are available.
- When a goal ends, or the visitor leaves the page, the sandbox calls `POST /api/goal/end` so the next visitor does not wait for the 90 s of silence.
- Before submitting, open the link in a private window on a phone on mobile data.

### 12.4 Build order

The order follows "what matters most": the robot, then the conversation with voice, then the blocks and their animation, then safety on screen. Each step ends with something that can be shown on the public link.

| # | Step | Ends with |
|---|---|---|
| 1 | An empty viewport deployed at the public address | The link opens on a phone |
| 2 | World loader; floor, grid and walls; **the TurtleBot3 model** on screen (the box while it loads); orbit, zoom, view cube; the simulation clock | The robot stands in the classroom |
| 3 | `SimDriver`: `translate`, `rotate`, `goto`, collisions, `distance_front_m`, `bumper`; wheels turning | The robot drives |
| 4 | Entities: `attach` and `detach` with the arm reaching and the fingers closing; `object_in_reach`; pushing | The robot picks up a cube and carries it |
| 5 | **The conversation pane**: command box, `/api/plan`, answers; the block renderer; **Изврши** and Enter | A typed command gets blocks back and the robot runs them |
| 6 | **Voice**: microphone to `/api/stt`; every `say` spoken through `/api/tts` | You speak, the robot answers aloud |
| 7 | **The animation** of §7.3: blocks dropping in, the sketch drawn with them, block states while running | The plan lands and runs as one sequence |
| 8 | The other answers and the safety drawing: `ask`, `refuse`, rejection, shield stop, the fence, model unavailable | Command mode works end to end, and a bad plan is refused on screen |
| 9 | Move objects in the viewport; reset the scene | You can put a chair in the robot's way |
| 10 | No-go zones: drawing, rejection, stop at the edge | The robot will not enter „Катедра“ |
| 11 | Missions 1–3 as data with their checks; record their answers | All three missions pass, with and without the model |
| 12 | Goal mode: cycles, budgets, confirmation, robot's-eye view; the challenge of §13; record one run | The script fails and the model succeeds, on screen |
| 13 | The rest of the CAD workbench: tree, properties, rotate, measure, add, delete, undo, display modes; phone layout; final check of the link | Hand-in |

**Choice:** the CAD tools come last. Reason: the viewport already looks like CAD from step 2 (grid, triad, edges, view cube); the tools add depth for someone who explores, and the four things that carry the demo do not depend on them.

### 12.5 Cut list

If something must go, cut from the top.

1. Undo and redo
2. The measure tool
3. Add and delete (keep move)
4. Wireframe and the display-mode switch (keep shaded with edges)
5. Typed editing in the properties panel (keep dragging)
6. The model tree (keep the **Пакет** tab)
7. Interior walls from tiles, and rooms (keep one room per world)
8. **Зачувај сцена**
9. Sensor noise and wheel slip
10. The numbers on the sketch (keep the path line)
11. `until` on `repeat`, with the replacement mission of §9
12. The phone layout beyond viewport and conversation
13. Mission 3
14. Simplified meshes (phones then keep the box body)

**Never cut:**

- the public link;
- the TurtleBot3 driving, reaching and gripping;
- the conversation, with voice in and spoken answers;
- the blocks, and the animation of §7.3;
- **СТОП**, the verdict, the rejection and stop drawing;
- the log, and the label on every recording;
- moving objects in the viewport.

---

## 13. The judge's challenge: script against model

This is the scenario to try first. It answers one question: **why put a language model in a robot at all?** It sits inside the classroom use case as the lesson after mission 3: the difference between a program and an agent.

### 13.1 What the judge does

| Step | The judge | What happens |
|---|---|---|
| 1 | Opens the challenge. Mission 1's room: a cube, a zone, a robot. | Two buttons: **Скрипта** (script) and **Модел** (model). |
| 2 | Presses **Скрипта**. | Mission 1's recorded answer is replayed: `оди до` the cube, `фати`, `оди до` the zone, `пушти`. The cube ends in the zone. |
| 3 | Selects the desk and moves it between the robot and the cube, as in any CAD program. Or presses **Размести ја сцената**. | The scene changes. Nothing else does. |
| 4 | Presses **Скрипта** again. | The same four blocks. `go_to` drives a straight line, so the shield stops the robot at the desk: „Застанав: има пречка на помалку од 25 cm пред мене.“ The plan is aborted and the cube stays where it was. |
| 5 | Presses **Модел**. The goal is one sentence: „Однеси ја црвената коцка во зелената зона.“ | Goal mode. The robot observes, the model writes a short plan, the validator passes it, the robot acts. If a plan is stopped at the desk, the stop goes into the history and the next plan goes round. Before `release`, the pane asks the judge: **Дозволи**. A goal makes at most 8 model calls. |
| 6 | Moves something else and presses **Модел** again. | Another room, another plan. The same checks. |

The scoreboard under the buttons counts honestly for this visit: `Скрипта 1/2 · Модел 2/2`.

### 13.2 What it shows

- **A fixed script is right only in the world it was written for.** The script is not a straw man: it is the model's own plan from mission 1, replayed. It fails because the room changed, not because it was badly written.
- **The model was never told about this room.** It reads the observation and writes a plan nobody wrote in advance. That is the capability a rule-based controller does not have.
- **The safety layer is what makes that acceptable.** The plan is different in every room; the validator and the shield are the same. In step 4 the same shield that guards the model's plans is what stops the script.
- **The person stays in the loop where the pack says so.** `release` waits for a click in goal mode, because `autonomy.goal.confirm` lists it.
- **Mission 2 is the middle ground.** A condition handles a change someone foresaw. The model handles one nobody wrote a rule for.

### 13.3 How it is built from parts that already exist

| Part | Comes from |
|---|---|
| The script | Replay of a recorded answer (§10) |
| Both runs starting from the same room | The scene snapshot behind reset (§5) |
| Rearranging | The move tool (§5), or a seeded shuffle of everything not `fixed`, kept inside the fence |
| The model's side | `session.goal` |
| Going round the desk | Goal mode's history: a non-fatal stop ends the plan and the loop continues (FRAMEWORK.md §6.2) |

**Choice:** the two runs happen one after the other in one viewport, not side by side. Reason: one scene and one robot is half the work, and the comparison stays fair because both start from the identical snapshot.

### 13.4 What can go wrong, and what the visitor sees then

| Risk | Handling |
|---|---|
| A goal needs several model calls, and each takes many seconds | Simulation time and the model's thinking time are shown separately in the status bar. While the model thinks, the **Очи на роботот** view shows the frame it was sent. |
| The model is down, or another visitor is running a live goal (one at a time on the public link) | A recorded run of the model on a fixed rearranged layout, labelled **снимен одговор**, replayed through the live validator and shield. The pane says why. A recording made for another layout cannot help here; that is the point of the challenge. |
| The model does not reach the goal | It is shown as it is and counted on the scoreboard. A run that ends with `goal.end: budget` is the framework working as designed. |
| The bumper rule is fatal | The distance sensor is one ray. If the robot clips the desk's corner with its side, the ray never sees it, `bumper` fires and goal mode ends. The mission's setup keeps the desk square to the approach, and the shuffle only produces layouts where the ray sees the obstacle first. |
| The live final | One live command, then the recorded goal-mode run at 4×, then a live rearrangement. |

The same challenge moves to any other world as data: a mission file, a recording and a goal sentence.

---

## 14. Libraries and assets to name in SOLUTION.md

FRAMEWORK.md §1.3 lists the framework's libraries and models. The sandbox adds these; versions were checked on 12 Dec 2026.

| What | Version | Licence | Used for |
|---|---|---|---|
| three.js | r187 (npm 0.187.0) | MIT | 3D viewport, gizmos, edge lines |
| urdf-loader | 0.13.1 | Apache-2.0 | Loading the robot model |
| xacro-parser | 0.3.11 | MIT | Used once, offline, to expand the robot file. Not shipped. |
| TurtleBot3 manipulation description, by ROBOTIS | 2.2.1 | Apache-2.0 | Robot model: URDF and meshes |
| IBM Plex Sans, IBM Plex Mono, Rubik | current | SIL Open Font License | Type |

- Apache-2.0 asks for the licence text and copyright notices to travel with what we distribute, so the built site carries a `LICENSES` file, not only the repository.
- `urdf-loader` is copyright California Institute of Technology, with a clause against implying endorsement by Caltech or JPL. Name it; do not use their names in the pitch.
- Before shipping, check that the three fonts draw ѓ, ќ, ѕ, џ, љ and њ correctly.
- Not used: Blockly (§7.2), any physics engine (§4), the browser's own speech recognition.
