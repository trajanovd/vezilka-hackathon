# Add a world to the sandbox

A world is a place where a robot works: a classroom, a farm, a substation. This guide takes you from nothing to a new world in the site's menu, with its own room, missions and paper. The classroom and the farm (`farm`) exist. The energy world (`energy`) already has a greyed-out line in the menu; a world file with the same id replaces it. The examples below show how the farm was made.

## 1. Describe the world

Create `worlds/farm.yaml`. Copy `worlds/classroom.yaml` and change it. Metres, Z up, origin in one corner.

- `packs` lists the robots that may run here. The first one is loaded. Reuse `classroom-rover` or add `packs/<id>.yaml`.
- `obstacles` is everything solid. `entities` is everything the robot can be told to go to or pick up.

Run `npm run dev:web` and open `http://127.0.0.1:5173/?world=farm`. The world already works, in the neutral CAD look of `src/web/env/plain.ts`.

**What is drawn must be what is simulated.** Anything solid on floor the robot can reach is an obstacle in the YAML file. Decoration goes on walls, overhead, outside the pack's geofence or inside a no-go zone. Otherwise the robot drives through a thing people can see.

## 2. Give it its own environment

Create `src/web/env/farm.ts` with a default export of type `EnvironmentLoader` (`src/web/contracts.ts`), then add one line to `src/web/env/index.ts`:

```ts
farm: () => import("./farm.ts"),
```

You return the scene group and:

| Field | What it decides |
|---|---|
| `skin(obstacle)` | The look of one obstacle, inside its w × d × h. `null` gives a plain box. |
| `update(camera, now)` | Hides what stands between the camera and the floor. Return true while it is still moving. |
| `home` | The direction of the opening view. The distance is worked out for you. |
| `background` | Two colours behind the model, top and bottom. |
| `paper` | A CSS class for the conversation pane. The classroom uses `paper-squared`. |

An open field needs a few more, all optional:

| Field | What it decides |
|---|---|
| `entity(entity)` | The look of one entity on the ground. Without it: a cube, or a painted disc. |
| `sync(state, now)` | What changes while the robot works, such as a tree that got sprayed. |
| `height` | No table and no grid, and how tall the home view is. |
| `chase` | From where the camera follows the robot, and how many metres it shows. |

Write everything in true metres. The viewport is tuned for a robot 0.44 m wide, so `src/web/scale.ts` shrinks a larger robot and its world for drawing. Only shadow cameras must divide their bounds by `ctx.unit` themselves.

`src/web/env/room.ts` has the parts worth sharing: `daylight`, `slab`, `cutaway` (walls that drop when they are in the way) and `disposeTree`.

## 3. Model and bake it

`art/classroom.py` builds the classroom in Blender and bakes its light into one texture per part, using `art/lib.py`. Copy it to `art/farm.py`. It writes to `public/env/<id>/`.

Keep the whole scene under 100 draw calls and the environment under 2 MB. The classroom: 68 draw calls for the full scene, 1.4 MB.

## 4. Give a field its crop

A world with a `field` block has wind, a tank and a threshold (`worlds/farm.yaml`). An obstacle with `trees: 7` is a row of seven trees. A zone with `trap: { row: row_2, moths: 7 }` is where the robot reads that row's trap; the count stays unknown until it does. The sensors `moths`, `row_due`, `trap_in_reach`, `tank_l` and `wind_mps` come from this, and the pack's `requires` on `spray` keeps the nozzles shut below the threshold, whatever the model says. `expect.final.rows_sprayed` checks that exactly those rows were sprayed.

## 5. Add missions

Each file in `missions/` with `world: farm` appears in the menu. `expect.final` is the check that decides whether the task is done; the model does not decide that. `look` holds suggestions for the camera mode. Give every recorded answer its true `source`: `model` for a real recording, `team` for one written by hand. The site shows which it is.

`npx vitest run src/web` runs mission answers through the real validator and simulator. Add yours to `src/web/missions.test.ts`.
