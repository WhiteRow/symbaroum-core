import { getDnd5eCompatibilityIssue } from "./core/compatibility";
import { LIB_WRAPPER_ID, MODULE_ID } from "./core/constants";
import { logger } from "./core/logger";
import { isEnabled, registerSettings, SETTINGS } from "./core/settings";
import { installDnd5eCorruption } from "./integrations/dnd5e/corruption";
import { installTidyCorruption } from "./integrations/tidy5e/corruption";
import { installCorruptionActivities } from "./integrations/dnd5e/corruption-activities";
import { installDnd5eCurrency } from "./integrations/dnd5e/currency";
import { installDnd5eResting } from "./integrations/dnd5e/resting";
import { installDnd5eRules } from "./integrations/dnd5e/rules";
import { installEarthBound, queueEarthBound } from "./integrations/dnd5e/earth-bound";

Hooks.once("init", registerSettings);

let currencyActive = false;
let corruptionActive = false;
let corruptionActivitiesActive = false;
let restingActive = false;
let earthBoundActive = false;
let corruptionDisabled = false;

Hooks.once("setup", () => {
  const currencyEnabled = isEnabled(SETTINGS.currency);
  const corruptionEnabled = isEnabled(SETTINGS.corruption);
  const restingEnabled = isEnabled(SETTINGS.resting);
  const issue = getDnd5eCompatibilityIssue();
  if (issue) {
    if (currencyEnabled || corruptionEnabled || restingEnabled) {
      logger.warn(game.i18n.localize(issue), { foundry: game.version, system: game.system.version });
    }
    return;
  }
  corruptionDisabled = !corruptionEnabled;

  const wrapper = typeof libWrapper !== "undefined" && game.modules.get(LIB_WRAPPER_ID)?.active
    && typeof libWrapper?.register === "function" ? libWrapper : undefined;
  installDnd5eRules();
  try {
    corruptionActivitiesActive = installCorruptionActivities(corruptionEnabled, wrapper);
  } catch (error) {
    logger.warn(game.i18n.localize("ROSCORE.Compatibility.CorruptionActivitiesSetupFailed"), error);
  }

  if (corruptionEnabled) {
    installDnd5eCorruption();
    installTidyCorruption();
    corruptionActive = true;
    if (wrapper) {
      try {
        installEarthBound(wrapper);
        earthBoundActive = true;
      } catch (error) {
        logger.warn("Earth Bound setup failed", error);
      }
    }
  }
  if (restingEnabled) {
    try {
      restingActive = Boolean(wrapper && installDnd5eResting(wrapper, corruptionEnabled));
      if (!restingActive) logger.warn(game.i18n.localize("ROSCORE.Compatibility.RestingSetupFailed"));
    } catch (error) {
      logger.warn(game.i18n.localize("ROSCORE.Compatibility.RestingSetupFailed"), error);
    }
  }
  if (!currencyEnabled) return;

  if (!wrapper) {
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
  if ((earthBoundActive || corruptionDisabled) && game.user?.isActiveGM) {
    for (const actor of game.actors ?? []) queueEarthBound(actor, earthBoundActive);
  }
  logger.debug("ready", {
    module: game.modules.get(MODULE_ID)?.version,
    foundry: game.version,
    dnd5e: game.system.version,
    libWrapper: game.modules.get(LIB_WRAPPER_ID)?.version,
    currencyActive,
    corruptionActive,
    corruptionActivitiesActive,
    restingActive,
    earthBoundActive,
  });
});
