// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../lang/en.json";
import ru from "../lang/ru.json";
import manifest from "../module.json";
import type { CurrencyWrapper } from "../src/integrations/dnd5e/currency";

type Render = (app: unknown, element: HTMLElement) => void;

async function setup({ enabled = true, corruption = false, resting = false, debug = false, legacy = false, version = "6.1.2",
  language = en, wrapperAvailable = true, wrapperError }: {
  enabled?: boolean; corruption?: boolean; resting?: boolean; debug?: boolean; legacy?: boolean; version?: string;
  language?: typeof en; wrapperAvailable?: boolean; wrapperError?: Error;
} = {}) {
  vi.resetModules();
  const lifecycle = new Map<string, () => void>();
  const renders = new Map<string, Render>();
  const currencies = {
    gp: { label: "Gold", abbreviation: "gp", conversion: 1, icon: "gold.webp" },
    sp: { label: "Silver", abbreviation: "sp", conversion: 10 },
    cp: { label: "Copper", abbreviation: "cp", conversion: 100 },
    pp: { label: "Platinum", abbreviation: "pp", conversion: 0.1 },
    ep: { label: "Electrum", abbreviation: "ep", conversion: 2 },
  };
  const modules = new Map([
    ["ros-core", { active: true, version: "0.1.0" }],
    ["lib-wrapper", { active: true, version: "1.13.5.1" }],
    ["ros5e", { active: legacy }],
  ]);
  const register = vi.fn();
  const registerWrapper = vi.fn<CurrencyWrapper["register"]>().mockReturnValue(0);
  if (wrapperError) registerWrapper.mockImplementation(() => { throw wrapperError; });
  const settings: Record<string, boolean> = {
    "currency.enabled": enabled, "corruption.enabled": corruption, "resting.enabled": resting, debug,
  };
  const get = vi.fn((_namespace: string, key: string) => settings[key]);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const log = vi.spyOn(console, "debug").mockImplementation(() => {});
  const localize = (key: string) =>
    key.split(".").reduce<unknown>((object, part) => (object as Record<string, unknown> | undefined)?.[part], language)
    ?? key;
  vi.stubGlobal("game", { release: { generation: 14 }, version: "14.371", system: { id: "dnd5e", version },
    modules, settings: { register, get }, i18n: { localize } });
  const activityConsumptionTypes = {};
  const restTypes = {
    short: { duration: { normal: 60 } },
    long: { duration: { normal: 480 }, recoverHitDice: true, recoverHitPoints: true, recoverPeriods: ["lr", "sr"] },
  };
  const limitedUsePeriods = {};
  const languages = { standard: { children: { common: "Common" } } };
  const itemProperties = { mgc: { label: "Magical" } };
  const validProperties = { equipment: new Set(["mgc"]) };
  vi.stubGlobal("CONFIG", { DND5E: {
    currencies, activityConsumptionTypes, restTypes, limitedUsePeriods, languages, itemProperties, validProperties,
  },
    Dice: { BasicRoll: class {} } });
  vi.stubGlobal("Hooks", { once: vi.fn((name, hook) => lifecycle.set(name, hook)),
    on: vi.fn((name, hook) => renders.set(name, hook)) });
  vi.stubGlobal("libWrapper", wrapperAvailable ? { register: registerWrapper } : undefined);

  await import("../src/main");
  expect([...lifecycle.keys()]).toEqual(["init", "setup", "ready"]);
  expect(get).not.toHaveBeenCalled();
  lifecycle.get("init")?.();
  expect(get).not.toHaveBeenCalled();
  expect(registerWrapper).not.toHaveBeenCalled();
  lifecycle.get("setup")?.();
  lifecycle.get("ready")?.();
  return { currencies, activityConsumptionTypes, restTypes, limitedUsePeriods, languages, itemProperties, validProperties,
    renders, register, registerWrapper, warn, log };
}

