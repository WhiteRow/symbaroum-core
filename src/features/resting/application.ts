import { logger } from "../../core/logger";
import { planRest, type HitDiePool, type RestChoice, type RestPlan, type RestRoll, type RestSnapshot, type RestType }
  from "./calculations";

const I18N = "ROSCORE.Rest";
const titleKeys = { short: "Short", long: "Long", extended: "Extended" } as const;
// DialogV2 defaults to 400px, which clips the hit-die list and wraps both spend buttons.
const REST_DIALOG_WIDTH = 720;

export const restLabel = (key: string) => game.i18n.localize(`${I18N}.${key}`);
export const restTitle = (type: RestType) => restLabel(titleKeys[type]);

export function formatRestPlan(plan: Pick<RestPlan, "recoveredHP" | "spentDice" | "recoveredDice" | "removedCorruption">,
  corruptionEnabled: boolean,
): string {
  const { recoveredHP, spentDice, recoveredDice, removedCorruption } = plan;
  const summary = game.i18n.format(`${I18N}.Summary`, { recoveredHP, spentDice, recoveredDice });
  return corruptionEnabled ? `${summary} ${game.i18n.format(`${I18N}.CorruptionSummary`, { removedCorruption })}` : summary;
}

export async function chooseRestDice(type: RestType, snapshot: RestSnapshot,
  rollHitDie: (pool: HitDiePool) => Promise<RestRoll>,
): Promise<RestChoice[] | null> {
  const choices: RestChoice[] = [];
  const content = document.createElement("div");
  const description = document.createElement("p");
  description.textContent = restLabel(`${titleKeys[type]}Hint`);
  const summary = document.createElement("p");
  summary.setAttribute("aria-live", "polite");
  content.append(description, summary);

  const dice = document.createElement("select");
  dice.setAttribute("aria-label", restLabel("HitDie"));
  const heal = document.createElement("button");
  heal.type = "button";
  heal.textContent = restLabel("Heal");
  const cleanse = document.createElement("button");
  cleanse.type = "button";
  cleanse.textContent = restLabel("Cleanse");
  const lastRoll = document.createElement("p");
  lastRoll.setAttribute("aria-live", "polite");
  if (type !== "extended" && snapshot.pools.some(pool => pool.max > pool.spent)) {
    const controls = document.createElement("div");
    controls.classList.add("form-group");
    controls.style.display = "flex";
    controls.style.flexWrap = "nowrap";
    controls.style.alignItems = "center";
    controls.style.gap = "0.5rem";
    dice.style.flex = "1 1 auto";
    dice.style.minWidth = "9rem";
    heal.style.flex = cleanse.style.flex = "0 0 auto";
    heal.style.whiteSpace = cleanse.style.whiteSpace = "nowrap";
    controls.append(dice, heal);
    if (snapshot.corruptionEnabled) controls.append(cleanse);
    content.append(controls, lastRoll);
  }

  let pending: Promise<void> | undefined;
  const refresh = () => {
    const plan = planRest(type, snapshot, choices);
    summary.textContent = formatRestPlan(plan, snapshot.corruptionEnabled);
    const selected = dice.value;
    dice.replaceChildren();
    for (const pool of plan.pools.filter(pool => pool.max > pool.spent)) {
      const option = document.createElement("option");
      option.value = pool.id;
      option.textContent = `${pool.name} — d${pool.faces} (${pool.max - pool.spent})`;
      dice.append(option);
    }
    if ([...dice.options].some(option => option.value === selected)) dice.value = selected;
    dice.disabled = Boolean(pending) || !dice.value;
    heal.disabled = dice.disabled || plan.hp >= snapshot.maxHP;
    cleanse.disabled = dice.disabled || !snapshot.proficiency || plan.temporary === 0;
  };
  heal.onclick = () => {
    const pool = snapshot.pools.find(pool => pool.id === dice.value);
    if (heal.disabled || !pool) return;
    pending = Promise.resolve().then(async () => {
      const roll = await rollHitDie(pool);
      if (!Number.isSafeInteger(roll.total)) throw new RangeError("Invalid hit-die roll");
      choices.push({ kind: "heal", poolId: pool.id, faces: pool.faces, roll });
      lastRoll.textContent = game.i18n.format(`${I18N}.Roll`, { total: Math.max(0, roll.total) });
    }).catch(error => {
      lastRoll.textContent = restLabel("RollFailed");
      logger.warn(lastRoll.textContent, error);
    }).finally(() => {
      pending = undefined;
      refresh();
    });
    refresh();
  };
  cleanse.onclick = () => {
    const pool = snapshot.pools.find(pool => pool.id === dice.value);
    if (cleanse.disabled || !pool) return;
    choices.push({ kind: "corruption", poolId: pool.id, faces: pool.faces });
    refresh();
  };
  refresh();

  // DialogV2 serializes its content before rendering, which discards DOM listeners.
  const template = document.createElement("div");
  const placeholder = document.createElement("div");
  placeholder.dataset.rosCoreRestContent = "";
  template.append(placeholder);

  return foundry.applications.api.DialogV2.input<RestChoice[]>({
    window: { title: restTitle(type) }, position: { width: REST_DIALOG_WIDTH },
    content: template, modal: true, rejectClose: false,
    render: (_event, dialog) => {
      dialog.element.querySelector("[data-ros-core-rest-content]")?.replaceWith(content);
    },
    ok: { label: restLabel("Confirm"), callback: async () => {
      await pending;
      return [...choices];
    } },
  });
}
