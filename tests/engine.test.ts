import assert from "node:assert/strict";
import { test } from "node:test";

import { World } from "../src/engine/ecs";
import { angleDelta, clamp, lerp } from "../src/engine/math";
import { loadScene, parseScene, serializeWorld } from "../src/engine/scene";

test("the entity store creates, queries and destroys", () => {
  const world = new World();
  const a = world.create({ Transform: { x: 1, y: 0, z: 2 } });
  const b = world.create({ Transform: { x: 3, y: 0, z: 4 }, Meta: { name: "Rock", group: "Wilds" } });
  assert.equal(world.has(a), true);
  assert.deepEqual(world.query("Transform").sort(), [a, b].sort());
  assert.deepEqual(world.query("Transform", "Meta"), [b]);
  world.destroy(a);
  assert.equal(world.has(a), false);
  assert.deepEqual(world.query("Transform"), [b]);
  assert.deepEqual(world.counts().components.Transform, 1);
});

test("components can be swapped and removed", () => {
  const world = new World();
  const id = world.create({ Meta: { name: "A", group: "G" } });
  assert.equal(world.get(id, "Body"), undefined);
  world.set(id, "Body", { hx: 1, hz: 1, solid: true });
  assert.equal(world.require<{ solid: boolean }>(id, "Body").solid, true);
  world.remove(id, "Body");
  assert.equal(world.get(id, "Body"), undefined);
  assert.throws(() => world.require(id, "Body"), /missing component/);
});

test("a scene round trip keeps every entity and component", () => {
  const world = new World();
  world.create({ Transform: { x: 4, y: 0, z: -4, yaw: 0.5, pitch: 0, sx: 1, sy: 1, sz: 1 }, Player: {} });
  world.create({
    Transform: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, sx: 2, sy: 2, sz: 2 },
    Appearance: { r: 1, g: 0, b: 0, tile: 3, repeat: 2, emissive: 0, flash: 0 },
    Meta: { name: "Hall", group: "Settlement" },
  });
  const scene = serializeWorld(world);
  assert.equal(scene.format, "forge-scene");
  assert.equal(scene.entities.length, 2);

  const parsed = parseScene(JSON.stringify(scene));
  const copy = new World();
  const created = loadScene(copy, parsed);
  assert.equal(created.length, 2);
  assert.equal(copy.query("Player").length, 1);
  assert.equal(copy.require<{ name: string }>(created[1], "Meta").name, "Hall");
  assert.equal(copy.require<{ tile: number }>(created[1], "Appearance").tile, 3);
});

test("a foreign file is rejected rather than silently loaded", () => {
  assert.throws(() => parseScene("{\"hello\":true}"), /not a Forge scene/);
  assert.throws(() => parseScene("not json"), SyntaxError);
});

test("math helpers behave at the edges", () => {
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(clamp(-5, 0, 1), 0);
  assert.equal(clamp(0.4, 0, 1), 0.4);
  assert.equal(lerp(0, 10, 0.25), 2.5);
  assert.ok(Math.abs(angleDelta(0.1, 6.2)) < 0.2, "angles wrap across the seam");
  assert.ok(Math.abs(angleDelta(6.2, 0.1)) < 0.2);
  assert.ok(Math.abs(angleDelta(0.1, 6.2) + angleDelta(6.2, 0.1)) < 1e-9);
  assert.ok(angleDelta(0, Math.PI) > 0);
});
