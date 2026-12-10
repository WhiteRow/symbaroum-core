// dnd5e keys stay unchanged in all saved documents.
export const ROS_DENOMINATIONS = ["gp", "sp", "cp"] as const;
export const LEGACY_DENOMINATIONS = ["pp", "ep"] as const;
export type RosDenomination = (typeof ROS_DENOMINATIONS)[number];
export type Denomination = RosDenomination | (typeof LEGACY_DENOMINATIONS)[number];

export const ORTEGS_PER_COIN: Readonly<Record<RosDenomination, number>> = {
  gp: 100,
  sp: 10,
  cp: 1,
};
