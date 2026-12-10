import { vi } from "vitest";
import type { CorruptionActor } from "../../src/features/corruption/service";

export function makeCorruptionActor(
  options: Partial<Omit<CorruptionActor, "getFlag" | "update">> = {},
  initial: Record<string, unknown> = {},
) {
  const record = { ...initial };
  return {
    uuid: "Actor.example",
    type: "character" as const,
    isOwner: true,
    system: { attributes: { prof: 2 }, abilities: { cha: { mod: 1 }, wis: { mod: 3 }, int: { mod: 4 } } },
    ...options,
    getFlag: vi.fn(() => ({ ...record })),
    update: vi.fn(async (changes: Record<string, number | null>) => {
      for (const [key, value] of Object.entries(changes)) {
        record[key.replace(/^flags\.ros-core\.corruption\./, "")] = value;
      }
    }),
  };
}
