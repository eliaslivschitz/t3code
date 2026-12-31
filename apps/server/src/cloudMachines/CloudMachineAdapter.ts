import type { NodeId, RunAttemptId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
} from "@t3tools/provider-core/server/failure";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as HttpClient from "effect/http/HttpClient";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { cloudMachineCapabilities } from "./cloudMachineCapabilities.ts";
import {
  cloudPatchInstructions,
  type CloudRepository,
  commitCloudPatch,
  resolveCloudRepository,
  takeCloudPatch,
} from "./cloudRepository.ts";

const USAGE_LIMIT =
  /\b(?:usage|rate) limit|\bhit your limit|\blimit reached|quota exceeded|too many requests/iu;

/** T3 gives a Stop 15 seconds before it calls the provider unresponsive. */
const STOP_WAIT = "10 seconds";

const isMessagePhase = Schema.is(Schema.Literals(["commentary", "final_answer"]));

interface ActiveTurn {
  readonly input: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly startedAt: DateTime.Utc;
  rows: number;
  /** Whether the cloud may have received the message. */
  sent: boolean;
  branches: number;
  /** Done once `nativeId`, the vendor's name for the conversation, is known. */
  readonly named: Deferred.Deferred<void>;
  nativeId?: string;
  fiber?: Fiber.Fiber<void>;
  stopping?: Fiber.Fiber<boolean>;
}

/** One message handed to a vendor's machine. */
export interface CloudMessage {
  /** An empty folder: nothing on this computer belongs to the machine's work. */
  readonly folder: string;
  /** The public repository the task is about, if the thread's folder belongs to one. */
  readonly repositoryUrl: string | undefined;
  readonly prompt: string;
  readonly modelSelection: ModelSelection;
  readonly title: string;
  /** Unique per attempt, so an answer can be matched to its message. */
  readonly attemptId: RunAttemptId;
  /** The vendor's name for the conversation, once its first message was sent. */
  readonly nativeThreadId: string | undefined;
  readonly onNativeThread: (nativeThreadId: string) => Effect.Effect<void>;
  readonly onNotice: (message: string) => Effect.Effect<void>;
  readonly onAnswer: (
    text: string,
    phase: string | undefined,
  ) => Effect.Effect<void, never, CloudServices>;
}

type CloudServices =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | Path.Path;

export interface CloudMachine<E extends { readonly message: string }> {
  readonly driver: ProviderDriverKind;
  readonly name: string;
  /** Local branches with returned changes start with this. */
  readonly branchPrefix: string;
  /** The empty folder to run the vendor's program in; a temporary one when absent. */
  readonly folder?: string;
  /** The vendor starts conversations only for a person at the keyboard. */
  readonly startsForPeopleOnly?: true;
  /** Sends one message and reports what comes back. A failure is a sentence for the user. */
  readonly send: (
    message: CloudMessage,
  ) => Effect.Effect<{ readonly failure: string | undefined }, E, CloudServices>;
  /** Ends what the vendor's machine is doing now, where the vendor has a way to. Fails unless it did. */
  readonly stop?: (nativeThreadId: string) => Effect.Effect<void, E, CloudServices>;
}

export interface CloudMachineAdapterOptions<E extends { readonly message: string }> {
  readonly instanceId: ProviderInstanceId;
  readonly environment: NodeJS.ProcessEnv;
  readonly machine: CloudMachine<E>;
}

function firstPrompt(
  machine: string,
  text: string,
  repository: CloudRepository | undefined,
): string {
  const place =
    repository === undefined
      ? ["No code repository belongs to this task."]
      : [
          `The task is about ${repository.url} (public), at commit ${repository.commit}.`,
          ...(repository.folder === undefined
            ? []
            : [`The user's project is the folder ${repository.folder} of that repository.`]),
          "If the task needs the code, check out exactly that commit first. Clone the repository when it is not on this machine yet.",
          "Do not push, open pull requests or publish anything.",
          cloudPatchInstructions(repository.commit),
        ];
  return [
    "<t3_code_cloud_task>",
    `T3 Code started you on a ${machine} machine. The user's computer, its files and its tools are out of reach.`,
    ...place,
    "</t3_code_cloud_task>",
    "",
    text,
  ].join("\n");
}

