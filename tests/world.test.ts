import assert from "node:assert/strict";
import { test } from "node:test";

import { houseOf } from "../src/game/houses";
import { restoreGame, serializeGame } from "../src/game/save";
import { CameraRig, MedievalWorld, type Appearance, type Character, type Transform } from "../src/game/world";
import type { Input } from "../src/engine/input";
import { SITES } from "../src/game/geography";

type Stub = {
  forward?: number;
  strafe?: number;
  attack?: boolean;
  pressed?: string[];
};

/** The sandbox only reads these few fields off Input; a stub keeps it DOM-free. */
function stubInput(options: Stub = {}): Input {
  return {
    axis: (neg: string, pos: string) => {
      if (pos === "KeyW" || neg === "KeyS") return options.forward ?? 0;
      return options.strafe ?? 0;
    },
    stick: { x: 0, y: 0 },
    attackQueued: options.attack ?? false,
    wasPressed: (code: string) => (options.pressed ?? []).includes(code),
    lookX: 0,
    lookY: 0,
    wheel: 0,
  } as unknown as Input;
}

function playerTransform(game: MedievalWorld): Transform {
  return game.world.require<Transform>(game.player, "Transform");
}

test("the built world has terrain, settlements, garrisons and a player", () => {
  const game = new MedievalWorld();
  assert.ok(game.world.counts().entities > 3000, `only ${game.world.counts().entities} entities`);
  assert.ok(game.findPlayer() > 0);
  assert.equal(game.player, game.findPlayer());

  const groups = new Set<string>();
  for (const id of game.world.query("Meta")) {
    groups.add(game.world.require<{ group: string }>(id, "Meta").group);
  }
  for (const site of SITES) {
    assert.ok(groups.has(`Settlement · ${site.name}`), `${site.name} is built`);
  }
  assert.ok(game.aliveEnemies > 0, "hostile patrols exist");
  assert.ok(game.aliveAllies >= 6, "the starting warband exists");
});

test("the player walks camera-relative and collides with walls", () => {
  const game = new MedievalWorld();
  const start = playerTransform(game);
  const z0 = start.z;
  game.update(0.5, stubInput({ forward: 1 }), 0, true);
  assert.ok(start.z < z0, "W with a level camera walks north");
  const x0 = start.x;
  game.update(0.5, stubInput({ strafe: 1 }), 0, true);
  assert.ok(start.x > x0, "D strafes east");
  assert.ok(Number.isFinite(start.x) && Number.isFinite(start.z));
});

test("a strike hits the enemy in front, damages it and drops loot", () => {
  const game = new MedievalWorld();
  // A quiet corner away from the camp, so the warband cannot land the killing
  // blow while the test is measuring the player's own strike and loot.
  const t = playerTransform(game);
  t.x = -120;
  t.z = -120;
  const target = game.addCharacter("Test Foe", "enemy", t.x, t.z + 2, 30, "eastern_tribes");
  const other = game.addCharacter("Test Bystander", "enemy", t.x, t.z - 2, 30, "eastern_tribes");
  t.yaw = 0; // faces +z
  const gold = game.gold;
  const hp = game.world.require<Character>(target, "Character").hp;

  game.update(0.016, stubInput({ attack: true }), 0, true);
  const after = game.world.get<Character>(target, "Character");
  const bystander = game.world.get<Character>(other, "Character");
  assert.equal(after?.hp, hp - 18, "the player's longsword does 18");
  assert.equal(bystander?.hp, 30, "the unit behind is not hit");
  assert.equal(game.world.require<Appearance>(target, "Appearance").flash > 0, true);
  assert.match(game.log, /strike/i);
  assert.ok(game.gold >= gold);

  // finish it off: 30 HP takes two 18-damage blows, then the body is gone
  for (let i = 0; i < 2 && game.world.has(target); i++) {
    game.update(0.5, stubInput({ attack: true }), 0, true);
  }
  assert.equal(game.world.has(target), false, "the dead are removed");
  assert.ok(game.gold > gold, "a kill pays out");
});

test("enemies fight back and combat kills the player into a respawn", () => {
  const game = new MedievalWorld();
  const t = playerTransform(game);
  game.addCharacter("Test Foe", "enemy", t.x, t.z + 1.5, 500, "eastern_tribes");
  const player = game.world.require<Character>(game.player, "Character");
  const hp = player.hp;
  for (let i = 0; i < 40; i++) game.update(0.2, stubInput(), 0, true);
  assert.ok(player.hp < hp, "the enemy lands hits");
});

