import {
  REHEARING_CARD,
  rehearingOf,
  type Rehearing,
} from "@t3tools/client-runtime/voice-input/rehearing";
import { TextGenerationError } from "@t3tools/contracts/git";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  SpeechStepCard,
  SpeechStepFailure,
  SpeechStepActivity,
  SpeechSteps as SpeechStepsSettings,
} from "@t3tools/contracts/speechSteps";
import { filesOf, PORTABLE, type ChainGraph, type ChainNode } from "@t3tools/sound-studio/chain";
import {
  askOf,
  graphOf,
  hasSteps,
  shape,
  shapeWithout,
  triedCards,
  usesEngine,
  type StepsReply,
} from "@t3tools/sound-studio/steps";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../serverSettings.ts";
import * as SpeechPostProcessing from "../postProcessing.ts";
import * as SpeechModelStore from "../SpeechModelStore.ts";
import { UNLOAD_MILLISECONDS } from "../SpeechService.ts";
import { makeStepsRuntime } from "./runtime.ts";

/** One dictation on its way through the user's steps. Both calls answer by `limitMs`, except the last. */
export type SteppedDictation = {
  readonly usesEngine: boolean;
  /** The words are heard again: the answers bring them with their sound. */
  readonly rehearing?: Rehearing | undefined;
  /** The microphone's next samples; the answer holds the sound for the recognition. */
  readonly sound: (x: Float32Array, last: boolean, limitMs?: number) => Effect.Effect<StepsReply>;
  /** What the recognition wrote; the answer holds the text for the draft. */
  readonly said: (
    add: string,
    tentative: string,
    last: boolean,
    limitMs?: number,
  ) => Effect.Effect<StepsReply>;
  /** A command waits behind sound that the steps still work on: what only looks ahead gives way. */
  readonly hurry: () => void;
  /** What each step did, when the way is only tried. */
  readonly cards: () => ReadonlyArray<SpeechStepCard>;
  readonly activity: () => readonly SpeechStepActivity[];
};

export class SpeechSteps extends Context.Service<
  SpeechSteps,
  {
    /** The node types this server runs, and the steps that dictation goes on without, and why. */
    readonly status: Effect.Effect<{
      readonly steps: ReadonlyArray<string>;
      readonly stepFailures?: ReadonlyArray<SpeechStepFailure>;
      /** The steps write the text themselves, so dictation needs no recognition. */
      readonly alone: boolean;
    }>;
    /** The saved steps, or others to try. Undefined without steps, and then nothing loads. */
    readonly open: (
      tried?: SpeechStepsSettings,
      /** Text models are not asked, and their steps leave the words as they are. */
      localOnly?: boolean,
      /** Someone is there to hear the words again, if the way asks for that. */
      rehears?: boolean,
    ) => Effect.Effect<SteppedDictation | undefined, never, Scope.Scope>;
  }
>()("t3/speech/steps/SpeechSteps") {}

