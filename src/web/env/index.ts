import type { EnvironmentLoader } from "../contracts.ts";

/** The look of each world. A new one is one file here and one line below. */
const looks: Record<string, () => Promise<{ default: EnvironmentLoader }>> = {
  classroom: () => import("./classroom.ts"),
  farm: () => import("./farm.ts"),};

export const environment = (id: string): EnvironmentLoader => async (ctx) =>
  (await (looks[id] ?? (() => import("./plain.ts")))()).default(ctx);
