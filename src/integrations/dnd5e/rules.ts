/** Register the rule vocabulary used by the compendium's armor and advancements. */
export function installDnd5eRules(): void {
  const config = CONFIG.DND5E;
  const languages = config?.languages?.standard?.children;
  if (languages) {
    languages.ambrian ??= game.i18n.localize("ROSCORE.Rules.Ambrian");
    languages.barbarian ??= game.i18n.localize("ROSCORE.Rules.Barbarian");
  }

  const properties = config?.itemProperties;
  const equipment = config?.validProperties?.equipment;
  if (!properties || !equipment) return;
  const armor = { con: "Concealed", cmb: "Cumbersome", noi: "Noisy", wei: "Weighty" };
  for (const [key, name] of Object.entries(armor)) {
    equipment.add(key);
    properties[key] ??= { label: game.i18n.localize(`ROSCORE.Rules.${name}`) };
  }
}
