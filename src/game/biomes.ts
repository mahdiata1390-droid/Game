// Biomes and settlement archetypes.
//
// The basin is not one green field: the northern reach is cold pine forest, the
// river valley is rich farmland, the east is open steppe, the south is desert,
// the west is highland basalt, and the Silver Sea coast is salt marsh and sand.
// Every biome owns its ground material, its tree species, its rock colour, its
// props and its ambient bed, and each settlement derives an archetype from the
// biome it stands in, so a desert town is built differently from a forest one.
//
// This module is pure data plus two deterministic lookups, which keeps it
// importable by both the world builder and the test suite without a canvas.

import type { SfxId } from "../engine/audio";
import { ATLAS_TILE as T } from "../engine/textures";
import type { Rgb } from "./houses";

export type BiomeId =
  | "north"
  | "forest"
  | "river"
  | "plains"
  | "steppe"
  | "highland"
  | "desert"
  | "coast";

export type TreeKind =
  | "pine"
  | "birch"
  | "oak"
  | "olive"
  | "palm"
  | "acacia"
  | "dead"
  | "cactus"
  | "shrub";

export type PropKind =
  | "boulder"
  | "cliff"
  | "cairn"
  | "standing_stone"
  | "ruin"
  | "shrine"
  | "waystone"
  | "flowers"
  | "grass"
  | "reeds"
  | "campfire"
  | "tent"
  | "hay"
  | "cart"
  | "barrel"
  | "crate";

export type Biome = {
  id: BiomeId;
  name: string;
  groundTile: number;
  groundTint: Rgb;
  /** trees get planted from this weighted list */
  trees: TreeKind[];
  /** foliage tint multiplier, so the same rig reads as pine, olive or palm */
  foliage: Rgb;
  /** trunk tint multiplier */
  bark: Rgb;
  rockTile: number;
  rockTint: Rgb;
  /** 0..1 chance a sample becomes a tree, a rock, or a scattered prop */
  treeChance: number;
  rockChance: number;
  propChance: number;
  props: PropKind[];
  ambience: SfxId;
};

export const BIOMES: Record<BiomeId, Biome> = {
  north: {
    id: "north",
    name: "Northern Reach",
    groundTile: T.GRASS,
    groundTint: [0.7, 0.8, 0.94],
    trees: ["pine", "pine", "pine", "birch", "dead"],
    foliage: [0.62, 0.78, 0.78],
    bark: [0.72, 0.7, 0.72],
    rockTile: T.BASALT,
    rockTint: [0.8, 0.86, 0.96],
    treeChance: 0.46,
    rockChance: 0.14,
    propChance: 0.14,
    props: ["boulder", "standing_stone", "cairn", "ruin", "flowers", "waystone"],
    ambience: "wind",
  },
  forest: {
    id: "forest",
    name: "Deepwood",
    groundTile: T.GRASS,
    groundTint: [0.72, 0.88, 0.62],
    trees: ["oak", "birch", "pine", "dead"],
    foliage: [0.66, 0.92, 0.58],
    bark: [0.86, 0.8, 0.7],
    rockTile: T.MOSSY,
    rockTint: [0.86, 0.92, 0.84],
    treeChance: 0.58,
    rockChance: 0.1,
    propChance: 0.14,
    props: ["boulder", "ruin", "shrine", "flowers", "grass", "cart"],
    ambience: "crows",
  },
  river: {
    id: "river",
    name: "River Vale",
    groundTile: T.GRASS,
    groundTint: [0.9, 1.02, 0.74],
    trees: ["oak", "olive", "birch", "shrub"],
    foliage: [0.82, 1, 0.6],
    bark: [0.9, 0.82, 0.7],
    rockTile: T.RUBBLE,
    rockTint: [0.94, 0.94, 0.9],
    treeChance: 0.3,
    rockChance: 0.06,
    propChance: 0.22,
    props: ["flowers", "grass", "reeds", "hay", "barrel", "crate", "cart", "shrine"],
    ambience: "waves",
  },
  plains: {
    id: "plains",
    name: "Open Plains",
    groundTile: T.GRASS_DRY,
    groundTint: [1, 0.98, 0.82],
    trees: ["oak", "shrub", "dead"],
    foliage: [0.9, 0.9, 0.6],
    bark: [0.88, 0.8, 0.68],
    rockTile: T.RUBBLE,
    rockTint: [0.96, 0.94, 0.88],
    treeChance: 0.14,
    rockChance: 0.07,
    propChance: 0.26,
    props: ["flowers", "grass", "hay", "waystone", "cart", "campfire", "cairn"],
    ambience: "wind",
  },
  steppe: {
    id: "steppe",
    name: "Eastern Steppe",
    groundTile: T.GRASS_DRY,
    groundTint: [1.04, 0.94, 0.7],
    trees: ["acacia", "shrub", "dead", "olive"],
    foliage: [0.88, 0.82, 0.5],
    bark: [0.9, 0.78, 0.6],
    rockTile: T.MUD,
    rockTint: [1, 0.94, 0.84],
    treeChance: 0.16,
    rockChance: 0.1,
    propChance: 0.26,
    props: ["grass", "cairn", "tent", "campfire", "hay", "waystone", "ruin"],
    ambience: "wind",
  },
  highland: {
    id: "highland",
    name: "Western Highlands",
    groundTile: T.MOSSY,
    groundTint: [0.82, 0.9, 0.82],
    trees: ["pine", "dead", "birch", "shrub"],
    foliage: [0.6, 0.78, 0.62],
    bark: [0.74, 0.72, 0.7],
    rockTile: T.BASALT,
    rockTint: [0.9, 0.92, 0.96],
    treeChance: 0.3,
    rockChance: 0.24,
    propChance: 0.16,
    props: ["boulder", "cliff", "cairn", "standing_stone", "ruin", "shrine", "grass"],
    ambience: "wind",
  },
  desert: {
    id: "desert",
    name: "Southern Sands",
    groundTile: T.SAND,
    groundTint: [1.04, 0.98, 0.86],
    trees: ["palm", "acacia", "cactus", "dead", "shrub"],
    foliage: [0.84, 0.82, 0.5],
    bark: [0.94, 0.84, 0.64],
    rockTile: T.SANDSTONE,
    rockTint: [1.04, 0.96, 0.82],
    treeChance: 0.12,
    rockChance: 0.16,
    propChance: 0.2,
    props: ["boulder", "ruin", "shrine", "tent", "campfire", "waystone", "grass"],
    ambience: "wind",
  },
  coast: {
    id: "coast",
    name: "Silver Coast",
    groundTile: T.SAND,
    groundTint: [0.98, 1, 1],
    trees: ["palm", "shrub", "dead"],
    foliage: [0.7, 0.86, 0.62],
    bark: [0.86, 0.8, 0.7],
    rockTile: T.RUBBLE,
    rockTint: [0.98, 1, 1.02],
    treeChance: 0.14,
    rockChance: 0.18,
    propChance: 0.26,
    props: ["reeds", "boulder", "ruin", "cart", "barrel", "crate", "campfire"],
    ambience: "waves",
  },
};

