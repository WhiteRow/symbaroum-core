import { LEGACY_MODULE_ID, MODULE_ID } from "../../core/constants";
import { reportCorruptionChange } from "../../features/corruption/check";
import type { CorruptionState } from "../../features/corruption/calculations";
import {
  counterPath, describeCorruptionChange, getCorruption, hasEarthBound, prepareCorruptionChanges, withCorruptionActorLock,
  type CorruptionActor,
} from "../../features/corruption/service";
import { getFavoredLimit, getSpellCost } from "../../features/corruption/spell-cost";

const I18N = "ROSCORE.Corruption.Activity";
const COMPENDIUM = "ros-compendium";
const LEGACY_SPELL_FORMULA = "-(@item.flags.ros5e.corruption.expression)";
const FREE_RITUAL_APPROACHES = new Set(["staff-mage", "witch", "witch-hunter", "wizard"]);
const FREE_RITUAL_FEATS = new Set([
  "ros-feat-confessor", "ros-feat-demonologist", "ros-feat-inquisitor", "ros-feat-necromancer", "ros-feat-pyromancer",
]);
const COUNTERS = ["temporary", "permanent"] as const;
export const CORRUPTION_TARGET = "rosCorruption";
export const PREPARE_ITEM = "dnd5e.documents.Item5e.prototype.prepareEmbeddedDocuments";
type Counter = typeof COUNTERS[number];

type RollResult = { total: number; isDeterministic?: boolean; options: { delta?: { keyPath: string } } };
type DiceRoll = RollResult & { evaluate(): Promise<RollResult> };
type RollConstructor = new (formula: string, data?: object, options?: RollResult["options"]) => DiceRoll;
type SaveConfig = {
  ability: "cha"; target: number; rolls: { options: { advantage: boolean; disadvantage: boolean } }[];
};
type ActivityActor = CorruptionActor & {
  flags?: object;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>;
  rollSavingThrow(config: SaveConfig, dialog: { configure: false }, message: { create: false }):
    Promise<RollResult[] | null>;
};
interface Item {
  id: string;
  type: string;
  actor?: ActivityActor;
  flags?: object;
  system: { activities?: Iterable<Activity>; level?: number; method?: string; sourceItem?: string };
  getFlag(scope: string, key: string): unknown;
}
interface Activity {
  id: string;
  item: Item;
  actor?: ActivityActor;
  canScale?: boolean;
  consumption: { targets: Target[]; spellSlot: boolean; scaling: { allowed: boolean; max?: string } };
  consume(config: Usage, message: MessageConfig): Promise<unknown>;
  refund(deltas: ActorDeltas): Promise<unknown>;
}
interface TargetData {
  type: string;
  target: string;
  value: string;
  scaling?: { mode?: string; formula?: string };
}
interface Target extends TargetData {
  actor?: ActivityActor;
  item: Item;
  activity: Activity;
  toObject(): TargetData;
  resolveCost(options: { config: Usage; delta: { keyPath: string }; rolls: RollResult[] }): Promise<RollResult>;
}
interface Usage {
  scaling?: number | false;
  spell?: { slot?: string | number };
}
interface Updates {
  actor: Record<string, number | null>;
  rolls: RollResult[];
}
interface MessageConfig {
  rollMode?: string;
  data?: { system?: { deltas?: ActorDeltas } };
}
interface ActorDeltas {
  actor?: { keyPath: string; delta: number }[];
}
interface ContextOption {
  group: string;
  icon: string;
  name: string;
  callback(): Promise<void>;
}
interface ConsumptionType {
  label: string;
  validTargets(): { value: string; label: string }[];
  consume(this: Target, config: Usage, updates: Updates): Promise<void>;
  consumptionLabels(this: Target, config: Usage): { label: string; hint: string; warn: boolean };
}
export interface CorruptionWrapper {
  register(module: string, target: typeof PREPARE_ITEM, wrapper: (this: Item, wrapped: () => void) => void,
    type: "WRAPPER"): number;
}

