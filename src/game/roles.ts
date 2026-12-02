// Who stands in the world.
//
// A garrison is not six copies of one soldier, and a village is not six copies
// of one peasant. A role decides a figure's clothes, hat, tools, weapon and
// silhouette, and the world assigns roles from the settlement archetype and the
// unit's place in the line. Roles are deterministic, so saves keep them.

import type { Rgb } from "./houses";
import type { SettlementArchetype } from "./biomes";

export type RoleId =
  | "villager"
  | "farmer"
  | "merchant"
  | "craftsman"
  | "blacksmith"
  | "worker"
  | "sailor"
  | "nomad"
  | "prisoner"
  | "noble"
  | "guard"
  | "infantry"
  | "archer"
  | "cavalry"
  | "officer"
  | "commander"
  | "tribal_leader"
  | "king"
  | "queen"
  | "bandit"
  | "mercenary"
  | "caravan";

export type Role = {
  id: RoleId;
  name: string;
  /** civilians wander and never fight; soldiers and leaders fight */
  civilian: boolean;
  /** combat silhhouette: what the rig holds and how it rides */
  weapon: "house" | "bow" | "sword" | "staff" | "tool" | "none";
  mount: boolean;
  /** cloth colours for the body, picked to read against the house palette */
  cloth: Rgb;
  hat: "none" | "straw" | "cap" | "hood" | "wrap" | "helm" | "plume" | "crown";
  accent: Rgb;
};

export const ROLES: Record<RoleId, Role> = {
  villager: {
    id: "villager", name: "Villager", civilian: true, weapon: "none", mount: false,
    cloth: [0.7, 0.62, 0.46], hat: "hood", accent: [0.82, 0.74, 0.56],
  },
  farmer: {
    id: "farmer", name: "Farmer", civilian: true, weapon: "tool", mount: false,
    cloth: [0.58, 0.52, 0.34], hat: "straw", accent: [0.88, 0.8, 0.52],
  },
  merchant: {
    id: "merchant", name: "Merchant", civilian: true, weapon: "none", mount: false,
    cloth: [0.5, 0.32, 0.44], hat: "cap", accent: [0.92, 0.74, 0.32],
  },
  craftsman: {
    id: "craftsman", name: "Craftsman", civilian: true, weapon: "tool", mount: false,
    cloth: [0.46, 0.44, 0.38], hat: "cap", accent: [0.76, 0.66, 0.44],
  },
  blacksmith: {
    id: "blacksmith", name: "Blacksmith", civilian: true, weapon: "tool", mount: false,
    cloth: [0.3, 0.26, 0.22], hat: "none", accent: [0.5, 0.5, 0.54],
  },
  worker: {
    id: "worker", name: "Worker", civilian: true, weapon: "tool", mount: false,
    cloth: [0.54, 0.46, 0.34], hat: "cap", accent: [0.68, 0.58, 0.4],
  },
  sailor: {
    id: "sailor", name: "Sailor", civilian: true, weapon: "none", mount: false,
    cloth: [0.26, 0.38, 0.52], hat: "cap", accent: [0.86, 0.82, 0.68],
  },
  nomad: {
    id: "nomad", name: "Nomad", civilian: true, weapon: "staff", mount: false,
    cloth: [0.62, 0.5, 0.34], hat: "wrap", accent: [0.84, 0.7, 0.4],
  },
  prisoner: {
    id: "prisoner", name: "Prisoner", civilian: true, weapon: "none", mount: false,
    cloth: [0.44, 0.42, 0.38], hat: "none", accent: [0.3, 0.28, 0.24],
  },
  noble: {
    id: "noble", name: "Noble", civilian: true, weapon: "none", mount: false,
    cloth: [0.42, 0.24, 0.4], hat: "cap", accent: [0.94, 0.8, 0.4],
  },
  guard: {
    id: "guard", name: "Guard", civilian: false, weapon: "house", mount: false,
    cloth: [0.34, 0.4, 0.5], hat: "helm", accent: [0.8, 0.82, 0.86],
  },
  infantry: {
    id: "infantry", name: "Infantry", civilian: false, weapon: "house", mount: false,
    cloth: [0.36, 0.4, 0.46], hat: "helm", accent: [0.78, 0.8, 0.84],
  },
  archer: {
    id: "archer", name: "Archer", civilian: false, weapon: "bow", mount: false,
    cloth: [0.36, 0.44, 0.32], hat: "hood", accent: [0.7, 0.62, 0.4],
  },
  cavalry: {
    id: "cavalry", name: "Cavalry", civilian: false, weapon: "sword", mount: true,
    cloth: [0.4, 0.36, 0.44], hat: "helm", accent: [0.86, 0.8, 0.56],
  },
  officer: {
    id: "officer", name: "Officer", civilian: false, weapon: "house", mount: false,
    cloth: [0.42, 0.32, 0.44], hat: "plume", accent: [0.94, 0.78, 0.34],
  },
  commander: {
    id: "commander", name: "Commander", civilian: false, weapon: "house", mount: false,
    cloth: [0.48, 0.28, 0.36], hat: "plume", accent: [1, 0.84, 0.4],
  },
  tribal_leader: {
    id: "tribal_leader", name: "Tribal Leader", civilian: false, weapon: "house", mount: true,
    cloth: [0.52, 0.3, 0.2], hat: "plume", accent: [0.9, 0.74, 0.36],
  },
  king: {
    id: "king", name: "King", civilian: false, weapon: "sword", mount: false,
    cloth: [0.44, 0.18, 0.24], hat: "crown", accent: [1, 0.84, 0.34],
  },
  queen: {
    id: "queen", name: "Queen", civilian: false, weapon: "sword", mount: false,
    cloth: [0.5, 0.2, 0.42], hat: "crown", accent: [1, 0.86, 0.44],
  },
  bandit: {
    id: "bandit", name: "Bandit", civilian: false, weapon: "sword", mount: false,
    cloth: [0.3, 0.26, 0.22], hat: "hood", accent: [0.56, 0.4, 0.28],
  },
  mercenary: {
    id: "mercenary", name: "Mercenary", civilian: false, weapon: "house", mount: false,
    cloth: [0.36, 0.36, 0.3], hat: "helm", accent: [0.7, 0.64, 0.4],
  },
  caravan: {
    id: "caravan", name: "Caravan Hand", civilian: false, weapon: "staff", mount: false,
    cloth: [0.56, 0.44, 0.3], hat: "wrap", accent: [0.82, 0.7, 0.42],
  },
};

