import { describe, expect, it } from "vitest";
import { calculateState, calculateThreshold, getCheckTarget, type CorruptionRecord, type ThresholdInput }
  from "../src/features/corruption/calculations";
import { getCorruption, setCorruption } from "../src/features/corruption/service";
import { makeCorruptionActor } from "./helpers/corruption-actor";

const EMPTY: CorruptionRecord = { temporary: 0, permanent: 0, thresholdBonus: 0, thresholdOverride: null };
const STANDARD: ThresholdInput = { profile: "standard", proficiency: 2, charisma: 1, wisdom: 3, spellcasting: 3 };

describe("corruption rules", () => {
  it("uses the distinct base formulas and minimums from the books", () => {
    expect(calculateThreshold(STANDARD, EMPTY)).toBe(5);
    expect(calculateThreshold({ ...STANDARD, profile: "templar" }, EMPTY)).toBe(7);
    expect(calculateThreshold({ ...STANDARD, profile: "mystic" }, EMPTY)).toBe(10);
    expect(calculateThreshold({ ...STANDARD, profile: "mystic", spellcasting: -3 }, EMPTY)).toBe(4);
    expect(calculateThreshold({ ...STANDARD, profile: "npc-spellcaster", spellcasting: -3 }, EMPTY)).toBe(2);
    expect(calculateThreshold({ ...STANDARD, charisma: -5 }, EMPTY)).toBe(2);
    expect(calculateThreshold({ ...STANDARD, charisma: -5 }, { ...EMPTY, thresholdBonus: 1 })).toBe(3);
    expect(calculateThreshold(STANDARD, { ...EMPTY, thresholdOverride: 9, thresholdBonus: -1 })).toBe(8);
  });

  it.each([[0, "none"], [1, "stricken"], [2, "stricken"], [3, "marked"], [5, "marked"], [6, "overwhelmed"]])(
    "uses permanent corruption %i to determine the stage", (permanent, stage) => {
      expect(calculateState(STANDARD, { ...EMPTY, temporary: 20, permanent })).toMatchObject({
        total: 20 + permanent, threshold: 5, stage,
      });
    });

  it("requires a check for every gain strictly above threshold, not just the first crossing", () => {
    const state = (temporary: number) => calculateState(STANDARD, { ...EMPTY, temporary });
    expect(getCheckTarget(state(4), state(5))).toBeNull();
    expect(getCheckTarget(state(5), state(6))).toBe(1);
    expect(getCheckTarget(state(6), state(9))).toBe(4);
    expect(getCheckTarget(state(9), state(8))).toBeNull();
    expect(getCheckTarget(state(9), state(9))).toBeNull();
    expect(getCheckTarget(state(9), state(45))).toBe(20);
    expect(getCheckTarget(state(9), calculateState(STANDARD, { ...EMPTY, temporary: 9, thresholdBonus: -1 })))
      .toBeNull();
  });
});

