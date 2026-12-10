import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CORRUPTION_TARGET, PREPARE_ITEM, installCorruptionActivities, prepareCorruptionItem, type CorruptionActivityHooks,
} from "../src/integrations/dnd5e/corruption-activities";
import { counterPath, getCorruption } from "../src/features/corruption/service";
import { getFavoredLimit, getSpellCost } from "../src/features/corruption/spell-cost";
import { mockCorruptionCheck } from "./helpers/corruption-check";

type Activity = Parameters<CorruptionActivityHooks["dnd5e.activityConsumption"]>[0];
type Usage = Parameters<Activity["consume"]>[0] & { consume?: boolean };
type Message = Parameters<CorruptionActivityHooks["dnd5e.postActivityConsumption"]>[2];
type Updates = Parameters<CorruptionActivityHooks["dnd5e.activityConsumption"]>[3];
type Target = Activity["consumption"]["targets"][number];
type TargetData = ReturnType<Target["toObject"]>;
type Actor = NonNullable<Activity["actor"]>;

const temporary = counterPath("temporary");
const permanent = counterPath("permanent");
const legacySpell = { type: "attribute", target: "corruption.temp", value: "-(@item.flags.ros5e.corruption.expression)" };
const spellTarget = { type: CORRUPTION_TARGET, target: "spell", value: "1" };
const legacyFixed = { type: "attribute", target: "corruption.permanent", value: "-(2)" };

function actor(options: { tradition?: string; level?: number; legacyFavored?: string[] } = {}) {
  const { tradition, level = 5, legacyFavored } = options;
  const record: Record<string, number | null> = {};
  const flags = new Map<string, unknown>();
  const document = {
    uuid: "Actor.test", type: "character", isOwner: true,
    system: { attributes: { prof: 2 }, abilities: { cha: { mod: 1 } } },
    itemTypes: {
      class: level ? [{ system: { identifier: "mystic", levels: level } }] : [],
      subclass: tradition ? [{ system: { identifier: tradition, classIdentifier: "mystic" } }] : [],
    },
    flags: { ros5e: { favored: { spells: legacyFavored } } },
    getFlag(scope: string, key: string) {
      if (scope !== "ros-core") throw new Error(`Unknown package flag scope ${scope}`);
      return key === "corruption" ? { ...record } : flags.get(key);
    },
    async setFlag(_scope: string, key: string, value: unknown) { flags.set(key, value); },
    async update(changes: Updates["actor"]) {
      for (const [path, value] of Object.entries(changes)) record[path.split(".").at(-1)!] = value;
    },
    rollSavingThrow: vi.fn().mockResolvedValue([{ total: 15, options: {} }]),
  } satisfies Actor;
  return { document, record, flags };
}

class MockTarget {
  constructor(private data: TargetData, readonly parent: { parent: Activity }) {}
  get activity() { return this.parent.parent; }
  get item() { return this.activity.item; }
  get actor() { return this.activity.actor; }
  get type() { return this.data.type; }
  get target() { return this.data.target; }
  get value() { return this.data.value; }
  toObject() { return { ...this.data }; }
  async resolveCost() {
    return { total: Number(this.value), options: {} };
  }
}

function setup(enabled = true) {
  const callbacks = new Map<string, CorruptionActivityHooks[keyof CorruptionActivityHooks]>();
  const types: Record<string, { consume: (this: Target, usage: Usage, updates: Updates) => Promise<void> }> = {};
  const roll = vi.fn(async (formula: string, options: { delta?: { keyPath: string } }) =>
    ({ total: formula.startsWith("1d4 + ") ? 2 + Number(formula.split(" + ")[1]) : Number(formula), options }));
  vi.stubGlobal("CONFIG", { DND5E: { activityConsumptionTypes: types },
    Dice: { BasicRoll: class {
      constructor(private formula: string, _data: object, private options: { delta?: { keyPath: string } }) {}
      evaluate() { return roll(this.formula, this.options); }
    } },
  });
  vi.stubGlobal("Hooks", { on: (hook: string, callback: CorruptionActivityHooks[keyof CorruptionActivityHooks]) =>
    callbacks.set(hook, callback) });
  const check = mockCorruptionCheck();
  vi.stubGlobal("foundry", check);
  vi.stubGlobal("game", { settings: { get: () => "public" },
    i18n: { localize: (key: string) => key, format: (key: string) => key } });
  const warn = vi.fn();
  vi.stubGlobal("ui", { notifications: { warn } });
  const register = vi.fn();
  installCorruptionActivities(enabled, { register });
  const hook = <K extends keyof CorruptionActivityHooks>(key: K) => callbacks.get(key) as CorruptionActivityHooks[K];
  return { types, roll, hook, warn, register, check };
}

