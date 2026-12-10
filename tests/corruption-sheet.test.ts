// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../lang/en.json";
import ru from "../lang/ru.json";
import { showCorruptionEditor } from "../src/features/corruption/application";
import { getCorruption } from "../src/features/corruption/service";
import { installDnd5eCorruption } from "../src/integrations/dnd5e/corruption";
import { installTidyCorruption, type TidyCorruptionApi } from "../src/integrations/tidy5e/corruption";
import { makeCorruptionActor } from "./helpers/corruption-actor";
import { mockCorruptionCheck } from "./helpers/corruption-check";

type Render = (app: unknown, element: HTMLElement) => void;
type DialogOptions = Parameters<typeof foundry.applications.api.DialogV2.input>[0];

function setup(language: typeof en = en, tidyActive = false) {
  const renders = new Map<string, Render>();
  const localize = (key: string) => key.split(".").reduce<unknown>((object, part) =>
    (object as Record<string, unknown> | undefined)?.[part], language) as string ?? key;
  const format = (key: string, values: Record<string, string | number>) =>
    localize(key).replace(/\{(\w+)\}/g, (original, name: string) => String(values[name] ?? original));
  const input = vi.fn<(options: DialogOptions) => Promise<FormData | null>>().mockResolvedValue(null);
  const warn = vi.fn();
  const error = vi.fn();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const once = vi.fn<(hook: "tidy5e-sheet.ready", callback: (api: TidyCorruptionApi) => void) => void>();
  const check = mockCorruptionCheck();
  vi.stubGlobal("game", { i18n: { localize, format }, settings: { get: () => "public" },
    modules: new Map([["tidy5e-sheet", { active: tidyActive }]]) });
  vi.stubGlobal("Hooks", { once, on: (hook: string, render: Render) => renders.set(hook, render) });
  vi.stubGlobal("foundry", { ...check, applications: { api: { DialogV2: { input } } } });
  vi.stubGlobal("ui", { notifications: { warn, error } });
  installDnd5eCorruption();
  return { renders, once, input, warn, error, check };
}

function header(): HTMLElement {
  const root = document.createElement("section");
  root.innerHTML = `<header class="sheet-header" data-application-part="header">
    <div><input class="document-name"></div></header>`;
  return root;
}

