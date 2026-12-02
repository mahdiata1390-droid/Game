// The playable medieval world: settlements, warbands, day/night and combat.
// Everything is authored in code, so the whole world is ~40 KB of source and
// no binary asset pack is required to boot.

import { clamp, angleDelta, lerp, type Vec3 } from "../engine/math";
import { World, type Entity } from "../engine/ecs";
import { ATLAS_TILE as TILE } from "../engine/textures";
import type { Input } from "../engine/input";
import type { Camera, Instance, Light } from "../engine/renderer";
import { buildSettlement as buildSettlementGeometry } from "./architecture";
import type { SfxId } from "../engine/audio";
import { emitFigure } from "./figures";
import { CHAMPIONS, houseOf, unitTitle, WEAPON_PROFILE, type HouseId } from "./houses";
import {
  archetypeOf, biomeAt, biomeOf,
  type Biome, type PropKind, type TreeKind,
} from "./biomes";
import {
  civilianRole, garrisonRole, patrolRole, type RoleId,
} from "./roles";
import { ITEMS, rollLoot, type ItemId } from "./items";
import { COAST_X, MAP_HALF, SITES, type Site } from "./geography";
import { Kingdom } from "./kingdom";

export type Transform = {
  x: number; y: number; z: number;
  yaw: number; pitch: number;
  sx: number; sy: number; sz: number;
};

export type Appearance = {
  r: number; g: number; b: number;
  tile: number;
  repeat: number;
  /** optional independent vertical tiling for long surfaces */
  repeatY?: number;
  emissive: number;
  flash: number;
};

export type Body = { hx: number; hz: number; solid: boolean };

export type Character = {
  name: string;
  faction: "player" | "ally" | "enemy";
  /** owning house id; absent in scenes saved before houses existed */
  house?: string;
  hp: number;
  maxHp: number;
  speed: number;
  damage: number;
  cooldown: number;
  respawn: number;
  /** townsfolk: they wander, they never fight */
  civilian?: boolean;
  /** trade or rank, which decides the figure's clothes, tools and mount */
  role?: RoleId;
};

export type Unit = {
  homeX: number;
  homeZ: number;
  wanderT: number;
  target: Entity;
};

export type Meta = { name: string; group: string };

/** Bump whenever the generated world changes, so old saves are refused. */
const WORLD_BUILD = "forge-world-3";

const SETTLEMENTS = SITES;

type SettlementDef = Site;

// The company camps on the open field south of its camp, with the tents behind
// the camera instead of between it and the player.
const SPAWN: Vec3 = { x: -8, y: 0, z: 58 };

/** R,G,B multiply, used to tint one authored colour into a biome's palette. */
function shade(color: [number, number, number], tint: [number, number, number]): [number, number, number] {
  return [color[0] * tint[0], color[1] * tint[1], color[2] * tint[2]];
}

