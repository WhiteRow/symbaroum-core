import { showCorruptionEditor } from "../../features/corruption/application";
import { getCorruption, type CorruptionActor } from "../../features/corruption/service";

type ActorSheet = { actor?: CorruptionActor; element?: HTMLElement; isEditable: boolean };
const HEADER_PART = '[data-application-part="header"]';
const BUTTON_CLASS = "ros-core-corruption";

export function installDnd5eCorruption(): void {
  for (const sheet of ["CharacterActorSheet", "NPCActorSheet"] as const) {
    Hooks.on(`render${sheet}`, (app, root) => {
      const sheet = app as ActorSheet;
      const { actor, element } = sheet;
      // dnd5e can re-render only one tab. Re-use the mounted header in that case.
      const part = root.matches(HEADER_PART) ? root
        : root.querySelector(HEADER_PART) ?? element?.querySelector(HEADER_PART);
      const header = part?.matches("header.sheet-header") ? part : part?.querySelector("header.sheet-header");
      const anchor = header?.querySelector(".document-name")?.parentElement;
      if (!anchor) return;

      let button = anchor.querySelector<HTMLButtonElement>(`button.${BUTTON_CLASS}`);
      if (!actor || actor.limited || (actor.type !== "character" && actor.type !== "npc")) {
        button?.remove();
        return;
      }

      const { total, threshold } = getCorruption(actor);
      if (!button) {
        button = root.ownerDocument.createElement("button");
        button.type = "button";
        button.classList.add("unbutton", BUTTON_CLASS);
        anchor.append(button);
      }
      button.textContent = game.i18n.format("ROSCORE.Corruption.Sheet", { total, threshold });
      button.onclick = () => { void showCorruptionEditor(actor, () => sheet.isEditable); };
    });
  }
}
