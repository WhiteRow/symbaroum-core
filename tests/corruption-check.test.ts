import { afterEach, describe, expect, it, vi } from "vitest";
import { reportCorruptionChange } from "../src/features/corruption/check";
import { setCorruption } from "../src/features/corruption/service";
import { makeCorruptionActor } from "./helpers/corruption-actor";
import { mockCorruptionCheck } from "./helpers/corruption-check";

function setup(total: number, canAccess = true) {
  const dice = mockCorruptionCheck(total);
  const mark = {};
  const markRoll = {};
  const table = {
    roll: vi.fn().mockResolvedValue({ roll: markRoll, results: [mark] }),
    toMessage: vi.fn().mockResolvedValue({}),
  };
  const pack = {
    testUserPermission: vi.fn().mockReturnValue(canAccess),
    getDocument: vi.fn().mockResolvedValue(table),
  };
  const warn = vi.fn();
  const user = { id: "player" };
  vi.stubGlobal("game", {
    user, settings: { get: () => "public" }, packs: new Map([["ros-compendium.tables", pack]]),
    i18n: { localize: (key: string) => key, format: (key: string, { target }: { target: number }) => key + " " + target },
  });
  vi.stubGlobal("foundry", dice);
  vi.stubGlobal("ui", { notifications: { warn } });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return { ...dice, pack, table, mark, markRoll, warn, user };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("corruption check chat rolls", () => {
  it("uses a plain d20 and draws one mark when the result equals overflow", async () => {
    const env = setup(2);
    const actor = makeCorruptionActor();
    await reportCorruptionChange(actor, await setCorruption(actor, { temporary: 7 }), "gmroll");
    expect(env.roll).toHaveBeenCalledExactlyOnceWith("1d20", { allowInteractive: false });
    expect(env.postRoll).toHaveBeenCalledExactlyOnceWith({
      speaker: { actor: actor.uuid }, flavor: "ROSCORE.Corruption.CheckMark 2",
    }, { messageMode: "gm" });
    expect(env.pack.getDocument).toHaveBeenCalledExactlyOnceWith("28368069d58de90d");
    expect(env.table.roll).toHaveBeenCalledTimes(1);
    expect(env.table.toMessage).toHaveBeenCalledExactlyOnceWith([env.mark], {
      roll: env.markRoll, messageData: { speaker: { actor: actor.uuid } }, messageOptions: { messageMode: "gm" },
    });
    expect(env.warn).not.toHaveBeenCalled();
  });

  it("skips the exact threshold and keeps the table closed when the roll is higher", async () => {
    const env = setup(3);
    const actor = makeCorruptionActor();
    await reportCorruptionChange(actor, await setCorruption(actor, { temporary: 5 }));
    expect(env.roll).not.toHaveBeenCalled();
    await reportCorruptionChange(actor, await setCorruption(actor, { temporary: 7 }));
    expect(env.postRoll).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      flavor: "ROSCORE.Corruption.CheckClear 2",
    }), { messageMode: "public" });
    expect(env.pack.testUserPermission).not.toHaveBeenCalled();
  });

  it.each([["gm", true], ["blind", false]])("respects table access and %s message visibility", async (mode, notify) => {
    const env = setup(1, false);
    const actor = makeCorruptionActor();
    await reportCorruptionChange(actor, await setCorruption(actor, { temporary: 7 }), mode);
    expect(env.pack.testUserPermission).toHaveBeenCalledExactlyOnceWith(env.user, "OBSERVER");
    expect(env.pack.getDocument).not.toHaveBeenCalled();
    expect(env.warn).toHaveBeenCalledTimes(notify ? 1 : 0);
    expect(env.postRoll).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      flavor: "ROSCORE.Corruption.CheckMark 2",
    }), { messageMode: mode });
  });

  it("falls back to the manual check if the dice roll fails", async () => {
    const env = setup(1);
    env.roll.mockRejectedValueOnce(new Error("Dice unavailable"));
    const actor = makeCorruptionActor();
    await reportCorruptionChange(actor, await setCorruption(actor, { temporary: 7 }));
    expect(env.warn).toHaveBeenCalledExactlyOnceWith("ROSCORE.Corruption.Check 2");
    expect(env.pack.getDocument).not.toHaveBeenCalled();
    expect(env.postRoll).not.toHaveBeenCalled();
  });
});