/** Keep wild trees and rocks off the four authored roads. */
function onRoad(x: number, z: number): boolean {
  if (Math.abs(z + 40) < 5.5 && Math.abs(x) < 80) return true;
  if (Math.abs(x) < 6 && z > -18 && z < 80) return true;
  if (Math.abs(x + 84) < 6 + Math.abs(z - 66) * 0.22 && z > 18 && z < 115) return true;
  if (Math.abs(x - 96) < 5 && z > 5 && z < 160) return true;
  return false;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MedievalWorld {
  readonly world = new World();
  player: Entity = 0;
  gold = 250;
  day = 1;
  hour = 8;
  /** what the player has looted or been given, keyed by item id */
  inventory: Record<ItemId, number> = { bread: 2, potion: 1, iron: 0, cloth: 0, relic: 0 };
  /** entities removed by combat, so a save keeps them dead */
  readonly fallen = new Set<Entity>();
  /**
   * Counts of authored ecology, keyed `tree:pine`, `prop:ruin`, `ground:desert`.
   * The world authors trees and ground without Meta entries to keep the editor
   * hierarchy readable; this census is how tooling and tests can still see it.
   */
  readonly ecology: Record<string, number> = {};
  aliveAllies = 0;
  aliveEnemies = 0;
  log = "Click or press Space to strike.";
  /** the campaign that runs on top of the sandbox, one tick per in-game day */
  readonly kingdom = new Kingdom();
  /** set by the host so the sandbox can score its own combat */
  onSound?: (id: SfxId) => void;
  private spawnCooldown = 0;
  private random = rng(20261125);
  /**
   * Solid bodies never move, so collisions are answered from a coarse grid
   * instead of testing every wall in the basin for every walking figure.
   */
  private bodyGrid = new Map<string, Entity[]>();
  private bodyGridAge = 0;
  /** per settlement: the blocks whose cloth carries the owner's arms */
  private siteBlocks = new Map<string, Entity[]>();
  /** per settlement: the soldiers and townsfolk standing in it */
  private siteGarrisons = new Map<string, Entity[]>();
  /** last owner the sandbox has drawn, so a capture can be repainted */
  private siteOwners = new Map<string, HouseId>();
  /** previous positions, so figures know whether they are walking */
  private lastPositions = new Map<Entity, { x: number; z: number }>();
  /**
   * Static scenery, bucketed by a 20-unit grid. Drawing used to walk every
   * entity in the basin each frame; now it only walks the chunks inside the fog
   * radius, which is what keeps forty thousand authored pieces affordable.
   */
  private staticChunks = new Map<string, Entity[]>();
  private flameId: Entity = 0;
  private static readonly CHUNK = 20;

  constructor(build = true) {
    if (build) this.build();
  }

  /** Recompute faction counts after loading a scene from disk. */
  refresh(): void {
    this.countLiving();
  }

  /**
   * Advance the clock by a whole day from outside the frame loop — the council
   * uses this so a campaign can be played without walking the valley.
   */
  advanceDay(): void {
    this.day += 1;
    this.hour = 8;
    this.kingdom.advanceDay();
    // The council map and the basin are the same world: a holding that changed
    // hands overnight must fly its new banner before the player walks in.
    this.applyTerritory();
  }

  /**
   * Repaint every settlement whose owner changed in the campaign: banners and
   * pennants take the new house's arms, and its garrison turns to face the
   * company as friend or foe depending on whether their power is at war.
   */
  applyTerritory(): void {
    let changed = false;
    for (const site of SETTLEMENTS) {
      const holding = this.kingdom.holding(site.id);
      if (!holding) continue;
      const previous = this.siteOwners.get(site.id) ?? (site.owner as HouseId);
      if (previous === holding.owner) continue;
      this.siteOwners.set(site.id, holding.owner);
      const oldHouse = houseOf(previous);
      const newHouse = houseOf(holding.owner);

      for (const id of this.siteBlocks.get(site.id) ?? []) {
        const a = this.world.get<Appearance>(id, "Appearance");
        if (!a) continue;
        // Only the heraldry cloth changes: the town keeps its own masonry and
        // roofline, which is what a captured town actually looks like.
        if (a.tile === oldHouse.heraldry) {
          a.tile = newHouse.heraldry;
          a.r = newHouse.banner[0];
          a.g = newHouse.banner[1];
          a.b = newHouse.banner[2];
        }
        if (a.tile === oldHouse.stone) a.tile = newHouse.stone;
      }

      const atWar = this.kingdom.isAtWar(this.kingdom.player, holding.owner);
      for (const id of this.siteGarrisons.get(site.id) ?? []) {
        const c = this.world.get<Character>(id, "Character");
        const a = this.world.get<Appearance>(id, "Appearance");
        if (!c || !a) continue;
        c.house = holding.owner;
        c.faction = holding.owner === this.kingdom.player || !atWar ? "ally" : "enemy";
        a.r = newHouse.banner[0];
        a.g = newHouse.banner[1];
        a.b = newHouse.banner[2];
      }

      this.log = `${site.name} now answers to ${newHouse.name}.`;
      changed = true;
    }
    if (changed) {
      this.countLiving();
    }
  }

  /** Use a satchel item on the player. Returns the log line that resulted. */
  useItem(id: ItemId): string {
    const item = ITEMS[id];
    const count = this.inventory[id] ?? 0;
    if (count <= 0) {
      this.log = `No ${item.name.toLowerCase()} left in the satchel.`;
      return this.log;
    }
    if (item.heal <= 0) {
      this.log = `${item.name} is trade goods, not something you can eat or drink.`;
      return this.log;
    }
    const c = this.world.get<Character>(this.player, "Character");
    if (!c) {
      this.log = "There is no one to use that on.";
      return this.log;
    }
    if (c.hp >= c.maxHp) {
      this.log = `You are unhurt; keep the ${item.name.toLowerCase()} for later.`;
      return this.log;
    }
    const before = c.hp;
    c.hp = Math.min(c.maxHp, c.hp + item.heal);
    this.inventory[id] = count - 1;
    this.log = `You use the ${item.name.toLowerCase()} and recover ${Math.round(c.hp - before)} health.`;
    this.onSound?.("page");
    return this.log;
  }

  /** The player entity, or 0 when a loaded scene does not contain one. */
  findPlayer(): Entity {
    const found = this.world.query("Player", "Transform");
    return found.length > 0 ? found[0] : 0;
  }

  // ---------------------------------------------------------------- authoring

  add(
    name: string,
    group: string,
    x: number, y: number, z: number,
    sx: number, sy: number, sz: number,
    color: [number, number, number],
    options: {
      tile?: number; repeat?: number; repeatY?: number; emissive?: number;
      yaw?: number; pitch?: number; body?: Body; meta?: boolean;
    } = {},
  ): Entity {
    return this.world.create({
      Transform: { x, y, z, yaw: options.yaw ?? 0, pitch: options.pitch ?? 0, sx, sy, sz },
      Appearance: {
        r: color[0], g: color[1], b: color[2],
        tile: options.tile ?? -1,
        repeat: options.repeat ?? 1,
        repeatY: options.repeatY ?? options.repeat ?? 1,
        emissive: options.emissive ?? 0,
        flash: 0,
      },
      ...(options.body ? { Body: options.body } : {}),
      ...(options.meta === false ? {} : { Meta: { name, group } }),
    });
  }

  addCharacter(
    name: string,
    faction: Character["faction"],
    x: number,
    z: number,
    hp: number,
    houseId = "free_company",
    civilian = false,
    role: RoleId = civilian ? "villager" : "infantry",
  ): Entity {
    const house = houseOf(houseId);
    const profile = WEAPON_PROFILE[house.weapon];
    const base = faction === "player" ? 18 : faction === "enemy" ? 8 : 9;
    const walk = faction === "player" ? 5.6 : faction === "ally" ? 3.4 : 2.8;
    const id = this.world.create({
      Transform: { x, y: 0, z, yaw: 0, pitch: 0, sx: 1, sy: 1, sz: 1 },
      Appearance: {
        r: house.banner[0], g: house.banner[1], b: house.banner[2],
        tile: -1, repeat: 1, emissive: 0, flash: 0,
      },
      Character: {
        name, faction, house: house.id, hp, maxHp: hp,
        speed: civilian ? 1.6 : walk * profile.speed,
        damage: civilian ? 0 : Math.round(base * profile.damage),
        cooldown: 0, respawn: 0, role,
        ...(civilian ? { civilian: true } : {}),
      },
      Unit: { homeX: x, homeZ: z, wanderT: this.random() * 3, target: 0 },
      Body: { hx: 0.35, hz: 0.35, solid: false },
      Meta: {
        name,
        group: civilian
          ? "Populace"
          : faction === "player" ? "Player" : faction === "ally" ? "Warband" : "Enemies",
      },
      ...(faction === "player" ? { Player: {} } : {}),
    });
    return id;
  }

  private build(): void {
    // Ground, coast and roads
    this.add("Ground", "Terrain", 0, -1.1, 0, 380, 2, 380, [1, 1, 1], {
      tile: TILE.GRASS, repeat: 152, meta: false,
    });
    this.add("Shoreline", "Terrain", COAST_X - 3, -0.12, 0, 8, 0.2, 380, [1, 1, 1], {
      tile: TILE.SAND, repeat: 3, repeatY: 120, meta: false,
    });
    this.add("The Silver Sea", "Terrain", COAST_X + 22, 0.04, 0, 44, 0.1, 380, [1, 1, 1], {
      tile: TILE.WATER, repeat: 12, repeatY: 100, emissive: 0.08, meta: false,
    });
    this.add("Kingsroad", "Terrain", 0, -0.02, -40, 150, 0.06, 7, [1, 1, 1], {
      tile: TILE.DIRT, repeat: 75, repeatY: 3.5, meta: false,
    });
    this.add("South Road", "Terrain", 0, -0.02, 30, 9, 0.06, 92, [1, 1, 1], {
      tile: TILE.DIRT, repeat: 4.5, repeatY: 46, meta: false,
    });
    this.add("West Road", "Terrain", -84, -0.02, 66, 96, 0.06, 6, [1, 1, 1], {
      tile: TILE.DIRT, repeat: 48, repeatY: 3, yaw: 0.22, meta: false,
    });
    this.add("Coast Road", "Terrain", 96, -0.02, 84, 6, 0.06, 150, [1, 1, 1], {
      tile: TILE.DIRT, repeat: 3, repeatY: 75, meta: false,
    });

    this.buildBiomeGround();
    for (const s of SETTLEMENTS) this.buildSettlement(s);
    this.buildWilds();
    this.buildLandmarks();
    this.buildSea();
    this.buildCamp();
    this.buildTravel();
    this.rebuildBodyGrid();
    this.indexStatic();

    // Player and warband
    this.player = this.addCharacter("You", "player", SPAWN.x, SPAWN.z, 100, "free_company", false, "king");
    const companyRoles: RoleId[] = ["officer", "infantry", "archer", "cavalry", "mercenary", "infantry"];
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2;
      this.addCharacter(
        `Warband ${unitTitle("ally", i)}`, "ally",
        SPAWN.x + Math.cos(angle) * 3.4, SPAWN.z + Math.sin(angle) * 3.4, 60,
        "free_company", false, companyRoles[i],
      );
    }

    // Hostile patrols, one or two from every rival power.
    const patrols: Array<[number, number, string, string]> = [
      [-8, -20, "Steppe Riders", "eastern_tribes"],
      [30, 10, "Redstone Guard", "eastern_tribes"],
      [-40, 24, "Clan Raiders", "western_clans"],
      [-96, 46, "Glen Prowlers", "western_clans"],
      [70, 40, "Sahr Lancers", "southern_sultanate"],
      [96, 118, "Sunmarch Riders", "southern_sultanate"],
      [-84, -34, "Frost Wolf Pack", "north_kingdom"],
      [18, -66, "Ford Halberdiers", "river_kingdom"],
    ];
    for (const [px, pz, squad, houseId] of patrols) {
      for (let i = 0; i < 4; i++) {
        const id = this.addCharacter(
          `${squad} ${unitTitle("enemy", i)}`, "enemy",
          px + (this.random() - 0.5) * 4, pz + (this.random() - 0.5) * 4, 45, houseId,
          false, patrolRole(i),
        );
        this.world.require<Unit>(id, "Unit").homeX = px;
        this.world.require<Unit>(id, "Unit").homeZ = pz;
      }
    }

    this.countLiving();
  }

  private buildSettlement(s: SettlementDef): void {
    const house = houseOf(s.owner);
    const blocks: Entity[] = [];

    buildSettlementGeometry(
      {
        block: (request) => {
          const id = this.add(
            request.name, request.group,
            request.x, request.y, request.z,
            request.sx, request.sy, request.sz,
            request.color,
            {
              tile: request.tile,
              repeat: request.repeat,
              repeatY: request.repeatY,
              emissive: request.emissive,
              yaw: request.yaw,
              pitch: request.pitch,
              body: request.solid
                ? { hx: Math.max(0.5, request.sx / 2), hz: Math.max(0.5, request.sz / 2), solid: true }
                : undefined,
            },
          );
          blocks.push(id);
        },
        random: () => this.random(),
      },
      s,
      house,
    );
    this.siteBlocks.set(s.id, blocks);
    this.siteOwners.set(s.id, s.owner as HouseId);
    const garrison: Entity[] = [];

    // Garrison: soldiers of the owning house carrying its signature weapon.
    const guards = s.kind === "castle" ? 7 : s.kind === "city" ? 6 : s.kind === "town" ? 4 : 2;
    for (let i = 0; i < guards; i++) {
      const a = (i / guards) * Math.PI * 2 + 0.35;
      const radius = s.kind === "castle" ? 11.5 : s.kind === "city" ? 10.5 : 6.5;
      garrison.push(this.addCharacter(
        `${s.name} ${unitTitle("ally", i)}`, "ally",
        s.x + Math.sin(a) * radius, s.z + Math.cos(a) * radius,
        s.kind === "castle" ? 85 : 65, s.owner,
        false, garrisonRole(s.kind, i),
      ));
    }

    // Every castle and city is held by a named commander; a capital seats its ruler.
    if (s.kind === "castle" || s.kind === "city") {
      const champion = `${CHAMPIONS[s.owner] ?? "Warden"} of ${s.name}`;
      garrison.push(this.addCharacter(champion, "ally", s.x + 2.2, s.z + 2.6, 150, s.owner, false, "commander"));
    }
    if (s.kind === "city") {
      const style = house.style;
      const rulerRole: RoleId = style === "desert" ? "queen" : style === "steppe" ? "tribal_leader" : "king";
      const seat = `${["The Seat of", "The Court of", "The Hall of"][s.population % 3]} ${s.name}`;
      garrison.push(this.addCharacter(seat, "ally", s.x - 3.4, s.z + 2.2, 240, s.owner, false, rulerRole));
    }

    // Civilians: the reason a town looks inhabited rather than garrisoned, and
    // the reason it looks like it does a particular job.
    const archetype = archetypeOf(s);
    const residents = Math.min(12, Math.max(4, Math.round(s.population / 150)));
    for (let i = 0; i < residents; i++) {
      const a = this.random() * Math.PI * 2;
      const radius = s.kind === "village" ? 3.4 + this.random() * 5 : 5.6 + this.random() * 7;
      const role = civilianRole(archetype, i);
      garrison.push(this.addCharacter(
        `${s.name} ${this.roleName(role)} ${i + 1}`, "ally",
        s.x + Math.sin(a) * radius, s.z + Math.cos(a) * radius,
        40, s.owner, true, role,
      ));
    }
    this.siteGarrisons.set(s.id, garrison);
  }

  private note(kind: string): void {
    this.ecology[kind] = (this.ecology[kind] ?? 0) + 1;
  }

  private roleName(role: RoleId): string {
    return role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // ------------------------------------------------------- biome ground

  /**
   * A patchwork of biome cells over the base terrain. Each cell takes the
   * ground material, tint and a little jitter of the biome under its centre,
   * which breaks the square edges without needing a heightfield.
   */
  private buildBiomeGround(): void {
    const cell = 20;
    const steps = Math.ceil((MAP_HALF * 2) / cell);
    for (let ix = 0; ix < steps; ix++) {
      for (let iz = 0; iz < steps; iz++) {
        const x = -MAP_HALF + cell / 2 + ix * cell;
        const z = -MAP_HALF + cell / 2 + iz * cell;
        if (x > COAST_X - 6) continue;
        const biome = biomeOf(biomeAt(x, z));
        this.note(`ground:${biome.id}`);
        const jitter = 0.92 + this.random() * 0.16;
        this.add(
          `Ground · ${biome.name}`, "Terrain",
          x + (this.random() - 0.5) * 2, -0.07, z + (this.random() - 0.5) * 2,
          cell + 1.2, 0.04, cell + 1.2,
          [biome.groundTint[0] * jitter, biome.groundTint[1] * jitter, biome.groundTint[2] * jitter],
          { tile: biome.groundTile, repeat: cell / 2.6 },
        );
      }
    }
  }

  // ---------------------------------------------------- wilds and props

  private buildWilds(): void {
    const samples = 5200;
    for (let i = 0; i < samples; i++) {
      const x = (this.random() - 0.5) * 332;
      const z = (this.random() - 0.5) * 332;
      if (x > COAST_X - 5) continue;
      if (Math.hypot(x - SPAWN.x, z - SPAWN.z) < 12) continue;
      if (onRoad(x, z)) continue;
      if (SETTLEMENTS.some((s) => Math.hypot(x - s.x, z - s.z) < 15)) continue;
      const biome = biomeOf(biomeAt(x, z));
      const roll = this.random();
      const treeEdge = biome.treeChance;
      const rockEdge = treeEdge + biome.rockChance;
      const propEdge = rockEdge + biome.propChance;
      if (roll < treeEdge) {
        const kind = biome.trees[Math.floor(this.random() * biome.trees.length)];
        this.addTree(kind, x, z, biome);
      } else if (roll < rockEdge) {
        this.addRock(x, z, biome);
      } else if (roll < propEdge) {
        const kind = biome.props[Math.floor(this.random() * biome.props.length)];
        this.addProp(kind, x, z, biome);
      }
    }
  }

  private addTree(kind: TreeKind, x: number, z: number, biome: Biome): void {
    this.note(`tree:${kind}`);
    const yaw = this.random() * Math.PI;
    const bark = biome.bark;
    const leaf = biome.foliage;
    const wood: [number, number, number] = shade([0.55, 0.42, 0.3], bark);
    const group = "Wilds";
    const trunk = (h: number, w = 0.5, tilt = 0): void => {
      this.add("Tree Trunk", group, x, h * 0.5 + 0.4, z, w, h, w, wood, {
        tile: TILE.OAK, yaw, pitch: tilt, meta: false,
      });
    };
    const crown = (
      name: string, y: number, sx: number, sy: number,
      color: [number, number, number], tile: number = TILE.GRASS,
    ): void => {
      this.add(name, group, x, y, z, sx, sy, sx, color, {
        tile, repeat: 2, yaw, meta: false,
      });
    };

    switch (kind) {
      case "pine": {
        const h = 3.2 + this.random() * 3.6;
        trunk(h);
        crown("Pine Canopy", h + 1.0, 3.2, 2.4, shade([0.42, 0.62, 0.42], leaf));
        crown("Pine Canopy", h + 2.3, 2.4, 2.0, shade([0.52, 0.76, 0.5], leaf));
        crown("Pine Canopy", h + 3.5, 1.6, 1.8, shade([0.64, 0.9, 0.6], leaf));
        break;
      }
      case "birch": {
        const h = 3.0 + this.random() * 2.4;
        this.add("Birch Trunk", group, x, h * 0.5 + 0.4, z, 0.34, h, 0.34, [0.92, 0.9, 0.84], {
          tile: TILE.OAK, yaw, meta: false,
        });
        crown("Birch Canopy", h + 0.8, 3.0, 2.6, shade([0.78, 0.96, 0.58], leaf));
        crown("Birch Crown", h + 2.5, 1.9, 1.8, shade([0.9, 1.05, 0.7], leaf));
        break;
      }
      case "oak": {
        const h = 2.4 + this.random() * 2.0;
        trunk(h, 0.7);
        crown("Oak Canopy", h + 1.0, 4.6, 2.2, shade([0.5, 0.72, 0.4], leaf));
        crown("Oak Canopy", h + 2.1, 3.6, 1.8, shade([0.6, 0.84, 0.48], leaf));
        crown("Oak Canopy", h + 3.0, 2.2, 1.4, shade([0.7, 0.94, 0.56], leaf));
        break;
      }
      case "olive": {
        const h = 1.8 + this.random() * 1.4;
        trunk(h, 0.55, 0.18);
        crown("Olive Canopy", h + 0.8, 3.8, 1.8, shade([0.72, 0.84, 0.56], leaf));
        crown("Olive Crown", h + 1.9, 2.6, 1.2, shade([0.84, 0.94, 0.66], leaf));
        break;
      }
      case "palm": {
        const h = 4.2 + this.random() * 2.6;
        trunk(h, 0.4);
        crown("Palm Crown", h + 0.7, 1.4, 0.7, shade([0.6, 0.78, 0.4], leaf), TILE.THATCH);
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          this.add("Palm Frond", group, x + Math.sin(a) * 1.9, h + 1.0, z + Math.cos(a) * 1.9,
            0.55, 0.18, 3.6, shade([0.62, 0.84, 0.42], leaf), {
              tile: TILE.GRASS, yaw: a, pitch: -0.28, meta: false,
            });
        }
        break;
      }
      case "acacia": {
        const h = 3.0 + this.random() * 2.0;
        trunk(h, 0.55, 0.1);
        crown("Acacia Canopy", h + 1.2, 5.4, 0.9, shade([0.62, 0.76, 0.42], leaf));
        crown("Acacia Crown", h + 1.8, 3.4, 0.7, shade([0.72, 0.86, 0.5], leaf));
        break;
      }
      case "dead": {
        const h = 2.6 + this.random() * 2.4;
        this.add("Dead Trunk", group, x, h * 0.5 + 0.4, z, 0.42, h, 0.42, shade([0.48, 0.4, 0.34], bark), {
          tile: TILE.OAK, yaw, meta: false,
        });
        for (let i = 0; i < 3; i++) {
          const a = yaw + i * 2.1;
          this.add("Dead Branch", group, x + Math.sin(a) * 0.6, h * 0.72 + i * 0.4, z + Math.cos(a) * 0.6,
            0.18, 1.8, 0.18, shade([0.44, 0.36, 0.3], bark), {
              tile: TILE.OAK, yaw: a, pitch: 0.8, meta: false,
            });
        }
        break;
      }
      case "cactus": {
        this.add("Cactus", group, x, 1.4, z, 0.75, 2.8, 0.75, [0.4, 0.58, 0.32], {
          tile: TILE.GRASS, yaw, meta: false,
        });
        for (const side of [-1, 1]) {
          this.add("Cactus Arm", group, x + side * 0.8, 1.6 + side * 0.3, z, 0.45, 1.2, 0.45,
            [0.46, 0.64, 0.36], { tile: TILE.GRASS, yaw, pitch: side * 0.4, meta: false });
        }
        break;
      }
      case "shrub": {
        const s = 0.9 + this.random() * 1.2;
        crown("Shrub", s * 0.5 + 0.2, s * 2.2, s * 0.9, shade([0.5, 0.66, 0.4], leaf));
        crown("Shrub", s * 0.9, s * 1.4, s * 0.7, shade([0.6, 0.78, 0.48], leaf));
        break;
      }
    }
  }

  private addRock(x: number, z: number, biome: Biome): void {
    const scale = 0.9 + this.random() * 2.2;
    const yaw = this.random() * Math.PI;
    const tint = biome.rockTint;
    if (this.random() < 0.22) {
      // A cliff face, not a pebble: stacked tilted slabs on the highland edge.
      for (let i = 0; i < 3; i++) {
        this.add("Cliff", "Wilds", x + i * 0.7, 1.0 + i * 1.35, z - i * 0.4,
          7.5 * scale, 2.6 * scale, 5.0 * scale, shade([0.9, 0.9, 0.9], tint), {
            tile: biome.rockTile, repeat: 4, yaw, pitch: 0.14, meta: false,
          });
      }
      return;
    }
    for (let i = 0; i < 2; i++) {
      this.add("Boulder", "Wilds", x + i * 0.25, scale * (0.45 + i * 0.35), z - i * 0.2,
        scale * (1 - i * 0.3), scale * 0.85, scale * 1.1, shade([0.94, 0.95, 0.96], tint), {
          tile: biome.rockTile, repeat: 1, yaw: yaw + i * 0.7, meta: false,
        });
    }
  }

  private addProp(kind: PropKind, x: number, z: number, biome: Biome): void {
    this.note(`prop:${kind}`);
    const yaw = this.random() * Math.PI;
    const stone = shade([0.94, 0.94, 0.92], biome.rockTint);
    switch (kind) {
      case "boulder":
        this.addRock(x, z, biome);
        break;
      case "cliff":
        for (let i = 0; i < 2; i++) {
          this.add("Cliff", "Wilds", x + i * 0.9, 1.4 + i * 1.2, z, 6.5, 3.0, 4.4, stone, {
            tile: biome.rockTile, repeat: 4, yaw, pitch: 0.1, meta: false,
          });
        }
        break;
      case "cairn":
        for (let i = 0; i < 4; i++) {
          const s = 1.1 - i * 0.2;
          this.add("Cairn Stone", "Wilds", x, 0.3 + i * 0.34, z, s, 0.36, s, stone, {
            tile: biome.rockTile, yaw: yaw + i, meta: false,
          });
        }
        break;
      case "standing_stone":
        for (let i = 0; i < 3; i++) {
          const a = (i / 3) * Math.PI * 2;
          this.add("Standing Stone", "Wilds", x + Math.sin(a) * 2.6, 1.6, z + Math.cos(a) * 2.6,
            0.9, 3.2, 0.6, stone, { tile: biome.rockTile, yaw: a, pitch: 0.03, meta: false });
        }
        break;
      case "ruin": {
        const tint = shade([0.86, 0.86, 0.84], biome.rockTint);
        this.add("Ruin Wall", "Ruins", x, 0.9, z, 5.0, 1.8, 0.8, tint, {
          tile: biome.rockTile, repeat: 3, yaw, meta: false,
        });
        this.add("Ruin Wall", "Ruins", x + Math.cos(yaw) * 3.4, 0.7, z - Math.sin(yaw) * 3.4,
          3.0, 1.4, 0.8, tint, { tile: biome.rockTile, repeat: 2, yaw: yaw + 0.3, meta: false });
        this.add("Ruin Column", "Ruins", x - 2.2, 1.6, z + 1.6, 0.8, 3.2, 0.8, tint, {
          tile: biome.rockTile, meta: false,
        });
        this.add("Ruin Column", "Ruins", x + 2.0, 1.0, z + 1.2, 0.7, 2.0, 0.7, tint, {
          tile: biome.rockTile, pitch: 0.12, yaw: 0.4, meta: false,
        });
        for (let i = 0; i < 4; i++) {
          this.add("Ruin Rubble", "Ruins", x - 1.5 + i, 0.3, z + 0.8 + (i % 2) * 0.7,
            1.0, 0.6, 0.9, tint, { tile: biome.rockTile, yaw: i, meta: false });
        }
        break;
      }
      case "shrine":
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            this.add("Shrine Post", "Ruins", x + sx * 0.9, 1.0, z + sz * 0.9, 0.2, 2.0, 0.2,
              [0.46, 0.34, 0.22], { tile: TILE.OAK, yaw, meta: false });
          }
        }
        this.add("Shrine Canopy", "Ruins", x, 2.15, z, 2.5, 0.22, 2.5, stone, {
          tile: biome.rockTile, yaw, meta: false,
        });
        this.add("Shrine Light", "Ruins", x, 0.9, z, 0.4, 0.6, 0.4, [1, 0.78, 0.36], {
          emissive: 0.75, meta: false,
        });
        break;
      case "waystone":
        this.add("Waystone", "Wilds", x, 1.0, z, 0.5, 2.0, 0.3, stone, {
          tile: biome.rockTile, yaw, meta: false,
        });
        this.add("Waystone Mark", "Wilds", x, 1.7, z + 0.16, 0.3, 0.3, 0.06, [0.9, 0.74, 0.32], {
          emissive: 0.25, yaw, meta: false,
        });
        break;
      case "flowers":
        for (let i = 0; i < 6; i++) {
          const petal = [[0.94, 0.82, 0.42], [0.86, 0.46, 0.5], [0.6, 0.62, 0.9], [0.96, 0.94, 0.86]][i % 4] as [number, number, number];
          this.add("Wildflower", "Wilds", x + (this.random() - 0.5) * 2.4, 0.22, z + (this.random() - 0.5) * 2.4,
            0.18, 0.36, 0.18, petal, { emissive: 0.04, meta: false });
        }
        break;
      case "grass":
        for (let i = 0; i < 4; i++) {
          this.add("Tall Grass", "Wilds", x + (i - 1.5) * 0.5, 0.4, z + (this.random() - 0.5),
            0.16, 0.8, 0.16, shade([0.56, 0.7, 0.4], biome.foliage), {
              tile: TILE.GRASS, pitch: 0.12, yaw: i * 0.8, meta: false,
            });
        }
        break;
      case "reeds":
        for (let i = 0; i < 5; i++) {
          this.add("Reed", "Wilds", x + (this.random() - 0.5) * 1.6, 0.7, z + (this.random() - 0.5) * 1.6,
            0.1, 1.5, 0.1, [0.56, 0.62, 0.34], { tile: TILE.GRASS, yaw: i, meta: false });
          this.add("Reed Head", "Wilds", x + (this.random() - 0.5) * 1.6, 1.45, z + (this.random() - 0.5) * 1.6,
            0.16, 0.3, 0.16, [0.5, 0.42, 0.28], { tile: TILE.THATCH, meta: false });
        }
        break;
      case "campfire":
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          this.add("Fire Stone", "Wilds", x + Math.sin(a) * 0.9, 0.18, z + Math.cos(a) * 0.9,
            0.4, 0.3, 0.4, stone, { tile: biome.rockTile, yaw: a, meta: false });
        }
        this.add("Firewood", "Wilds", x, 0.22, z, 1.1, 0.22, 1.1, [0.5, 0.34, 0.2], {
          tile: TILE.OAK, yaw, meta: false,
        });
        this.add("Fire", "Wilds", x, 0.7, z, 0.7, 0.9, 0.7, [1, 0.6, 0.2], { emissive: 0.9, meta: false });
        break;
      case "tent": {
        const house = houseOf("free_company");
        for (const side of [-1, 1]) {
          this.add("Traveller Tent", "Wilds", x, 0.9, z + side * 0.8, 3.0, 1.8, 1.8, [0.86, 0.82, 0.7], {
            tile: TILE.CLOTH, repeat: 2, yaw, pitch: side * 0.55, meta: false,
          });
        }
        this.add("Tent Pennant", "Wilds", x, 2.1, z, 0.05, 0.7, 0.7, house.banner, {
          tile: house.heraldry, meta: false,
        });
        break;
      }
      case "hay":
        this.add("Haystack", "Wilds", x, 0.8, z, 1.8, 1.6, 1.8, [0.92, 0.84, 0.56], {
          tile: TILE.THATCH, yaw, meta: false,
        });
        break;
      case "cart":
        this.add("Cart Bed", "Wilds", x, 0.8, z, 2.6, 0.22, 1.4, [0.48, 0.34, 0.21], {
          tile: TILE.WOOD, yaw, meta: false,
        });
        for (const side of [-1, 1]) {
          this.add("Cart Wheel", "Wilds", x + Math.cos(yaw) * side * 0.7, 0.5, z - Math.sin(yaw) * side * 0.7,
            0.8, 0.8, 0.14, [0.34, 0.24, 0.16], { tile: TILE.OAK, yaw, meta: false });
        }
        break;
      case "barrel":
        this.add("Barrel", "Wilds", x, 0.6, z, 0.75, 1.1, 0.75, [0.5, 0.36, 0.22], {
          tile: TILE.OAK, yaw, meta: false,
        });
        this.add("Barrel Hoop", "Wilds", x, 0.85, z, 0.82, 0.1, 0.82, [0.3, 0.28, 0.24], {
          tile: TILE.IRON, yaw, meta: false,
        });
        break;
      case "crate":
        this.add("Crate", "Wilds", x, 0.5, z, 0.9, 0.9, 0.9, [0.56, 0.4, 0.25], {
          tile: TILE.WOOD, yaw, meta: false,
        });
        break;
    }
  }

  // ------------------------------------------------------ landmarks and sea

  /** Authored landmarks: a stone circle, roadside waystones, a coast light. */
  private buildLandmarks(): void {
    // The Ring of the Old Kings, on the highland shoulder.
    const cx = -118, cz = 118;
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      this.add("Old King Stone", "Ruins", cx + Math.sin(a) * 7, 1.9, cz + Math.cos(a) * 7,
        1.3, 3.8, 0.9, [0.86, 0.88, 0.92], {
          tile: TILE.BASALT, yaw: a, pitch: 0.04,
        });
    }
    this.add("Old King Altar", "Ruins", cx, 0.6, cz, 2.6, 1.2, 2.6, [0.94, 0.94, 0.98], {
      tile: TILE.BASALT, repeat: 2,
    });
    this.add("Old King Flame", "Ruins", cx, 1.5, cz, 0.8, 1.0, 0.8, [1, 0.7, 0.3], { emissive: 0.85 });

    // Waystones along the Kingsroad.
    for (let i = -3; i <= 3; i++) {
      this.add("Road Waystone", "Ruins", i * 23, 1.0, -44, 0.7, 2.0, 0.4, [0.9, 0.9, 0.88], {
        tile: TILE.ASHLAR, yaw: 0.1,
      });
      this.add("Road Waystone Mark", "Ruins", i * 23, 1.7, -43.8, 0.34, 0.34, 0.06,
        [0.92, 0.76, 0.34], { emissive: 0.22 });
    }

    // A hill fort ruin above the river vale.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      this.add("Hillfort Rampart", "Ruins", 64 + Math.sin(a) * 11, 1.2, -92 + Math.cos(a) * 11,
        5.4, 2.4, 1.2, [0.86, 0.86, 0.8], { tile: TILE.MOSSY, repeat: 3, yaw: a, pitch: 0.08 });
    }
    this.add("Hillfort Gate", "Ruins", 64, 2.0, -81, 4.0, 4.0, 1.2, [0.2, 0.18, 0.16], { tile: TILE.OAK });

    // A shrine on the road south of Valoria.
    this.add("Roadside Shrine", "Ruins", 18, 2.0, -10, 3.0, 4.0, 3.0, [0.94, 0.9, 0.82], {
      tile: TILE.MARBLE, repeat: 2,
    });
    this.add("Shrine Flame", "Ruins", 18, 0.8, -10, 0.5, 0.8, 0.5, [1, 0.76, 0.34], { emissive: 0.8 });
  }

  /** Ships, sea stacks and a lighthouse: the coast is content, not an edge. */
  private buildSea(): void {
    const port = SETTLEMENTS.filter((s) => s.port && s.x > 100);
    const houseFor = (index: number) => houseOf(port[index % port.length]?.owner ?? "southern_sultanate");
    const ship = (
      x: number, z: number, yaw: number, scale: number, kind: "fishing" | "merchant" | "war",
      index: number,
    ): void => {
      const house = houseFor(index);
      const hull: [number, number, number] = kind === "war" ? [0.36, 0.28, 0.22] : [0.44, 0.32, 0.2];
      this.add(`${kind} ship hull`, "Sea", x, 1.0 * scale, z, 3.2 * scale, 1.5 * scale, 11 * scale, hull, {
        tile: TILE.WOOD, repeat: 5, yaw,
      });
      this.add("Ship deck", "Sea", x, 1.85 * scale, z, 2.8 * scale, 0.22 * scale, 9.4 * scale,
        [0.72, 0.58, 0.38], { tile: TILE.WOOD, repeat: 6, yaw, meta: false });
      this.add("Ship mast", "Sea", x, 5.0 * scale, z, 0.34 * scale, 6.6 * scale, 0.34 * scale,
        [0.4, 0.3, 0.19], { tile: TILE.OAK, yaw, meta: false });
      if (kind !== "fishing") {
        this.add("Ship sail", "Sea", x, 5.2 * scale, z, 0.1 * scale, 3.6 * scale, 6.0 * scale,
          [0.94, 0.9, 0.8], { tile: TILE.CLOTH, emissive: 0.04, yaw, meta: false });
      } else {
        this.add("Fishing net", "Sea", x + 1.2, 2.4, z, 0.1, 1.6, 3.0, [0.84, 0.8, 0.66], {
          tile: TILE.CLOTH, yaw,
        });
      }
      if (kind === "war") {
        for (let i = 0; i < 5; i++) {
          this.add("Ship oar", "Sea", x + Math.cos(yaw) * (-4 + i * 2), 1.2, z - Math.sin(yaw) * (-4 + i * 2),
            4.4, 0.14, 0.2, [0.55, 0.42, 0.26], { tile: TILE.OAK, yaw, meta: false });
        }
        this.add("Ship ram", "Sea", x - Math.sin(yaw) * 5.8, 0.9, z - Math.cos(yaw) * 5.8,
          0.8, 0.8, 1.6, [0.42, 0.44, 0.48], { tile: TILE.IRON, yaw, meta: false });
      }
      this.add("Ship pennant", "Sea", x, 8.4 * scale, z, 0.06, 0.8 * scale, 1.2 * scale,
        house.banner, { tile: house.heraldry, emissive: 0.05, yaw, meta: false });
    };

    // Fishing boats along the whole coast.
    for (let i = 0; i < 8; i++) {
      const z = -140 + i * 38 + this.random() * 12;
      ship(COAST_X + 10 + this.random() * 14, z, this.random() * 0.6 - 0.3, 0.55, "fishing", i);
    }
    // Merchantmen on the sea road, and two warships on patrol.
    for (let i = 0; i < 4; i++) {
      ship(COAST_X + 26 + i * 4, -90 + i * 70, 0.08, 0.95, "merchant", i);
    }
    ship(COAST_X + 20, 32, -0.12, 1.15, "war", 0);
    ship(COAST_X + 24, -66, 0.18, 1.15, "war", 1);

    // Sea stacks and a lighthouse on the point.
    for (let i = 0; i < 5; i++) {
      const z = -120 + i * 58;
      for (let tier = 0; tier < 3; tier++) {
        this.add("Sea Stack", "Sea", COAST_X + 6 + tier * 0.4, 1.2 + tier * 2.0, z,
          5.0 - tier * 1.1, 2.8, 4.4 - tier, [0.72, 0.74, 0.78], {
            tile: TILE.BASALT, repeat: 3, yaw: i + tier,
          });
      }
    }
    const lh = houseOf("southern_sultanate");
        this.add("Lighthouse Tower", "Sea", COAST_X - 8, 9, 78, 4.6, 18, 4.6, [0.96, 0.94, 0.88], {
      tile: TILE.ASHLAR, repeat: 6,
    });
    for (let i = 0; i < 4; i++) {
      this.add("Lighthouse Band", "Sea", COAST_X - 8, 3 + i * 4.4, 78, 4.8, 0.8, 4.8, lh.banner, {
        tile: lh.heraldry, emissive: 0.06,
      });
    }
    this.add("Lighthouse Lamp", "Sea", COAST_X - 8, 18.4, 78, 2.2, 2.0, 2.2, [1, 0.86, 0.46], {
      emissive: 1,
    });
    this.add("Lighthouse Cap", "Sea", COAST_X - 8, 19.8, 78, 3.2, 0.8, 3.2, [0.36, 0.34, 0.32], {
      tile: TILE.SLATE,
    });
  }

  /** Caravans, bandit camps and the working people of the roads and ports. */
  private buildTravel(): void {
    const caravan = (x: number, z: number, houseId: string, count: number): void => {
      this.add("Caravan Wagon", "Travel", x, 0.9, z, 3.2, 0.3, 1.8, [0.48, 0.34, 0.21], {
        tile: TILE.WOOD, repeat: 2, yaw: 0.1,
      });
      for (const side of [-1, 1]) {
        this.add("Caravan Wheel", "Travel", x + side * 1.1, 0.55, z + 0.9, 0.9, 0.9, 0.16,
          [0.34, 0.24, 0.16], { tile: TILE.OAK });
      }
      this.add("Caravan Load", "Travel", x, 1.3, z, 2.8, 0.7, 1.5, [0.74, 0.62, 0.36], {
        tile: TILE.THATCH,
      });
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        this.addCharacter(
          `${houseOf(houseId).name} Caravan Hand ${i + 1}`, "ally",
          x + Math.sin(a) * 2.6, z + Math.cos(a) * 2.6, 50, houseId, false,
          i === 0 ? "merchant" : "caravan",
        );
      }
    };
    caravan(0, 18, "river_kingdom", 3);
    caravan(-52, 52, "western_clans", 3);
    caravan(96, 118, "southern_sultanate", 3);
    caravan(36, -36, "eastern_tribes", 2);

    const banditCamp = (x: number, z: number, name: string): void => {
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        this.add("Bandit Tent", "Travel", x + Math.sin(a) * 3.4, 0.9, z + Math.cos(a) * 3.4,
          2.8, 1.8, 2.4, [0.48, 0.42, 0.32], {
            tile: TILE.CLOTH, repeat: 2, yaw: -a, pitch: 0.4,
            body: i === 0 ? { hx: 1.4, hz: 1.2, solid: true } : undefined,
          });
      }
      this.add("Bandit Fire", "Travel", x, 0.6, z, 0.9, 1.0, 0.9, [1, 0.55, 0.2], { emissive: 0.9 });
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        this.addCharacter(`${name} ${unitTitle("enemy", i)}`, "enemy",
          x + Math.sin(a) * 2.4, z + Math.cos(a) * 2.4, 42, "free_company", false, "bandit");
      }
    };
    banditCamp(-96, -104, "Greywood Bandits");
    banditCamp(84, 74, "Dune Cutthroats");
    banditCamp(-46, 116, "Moor Reavers");

    // Working sailors in every coastal harbour.
    for (const site of SETTLEMENTS) {
      if (!site.port) continue;
      const count = site.x > 100 ? 4 : 2;
      for (let i = 0; i < count; i++) {
        this.addCharacter(
          `${site.name} Sailor ${i + 1}`, "ally",
          site.x + 18 + this.random() * 6, site.z - 8 + i * 4.4, 40, site.owner, true, "sailor",
        );
      }
    }

    // A free company outpost on the road: mercenaries you can see and fight beside.
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      this.addCharacter("Company Outrider", "ally", SPAWN.x - 12 + Math.sin(a) * 2.2, SPAWN.z + 6 + Math.cos(a) * 2.2,
        60, "free_company", false, i === 0 ? "officer" : "mercenary");
    }

    // Two labourers at every mine and quarry holding.
    for (const site of SETTLEMENTS) {
      if (site.resource !== "iron" && site.resource !== "stone") continue;
      for (let i = 0; i < 2; i++) {
        this.addCharacter(`${site.name} Quarryman ${i + 1}`, "ally",
          site.x - 16 - i * 2, site.z + 12 + i * 1.6, 40, site.owner, true, "worker");
      }
    }
  }

  private buildCamp(): void {
    const house = houseOf("free_company");
    const cx = SPAWN.x + 5;
    const cz = SPAWN.z - 4;

    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      this.add("Campfire Stones", "Camp", cx + Math.sin(a) * 0.9, 0.16, cz + Math.cos(a) * 0.9,
        0.46, 0.36, 0.46, [0.88, 0.9, 0.94], { tile: TILE.RUBBLE, yaw: a });
    }
    this.add("Campfire Logs", "Camp", cx, 0.32, cz, 1.5, 0.28, 1.5, [0.5, 0.34, 0.2], {
      tile: TILE.OAK, yaw: 0.6, pitch: 0.12,
    });
    this.flameId = this.world.create({
      Transform: { x: cx, y: 0.82, z: cz, yaw: 0, pitch: 0, sx: 0.72, sy: 0.9, sz: 0.72 },
      Appearance: { r: 1, g: 0.6, b: 0.2, tile: -1, repeat: 1, emissive: 0.95, flash: 1 },
      Meta: { name: "Campfire Flame", group: "Camp" },
    });
    this.add("Campfire Embers", "Camp", cx, 0.26, cz, 1.5, 0.09, 1.5, [0.95, 0.34, 0.12], {
      emissive: 0.5,
    });

    const tent = (
      name: string, tx: number, tz: number, yaw: number,
      w: number, h: number, d: number,
    ) => {
      for (const side of [-1, 1]) {
        this.add(name, "Camp", tx, h * 0.5, tz + side * d * 0.26, w, h, d * 0.62,
          [0.92, 0.88, 0.78], {
            tile: TILE.CLOTH, repeat: 3, yaw, pitch: side * 0.52,
            body: side === -1 ? { hx: w / 2, hz: d / 2, solid: true } : undefined,
          });
      }
      for (const side of [-1, 1]) {
        this.add(`${name} Seam`, "Camp", tx, h * 0.55, tz + side * d * 0.52, w * 0.98, h * 0.7, 0.1,
          house.banner, { tile: house.heraldry, yaw, emissive: 0.04 });
      }
      this.add(`${name} Ridge`, "Camp", tx, h * 0.98, tz, 0.12, 0.12, d, [0.34, 0.24, 0.16], {
        tile: TILE.OAK, yaw,
      });
      this.add(`${name} Pennant`, "Camp",
        tx + Math.cos(yaw) * w * 0.5, h * 1.15, tz - Math.sin(yaw) * w * 0.5,
        0.05, 0.8, 0.9, house.banner, { tile: house.heraldry, emissive: 0.05, yaw });
    };

    tent("Pavilion", cx + 4.4, cz - 3.0, 0.3, 4.0, 2.8, 3.6);
    tent("Tent", cx - 4.0, cz - 2.2, -0.5, 2.8, 2.1, 2.8);
    tent("Tent", cx - 1.2, cz + 4.8, 0.9, 2.6, 1.9, 2.4);

    this.add("Warband Standard", "Camp", cx + 1.6, 3.6, cz - 5.6, 0.14, 7.2, 0.14,
      [0.3, 0.22, 0.15], { tile: TILE.OAK });
    this.add("Warband Banner", "Camp", cx + 1.72, 5.0, cz - 4.7, 0.06, 2.4, 2.2,
      house.banner, { tile: house.heraldry, emissive: 0.06 });

    this.add("Supply Cart Bed", "Camp", cx + 7.6, 0.95, cz + 2.4, 3.0, 0.24, 1.7,
      [0.46, 0.33, 0.21], { tile: TILE.WOOD, yaw: -0.4 });
    for (const dz of [-0.85, 0.85]) {
      this.add("Cart Wheel", "Camp", cx + 7.6, 0.6, cz + 2.4 + dz, 0.9, 0.9, 0.16,
        [0.32, 0.24, 0.16], { tile: TILE.OAK, yaw: -0.4 });
    }
    this.add("Cart Crate", "Camp", cx + 7.4, 1.32, cz + 2.5, 0.8, 0.8, 0.8, [0.52, 0.38, 0.24], {
      tile: TILE.WOOD,
    });
    this.add("Spare Spears", "Camp", cx + 6.2, 1.1, cz - 1.4, 0.8, 2.2, 0.8, [0.6, 0.45, 0.3], {
      tile: TILE.OAK, pitch: 0.22,
    });
  }

  // ------------------------------------------------------------- simulation

  update(dt: number, input: Input, cameraYaw: number, active: boolean): void {
    const player = this.world.require<Character>(this.player, "Character");
    const transform = this.world.require<Transform>(this.player, "Transform");

    if (active) {
      this.updateDayNight(dt);
      this.updatePlayer(dt, input, cameraYaw, transform, player);
      this.updateUnits(dt);
      this.updateFlashes(dt);
      this.countLiving();
    }

    this.spawnCooldown = Math.max(0, this.spawnCooldown - dt);
  }

  private updateDayNight(dt: number): void {
    this.hour += dt * 0.14;
    if (this.hour >= 24) {
      this.hour -= 24;
      this.day += 1;
      // The campaign advances with the calendar you can watch in the sky.
      this.kingdom.advanceDay();
    }
  }

  private updatePlayer(dt: number, input: Input, cameraYaw: number, t: Transform, c: Character): void {
    if (c.hp <= 0) {
      c.respawn -= dt;
      if (c.respawn <= 0) {
        c.hp = c.maxHp;
        t.x = SPAWN.x;
        t.z = SPAWN.z;
        this.log = "You wake at camp. The warband holds.";
      }
      return;
    }

    let forward = input.axis("KeyS", "KeyW");
    let strafe = input.axis("KeyA", "KeyD");
    if (input.stick.x !== 0 || input.stick.y !== 0) {
      strafe += input.stick.x;
      forward += -input.stick.y;
    }
    const magnitude = Math.hypot(forward, strafe);
    if (magnitude > 1) {
      forward /= magnitude;
      strafe /= magnitude;
    }

    if (magnitude > 0.02) {
      // Camera-relative: W walks away from the camera.
      const sin = Math.sin(cameraYaw), cos = Math.cos(cameraYaw);
      const dx = -sin * forward + cos * strafe;
      const dz = -cos * forward - sin * strafe;
      const step = c.speed * dt;
      t.x += dx * step;
      t.z += dz * step;
      t.yaw = Math.atan2(dx, dz);
      this.resolveCollisions(t, 0.55);
      t.x = clamp(t.x, -MAP_HALF, COAST_X - 2);
      t.z = clamp(t.z, -MAP_HALF, MAP_HALF);
    }

    c.cooldown = Math.max(0, c.cooldown - dt);
    if (input.attackQueued && c.cooldown <= 0) {
      c.cooldown = 0.42;
      this.playerStrike(t, c);
    }
  }

  private playerStrike(t: Transform, c: Character): void {
    const facingX = Math.sin(t.yaw);
    const facingZ = Math.cos(t.yaw);
    let best: Entity = 0;
    let bestDist = Infinity;
    for (const id of this.world.query("Character", "Transform")) {
      if (id === this.player) continue;
      const other = this.world.require<Character>(id, "Character");
      if (other.faction !== "enemy" || other.hp <= 0) continue;
      const ot = this.world.require<Transform>(id, "Transform");
      const dx = ot.x - t.x, dz = ot.z - t.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 2.8) continue;
      const facing = (dx * facingX + dz * facingZ) / (dist || 1);
      if (facing < 0.25) continue;
      if (dist < bestDist) {
        bestDist = dist;
        best = id;
      }
    }
    if (!best) {
      this.log = "You swing at empty air.";
      this.onSound?.("sword-draw");
      return;
    }
    const target = this.world.require<Character>(best, "Character");
    target.hp -= c.damage;
    this.world.require<Appearance>(best, "Appearance").flash = 1;
    if (target.hp <= 0) {
      const house = target.house ?? "free_company";
      const drop = rollLoot(this.random(), house);
      this.kill(best);
      this.gold += drop.gold;
      if (drop.item) {
        this.inventory[drop.item] += 1;
        this.log = `${target.name} falls. +${drop.gold} gold, and ${ITEMS[drop.item].name.toLowerCase()} in the satchel.`;
      } else {
        this.log = `${target.name} falls. +${drop.gold} gold.`;
      }
      this.onSound?.("coins");
    } else {
      this.log = `You strike ${target.name} for ${c.damage}.`;
      this.onSound?.("sword-clash");
    }
  }

  private updateUnits(dt: number): void {
    const playerTransform = this.world.require<Transform>(this.player, "Transform");

    for (const id of this.world.query("Character", "Transform", "Unit")) {
      if (id === this.player) continue;
      // A unit earlier in this tick may have killed a later one, so re-check.
      const c = this.world.get<Character>(id, "Character");
      const t = this.world.get<Transform>(id, "Transform");
      const unit = this.world.get<Unit>(id, "Unit");
      if (!c || !t || !unit || c.hp <= 0 || c.civilian) continue;
      c.cooldown = Math.max(0, c.cooldown - dt);

      const nearby = this.findFoe(id, c, t);
      if (nearby) {
        const targetChar = this.world.require<Character>(nearby, "Character");
        const tt = this.world.require<Transform>(nearby, "Transform");
        const dx = tt.x - t.x, dz = tt.z - t.z;
        const dist = Math.hypot(dx, dz);
        t.yaw = this.turnToward(t.yaw, Math.atan2(dx, dz), dt * 6);
        if (dist > 1.6) {
          const step = c.speed * dt;
          t.x += (dx / (dist || 1)) * step;
          t.z += (dz / (dist || 1)) * step;
          this.resolveCollisions(t, 0.35);
        } else if (c.cooldown <= 0) {
          c.cooldown = 1.1 + this.random() * 0.4;
          const victim = targetChar.hp > 0 ? nearby : this.player;
          const vc = this.world.require<Character>(victim, "Character");
          vc.hp -= c.damage;
          this.world.require<Appearance>(victim, "Appearance").flash = 1;
          if (victim === this.player) this.onSound?.("armour");
          if (vc.hp <= 0 && victim === this.player) this.downPlayer(vc);
          else if (vc.hp <= 0) this.kill(victim);
        }
      } else {
        // Idle: drift around the camp or settlement.
        unit.wanderT -= dt;
        if (unit.wanderT <= 0) {
          unit.wanderT = 2 + this.random() * 4;
          unit.target = 0;
        }
        const dx = (unit.homeX + Math.sin(id * 1.7 + unit.wanderT) * 2.4) - t.x;
        const dz = (unit.homeZ + Math.cos(id * 2.3 + unit.wanderT) * 2.4) - t.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.6) {
          t.x += (dx / dist) * c.speed * 0.22 * dt;
          t.z += (dz / dist) * c.speed * 0.22 * dt;
          t.yaw = this.turnToward(t.yaw, Math.atan2(dx, dz), dt * 2.4);
        }
      }

      if (c.faction === "ally" && Math.hypot(playerTransform.x - t.x, playerTransform.z - t.z) > 16) {
        const dx = playerTransform.x - t.x, dz = playerTransform.z - t.z;
        const dist = Math.hypot(dx, dz) || 1;
        t.x += (dx / dist) * c.speed * 1.2 * dt;
        t.z += (dz / dist) * c.speed * 1.2 * dt;
      }
    }
  }

  private findFoe(id: Entity, c: Character, t: Transform): Entity {
    const range = c.faction === "ally" ? 9 : 11;
    let best: Entity = 0;
    let bestDist = range;
    for (const other of this.world.query("Character", "Transform")) {
      if (other === id) continue;
      const oc = this.world.require<Character>(other, "Character");
      if (oc.hp <= 0 || oc.civilian) continue;
      const hostile =
        (c.faction === "enemy" && oc.faction !== "enemy") ||
        (c.faction === "ally" && oc.faction === "enemy");
      if (!hostile) continue;
      const ot = this.world.require<Transform>(other, "Transform");
      const dist = Math.hypot(ot.x - t.x, ot.z - t.z);
      if (dist < bestDist) {
        bestDist = dist;
        best = other;
      }
    }
    return best;
  }

  private turnToward(current: number, target: number, t: number): number {
    return current + angleDelta(current, target) * clamp(t, 0, 1);
  }

  /** Bucket every non-character entity once, after the world is authored. */
  private indexStatic(): void {
    this.staticChunks.clear();
    for (const id of this.world.query("Transform", "Appearance")) {
      if (this.world.get(id, "Character")) continue;
      const t = this.world.require<Transform>(id, "Transform");
      const key = `${Math.floor(t.x / MedievalWorld.CHUNK)},${Math.floor(t.z / MedievalWorld.CHUNK)}`;
      const bucket = this.staticChunks.get(key);
      if (bucket) bucket.push(id);
      else this.staticChunks.set(key, [id]);
    }
  }

  private rebuildBodyGrid(): void {
    this.bodyGrid.clear();
    for (const id of this.world.query("Body", "Transform")) {
      const body = this.world.get<Body>(id, "Body");
      const t = this.world.get<Transform>(id, "Transform");
      if (!body || !t || !body.solid) continue;
      const cx = Math.floor(t.x / 10);
      const cz = Math.floor(t.z / 10);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const key = `${cx + ox},${cz + oz}`;
          const bucket = this.bodyGrid.get(key);
          if (bucket) bucket.push(id);
          else this.bodyGrid.set(key, [id]);
        }
      }
    }
    this.bodyGridAge = 0;
  }

  private resolveCollisions(t: Transform, radius: number): void {
    // Solid geometry is static; refreshing the grid about once a second keeps
    // it correct even after the editor has moved things around.
    this.bodyGridAge += 1;
    if (this.bodyGridAge > 60 || this.bodyGrid.size === 0) this.rebuildBodyGrid();

    const bucket = this.bodyGrid.get(`${Math.floor(t.x / 10)},${Math.floor(t.z / 10)}`);
    if (!bucket) return;
    for (const id of bucket) {
      const body = this.world.get<Body>(id, "Body");
      if (!body || !body.solid) continue;
      const bt = this.world.require<Transform>(id, "Transform");
      const dx = t.x - bt.x;
      const dz = t.z - bt.z;
      const cx = clamp(dx, -body.hx, body.hx);
      const cz = clamp(dz, -body.hz, body.hz);
      const ox = dx - cx;
      const oz = dz - cz;
      const dist = Math.hypot(ox, oz);
      if (dist < radius) {
        if (dist < 0.0001) {
          t.z = bt.z + body.hz + radius;
        } else {
          const push = (radius - dist) / dist;
          t.x += ox * push;
          t.z += oz * push;
        }
      }
    }
  }

  private updateFlashes(dt: number): void {
    for (const id of this.world.query("Appearance")) {
      const a = this.world.require<Appearance>(id, "Appearance");
      if (a.flash > 0) a.flash = Math.max(0, a.flash - dt * 4);
    }
  }

  private downPlayer(c: Character): void {
    c.hp = 0;
    c.respawn = 2.5;
    this.log = "You are struck down…";
  }

  private kill(id: Entity): void {
    const c = this.world.require<Character>(id, "Character");
    c.hp = 0;
    this.fallen.add(id);
    this.world.destroy(id);
  }

  /**
   * Identity of this exact procedural build. Entity ids are stable because the
   * world is authored deterministically, so a save is only valid against the
   * build that produced it; any content change gets a new fingerprint.
   */
  fingerprint(): string {
    let hash = 2166136261 >>> 0;
    const names: string[] = [];
    for (const id of this.world.query("Meta")) {
      const meta = this.world.get<Meta>(id, "Meta");
      if (meta) names.push(meta.name);
    }
    const text = `${WORLD_BUILD}:${this.world.counts().entities}:${names.join("|")}`;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return `${WORLD_BUILD}-${this.world.counts().entities}-${hash.toString(36)}`;
  }

  private countLiving(): void {
    let allies = 0;
    let enemies = 0;
    for (const id of this.world.query("Character")) {
      const c = this.world.get<Character>(id, "Character");
      if (!c || c.hp <= 0 || c.civilian) continue;
      // The HUD counts the player's own war band, not every garrison in the basin.
      const ownCompany = c.house === undefined || c.house === "free_company";
      if (c.faction === "ally" && ownCompany) allies++;
      if (c.faction === "enemy") enemies++;
    }
    this.aliveAllies = allies;
    this.aliveEnemies = enemies;
  }

  // ---------------------------------------------------------------- rendering

  buildInstances(out: Instance[], selected: Entity | null, time: number, view?: Vec3): void {
    // The basin is bigger than the fog can show, so anything beyond the far
    // plane is dropped before it reaches the instancing buffer. Static scenery
    // is bucketed, so only the chunks around the camera are even visited.
    const cull = 120 * 120;
    if (this.flameId) {
      const flame = this.world.get<Appearance>(this.flameId, "Appearance");
      if (flame) flame.emissive = 0.6 + Math.sin(time * 9) * 0.15 + Math.sin(time * 3.3) * 0.1;
    }

    const emitStatic = (id: Entity, force = false): void => {
      const t = this.world.get<Transform>(id, "Transform");
      const a = this.world.get<Appearance>(id, "Appearance");
      if (!t || !a) return;
      if (!force && view) {
        const dx = t.x - view.x;
        const dz = t.z - view.z;
        if (dx * dx + dz * dz > cull) return;
      }
      out.push({
        x: t.x, y: t.y, z: t.z,
        sx: t.sx, sy: t.sy, sz: t.sz,
        yaw: t.yaw, pitch: t.pitch,
        color: [a.r, a.g, a.b],
        tile: a.tile,
        repeat: a.repeat,
        repeatY: a.repeatY,
        emissive: Math.min(1, a.emissive + a.flash * 0.8),
        selected: id === selected,
      });
    };

    // Characters move every tick, so they are few and are walked directly.
    let selectedDrawn = false;
    for (const id of this.world.query("Character", "Transform", "Appearance")) {
      const c = this.world.get<Character>(id, "Character");
      const t = this.world.get<Transform>(id, "Transform");
      const a = this.world.get<Appearance>(id, "Appearance");
      if (!c || !t || !a || c.hp <= 0) continue;
      if (view && id !== selected) {
        const dx = t.x - view.x;
        const dz = t.z - view.z;
        if (dx * dx + dz * dz > cull) continue;
      }
      selectedDrawn = selectedDrawn || id === selected;
      // Walking is inferred from frame-to-frame movement so the legs swing
      // only when the unit is actually going somewhere.
      const previous = this.lastPositions.get(id);
      const moved = previous ? Math.hypot(t.x - previous.x, t.z - previous.z) : 0;
      this.lastPositions.set(id, { x: t.x, z: t.z });
      const window = c.faction === "player" ? 0.42 : 1.15;
      emitFigure(out, {
        id,
        x: t.x, z: t.z, yaw: t.yaw,
        house: houseOf(c.house ?? "free_company"),
        faction: c.faction,
        hp: c.hp, maxHp: c.maxHp,
        swing: c.cooldown > 0.01 ? 1 - Math.min(1, c.cooldown / window) : 0,
        moving: moved > 0.012,
        time,
        selected: id === selected,
        flash: a.flash,
        civilian: c.civilian === true,
        role: c.role,
      });
    }

    if (!view) {
      for (const bucket of this.staticChunks.values()) {
        for (const id of bucket) emitStatic(id);
      }
      return;
    }

    const chunk = MedievalWorld.CHUNK;
    const radius = Math.ceil(Math.sqrt(cull) / chunk) + 1;
    const cx = Math.floor(view.x / chunk);
    const cz = Math.floor(view.z / chunk);
    for (let ox = -radius; ox <= radius; ox++) {
      for (let oz = -radius; oz <= radius; oz++) {
        const bucket = this.staticChunks.get(`${cx + ox},${cz + oz}`);
        if (!bucket) continue;
        for (const id of bucket) emitStatic(id);
      }
    }
    // Keep the selected object visible even if it is outside the fog.
    if (selected && !selectedDrawn && !this.world.get(selected, "Character")) {
      emitStatic(selected, true);
    }
  }

  /**
   * Shorten the third-person boom when it would pass through a solid body, so
   * the camera never ends up inside a wall. Marches out from the target and
   * tests the body footprints above the ground.
   */
  cameraDistance(target: Vec3, yaw: number, pitch: number, distance: number): number {
    const steps = 8;
    const bodies = this.world.query("Body", "Transform");
    for (let i = 1; i <= steps; i++) {
      const d = (distance * i) / steps;
      const x = target.x + Math.sin(yaw) * Math.cos(pitch) * d;
      const z = target.z + Math.cos(yaw) * Math.cos(pitch) * d;
      const y = target.y + 1.5 + Math.sin(pitch) * d;
      for (const id of bodies) {
        const body = this.world.get<Body>(id, "Body");
        if (!body || !body.solid) continue;
        const bt = this.world.get<Transform>(id, "Transform");
        if (!bt) continue;
        if (y > bt.y + bt.sy * 0.5 + 0.3) continue;
        if (Math.abs(x - bt.x) < body.hx + 0.35 && Math.abs(z - bt.z) < body.hz + 0.35) {
          return Math.max(1.6, (distance * (i - 1)) / steps);
        }
      }
    }
    return distance;
  }

  light(): Light {
    const hour = this.hour;
    const sun = Math.sin(((hour - 6) / 12) * Math.PI); // rises at 6, sets at 18
    const dayness = clamp(sun, 0, 1);
    const dir: Vec3 = {
      x: Math.cos(((hour - 6) / 12) * Math.PI) * 0.55,
      y: clamp(sun, 0.12, 1),
      z: 0.42,
    };
    const dawn = clamp(1 - Math.abs(hour - 7) / 3, 0, 1) + clamp(1 - Math.abs(hour - 18.5) / 3, 0, 1);
    const fog: [number, number, number] = [
      lerp(0.045, 0.62, dayness) + dawn * 0.16,
      lerp(0.06, 0.71, dayness) + dawn * 0.07,
      lerp(0.1, 0.79, dayness) + dawn * 0.01,
    ];
    return {
      dir,
      color: [lerp(0.18, 1.0, dayness) + dawn * 0.12, lerp(0.2, 0.95, dayness), lerp(0.3, 0.84, dayness)],
      ambient: [lerp(0.1, 0.5, dayness), lerp(0.12, 0.53, dayness), lerp(0.2, 0.6, dayness)],
      fogColor: fog,
      fogNear: 42,
      fogFar: 132,
    };
  }
}

