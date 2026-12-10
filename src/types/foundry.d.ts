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
};

declare const game: {
  release: { generation: number };
  version: string;
  system: { id: string; version: string };
  modules: ReadonlyMap<string, { active: boolean; version: string }>;
  i18n: { localize(key: string): string };
  settings: {
    register<T extends boolean | number>(module: string, key: string, config: RosSettingConfig<T>): void;
    get(module: string, key: string): unknown;
  };
};

declare const CONFIG: { DND5E?: { currencies?: unknown } };

declare const libWrapper: typeof import("../integrations/dnd5e/currency").CurrencyWrapper | undefined;
