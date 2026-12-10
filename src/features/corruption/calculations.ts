export interface CorruptionRecord {
  temporary: number;
  permanent: number;
  thresholdBonus: number;
  thresholdOverride: number | null;
}

export type ThresholdProfile = "standard" | "mystic" | "npc-spellcaster" | "templar";
export type CorruptionStage = "none" | "stricken" | "marked" | "overwhelmed";

export interface ThresholdInput {
  profile: ThresholdProfile;
  proficiency: number;
  charisma: number;
  wisdom: number;
  spellcasting: number;
}

export interface CorruptionState extends CorruptionRecord {
  total: number;
  threshold: number;
  stage: CorruptionStage;
}

export function calculateThreshold(input: ThresholdInput, data: CorruptionRecord): number {
  const { profile, proficiency, charisma, wisdom, spellcasting } = input;
  const doubled = profile === "mystic" || profile === "npc-spellcaster";
  const base = doubled ? 2 * (proficiency + spellcasting)
    : 2 * proficiency + (profile === "templar" ? Math.max(charisma, wisdom) : charisma);
  const floor = profile === "mystic" ? 4 : 2;
  const adjusted = (data.thresholdOverride ?? Math.max(floor, base)) + data.thresholdBonus;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(floor, adjusted));
}

export function calculateState(input: ThresholdInput, data: CorruptionRecord): CorruptionState {
  const total = Math.min(Number.MAX_SAFE_INTEGER, data.temporary + data.permanent);
  const threshold = calculateThreshold(input, data);
  const stage = data.permanent > threshold ? "overwhelmed"
    : data.permanent >= Math.ceil(threshold / 2) ? "marked"
    : data.permanent > 0 ? "stricken" : "none";
  return { ...data, total, threshold, stage };
}

/** A fresh gain above threshold calls for a plain d20, even if already above it. */
export function getCheckTarget(before: CorruptionState, after: CorruptionState): number | null {
  return after.total > before.total && after.total > after.threshold
    ? Math.min(20, after.total - after.threshold)
    : null;
}
