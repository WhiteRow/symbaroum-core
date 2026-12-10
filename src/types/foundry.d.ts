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
  once(event: "tidy5e-sheet.ready",
    callback: (api: import("../integrations/tidy5e/corruption").TidyCorruptionApi) => void): number;
  on(event: `render${string}`, callback: (app: unknown, element: HTMLElement) => void): number;
  on<K extends keyof import("../integrations/dnd5e/corruption-activities").CorruptionActivityHooks>(
    event: K, callback: import("../integrations/dnd5e/corruption-activities").CorruptionActivityHooks[K],
  ): number;
  on<K extends keyof import("../integrations/dnd5e/resting").RestHooks>(
    event: K, callback: import("../integrations/dnd5e/resting").RestHooks[K],
  ): number;
  on<K extends keyof import("../integrations/dnd5e/earth-bound").EarthBoundHooks>(
    event: K, callback: import("../integrations/dnd5e/earth-bound").EarthBoundHooks[K],
  ): number;
};

interface RosCorruptionRoll {
  total: number;
  evaluate(options: { allowInteractive: boolean }): Promise<RosCorruptionRoll>;
  toMessage(data: { speaker: object; flavor: string }, options: { messageMode: string }): Promise<unknown>;
}

interface RosCorruptionTable {
  roll(): Promise<{ roll?: object; results: object[] }>;
  toMessage(results: object[], options: { roll?: object; messageData: { speaker: object };
    messageOptions: { messageMode: string } }): Promise<unknown>;
}

interface RosUser {
  id: string;
  isGM?: boolean;
  isActiveGM?: boolean;
}

declare const game: {
  release: { generation: number };
  version: string;
  user?: RosUser;
  packs: ReadonlyMap<string, {
    testUserPermission(user: RosUser, permission: "OBSERVER"): boolean;
    getDocument(id: string): Promise<RosCorruptionTable | null | undefined>;
  }>;
  actors?: Iterable<import("../integrations/dnd5e/earth-bound").EarthBoundActor>;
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
  DND5E?: {
    currencies?: unknown;
    activityConsumptionTypes?: unknown;
    restTypes?: unknown;
    limitedUsePeriods?: unknown;
    languages?: { standard?: { children?: Record<string, string> } };
    itemProperties?: Record<string, { label: string }>;
    validProperties?: { equipment?: Set<string> };
  };
  Dice?: { BasicRoll?: unknown };
};

declare const libWrapper: (import("../integrations/dnd5e/currency").CurrencyWrapper
  & import("../integrations/dnd5e/corruption-activities").CorruptionWrapper
  & import("../integrations/dnd5e/resting").RestWrapper
  & import("../integrations/dnd5e/earth-bound").EarthBoundWrapper) | undefined;

declare const ActiveEffect: {
  implementation: { fromStatusEffect(status: string): Promise<{ toObject(): Record<string, unknown> }> };
};

declare const foundry: {
  dice: { Roll: new (formula: string) => RosCorruptionRoll };
  documents: { ChatMessage: { implementation: { getSpeaker(options: {
    actor: import("../features/corruption/service").CorruptionActor;
  }): object } } };
  utils: {
    mergeObject<T extends object>(original: T, other: object): T;
    getProperty(object: object, key: string): unknown;
    setProperty(object: object, key: string, value: unknown): boolean;
  };
  applications: {
    api: {
      DialogV2: {
        input<T>(options: {
          window: { title: string };
          position?: { width?: number };
          content: HTMLDivElement;
          modal: boolean;
          rejectClose: false;
          render?: (event: Event, dialog: { element: HTMLElement }) => void;
          ok: { label: string; callback(event: Event, button: HTMLButtonElement): T | Promise<T> };
        }): Promise<T | null>;
      };
    };
  };
};

declare const ui: { notifications?: { warn(message: string): void; error(message: string): void } };
