import assert from "node:assert/strict";
import { test } from "node:test";

import { HOUSES, unitTitle, WEAPON_PROFILE } from "../src/game/houses";
import { Kingdom, TROOPS, TROOP_ORDER, seasonOf, type PowerId } from "../src/game/kingdom";
import { MAP_HALF, SITES } from "../src/game/geography";

const POWERS = Object.keys(HOUSES) as PowerId[];

test("the campaign opens with every power and every holding on the map", () => {
  const kingdom = new Kingdom();
  assert.equal(Object.keys(kingdom.powers).length, 6);
  assert.equal(kingdom.holdings.length, SITES.length);
  assert.deepEqual(
    kingdom.playerHoldings.map((holding) => holding.id).sort(),
    SITES.filter((site) => site.owner === "free_company").map((site) => site.id).sort(),
  );
  for (const power of Object.values(kingdom.powers)) {
    assert.ok(power.gold > 0, `${power.id} starts solvent`);
    assert.ok(power.food > 0, `${power.id} starts fed`);
  }
});

test("recruitment spends the treasury and adds real troops", () => {
  const kingdom = new Kingdom();
  const power = kingdom.playerPower;
  power.gold = 5000;
  power.food = 5000;
  power.iron = 1000;
  const before = power.troops.levy;
  const result = kingdom.recruit("levy", 3);
  assert.equal(result.ok, true, result.message);
  assert.equal(power.troops.levy, before + 3);
  assert.equal(power.gold, 5000 - TROOPS.levy.cost.gold * 3);

  power.gold = 0;
  const refused = kingdom.recruit("knight", 1);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /treasury/i);
});

test("galleys need a harbour and the company starts without one", () => {
  const kingdom = new Kingdom();
  kingdom.playerPower.gold = 9000;
  kingdom.playerPower.food = 9000;
  kingdom.playerPower.iron = 9000;
  assert.equal(kingdom.playerHoldings.some((holding) => holding.port), false);
  const result = kingdom.recruit("galley", 1);
  assert.equal(result.ok, false);
  assert.match(result.message, /harbour/i);
});

test("a march needs an army, and opening a siege declares war", () => {
  const kingdom = new Kingdom();
  const target = kingdom.holdings.find((holding) => holding.owner !== kingdom.player)!;
  kingdom.playerPower.troops = { levy: 0, spear: 0, archer: 0, knight: 0, siege: 0, galley: 0 };
  const weak = kingdom.march(target.id);
  assert.equal(weak.ok, false);
  assert.match(weak.message, /too small/i);

  kingdom.playerPower.troops.knight = 40;
  assert.ok(kingdom.armyOf(kingdom.player) >= 40);
  const strong = kingdom.march(target.id);
  assert.equal(strong.ok, true, strong.message);
  assert.ok(target.siege);
  assert.equal(target.siege?.by, "free_company");
  assert.equal(kingdom.isAtWar(kingdom.player, target.owner), true);
});

test("a siege that grinds to a hundred takes the holding from its owner", () => {
  const kingdom = new Kingdom();
  const target = kingdom.holdings.find((holding) => holding.owner === "north_kingdom")!;
  const original = target.owner;
  kingdom.playerPower.troops.knight = 60;
  kingdom.playerPower.troops.siege = 6;
  target.siege = { by: "free_company", progress: 99.5 };
  target.garrison = 20;
  kingdom.advanceDay();
  assert.equal(target.owner, "free_company");
  assert.equal(target.siege, null);
  assert.equal(kingdom.powers[original].renown < 1000, true);
  assert.ok(kingdom.chronicle.some((entry) => entry.text.includes(target.name)));
});

test("rival powers fight each other without the player doing anything", () => {
  const kingdom = new Kingdom();
  const startOwners = new Map(kingdom.holdings.map((holding) => [holding.id, holding.owner]));
  for (let day = 0; day < 90; day++) kingdom.advanceDay();

  const warEntries = kingdom.chronicle.filter((entry) => entry.kind === "war");
  const diplomacy = kingdom.chronicle.filter((entry) => entry.kind === "diplomacy");
  assert.ok(warEntries.length > 0, "the AI declares war on its own");
  assert.ok(diplomacy.length > 0, "the AI also makes peace on its own");

  const changed = kingdom.holdings.filter(
    (holding) => startOwners.get(holding.id) !== undefined && startOwners.get(holding.id) !== holding.owner,
  );
  const besieged = kingdom.holdings.filter((holding) => holding.siege);
  assert.ok(changed.length + besieged.length > 0, "AI wars move the map, not just the log");
  assert.ok(kingdom.day > 90);
});

