import { expect, test } from "vitest";
import { python } from "./blocks.ts";

test("writes an executed step as Python, with a dot in the number and quotes around a name", () => {
  expect(python({ action: "turn", args: { angle_deg: -42.004 } })).toBe("robot.turn(angle_deg=-42)");
  expect(python({ action: "drive", args: { distance_m: 2.2400000000000002 } })).toBe("robot.drive(distance_m=2.24)");
  expect(python({ action: "grip", args: {} })).toBe("robot.grip()");
  expect(python({ action: "go_to", args: { target: "green_zone" } })).toBe('robot.go_to(target="green_zone")');
});