function submit(options: DialogOptions, values: Record<string, string>): Promise<FormData> {
  const form = document.createElement("form");
  form.innerHTML = options.content.innerHTML;
  for (const [name, value] of Object.entries(values)) {
    const field = form.elements.namedItem(name) as HTMLInputElement;
    field.value = value;
  }
  return Promise.resolve(new FormData(form));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("corruption sheet UI", () => {
  it("keeps the standard player character sheet without a tracker", () => {
    const { renders } = setup();
    expect(renders.has("renderCharacterActorSheet")).toBe(false);
  });

  it("shows localized status on NPC sheets and refreshes it without duplicates on a partial render", async () => {
    const { renders } = setup(ru);
    const element = header();
    const actor = makeCorruptionActor({ type: "npc" });
    const render = renders.get("renderNPCActorSheet")!;
    render({ actor, element, isEditable: true }, element);
    expect(element.querySelector("button")?.textContent).toBe("Скверна: 0 / 5");
    await actor.update({ "flags.ros-core.corruption.temporary": 4 });
    render({ actor, element, isEditable: true }, document.createElement("div"));
    expect(element.querySelectorAll("button")).toHaveLength(1);
    expect(element.querySelector("button")?.textContent).toBe("Скверна: 4 / 5");
  });

  it("removes existing status if a sheet becomes limited on a partial render", () => {
    const { renders } = setup();
    const root = header();
    const render = renders.get("renderNPCActorSheet")!;
    render({ actor: makeCorruptionActor({ type: "npc" }), isEditable: true }, root);
    expect(root.querySelector("button")).not.toBeNull();
    render({ actor: makeCorruptionActor({ type: "npc", limited: true }), element: root, isEditable: false },
      document.createElement("div"));
    expect(root.querySelector("button")).toBeNull();
  });

  it("opens a read-only localized dialog for an observer", async () => {
    const { input, renders } = setup();
    const actor = makeCorruptionActor({ type: "npc", isOwner: false }, { permanent: 1 });
    const root = header();
    renders.get("renderNPCActorSheet")!({ actor, isEditable: false }, root);
    root.querySelector("button")!.click();
    expect(input.mock.calls[0]?.[0].content.textContent).toContain("Blight-stricken");
    expect(input.mock.calls[0]?.[0].content.querySelector("input")).toBeNull();
    expect(actor.update).not.toHaveBeenCalled();
  });

  it.each([true, false])("in Play mode uses document editability (%s), not the dnd5e Edit mode toggle", isEditable => {
    const { input, renders } = setup();
    const actor = makeCorruptionActor({ type: "npc" });
    const root = header();
    renders.get("renderNPCActorSheet")!({ actor, isEditable, isEditMode: false }, root);
    root.querySelector("button")!.click();
    const dialog = input.mock.calls[0]?.[0];
    expect(dialog?.ok.label).toBe(isEditable ? "Save" : "Close");
    expect(Boolean(dialog?.content.querySelector("input"))).toBe(isEditable);
  });

  it("does not save if the owning sheet becomes read-only while the editor is open", async () => {
    const { input } = setup();
    const actor = makeCorruptionActor();
    let isEditable = true;
    input.mockImplementationOnce(options => {
      isEditable = false;
      return submit(options, { temporary: "7" });
    });
    await showCorruptionEditor(actor, () => isEditable);
    expect(actor.update).not.toHaveBeenCalled();
  });

  it("preserves the form's current values after Foundry serializes the dialog contents", async () => {
    const { input, error } = setup();
    const actor = makeCorruptionActor({}, { temporary: 0, permanent: 1, thresholdBonus: 0 });
    input.mockImplementationOnce(async options => {
      const values = await submit(options, {});
      expect(values.get("temporary")).toBe("0");
      expect(values.get("permanent")).toBe("1");
      expect(values.get("thresholdBonus")).toBe("0");
      return values;
    });
    await showCorruptionEditor(actor);
    expect(actor.update).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("only sends edited fields, even if an unrelated value changes while the editor is open", async () => {
    const { input, warn, check } = setup();
    const actor = makeCorruptionActor();
    input.mockImplementationOnce(async options => {
      await actor.update({ "flags.ros-core.corruption.permanent": 2 });
      return submit(options, { temporary: "7" });
    });
    await showCorruptionEditor(actor);
    expect(actor.update).toHaveBeenLastCalledWith({ "flags.ros-core.corruption.temporary": 7 });
    expect(getCorruption(actor)).toMatchObject({ temporary: 7, permanent: 2 });
    expect(check.postRoll).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      flavor: expect.stringContaining("4 or lower"),
    }), { messageMode: "public" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not write or alert when canceled, and blocks simultaneous editors for the same actor", async () => {
    const { input, warn } = setup();
    const actor = makeCorruptionActor();
    await Promise.all([showCorruptionEditor(actor), showCorruptionEditor(actor)]);
    expect(input).toHaveBeenCalledTimes(1);
    expect(actor.update).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not show a rule notification for a failed document update", async () => {
    const { input, warn, error } = setup();
    const actor = makeCorruptionActor();
    input.mockImplementationOnce(options => submit(options, { permanent: "8" }));
    actor.update.mockRejectedValueOnce(new Error("Update denied"));
    await showCorruptionEditor(actor);
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith(en.ROSCORE.Corruption.SaveFailed);
  });
});

describe("Tidy 5e corruption meter", () => {
  it("only registers when Tidy is active", () => {
    const { once } = setup();
    installTidyCorruption();
    expect(once).not.toHaveBeenCalled();
  });

  it.each(["character", "npc"] as const)("shows the mounted Tidy %s meter and opens the editor", async type => {
    const { once, input } = setup(ru, true);
    installTidyCorruption();
    const [hook, onReady] = once.mock.calls[0]!;
    expect(hook).toBe("tidy5e-sheet.ready");
    const registerCharacterContent = vi.fn<TidyCorruptionApi["registerCharacterContent"]>();
    const registerNpcContent = vi.fn<TidyCorruptionApi["registerNpcContent"]>();
    type Content = Parameters<typeof registerCharacterContent>[0];
    class HtmlContent implements Content {
      constructor(content: Content) {
        this.html = content.html;
        this.injectParams = content.injectParams;
        this.onRender = content.onRender;
      }
      html: Content["html"];
      injectParams: Content["injectParams"];
      onRender: Content["onRender"];
    }
    const previousStyles = new Set(document.head.querySelectorAll("style"));
    onReady({ registerCharacterContent, registerNpcContent, models: { HtmlContent } });
    try {
      expect(registerCharacterContent).toHaveBeenCalledTimes(1);
      expect(registerNpcContent).toHaveBeenCalledTimes(1);
      const register = type === "npc" ? registerNpcContent : registerCharacterContent;
      const content = register.mock.calls[0]![0];
      const element = document.createElement("section");
      element.innerHTML = '<div class="actor-vitals"><div class="hp-row"></div><div class="actor-vitals-row"></div></div>';
      const actor = makeCorruptionActor({ type }, { temporary: 2, permanent: 1 });
      const app = { actor, isEditable: true };
      const render = () => {
        element.querySelector("button")?.remove();
        element.querySelector(content.injectParams.selector)!.insertAdjacentHTML(content.injectParams.position, content.html);
        const tracker = element.querySelector("button")!;
        // Tidy 15.1.2 inserts the element but passes an empty nodes array.
        const renderParams = { app, element, nodes: [] };
        content.onRender(renderParams);
        return tracker;
      };

      let tracker = render();
      expect(tracker.hidden).toBe(false);
      expect(tracker.previousElementSibling?.className).toBe("hp-row");
      expect(tracker.textContent).toBe("3 / 5");
      expect(tracker.lastElementChild?.matches(".fa-spiral[aria-hidden=true]")).toBe(true);
      expect(tracker.getAttribute("aria-label")).toContain("Скверна");
      expect(tracker.style.getPropertyValue("--ros-permanent")).toBe("20%");
      expect(tracker.style.getPropertyValue("--ros-total")).toBe("60%");
      expect(tracker.dataset.tooltip).toContain("постоянная: 1");
      tracker.click();
      expect(input.mock.calls[0]?.[0].content.querySelector<HTMLInputElement>('[name="permanent"]')?.value).toBe("1");

      await actor.update({ "flags.ros-core.corruption.temporary": 4 });
      tracker = render();
      expect(tracker.dataset.threshold).toBe("reached");
      expect(tracker.textContent).toBe("5 / 5");

      await actor.update({ "flags.ros-core.corruption.temporary": 6 });
      tracker = render();
      expect(tracker.dataset.threshold).toBe("over");
      expect(tracker.textContent).toBe("7 / 5+2");
      expect(tracker.style.getPropertyValue("--ros-total")).toBe("100%");
      expect(element.querySelectorAll("button")).toHaveLength(1);

      app.actor = makeCorruptionActor({ type, limited: true });
      expect(render().hidden).toBe(true);
    } finally {
      for (const style of document.head.querySelectorAll("style")) {
        if (!previousStyles.has(style)) style.remove();
      }
    }
  });
});