export function roleOf(id: string | undefined): Role {
  return ROLES[(id as RoleId) ?? "villager"] ?? ROLES.villager;
}

/** Civilian trades that make a settlement look like it does a job. */
const CIVILIAN_POOL: Record<string, RoleId[]> = {
  farming_village: ["farmer", "farmer", "villager", "craftsman", "worker"],
  forest_village: ["worker", "craftsman", "villager", "farmer"],
  mountain_village: ["worker", "craftsman", "blacksmith", "villager"],
  river_village: ["sailor", "farmer", "craftsman", "villager"],
  coastal_village: ["sailor", "sailor", "merchant", "craftsman"],
  desert_village: ["nomad", "nomad", "merchant", "craftsman"],
  tribal_village: ["nomad", "nomad", "worker", "craftsman"],
  trade_town: ["merchant", "merchant", "craftsman", "blacksmith", "villager"],
  port_town: ["sailor", "sailor", "merchant", "craftsman", "worker"],
  mining_town: ["worker", "blacksmith", "craftsman", "merchant"],
  military_town: ["craftsman", "merchant", "blacksmith", "farmer"],
  desert_town: ["nomad", "merchant", "craftsman", "sailor"],
  capital: ["merchant", "craftsman", "noble", "blacksmith", "villager"],
  port_city: ["sailor", "merchant", "craftsman", "worker", "noble"],
  tribal_city: ["nomad", "merchant", "craftsman", "worker"],
  desert_city: ["nomad", "merchant", "craftsman", "noble"],
  clan_city: ["craftsman", "blacksmith", "farmer", "merchant"],
  northern_fort: ["craftsman", "worker", "farmer"],
  river_fort: ["craftsman", "farmer", "merchant"],
  desert_fort: ["nomad", "craftsman", "merchant"],
  clan_fort: ["blacksmith", "worker", "craftsman"],
  tribal_fort: ["nomad", "worker", "craftsman"],
  coastal_fort: ["sailor", "worker", "craftsman"],
};

export function civilianRole(archetype: SettlementArchetype, index: number): RoleId {
  const pool = CIVILIAN_POOL[archetype] ?? ["villager", "farmer", "craftsman"];
  return pool[index % pool.length];
}

/** Garrison ranks: a castle keeps officers beside its guards, a village does not. */
export function garrisonRole(kind: "village" | "town" | "castle" | "city", index: number): RoleId {
  if (kind === "castle") {
    return index === 0 ? "commander" : index % 4 === 0 ? "officer" : "guard";
  }
  if (kind === "city") return index % 5 === 0 ? "officer" : "guard";
  if (kind === "town") return index % 4 === 0 ? "archer" : "guard";
  return "guard";
}

/** Field patrols mix foot, bow and horse so a warband has a real silhouette. */
export function patrolRole(index: number): RoleId {
  const pattern: RoleId[] = ["infantry", "infantry", "archer", "cavalry"];
  return pattern[index % pattern.length];
}