function isSupportedActor(actor?: ActivityActor): actor is ActivityActor {
  return actor?.type === "character" || actor?.type === "npc";
}

const label = (key: string) => game.i18n.localize(`${I18N}.${key}`);

// Foundry's getFlag validates the scope; old worlds may have already uninstalled those modules.
function oldFlag(document: { flags?: object } | undefined, scope: string, key: string): unknown {
  return [scope, ...key.split(".")].reduce<unknown>((current, part) =>
    current && typeof current === "object" ? (current as Record<string, unknown>)[part] : undefined, document?.flags);
}

function spellLevel(item: Item): number {
  const level = Number(item.system.level);
  return Number.isInteger(level) && level > 0 && level <= 9 ? level : 0;
}

function mysticLevel(actor: ActivityActor): number {
  return actor.itemTypes?.class?.find(i => i.system.identifier === "mystic")?.system.levels ?? 0;
}

function approach(actor: ActivityActor) {
  return actor.itemTypes?.subclass?.find(i => i.system.classIdentifier === "mystic");
}

function favoredIds(actor: ActivityActor, isCantrip: boolean): string[] {
  const field = `favored.${isCantrip ? "cantrips" : "spells"}`;
  const stored = actor.getFlag(MODULE_ID, field) ?? oldFlag(actor, LEGACY_MODULE_ID, field);
  return Array.isArray(stored) ? [...new Set(stored.filter((id): id is string => typeof id === "string"))] : [];
}

function canFavor(item: Item, actor: ActivityActor): boolean {
  return mysticLevel(actor) > 0 && approach(actor)?.system.identifier !== "sorcerer"
    && item.getFlag(MODULE_ID, "notFavorable") !== true && oldFlag(item, LEGACY_MODULE_ID, "notFavorable") !== true;
}

function isFreeCast(item: Item): boolean {
  const [type, identifier] = item.system.sourceItem?.split(":") ?? [];
  if (!identifier) return false;
  if (item.system.method === "ritual") {
    return type === "subclass" && FREE_RITUAL_APPROACHES.has(identifier)
      || type === "feat" && FREE_RITUAL_FEATS.has(identifier);
  }
  return item.system.method === "atwill" && type === "feat" && identifier === "ros-feat-mirage";
}

function legacyCast(activity: Activity): boolean {
  const { item } = activity;
  if (item.type !== "spell") return false;
  const ids = oldFlag(item, COMPENDIUM, "castActivities");
  return Array.isArray(ids) ? ids.includes(activity.id) : oldFlag(item, LEGACY_MODULE_ID, "isRoSSpell") === true;
}

function legacyTarget(data: TargetData): Counter | undefined {
  if (data.type !== "attribute") return;
  if (data.target === "corruption.temp") return "temporary";
  if (data.target === "corruption.permanent") return "permanent";
}

function isLegacySpellTarget(data: TargetData): boolean {
  return legacyTarget(data) === "temporary" && data.value.replace(/\s/g, "") === LEGACY_SPELL_FORMULA;
}

function legacyIncrease(formula: string): string {
  const cost = formula.trim();
  // The compendium writes costs as -(amount) or -1. Invert any other formula as a whole.
  return /^-\(([^()]*)\)$/.exec(cost)?.[1] ?? /^-(\d+)$/.exec(cost)?.[1] ?? `-(${cost})`;
}

function getRuneLevel(item: Item, actor: ActivityActor): number | undefined {
  const subclass = approach(actor);
  if (subclass?.system.identifier !== "symbolist") return;
  const runes = oldFlag(subclass, LEGACY_MODULE_ID, "runes.prepared");
  const legacy = Array.isArray(runes) ? runes.find(rune => rune?.id === item.id)?.level : undefined;
  const rune = Number(item.getFlag(MODULE_ID, "runeLevel") ?? legacy);
  const base = spellLevel(item);
  if (base > 0 && Number.isInteger(rune) && rune >= base && rune <= Math.min(9, Math.ceil(mysticLevel(actor) / 2))) {
    return rune;
  }
}

const boundActivities = new WeakSet<Activity>();

