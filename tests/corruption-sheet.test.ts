// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../lang/en.json";
import ru from "../lang/ru.json";
import { showCorruptionEditor } from "../src/features/corruption/application";
import { getCorruption } from "../src/features/corruption/service";
import { installDnd5eCorruption } from "../src/integrations/dnd5e/corruption";
import { makeCorruptionActor } from "./helpers/corruption-actor";

type Render = (app: unknown, element: HTMLElement) => void;
type DialogOptions = Parameters<typeof foundry.applications.api.DialogV2.input>[0];

function setup(language: typeof en = en) {
  const renders = new Map<string, Render>();
  const localize = (key: string) => key.split(".").reduce<unknown>((object, part) =>
    (object as Record<string, unknown> | undefined)?.[part], language) as string ?? key;
  const format = (key: string, values: Record<string, string | number>) =>
    localize(key).replace(/\{(\w+)\}/g, (original, name: string) => String(values[name] ?? original));
  const input = vi.fn<(options: DialogOptions) => Promise<FormData | null>>().mockResolvedValue(null);
  const warn = vi.fn();
  const error = vi.fn();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("game", { i18n: { localize, format } });
  vi.stubGlobal("Hooks", { on: (hook: string, render: Render) => renders.set(hook, render) });
  vi.stubGlobal("foundry", { applications: { api: { DialogV2: { input } } } });
  vi.stubGlobal("ui", { notifications: { warn, error } });
  installDnd5eCorruption();
  return { renders, input, warn, error };
}

function header(): HTMLElement {
  const root = document.createElement("section");
  root.innerHTML = `<header class="sheet-header" data-application-part="header">
    <div><input class="document-name"></div></header>`;
  return root;
}

function submit(options: DialogOptions, values: Record<string, string>): Promise<FormData> {
  const form = document.createElement("form");
  form.append(options.content);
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
  it.each([["CharacterActorSheet", "character"], ["NPCActorSheet", "npc"]] as const)(
    "shows localized status on %s and refreshes it without duplicates on a partial render", async (sheet, type) => {
      const { renders } = setup(ru);
      const element = header();
      const actor = makeCorruptionActor({ type });
      const render = renders.get(`render${sheet}`)!;
      render({ actor, element, isEditable: true }, element);
      expect(element.querySelector("button")?.textContent).toBe("Скверна: 0 / 5");
      await actor.update({ "flags.ros-core.corruption.temporary": 4 });
      render({ actor, element, isEditable: true }, document.createElement("div"));
      expect(element.querySelectorAll("button")).toHaveLength(1);
      expect(element.querySelector("button")?.textContent).toBe("Скверна: 4 / 5");
    },
  );

  it("removes existing status if a sheet becomes limited on a partial render", () => {
    const { renders } = setup();
    const root = header();
    const render = renders.get("renderCharacterActorSheet")!;
    render({ actor: makeCorruptionActor(), isEditable: true }, root);
    expect(root.querySelector("button")).not.toBeNull();
    render({ actor: makeCorruptionActor({ limited: true }), element: root, isEditable: false },
      document.createElement("div"));
    expect(root.querySelector("button")).toBeNull();
  });

  it("opens a read-only localized dialog for an observer", async () => {
    const { input, renders } = setup();
    const actor = makeCorruptionActor({ isOwner: false }, { permanent: 1 });
    const root = header();
    renders.get("renderCharacterActorSheet")!({ actor, isEditable: false }, root);
    root.querySelector("button")!.click();
    expect(input.mock.calls[0]?.[0].content.textContent).toContain("Blight-stricken");
    expect(input.mock.calls[0]?.[0].content.querySelector("input")).toBeNull();
    expect(actor.update).not.toHaveBeenCalled();
  });

  it.each([true, false])("in Play mode uses document editability (%s), not the dnd5e Edit mode toggle", isEditable => {
    const { input, renders } = setup();
    const actor = makeCorruptionActor();
    const root = header();
    renders.get("renderCharacterActorSheet")!({ actor, isEditable, isEditMode: false }, root);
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

  it("only sends edited fields, even if an unrelated value changes while the editor is open", async () => {
    const { input, warn } = setup();
    const actor = makeCorruptionActor();
    input.mockImplementationOnce(async options => {
      await actor.update({ "flags.ros-core.corruption.permanent": 2 });
      return submit(options, { temporary: "7" });
    });
    await showCorruptionEditor(actor);
    expect(actor.update).toHaveBeenLastCalledWith({ "flags.ros-core.corruption.temporary": 7 });
    expect(getCorruption(actor)).toMatchObject({ temporary: 7, permanent: 2 });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("4 or lower"));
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