function makeItem(
  env: ReturnType<typeof setup>, actor: Actor, sources: Record<string, TargetData[]>,
  options: { type?: string; level?: number; flags?: object; spellSlot?: boolean; method?: string; sourceItem?: string } = {},
) {
  const { flags, level = 2, type = "spell", spellSlot = true, method = "spell", sourceItem } = options;
  const activities: Activity[] = [];
  const item: Activity["item"] = {
    id: "spell-1", type, actor, flags, system: { activities, level, method, sourceItem },
    getFlag(scope, key) {
      if (scope !== "ros-core") throw new Error(`Unknown package flag scope ${scope}`);
      return (flags as Record<string, Record<string, unknown>> | undefined)?.[scope]?.[key];
    },
  };
  for (const [id, targets] of Object.entries(sources)) {
    const activity: Activity = {
      id, item, actor, canScale: true, consumption: { targets: [], spellSlot, scaling: { allowed: false } },
      async consume(rawConfig, message: Message & { skipBulk?: boolean }) {
        const usage = rawConfig as Usage;
        const updates: Updates = { actor: {}, rolls: [] };
        if (usage.consume !== false) {
          for (const target of activity.consumption.targets) {
            if (target.type === CORRUPTION_TARGET) await env.types[CORRUPTION_TARGET]!.consume.call(target, usage, updates);
          }
        }
        env.hook("dnd5e.activityConsumption")(activity, usage, message, updates);
        if (message.skipBulk) return;
        const source = actor.getFlag("ros-core", "corruption") as Record<string, number>;
        const actorDeltas = Object.entries(updates.actor).flatMap(([keyPath, value]) => {
          const previous = source[keyPath.split(".").at(-1)!];
          return previous === undefined || previous === value ? [] : [{ keyPath, delta: Number(value) - previous }];
        });
        if (actorDeltas.length) message.data = { system: { deltas: { actor: actorDeltas } } };
        await actor.update(updates.actor);
        env.hook("dnd5e.postActivityConsumption")(activity, usage, message, updates);
        return updates;
      },
      async refund(deltas) {
        const state = getCorruption(actor);
        await actor.update(Object.fromEntries((deltas.actor ?? []).map(({ keyPath, delta }) =>
          [keyPath, (keyPath === temporary ? state.temporary : state.permanent) - delta])));
      },
    };
    activity.consumption.targets = targets.map(data => new MockTarget(data, { parent: activity }));
    activities.push(activity);
  }
  return { item, activities };
}

afterEach(() => vi.unstubAllGlobals());