function bindActorLock(activity: Activity, actor: ActivityActor): void {
  if (boundActivities.has(activity)) return;
  boundActivities.add(activity);
  const { consume, refund } = activity;
  Object.defineProperties(activity, {
    consume: { configurable: true, value: (config: Usage, message: MessageConfig) =>
      withCorruptionActorLock(actor, () => consume.call(activity, config, message)) },
    refund: { configurable: true, value: (deltas: ActorDeltas) => withCorruptionActorLock(actor, () => {
      const state = getCorruption(actor);
      return refund.call(activity, { ...deltas, actor: deltas.actor?.map(entry => {
        const counter = COUNTERS.find(key => counterPath(key) === entry.keyPath);
        // A GM can reduce a counter after use. Refunding that old cost must not leave a negative balance.
        return counter && entry.delta > state[counter] ? { ...entry, delta: state[counter] } : entry;
      }) });
    }) },
  });
}

/** Rebuild prepared targets, never the source Item/Activity: pack content and imported UUIDs stay intact. */
export function prepareCorruptionItem(item: Item): void {
  if (!isSupportedActor(item.actor)) return;
  for (const activity of item.system.activities ?? []) {
    const { consumption } = activity;
    const nativeSpell = item.type === "spell"
      ? consumption.targets.find(target => target.type === CORRUPTION_TARGET && target.target === "spell") : undefined;
    const isLegacyCast = legacyCast(activity);
    const isSpellCast = Boolean(nativeSpell) || isLegacyCast;
    const free = isSpellCast && isFreeCast(item);
    // A native spell target takes precedence if an author replaces the old target but leaves the legacy one.
    let spellAdded = Boolean(nativeSpell);
    for (let index = 0; index < consumption.targets.length; index++) {
      const target = consumption.targets[index]!;
      if (target.type === CORRUPTION_TARGET && target.target === "spell" && (free || target !== nativeSpell)) {
        consumption.targets.splice(index--, 1);
        continue;
      }
      const counter = legacyTarget(target);
      if (!counter) continue;
      const isSpellFormula = isLegacySpellTarget(target);
      if (isSpellFormula && (!isLegacyCast || free || spellAdded)) {
        consumption.targets.splice(index--, 1);
        continue;
      }
      const Constructor = target.constructor as new (data: TargetData, options: { parent: Activity }) => Target;
      consumption.targets[index] = new Constructor({
        ...target.toObject(), type: CORRUPTION_TARGET, target: isSpellFormula ? "spell" : counter,
        value: isSpellFormula ? "1" : legacyIncrease(target.value),
      }, { parent: activity });
      if (isSpellFormula) spellAdded = true;
    }

    if (consumption.targets.some(target => target.type === CORRUPTION_TARGET)) bindActorLock(activity, item.actor);
    if (!isSpellCast) continue;
    const canScale = activity.canScale;
    consumption.spellSlot = false;
    Object.defineProperty(activity, "requiresSpellSlot", { configurable: true, get: () => false });
    const base = spellLevel(item);
    const highest = Math.min(9, Math.ceil(mysticLevel(item.actor) / 2));
    if (getRuneLevel(item, item.actor)) consumption.scaling.allowed = false;
    else if (!free && canScale && base > 0 && highest > base && item.system.method !== "ritual") {
      // dnd5e's non-slot scaling control uses a 1-based value; the config stores the increase.
      consumption.scaling.allowed = true;
      consumption.scaling.max = String(highest - base + 1);
    }
  }
}

function makeSpellCost(item: Item, actor: ActivityActor, config: Usage) {
  const base = spellLevel(item);
  const extra = Number(config.scaling ?? 0);
  const level = mysticLevel(actor);
  const maxLevel = level ? Math.min(9, Math.ceil(level / 2)) : 9;
  const castLevel = base === 0 ? 0
    : Math.max(base, Math.min(maxLevel, base + (Number.isSafeInteger(extra) ? extra : 0)));
  const subclass = approach(actor);
  const talismans = oldFlag(subclass, LEGACY_MODULE_ID, "talismans.used");
  return getSpellCost({
    level: base, castLevel, tradition: subclass?.system.identifier, mysticLevel: level,
    favored: canFavor(item, actor) && favoredIds(actor, base === 0).includes(item.id),
    permanent: getCorruption(actor).permanent,
    talisman: item.getFlag(MODULE_ID, "talisman") === true || Array.isArray(talismans) && talismans.includes(item.id),
    runeLevel: getRuneLevel(item, actor),
  });
}

