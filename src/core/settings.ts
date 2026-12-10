import { MODULE_ID } from "./constants";

export const SETTINGS = {
  currency: "currency.enabled",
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

export function isEnabled(key: typeof SETTINGS.currency | typeof SETTINGS.debug): boolean {
  return game.settings.get(MODULE_ID, key) === true;
}