describe("corruption consumption for dnd5e", () => {
  it("uses the registered item-preparation wrapper; replaces legacy targets without mutating source documents", () => {
    const env = setup();
    const { document } = actor();
    const targets = [legacySpell, { type: "itemUses", target: "", value: "1" }];
    const { item, activities: [cast, repeat] } = makeItem(env, document, { cast: targets, repeat: [targets[1]!] }, {
      flags: { "ros-compendium": { castActivities: ["cast"] }, ros5e: { isRoSSpell: true } },
    });
    expect(env.register).toHaveBeenCalledWith("ros-core", PREPARE_ITEM, expect.any(Function), "WRAPPER");
    const wrapped = vi.fn();
    env.register.mock.calls[0]![2].call(item, wrapped);
    prepareCorruptionItem(item);
    expect(wrapped).toHaveBeenCalledOnce();
    expect(cast?.consumption.targets.map(target => target.toObject())).toEqual([spellTarget, targets[1]]);
    expect(cast?.consumption.spellSlot).toBe(false);
    expect(cast?.consumption.scaling).toEqual({ allowed: true, max: "2" });
    expect(repeat?.consumption.targets.map(target => target.type)).toEqual(["itemUses"]);
    expect(targets[0]).toEqual(legacySpell);
  });

  it("keeps an explicit native spell cost, preserves ordinary NPC slots, and exempts learned legacy rituals", () => {
    const env = setup();
    const { document } = actor();
    const explicit = makeItem(env, document, { cast: [legacySpell, spellTarget, spellTarget] }, {
      flags: { "ros-compendium": { castActivities: ["cast"] } },
    });
    prepareCorruptionItem(explicit.item);
    expect(explicit.activities[0]?.consumption.targets.map(target => target.toObject())).toEqual([spellTarget]);

    const ritual = makeItem(env, document, { cast: [legacySpell] }, {
      method: "ritual", sourceItem: "subclass:witch", flags: { "ros-compendium": { castActivities: ["cast"] } },
    });
    prepareCorruptionItem(ritual.item);
    expect(ritual.activities[0]?.consumption.targets).toEqual([]);
    expect(ritual.activities[0]?.consumption.spellSlot).toBe(false);

    const npc = makeItem(env, { ...document, type: "npc" }, { cast: [] },
      { flags: { ros5e: { isRoSSpell: false } } });
    prepareCorruptionItem(npc.item);
    expect(npc.activities[0]?.consumption.spellSlot).toBe(true);
  });

  it("stages fixed prices only for confirmed uses and supports the first-ever native refund", async () => {
    const env = setup();
    const { document, record } = actor();
    const { item, activities: [activity] } = makeItem(env, document, { attune: [legacyFixed] }, { type: "equipment" });
    prepareCorruptionItem(item);
    expect(activity?.consumption.targets[0]?.value).toBe("2");
    await activity!.consume({ consume: false } as Usage, {});
    await activity!.consume({}, { skipBulk: true } as Message);
    expect(record).toEqual({});
    const message: Message = {};
    await activity!.consume({}, message);
    expect(record).toEqual({ permanent: 2 });
    expect(message.data?.system?.deltas?.actor).toEqual([{ keyPath: permanent, delta: 2 }]);
    expect(message.hasConsumption).toBe(true);
    // The tracker can be adjusted before a refund; never subtract below zero.
    await document.update({ [permanent]: 1 });
    await activity!.refund(message.data!.system!.deltas!);
    expect(record).toEqual({ permanent: 0 });
  });

  it.each([
    ["ritual", "subclass:witch"], ["ritual", "feat:ros-feat-confessor"], ["atwill", "feat:ros-feat-mirage"],
  ])("exempts native %s spells granted by %s", async (method, sourceItem) => {
    const env = setup();
    const { document, record } = actor();
    const uses = { type: "itemUses", target: "", value: "1" };
    const { item, activities: [cast] } = makeItem(env, document, { cast: [spellTarget, uses] }, { method, sourceItem });
    prepareCorruptionItem(item);
    expect(cast?.consumption.targets.map(target => target.toObject())).toEqual([uses]);
    expect(cast?.consumption.spellSlot).toBe(false);
    await cast!.consume({}, {});
    expect(record).toEqual({});
  });

  it("charges an upcast once, reports threshold crossing, and serializes overlapping uses", async () => {
    const env = setup();
    const { document, record } = actor({ level: 9 });
    await document.update({ [temporary]: 3 });
    const { item, activities: [activity] } = makeItem(env, document, { cast: [spellTarget] });
    prepareCorruptionItem(item);
    const first: Message = { rollMode: "gm" };
    const second: Message = {};
    await Promise.all([activity!.consume({ scaling: 2 }, first), activity!.consume({ scaling: 2 }, second)]);
    expect(record.temporary).toBe(15);
    expect(env.roll).toHaveBeenCalledTimes(2);
    expect(env.roll).toHaveBeenCalledWith("1d4 + 4", { delta: { keyPath: temporary } });
    expect(first.data?.system?.deltas?.actor).toEqual([{ keyPath: temporary, delta: 6 }]);
    expect(env.check.roll.mock.calls).toEqual(Array.from({ length: 2 }, () => ["1d20", { allowInteractive: false }]));
    expect(env.check.postRoll).toHaveBeenNthCalledWith(1, expect.anything(), { messageMode: "gm" });
    expect(env.check.postRoll).toHaveBeenNthCalledWith(2, expect.anything(), { messageMode: "public" });
    expect(env.warn).not.toHaveBeenCalled();
  });

  it("uses old favored selections even when ros5e is not installed and lets the user change them", async () => {
    const env = setup();
    const { document, record, flags } = actor({ legacyFavored: ["spell-1"] });
    const { item, activities: [activity] } = makeItem(env, document, { cast: [spellTarget] });
    prepareCorruptionItem(item);
    await activity!.consume({}, {});
    expect(record.temporary).toBe(2);
    const menu: Parameters<CorruptionActivityHooks["dnd5e.getItemContextOptions"]>[1] = [];
    env.hook("dnd5e.getItemContextOptions")(item, menu);
    expect(menu[0]?.name).toContain("Unfavor");
    await menu[0]?.callback();
    expect(flags.get("favored.spells")).toEqual([]);
    await activity!.consume({}, {});
    expect(record.temporary).toBe(6);
  });

  it("uses a native Charisma saving throw for a Troll Singer, with no second charge after a successful save", async () => {
    const env = setup();
    const { document, record } = actor({ tradition: "troll-singer" });
    const { item, activities: [activity] } = makeItem(env, document, { cast: [spellTarget] });
    prepareCorruptionItem(item);
    const failed: Message = {};
    await activity!.consume({ scaling: 1 }, failed);
    expect(document.rollSavingThrow).toHaveBeenCalledOnce();
    expect(document.rollSavingThrow).toHaveBeenCalledWith({
      ability: "cha", target: 16, rolls: [{ options: { advantage: false, disadvantage: true } }],
    }, { configure: false }, { create: false });
    expect(record).toEqual({ permanent: 1 });
    expect(env.roll).not.toHaveBeenCalled();

    document.rollSavingThrow.mockResolvedValueOnce([{ total: 19, options: {} }]);
    const success: Message = { hasConsumption: true };
    await activity!.consume({}, success);
    expect(record).toEqual({ permanent: 1 });
    expect(success.hasConsumption).toBe(false);
  });

  it("keeps the explicit type valid but inert while corruption is switched off", async () => {
    const env = setup(false);
    const { document } = actor();
    const { activities: [activity] } = makeItem(env, document, { cast: [spellTarget] });
    const updates: Updates = { actor: {}, rolls: [] };
    await env.types[CORRUPTION_TARGET]!.consume.call(activity!.consumption.targets[0]!, {}, updates);
    expect(updates).toEqual({ actor: {}, rolls: [] });
    expect(env.register).not.toHaveBeenCalled();
  });
});

it("uses the printed limits and spell-cost rules for common traditions", () => {
  const base = { level: 3, castLevel: 3, mysticLevel: 9, permanent: 4, favored: false, talisman: false };
  expect([1, 2, 5, 6, 9, 17, 18, 19, 20].map(level => getFavoredLimit(level, false)))
    .toEqual([1, 1, 3, 3, 5, 9, 9, 10, 10]);
  expect([1, 4, 5, 6, 20].map(level => getFavoredLimit(level, true))).toEqual([2, 5, 6, 6, 6]);
  expect(getSpellCost({ ...base, level: 0, castLevel: 0, favored: true })).toEqual({ formula: "0" });
  expect(getSpellCost({ ...base, tradition: "sorcerer", favored: true })).toEqual({ formula: "1d4 + 2" });
  expect(getSpellCost({ ...base, tradition: "artifact-crafter", talisman: true })).toEqual({ formula: "ceil((1d4 + 3) / 2)" });
  expect(getSpellCost({ ...base, tradition: "symbolist", runeLevel: 4 })).toEqual({ formula: "8" });
});
