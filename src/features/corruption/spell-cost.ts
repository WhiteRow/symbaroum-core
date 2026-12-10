export interface SpellCostInput {
  level: number;
  castLevel: number;
  favored: boolean;
  tradition?: string;
  mysticLevel: number;
  permanent: number;
  talisman: boolean;
  runeLevel?: number;
}

export type SpellCost = { formula: string } | { saveDC: number; advantage: boolean };

export function getSpellCost(input: SpellCostInput): SpellCost {
  const { level, castLevel, tradition, mysticLevel, permanent, talisman, runeLevel } = input;
  const favored = input.favored && tradition !== "sorcerer";
  if (tradition === "troll-singer") {
    return level === 0 ? { formula: "0" } : { saveDC: 12 + 2 * level, advantage: favored };
  }
  if (tradition === "symbolist" && runeLevel && level > 0) {
    return { formula: String(runeLevel * (favored ? 1 : 2)) };
  }
  if (level === 0) return { formula: favored ? "0" : "1" };

  const shadowedSlope = tradition === "sorcerer" && mysticLevel >= 3 && castLevel <= 4 && permanent >= castLevel;
  const formula = favored ? String(castLevel) : `1d4 + ${castLevel - Number(shadowedSlope)}`;
  return { formula: tradition === "artifact-crafter" && talisman ? `ceil((${formula}) / 2)` : formula };
}

export function getFavoredLimit(mysticLevel: number, cantrip: boolean): number {
  if (mysticLevel < 1) return 0;
  if (cantrip) return Math.min(mysticLevel + 1, 6);
  return mysticLevel >= 19 ? 10 : Math.ceil(mysticLevel / 2);
}
