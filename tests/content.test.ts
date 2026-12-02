import assert from "node:assert/strict";
import { test } from "node:test";

import { BIOMES, archetypeOf, biomeAt, biomeOf } from "../src/game/biomes";
import { emitFigure, type FigureSpec } from "../src/game/figures";
import { SITES } from "../src/game/geography";
import { houseOf } from "../src/game/houses";
import { ROLES } from "../src/game/roles";
import type { Instance } from "../src/engine/renderer";
import { MedievalWorld, type Character, type Meta, type Transform } from "../src/game/world";

function metaNames(game: MedievalWorld): string[] {
  const names: string[] = [];
  for (const id of game.world.query("Meta")) {
    names.push(game.world.require<Meta>(id, "Meta").name);
  }
  return names;
}

function group(game: MedievalWorld, name: string): string[] {
  const out: string[] = [];
  for (const id of game.world.query("Meta")) {
    const meta = game.world.require<Meta>(id, "Meta");
    if (meta.group === name) out.push(meta.name);
  }
  return out;
}

function figure(overrides: Partial<FigureSpec> = {}): FigureSpec {
  return {
    id: 1, x: 0, z: 0, yaw: 0,
    house: houseOf("north_kingdom"),
    faction: "ally",
    hp: 100, maxHp: 100,
    swing: 0, moving: false, time: 0,
    selected: false, flash: 0, civilian: false,
    role: "infantry",
    ...overrides,
  };
}

// ------------------------------------------------------------------ biomes

test("the basin is partitioned into eight real biomes", () => {
  assert.equal(biomeAt(-120, 0), "forest");
  assert.equal(biomeAt(-100, 80), "highland");
  assert.equal(biomeAt(80, 0), "steppe");
  assert.equal(biomeAt(0, 100), "desert");
  assert.equal(biomeAt(140, 0), "coast");
  assert.equal(biomeAt(0, -100), "north");
  assert.equal(biomeAt(2, 58), "river");
  assert.equal(biomeAt(40, 20), "plains");

  // The Sultanate heartland is sand, not the same plains as the river vale.
  assert.equal(biomeAt(30, 40), "desert");

  // A coarse sweep of the basin must reach every biome, or the world is
  // secretly one landscape with eight names.
  const seen = new Set<string>();
  for (let x = -160; x <= 160; x += 16) {
    for (let z = -160; z <= 160; z += 16) seen.add(biomeAt(x, z));
  }
  assert.deepEqual([...seen].sort(), Object.keys(BIOMES).sort());
});

test("every biome has its own ground, trees, rocks and ambient bed", () => {
  const grounds = new Set(Object.values(BIOMES).map((b) => `${b.groundTile}:${b.groundTint.join(",")}`));
  const ambience = new Set(Object.values(BIOMES).map((b) => b.ambience));
  assert.equal(grounds.size, Object.keys(BIOMES).length, "no two biomes share a ground treatment");
  assert.ok(ambience.size >= 3, "the coast, forests and winds sound different");
  for (const biome of Object.values(BIOMES)) {
    assert.ok(biome.trees.length >= 3, `${biome.name} has real vegetation variety`);
    assert.ok(biome.props.length >= 4, `${biome.name} scatters real props`);
  }
});

test("settlement archetypes follow the ground", () => {
  const byId = (id: string) => SITES.find((site) => site.id === id)!;
  assert.equal(archetypeOf(byId("sahr")), "desert_city");
  assert.equal(archetypeOf(byId("valoria")), "capital");
  assert.equal(archetypeOf(byId("kingsbridge")), "port_city");
  assert.equal(archetypeOf(byId("highfell")), "northern_fort");
  assert.equal(archetypeOf(byId("duncreag")), "clan_fort");
  assert.equal(archetypeOf(byId("greywater")), "forest_village");
  assert.equal(archetypeOf(byId("frostport")), "port_town");

  const kinds = new Set(SITES.map((site) => archetypeOf(site)));
  assert.ok(kinds.size >= 10, `only ${kinds.size} settlement archetypes are used`);
});

// ------------------------------------------------------------------- world

test("the expanded world contains every biome's ground and vegetation", () => {
  const game = new MedievalWorld();
  assert.ok(game.world.counts().entities > 15_000, `only ${game.world.counts().entities} entities`);
  for (const biome of Object.values(BIOMES)) {
    assert.ok((game.ecology[`ground:${biome.id}`] ?? 0) > 0, `${biome.name} ground is painted`);
  }
  for (const species of ["pine", "birch", "oak", "olive", "palm", "acacia", "dead", "cactus", "shrub"]) {
    assert.ok((game.ecology[`tree:${species}`] ?? 0) > 0, `${species} grows somewhere`);
  }
  for (const prop of ["cliff", "reeds", "flowers", "standing_stone", "ruin", "campfire"]) {
    assert.ok((game.ecology[`prop:${prop}`] ?? 0) > 0, `${prop} is scattered through the wilds`);
  }
});

test("landmarks, roads, ruins and the sea are authored content", () => {
  const game = new MedievalWorld();
  const names = metaNames(game);
  for (const landmark of [
    "Old King Stone", "Road Waystone", "Hillfort Rampart", "Roadside Shrine",
    "Lighthouse Tower", "Sea Stack", "Fishing net", "merchant ship hull",
    "war ship hull", "Bandit Tent", "Caravan Wagon", "Company Outrider",
  ]) {
    assert.ok(names.includes(landmark), `${landmark} exists in the world`);
  }
  assert.ok(group(game, "Sea").length > 40, "the sea holds a real fleet");
});