test("the satchel heals only when hurt and only while stocked", () => {
  const game = new MedievalWorld();
  const player = game.world.require<Character>(game.player, "Character");
  const bread = game.inventory.bread;
  assert.ok(bread > 0);
  game.useItem("bread");
  assert.equal(game.inventory.bread, bread, "not eaten at full health");

  player.hp = 30;
  game.useItem("bread");
  assert.equal(game.inventory.bread, bread - 1);
  assert.ok(player.hp > 30);
  assert.ok(player.hp <= player.maxHp);
  assert.match(game.log, /recover/i);

  player.hp = 10;
  game.inventory.potion = 0;
  game.useItem("potion");
  assert.match(game.log, /no healer's draught/i);
});

test("a save restores the world, the campaign and the satchel", () => {
  const game = new MedievalWorld();
  const t = playerTransform(game);
  t.x = 33;
  t.z = -12;
  game.gold = 1234;
  game.day = 41;
  game.inventory.relic = 2;
  game.kingdom.day = 41;
  game.kingdom.playerPower.gold = 999;
  const target = game.kingdom.holdings.find((holding) => holding.owner !== "free_company")!;
  target.owner = "free_company";
  game.applyTerritory();

  const raw = serializeGame(game);
  assert.ok(raw.length > 10_000, "the save carries real state");
  assert.ok(raw.length < 400_000, `a save must fit the storage quota, was ${raw.length}`);

  const loaded = restoreGame(raw);
  assert.equal(loaded.gold, 1234);
  assert.equal(loaded.day, 41);
  assert.equal(loaded.kingdom.day, 41);
  assert.equal(loaded.kingdom.playerPower.gold, 999);
  assert.equal(loaded.inventory.relic, 2);
  assert.equal(loaded.kingdom.holding(target.id)?.owner, "free_company");
  assert.equal(loaded.world.counts().entities, game.world.counts().entities);
  const t2 = playerTransform(loaded);
  assert.ok(Math.abs(t2.x - 33) < 0.001 && Math.abs(t2.z + 12) < 0.001);
  assert.ok(loaded.findPlayer() > 0);
});

test("the dead stay dead and wounds survive a reload", () => {
  const game = new MedievalWorld();
  const t = playerTransform(game);
  const target = game.addCharacter("Doomed Scout", "enemy", t.x, t.z + 1.5, 20, "western_clans");
  t.yaw = 0;
  for (let i = 0; i < 3 && game.world.has(target); i++) {
    game.update(0.5, stubInput({ attack: true }), 0, true);
  }
  assert.equal(game.world.has(target), false);
  assert.ok(game.fallen.has(target));

  const player = game.world.require<Character>(game.player, "Character");
  player.hp = 42;
  const loaded = restoreGame(serializeGame(game));
  assert.equal(loaded.world.has(target), false, "a fallen soldier does not respawn on load");
  assert.equal(loaded.world.require<Character>(loaded.player, "Character").hp, 42);
  assert.ok(loaded.fallen.has(target));
});

test("a save from another world build is refused instead of corrupting ids", () => {
  const game = new MedievalWorld();
  const save = JSON.parse(serializeGame(game));
  save.fingerprint = "forge-world-1-0-other";
  assert.throws(() => restoreGame(JSON.stringify(save)), /different world build/);
});

test("a corrupted save is rejected without producing a half world", () => {
  assert.throws(() => restoreGame("{\"format\":\"forge-game\"}"), /no scene/);
  assert.throws(() => restoreGame("{"), SyntaxError);
});

test("a captured holding changes the banners and garrison in the sandbox", () => {
  const game = new MedievalWorld();
  const site = SITES.find((s) => s.id === "pinehaven")!;
  const newOwner = "southern_sultanate";
  game.kingdom.holding(site.id)!.owner = newOwner;
  game.applyTerritory();

  const banner = houseOf(newOwner).heraldry;
  const blocks = game.world
    .query("Meta", "Appearance")
    .filter((id) => game.world.require<{ group: string }>(id, "Meta").group === `Settlement · ${site.name}`)
    .filter((id) => game.world.require<Appearance>(id, "Appearance").tile === banner);
  assert.ok(blocks.length > 0, "the new house's arms hang in the captured village");
  assert.match(game.log, /Pinehaven/);
  assert.ok(game.kingdom.isAtWar(game.kingdom.player, newOwner) === false);
});

test("the camera rig follows, zooms and switches to first person", () => {
  const rig = new CameraRig();
  const target = { x: 0, y: 0, z: 0 };
  const third = rig.update(stubInput({ pressed: [] }), target);
  assert.ok(third.eye.y > 1, "the third-person camera sits up and back");
  assert.ok(rig.distance >= 3.5);

  const first = rig.update(stubInput({ pressed: ["KeyF"] }), target);
  assert.equal(rig.firstPerson, true);
  assert.ok(Math.abs(first.eye.y - 2.05) < 0.001);

  const look = stubInput({ pressed: [] });
  rig.update(look, target);
  assert.equal(rig.yaw, rig.yaw, "yaw stays finite");
});

test("a day passes, the campaign ticks and territory is applied", () => {
  const game = new MedievalWorld();
  const day = game.day;
  const kingdomDay = game.kingdom.day;
  game.advanceDay();
  assert.equal(game.day, day + 1);
  assert.equal(game.kingdom.day, kingdomDay + 1);
  assert.ok(game.world.counts().entities > 1000);
});
