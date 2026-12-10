import { MODULE_ID } from "../../core/constants";
import { logger } from "../../core/logger";
import {
  getCorruption, prepareCorruptionChanges, withCorruptionActorLock, type CorruptionActor,
} from "../../features/corruption/service";
import { chooseRestDice, formatRestPlan, restLabel, restTitle } from "../../features/resting/application";
import { earthBoundRestHP } from "./earth-bound";
import {
  planRest, REST_DURATION, type HitDiePool, type RestChoice, type RestRoll, type RestSnapshot, type RestType,
} from "../../features/resting/calculations";

type Die = { max?: number; spent?: number; denomination?: string | number };
type ClassDie = { id: string; name: string; system: { hd: Die } };
type RestActor = CorruptionActor & {
  clone(): unknown;
  system: {
    attributes?: {
      hp?: { value?: number; max?: number; effectiveMax?: number };
      hd?: Die & { classes?: Iterable<ClassDie> };
    };
  };
};
type RestConfig = {
  type: RestType;
  dialog?: boolean;
  autoHD?: boolean;
  recoverShortRestResources?: boolean;
  recoverLongRestResources?: boolean;
  dialogClass?: { configure(actor: RestActor, config: RestConfig): Promise<Partial<RestConfig>> };
  rosRest?: { choices: readonly RestChoice[] };
};
type RestResult = {
  clone?: unknown;
  deltas: { hitPoints: number; hitDice: number };
  dhp?: number;
  dhd?: number;
  updateData: Record<string, number | null>;
  updateItems: ({ _id: string } & Record<string, unknown>)[];
  rolls: RestRoll[];
  rosRestSummary?: string;
};
type RestMessage = { content: string; update(changes: { content: string }): Promise<unknown> };
type RestTypeConfig = {
  duration: Record<string, number>;
  label: string;
  icon?: string;
  chat?: boolean | string;
  recoverHitDice?: boolean;
  recoverHitPoints?: boolean;
  recoverTemp?: boolean;
  recoverTempMax?: boolean;
  recoverPeriods?: string[];
};
type BasicRoll = new (formula: string) => RestRoll & { evaluate(): Promise<RestRoll> };

export const APPLY_REST = "dnd5e.documents.Actor5e.prototype._rest";
export const REST_CHAT = "dnd5e.documents.Actor5e.prototype._displayRestResultMessage";

export interface RestWrapper {
  register(module: string, target: typeof APPLY_REST, wrapper: (this: RestActor,
    wrapped: (config: RestConfig, result?: Partial<RestResult>) => Promise<RestResult | undefined>,
    config: RestConfig, result?: Partial<RestResult>) => Promise<RestResult | undefined>, type: "WRAPPER"): number;
  register(module: string, target: typeof REST_CHAT, wrapper: (this: RestActor,
    wrapped: (config: RestConfig, result: RestResult) => Promise<RestMessage | undefined>,
    config: RestConfig, result: RestResult) => Promise<RestMessage | undefined>, type: "WRAPPER"): number;
}

export type RestHooks = Record<"dnd5e.preShortRest" | "dnd5e.preLongRest" | "dnd5e.preExtendedRest",
  (actor: RestActor, config: RestConfig) => false | void> & {
  "dnd5e.preRestCompleted": (actor: RestActor, result: RestResult, config: RestConfig) => false | void;
};

const NPC_POOL = "npc";
const CLASS_DICE_SPENT = "system.hd.spent";
const NPC_DICE_SPENT = "system.attributes.hd.spent";
const HP_VALUE = "system.attributes.hp.value";
const openDialogs = new Set<string>();

function isRestActor(actor: RestActor): boolean {
  return actor.type === "character" || actor.type === "npc";
}

