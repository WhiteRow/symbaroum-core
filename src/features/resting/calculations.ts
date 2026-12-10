export const REST_DURATION = { short: 60, long: 480, extended: 1_440 } as const;
export type RestType = keyof typeof REST_DURATION;

export interface HitDiePool {
  id: string;
  name: string;
  faces: number;
  max: number;
  spent: number;
}

export interface RestRoll {
  total: number;
}

export type RestChoice =
  | { kind: "heal"; poolId: string; faces: number; roll: RestRoll }
  | { kind: "corruption"; poolId: string; faces: number };

export interface RestSnapshot {
  hp: number;
  maxHP: number;
  constitution: number;
  proficiency: number;
  temporary: number;
  corruptionEnabled: boolean;
  pools: readonly HitDiePool[];
}

export interface RestPlan {
  hp: number;
  temporary: number;
  recoveredHP: number;
  removedCorruption: number;
  spentDice: number;
  recoveredDice: number;
  pools: readonly HitDiePool[];
  rolls: RestRoll[];
}

export function planRest(type: RestType, snapshot: RestSnapshot, choices: readonly RestChoice[] = []): RestPlan {
  const { maxHP, constitution, proficiency, corruptionEnabled } = snapshot;
  const pools = snapshot.pools.map(pool => ({ ...pool }));
  const rolls: RestRoll[] = [];
  let spentDice = 0;
  let recoveredDice = 0;
  let hp = snapshot.hp;
  let temporary = snapshot.temporary;

  if (type === "extended") {
    hp = Math.max(hp, maxHP);
    if (corruptionEnabled) temporary = 0;
    for (const pool of pools) {
      recoveredDice += Math.min(pool.spent, pool.max);
      pool.spent = 0;
    }
  } else {
    if (type === "long") {
      const largest = Math.max(0, ...pools.map(pool => pool.faces));
      const recovery = largest ? Math.max(0, largest + constitution) : 0;
      hp += Math.min(Math.max(0, maxHP - hp), recovery);
    }
    if (corruptionEnabled) temporary = Math.max(0, temporary - proficiency * (type === "long" ? 2 : 1));

    for (const choice of choices) {
      if (choice.kind === "heal" && hp >= maxHP) continue;
      if (choice.kind === "corruption" && (!corruptionEnabled || !proficiency || temporary === 0)) continue;
      const pool = pools.find(pool => pool.id === choice.poolId);
      if (!pool || pool.faces !== choice.faces || pool.spent >= pool.max) throw new RangeError("Hit die no longer available");
      pool.spent++;
      spentDice++;
      if (choice.kind === "heal") {
        if (!Number.isSafeInteger(choice.roll.total)) throw new RangeError("Invalid hit-die roll");
        hp = Math.min(maxHP, hp + Math.max(0, choice.roll.total));
        rolls.push(choice.roll);
      } else {
        temporary = Math.max(0, temporary - proficiency);
      }
    }
  }
  return {
    hp, temporary, recoveredHP: hp - snapshot.hp, removedCorruption: snapshot.temporary - temporary,
    spentDice, recoveredDice, pools, rolls,
  };
}
