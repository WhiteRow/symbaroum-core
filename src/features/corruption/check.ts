import { logger } from "../../core/logger";
import type { CorruptionActor, CorruptionUpdate } from "./service";

const I18N = "ROSCORE.Corruption";
const MARKS_PACK = "ros-compendium.tables";
const MARKS_TABLE_ID = "28368069d58de90d";
const legacyModes = new Map([
  ["publicroll", "public"], ["gmroll", "gm"], ["blindroll", "blind"], ["selfroll", "self"], ["ic", "public"],
]);

export async function reportCorruptionChange(actor: CorruptionActor, result: CorruptionUpdate, rollMode?: string): Promise<void> {
  if (result.becameOverwhelmed) ui.notifications?.warn(game.i18n.localize(I18N + ".Overwhelmed"));
  if (result.checkTarget === null) return;

  const target = result.checkTarget;
  let marked: boolean;
  let speaker: object;
  let messageMode: string;
  try {
    const mode = rollMode && rollMode !== "roll" ? rollMode : game.settings.get("core", "messageMode");
    messageMode = typeof mode === "string" ? legacyModes.get(mode) ?? mode : "public";
    speaker = foundry.documents.ChatMessage.implementation.getSpeaker({ actor });
    const check = await new foundry.dice.Roll("1d20").evaluate({ allowInteractive: false });
    marked = check.total <= target;
    const flavor = game.i18n.format(I18N + (marked ? ".CheckMark" : ".CheckClear"), { target });
    await check.toMessage({ speaker, flavor }, { messageMode });
  } catch (error) {
    const message = game.i18n.format(I18N + ".Check", { target });
    ui.notifications?.warn(message);
    logger.warn(message, error);
    return;
  }

  if (!marked) return;

  const user = game.user;
  try {
    const pack = game.packs.get(MARKS_PACK);
    const table = user && pack?.testUserPermission(user, "OBSERVER")
      ? await pack.getDocument(MARKS_TABLE_ID) : undefined;
    if (table) {
      const { roll, results } = await table.roll();
      if (results.length) {
        await table.toMessage(results, { roll, messageData: { speaker }, messageOptions: { messageMode } });
        return;
      }
    }
  } catch (error) {
    logger.warn(game.i18n.localize(I18N + ".MarksManual"), error);
  }
  if (messageMode !== "blind" || user?.isGM) ui.notifications?.warn(game.i18n.localize(I18N + ".MarksManual"));
}
