import { MODULE_ID } from "./constants";

export const SETTINGS = {
  currency: "currency.enabled",
  corruption: "corruption.enabled",
  resting: "resting.enabled",
  debug: "debug",
  migrationVersion: "migrationVersion",
} as const;

export function registerSettings(): void {
  game.settings.register(MODULE_ID, SETTINGS.currency, {
    name: "ROSCORE.Settings.Currency.Name",
    hint: "ROSCORE.Settings.Currency.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true,
  });
  game.settings.register(MODULE_ID, SETTINGS.corruption, {
    name: "ROSCORE.Settings.Corruption.Name",
    hint: "ROSCORE.Settings.Corruption.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true,
  });
  game.settings.register(MODULE_ID, SETTINGS.resting, {
    name: "ROSCORE.Settings.Resting.Name",
    hint: "ROSCORE.Settings.Resting.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true,
  });
  game.settings.register(MODULE_ID, SETTINGS.debug, {
    name: "ROSCORE.Settings.Debug.Name",
    hint: "ROSCORE.Settings.Debug.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: false,
  });
  game.settings.register(MODULE_ID, SETTINGS.migrationVersion, {
    scope: "world",
    config: false,
    type: Number,
    default: 0,
  });
}

export function isEnabled(key: Exclude<(typeof SETTINGS)[keyof typeof SETTINGS], typeof SETTINGS.migrationVersion>): boolean {
  return game.settings.get(MODULE_ID, key) === true;
}
