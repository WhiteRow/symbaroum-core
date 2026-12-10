import { LEGACY_MODULE_ID } from "./constants";

export function getCurrencyCompatibilityIssue(): string | undefined {
  const patch = /^6\.1\.(\d+)$/.exec(game.system.version)?.[1];
  if (game.release.generation !== 14 || game.system.id !== "dnd5e" || Number(patch ?? -1) < 2) {
    return "ROSCORE.Compatibility.Unsupported";
  }
  if (game.modules.get(LEGACY_MODULE_ID)?.active) return "ROSCORE.Compatibility.LegacyModule";
}
