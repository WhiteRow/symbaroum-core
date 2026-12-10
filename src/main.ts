import { getCurrencyCompatibilityIssue } from "./core/compatibility";
import { LIB_WRAPPER_ID, MODULE_ID } from "./core/constants";
import { logger } from "./core/logger";
import { isEnabled, registerSettings, SETTINGS } from "./core/settings";
import { installDnd5eCurrency } from "./integrations/dnd5e/currency";

Hooks.once("init", registerSettings);

let currencyActive = false;

Hooks.once("setup", () => {
  if (!isEnabled(SETTINGS.currency)) return;

  const issue = getCurrencyCompatibilityIssue();
  if (issue) {
    logger.warn(game.i18n.localize(issue), { foundry: game.version, system: game.system.version });
    return;
  }

  const wrapper = typeof libWrapper === "undefined" ? undefined : libWrapper;
  if (!game.modules.get(LIB_WRAPPER_ID)?.active || typeof wrapper?.register !== "function") {
    logger.warn(game.i18n.localize("ROSCORE.Compatibility.NoLibWrapper"));
    return;
  }

  try {
    installDnd5eCurrency(wrapper);
    currencyActive = true;
  } catch (error) {
    logger.warn(game.i18n.localize("ROSCORE.Compatibility.CurrencySetupFailed"), error);
  }
});

Hooks.once("ready", () => {
  logger.debug("ready", {
    module: game.modules.get(MODULE_ID)?.version,
    foundry: game.version,
    dnd5e: game.system.version,
    libWrapper: game.modules.get(LIB_WRAPPER_ID)?.version,
    currencyActive,
  });
});
