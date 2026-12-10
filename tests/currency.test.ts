import { describe, expect, it, vi } from "vitest";
import { normalizeBalance, toOrtegs } from "../src/features/currency/calculations";
import { exchangeWallet, getBalance } from "../src/features/currency/service";

describe("currency calculations", () => {
  it("uses the ratio 1 thaler = 10 shillings = 100 ortegs", () => {
    expect(toOrtegs({ gp: 1 })).toBe(100);
    expect(toOrtegs({ sp: 10 })).toBe(100);
    expect(toOrtegs({ cp: 100 })).toBe(100);
  });

  it("makes change without affecting pp or ep, and is idempotent", () => {
    const balance = Object.freeze({ gp: 0, sp: 11, cp: 34, pp: 2, ep: 3 });
    const result = normalizeBalance(balance);
    expect(result).toEqual({ gp: 1, sp: 4, cp: 4, pp: 2, ep: 3 });
    expect(toOrtegs(result)).toBe(toOrtegs(balance));
    expect(normalizeBalance(result)).toEqual(result);
  });

  it("does not convert a legacy-only wallet", () => {
    expect(normalizeBalance({ pp: 9, ep: 8 })).toEqual({ gp: 0, sp: 0, cp: 0, pp: 9, ep: 8 });
  });

  it.each([-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER])("rejects invalid or overflowing amounts: %s", gp => {
    expect(() => normalizeBalance({ gp })).toThrow(RangeError);
  });
});

describe("currency service", () => {
  it("reads a snapshot with the default values for missing fields", () => {
    const data = { gp: 2 };
    const balance = getBalance({ system: { currency: data } });
    expect(balance).toEqual({ gp: 2, sp: 0, cp: 0, pp: 0, ep: 0 });
    balance.gp = 20;
    expect(data.gp).toBe(2);
  });

  it("performs a single partial document update and never includes legacy fields", async () => {
    const currency = Object.freeze({ gp: 1, sp: 0, cp: 120, pp: 2, ep: 3, other: 42 });
    const updated = {};
    const doc = { system: { currency }, update: vi.fn().mockResolvedValue(updated) };
    await expect(exchangeWallet(doc)).resolves.toBe(updated);
    expect(doc.update).toHaveBeenCalledExactlyOnceWith({
      "system.currency.gp": 2, "system.currency.sp": 2, "system.currency.cp": 0,
    });
    expect(doc.system.currency).toBe(currency);
  });

  it("does not write a normalized balance or a document without a wallet", async () => {
    const update = vi.fn();
    const normalized = { system: { currency: { gp: 1, sp: 2, cp: 3, pp: 1 } }, update };
    const noWallet = { system: {}, update };
    await expect(exchangeWallet(normalized)).resolves.toBe(normalized);
    await expect(exchangeWallet(noWallet)).resolves.toBe(noWallet);
    expect(update).not.toHaveBeenCalled();
  });

  it("propagates the native document update failure without retrying", async () => {
    const error = new Error("Permission denied");
    const update = vi.fn().mockRejectedValue(error);
    await expect(exchangeWallet({ system: { currency: { cp: 10 } }, update })).rejects.toBe(error);
    expect(update).toHaveBeenCalledTimes(1);
  });
});
