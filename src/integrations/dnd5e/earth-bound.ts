import { MODULE_ID } from "../../core/constants";
import { logger } from "../../core/logger";
import {
  counterPath, EARTH_BOUND_FEATURE, getCorruption, hasEarthBound, withCorruptionActorLock, type CorruptionActor,
} from "../../features/corruption/service";

const APPLIED = "earthBoundApplied";
const UNAPPLIED = "earthBoundUnapplied";
const EFFECT_FLAG = "earthBoundUnconscious";
const HP = "system.attributes.hp";
const HP_VALUE = `${HP}.value`;
export const PREPARE_EARTH_BOUND = "dnd5e.documents.Actor5e.prototype.prepareData";

type Effect = { id: string; getFlag(scope: string, key: string): unknown };
export interface EarthBoundActor extends CorruptionActor {
  _source?: { system?: { attributes?: { hp?: { value?: number } } } };
  effects?: Iterable<Effect>;
  pack?: string;
  createEmbeddedDocuments?(name: "ActiveEffect", data: object[]): Promise<unknown>;
  deleteEmbeddedDocuments?(name: "ActiveEffect", ids: string[]): Promise<unknown>;
}

export interface EarthBoundWrapper {
  register(module: string, target: typeof PREPARE_EARTH_BOUND,
    callback: (this: EarthBoundActor, wrapped: () => void) => void, type: "WRAPPER"): number;
}

type Item = { type: string; actor?: EarthBoundActor; system?: { identifier?: string } };
type Changes = Record<string, unknown>;
export type EarthBoundHooks = {
  preUpdateActor: (actor: EarthBoundActor, changes: Changes, options: Changes) => void;
  updateActor: (actor: EarthBoundActor, changes: Changes, options: Changes, userId: string) => void;
  createItem: (item: Item, options: Changes, userId: string) => void;
  updateItem: (item: Item, changes: Changes, options: Changes, userId: string) => void;
  deleteItem: (item: Item, options: Changes, userId: string) => void;
};

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

const applied = (actor: CorruptionActor) => Math.max(0, number(actor.getFlag(MODULE_ID, APPLIED)) ?? 0);
const unapplied = (actor: CorruptionActor) => Math.max(0, number(actor.getFlag(MODULE_ID, UNAPPLIED)) ?? 0);
const clampHP = (value: number, max: number) => Math.max(0, Math.min(value, max));
const readChange = (data: Changes, key: string) => number(data[key] ?? foundry.utils.getProperty(data, key));

function projectHP(actor: CorruptionActor, hp: number, baseMax: number, next: number) {
  const delta = applied(actor) - next;
  const previous = unapplied(actor);
  // Only restore HP actually lost. Otherwise casting from 1 HP and refunding would heal the actor.
  const unused = Math.min(previous, Math.max(0, delta));
  const value = hp + delta - unused;
  return { value: clampHP(value, baseMax - next), unapplied: previous - unused + Math.max(0, -value) };
}

function assignChange(data: Changes, key: string, value: number): void {
  if (Object.hasOwn(data, key)) data[key] = value;
  else foundry.utils.setProperty(data, key, value);
}

/** Leave dnd5e's source HP maximum and other temporary maximum modifiers intact. */
export function prepareEarthBoundData(actor: EarthBoundActor): void {
  const hp = actor.system.attributes?.hp;
  if (!hp || hp.max === undefined || !hasEarthBound(actor)) return;
  const { total } = getCorruption(actor);
  if (!total) return;
  hp.tempmax = (hp.tempmax ?? 0) - total;
  hp.effectiveMax = Math.max(0, hp.max + hp.tempmax);
  hp.value = clampHP(hp.value ?? 0, hp.effectiveMax);
  hp.damage = hp.effectiveMax - hp.value;
  hp.pct = hp.effectiveMax ? 100 * hp.value / hp.effectiveMax : 0;
}

