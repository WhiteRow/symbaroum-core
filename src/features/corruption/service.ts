import { MODULE_ID } from "../../core/constants";
import { calculateState, getCheckTarget, type CorruptionRecord, type CorruptionState, type ThresholdInput }
  from "./calculations";

const FLAG = "corruption";
const FIELDS = ["temporary", "permanent", "thresholdBonus", "thresholdOverride"] as const;

interface ClassItem {
  system: {
    identifier?: string;
    classIdentifier?: string;
    levels?: number;
    spellcasting?: { ability?: string };
  };
  flags?: object;
}

export interface CorruptionActor {
  uuid: string;
  type: "character" | "npc";
  isOwner: boolean;
  limited?: boolean;
  itemTypes?: Readonly<{ class?: readonly ClassItem[]; subclass?: readonly ClassItem[]; feat?: readonly ClassItem[] }>;
  system: {
    attributes?: { prof?: number; spellcasting?: string; hp?: {
      value?: number; max?: number; tempmax?: number; effectiveMax?: number; damage?: number; pct?: number;
    } };
    abilities?: Readonly<Record<string, { mod?: number }>>;
  };
  getFlag(scope: string, key: string): unknown;
  update(changes: Record<string, number | null>): Promise<unknown>;
}

export const EARTH_BOUND_FEATURE = "dwarf-earth-bound";

export function hasEarthBound(actor: CorruptionActor): boolean {
  return actor.type === "character"
    && Boolean(actor.itemTypes?.feat?.some(({ system }) => system.identifier === EARTH_BOUND_FEATURE));
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function readRecord(value: unknown): CorruptionRecord {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const { temporary, permanent, thresholdBonus, thresholdOverride } = record;
  return {
    temporary: isInteger(temporary) && temporary >= 0 ? temporary : 0,
    permanent: isInteger(permanent) && permanent >= 0 ? permanent : 0,
    thresholdBonus: isInteger(thresholdBonus) ? thresholdBonus : 0,
    thresholdOverride: isInteger(thresholdOverride) && thresholdOverride >= 2 ? thresholdOverride : null,
  };
}

function getThresholdInput(actor: CorruptionActor): ThresholdInput {
  const { prof, spellcasting } = actor.system.attributes ?? {};
  const modifier = (key?: string) => {
    const mod = key ? actor.system.abilities?.[key]?.mod : undefined;
    return isInteger(mod) ? mod : undefined;
  };
  const charisma = modifier("cha") ?? 0;
  const wisdom = modifier("wis") ?? 0;
  const proficiency = isInteger(prof) ? prof : 0;
  const classes = actor.itemTypes?.class ?? [];
  const subclasses = actor.itemTypes?.subclass ?? [];
  const mystic = classes.find(item => item.system.identifier === "mystic");

  if (actor.type === "character" && mystic) {
    const approach = subclasses.find(item => item.system.classIdentifier === "mystic");
    // A multiclass actor's selected casting ability can belong to a different class.
    const spellcastingMod = modifier(approach?.system.spellcasting?.ability)
      ?? modifier(mystic.system.spellcasting?.ability) ?? modifier(spellcasting) ?? charisma;
    return { profile: "mystic", proficiency, charisma, wisdom, spellcasting: spellcastingMod };
  }

  const templar = classes.some(item => item.system.identifier === "warrior")
    && subclasses.some(item => item.system.identifier === "templar" && item.system.classIdentifier === "warrior");
  const spellcastingMod = modifier(spellcasting);
  const profile = actor.type === "npc" && spellcastingMod !== undefined ? "npc-spellcaster"
    : actor.type === "character" && templar ? "templar" : "standard";
  return { profile, proficiency, charisma, wisdom, spellcasting: spellcastingMod ?? charisma };
}

export function getCorruption(actor: CorruptionActor): CorruptionState {
  return calculateState(getThresholdInput(actor), readRecord(actor.getFlag(MODULE_ID, FLAG)));
}

export interface CorruptionUpdate {
  state: CorruptionState;
  checkTarget: number | null;
  becameOverwhelmed: boolean;
}

const pending = new Map<string, Promise<unknown>>();

/** Serialize manual edits, activity expenses, and refunds on this client for the same document. */
export async function withCorruptionActorLock<T>(actor: CorruptionActor, run: () => Promise<T>): Promise<T> {
  const operation = (pending.get(actor.uuid) ?? Promise.resolve()).then(run, run);
  pending.set(actor.uuid, operation);
  try {
    return await operation;
  } finally {
    if (pending.get(actor.uuid) === operation) pending.delete(actor.uuid);
  }
}

export const counterPath = (counter: "temporary" | "permanent") => `flags.${MODULE_ID}.${FLAG}.${counter}`;

export function prepareCorruptionChanges(
  before: CorruptionState, patch: Partial<CorruptionRecord>,
): Record<string, number | null> {
  const changes: Record<string, number | null> = {};
  for (const key of FIELDS) {
    const value = patch[key];
    if (value === undefined) continue;
    const minimum = key === "thresholdBonus" ? Number.MIN_SAFE_INTEGER : key === "thresholdOverride" ? 2 : 0;
    if (!(key === "thresholdOverride" && value === null) && (!isInteger(value) || value < minimum)) {
      throw new RangeError(`Invalid corruption value: ${key}`);
    }
    if (before[key] !== value) changes[`flags.${MODULE_ID}.${FLAG}.${key}`] = value;
  }
  if (!Number.isSafeInteger((patch.temporary ?? before.temporary) + (patch.permanent ?? before.permanent))) {
    throw new RangeError("Corruption total exceeds safe integer precision");
  }
  return changes;
}

export function describeCorruptionChange(before: CorruptionState, state: CorruptionState, earthBound = false): CorruptionUpdate {
  return {
    state,
    checkTarget: earthBound ? null : getCheckTarget(before, state),
    becameOverwhelmed: before.stage !== "overwhelmed" && state.stage === "overwhelmed",
  };
}

/** Repeated absolute updates are no-ops; never persist total, threshold, or stage. */
export async function setCorruption(
  actor: CorruptionActor, patch: Partial<CorruptionRecord>,
): Promise<CorruptionUpdate> {
  return withCorruptionActorLock(actor, async () => {
    if (!actor.isOwner) throw new Error("Cannot update corruption on an unowned actor");
    const before = getCorruption(actor);
    const changes = prepareCorruptionChanges(before, patch);
    if (Object.keys(changes).length) await actor.update(changes);
    return describeCorruptionChange(before, getCorruption(actor), hasEarthBound(actor));
  });
}
