import { MODULE_ID } from "../../core/constants";
import { LEGACY_DENOMINATIONS, ORTEGS_PER_COIN, ROS_DENOMINATIONS } from "../../features/currency/config";
import { exchangeWallet, getBalance, type CurrencyDocument } from "../../features/currency/service";

type ConvertWallet = (document: CurrencyDocument) => Promise<unknown>;
export interface CurrencyWrapper {
  register(
    module: string,
    target: string,
    wrapper: (wrapped: ConvertWallet, document: CurrencyDocument) => Promise<unknown>,
    type: "MIXED",
  ): number;
}

const CONVERT_TARGET = "dnd5e.applications.CurrencyManager.convertCurrency";
const PRICE_SELECTORS = 'select[name="system.price.denomination"], select[name="system.attributes.price.denomination"]';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function installDnd5eCurrency(wrapper: CurrencyWrapper): void {
  const currencies = CONFIG.DND5E?.currencies;
  if (!isRecord(currencies)) throw new Error("Missing dnd5e currency configuration");

  const entries = ROS_DENOMINATIONS.map(key => {
    const entry = currencies[key];
    if (!isRecord(entry)) throw new Error(`Missing dnd5e denomination: ${key}`);
    return {
      entry,
      changes: {
        label: game.i18n.localize(`ROSCORE.Currency.${key}.Label`),
        abbreviation: game.i18n.localize(`ROSCORE.Currency.${key}.Abbreviation`),
        // dnd5e stores the number of coins per gp, not the value of one coin.
        conversion: ORTEGS_PER_COIN.gp / ORTEGS_PER_COIN[key],
      },
    };
  });

  // Stock Convert would exchange the wallet into platinum; keep legacy coins outside the exchange.
  wrapper.register(MODULE_ID, CONVERT_TARGET, (wrapped, document) =>
    document.system.currency ? exchangeWallet(document) : wrapped(document), "MIXED");
  for (const { entry, changes } of entries) Object.assign(entry, changes);

  // Filter the rendered dnd5e 6.1 controls, not CONFIG keys used by the document schema.
  for (const sheet of ["CharacterActorSheet", "NPCActorSheet", "ItemSheet5e"] as const) {
    Hooks.on(`render${sheet}`, (_app, root) => {
      for (const key of LEGACY_DENOMINATIONS) {
        root.querySelectorAll<HTMLInputElement>(`input[name="system.currency.${key}"]`).forEach(input => {
          if (input.value.trim() !== "" && Number(input.value) === 0) input.closest("label")?.remove();
        });
      }

      root.querySelectorAll<HTMLSelectElement>(PRICE_SELECTORS).forEach(select => {
        // Never replace a saved legacy denomination by selecting the first available option.
        for (const option of Array.from(select.options)) {
          if (!option.selected && LEGACY_DENOMINATIONS.some(key => key === option.value)) option.remove();
        }
      });
    });
  }

  Hooks.on("renderCurrencyManager", (app, root) => {
    const document = (app as { document?: CurrencyDocument }).document;
    if (!document?.system.currency) return;
    const balance = getBalance(document);
    for (const key of LEGACY_DENOMINATIONS) {
      if (balance[key] === 0) root.querySelector(`input[name="amount.${key}"]`)?.closest("label")?.remove();
    }
  });
}
