// The neutral CAD look for a world that has no environment of its own: a pale floor and low cut walls.
import * as THREE from "three";
import type { EnvironmentLoader } from "../contracts.ts";
import { daylight, disposeTree, INK, slab, WALL } from "./room.ts";

const LOW = 0.22;

const load: EnvironmentLoader = async ({ world: { size_m: size } }) => {
  const group = new THREE.Group();
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(size.x, size.y), new THREE.MeshBasicMaterial({ color: "#e9edf1", toneMapped: false }));
  floor.position.set(size.x / 2, size.y / 2, -0.001);
  const shape = new THREE.Shape().moveTo(-WALL, -WALL).lineTo(size.x + WALL, -WALL).lineTo(size.x + WALL, size.y + WALL).lineTo(-WALL, size.y + WALL).closePath();
  shape.holes.push(new THREE.Path().moveTo(0, 0).lineTo(0, size.y).lineTo(size.x, size.y).lineTo(size.x, 0).closePath());
  const walls = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: LOW, bevelEnabled: false }), [
    new THREE.MeshBasicMaterial({ color: INK, toneMapped: false }),
    new THREE.MeshLambertMaterial({ color: "#eef1f4" }),
  ]);
  group.add(floor, walls, slab(size, "#e9edf1"), daylight(size, new THREE.Vector3(-0.5, -0.45, 0.75).normalize()));
  const span = Math.max(size.x, size.y * 1.3);
  return {
    group,
    skin: () => null,
    update: () => false,
    background: ["#e4eaf0", "#f7f9fb"],
    home: { position: [size.x / 2 + span * 0.62, size.y / 2 - span * 1.35, span * 1.15], target: [size.x / 2, size.y / 2, 0] },
    paper: "",
    dispose: () => disposeTree(group),
  };
};
export default load;