describe("corruption document service", () => {
  it("uses the Mystic approach ability even on a multiclass character", () => {
    const actor = makeCorruptionActor({
      itemTypes: { class: [{ system: { identifier: "mystic" } }, { system: { identifier: "bard" } }],
        subclass: [{ system: { classIdentifier: "mystic", spellcasting: { ability: "wis" } } }] },
      system: { attributes: { prof: 3, spellcasting: "cha" }, abilities: { cha: { mod: 5 }, wis: { mod: 2 } } },
    });
    expect(getCorruption(actor).threshold).toBe(10);
  });

  it("recognizes the Templar on the correct class, and NPC casting only with a valid casting ability", () => {
    const templar = makeCorruptionActor({ itemTypes: {
      class: [{ system: { identifier: "warrior" } }],
      subclass: [{ system: { identifier: "templar", classIdentifier: "warrior" } }],
    } });
    const npc = makeCorruptionActor({ type: "npc" });
    const caster = makeCorruptionActor({
      type: "npc", system: { attributes: { prof: 3, spellcasting: "wis" }, abilities: { wis: { mod: 4 } } },
    });
    expect(getCorruption(templar).threshold).toBe(7);
    expect(getCorruption(npc).threshold).toBe(5);
    expect(getCorruption(caster).threshold).toBe(14);
  });

  it("defaults missing or malformed flags without writing any data", () => {
    const actor = makeCorruptionActor({}, { temporary: -1, permanent: "3", thresholdBonus: NaN, thresholdOverride: 0 });
    expect(getCorruption(actor)).toMatchObject(EMPTY);
    expect(actor.getFlag).toHaveBeenCalledWith("ros-core", "corruption");
    expect(actor.update).not.toHaveBeenCalled();
  });

  it("writes only changed stored fields and returns notifications after a successful update", async () => {
    const actor = makeCorruptionActor({}, { temporary: 2 });
    await expect(setCorruption(actor, { temporary: 2, permanent: 6 })).resolves.toMatchObject({
      checkTarget: 3, becameOverwhelmed: true, state: { temporary: 2, permanent: 6, total: 8, threshold: 5 },
    });
    expect(actor.update).toHaveBeenCalledExactlyOnceWith({ "flags.ros-core.corruption.permanent": 6 });
    await expect(setCorruption(actor, { thresholdBonus: 2 })).resolves.toMatchObject({
      checkTarget: null, becameOverwhelmed: false, state: { stage: "marked", threshold: 7 },
    });
  });

  it("serializes repeated absolute saves of a single actor without duplicate updates or checks", async () => {
    const actor = makeCorruptionActor();
    const results = await Promise.all([
      setCorruption(actor, { temporary: 8 }),
      setCorruption(actor, { temporary: 8 }),
      setCorruption(actor, { temporary: 9 }),
    ]);
    expect(results.map(result => result.checkTarget)).toEqual([3, null, 4]);
    expect(actor.update).toHaveBeenCalledTimes(2);
  });

  it("does not write across linked/base actors and unrelated synthetic actors", async () => {
    const base = makeCorruptionActor();
    const syntheticA = makeCorruptionActor({ uuid: "Scene.a.Token.one.Actor.example" });
    const syntheticB = makeCorruptionActor({ uuid: "Scene.a.Token.two.Actor.example" });
    await setCorruption(syntheticA, { temporary: 1 });
    expect(getCorruption(base).total).toBe(0);
    expect(getCorruption(syntheticA).total).toBe(1);
    expect(getCorruption(syntheticB).total).toBe(0);
    expect(base.update).not.toHaveBeenCalled();
    expect(syntheticB.update).not.toHaveBeenCalled();
  });

  it("clears a threshold override and resumes the computed formula", async () => {
    const actor = makeCorruptionActor({}, { thresholdOverride: 8 });
    await expect(setCorruption(actor, { thresholdOverride: null })).resolves.toMatchObject({
      state: { threshold: 5, thresholdOverride: null },
    });
    expect(actor.update).toHaveBeenCalledExactlyOnceWith({ "flags.ros-core.corruption.thresholdOverride": null });
  });

  it("rejects unauthorized writes, fractions, negatives and overflowing totals before calling Foundry", async () => {
    const observer = makeCorruptionActor({ isOwner: false });
    await expect(setCorruption(observer, { permanent: 1 })).rejects.toThrow("unowned");
    expect(observer.update).not.toHaveBeenCalled();
    const actor = makeCorruptionActor();
    for (const patch of [{ temporary: -1 }, { permanent: 0.1 }, { thresholdOverride: 1 },
      { temporary: Number.MAX_SAFE_INTEGER, permanent: 1 }]) {
      await expect(setCorruption(actor, patch)).rejects.toThrow(RangeError);
    }
    expect(actor.update).not.toHaveBeenCalled();
  });

  it("does not swallow a rejected document update or block a later retry", async () => {
    const actor = makeCorruptionActor();
    actor.update.mockRejectedValueOnce(new Error("Update rejected"));
    await expect(setCorruption(actor, { temporary: 1 })).rejects.toThrow("Update rejected");
    expect(getCorruption(actor).total).toBe(0);
    await expect(setCorruption(actor, { temporary: 1 })).resolves.toMatchObject({ state: { total: 1 } });
  });
});
