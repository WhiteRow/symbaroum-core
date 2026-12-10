import { MODULE_ID } from "./constants";
import { isEnabled, SETTINGS } from "./settings";

export const logger = {
  debug(stage: string, details?: unknown): void {
    if (isEnabled(SETTINGS.debug)) console.debug(`[${MODULE_ID}] ${stage}`, details);
  },
  warn(message: string, details?: unknown): void {
    console.warn(`[${MODULE_ID}] ${message}`, details);
  },
};
