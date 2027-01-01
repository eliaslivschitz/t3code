/**
 * What the studio page and the app that shows it say to each other. The page is one HTML file that
 * runs in an iframe or in a WebView, so everything here is plain JSON. The page imports these types
 * only: runtime code in this file would end up in it.
 */
import type { StudioActionOps, StudioActionTopics } from "./actionsProtocol.ts";
export type { AssistantPipeline } from "../voice-input/assistantPipeline.ts";
import type { StudioAloudOps, StudioAloudTopics } from "./aloudProtocol.ts";
import type { StudioBeadsOps, StudioBeadsTopics } from "./beadsProtocol.ts";
import type { StudioCameraOps, StudioCameraTopics } from "./cameraProtocol.ts";
import type { StudioCanvasOps, StudioCanvasTopics } from "./canvasesProtocol.ts";
import type { StudioToolOps, StudioToolTopics } from "./contextProtocol.ts";
import type { StudioCoreOps, StudioCoreTopics } from "./coreProtocol.ts";
import type { StudioDevelopmentOps } from "./developmentProtocol.ts";
import type { StudioDictationOps, StudioDictationTopics } from "./dictationProtocol.ts";
import type { StudioHookOps, StudioHookTopics } from "./hooksProtocol.ts";
import type { StudioMagicOps, StudioMagicTopics } from "./magicProtocol.ts";
import type { StudioMemoryOps, StudioMemoryTopics } from "./memoryProtocol.ts";
import type { StudioTaskOps, StudioTaskTopics } from "./tasksProtocol.ts";
import type { StudioThreadOps, StudioThreadTopics } from "./threadProtocol.ts";

export type {
  StudioLiveCamera,
  StudioLiveFrame,
  StudioLiveView,
  StudioPhoneModel,
} from "./cameraProtocol.ts";
export type { StudioToolUse } from "./contextProtocol.ts";
export type {
  StudioChange,
  StudioEnvironment,
  StudioModel,
  StudioProject,
  StudioProjectGroup,
  StudioProvider,
  StudioThread,
  StudioValues,
} from "./coreProtocol.ts";

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

/** One thing the page can ask for, once. */
export interface StudioOps
  extends
    StudioCoreOps,
    StudioMagicOps,
    StudioHookOps,
    StudioCameraOps,
    StudioCanvasOps,
    StudioDevelopmentOps,
    StudioTaskOps,
    StudioMemoryOps,
    StudioDictationOps,
    StudioToolOps,
    StudioActionOps,
    StudioBeadsOps,
    StudioAloudOps,
    StudioThreadOps {}
/** One thing the page can follow. It hears the current value at once and then every change. */
export interface StudioTopics
  extends
    StudioCoreTopics,
    StudioMagicTopics,
    StudioHookTopics,
    StudioCameraTopics,
    StudioCanvasTopics,
    StudioTaskTopics,
    StudioMemoryTopics,
    StudioDictationTopics,
    StudioToolTopics,
    StudioActionTopics,
    StudioBeadsTopics,
    StudioAloudTopics,
    StudioThreadTopics {}
export type StudioOp = keyof StudioOps;
export type StudioTopic = keyof StudioTopics;

/**
 * Where in the studio to land. `at` belongs to the feature, such as the id of one rule. `thread` is
 * the canvas of one chat, whose id is `at`. An empty `feature` leaves such a canvas for the last
 * one that was open in the studio itself, and otherwise changes nothing.
 */
export interface StudioPlace {
  readonly feature: string;
  readonly env?: string;
  readonly at?: string;
}

export type StudioErrorCode =
  /** That computer cannot be reached now. Nothing was sent. */
  | "not_connected"
  /** This device may not do that there. */
  | "forbidden"
  /** Someone else changed the same thing meanwhile. `data` holds what is saved now. */
  | "conflict"
  /** Sent, and no answer came: it may have happened. Read again before trying again. */
  | "unknown"
  /** The page asked for something this app does not have, or in a shape it does not know. */
  | "unsupported"
  /** That computer runs an older T3 Code, which cannot do it. */
  | "outdated"
  | "failed";

export interface StudioFocus {
  readonly feature: string;
  readonly featureTitle: string;
  readonly canvasId?: string | undefined;
  readonly canvasTitle: string;
  readonly nodeId?: string | undefined;
  readonly nodeTitle?: string | undefined;
  readonly graphSummary?: string | undefined;
}

export interface StudioToolAction {
  readonly id: string;
  readonly title: string;
  readonly note?: string | undefined;
  readonly icon?: string | undefined;
}

export type StudioToolbarAction =
  | "choose"
  | "go"
  | "undo"
  | "redo"
  | "fit"
  | "tidy"
  | "add"
  | "boards"
  | "results"
  | "tool"
  | "focus"
  | "unfocus";

export interface StudioToolbar {
  readonly revision: number;
  readonly picker: string;
  /** Empty on the canvas of one chat, which offers no other one and no ready-made ones. */
  readonly pipelines?:
    | readonly {
        readonly key: string;
        readonly group: string;
        readonly title: string;
        readonly note: string;
        readonly active: boolean;
      }[]
    | undefined;
  readonly title: string;
  readonly label: string;
  readonly icon: string;
  readonly disabled: boolean;
  readonly stopping: boolean;
  readonly canUndo?: boolean | undefined;
  readonly canRedo?: boolean | undefined;
  readonly canAdd?: boolean | undefined;
  readonly editable?: boolean | undefined;
  readonly focus?: StudioFocus | undefined;
  readonly tools?: readonly StudioToolAction[] | undefined;
}