/** The app gives up 50 s after the person stopped, and the recognition's last words come first. */
const REWRITE_LIMIT_MS = 30_000;
/** A command line's error ends with the reason, after a copy of the prompt and so of what was said. */
const lastLine = (detail: string) => detail.trim().split("\n").at(-1)!.slice(0, 300);
const decodeModel = Schema.decodeUnknownEffect(Schema.NullOr(ModelSelection));
const isTextGenerationError = Schema.is(TextGenerationError);
class RewriteError extends Schema.TaggedError<RewriteError>()("RewriteError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

type Pinned = { readonly url: string; readonly bytes: number; readonly sha256: string };
// Kept with this server's other speech models, under names the studio's files cannot share.
const fileOf = (name: string, pinned: Pinned): SpeechModelStore.ModelFile => ({
  id: `sound-studio/${name}`,
  filename: `studio-${name}-${pinned.url.slice(pinned.url.lastIndexOf("/") + 1)}`,
  revision: "pinned",
  size: pinned.bytes,
  sha256: pinned.sha256,
  url: pinned.url,
});
const filesOfStep = (node: ChainNode) =>
  [...filesOf(node)].map(([name, pinned]) => [name, fileOf(name, pinned)] as const);

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const store = yield* SpeechModelStore.SpeechModelStore;
  const models = yield* Effect.serviceOption(SpeechPostProcessing.SpeechPostProcessing);
  const steps = [...PORTABLE, REHEARING_CARD, ...(Option.isSome(models) ? ["rewrite"] : [])];
  const scope = yield* Effect.scope;
  const runtime = makeStepsRuntime(import.meta.url);
  yield* Effect.addFinalizer(() => Effect.sync(runtime.dispose));

  // Failures of the last dictation, for the steps as they are saved now.
  let failures = {
    of: null as SpeechStepsSettings | null,
    byId: new Map<string, SpeechStepFailure>(),
  };

  const downloads = new Map<string, "running" | "failed">();
  const download = (name: string, file: SpeechModelStore.ModelFile) => {
    downloads.set(name, "running");
    return store.download(file).pipe(
      Effect.tap(() => Effect.sync(() => downloads.delete(name))),
      Effect.catch((cause) => {
        downloads.set(name, "failed");
        return Effect.logWarning("speech steps: model download failed", { name, cause });
      }),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  };
  /** The steps that cannot run now. Files that are not here start to download; `retry` also after a failure. */
  const missing = Effect.fn("SpeechSteps.missing")(function* (graph: ChainGraph, retry: boolean) {
    const absent = graph.nodes.flatMap((node): SpeechStepFailure[] => {
      if (node.type !== "rewrite") return [];
      const message = Option.isNone(models)
        ? "this server has no text models"
        : askOf(node)
          ? undefined
          : "nothing is asked of the model";
      return message === undefined ? [] : [{ id: node.id, type: node.type, message }];
    });
    for (const node of graph.nodes)
      for (const [name, file] of filesOfStep(node)) {
        if (yield* store.isReady(file)) continue;
        const state = downloads.get(name);
        if (state === undefined || (retry && state === "failed")) yield* download(name, file);
        if (absent.at(-1)?.id === node.id) continue;
        absent.push({
          id: node.id,
          type: node.type,
          ...(state === "failed"
            ? { message: `${name} did not download` }
            : { message: `${name} is downloading`, downloading: true }),
        });
      }
    return absent;
  });

  yield* serverSettings.streamChanges.pipe(
    Stream.runForEach(({ speechSteps }) =>
      speechSteps ? missing(shape(graphOf(speechSteps)).graph, false) : Effect.void,
    ),
    Effect.forkScoped,
  );

  const readSettings = serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));

  const status = Effect.gen(function* () {
    const saved = (yield* readSettings)?.speechSteps;
    if (!saved) return { steps, alone: false };
    const shaped = shape(graphOf(saved));
    const listed = new Map(shaped.problems.map((problem) => [problem.id, problem]));
    if (Equal.equals(failures.of, saved))
      for (const [id, failure] of failures.byId) listed.set(id, failure);
    const absent = yield* missing(shaped.graph, false);
    for (const problem of absent) listed.set(problem.id, problem);
    const left = absent.map(({ id }) => id);
    const alone = !usesEngine(shapeWithout(shaped.graph, left));
    return { steps, alone, ...(listed.size && { stepFailures: [...listed.values()] }) };
  });

  const open = Effect.fn("SpeechSteps.open")(function* (
    tried?: SpeechStepsSettings,
    localOnly = false,
    rehears = false,
  ) {
    const settings = yield* readSettings;
    const steps = tried ?? settings?.speechSteps;
    if (!settings || !steps) return undefined;
    const { graph, problems } = shape(graphOf(steps));
    const absent = yield* missing(graph, true);
    if (problems.length || absent.length)
      yield* Effect.logWarning("speech steps: some steps are left out", { problems, absent });
    if (!hasSteps(graph) && !tried) return undefined;
    const failed = new Map([...problems, ...absent].map((p) => [p.id, p.message]));
    const own = new Map<string, SpeechStepFailure>();
    let cards: ReadonlyArray<SpeechStepCard> = [];
    let activity: SpeechStepActivity[] = [];
    const paths = new Map<string, string>();
    const left = new Set(absent.map(({ id }) => id));
    for (const node of graph.nodes)
      for (const [name, file] of filesOfStep(node)) {
        if (left.has(node.id)) continue;
        const path = yield* store.installedPath(file);
        if (path === undefined) left.add(node.id);
        else paths.set(name, path);
      }
    const run = yield* FiberSet.makeRuntimePromise();
    let until: number | undefined;
    const rewrite = Effect.fn("SpeechSteps.rewrite")(function* (id: string, text: string) {
      const node = graph.nodes.find((n) => n.id === id)!;
      const now = yield* Clock.currentTimeMillis;
      until ??= now + REWRITE_LIMIT_MS;
      const model = yield* decodeModel(node.params.model ?? null).pipe(
        Effect.mapError(
          (cause) => new RewriteError({ message: "its model is not one this server knows", cause }),
        ),
      );
      const answer = yield* Option.getOrThrow(models)
        .rewrite({ ask: askOf(node), text, model })
        .pipe(
          Effect.mapError(
            (error) =>
              new RewriteError({
                message: isTextGenerationError(error.cause)
                  ? lastLine(error.cause.detail)
                  : error.message,
                cause: error,
              }),
          ),
          Effect.timeoutOrElse({
            duration: Math.max(0, until - now),
            orElse: () =>
              Effect.fail(new RewriteError({ message: "the model did not answer in time" })),
          }),
        );
      return answer || (yield* new RewriteError({ message: "the model answered nothing" }));
    });
    const idle = settings.speechModelUnloadTimeout;
    const rehearing = rehears && !localOnly ? rehearingOf(steps) : undefined;
    const dictation = yield* Effect.acquireRelease(
      Effect.sync(() => {
        runtime.retain();
        const ask = (node: string, text: string) =>
          localOnly ? Promise.resolve(text) : run(rewrite(node, text));
        return runtime.open(graph, [...left], paths, ask, tried !== undefined, rehearing);
      }),
      ({ close }) =>
        Effect.sync(() => {
          close();
          runtime.release(idle === "never" ? null : UNLOAD_MILLISECONDS[idle]);
        }),
    );
    const answered = (last: boolean, reply: () => Promise<StepsReply>) =>
      Effect.promise(reply).pipe(
        Effect.tap((given) => {
          cards = given.cards ?? cards;
          if (given.activity) activity.push(...given.activity);
          for (const problem of given.problems) {
            failed.set(problem.id, problem.message);
            own.set(problem.id, problem);
          }
          if (tried || localOnly) return Effect.void;
          // A dictation that ends well takes back what an earlier one said about a step.
          if (last) failures = { of: steps, byId: own };
          else if (given.problems.length)
            failures = {
              of: steps,
              byId: new Map([...(Equal.equals(failures.of, steps) ? failures.byId : []), ...own]),
            };
          return Effect.forEach(
            given.problems,
            (problem) =>
              Effect.logWarning("speech steps: dictation goes on without a step", problem),
            { discard: true },
          );
        }),
      );
    return {
      usesEngine: dictation.usesEngine,
      rehearing,
      sound: (x, last, limitMs) => answered(last, () => dictation.sound(x, last, limitMs)),
      said: (add, tentative, last, limitMs) =>
        answered(last, () => dictation.said(add, tentative, last, limitMs)),
      hurry: dictation.hurry,
      cards: () => triedCards(cards, failed),
      activity: () => activity.splice(0),
    } satisfies SteppedDictation;
  });

  return SpeechSteps.of({ status, open });
});

export const layer = Layer.effect(SpeechSteps, make);
