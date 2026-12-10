import { logger } from "../../core/logger";
import type { CorruptionRecord } from "./calculations";
import { getCorruption, setCorruption, type CorruptionActor, type CorruptionUpdate } from "./service";

const I18N = "ROSCORE.Corruption";
const MODULE_FORM_ID = "ros-core-corruption";
const openEditors = new WeakSet<CorruptionActor>();
const fields = ["temporary", "permanent", "thresholdBonus", "thresholdOverride"] as const;

export function notifyCorruptionChange(result: CorruptionUpdate): void {
  if (result.checkTarget !== null) {
    ui.notifications?.warn(game.i18n.format(`${I18N}.Check`, { target: result.checkTarget }));
  }
  if (result.becameOverwhelmed) ui.notifications?.warn(game.i18n.localize(`${I18N}.Overwhelmed`));
}

export async function showCorruptionEditor(actor: CorruptionActor, sheetAllowsEdits = () => true): Promise<void> {
  if (actor.limited || openEditors.has(actor)) return;
  openEditors.add(actor);
  try {
    const canEdit = () => actor.isOwner && !actor.limited && sheetAllowsEdits();
    const editable = canEdit();
    const state = getCorruption(actor);
    const content = document.createElement("div");
    const summary = document.createElement("p");
    summary.textContent = game.i18n.format(`${I18N}.Details`, {
      temporary: state.temporary,
      permanent: state.permanent,
      total: state.total,
      threshold: state.threshold,
      stage: game.i18n.localize(`${I18N}.Stage.${state.stage}`),
    });
    content.append(summary);

    if (editable) {
      for (const name of fields) {
        const group = document.createElement("div");
        group.className = "form-group";
        const label = document.createElement("label");
        label.textContent = game.i18n.localize(`${I18N}.Fields.${name}`);
        const input = document.createElement("input");
        input.type = "number";
        input.id = `${MODULE_FORM_ID}-${name}`;
        input.name = name;
        input.step = "1";
        input.value = state[name]?.toString() ?? "";
        input.required = name !== "thresholdOverride";
        if (name !== "thresholdBonus") input.min = name === "thresholdOverride" ? "2" : "0";
        if (name === "thresholdOverride") input.placeholder = game.i18n.localize(`${I18N}.Automatic`);
        label.htmlFor = input.id;
        group.append(label, input);
        content.append(group);
      }
    }

    const values = await foundry.applications.api.DialogV2.input({
      window: { title: game.i18n.localize(`${I18N}.Title`) },
      content,
      modal: true,
      rejectClose: false,
      ok: {
        label: game.i18n.localize(`${I18N}.${editable ? "Save" : "Close"}`),
        callback: (_event, button) => button.form ? new FormData(button.form) : null,
      },
    });
    if (!values || !editable || !canEdit()) return;

    // Apply only fields changed in this dialog; leave unrelated concurrent edits alone.
    const patch: Partial<CorruptionRecord> = {};
    for (const field of fields) {
      const raw = values.get(field);
      if (typeof raw !== "string") throw new RangeError(`Missing ${field}`);
      const number = raw.trim() ? Number(raw) : null;
      if (number === null && field !== "thresholdOverride") throw new RangeError(`Missing ${field}`);
      if (number === state[field]) continue;
      if (field === "thresholdOverride") patch.thresholdOverride = number;
      else if (number !== null) patch[field] = number;
    }

    notifyCorruptionChange(await setCorruption(actor, patch));
  } catch (error) {
    const message = game.i18n.localize(`${I18N}.${error instanceof RangeError ? "Invalid" : "SaveFailed"}`);
    ui.notifications?.error(message);
    logger.warn(message, error);
  } finally {
    openEditors.delete(actor);
  }
}