function form(html: string): HTMLFormElement {
  const element = document.createElement("form");
  element.innerHTML = html;
  return element;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Foundry lifecycle", () => {
  it("registers the languages and armor properties used by the compendium", async () => {
    const { languages, itemProperties, validProperties } = await setup({ language: ru });
    expect(languages.standard.children).toMatchObject({ common: "Common", ambrian: "Амбрийский", barbarian: "Варварский" });
    expect(itemProperties).toHaveProperty("cmb.label", "Громоздкий");
    expect([...validProperties.equipment]).toEqual(["mgc", "con", "cmb", "noi", "wei"]);
  });

  it("uses the same manifest ID to register settings, and enables debug per client", async () => {
    const { register, log } = await setup({ debug: true });
    expect(register).toHaveBeenCalledWith(manifest.id, "currency.enabled",
      expect.objectContaining({ scope: "world", default: true, requiresReload: true }));
    expect(register).toHaveBeenCalledWith(manifest.id, "debug",
      expect.objectContaining({ scope: "client", default: false }));
    expect(register).toHaveBeenCalledWith(manifest.id, "migrationVersion",
      expect.objectContaining({ scope: "world", config: false, default: 0 }));
    expect(log).toHaveBeenCalledWith("[ros-core] ready", expect.objectContaining({ currencyActive: true }));
  });

  it("can register the corruption UI independently of the currency feature", async () => {
    const { register, registerWrapper, renders, log, activityConsumptionTypes } = await setup({
      enabled: false, corruption: true, debug: true,
    });
    expect(register).toHaveBeenCalledWith(manifest.id, "corruption.enabled",
      expect.objectContaining({ scope: "world", default: true, requiresReload: true }));
    expect(registerWrapper).toHaveBeenCalledWith(
      manifest.id, "dnd5e.documents.Item5e.prototype.prepareEmbeddedDocuments", expect.any(Function), "WRAPPER");
    expect(registerWrapper).toHaveBeenCalledWith(
      manifest.id, "dnd5e.documents.Actor5e.prototype.prepareData", expect.any(Function), "WRAPPER");
    expect(activityConsumptionTypes).toHaveProperty("rosCorruption");
    expect([...renders.keys()].filter(name => name.startsWith("render")))
      .toEqual(["renderNPCActorSheet"]);
    expect(log).toHaveBeenCalledWith("[ros-core] ready",
      expect.objectContaining({ currencyActive: false, corruptionActive: true, corruptionActivitiesActive: true }));
  });

  it("can enable RoS rests independently; disabling the setting leaves native rest configuration untouched", async () => {
    const disabled = await setup({ enabled: false });
    expect(disabled.restTypes.long.recoverHitDice).toBe(true);
    expect(disabled.restTypes).not.toHaveProperty("extended");
    const active = await setup({ enabled: false, resting: true, debug: true });
    expect(active.register).toHaveBeenCalledWith(manifest.id, "resting.enabled",
      expect.objectContaining({ scope: "world", default: true, requiresReload: true }));
    expect(active.restTypes.long.recoverHitDice).toBe(false);
    expect(active.restTypes).toHaveProperty("extended.recoverPeriods", ["er", "lr", "sr"]);
    expect(active.limitedUsePeriods).toHaveProperty("er");
    expect(active.log).toHaveBeenCalledWith("[ros-core] ready",
      expect.objectContaining({ restingActive: true, corruptionActive: false }));
  });

  it.each([[en, "Thaler", "th"], [ru, "Талер", "тал."]] as const)(
    "localizes configuration and preserves native denomination keys and icons", async (language, label, abbreviation) => {
      const { currencies, log } = await setup({ language });
      expect(Object.keys(currencies)).toEqual(["gp", "sp", "cp", "pp", "ep"]);
      expect(currencies.gp).toEqual({ label, abbreviation, conversion: 1, icon: "gold.webp" });
      expect(currencies.sp).toEqual({
        label: language.ROSCORE.Currency.sp.Label, abbreviation: language.ROSCORE.Currency.sp.Abbreviation,
        conversion: 10,
      });
      expect(currencies.cp).toEqual({
        label: language.ROSCORE.Currency.cp.Label, abbreviation: language.ROSCORE.Currency.cp.Abbreviation,
        conversion: 100,
      });
      expect(currencies.pp.label).toBe("Platinum");
      expect(currencies.ep.label).toBe("Electrum");
      expect(log).not.toHaveBeenCalled();
    });

  it.each([
    [{ enabled: false }, false], [{ legacy: true }, true], [{ version: "6.0.6" }, true], [{ version: "6.2.0" }, true],
    [{ wrapperAvailable: false }, true],
  ] as const)("does not overrule native behavior with %j", async (options, warning) => {
    const { currencies, registerWrapper, renders, warn } = await setup(options);
    expect(currencies.gp.label).toBe("Gold");
    expect(registerWrapper).not.toHaveBeenCalled();
    expect(renders.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(warning ? 1 : 0);
  });

  it("leaves native labels and sheets alone if libWrapper cannot wrap the conversion", async () => {
    const wrapperError = new Error("Missing target");
    const { currencies, renders, warn } = await setup({ wrapperError });
    expect(currencies.gp.label).toBe("Gold");
    expect(renders.size).toBe(0);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `[ros-core] ${en.ROSCORE.Compatibility.CurrencySetupFailed}`, wrapperError);
  });
});