function integer(value: number | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function makePool(id: string, name: string, die: Die): HitDiePool | undefined {
  const faces = Number(String(die.denomination).replace(/^d/i, ""));
  if (!Number.isSafeInteger(faces) || faces < 2) return;
  return { id, name, faces, max: Math.max(0, integer(die.max)), spent: Math.max(0, integer(die.spent)) };
}

function snapshotRest(actor: RestActor, corruptionEnabled: boolean): RestSnapshot {
  const { hp, hd } = actor.system.attributes ?? {};
  const pools = actor.type === "npc"
    ? [hd && makePool(NPC_POOL, restLabel("HitDie"), hd)]
    : Array.from(hd?.classes ?? [], item => makePool(item.id, item.name, item.system.hd));
  return {
    hp: Math.max(0, integer(hp?.value)),
    maxHP: Math.max(0, integer(hp?.effectiveMax ?? hp?.max)),
    constitution: integer(actor.system.abilities?.con?.mod),
    proficiency: Math.max(0, integer(actor.system.attributes?.prof)),
    temporary: corruptionEnabled ? getCorruption(actor).temporary : 0,
    corruptionEnabled,
    pools: pools.filter((pool): pool is HitDiePool => Boolean(pool)),
  };
}

function stageRest(actor: RestActor, result: RestResult, config: RestConfig, corruptionEnabled: boolean): void {
  if (!config.rosRest || result.rosRestSummary !== undefined) return;
  const snapshot = snapshotRest(actor, corruptionEnabled);
  const plan = planRest(config.type, snapshot, config.rosRest.choices);
  const corruption = corruptionEnabled
    ? prepareCorruptionChanges(getCorruption(actor), { temporary: plan.temporary }) : {};
  const health = corruptionEnabled ? earthBoundRestHP(actor, plan.hp, plan.temporary, config.type === "extended")
    : { plannedHP: plan.hp, finalHP: plan.hp };

  if (health.plannedHP !== snapshot.hp) result.updateData[HP_VALUE] = health.plannedHP;
  Object.assign(result.updateData, corruption);
  for (const [index, pool] of plan.pools.entries()) {
    if (pool.spent === snapshot.pools[index]?.spent) continue;
    if (actor.type === "npc") {
      result.updateData[NPC_DICE_SPENT] = pool.spent;
      continue;
    }
    // dnd5e also updates activity and item uses. Preserve any other updates to the same class item.
    const item = result.updateItems.find(update => update._id === pool.id);
    if (item) foundry.utils.mergeObject(item, { [CLASS_DICE_SPENT]: pool.spent });
    else result.updateItems.push({ _id: pool.id, [CLASS_DICE_SPENT]: pool.spent });
  }
  result.rolls.push(...plan.rolls);
  const recoveredHP = health.finalHP - snapshot.hp;
  result.dhp = result.deltas.hitPoints = recoveredHP;
  result.dhd = result.deltas.hitDice = plan.recoveredDice - plan.spentDice;
  result.rosRestSummary = formatRestPlan({ ...plan, recoveredHP }, corruptionEnabled);
}

function timed(minutes: number) {
  return { normal: minutes, gritty: minutes, epic: minutes };
}

export function installDnd5eResting(wrapper: RestWrapper, corruptionEnabled: boolean): boolean {
  const restTypes = CONFIG.DND5E?.restTypes as Record<string, RestTypeConfig> | undefined;
  const periods = CONFIG.DND5E?.limitedUsePeriods as Record<string, { label: string; abbreviation: string }> | undefined;
  const Dice = CONFIG.Dice?.BasicRoll as BasicRoll | undefined;
  if (!restTypes?.short || !restTypes.long || !periods || !Dice) return false;

  wrapper.register(MODULE_ID, APPLY_REST, function(wrapped, config, result) {
    if (!isRestActor(this) || !config.rosRest) return wrapped(config, result);
    return withCorruptionActorLock(this, () => wrapped(config, { ...result, clone: this.clone() }));
  }, "WRAPPER");

  wrapper.register(MODULE_ID, REST_CHAT, async function(wrapped, config, result) {
    // The native Long Rest text assumes dice are gained. Report the spend in the Core summary instead.
    const nativeResult = config.type === "long" && result.rosRestSummary ? { ...result, dhd: 0 } : result;
    const message = await wrapped(config, nativeResult);
    if (message && result.rosRestSummary) {
      const paragraph = document.createElement("p");
      paragraph.textContent = result.rosRestSummary;
      try {
        await message.update({ content: `${message.content}${paragraph.outerHTML}` });
      } catch (error) {
        logger.warn(restLabel("ChatFailed"), error);
      }
    }
    return message;
  }, "WRAPPER");

  restTypes.short = { ...restTypes.short, duration: timed(REST_DURATION.short) };
  restTypes.long = {
    ...restTypes.long, duration: timed(REST_DURATION.long),
    recoverHitPoints: false, recoverHitDice: false, recoverTemp: false, recoverTempMax: false,
  };
  restTypes.extended = {
    ...restTypes.long, duration: timed(REST_DURATION.extended), icon: "fa-solid fa-house",
    label: restTitle("extended"), chat: "ROSCORE.Rest.NativeExtended",
    recoverPeriods: Array.from(new Set(["er", ...(restTypes.long.recoverPeriods ?? [])])),
  };
  periods.er = { label: restTitle("extended"), abbreviation: restLabel("ExtendedAbbreviation") };

  const configure: RestHooks["dnd5e.preShortRest"] = (actor, config) => {
    if (!isRestActor(actor)) return;
    if (!actor.isOwner) return false;
    config.autoHD = false;
    config.recoverShortRestResources ??= true;
    config.recoverLongRestResources ??= config.type !== "short";
    config.rosRest = { choices: [] };
    config.dialogClass = {
      async configure(actor, config) {
        if (openDialogs.has(actor.uuid)) throw new Error("Rest dialog is already open for this actor");
        openDialogs.add(actor.uuid);
        try {
          const snapshot = snapshotRest(actor, corruptionEnabled);
          const choices = await chooseRestDice(config.type, snapshot, pool =>
            new Dice(`1d${pool.faces} + (${snapshot.constitution})`).evaluate());
          if (!choices) throw new Error("Rest canceled");
          return { rosRest: { choices } };
        } finally {
          openDialogs.delete(actor.uuid);
        }
      },
    };
  };
  for (const hook of ["dnd5e.preShortRest", "dnd5e.preLongRest", "dnd5e.preExtendedRest"] as const) {
    Hooks.on(hook, configure);
  }
  Hooks.on("dnd5e.preRestCompleted", (actor, result, config) => {
    if (!config.rosRest || !isRestActor(actor)) return;
    if (!actor.isOwner) return false;
    try {
      stageRest(actor, result, config, corruptionEnabled);
    } catch (error) {
      ui.notifications?.error(restLabel("RestFailed"));
      logger.warn(restLabel("RestFailed"), error);
      return false;
    }
  });
  return true;
}