/**
 * The basin in one function: north of the Kingsroad is cold, the east is open
 * steppe, the far south is sand, the south-west is highland, the centre is the
 * river vale, and the last strip before the Silver Sea is coast.
 */
export function biomeAt(x: number, z: number): BiomeId {
  if (x > 118) return "coast";
  // The south-west is highland even where it reaches the same latitude as the
  // southern sands; the two powers do not share a landscape.
  if (x < -52 && z > 8) return "highland";
  // The Sultanate's heartland pushes the sand north of the latitude line.
  if (z > 30 && x > 15) return "desert";
  if (z > 62) return "desert";
  if (x > 52) return "steppe";
  if (z < -58) return "north";
  if (Math.abs(x) < 30) return "river";
  if (z < 10) return "forest";
  return "plains";
}

export function biomeOf(id: BiomeId): Biome {
  return BIOMES[id];
}

export type SettlementArchetype =
  | "northern_fort"
  | "river_fort"
  | "desert_fort"
  | "clan_fort"
  | "tribal_fort"
  | "coastal_fort"
  | "capital"
  | "port_city"
  | "tribal_city"
  | "desert_city"
  | "clan_city"
  | "trade_town"
  | "port_town"
  | "mining_town"
  | "military_town"
  | "desert_town"
  | "farming_village"
  | "forest_village"
  | "mountain_village"
  | "river_village"
  | "coastal_village"
  | "desert_village"
  | "tribal_village";

export type ArchetypeInput = {
  kind: "village" | "town" | "castle" | "city";
  x: number;
  z: number;
  port?: boolean;
};

/** A settlement's architecture follows the ground it stands on. */
export function archetypeOf(site: ArchetypeInput): SettlementArchetype {
  const biome = biomeAt(site.x, site.z);
  if (site.kind === "castle") {
    switch (biome) {
      case "north": return "northern_fort";
      case "forest": return "northern_fort";
      case "desert": return "desert_fort";
      case "highland": return "clan_fort";
      case "steppe": return "tribal_fort";
      case "coast": return "coastal_fort";
      default: return "river_fort";
    }
  }
  if (site.kind === "city") {
    if (site.port) return biome === "desert" ? "desert_city" : "port_city";
    switch (biome) {
      case "desert": return "desert_city";
      case "steppe": return "tribal_city";
      case "highland": return "clan_city";
      default: return "capital";
    }
  }
  if (site.kind === "town") {
    if (site.port) return "port_town";
    switch (biome) {
      case "desert": return "desert_town";
      case "steppe": return "trade_town";
      case "highland": return "mining_town";
      case "north": return "military_town";
      default: return "trade_town";
    }
  }
  switch (biome) {
    case "north": return "forest_village";
    case "forest": return "forest_village";
    case "desert": return "desert_village";
    case "steppe": return "tribal_village";
    case "highland": return "mountain_village";
    case "coast": return "coastal_village";
    case "river": return "river_village";
    default: return "farming_village";
  }
}

/** True when the archetype expects a quay, boats and a fish market. */
export function isMaritime(archetype: SettlementArchetype): boolean {
  return archetype === "port_city" || archetype === "port_town" ||
    archetype === "coastal_village" || archetype === "coastal_fort";
}
