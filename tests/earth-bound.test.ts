import { afterEach, describe, expect, it, vi } from "vitest";
import { getCorruption, setCorruption } from "../src/features/corruption/service";
import {
  earthBoundRestHP, prepareEarthBoundData, reconcileEarthBound, stageEarthBoundHP, type EarthBoundActor,
} from "../src/integrations/dnd5e/earth-bound";

type Data = Record<string, unknown>;
const hpPath = "system.attributes.hp.value";
const temporary = "flags.ros-core.corruption.temporary";
const permanent = "flags.ros-core.corruption.permanent";

function read(object: object, key: string): unknown {
  return key.split(".").reduce<unknown>((current, part) => (current as Data | undefined)?.[part], object);
}

function write(object: object, key: string, value: unknown): boolean {
  const parts = key.split(".");
  const parent = parts.slice(0, -1).reduce((current, part) => (current[part] ??= {}) as Data, object as Data);
  parent[parts.at(-1)!] = value;
  return true;
}

function flatten(data: Data, prefix = ""): [string, unknown][] {
  return Object.entries(data).flatMap(([key, value]) => value && typeof value === "object"
    ? flatten(value as Data, `${prefix}${key}.`) : [[prefix + key, value]]);
}

function makeActor({ current = 9, earthBound = true, baseTempMax = 3 } = {}) {
  const source = { system: { attributes: { hp: { value: current, max: 20, tempmax: baseTempMax } } } };
  const flags: Data = { corruption: {} };
  const effects: { id: string; getFlag(scope: string, key: string): unknown }[] = [
    { id: "sleep", getFlag: () => undefined },
  ];
  const fromStatusEffect = vi.fn(async (_status: string) => ({
    toObject: () => ({ _id: "native-id", type: "condition", system: { type: "unconscious" }, flags: {} }),
  }));
  vi.stubGlobal("foundry", { utils: { getProperty: read, setProperty: write } });
  vi.stubGlobal("ActiveEffect", { implementation: { fromStatusEffect } });
  vi.stubGlobal("game", { i18n: { localize: (key: string) => key } });

  const hp = { ...source.system.attributes.hp, effectiveMax: 20 + baseTempMax };
  const actor = {
    uuid: "Actor.dwarf", type: "character", isOwner: true, effects,
    _source: source,
    system: { attributes: { prof: 2, hp } },
    itemTypes: { feat: earthBound ? [{ system: { identifier: "dwarf-earth-bound" } }] : [] },
    getFlag: (_scope: string, key: string) => read(flags, key),
    async update(changes: Data) {
      stageEarthBoundHP(actor, changes, {});
      for (const [key, value] of flatten(changes)) {
        if (key.startsWith("flags.ros-core.")) write(flags, key.slice("flags.ros-core.".length), value);
        else write(source, key, value);
      }
      Object.assign(hp, source.system.attributes.hp, { effectiveMax: source.system.attributes.hp.max + source.system.attributes.hp.tempmax });
      prepareEarthBoundData(actor);
    },
    createEmbeddedDocuments: vi.fn(async (_kind, [data]) => {
      effects.push({ id: "earth-bound", getFlag: () => read(data, "flags.ros-core.earthBoundUnconscious") });
    }),
    deleteEmbeddedDocuments: vi.fn(async (_kind, ids) => {
      for (const id of ids) effects.splice(effects.findIndex(effect => effect.id === id), 1);
    }),
  } satisfies EarthBoundActor;
  return { actor, source, flags, hp, fromStatusEffect };
}

afterEach(() => vi.unstubAllGlobals());

describe("Earth Bound", () => {
  it("uses the feature identifier, reduces both HP values and preserves the actor's original maximum modifiers", async () => {
    const { actor, source, hp } = makeActor();
    const result = await setCorruption(actor, { temporary: 3, permanent: 2 });
    expect(hp).toMatchObject({ value: 4, max: 20, tempmax: -2, effectiveMax: 18 });
    expect(source.system.attributes.hp).toEqual({ value: 4, max: 20, tempmax: 3 });
    expect(result.checkTarget).toBeNull();
    await setCorruption(actor, { temporary: 3, permanent: 2 });
    expect(hp.value).toBe(4);
    const overwhelmed = await setCorruption(actor, { temporary: 3, permanent: 5 });
    expect(overwhelmed.becameOverwhelmed).toBe(true);
    expect(overwhelmed.checkTarget).toBeNull();
  });

  it("applies the same transition to a cast and its refund without healing damage already present", async () => {
    const { actor, hp } = makeActor({ current: 2 });
    await actor.update({ [temporary]: 4 });
    expect(hp.value).toBe(0);
    await actor.update({ [temporary]: 0 });
    expect(hp.value).toBe(2);
    expect(hp.effectiveMax).toBe(23);
  });

  it("uses a separate native unconscious condition and removes just its own effect on recovery", async () => {
    const { actor, fromStatusEffect } = makeActor({ current: 8 });
    await actor.update({ [temporary]: 4 });
    await reconcileEarthBound(actor);
    await reconcileEarthBound(actor);
    expect(fromStatusEffect).toHaveBeenCalledExactlyOnceWith("unconscious");
    const effect = actor.createEmbeddedDocuments.mock.calls[0]?.[1][0];
    expect(effect).toMatchObject({ type: "condition", system: { type: "unconscious" } });
    expect(effect).not.toHaveProperty("_id");
    await actor.update({ [hpPath]: 5 });
    await reconcileEarthBound(actor);
    expect(actor.effects.map(effect => effect.id)).toEqual(["sleep"]);
    expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledExactlyOnceWith("ActiveEffect", ["earth-bound"]);
  });

  it("adjusts previously stored Core corruption without applying the penalty twice when the world opens", async () => {
    const { actor, hp, flags } = makeActor({ current: 22 });
    write(flags, "corruption.temporary", 3);
    prepareEarthBoundData(actor);
    expect(hp.value).toBe(20);
    await Promise.all([reconcileEarthBound(actor), reconcileEarthBound(actor)]);
    expect(hp.value).toBe(19);
    expect(hp.effectiveMax).toBe(20);
  });

  it("removes its condition when the corruption setting is disabled and preserves the saved counters", async () => {
    const { actor, hp } = makeActor({ current: 8 });
    await actor.update({ [temporary]: 4 });
    await reconcileEarthBound(actor);
    await reconcileEarthBound(actor, false);
    expect(actor.effects.map(effect => effect.id)).toEqual(["sleep"]);
    expect(getCorruption(actor).temporary).toBe(4);
    expect(hp.value).toBe(4);
  });

  it("includes HP regained from cleansing in the rest result and fills the newly available maximum on extended rest", async () => {
    const dwarf = makeActor({ current: 8, baseTempMax: 0 });
    await dwarf.actor.update({ [temporary]: 25, [permanent]: 2 });
    const { plannedHP, finalHP } = earthBoundRestHP(dwarf.actor, 0, 0, true);
    expect(finalHP).toBe(18);
    await dwarf.actor.update({ [hpPath]: plannedHP, [temporary]: 0 });
    expect(dwarf.hp).toMatchObject({ value: 18, effectiveMax: 18 });
    expect(getCorruption(dwarf.actor).permanent).toBe(2);
  });

  it("leaves HP and Mark checks unchanged when the feature is absent", async () => {
    const { actor, hp } = makeActor({ earthBound: false });
    const result = await setCorruption(actor, { temporary: 5 });
    await reconcileEarthBound(actor);
    expect(hp).toMatchObject({ value: 9, effectiveMax: 23, tempmax: 3 });
    expect(result.checkTarget).toBe(1);
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });
});