/** The native actor update covers edits, activity expenses and refunds, and rests. */
export function stageEarthBoundHP(actor: EarthBoundActor, changes: Changes, options: Changes): void {
  const hp = actor.system.attributes?.hp;
  if (!hp || actor.type !== "character") return;
  const earthBound = hasEarthBound(actor);
  const previous = applied(actor);
  if (!earthBound && !previous) return;

  const before = getCorruption(actor);
  const temporary = readChange(changes, counterPath("temporary")) ?? before.temporary;
  const permanent = readChange(changes, counterPath("permanent")) ?? before.permanent;
  const next = earthBound ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, temporary) + Math.max(0, permanent)) : 0;
  if (next === previous) return;

  // Prepared tempmax includes the rule. A supplied tempmax is always the new source modifier.
  const otherModifiers = (hp.tempmax ?? 0) + (earthBound ? before.total : 0);
  const baseMax = (readChange(changes, `${HP}.max`) ?? hp.max ?? 0)
    + (readChange(changes, `${HP}.tempmax`) ?? otherModifiers);
  const updateHP = readChange(changes, HP_VALUE);
  const sourceHP = actor._source?.system?.attributes?.hp?.value ?? hp.value ?? 0;
  const currentHP = updateHP ?? Math.min(sourceHP, Math.max(0, (hp.max ?? 0) + otherModifiers - previous));
  const projected = projectHP(actor, currentHP, baseMax, next);
  assignChange(changes, HP_VALUE, projected.value);
  assignChange(changes, `flags.${MODULE_ID}.${APPLIED}`, next);
  if (projected.unapplied !== unapplied(actor)) {
    assignChange(changes, `flags.${MODULE_ID}.${UNAPPLIED}`, projected.unapplied);
  }
  if (updateHP === undefined && foundry.utils.getProperty(options, "dnd5e.concentrationCheck") === undefined) {
    foundry.utils.setProperty(options, "dnd5e.concentrationCheck", false);
  }
}

/** Plan the rest's own healing separately from the HP restored by the actor update. */
export function earthBoundRestHP(actor: CorruptionActor, plannedHP: number, temporary: number, fullRest: boolean) {
  const hp = actor.system.attributes?.hp;
  if (!hp || !hasEarthBound(actor)) return { plannedHP, finalHP: plannedHP };
  const before = getCorruption(actor);
  const baseMax = (hp.max ?? 0) + (hp.tempmax ?? 0) + before.total;
  const remaining = temporary + before.permanent;
  const finalHP = projectHP(actor, plannedHP, baseMax, remaining).value;
  if (!fullRest) return { plannedHP, finalHP };
  const maxHP = Math.max(0, baseMax - remaining);
  return { plannedHP: plannedHP + maxHP - finalHP, finalHP: maxHP };
}

export function reconcileEarthBound(actor: EarthBoundActor, enabled = true): Promise<void> {
  if (!actor.isOwner || actor.pack || actor.type !== "character") return Promise.resolve();
  return withCorruptionActorLock(actor, async () => {
    const effects = Array.from(actor.effects ?? []).filter(effect => effect.getFlag(MODULE_ID, EFFECT_FLAG) === true);
    const total = enabled && hasEarthBound(actor) ? getCorruption(actor).total : 0;
    if (enabled && actor.system.attributes?.hp && total !== applied(actor)) {
      await actor.update({ [`flags.${MODULE_ID}.${APPLIED}`]: total });
    }

    const hp = actor.system.attributes?.hp?.value;
    // Keep an independent condition so waking up never removes sleep or other unconsciousness.
    if (total > 0 && hp !== undefined && total >= hp) {
      if (effects.length) return;
      const effect = await ActiveEffect.implementation.fromStatusEffect("unconscious");
      const data = effect.toObject();
      delete data._id;
      foundry.utils.setProperty(data, `flags.${MODULE_ID}.${EFFECT_FLAG}`, true);
      data.name = game.i18n.localize("ROSCORE.Corruption.EarthBoundUnconscious");
      await actor.createEmbeddedDocuments?.("ActiveEffect", [data]);
    } else if (effects.length) {
      await actor.deleteEmbeddedDocuments?.("ActiveEffect", effects.map(effect => effect.id));
    }
  });
}

export function queueEarthBound(actor: EarthBoundActor, enabled = true): void {
  void reconcileEarthBound(actor, enabled).catch(error => logger.warn("Earth Bound update failed", error));
}

export function installEarthBound(wrapper: EarthBoundWrapper): void {
  wrapper.register(MODULE_ID, PREPARE_EARTH_BOUND, function(wrapped) {
    wrapped();
    prepareEarthBoundData(this);
  }, "WRAPPER");
  Hooks.on("preUpdateActor", stageEarthBoundHP);
  Hooks.on("updateActor", (actor, _changes, _options, userId) => {
    if (userId === game.user?.id && (hasEarthBound(actor) || applied(actor))) queueEarthBound(actor);
  });
  const changedItem = (item: Item, userId: string) => {
    if (userId === game.user?.id && item.actor && item.type === "feat"
      && (item.system?.identifier === EARTH_BOUND_FEATURE || applied(item.actor))) queueEarthBound(item.actor);
  };
  Hooks.on("createItem", (item, _options, userId) => changedItem(item, userId));
  Hooks.on("updateItem", (item, _changes, _options, userId) => changedItem(item, userId));
  Hooks.on("deleteItem", (item, _options, userId) => changedItem(item, userId));
}