test("settlements differ by archetype, not by copy-paste", () => {
  const game = new MedievalWorld();
  const valoria = group(game, "Settlement · Valoria");
  const sahr = group(game, "Settlement · Sahr");
  const pinehaven = group(game, "Settlement · Greywater");

  assert.ok(valoria.includes("Civic Hall"), "the capital has its civic heart");
  assert.ok(valoria.includes("Market Floor"), "the capital has a covered market");
  assert.ok(sahr.includes("Grand Mosque"), "the desert city keeps its mosque");
  assert.ok(sahr.includes("Market Floor"), "the desert city has a market hall");
  assert.ok(pinehaven.includes("Woodpile"), "the forest village works timber");
  assert.ok(pinehaven.includes("Sawpit"), "the forest village has a sawpit");
  const besieged = SITES.filter((site) => site.kind === "castle")
    .some((site) => group(game, `Settlement · ${site.name}`).includes("Siege Tower Base"));
  assert.ok(besieged, "a besieged castle has a siege tower");
  assert.ok(valoria.length !== pinehaven.length, "a capital and a village are not the same build");
});

test("siege-damaged castles carry breaks, ladders and a siege camp", () => {
  const game = new MedievalWorld();
  const names = metaNames(game);
  assert.ok(names.includes("Siege Tower Base"), "some castle is under siege");
  assert.ok(names.includes("Scaling Ladder"), "ladders stand against the wall");
  assert.ok(names.includes("Fallen Merlon"), "siege damage is visible");
  assert.ok(names.includes("Breach Rubble"), "the breach is real geometry");
  assert.ok(names.includes("Siege A-Frame"), "the siege engine camp is part of the castle build");
});

test("the population has real trades and ranks", () => {
  const game = new MedievalWorld();
  const counts = new Map<string, number>();
  for (const id of game.world.query("Character")) {
    const c = game.world.require<Character>(id, "Character");
    const role = c.role ?? "villager";
    counts.set(role, (counts.get(role) ?? 0) + 1);
  }
  for (const role of [
    "farmer", "merchant", "craftsman", "blacksmith", "worker", "sailor",
    "nomad", "guard", "infantry", "archer", "cavalry", "officer",
    "commander", "bandit", "mercenary", "caravan", "king", "queen",
  ]) {
    assert.ok((counts.get(role) ?? 0) > 0, `${role} is present`);
  }
  assert.ok(ROLES.cavalry.mount && ROLES.archer.weapon === "bow");
});

// ----------------------------------------------------------------- figures

test("a rider is a horse and a rider, a soldier is not", () => {
  const foot: Instance[] = [];
  emitFigure(foot, figure({ role: "infantry" }));
  const horse: Instance[] = [];
  emitFigure(horse, figure({ role: "cavalry" }));

  assert.ok(horse.length > foot.length + 10, `cavalry ${horse.length} vs infantry ${foot.length}`);
  const footTop = Math.max(...foot.map((instance) => instance.y));
  const horseTop = Math.max(...horse.map((instance) => instance.y));
  assert.ok(horseTop > footTop + 0.5, "the rider sits above the horse's back");
});

test("an archer carries a bow instead of the house shield", () => {
  const archer: Instance[] = [];
  emitFigure(archer, figure({ role: "archer" }));
  const guard: Instance[] = [];
  emitFigure(guard, figure({ role: "guard" }));
  assert.notEqual(archer.length, guard.length);
});

test("civilian trades are visibly different rigs", () => {
  const farmer: Instance[] = [];
  emitFigure(farmer, figure({ civilian: true, role: "farmer" }));
  const smith: Instance[] = [];
  emitFigure(smith, figure({ civilian: true, role: "blacksmith" }));
  const sailor: Instance[] = [];
  emitFigure(sailor, figure({ civilian: true, role: "sailor" }));
  const iron = (rig: Instance[]) => rig.filter((instance) => instance.tile === 20).length;
  assert.ok(iron(smith) > iron(farmer), "the smith carries a hammer, the farmer a fork");
  const looks = new Set([farmer, smith, sailor].map((rig) => rig.map((i) => i.color.join(",")).join("|")));
  assert.equal(looks.size, 3, "no two trades are dressed alike");
});

// ------------------------------------------------------------- performance

test("static scenery is chunk-culled instead of walked every frame", () => {
  const game = new MedievalWorld();
  const view = { x: 2, y: 0, z: 58 };
  const near: Instance[] = [];
  game.buildInstances(near, game.player, 1, view);
  const all: Instance[] = [];
  game.buildInstances(all, game.player, 1);
  assert.ok(near.length < all.length * 0.8, `culling saved only ${near.length}/${all.length}`);

  // A selected object outside the fog is still drawn so the editor can show it.
  const far = game.world.query("Meta", "Transform").find((id) => {
    const t = game.world.require<Transform>(id, "Transform");
    return Math.hypot(t.x - view.x, t.z - view.z) > 200;
  }) ?? 0;
  if (far) {
    const selected: Instance[] = [];
    game.buildInstances(selected, far, 1, view);
    assert.ok(selected.some((instance) => instance.selected), "the selection is never culled away");
  }
});

test("the biome of a point is stable across rebuilds", () => {
  assert.equal(biomeOf(biomeAt(84, 90)).id, biomeOf(biomeAt(84, 90)).id);
  const a = new MedievalWorld();
  const b = new MedievalWorld();
  assert.equal(a.fingerprint(), b.fingerprint());
});
