// The player's satchel.
//
// Loot is deliberately plain data: a fallen soldier drops coin and sometimes a
// loaf, a dressing, iron off his harness or cloth from his surcoat, so the
// inventory grows out of fighting rather than a shop menu.

export type ItemId = "bread" | "potion" | "iron" | "cloth" | "relic";

export type Item = {
  name: string;
  kind: "food" | "medicine" | "material" | "treasure";
  /** health restored when used; 0 means it is a trade good */
  heal: number;
  /** coin value if sold */
  value: number;
  blurb: string;
};

export const ITEMS: Record<ItemId, Item> = {
  bread: {
    name: "Camp Bread",
    kind: "food",
    heal: 22,
    value: 3,
    blurb: "Coarse loaf from the company oven. Restores 22 health.",
  },
  potion: {
    name: "Healer's Draught",
    kind: "medicine",
    heal: 55,
    value: 18,
    blurb: "Yarrow, honey and something bitter. Restores 55 health.",
  },
  iron: {
    name: "Salvaged Iron",
    kind: "material",
    heal: 0,
    value: 9,
    blurb: "Mail rings and broken blades. Worth coin at any market.",
  },
  cloth: {
    name: "Dyed Cloth",
    kind: "material",
    heal: 0,
    value: 6,
    blurb: "A strip of enemy surcoat. The council counts it as trade goods.",
  },
  relic: {
    name: "Taken Relic",
    kind: "treasure",
    heal: 0,
    value: 60,
    blurb: "A champion's seal. Renown in your hand, coin in a market.",
  },
};

export const ITEM_ORDER: ItemId[] = ["bread", "potion", "iron", "cloth", "relic"];

export function emptySatchel(): Record<ItemId, number> {
  return { bread: 0, potion: 0, iron: 0, cloth: 0, relic: 0 };
}

/** What a defeated soldier leaves behind. `roll` is 0..1 from the world RNG. */
export function rollLoot(roll: number, houseId: string): { item: ItemId | null; gold: number } {
  const gold = 6 + Math.round(roll * 10);
  if (houseId !== "free_company" && roll > 0.965) return { item: "relic", gold: gold + 20 };
  if (roll > 0.86) return { item: "potion", gold };
  if (roll > 0.66) return { item: "iron", gold };
  if (roll > 0.46) return { item: "bread", gold };
  if (roll > 0.3) return { item: "cloth", gold };
  return { item: null, gold };
}
