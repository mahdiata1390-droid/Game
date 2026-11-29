// Game persistence.
//
// The basin is built deterministically from code, so a save does not need to
// store thirteen thousand buildings: it stores the fingerprint of the build it
// came from, the campaign, the satchel, the clock, and only the state that can
// actually diverge — where every character stands, what is wounded or dead, and
// which holdings changed hands.
//
// That keeps a save around fifty kilobytes instead of four megabytes, so a
// manual slot and a day autosave both fit inside the browser's storage quota
// (the old whole-scene save filled it and the second write failed silently).
//
// Older formats are still read: the whole-scene `forge-game` v1 save and the
// bare `forge-scene` file written before the campaign was persisted.

import type { SfxId } from "../engine/audio";
import { parseScene } from "../engine/scene";
import { ITEM_ORDER, emptySatchel, type ItemId } from "./items";
import type { Character, Transform } from "./world";
import { MedievalWorld } from "./world";
import type { KingdomSnapshot } from "./kingdom";

type SavedCharacter = [id: number, x: number, z: number, yaw: number, hp: number, faction: string, house: string];

export type GameSave = {
  format: "forge-game";
  version: 2;
  savedAt: string;
  /** identifies the exact world build the ids belong to */
  fingerprint: string;
  gold: number;
  day: number;
  hour: number;
  inventory: Record<ItemId, number>;
  kingdom: KingdomSnapshot;
  player: { x: number; z: number; yaw: number; hp: number };
  characters: SavedCharacter[];
  destroyed: number[];
};

const round = (value: number, places = 3): number => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

/** Capture only what a fresh build of the same world cannot reproduce. */
export function captureGame(game: MedievalWorld): GameSave {
  const characters: SavedCharacter[] = [];
  for (const id of game.world.query("Character", "Transform")) {
    const c = game.world.get<Character>(id, "Character");
    const t = game.world.get<Transform>(id, "Transform");
    if (!c || !t) continue;
    characters.push([
      id, round(t.x), round(t.z), round(t.yaw, 3), round(c.hp, 1),
      c.faction, c.house ?? "free_company",
    ]);
  }
  // Anything killed was destroyed outright; record the ids so the garrison
  // does not respawn when the save is loaded.
  const destroyed = [...game.fallen];
  const playerTransform = game.world.get<Transform>(game.player, "Transform");
  const playerCharacter = game.world.get<Character>(game.player, "Character");

  return {
    format: "forge-game",
    version: 2,
    savedAt: new Date().toISOString(),
    fingerprint: game.fingerprint(),
    gold: Math.max(0, Math.round(game.gold)),
    day: Math.max(1, Math.round(game.day)),
    hour: Math.max(0, Math.min(24, game.hour)),
    inventory: { ...game.inventory },
    kingdom: game.kingdom.snapshot(),
    player: {
      x: round(playerTransform?.x ?? 0),
      z: round(playerTransform?.z ?? 0),
      yaw: round(playerTransform?.yaw ?? 0),
      hp: round(playerCharacter?.hp ?? 100, 1),
    },
    characters,
    destroyed,
  };
}

export function serializeGame(game: MedievalWorld): string {
  return JSON.stringify(captureGame(game));
}

function validSatchel(raw: unknown): Record<ItemId, number> {
  const satchel = emptySatchel();
  if (!raw || typeof raw !== "object") return satchel;
  for (const id of ITEM_ORDER) {
    const value = (raw as Record<string, unknown>)[id];
    if (typeof value === "number" && Number.isFinite(value)) {
      satchel[id] = Math.max(0, Math.min(9999, Math.round(value)));
    }
  }
  return satchel;
}

function applyClock(game: MedievalWorld, save: Partial<GameSave>): void {
  game.kingdom.restore(save.kingdom);
  game.day = Math.max(1, Math.round(save.day ?? game.kingdom.day));
  game.hour = Math.max(0, Math.min(24, save.hour ?? 8));
  game.gold = Math.max(0, Math.round(save.gold ?? 0));
  game.inventory = validSatchel(save.inventory);
}

/**
 * Rebuild a world from a save. Throws a readable error rather than half-loading
 * a corrupt or incompatible file.
 */
export function restoreGame(raw: string, onSound?: (id: SfxId) => void): MedievalWorld {
  const parsed = JSON.parse(raw) as Partial<GameSave> & { format?: string; entities?: unknown[] };

  if (parsed.format === "forge-game" && parsed.version === 2) {
    const save = parsed as GameSave;

    // Rebuild the deterministic basin, then refuse a save from a different
    // build: the numeric ids in it would point at the wrong buildings.
    const game = new MedievalWorld();
    if (save.fingerprint !== game.fingerprint()) {
      throw new Error("this save was made by a different world build");
    }
    applyClock(game, save);

    for (const [id, x, z, yaw, hp, faction, house] of save.characters ?? []) {
      const t = game.world.get<Transform>(id, "Transform");
      const c = game.world.get<Character>(id, "Character");
      if (!t || !c) continue;
      t.x = x;
      t.z = z;
      t.yaw = yaw;
      c.hp = Math.max(0, Math.min(c.maxHp, hp));
      if (faction === "player" || faction === "ally" || faction === "enemy") c.faction = faction;
      c.house = house;
    }
    for (const id of save.destroyed ?? []) {
      game.fallen.add(id);
      if (game.world.has(id) && id !== game.player) game.world.destroy(id);
    }
    // Ownership is applied after the characters so garrisons take the new arms.
    game.applyTerritory();

    const playerTransform = game.world.get<Transform>(game.player, "Transform");
    const playerCharacter = game.world.get<Character>(game.player, "Character");
    if (playerTransform && save.player) {
      playerTransform.x = save.player.x;
      playerTransform.z = save.player.z;
      playerTransform.yaw = save.player.yaw;
    }
    if (playerCharacter && save.player) {
      playerCharacter.hp = Math.max(0, Math.min(playerCharacter.maxHp, save.player.hp));
    }
    if (onSound) game.onSound = onSound;
    game.refresh();
    game.log = `Loaded a campaign saved on day ${game.day}.`;
    return game;
  }

  if (parsed.format === "forge-game" && Array.isArray(parsed.entities)) {
    // Version 1 stored the whole scene. Restore it, then the campaign.
    const game = new MedievalWorld(false);
    for (const entry of parsed.entities as Array<{ components: Record<string, object> }>) {
      game.world.create(entry.components);
    }
    const player = game.findPlayer();
    if (!player) throw new Error("save has no player");
    game.player = player;
    applyClock(game, parsed as Partial<GameSave>);
    game.applyTerritory();
    game.refresh();
    if (onSound) game.onSound = onSound;
    game.log = `Loaded an older campaign save from day ${game.day}.`;
    return game;
  }

  // A forge-game file that matched neither version above is damaged.
  if (parsed.format === "forge-game") throw new Error("save has no scene");

  // The oldest builds stored only the scene.
  const scene = parseScene(raw);
  const game = new MedievalWorld(false);
  for (const entry of scene.entities) game.world.create(entry.components as Record<string, object>);
  const player = game.findPlayer();
  if (!player) throw new Error("scene has no player");
  game.player = player;
  game.applyTerritory();
  game.refresh();
  if (onSound) game.onSound = onSound;
  game.log = "Loaded an older scene save; the campaign starts fresh.";
  return game;
}

/** Exposed for the inspector/tests: how big a save actually is. */
export function saveSize(game: MedievalWorld): number {
  return serializeGame(game).length;
}
