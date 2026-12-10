import { ORTEGS_PER_COIN, ROS_DENOMINATIONS, type Denomination, type RosDenomination } from "./config";

export type CurrencyBalance = Record<Denomination, number>;
type RosBalance = Record<RosDenomination, number>;

/** Counts whole coins. Legacy dnd5e denominations are not part of this total. */
export function toOrtegs(balance: Partial<RosBalance>): number {
  let total = 0;
  for (const key of ROS_DENOMINATIONS) {
    const count = balance[key] ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError(`Invalid coin count: ${key}`);
    total += count * ORTEGS_PER_COIN[key];
  }
  if (!Number.isSafeInteger(total)) throw new RangeError("Currency total exceeds safe integer precision");
  return total;
}

/** Exchanges only RoS coins, from the highest denomination down, without losing value. */
export function normalizeBalance(balance: Partial<CurrencyBalance>): CurrencyBalance {
  let remainder = toOrtegs(balance);
  const result: CurrencyBalance = { gp: 0, sp: 0, cp: 0, pp: balance.pp ?? 0, ep: balance.ep ?? 0 };
  for (const key of ROS_DENOMINATIONS) {
    const value = ORTEGS_PER_COIN[key];
    result[key] = Math.floor(remainder / value);
    remainder %= value;
  }
  return result;
}
