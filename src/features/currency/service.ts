import { normalizeBalance, type CurrencyBalance } from "./calculations";
import { ROS_DENOMINATIONS } from "./config";

type WalletSource = { system: { currency?: Readonly<Partial<CurrencyBalance>> } };

export type CurrencyDocument = WalletSource & {
  update(changes: Record<string, number>): Promise<unknown>;
};

/** Snapshot for callers; never expose or mutate the live dnd5e model. */
export function getBalance(document: WalletSource): CurrencyBalance {
  const { gp = 0, sp = 0, cp = 0, pp = 0, ep = 0 } = document.system.currency ?? {};
  return { gp, sp, cp, pp, ep };
}

/** Called on explicit conversion. Let Foundry handle permissions and persistence. */
export async function exchangeWallet(document: CurrencyDocument): Promise<unknown> {
  if (!document.system.currency) return document;

  const balance = getBalance(document);
  const normalized = normalizeBalance(balance);
  const changes = Object.fromEntries(ROS_DENOMINATIONS
    .filter(key => balance[key] !== normalized[key])
    .map(key => [`system.currency.${key}`, normalized[key]]));
  return Object.keys(changes).length ? document.update(changes) : document;
}
