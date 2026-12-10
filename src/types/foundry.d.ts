// Minimal boundary for the Foundry v14 globals used by this module.
interface RosSettingConfig<T extends boolean | number> {
  scope: "client" | "world";
  config: boolean;
  type: T extends boolean ? BooleanConstructor : NumberConstructor;
  default: T;
  name?: string;
  hint?: string;
  requiresReload?: boolean;
}

declare const Hooks: {
  once(event: "init" | "setup" | "ready", callback: () => void): number;
  on(event: `render${string}`, callback: (app: unknown, element: HTMLElement) => void): number;
  on<K extends keyof import("../integrations/dnd5e/corruption-activities").CorruptionActivityHooks>(
    event: K, callback: import("../integrations/dnd5e/corruption-activities").CorruptionActivityHooks[K],
  ): number;
  on<K extends keyof import("../integrations/dnd5e/resting").RestHooks>(
    event: K, callback: import("../integrations/dnd5e/resting").RestHooks[K],
  ): number;
};

declare const game: {
  release: { generation: number };
  version: string;
  system: { id: string; version: string };
  modules: ReadonlyMap<string, { active: boolean; version: string }>;
  i18n: {
    localize(key: string): string;
    format(key: string, values: Record<string, string | number>): string;
  };
  settings: {
    register<T extends boolean | number>(module: string, key: string, config: RosSettingConfig<T>): void;
    get(module: string, key: string): unknown;
  };
};

declare const CONFIG: {
  DND5E?: { currencies?: unknown; activityConsumptionTypes?: unknown; restTypes?: unknown; limitedUsePeriods?: unknown };
  Dice?: { BasicRoll?: unknown };
};

declare const libWrapper: (import("../integrations/dnd5e/currency").CurrencyWrapper
  & import("../integrations/dnd5e/corruption-activities").CorruptionWrapper
  & import("../integrations/dnd5e/resting").RestWrapper) | undefined;

declare const foundry: {
  utils: {
    mergeObject<T extends object>(original: T, other: object): T;
  };
  applications: {
    api: {
      DialogV2: {
        input<T>(options: {
          window: { title: string };
          content: HTMLDivElement;
          modal: boolean;
          rejectClose: false;
          ok: { label: string; callback(event: Event, button: HTMLButtonElement): T | Promise<T> };
        }): Promise<T | null>;
      };
    };
  };
};

declare const ui: { notifications?: { warn(message: string): void; error(message: string): void } };