const followUpPrompt = (text: string) =>
  [
    text,
    "",
    "<t3_code_cloud_task>If files changed since the starting commit, end again with the complete T3 PATCH block against that same commit.</t3_code_cloud_task>",
  ].join("\n");

export const makeCloudMachineAdapter = Effect.fn("makeCloudMachineAdapter")(function* <
  E extends { readonly message: string },
>(options: CloudMachineAdapterOptions<E>) {
  const { driver, name: MACHINE } = options.machine;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const services = yield* Effect.context<CloudServices>();
  const protocolError = (
    detail: string,
    extra: { readonly cause?: unknown; readonly reason?: "previous_turn_active" } = {},
  ) => new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail, ...extra });

  return ProviderAdapter.ProviderAdapter.of({
    instanceId: options.instanceId,
    driver,
    getCapabilities: Effect.fn("CloudMachineAdapter.getCapabilities")(function () {
      return Effect.succeed(cloudMachineCapabilities);
    }),
    planSelectionTransition: Effect.fn("CloudMachineAdapter.planSelectionTransition")(function () {
      return Effect.succeed(turnScopedSelectionTransition());
    }),
    openSession: Effect.fn("CloudMachineAdapter.openSession")(function* (
      input: ProviderAdapter.ProviderAdapterOpenSessionInput,
    ) {
      const scope = yield* Effect.scope;
      // Vendor programs look at the folder they start in, and nothing here is theirs to see.
      const { folder } = options.machine;
      const emptyFolder = yield* (
        folder === undefined
          ? fileSystem.makeTempDirectoryScoped({ prefix: "t3-cloud-machine-" })
          : fileSystem.makeDirectory(folder, { recursive: true }).pipe(Effect.as(folder))
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterOpenSessionError({
              driver,
              providerSessionId: input.providerSessionId,
              cause,
            }),
        ),
      );
      const openedAt = yield* DateTime.now;
      let session: OrchestrationV2ProviderSession = {
        id: input.providerSessionId,
        driver,
        providerInstanceId: options.instanceId,
        status: "ready",
        cwd: input.runtimePolicy.cwd ?? emptyFolder,
        model: input.modelSelection.model,
        capabilities: cloudMachineCapabilities,
        createdAt: openedAt,
        updatedAt: openedAt,
        lastError: null,
      };
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterEvent,
        ProviderAdapter.ProviderAdapterError | Cause.Done
      >();
      const emit = (event: ProviderAdapter.ProviderAdapterEvent) =>
        Queue.offer(events, event).pipe(Effect.asVoid);
      yield* Effect.addFinalizer(() => Queue.shutdown(events));
      let thread: OrchestrationV2ProviderThread | undefined;
      let active: ActiveTurn | undefined;
      /** A Stop that outlived its turn. */
      let stopping: Fiber.Fiber<boolean> | undefined;
      /** What was said about each stored change: a machine hands over the same ones again. */
      const stored = new Map<string, string>();

      const updateSession = Effect.fnUntraced(function* (
        patch: Partial<OrchestrationV2ProviderSession>,
      ) {
        session = { ...session, ...patch, updatedAt: yield* DateTime.now };
        yield* emit({ type: "provider_session.updated", driver, providerSession: session });
      });
      const updateThread = Effect.fnUntraced(function* (
        patch: Partial<OrchestrationV2ProviderThread>,
        /** After its turn ended, only a change marked like this is saved. */
        sessionScoped = false,
      ) {
        if (thread === undefined) return;
        thread = { ...thread, ...patch, updatedAt: yield* DateTime.now };
        yield* emit({
          type: "provider_thread.updated",
          driver,
          providerThread: thread,
          ...(sessionScoped ? { sessionScoped } : {}),
        });
      });

      /** The fields every row of a turn shares, under an ID that stays unique across turns. */
      const nextRow = (turn: ActiveTurn, now: DateTime.Utc) => {
        turn.rows += 1;
        const nativeItemId = `${turn.providerTurn.id}:${turn.rows}`;
        return {
          nativeItemId,
          base: {
            id: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId }),
            nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId }),
            threadId: turn.input.threadId,
            runId: turn.input.runId,
            providerThreadId: turn.input.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            nativeItemRef: { driver, nativeId: nativeItemId, strength: "weak" as const },
            parentItemId: null,
            ordinal: turn.input.providerTurnOrdinal * 100 + turn.rows,
            status: "completed" as const,
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        };
      };
      const emitNode = (
        turn: ActiveTurn,
        base: ReturnType<typeof nextRow>["base"],
        kind: "assistant_message" | "tool_call",
      ) =>
        emit({
          type: "node.updated",
          driver,
          node: {
            id: base.nodeId as NodeId,
            threadId: base.threadId,
            runId: base.runId,
            parentNodeId: turn.input.rootNodeId,
            rootNodeId: turn.input.rootNodeId,
            kind,
            status: base.status,
            countsForRun: false,
            providerThreadId: base.providerThreadId,
            providerTurnId: base.providerTurnId,
            nativeItemRef: base.nativeItemRef,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: base.startedAt,
            completedAt: base.completedAt,
          },
        });
      const publishNotice = Effect.fnUntraced(function* (turn: ActiveTurn, message: string) {
        const { base } = nextRow(turn, yield* DateTime.now);
        yield* emitNode(turn, base, "tool_call");
        yield* emit({
          type: "turn_item.updated",
          driver,
          turnItem: { ...base, type: "system_notice", message },
        });
      });

      const storePatch = Effect.fnUntraced(function* (
        turn: ActiveTurn,
        change: NonNullable<ReturnType<typeof takeCloudPatch>["patch"]>,
      ) {
        const known = stored.get(change.tree);
        if (known !== undefined) return known;
        const cwd = turn.input.runtimePolicy.cwd;
        const again = turn.branches === 0 ? "" : `-${turn.branches + 1}`;
        const threadKey = (thread?.nativeThreadRef?.nativeId ?? turn.input.threadId)
          .replaceAll(/[^a-z0-9]/giu, "")
          .slice(-8);
        const branch =
          cwd === null || cwd === undefined
            ? Result.fail("This thread has no project folder.")
            : yield* commitCloudPatch({
                cwd,
                environment: options.environment,
                change,
                branch: `${options.machine.branchPrefix}/${threadKey}-${turn.input.providerTurnOrdinal}${again}`,
                subject: turn.input.appThread.title.trim() || `Changes from ${MACHINE}`,
                author: MACHINE,
              }).pipe(
                Effect.mapError((error) => error.message),
                Effect.result,
              );
        if (Result.isFailure(branch)) {
          return `The changes did not become a branch. ${branch.failure} Here is what arrived:\n\n\`\`\`\`diff\n${change.patch}\`\`\`\``;
        }
        const saved = `Saved as local branch \`${branch.success.branch}\`, ${branch.success.fileCount} ${branch.success.fileCount === 1 ? "file" : "files"}. Nothing was merged.`;
        turn.branches += 1;
        stored.set(change.tree, saved);
        return saved;
      });

      const publishMessage = Effect.fnUntraced(function* (
        turn: ActiveTurn,
        received: string,
        phase: string | undefined,
      ) {
        const { text: words, patch } = takeCloudPatch(received);
        const text =
          patch === undefined
            ? words
            : [words, yield* storePatch(turn, patch)].filter((part) => part !== "").join("\n\n");
        const now = yield* DateTime.now;
        const { base, nativeItemId } = nextRow(turn, now);
        const messageId = idAllocator.derive.messageFromProviderItem({ driver, nativeItemId });
        yield* emitNode(turn, base, "assistant_message");
        yield* emit({
          type: "message.updated",
          driver,
          message: {
            id: messageId,
            threadId: base.threadId,
            runId: base.runId,
            nodeId: base.nodeId,
            role: "assistant",
            text,
            attachments: [],
            streaming: false,
            createdBy: "agent",
            creationSource: "provider",
            createdAt: now,
            updatedAt: now,
          },
        });
        yield* emit({
          type: "turn_item.updated",
          driver,
          turnItem: {
            ...base,
            type: "assistant_message",
            ...(isMessagePhase(phase) ? { phase } : {}),
            messageId,
            text,
            streaming: false,
          },
        });
      });

      const finish = Effect.fn("CloudMachineAdapter.finish")(function* (
        turn: ActiveTurn,
        outcome:
          | { readonly status: "completed" | "interrupted" }
          | { readonly status: "failed"; readonly detail: string; readonly promptDropped?: true },
      ) {
        if (active !== turn) return;
        active = undefined;
        const completedAt = yield* DateTime.now;
        yield* emit({
          type: "provider_turn.updated",
          driver,
          threadId: turn.input.threadId,
          providerTurn: { ...turn.providerTurn, status: outcome.status, completedAt },
        });
        yield* updateThread({ status: "idle" });
        const common = {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.input.providerThread.id,
          providerTurnId: turn.providerTurn.id,
          runOrdinal: turn.input.runOrdinal,
          threadDisposition: "reusable",
        } as const;
        if (outcome.status !== "failed") {
          yield* updateSession({ status: "ready", lastError: null });
          yield* emit({ ...common, status: outcome.status, failure: null });
          return;
        }
        const failure = makeProviderFailure({
          class: USAGE_LIMIT.test(outcome.detail) ? "usage_limit" : "provider_error",
          message: outcome.detail,
        });
        yield* updateSession({ status: "ready", lastError: failure.message });
        const { base } = nextRow(turn, completedAt);
        yield* emit({
          type: "turn_item.updated",
          driver,
          turnItem: makeProviderFailureTurnItem({
            driver,
            threadId: turn.input.threadId,
            runId: turn.input.runId,
            nodeId: turn.input.rootNodeId,
            providerThreadId: turn.input.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            itemOrdinal: base.ordinal,
            failure,
            occurredAt: completedAt,
          }),
        });
        yield* emit({
          ...common,
          status: "failed",
          failure,
          failureItemOrdinal: base.ordinal,
          ...(outcome.promptDropped ? { promptDropped: true } : {}),
        });
      }, Effect.uninterruptible);

      /** Everything between accepting a message and its answer, so Stop can end any part of it. */
      const deliver = Effect.fn("CloudMachineAdapter.deliver")(function* (turn: ActiveTurn) {
        const { message, runtimePolicy, inlineContextLength, onPromptOffer } = turn.input;
        const earlierFiles = turn.input.inlineAttachmentCount ?? 0;
        const refuse = (detail: string) =>
          finish(turn, { status: "failed", detail, promptDropped: true });
        // T3 puts earlier messages and notes about this computer before the user's words.
        const words = message.text.slice(inlineContextLength ?? 0);
        if (message.attachments.length > earlierFiles) {
          return yield* refuse(
            `${MACHINE} cannot receive files from T3 Code yet. Send the message without attachments.`,
          );
        }
        if (words.trim() === "") return yield* refuse(`${MACHINE} needs a message with text.`);
        if (stopping !== undefined) {
          // It can still be naming the conversation this message continues.
          yield* publishNotice(turn, `Your message waits until ${MACHINE} has stopped.`);
          const stopped = yield* Fiber.await(stopping);
          stopping = undefined;
          if (stopped._tag === "Failure" || !stopped.value) {
            yield* publishNotice(
              turn,
              `${MACHINE} did not confirm that it stopped, so earlier work can continue there.`,
            );
          }
        }
        const nativeThreadId = thread?.nativeThreadRef?.nativeId ?? undefined;
        const started = nativeThreadId !== undefined;
        if (!started && options.machine.startsForPeopleOnly && message.createdBy !== "user") {
          return yield* refuse(
            `${MACHINE} starts work only from a message a person sends, not from a schedule or an agent.`,
          );
        }
        const cwd = runtimePolicy.cwd;
        // Checked on every message: the thread's folder can move to code that must not leave.
        const repository =
          cwd === null || cwd === undefined
            ? Result.succeed(undefined)
            : yield* resolveCloudRepository({
                cwd,
                environment: options.environment,
                machine: MACHINE,
                started,
              }).pipe(Effect.result);
        if (Result.isFailure(repository)) return yield* refuse(repository.failure.message);
        const place = repository.success;
        if (!started && place?.hasUncommittedChanges) {
          yield* publishNotice(
            turn,
            `${MACHINE} starts from commit ${place.commit.slice(0, 10)} on GitHub. Uncommitted changes on this computer are not included.`,
          );
        }
        if (onPromptOffer !== undefined || earlierFiles > 0) {
          yield* publishNotice(
            turn,
            `${MACHINE} received only this message. What was said here before stayed on this computer.`,
          );
        }
        if (active !== turn) return;
        turn.sent = true;
        if (nativeThreadId !== undefined) turn.nativeId = nativeThreadId;
        const { failure } = yield* options.machine.send({
          folder: emptyFolder,
          repositoryUrl: place?.url,
          prompt: started
            ? place === undefined
              ? words
              : followUpPrompt(words)
            : firstPrompt(MACHINE, words, place),
          modelSelection: turn.input.modelSelection,
          // A later title can quote messages the cloud never received.
          title: turn.input.runOrdinal === 1 ? turn.input.appThread.title.trim() : "",
          attemptId: turn.input.attemptId,
          nativeThreadId,
          onNativeThread: (nativeId) => {
            turn.nativeId = nativeId;
            return updateThread(
              { nativeThreadRef: { driver, nativeId, strength: "strong" } },
              active !== turn,
            ).pipe(Effect.andThen(Deferred.succeed(turn.named, undefined)));
          },
          onNotice: (message_) => publishNotice(turn, message_),
          onAnswer: (text, phase) => publishMessage(turn, text, phase),
        });
        yield* finish(
          turn,
          failure === undefined ? { status: "completed" } : { status: "failed", detail: failure },
        );
      });

      const start = Effect.fn("CloudMachineAdapter.startTurn")(function* (
        turnInput: ProviderAdapter.ProviderAdapterTurnInput,
      ) {
        if (thread === undefined || thread.id !== turnInput.providerThread.id) {
          return yield* protocolError("This thread is not attached to this session");
        }
        if (active !== undefined) {
          return yield* protocolError("A turn is already running", {
            reason: "previous_turn_active",
          });
        }
        const startedAt = yield* DateTime.now;
        const nativeTurnId = `${options.instanceId}:${turnInput.attemptId}`;
        const turn: ActiveTurn = {
          input: turnInput,
          startedAt,
          rows: 0,
          sent: false,
          branches: 0,
          named: yield* Deferred.make<void>(),
          providerTurn: {
            id: idAllocator.derive.providerTurn({ driver, nativeTurnId }),
            providerThreadId: turnInput.providerThread.id,
            nodeId: turnInput.rootNodeId,
            runAttemptId: turnInput.attemptId,
            nativeTurnRef: { driver, nativeId: nativeTurnId, strength: "weak" },
            ordinal: turnInput.providerTurnOrdinal,
            status: "running",
            startedAt,
            completedAt: null,
            model: turnInput.modelSelection.model,
          },
        };
        active = turn;
        yield* (turnInput.onPromptOffer ?? Effect.void).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              active = undefined;
            }),
          ),
        );
        // Stop can come while the offer is recorded; it has ended the turn then.
        if (active !== turn) return;
        thread = turnInput.providerThread;
        yield* emit({
          type: "provider_turn.updated",
          driver,
          threadId: turnInput.threadId,
          providerTurn: turn.providerTurn,
        });
        yield* updateThread({
          status: "active",
          firstRunOrdinal: thread.firstRunOrdinal ?? turnInput.runOrdinal,
          lastRunOrdinal: turnInput.runOrdinal,
        });
        const lastModel = turnInput.providerThread.nativeThreadRef === null ? null : session.model;
        yield* updateSession({ status: "running", model: turnInput.modelSelection.model });
        // Every vendor keeps the model a conversation started with.
        if (lastModel !== null && lastModel !== turnInput.modelSelection.model) {
          yield* publishNotice(
            turn,
            `${MACHINE} keeps the model this conversation started with. Start a new thread to use another one.`,
          );
        }
        turn.fiber = yield* deliver(turn).pipe(
          Effect.catch((error) =>
            finish(turn, {
              status: "failed",
              detail: `${MACHINE} could not be reached: ${error.message}`,
            }),
          ),
          Effect.catchDefect((defect) =>
            Effect.logError("Cloud machine turn failed", defect).pipe(
              Effect.andThen(
                finish(turn, { status: "failed", detail: `${MACHINE} could not run this turn.` }),
              ),
            ),
          ),
          Effect.provide(services),
          Effect.interruptible,
          Effect.forkIn(scope),
        );
        // Uninterruptible: a turn reserved without its fiber would block every later message.
      }, Effect.uninterruptible);

      const attach = Effect.fnUntraced(function* (input_: {
        readonly threadId: OrchestrationV2ProviderThread["appThreadId"];
        readonly existing: OrchestrationV2ProviderThread | undefined;
      }) {
        const now = yield* DateTime.now;
        thread =
          input_.existing === undefined
            ? {
                id: idAllocator.derive.providerThread({
                  driver,
                  providerInstanceId: options.instanceId,
                  // The cloud names a thread only once its first message is sent.
                  nativeThreadId: `${input.providerSessionId}:${input_.threadId}`,
                }),
                driver,
                providerInstanceId: options.instanceId,
                providerSessionId: input.providerSessionId,
                appThreadId: input_.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }
            : {
                ...input_.existing,
                providerSessionId: input.providerSessionId,
                status: "idle",
                updatedAt: now,
              };
        yield* emit({ type: "provider_thread.updated", driver, providerThread: thread });
        return thread;
      });

      /** Whether the vendor's machine confirmed that it stopped. */
      const stopMachine = Effect.fn("CloudMachineAdapter.stopMachine")(function* (
        turn: ActiveTurn,
        stop: NonNullable<CloudMachine<E>["stop"]>,
      ) {
        // Work whose name never arrived here could not be stopped at all.
        if (turn.fiber !== undefined && turn.nativeId === undefined) {
          yield* Effect.raceFirst(Deferred.await(turn.named), Fiber.await(turn.fiber));
        }
        if (turn.fiber !== undefined) yield* Fiber.interrupt(turn.fiber);
        if (turn.nativeId === undefined) return false;
        return yield* stop(turn.nativeId).pipe(
          Effect.timeout("1 minute"),
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning("A cloud machine could not be stopped", cause).pipe(Effect.as(false)),
          ),
        );
      });

      return {
        instanceId: options.instanceId,
        driver,
        providerSessionId: input.providerSessionId,
        providerSession: session,
        events: Stream.fromQueue(events),
        ensureThread: (args) =>
          attach({
            threadId: args.threadId,
            existing:
              args.forceNewNativeThread && args.existingProviderThread !== undefined
                ? { ...args.existingProviderThread, nativeThreadRef: null }
                : args.existingProviderThread,
          }),
        resumeThread: (args) =>
          attach({ threadId: args.providerThread.appThreadId, existing: args.providerThread }),
        startTurn: (args) =>
          start(args).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver,
                  threadId: args.threadId,
                  providerThreadId: args.providerThread.id,
                  runId: args.runId,
                  cause,
                }),
            ),
          ),
        steerTurn: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterSteerRunUnsupportedError({
              driver,
              providerThreadId: args.providerThread.id,
            }),
          ),
        interruptTurn: Effect.fn("CloudMachineAdapter.interruptTurn")(function* (args) {
          const turn = active;
          if (turn === undefined || turn.providerTurn.id !== args.providerTurnId) return;
          let stopped: boolean | undefined = false;
          if (turn.sent && options.machine.stop !== undefined) {
            turn.stopping ??= yield* stopMachine(turn, options.machine.stop).pipe(
              Effect.provide(services),
              Effect.forkIn(scope),
            );
            stopped = Option.getOrUndefined(
              yield* Fiber.join(turn.stopping).pipe(Effect.timeoutOption(STOP_WAIT)),
            );
            if (stopped === undefined) stopping = turn.stopping;
          } else if (turn.fiber !== undefined) {
            yield* Fiber.interrupt(turn.fiber);
          }
          if (active !== turn) return;
          if (turn.sent && stopped !== true) {
            yield* publishNotice(
              turn,
              stopped === undefined
                ? `${MACHINE} has not confirmed yet that it stopped. T3 Code keeps trying, and your next message waits for that.`
                : `T3 Code stopped listening, but ${MACHINE} was not stopped, so work it already started can continue there.${turn.nativeId === undefined ? "" : " Your next message waits for it and also brings back its changes."}`,
            );
          }
          yield* finish(turn, { status: "interrupted" });
        }),
        respondToRuntimeRequest: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
              driver,
              requestId: args.requestId,
              cause: `${MACHINE} asks for no approvals.`,
            }),
          ),
        readThreadSnapshot: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
              driver,
              providerThreadId: args.providerThread.id,
              cause: `${MACHINE} does not return a thread's history.`,
            }),
          ),
        rollbackThread: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterRollbackThreadError({
              driver,
              providerThreadId: args.providerThread.id,
              checkpointId: args.target.checkpointId,
              cause: `${MACHINE} cannot roll back a conversation.`,
            }),
          ),
        forkThread: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterForkThreadError({
              driver,
              providerThreadId: args.sourceProviderThread.id,
              cause: `${MACHINE} cannot fork a conversation.`,
            }),
          ),
      } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
    }),
  });
});
