import { EnvironmentId } from "@t3tools/contracts";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { HttpClient } from "effect/http";
import type { AtomRegistry } from "effect/reactivity";

import type { createCameraTakeEnvironmentAtoms } from "../state/cameraTakes.ts";
import type { createEnvironmentCatalogAtoms } from "../state/connections.ts";
import type { createMagicComposerEnvironmentAtoms } from "../state/magicComposer.ts";
import type { createMagicComposerSync } from "../state/magicComposerSync.ts";
import type { createEnvironmentPresentationAtoms } from "../state/presentation.ts";
import type { createEnvironmentProjectAtoms } from "../state/projectEntities.ts";
import type { createServerEnvironmentAtoms } from "../state/server.ts";
import type { createEnvironmentSessionAtoms } from "../state/session.ts";
import type { createEnvironmentThreadShellAtoms } from "../state/threadShell.ts";
import type { AudioDestination } from "../voice-input/destination.ts";
import type { StudioPhoneModel } from "./cameraProtocol.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import type { StudioVoiceDevice } from "./dictationProtocol.ts";
import type { StudioErrorCode, StudioOps, ToStudio } from "./protocol.ts";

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
}

/** The dictation choices of this device, which the studio shows and never changes. */
export interface StudioVoice {
  readonly read: () => Promise<
    Pick<StudioVoiceDevice, "live" | "corrects" | "correction" | "cleanup" | "attach"> & {
      /** `null` where nobody chose yet. */
      readonly destination: AudioDestination | "off" | null;
      /**
       * Words of the dictionary here, where dictation sends them along with a correction. It may
       * write these in another language.
       */
      readonly terms?: readonly string[];
    }
  >;
  readonly onChanged: (listener: () => void) => () => void;
  /** Sends a speech request the way the app's own dictation does. */
  readonly run: <A, E>(
    request: Effect.Effect<A, E, HttpClient.HttpClient>,
    signal: AbortSignal,
  ) => Promise<A>;
}

/** The app around the studio page: where its data lives and what only the app can do. */
export interface StudioHost {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly catalog: Pick<
    ReturnType<typeof createEnvironmentCatalogAtoms<never, unknown>>,
    "retryNow"
  >;
  readonly presentations: Pick<
    ReturnType<typeof createEnvironmentPresentationAtoms<unknown>>,
    "presentationsAtom"
  >;
  readonly session: Pick<
    ReturnType<typeof createEnvironmentSessionAtoms<never, unknown>>,
    "sessionStateAtom" | "preparedConnectionValueAtom"
  >;
  readonly server: ReturnType<typeof createServerEnvironmentAtoms<never, unknown>>;
  readonly magicComposer: ReturnType<typeof createMagicComposerEnvironmentAtoms<never, unknown>>;
  readonly magicComposerSync: Pick<
    ReturnType<typeof createMagicComposerSync>,
    "machinesAtom" | "saveTargets"
  >;
  readonly cameraTakes: Pick<
    ReturnType<typeof createCameraTakeEnvironmentAtoms<never, unknown>>,
    "takes"
  >;
  readonly projects: Pick<ReturnType<typeof createEnvironmentProjectAtoms>, "projectsAtom">;
  readonly threads: Pick<ReturnType<typeof createEnvironmentThreadShellAtoms>, "threadShellsAtom">;
  /** The computer to show when the page has no choice of its own yet. */
  readonly preferredEnvironment: () => EnvironmentId | null;
  readonly open: (
    target: StudioOps["app.open"]["input"],
    environmentId: EnvironmentId | null,
  ) => void;
  readonly phone?: StudioPhone;
  readonly voice?: StudioVoice;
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
