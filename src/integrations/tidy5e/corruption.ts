import { showCorruptionEditor } from "../../features/corruption/application";
import { getCorruption, type CorruptionActor } from "../../features/corruption/service";
import styles from "./corruption.css?inline";

interface TidySheet {
  actor?: CorruptionActor;
  isEditable: boolean;
}

interface TidyContent {
  html: string;
  injectParams: { selector: string; position: InsertPosition };
  onRender(params: { app: TidySheet; element: HTMLElement }): void;
}

export interface TidyCorruptionApi {
  models: { HtmlContent: new (content: TidyContent) => TidyContent };
  registerCharacterContent(content: TidyContent): void;
  registerNpcContent(content: TidyContent): void;
}

const I18N = "ROSCORE.Corruption";
const TRACKER_CLASS = "ros-core-tidy-corruption";

export function installTidyCorruption(): void {
  if (!game.modules.get("tidy5e-sheet")?.active) return;

  Hooks.once("tidy5e-sheet.ready", api => {
    const style = document.createElement("style");
    style.textContent = styles;
    document.head.append(style);

    const content = new api.models.HtmlContent({
      html: '<button type="button" class="' + TRACKER_CLASS + '" hidden></button>',
      // Tidy 15 exposes the insertion API but does not publish an HP part identifier.
      injectParams: { selector: ".actor-vitals > .hp-row", position: "afterend" },
      onRender({ app, element }) {
        const tracker = element.querySelector<HTMLButtonElement>(`button.${TRACKER_CLASS}`);
        const actor = app.actor;
        if (!tracker || !actor || actor.limited || (actor.type !== "character" && actor.type !== "npc")) return;

        const { permanent, temporary, total, threshold, stage } = getCorruption(actor);
        const title = game.i18n.localize(I18N + ".Title");
        const details = game.i18n.format(I18N + ".Details", {
          permanent, temporary, total, threshold,
          stage: game.i18n.localize(I18N + ".Stage." + stage),
        });
        const overflow = total - threshold;

        const icon = tracker.ownerDocument.createElement("i");
        icon.classList.add("fa-solid", "fa-spiral", "ros-core-tidy-corruption-icon");
        icon.setAttribute("aria-hidden", "true");
        const value = tracker.ownerDocument.createElement("span");
        value.className = "ros-core-tidy-corruption-value";
        value.textContent = total + " / " + threshold;

        if (overflow > 0) {
          const badge = tracker.ownerDocument.createElement("span");
          badge.className = "ros-core-tidy-corruption-overflow";
          badge.textContent = "+" + overflow;
          value.append(badge);
        }

        tracker.replaceChildren(value, icon);
        tracker.style.setProperty("--ros-permanent", Math.min(1, permanent / threshold) * 100 + "%");
        tracker.style.setProperty("--ros-total", Math.min(1, total / threshold) * 100 + "%");
        tracker.dataset.threshold = overflow > 0 ? "over" : overflow === 0 ? "reached" : "below";
        tracker.dataset.tooltip = details;
        tracker.setAttribute("aria-label", title + ". " + details);
        tracker.onclick = () => { void showCorruptionEditor(actor, () => app.isEditable); };
        tracker.hidden = false;
      },
    });
    api.registerCharacterContent(content);
    api.registerNpcContent(content);
  });
}