function targetCounter(target: Target): Counter | undefined {
  if (target.target === "temporary" || target.target === "permanent") return target.target;
}

function stageGain(actor: ActivityActor, updates: Updates, counter: Counter, gain: number): void {
  if (!Number.isSafeInteger(gain)) throw new RangeError("Invalid corruption activity result");
  const before = getCorruption(actor);
  const path = counterPath(counter);
  // Read after rolling, and account for any other corruption targets on this same use.
  const current = updates.actor[path] ?? before[counter];
  const next = Math.max(0, current + gain);
  const patch = {
    temporary: updates.actor[counterPath("temporary")] ?? before.temporary,
    permanent: updates.actor[counterPath("permanent")] ?? before.permanent,
    [counter]: next,
  };
  const changes = prepareCorruptionChanges(before, patch);
  if (next === before[counter]) delete updates.actor[path];
  Object.assign(updates.actor, changes);
}

function createType(enabled: boolean, BasicRoll: RollConstructor, attempted: WeakSet<Updates>): ConsumptionType {
  return {
    label: label("Label"),
    validTargets: () => [...COUNTERS, "spell"].map(value => ({ value, label: label(value) })),
    async consume(config, updates) {
      const actor = this.actor;
      if (!enabled || !isSupportedActor(actor) || !actor.isOwner) return;
      const counter = targetCounter(this);
      if (counter) {
        const cost = await this.resolveCost({ config, delta: { keyPath: counterPath(counter) }, rolls: updates.rolls });
        stageGain(actor, updates, counter, cost.total);
        return;
      }
      if (this.target !== "spell" || this.item.type !== "spell") return;
      attempted.add(updates);
      const cost = makeSpellCost(this.item, actor, config);
      if ("saveDC" in cost) {
        const [save] = await actor.rollSavingThrow({
          ability: "cha", target: cost.saveDC, rolls: [{ options: { advantage: cost.advantage, disadvantage: !cost.advantage } }],
        }, { configure: false }, { create: false }) ?? [];
        if (!save) return;
        if (save.total < cost.saveDC) {
          save.options.delta = { keyPath: counterPath("permanent") };
          stageGain(actor, updates, "permanent", 1);
        }
        updates.rolls.push(save);
        return;
      }
      if (cost.formula === "0") return;
      const roll = await new BasicRoll(cost.formula, {}, { delta: { keyPath: counterPath("temporary") } }).evaluate();
      if (!roll.isDeterministic) updates.rolls.push(roll);
      stageGain(actor, updates, "temporary", roll.total);
    },
    consumptionLabels(config) {
      const targetLabel = label(this.target === "spell" ? "spell" : targetCounter(this) ?? "Label");
      let hint = this.value.replace(/[&<>"']/g, character =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
      if (!enabled) hint = label("Disabled");
      else if (this.target === "spell" && isSupportedActor(this.actor)) {
        const cost = makeSpellCost(this.item, this.actor, config);
        hint = "formula" in cost ? cost.formula : game.i18n.format(`${I18N}.SingerSave`, { dc: cost.saveDC });
      }
      return { label: targetLabel, hint, warn: false };
    },
  };
}

function addFavoredOption(item: Item, options: ContextOption[]): void {
  const actor = item.actor;
  if (item.type !== "spell" || !isSupportedActor(actor) || !actor.isOwner || !canFavor(item, actor)) return;
  if (isFreeCast(item)) return;
  if (!Array.from(item.system.activities ?? []).some(activity => legacyCast(activity)
    || activity.consumption.targets.some(target => target.type === CORRUPTION_TARGET && target.target === "spell"))) return;
  const cantrip = spellLevel(item) === 0;
  const favored = favoredIds(actor, cantrip).includes(item.id);
  options.push({
    group: "common", icon: '<i class="fa-solid fa-heart" inert></i>', name: label(favored ? "Unfavor" : "Favor"),
    async callback() {
      const ids = favoredIds(actor, cantrip);
      if (!ids.includes(item.id) && ids.length >= getFavoredLimit(mysticLevel(actor), cantrip)) {
        ui.notifications?.warn(label("FavoredLimit"));
        return;
      }
      await actor.setFlag(MODULE_ID, `favored.${cantrip ? "cantrips" : "spells"}`,
        ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id]);
    },
  });
}

export function installCorruptionActivities(enabled: boolean, wrapper?: CorruptionWrapper): boolean {
  const types = CONFIG.DND5E?.activityConsumptionTypes as Record<string, ConsumptionType> | undefined;
  const BasicRoll = CONFIG.Dice?.BasicRoll as RollConstructor | undefined;
  if (!types || !BasicRoll) return false;
  const attempted = new WeakSet<Updates>();
  types[CORRUPTION_TARGET] = createType(enabled, BasicRoll, attempted);
  if (!enabled) return false;

  if (wrapper) {
    wrapper.register(MODULE_ID, PREPARE_ITEM, function(wrapped) {
      wrapped();
      prepareCorruptionItem(this);
    }, "WRAPPER");
  }
  const previous = new WeakMap<Updates, CorruptionState>();
  Hooks.on("dnd5e.preUseActivity", (activity, usage) => {
    if (!isSupportedActor(activity.actor) || !activity.consumption.targets.some(target =>
      target.type === CORRUPTION_TARGET && target.target === "spell")) return;
    const { item } = activity;
    const rune = getRuneLevel(item, activity.actor);
    if (rune !== undefined) {
      if (usage.spell) delete usage.spell.slot;
      usage.scaling = rune - spellLevel(item);
    }
  });
  Hooks.on("dnd5e.activityConsumption", (activity, _usage, _message, updates) => {
    if (!isSupportedActor(activity.actor) || !COUNTERS.some(key => counterPath(key) in updates.actor)) return;
    previous.set(updates, getCorruption(activity.actor));
  });
  Hooks.on("dnd5e.postActivityConsumption", (activity, _usage, message, updates) => {
    const before = previous.get(updates);
    if (attempted.delete(updates) && !before && !message.data?.system?.deltas) message.hasConsumption = false;
    if (!before || !isSupportedActor(activity.actor)) return;
    previous.delete(updates);
    const after = getCorruption(activity.actor);
    for (const counter of COUNTERS) {
      const path = counterPath(counter);
      const delta = after[counter] - before[counter];
      if (!delta || !(path in updates.actor)) continue;
      // The native delta builder skips fields that didn't exist before this roll.
      const data = message.data ??= {};
      const system = data.system ??= {};
      const deltas = system.deltas ??= {};
      const actorDeltas = deltas.actor ??= [];
      if (!actorDeltas.some(entry => entry.keyPath === path)) actorDeltas.push({ keyPath: path, delta });
      message.hasConsumption = true;
    }
    void reportCorruptionChange(activity.actor,
      describeCorruptionChange(before, after, hasEarthBound(activity.actor)), message.rollMode);
  });
  Hooks.on("dnd5e.getItemContextOptions", addFavoredOption);
  return true;
}

export type CorruptionActivityHooks = {
  "dnd5e.preUseActivity": (activity: Activity, usage: Usage) => void;
  "dnd5e.activityConsumption": (activity: Activity, usage: Usage, message: MessageConfig, updates: Updates) => void;
  "dnd5e.postActivityConsumption": (activity: Activity, usage: Usage,
    message: MessageConfig & { hasConsumption?: boolean }, updates: Updates) => void;
  "dnd5e.getItemContextOptions": (item: Item, options: ContextOption[]) => void;
};