test("the economy pays income and charges upkeep every day", () => {
  const kingdom = new Kingdom();
  const power = kingdom.playerPower;
  power.troops.levy = 0;
  power.troops.spear = 0;
  power.troops.archer = 0;
  power.troops.knight = 0;
  power.troops.siege = 0;
  power.troops.galley = 0;
  power.gold = 1000;
  const income = kingdom.incomeOf(kingdom.player);
  assert.ok(income.gold > 0);
  assert.ok(income.food > 0);
  kingdom.advanceDay();
  assert.equal(power.gold, 1000 + income.gold);
});

test("taxes, building and diplomacy respond to the player", () => {
  const kingdom = new Kingdom();
  const power = kingdom.playerPower;
  power.gold = 8000;
  power.timber = 8000;
  power.stone = 8000;
  const home = kingdom.playerHoldings[0];
  const walls = home.walls;
  assert.equal(kingdom.build(home.id, "walls").ok, true);
  assert.equal(home.walls, walls + 1);

  kingdom.setTaxRate(0.75);
  assert.equal(kingdom.taxRate, 0.6, "tax is clamped");

  const other = kingdom.holdings.find((holding) => holding.owner !== kingdom.player)!;
  const opinion = kingdom.powers[other.owner].opinion[kingdom.player];
  assert.equal(kingdom.diplomacy(other.owner, "gift").ok, true);
  assert.ok(kingdom.powers[other.owner].opinion[kingdom.player] > opinion);
});

test("a campaign snapshot restores day, holdings, treasuries and wars", () => {
  const kingdom = new Kingdom();
  kingdom.playerPower.troops.knight = 7;
  kingdom.playerPower.gold = 4242;
  const target = kingdom.holdings.find((holding) => holding.owner !== kingdom.player)!;
  target.owner = "free_company";
  target.garrison = 321;
  kingdom.day = 55;
  kingdom.setTaxRate(0.31);
  kingdom.powers[target.owner].atWar = ["north_kingdom"];

  const snapshot = kingdom.snapshot();
  assert.equal(snapshot.format, "forge-kingdom");
  const json = JSON.parse(JSON.stringify(snapshot));

  const restored = new Kingdom();
  assert.equal(restored.restore(json), true);
  assert.equal(restored.day, 55);
  assert.equal(restored.taxRate, 0.31);
  assert.equal(restored.playerPower.gold, 4242);
  assert.equal(restored.playerPower.troops.knight, 7);
  assert.equal(restored.holding(target.id)?.owner, "free_company");
  assert.equal(restored.holding(target.id)?.garrison, 321);
  assert.deepEqual(restored.powers[target.owner].atWar, ["north_kingdom"]);
  assert.ok(restored.chronicle.length > 0);
});

test("a corrupt snapshot is refused instead of breaking the campaign", () => {
  const kingdom = new Kingdom();
  const day = kingdom.day;
  assert.equal(kingdom.restore(null), false);
  assert.equal(kingdom.restore({ format: "nope" } as never), false);
  const partial = JSON.parse(JSON.stringify(kingdom.snapshot()));
  partial.day = -12;
  partial.holdings.push({ id: "not-a-place", owner: "north_kingdom" });
  partial.powers.free_company.troops.knight = Number.NaN;
  assert.equal(kingdom.restore(partial), true);
  assert.equal(kingdom.day, 1);
  assert.equal(kingdom.day >= 1, true);
});

test("geography and house data stay consistent", () => {
  const ids = new Set(SITES.map((site) => site.id));
  assert.equal(ids.size, SITES.length, "settlement ids are unique");
  for (const site of SITES) {
    assert.ok(site.owner in HOUSES, `${site.id} has a real owner`);
    assert.ok(Math.abs(site.x) <= MAP_HALF + 40 && Math.abs(site.z) <= MAP_HALF + 40, `${site.id} is inside the basin`);
    assert.ok(site.population > 0 && site.garrison > 0);
  }
  assert.ok(SITES.some((site) => site.port), "the basin has harbours");
  assert.ok(SITES.filter((site) => site.kind === "castle").length >= 5, "every power holds a castle");
  assert.ok(SITES.some((site) => site.kind === "city") && SITES.some((site) => site.kind === "village"));
});

test("army strength, upkeep and seasons add up", () => {
  const kingdom = new Kingdom();
  const power = kingdom.playerPower;
  power.troops = { levy: 2, spear: 1, archer: 0, knight: 1, siege: 0, galley: 0 };
  assert.equal(kingdom.armyOf(kingdom.player), 2 * TROOPS.levy.power + TROOPS.spear.power + TROOPS.knight.power);
  assert.equal(
    kingdom.upkeepOf(kingdom.player),
    2 * TROOPS.levy.upkeep + TROOPS.spear.upkeep + TROOPS.knight.upkeep,
  );
  for (const key of TROOP_ORDER) assert.ok(TROOPS[key].name.length > 0);
  assert.equal(seasonOf(1), "Spring");
  assert.equal(seasonOf(30), "Summer");
  assert.equal(typeof unitTitle("ally", 2), "string");
  assert.ok(WEAPON_PROFILE[HOUSES.free_company.weapon].reach > 2);
});