describe("dnd5e integration", () => {
  it.each(["CharacterActorSheet", "NPCActorSheet", "ItemSheet5e"])(
    "keeps non-zero legacy coins editable and excludes zero fields from %s form submissions", async sheet => {
      const { renders } = await setup();
      const root = form(`
        <label><input name="system.currency.pp" value="0"></label>
        <label><input name="system.currency.ep" value="3"></label>
        <label><input name="system.currency.gp" value="2"></label>`);
      renders.get(`render${sheet}`)?.({}, root);
      expect(Object.fromEntries(new FormData(root))).toEqual({ "system.currency.ep": "3", "system.currency.gp": "2" });
    });

  it.each(["gp", "ep", "pp"])("limits item prices without changing the saved %s denomination", async selected => {
    const { renders } = await setup();
    const stockDenominations = ["pp", "gp", "ep", "sp", "cp"];
    const root = form(`<select name="system.price.denomination">${
      stockDenominations.map(key =>
        `<option value="${key}"${key === selected ? " selected" : ""}>${key}</option>`).join("")
    }</select>`);
    renders.get("renderItemSheet5e")?.({}, root);
    const select = root.querySelector("select")!;
    expect(select.value).toBe(selected);
    expect(Array.from(select.options, option => option.value)).toEqual(
      stockDenominations.filter(key => key === selected || (key !== "pp" && key !== "ep")));
  });

  it("leaves a non-zero denomination available in the transfer dialog", async () => {
    const { renders } = await setup();
    const root = form(`<label><input name="amount.pp"></label><label><input name="amount.ep"></label>`);
    renders.get("renderCurrencyManager")?.({ document: { system: { currency: { pp: 2, ep: 0 } } } }, root);
    expect(Object.fromEntries(new FormData(root))).toEqual({ "amount.pp": "" });
  });

  it("wraps native conversion and only exchanges the three RoS coins", async () => {
    const { registerWrapper } = await setup();
    expect(registerWrapper).toHaveBeenCalledExactlyOnceWith(
      manifest.id, "dnd5e.applications.CurrencyManager.convertCurrency", expect.any(Function), "MIXED");
    const wrapper = registerWrapper.mock.calls[0]![2];
    const original = vi.fn().mockResolvedValue({});
    const update = vi.fn();
    await wrapper(original, { system: { currency: { pp: 2, ep: 1, cp: 999 } }, update });
    expect(original).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledExactlyOnceWith({
      "system.currency.gp": 9, "system.currency.sp": 9, "system.currency.cp": 9,
    });
    const noWallet = { system: {}, update };
    await wrapper(original, noWallet);
    expect(original).toHaveBeenCalledExactlyOnceWith(noWallet);
  });
});