export type StudioBrowserFilter = "all" | "templates" | "saved" | "drafts" | "scope";
export type StudioBrowserKind = "document" | "draft" | "preset" | "saved" | "new";
export type StudioBrowserOperation = "open" | "replace" | "create" | "append" | "restore";

export interface StudioPipelineOption {
  readonly id: string;
  readonly available: boolean;
  readonly current: boolean;
  readonly issue?: string | undefined;
}

export interface StudioBrowserChoice {
  readonly pipeline?: StudioPipelineOption | undefined;
  readonly key: string;
  readonly kind: StudioBrowserKind;
  readonly operation: StudioBrowserOperation;
  readonly title: string;
  readonly note: string;
  readonly active?: boolean | undefined;
  readonly disabledReason?: string | undefined;
  readonly size?: string | undefined;
  readonly names?: readonly (readonly string[])[] | undefined;
  readonly effect?: string | undefined;
  readonly hasHere?: boolean | undefined;
  readonly removeLabel?: string | undefined;
}

export interface StudioBrowserFeature {
  readonly id: string;
  readonly group: string;
  readonly icon: string;
  readonly title: string;
  readonly note: string;
  readonly active: boolean;
  readonly elsewhere?: boolean | undefined;
  readonly status?: string | undefined;
}

export interface StudioBrowserOther {
  readonly key: string;
  readonly featureId: string;
  readonly group: string;
  readonly icon: string;
  readonly title: string;
  readonly note: string;
}

export interface StudioBrowserState {
  readonly open: boolean;
  readonly revision: number;
  readonly featureId: string;
  readonly featureTitle: string;
  readonly featureIcon: string;
  readonly filter: StudioBrowserFilter;
  readonly filters: readonly { readonly id: StudioBrowserFilter; readonly label: string }[];
  readonly scope: boolean;
  readonly documentsTitle?: string | undefined;
  readonly loading: boolean;
  readonly waits?: string | undefined;
  readonly held?: string | undefined;
  readonly unsaved?: boolean | undefined;
  readonly canSave: boolean;
  readonly features: readonly StudioBrowserFeature[];
  readonly choices: readonly StudioBrowserChoice[];
  readonly others: readonly StudioBrowserOther[];
  readonly confirm?:
    | {
        readonly key: string;
        readonly here?: boolean | undefined;
        readonly reason: string;
      }
    | undefined;
  readonly saving?: boolean | undefined;
  readonly saveError?: string | undefined;
  readonly notice?:
    | {
        readonly text: string;
        readonly tone?: "info" | "warn" | "bad" | undefined;
      }
    | undefined;
}

export type StudioBrowserCommand =
  | {
      readonly op: "pipeline";
      readonly feature: string;
      readonly key: string;
      readonly action: "enable" | "disable" | "default";
    }
  | { readonly op: "close" }
  | { readonly op: "feature"; readonly featureId: string }
  | { readonly op: "filter"; readonly filter: StudioBrowserFilter }
  | {
      readonly op: "commit";
      readonly key: string;
      readonly here?: boolean | undefined;
      readonly confirm?: boolean | undefined;
    }
  | { readonly op: "cancelConfirm" }
  | {
      readonly op: "save";
      readonly name: string;
      readonly key?: string | undefined;
      readonly here?: boolean | undefined;
    }
  | { readonly op: "remove"; readonly key: string }
  | { readonly op: "openPlace"; readonly key: string };

export type FromStudio =
  | ({ readonly t: "toolbar" } & StudioToolbar)
  | ({ readonly t: "browser" } & StudioBrowserState)
  /** `page` is new for every load of the page, which says hello again until it is answered. */
  | { readonly t: "hello"; readonly v: number; readonly page: string }
  | {
      readonly t: "ask" | "watch";
      readonly id: number;
      /** An op for `ask`, a topic for `watch`. */
      readonly name: string;
      /** The computer it is about. Left out only where it is about none. */
      readonly env?: string;
      readonly input?: unknown;
    }
  /** Ends a watch, or gives up on an answer. */
  | { readonly t: "stop"; readonly id: number }
  /** Whether something covers the page, such as a sheet, which the back button closes first. */
  | { readonly t: "covered"; readonly covered: boolean };

export type ToStudio =
  | {
      readonly t: "toolbar";
      readonly action: StudioToolbarAction;
      readonly revision: number;
      readonly tool?: string | undefined;
    }
  | {
      readonly t: "browser";
      readonly command: StudioBrowserCommand;
    }
  /** Answers `hello`. A later one means that the app started over: watches must be opened again. */
  | {
      readonly t: "ready";
      readonly v: number;
      /** What this app can do. The page leaves out what is missing. */
      readonly ops: readonly string[];
      readonly topics: readonly string[];
      /** The computer to show first. */
      readonly env: string | null;
      /** Where Sound runs: in this page, in a window of its own, or nowhere on this device. */
      readonly sound: "here" | "window" | "none";
      readonly place?: StudioPlace;
      /** The same page asked twice before it was answered, and nothing started over. */
      readonly again?: true;
      readonly toolbar?: true;
      readonly browser?: true;
    }
  | { readonly t: "answer"; readonly id: number; readonly ok: true; readonly data: unknown }
  | {
      readonly t: "answer";
      readonly id: number;
      readonly ok: false;
      readonly code: StudioErrorCode;
      readonly message: string;
      readonly data?: unknown;
    }
  | { readonly t: "event"; readonly id: number; readonly data: unknown }
  /** A watch ended by itself, and why. */
  | {
      readonly t: "lost";
      readonly id: number;
      readonly code: StudioErrorCode;
      readonly message: string;
    }
  | { readonly t: "active"; readonly active: boolean }
  | { readonly t: "place"; readonly place: StudioPlace }
  /** The back button, while something covers the page. */
  | { readonly t: "back" };
