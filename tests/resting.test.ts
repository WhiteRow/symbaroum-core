// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { planRest, type RestSnapshot } from "../src/features/resting/calculations";
import { APPLY_REST, REST_CHAT, installDnd5eResting, type RestHooks } from "../src/integrations/dnd5e/resting";

type Hook = RestHooks["dnd5e.preRestCompleted"];
type Actor = Parameters<Hook>[0];
type Result = Parameters<Hook>[1];
type Config = Parameters<Hook>[2];
type Dialog = Parameters<typeof foundry.applications.api.DialogV2.input<NonNullable<Config["rosRest"]>["choices"]>>[0];

const temporary = "flags.ros-core.corruption.temporary";
const hp = "system.attributes.hp.value";
const die = "system.hd.spent";
const snapshot: RestSnapshot = {
  hp: 4, maxHP: 20, constitution: 2, proficiency: 2, temporary: 9, corruptionEnabled: true,
  pools: [{ id: "mystic", name: "Mystic", faces: 8, max: 3, spent: 1 }],
};

function actor(npc = false): Actor {
  return {
    uuid: "Actor.rest", isOwner: true, type: npc ? "npc" : "character",
    system: {
      attributes: {
        prof: 2, hp: { value: 4, max: 20, effectiveMax: 20 },
        hd: npc ? { max: 3, spent: 1, denomination: 6 } : {
          classes: new Set([{ id: "mystic", name: "Mystic", system: { hd: { max: 3, spent: 1, denomination: "d8" } } }]),
        },
      },
      abilities: { con: { mod: 2 } },
    },
    getFlag: vi.fn(() => ({ temporary: 9, permanent: 4 })),
    update: vi.fn(),
    clone: vi.fn(() => ({ beforeRest: true })),
  };
}

function setup(corruptionEnabled = true) {
  const callbacks = new Map<string, Function>();
  const hook = <K extends keyof RestHooks>(key: K) => callbacks.get(key) as RestHooks[K];
  const register = vi.fn();
  const input = vi.fn<(options: Dialog) => Promise<NonNullable<Config["rosRest"]>["choices"] | null>>();
  const mergeObject = vi.fn((a: object, b: object) => Object.assign(a, b));
  const roll = vi.fn(async (_formula: string) => ({ total: 5 }));
  const restTypes = {
    short: { duration: { normal: 60, gritty: 480, epic: 1 }, recoverPeriods: ["sr"] },
    long: { duration: { normal: 480, gritty: 10_080, epic: 60 }, recoverHitDice: true, recoverHitPoints: true,
      recoverPeriods: ["lr", "sr"], recoverSpellSlotTypes: new Set(["spell", "pact"]) },
  };
  const limitedUsePeriods = {};
  const error = vi.fn();
  vi.stubGlobal("Hooks", { on: (key: string, callback: Function) => callbacks.set(key, callback) });
  vi.stubGlobal("CONFIG", { DND5E: { restTypes, limitedUsePeriods }, Dice: {
    BasicRoll: class {
      constructor(private formula: string) {}
      evaluate() { return roll(this.formula); }
    },
  } });
  vi.stubGlobal("foundry", { utils: { mergeObject }, applications: { api: { DialogV2: { input } } } });
  vi.stubGlobal("game", { i18n: { localize: (key: string) => key,
    format: (key: string, values: object) => `${key} ${JSON.stringify(values)}` } });
  vi.stubGlobal("ui", { notifications: { error } });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(installDnd5eResting({ register }, corruptionEnabled)).toBe(true);
  return { hook, register, input, restTypes, limitedUsePeriods, roll, error, warn };
}

function result(data?: Partial<Result>): Result {
  return {
    deltas: { hitPoints: 0, hitDice: 0 }, rolls: [], updateData: {}, updateItems: [], ...data,
  };
}

function renderDialog(options: Dialog): HTMLDivElement {
  const element = document.createElement("div");
  element.innerHTML = options.content.innerHTML;
  options.render?.(new Event("render"), { element });
  return element;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Ruins of Symbaroum rest rules", () => {
  it("reduces temporary corruption by proficiency and uses the same pool for healing and cleansing", () => {
    const rolled = { total: 5 };
    const rest = planRest("short", snapshot, [
      { kind: "heal", poolId: "mystic", faces: 8, roll: rolled },
      { kind: "corruption", poolId: "mystic", faces: 8 },
    ]);
    expect(rest).toMatchObject({
      hp: 9, temporary: 5, spentDice: 2, recoveredDice: 0, pools: [{ spent: 3 }], rolls: [rolled],
    });
    expect(snapshot.pools[0]?.spent).toBe(1);
  });

  it("long rest uses the largest die plus Constitution even when that class has no dice left", () => {
    const fighter = { id: "fighter", name: "Fighter", faces: 10, max: 2, spent: 2 };
    const state = { ...snapshot, pools: [...snapshot.pools, fighter] };
    expect(planRest("long", state)).toMatchObject({
      hp: 16, temporary: 5, recoveredHP: 12, spentDice: 0, recoveredDice: 0, pools: [{ spent: 1 }, { spent: 2 }],
    });
    expect(planRest("long", { ...state, hp: 19, temporary: 1 })).toMatchObject({ hp: 20, temporary: 0 });
    expect(planRest("long", { ...state, pools: [] })).toMatchObject({ hp: 4, recoveredHP: 0 });
  });

  it("extended rest restores all HP and hit dice but disabling corruption keeps its counter unchanged", () => {
    expect(planRest("extended", snapshot)).toMatchObject({ hp: 20, recoveredDice: 1, temporary: 0 });
    expect(planRest("extended", { ...snapshot, corruptionEnabled: false })).toMatchObject({ hp: 20, temporary: 9 });
  });

  it("does not waste dice on already full HP or already cleared corruption, and rejects unavailable dice", () => {
    expect(planRest("short", { ...snapshot, hp: 20, temporary: 1 }, [
      { kind: "heal", poolId: "mystic", faces: 8, roll: { total: 3 } },
      { kind: "corruption", poolId: "mystic", faces: 8 },
    ]).spentDice).toBe(0);
    expect(() => planRest("short", snapshot, [
      { kind: "heal", poolId: "changed-class", faces: 8, roll: { total: 3 } },
    ])).toThrow(RangeError);
  });
});

