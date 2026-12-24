import type { Json, StudioPlace } from "./protocol.ts";

export interface StudioEnvironment {
  readonly id: string;
  readonly label: string;
  readonly state: "on" | "connecting" | "off";
  /** Whether the settings of the person are kept there like on the others. */
  readonly shares: boolean;
  /** What this device may do there. */
  readonly can: {
    /** Change settings. */
    readonly settings: boolean;
    /** Start work: agents, scripts, tasks. */
    readonly operate: boolean;
    /** Change providers and MCP servers. */
    readonly providers: boolean;
  };
}

/**
 * One edit of something saved. A path names a setting, such as `magicComposer.pipeline`. `null`
 * stands for "not saved", and as `next` it clears what is there. `base` is what the edit started
 * from: when the saved value is neither `base` nor `next`, someone else changed it meanwhile.
 */
export interface StudioChange {
  readonly path: string;
  readonly base: Json;
  readonly next: Json;
}
export type StudioValues = Readonly<Record<string, Json>>;

export interface StudioProject {
  readonly id: string;
  readonly title: string;
  /** Set when its new chats start with a model of its own. */
  readonly ownModel?: true;
}
/** One project of the user, on all the computers that have it. */
export interface StudioProjectGroup {
  /** What a rule that all computers share calls it: its repository, or its id where it has none. */
  readonly name: string;
  readonly title: string;
  /** Everything that stands for it in a saved list: its names, and its id on each computer. */
  readonly ids: readonly string[];
  /** What a list gets when it is chosen. A computer from before the names knows only its own id. */
  readonly chosen: readonly string[];
  /** The computers that have it, and its id there. */
  readonly on: readonly { readonly env: string; readonly id: string }[];
}
export interface StudioModelOption {
  readonly id: string;
  readonly label: string;
  /** `null` is an on/off option. */
  readonly choices: readonly (readonly [value: string, label: string])[] | null;
  readonly value: string | boolean | null;
}
export interface StudioModel {
  readonly slug: string;
  readonly name: string;
  readonly options: readonly StudioModelOption[];
  /** False when it runs in threads but cannot answer the server's own questions. */
  readonly answers: boolean;
  /** Set while no usage is left: when it comes back, or `null` when nobody says. */
  readonly spentUntil?: string | null;
}
export interface StudioProvider {
  /** The provider instance, as a model selection names it. */
  readonly id: string;
  readonly name: string;
  readonly driver: string;
  readonly ready: boolean;
  /** Whether it says how much usage is left. */
  readonly tellsUsage: boolean;
  readonly models: readonly StudioModel[];
}
export interface StudioThread {
  readonly id: string;
  readonly title: string;
  readonly projectId: string;
  readonly updatedAt: string;
}

export interface StudioCoreOps {
  /**
   * Saves all changes together or none. Lists whose items have an `id` are merged item by item, so
   * a rule that another device added meanwhile stays. A conflict answers with the saved values.
   */
  "settings.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
  /** Newest first. `ids` finds exactly those, for showing the name of a saved one. */
  "threads.find": {
    readonly input: {
      readonly text?: string;
      readonly ids?: readonly string[];
      readonly projectId?: string;
      readonly limit?: number;
    };
    readonly output: readonly StudioThread[];
  };
  /** Starts a chat of the project, with the model and in the place that a new one there gets. */
  "threads.start": {
    readonly input: { readonly projectId: string; readonly title: string; readonly text: string };
    readonly output: { readonly id: string };
  };
  /** The scripts a project offers, its own or the ones it inherits. */
  "scripts.list": {
    readonly input: { readonly projectId: string };
    readonly output: readonly { readonly id: string; readonly name: string }[];
  };
  /** Leaves the studio for another screen of the app. */
  "app.open": {
    readonly input:
      | { readonly to: "thread"; readonly id: string }
      /** A settings page, such as `magic-composer`. */
      | { readonly to: "settings"; readonly page: string }
      | { readonly to: "camera" }
      /** The window of its own that Sound has on some devices. */
      | { readonly to: "sound" };
    readonly output: null;
  };
  /** Closes the studio. Only where the page fills the screen and has to offer the way out. */
  "app.leave": { readonly input: null; readonly output: null };
}
export interface StudioCoreTopics {
  /** Every computer this app knows. Needs no `env`. */
  readonly envs: { readonly input: null; readonly data: readonly StudioEnvironment[] };
  readonly settings: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  readonly projects: { readonly input: null; readonly data: readonly StudioProject[] };
  /** Those of every computer that this app knows. Needs no `env`. */
  readonly "projects.all": { readonly input: null; readonly data: readonly StudioProjectGroup[] };
  readonly models: { readonly input: null; readonly data: readonly StudioProvider[] };
  readonly workflows: { readonly input: null; readonly data: readonly { readonly name: string }[] };
}
export type { StudioPlace };