export class CameraRig {
  yaw = 0.5;
  pitch = 0.22;
  distance = 9;
  firstPerson = false;

  update(
    input: Input,
    target: Vec3,
    clampDistance?: (distance: number) => number,
  ): Camera {
    this.yaw -= input.lookX * 0.0042;
    this.pitch = clamp(this.pitch + input.lookY * 0.0032, -0.35, 1.15);
    if (input.wheel) {
      this.distance = clamp(this.distance + input.wheel * 0.012, 3.5, 20);
    }
    if (input.wasPressed("KeyF")) {
      this.firstPerson = !this.firstPerson;
      this.distance = this.firstPerson ? 0.1 : 9;
    }

    const reach = clampDistance && !this.firstPerson
      ? clampDistance(this.distance)
      : this.distance;
    const eye: Vec3 = this.firstPerson
      ? { x: target.x, y: target.y + 2.05, z: target.z }
      : {
          x: target.x + Math.sin(this.yaw) * Math.cos(this.pitch) * reach,
          y: target.y + 1.5 + Math.sin(this.pitch) * reach,
          z: target.z + Math.cos(this.yaw) * Math.cos(this.pitch) * reach,
        };
    const look: Vec3 = this.firstPerson
      ? {
          x: target.x - Math.sin(this.yaw) * 8,
          y: target.y + 2.05 - Math.sin(this.pitch) * 8,
          z: target.z - Math.cos(this.yaw) * 8,
        }
      : { x: target.x, y: target.y + 1.5, z: target.z };

    return { eye, target: look, fov: (58 * Math.PI) / 180, near: 0.1, far: 320 };
  }

  /** Direction the player should face for camera-relative movement. */
  get facing(): number {
    return this.yaw;
  }
}
