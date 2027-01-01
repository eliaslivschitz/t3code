import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import type { SpeechPostProcessingPromptSettings } from "@t3tools/contracts/speech";
import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type * as HttpClient from "effect/http/HttpClient";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { StepsPageStream, StepsPageStreamInput } from "../voice-input/stepsPage.ts";
import type { createAssistantPipelines } from "../voice-input/assistantPipeline.ts";
import type { createCameraTakeEnvironmentAtoms } from "../state/cameraTakes.ts";
import type { createEnvironmentCatalogAtoms } from "../state/connections.ts";
import type { createMagicComposerEnvironmentAtoms } from "../state/magicComposer.ts";
import type { createMagicComposerSync } from "../state/magicComposerSync.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { createEnvironmentProjectAtoms } from "../state/projectEntities.ts";
import type { AtomCommand } from "../state/runtime.ts";
import type { createServerEnvironmentAtoms } from "../state/server.ts";
import type { createEnvironmentSessionAtoms } from "../state/session.ts";
import type { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import type { createStudioCanvasEnvironmentAtoms } from "../state/studioCanvases.ts";
import type { createReadAloudController } from "../readAloud.ts";
import type { AudioDestination } from "../voice-input/destination.ts";
import type {
  StudioLiveCamera,
  StudioLiveFrame,
  StudioLiveView,
  StudioPhoneModel,
} from "./cameraProtocol.ts";
import type { StudioLocalShelf, StudioLocalShelfUpdate } from "./canvasesProtocol.ts";
export type { StudioLocalShelf, StudioLocalShelfUpdate };
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import type { StudioDictationOps, StudioVoiceDevice } from "./dictationProtocol.ts";
import type { Json, StudioErrorCode, StudioOps, ToStudio } from "./protocol.ts";

/**
 * What only the phone in hand can answer. `read` gives the paths listed in `cameraProtocol.ts`,
 * and `save` follows the rules of `settings.save`: all changes or none, and a conflict throws a
 * `StudioError` whose data holds what is saved now.
 */
export interface StudioPhone {
  readonly read: (paths: readonly string[]) => Promise<StudioValues>;
  readonly save: (changes: readonly StudioChange[]) => Promise<StudioValues>;
  readonly models: () => Promise<readonly StudioPhoneModel[]>;
  /** Hears every change of anything above, also one made on another screen. */
  readonly onChanged: (listener: () => void) => () => void;
  /** Left out where the app cannot give pictures of the camera to the studio. */
  readonly camera?:
    | {
        /** Runs the camera until the answer to this call is called. */
        readonly follow: (
          pipeline: Json | null,
          show: (live: StudioLiveCamera) => void,
        ) => () => void;
        readonly frames: (
          views: readonly StudioLiveView[],
        ) => Promise<readonly (StudioLiveFrame | null)[]>;
      }
    | undefined;
}

/** The dictation choices of this device. */
export interface StudioVoice {
  readonly read: () => Promise<
    Pick<StudioVoiceDevice, "live" | "corrects" | "correction" | "cleanup" | "attach" | "steps"> & {
      /** `null` where nobody chose yet. */
      readonly destination: AudioDestination | "off" | null;
      /**
       * Words of the dictionary here, where dictation sends them along with a correction. It may
       * write these in another language.
       */
      readonly terms?: readonly string[];
      readonly cleanupPrompt?: SpeechPostProcessingPromptSettings;
      readonly correctionCue?: string;
    }
  >;
  /** Choices made on the dictation canvas. Left out where nobody is there to agree to it. */
  readonly save?: (choice: {
    readonly correction?: boolean;
    readonly cleanup?: boolean;
    readonly cleanupPrompt?: SpeechPostProcessingPromptSettings;
    readonly correctionCue?: string;
  }) => Promise<void>;
  readonly onChanged: (listener: () => void) => () => void;
  /** Sends a speech request the way the app's own dictation does. */
  readonly run: <A, E>(
    request: Effect.Effect<A, E, HttpClient.HttpClient>,
    signal: AbortSignal,
  ) => Promise<A>;
  /**
   * Takes a recording (16 kHz PCM16LE) through steps that need not be saved, on this device. Left
   * out where the app does not run the drawn steps by itself.
   */
  readonly hear?: (
    recording: { readonly sound: Uint8Array; readonly steps: SpeechSteps },
    signal: AbortSignal,
  ) => Promise<StudioDictationOps["voice.hear"]["output"]>;
  readonly openTrial?: (
    input: Pick<StepsPageStreamInput, "steps" | "signal" | "onUpdate" | "onActivity" | "onError">,
  ) => StepsPageStream;
}

/** How this device reads replies aloud, which every device chooses for itself. */
export interface StudioReadAloud {
  readonly read: () => Promise<ReadAloudSettings>;
  readonly save: (settings: ReadAloudSettings) => Promise<void>;
  readonly onChanged: (listener: () => void) => () => void;
  /** The voices of the device itself. */
  readonly voices: () => Promise<readonly (readonly [id: string, name: string])[]>;
  /** Whether it can go on while another app is on screen. */
  readonly background: boolean;
  readonly controller: Pick<
    ReturnType<typeof createReadAloudController>,
    "getSnapshot" | "start" | "stop" | "subscribe"
  >;
}

/** A command or a query as far as the studio knows it: each app may fail in its own ways. */
type Used<T> =
  T extends AtomCommand<infer Target, infer A, unknown>
    ? AtomCommand<Target, A, unknown>
    : T extends (target: infer Target) => Atom.Atom<AsyncResult.AsyncResult<infer A, unknown>>
      ? (target: Target) => Atom.Atom<AsyncResult.AsyncResult<A, unknown>>
      : T;
type Uses<T, K extends keyof T> = { readonly [P in K]: Used<T[P]> };

/** What the studio reads of one computer. */
interface StudioComputer {
  readonly entry: { readonly target: { readonly label: string } };
  readonly connection: Pick<EnvironmentPresentation["connection"], "phase">;
  readonly serverConfig:
    | (Pick<
        NonNullable<EnvironmentPresentation["serverConfig"]>,
        "environment" | "managedPolicy" | "settings"
      > &
        Partial<Pick<NonNullable<EnvironmentPresentation["serverConfig"]>, "keybindings">>)
    | null;
}

/** Changes what one chat has for itself. */
export type StudioThreadCommands = Uses<
  ReturnType<typeof createThreadEnvironmentAtoms<never, unknown>>,
  | "setAutoSettle"
  | "setGortex"
  | "setMagicComposerOverride"
  | "setMemory"
  | "setModelSelection"
  | "setOpensOnPage"
  | "setRuntimeMode"
>;

/** Persistent device-local copy of named studio canvases, shared between Studio and native menus. */
export interface StudioLocalCanvases {
  readonly read: (feature: string) => Promise<StudioLocalShelf | null>;
  readonly update: (patch: StudioLocalShelfUpdate) => Promise<StudioLocalShelf>;
}

/**
 * The app around the studio page: where its data lives and what only the app can do. The server
 * makes one too, for its agents, so nothing stands here that the studio does not use.
 */
export interface StudioHost {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly catalog: Uses<
    ReturnType<typeof createEnvironmentCatalogAtoms<never, unknown>>,
    "retryNow"
  >;
  readonly presentations: {
    readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, StudioComputer>>;
  };
  readonly session: Pick<
    ReturnType<typeof createEnvironmentSessionAtoms<never, unknown>>,
    "preparedConnectionValueAtom"
  > & {
    readonly sessionStateAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<
      AsyncResult.AsyncResult<Pick<AuthSessionState, "authenticated" | "permissions">, unknown>
    >;
  };
  readonly server: Uses<
    ReturnType<typeof createServerEnvironmentAtoms<never, unknown>>,
    | "deleteScheduledTask"
    | "lifecycleHookRuns"
    | "lifecycleHooksCancelRun"
    | "mcpOAuthStatus"
    | "memoryDiagnostics"
    | "providersValueAtom"
    | "runScheduledTaskNow"
    | "scheduledTaskWebhookDeliveries"
    | "scheduledTasksLive"
    | "setScheduledTaskEnabled"
    | "settingsValueAtom"
    | "skillList"
    | "stallWatchdogStatus"
    | "updateSettings"
    | "upsertScheduledTask"
    | "workflowsLive"
  > &
    // The server's own host, for its agents, can do without these.
    Partial<
      Uses<
        ReturnType<typeof createServerEnvironmentAtoms<never, unknown>>,
        | "agentMcpServers"
        | "beadsProjectStatus"
        | "beadsStatus"
        | "decideDecisionEngine"
        | "decisionLog"
        | "removeKeybinding"
        | "upsertKeybinding"
      >
    >;
  readonly magicComposer: Uses<
    ReturnType<typeof createMagicComposerEnvironmentAtoms<never, unknown>>,
    "assess" | "backtest" | "history" | "runs"
  >;
  readonly magicComposerSync: Pick<
    ReturnType<typeof createMagicComposerSync>,
    "machinesAtom" | "saveTargets"
  >;
  readonly cameraTakes: Uses<
    ReturnType<typeof createCameraTakeEnvironmentAtoms<never, unknown>>,
    "takes"
  >;
  /** The canvases that a computer keeps for all devices of their owner. */
  readonly canvases?: Uses<
    ReturnType<typeof createStudioCanvasEnvironmentAtoms<never, unknown>>,
    "canvases" | "put"
  >;
  /** Local-first storage for named canvases on this device, used before any server backup sync. */
  readonly localCanvases?: StudioLocalCanvases;
  readonly configureDictation?: (
    host: StudioHost,
    input: import("./dictationProtocol.ts").StudioDictationOps["dictation.menu"]["input"],
  ) => Promise<import("./dictationProtocol.ts").StudioDictationOps["dictation.menu"]["output"]>;
  readonly assistantPipelines?: ReturnType<typeof createAssistantPipelines>;
  readonly projects: Pick<ReturnType<typeof createEnvironmentProjectAtoms>, "projectsAtom">;
  readonly threads: {
    readonly threadShellsAtom: Atom.Atom<
      ReadonlyArray<
        Pick<
          EnvironmentThreadShell,
          | "archivedAt"
          | "environmentId"
          | "id"
          | "magicComposerOverride"
          | "projectId"
          | "title"
          | "updatedAt"
        >
      >
    >;
    /** Also finds a thread that no list shows, like the chat of a video. */
    readonly threadShellAtom?: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
    /** Left out for an agent, which has a tool of its own for that. */
    readonly commands?: StudioThreadCommands;
    /** Starts a chat. Left out for an agent, which has a tool of its own for that. */
    readonly start?: {
      readonly source: "web" | "mobile";
      readonly newId: () => string;
      readonly turn: Used<
        ReturnType<typeof createThreadEnvironmentAtoms<never, unknown>>["startTurn"]
      >;
    };
  };
  /** The computer to show when the page has no choice of its own yet. */
  readonly preferredEnvironment: () => EnvironmentId | null;
  readonly open: (
    target: StudioOps["app.open"]["input"],
    environmentId: EnvironmentId | null,
  ) => void;
  readonly phone?: StudioPhone;
  readonly voice?: StudioVoice;
  readonly readAloud?: StudioReadAloud;
  /** With `window`, `open` takes the person to it. */
  readonly sound: Extract<ToStudio, { readonly t: "ready" }>["sound"];
  /** Given where the page fills the screen, so it has to show the way out itself. */
  readonly leave?: () => void;
}

/** An answer of "no" that the page can explain to the person. */
// oxlint-disable-next-line effecttsgo/prefer-schema-tagged-error -- Never encoded: the session answers the page with its parts.
export class StudioError extends Data.TaggedError("StudioError")<{
  readonly code: StudioErrorCode;
  readonly message: string;
  readonly data: unknown;
}> {
  constructor(code: StudioErrorCode, message: string, data?: unknown) {
    super({ code, message, data });
  }
}

/** Stands in for the computer in a request that is not about one. */
export const NOWHERE = EnvironmentId.make("none");

/** One request of the page, with the computer it is about. */
export interface StudioCall {
  /** Shared only by requests from this one open Studio page. */
  readonly trial?: {
    current?: {
      readonly key: string;
      readonly feed: (pcm: string | null) => Promise<StudioDictationOps["voice.frame"]["output"]>;
    };
  };
  readonly host: StudioHost;
  readonly environmentId: EnvironmentId;
  /** Aborts when the page stops waiting or goes away. */
  readonly signal: AbortSignal;
}
interface Part<Input> {
  readonly input: Schema.Codec<Input, unknown>;
  /** Whether this app has it. Left out when every app does. */
  readonly offered?: (host: StudioHost) => boolean;
  /** Set when it is not about a computer, so it needs no connection. */
  readonly local?: true;
}
export interface OpHandler<Input, Output> extends Part<Input> {
  readonly run: (call: StudioCall, input: Input) => Promise<Output>;
}
/** Gives the page the data of a topic. */
export interface Emit<Data> {
  (data: Data): void;
  /** Ends the topic, because no data will ever come. */
  readonly lose: (error: unknown) => void;
}
export interface TopicHandler<Input, Data> extends Part<Input> {
  /** Calls `emit` with the current value and with every change. Returns how to stop. */
  readonly watch: (call: StudioCall, input: Input, emit: Emit<Data>) => () => void;
}
export type OpHandlers<Ops> = {
  readonly [K in keyof Ops]: Ops[K] extends {
    readonly input: infer Input;
    readonly output: infer Output;
  }
    ? OpHandler<Input, Output>
    : never;
};
export type TopicHandlers<Topics> = {
  readonly [K in keyof Topics]: Topics[K] extends {
    readonly input: infer Input;
    readonly data: infer Data;
  }
    ? TopicHandler<Input, Data>
    : never;
};
