import { vi } from "vitest";

export function mockCorruptionCheck(total = 20) {
  const postRoll = vi.fn<RosCorruptionRoll["toMessage"]>().mockResolvedValue({});
  const roll = vi.fn((formula: string, _options: { allowInteractive: boolean }) => Promise.resolve({
    total, toMessage: postRoll,
  }));
  const speaker = vi.fn(({ actor }: Parameters<typeof foundry.documents.ChatMessage.implementation.getSpeaker>[0]) =>
    ({ actor: actor.uuid }));
  const dice = {
    Roll: class {
      constructor(private formula: string) {}
      evaluate(options: { allowInteractive: boolean }) { return roll(this.formula, options); }
    },
  };
  return { postRoll, roll, speaker, dice, documents: { ChatMessage: { implementation: { getSpeaker: speaker } } } };
}