describe("Foundry rest integration", () => {
  it("registers the three types with native recharge periods and does not change spell slot settings", () => {
    const { restTypes, limitedUsePeriods, register } = setup();
    expect(restTypes.short.duration).toEqual({ normal: 60, gritty: 60, epic: 60 });
    expect(restTypes.long).toMatchObject({ duration: { normal: 480 }, recoverHitDice: false, recoverHitPoints: false });
    expect(restTypes).toHaveProperty("extended.duration.normal", 1440);
    expect(restTypes).toHaveProperty("extended.recoverPeriods", ["er", "lr", "sr"]);
    expect(restTypes).toHaveProperty("extended.recoverSpellSlotTypes", new Set(["spell", "pact"]));
    expect(limitedUsePeriods).toHaveProperty("er");
    expect(register.mock.calls.map(call => call[1])).toEqual([APPLY_REST, REST_CHAT]);
  });

  it("cancels the rest after previewing a roll without spending anything or advancing the workflow", async () => {
    const { hook, input, roll } = setup();
    const document = actor();
    const config: Config = { type: "short", autoHD: true };
    hook("dnd5e.preShortRest")(document, config);
    input.mockImplementationOnce(async options => {
      const content = renderDialog(options);
      content.querySelector<HTMLButtonElement>("button")!.click();
      await vi.waitFor(() => expect(content.textContent).toContain('"total":5'));
      return null;
    });
    await expect(config.dialogClass!.configure(document, config)).rejects.toThrow("canceled");
    expect(roll).toHaveBeenCalledWith("1d8 + (2)");
    expect(document.update).not.toHaveBeenCalled();
    expect(config.rosRest).toEqual({ choices: [] });
    expect(config.autoHD).toBe(false);
  });

  it("commits both selected choices via one native result and preserves existing item updates", async () => {
    const { hook, input, register } = setup();
    const document = actor();
    const config: Config = { type: "long" };
    hook("dnd5e.preLongRest")(document, config);
    input.mockImplementationOnce(async options => {
      const content = renderDialog(options);
      const [heal, cleanse] = content.querySelectorAll("button");
      heal!.click();
      await vi.waitFor(() => expect(content.textContent).toContain('"total":5'));
      cleanse!.click();
      return options.ok.callback(new Event("submit"), globalThis.document.createElement("button"));
    });
    Object.assign(config, await config.dialogClass!.configure(document, config));
    expect(config.recoverShortRestResources).toBe(true);
    expect(config.recoverLongRestResources).toBe(true);
    const native = vi.fn(async (options: Config, start: Partial<Result>) => {
      const data = result({ ...start, updateItems: [{ _id: "mystic", "system.uses.spent": 0 }] });
      hook("dnd5e.preRestCompleted")(document, data, options);
      hook("dnd5e.preRestCompleted")(document, data, options);
      return data;
    });
    const applied: Result = await register.mock.calls[0]![2].call(document, native, config, {});
    expect(applied).toMatchObject({
      clone: { beforeRest: true }, updateData: { [hp]: 19, [temporary]: 3 },
      updateItems: [{ _id: "mystic", [die]: 3, "system.uses.spent": 0 }],
      deltas: { hitPoints: 15, hitDice: -2 }, dhd: -2, rolls: [{ total: 5 }],
    });
    expect(applied.rosRestSummary).toContain('"removedCorruption":6');
    expect(document.update).not.toHaveBeenCalled();
  });

  it("handles NPC dice during extended rest without a corruption write when the feature is disabled", () => {
    const { hook } = setup(false);
    const document = actor(true);
    const config: Config = { type: "extended", dialog: false };
    hook("dnd5e.preExtendedRest")(document, config);
    const data = result();
    hook("dnd5e.preRestCompleted")(document, data, config);
    expect(data.updateData).toEqual({ [hp]: 20, "system.attributes.hd.spent": 0 });
    expect(data.deltas).toEqual({ hitPoints: 16, hitDice: 1 });
    expect(data.updateItems).toEqual([]);
  });

  it("vetoes stale choices without a partial rest and leaves other native calls alone", () => {
    const { hook, error } = setup();
    const document = actor();
    const config: Config = { type: "short", rosRest: { choices: [{ kind: "corruption", poolId: "missing", faces: 8 }] } };
    const data = result({ updateData: { "system.resources.a.value": 1 } });
    expect(hook("dnd5e.preRestCompleted")(document, data, config)).toBe(false);
    expect(data.updateData).toEqual({ "system.resources.a.value": 1 });
    expect(error).toHaveBeenCalledOnce();
    expect(hook("dnd5e.preRestCompleted")(document, data, { type: "short" })).toBeUndefined();
  });

  it("adds a localized, escaped summary to the native result message", async () => {
    const { register } = setup();
    const message = { content: "<p>Existing native result</p>", update: vi.fn().mockResolvedValue(null) };
    const native = vi.fn().mockResolvedValue(message);
    await register.mock.calls[1]![2].call(actor(), native, { type: "extended" }, result({ rosRestSummary: "<summary>" }));
    expect(message.update).toHaveBeenCalledExactlyOnceWith({
      content: "<p>Existing native result</p><p>&lt;summary&gt;</p>",
    });
  });
});
