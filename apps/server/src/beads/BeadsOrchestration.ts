// Unified Beads orchestration shared by Magic Composer, Lifecycle Hooks, and BeadsBranchMerge.
// Every operation here is idempotent and keyed so no two engines ever duplicate work.
import { CommandId, MessageId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BEADS_MESSAGE_KEY,
  BEADS_THREAD_KEY,
  BEADS_WAITING_OWNER_LABEL,
  type BeadsThreadIssue,
} from "@t3tools/contracts/beads";
import type {
  DecisionEngineQuestion,
  DecisionEngineSettings,
} from "@t3tools/contracts/decisionEngine";
import type { LifecycleHookDecisionRoute } from "@t3tools/contracts/lifecycleHooks";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import { resolveEffectiveMagicComposerForScope } from "@t3tools/shared/magicComposer";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import { buildExecOptions } from "../magicComposer/routing.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as BeadsService from "./BeadsService.ts";

const MATCH_ACTOR_PREFIX = "t3:";
const DECISION_ACTOR = "t3:lifecycle-decision";
const WAITING_ACTOR = "t3:lifecycle-waiting";
const MERGE_CHAIN_ACTOR = "t3:merge-chain";
export const UNIFIED_CHAIN_BEAD_RULE_ID = "unified:chain-bead";
const OPEN_BEADS_LIMIT = 30;
const MATCH_TIMEOUT = Duration.seconds(15);
const JUDGE_TIMEOUT = Duration.seconds(30);
const MATCH_MIN_CONFIDENCE = 0.75;
const MAX_CHAINED_BEADS_PER_MERGE = 2;

const reconcileLockEntries = new Map<
  string,
  { readonly semaphore: Semaphore.Semaphore; users: number }
>();

const withReconcileLock = <A, E, R>(
  key: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const existing = reconcileLockEntries.get(key);
      if (existing !== undefined) {
        existing.users += 1;
        return existing.semaphore;
      }
      const semaphore = Semaphore.makeUnsafe(1);
      reconcileLockEntries.set(key, { semaphore, users: 1 });
      return semaphore;
    }),
    (semaphore) => semaphore.withPermit(effect),
    () =>
      Effect.sync(() => {
        const existing = reconcileLockEntries.get(key);
        if (existing === undefined) return;
        if (existing.users <= 1) reconcileLockEntries.delete(key);
        else existing.users -= 1;
      }),
  );

export const hasConfiguredDecisionKey = (decisionEngine: DecisionEngineSettings): boolean => {
  const key = decisionEngine.engine === "jev" ? decisionEngine.jevKey : decisionEngine.geminiKey;
  return typeof key === "string" ? key.trim() !== "" : true;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const itemsOf = (page: unknown): ReadonlyArray<unknown> => {
  const items = asRecord(page)?.items;
  return Array.isArray(items) ? items : [];
};

const clip = (text: string, max: number) => {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length <= max ? single : `${single.slice(0, max - 1).trimEnd()}…`;
};

const assigneeThreadIdOf = (assignee: string | null | undefined): ThreadId | null => {
  if (!assignee || !assignee.startsWith(MATCH_ACTOR_PREFIX)) return null;
  const raw = assignee.slice(MATCH_ACTOR_PREFIX.length).trim();
  return raw.length > 0 ? ThreadId.make(raw) : null;
};

const openedByThreadIdOf = (raw: Record<string, unknown> | undefined): ThreadId | null => {
  const opened = asRecord(raw?.metadata)?.[BEADS_THREAD_KEY];
  return typeof opened === "string" && opened.trim() !== "" ? ThreadId.make(opened) : null;
};

const isActiveUserThread = (
  shell: OrchestrationV2ThreadShell | null,
): shell is OrchestrationV2ThreadShell =>
  shell !== null &&
  shell.deletedAt === null &&
  shell.archivedAt === null &&
  shell.settledAt === null &&
  shell.settledOverride !== "settled";

export interface ThreadOpenBead extends BeadsThreadIssue {
  readonly description: string;
}

/**
 * Finds open or in-progress Beads belonging to `threadId`, whether stamped via `t3_thread`
 * metadata (created by this thread) or claimed via `assignee: "t3:<threadId>"`.
 */
const openBeadsForThread = Effect.fn("BeadsOrchestration.openBeadsForThread")(function* (
  beads: BeadsService.BeadsService["Service"],
  projectId: ProjectId,
  threadId: ThreadId,
  ownerLabel: string,
): Effect.fn.Return<ReadonlyArray<ThreadOpenBead>> {
  const [byMetadata, byAssignee] = yield* Effect.all(
    [
      beads
        .request(projectId, {
          method: "GET",
          path: "/issues",
          query: {
            metadata_field: [`${BEADS_THREAD_KEY}=${threadId}`],
            status: ["open", "in_progress"],
            limit: OPEN_BEADS_LIMIT,
          },
        })
        .pipe(Effect.orElseSucceed(() => null)),
      beads
        .request(projectId, {
          method: "GET",
          path: "/issues",
          query: {
            assignee: `${MATCH_ACTOR_PREFIX}${threadId}`,
            status: ["open", "in_progress"],
            limit: OPEN_BEADS_LIMIT,
          },
        })
        .pipe(Effect.orElseSucceed(() => null)),
    ],
    { concurrency: 2 },
  );

  const rawById = new Map<string, Record<string, unknown>>();
  for (const item of [...itemsOf(byMetadata), ...itemsOf(byAssignee)]) {
    const record = asRecord(item);
    if (typeof record?.id === "string" && !rawById.has(record.id)) {
      rawById.set(record.id, record);
    }
  }
  const issues = BeadsService.toThreadIssues([...rawById.values()], ownerLabel);
  return issues
    .filter(
      (issue) =>
        (issue.status === "open" || issue.status === "in_progress") &&
        (!issue.assignee || issue.assignee === `${MATCH_ACTOR_PREFIX}${threadId}`),
    )
    .map((issue) => {
      const raw = rawById.get(issue.id);
      return {
        ...issue,
        description: typeof raw?.description === "string" ? raw.description : "",
      };
    });
});

export interface OpenProjectBeadSummary {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly assignee: string | null;
  readonly assigneeThreadId: ThreadId | null;
  /** The thread that opened it, which owns it while nobody claimed it. */
  readonly openedByThreadId: ThreadId | null;
  readonly description: string;
  readonly waitingOwner: boolean;
}

export const listOpenProjectBeads = Effect.fn("BeadsOrchestration.listOpenProjectBeads")(function* (
  beads: BeadsService.BeadsService["Service"],
  projectId: ProjectId,
  ownerLabel: string,
  limit = OPEN_BEADS_LIMIT,
): Effect.fn.Return<ReadonlyArray<OpenProjectBeadSummary>> {
  const page = yield* beads
    .request(projectId, {
      method: "GET",
      path: "/issues",
      query: { status: ["open", "in_progress"], limit, sort: "priority" },
    })
    .pipe(Effect.orElseSucceed(() => null));
  const rawById = new Map<string, Record<string, unknown>>();
  for (const item of itemsOf(page)) {
    const record = asRecord(item);
    if (typeof record?.id === "string") rawById.set(record.id, record);
  }
  return BeadsService.toThreadIssues([...rawById.values()], ownerLabel)
    .filter((issue) => issue.status === "open" || issue.status === "in_progress")
    .map((issue) => {
      const raw = rawById.get(issue.id);
      return {
        id: issue.id,
        title: issue.title,
        status: issue.status,
        assignee: issue.assignee,
        assigneeThreadId: assigneeThreadIdOf(issue.assignee),
        openedByThreadId: openedByThreadIdOf(raw),
        description: typeof raw?.description === "string" ? raw.description : "",
        waitingOwner: issue.waitingOwner,
      };
    });
});

export type ReconcileThreadBeadResult =
  | { readonly status: "unavailable" }
  | { readonly status: "already-linked"; readonly issueId: string }
  | { readonly status: "linked"; readonly issueId: string; readonly issueTitle: string }
  | { readonly status: "created"; readonly issueId: string }
  | {
      readonly status: "duplicate";
      readonly issueId: string;
      readonly issueTitle: string;
      readonly activeThreadId: ThreadId;
      readonly activeThreadTitle: string;
    }
  | {
      readonly status: "owned-elsewhere";
      readonly issueId: string;
      readonly issueTitle: string;
      readonly owner: string;
    }
  | { readonly status: "not-created" }
  | { readonly status: "uncertain" };

/**
 * Single unified entry point for matching an incoming thread/message to an existing open Bead
 * (preventing duplicate work if another active thread already owns it) or creating a new Bead.
 * Called by both Magic Composer delivery and the `thread_opened` lifecycle hook; keyed and
 * idempotent so the second caller is a fast no-op.
 */
export const reconcileThreadBead = Effect.fn("BeadsOrchestration.reconcileThreadBead")(
  function* (input: {
    readonly beads: BeadsService.BeadsService["Service"];
    readonly decisionEngine: DecisionEngine.DecisionEngine["Service"];
    readonly threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">;
    readonly settings: ServerSettingsValue;
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly title: string;
    readonly text: string;
    readonly allowCreate?: boolean;
    /**
     * When true (used for Magic Composer follow-ups into an existing thread), idempotency only
     * deduplicates the exact `messageId` so a second distinct task in the same thread is still
     * matched or created instead of silently returning the first Bead.
     */
    readonly matchExistingMessageOnly?: boolean;
  }): Effect.fn.Return<ReconcileThreadBeadResult> {
    const { beads, decisionEngine, threads, settings, projectId, threadId, messageId } = input;
    if (typeof beads.canServe !== "function" || typeof beads.request !== "function") {
      if (input.allowCreate === false || beads.createMagicComposerTask === undefined) {
        return { status: "unavailable" };
      }
      return yield* beads.createMagicComposerTask({
        projectId,
        threadId,
        messageId,
        title: input.title,
      });
    }
    if (!(yield* beads.canServe(projectId))) return { status: "unavailable" };

    return yield* withReconcileLock(
      `${projectId}:${threadId}`,
      Effect.gen(function* () {
        // 1. Idempotency check: if this message (or thread, when opening a thread) already has a linked Bead, stop immediately.
        const existing = yield* openBeadsForThread(
          beads,
          projectId,
          threadId,
          settings.beads.ownerLabel,
        );
        const exactMessage = existing.find((bead) => bead.sourceMessageId === messageId);
        if (exactMessage !== undefined) {
          return { status: "already-linked", issueId: exactMessage.id } as const;
        }
        if (
          input.matchExistingMessageOnly !== true &&
          existing.length > 0 &&
          existing[0] !== undefined
        ) {
          return { status: "already-linked", issueId: existing[0].id } as const;
        }

        // Also check closed beads stamped with this exact message so a quick close never recreates it.
        const byMessage = yield* beads
          .request(projectId, {
            method: "GET",
            path: "/issues",
            query: {
              metadata_field: [
                `${BEADS_THREAD_KEY}=${threadId}`,
                `${BEADS_MESSAGE_KEY}=${messageId}`,
              ],
              status: ["open", "in_progress", "blocked", "deferred", "closed"],
              limit: 5,
            },
          })
          .pipe(Effect.orElseSucceed(() => null));
        const firstMessageBead = itemsOf(byMessage)
          .map(asRecord)
          .find((record) => typeof record?.id === "string");
        if (typeof firstMessageBead?.id === "string") {
          return { status: "already-linked", issueId: firstMessageBead.id } as const;
        }

        // 2. Search existing open Beads in the project via Decision Engine.
        const openBeads = yield* listOpenProjectBeads(
          beads,
          projectId,
          settings.beads.ownerLabel,
          OPEN_BEADS_LIMIT,
        );
        if (openBeads.length > 0 && hasConfiguredDecisionKey(settings.decisionEngine)) {
          const criteria: Record<string, string> = {
            none: "None of the existing open Beads match this request; it is a distinct new task.",
          };
          openBeads.forEach((bead, index) => {
            const ownerNote = bead.assignee ? ` [assigned: ${bead.assignee}]` : " [unassigned]";
            const desc = bead.description ? `: ${clip(bead.description, 160)}` : "";
            criteria[`b${index}`] = clip(
              `Existing Bead ${bead.id}: ${bead.title}${ownerNote}${desc}`,
              400,
            );
          });
          const promptBody = input.text.trim() || input.title.trim();
          const decided = yield* decisionEngine
            .decide({
              state: [
                "A new thread or task was opened with this prompt:",
                clip(promptBody, 4_000),
                "",
                "Open Beads in this project:",
                ...openBeads.map(
                  (bead, index) =>
                    `b${index}: ${bead.id} (${bead.status}${bead.assignee ? `, ${bead.assignee}` : ""}) - ${bead.title}`,
                ),
              ].join("\n"),
              questions: {
                match: {
                  type: "choice",
                  instructions:
                    "Does this request refer to the same task as one of the existing open Beads? Choose a Bead only if it is clearly the same task; otherwise choose none.",
                  criteria,
                },
              },
            })
            .pipe(Effect.timeout(MATCH_TIMEOUT), Effect.result);

          if (Result.isSuccess(decided)) {
            const answer = decided.success.answers.match;
            if (
              answer?.type === "choice" &&
              answer.choice !== "none" &&
              answer.confidence >= MATCH_MIN_CONFIDENCE
            ) {
              const matchIdx = /^b(\d+)$/.exec(answer.choice);
              const matched = matchIdx ? openBeads[Number(matchIdx[1])] : undefined;
              if (matched !== undefined) {
                const actor = `${MATCH_ACTOR_PREFIX}${threadId}`;
                if (matched.assignee === actor) {
                  return { status: "already-linked", issueId: matched.id } as const;
                }
                if (
                  matched.assignee !== null &&
                  matched.assignee !== "" &&
                  matched.assignee !== actor
                ) {
                  // Protect non-T3 owners (people or external tools) and threads unknown on this host.
                  if (matched.assigneeThreadId === null) {
                    return {
                      status: "owned-elsewhere",
                      issueId: matched.id,
                      issueTitle: matched.title,
                      owner: matched.assignee,
                    } as const;
                  }
                  const sibling = yield* threads
                    .getThreadShell(matched.assigneeThreadId)
                    .pipe(Effect.orElseSucceed(() => null));
                  if (sibling === null) {
                    return {
                      status: "owned-elsewhere",
                      issueId: matched.id,
                      issueTitle: matched.title,
                      owner: matched.assignee,
                    } as const;
                  }
                  if (isActiveUserThread(sibling)) {
                    return {
                      status: "duplicate",
                      issueId: matched.id,
                      issueTitle: matched.title,
                      activeThreadId: sibling.id,
                      activeThreadTitle: sibling.title,
                    } as const;
                  }
                }
                if (
                  !matched.assignee &&
                  matched.openedByThreadId !== null &&
                  matched.openedByThreadId !== threadId
                ) {
                  const opener = yield* threads
                    .getThreadShell(matched.openedByThreadId)
                    .pipe(Effect.orElseSucceed(() => null));
                  if (isActiveUserThread(opener)) {
                    return {
                      status: "duplicate",
                      issueId: matched.id,
                      issueTitle: matched.title,
                      activeThreadId: opener.id,
                      activeThreadTitle: opener.title,
                    } as const;
                  }
                }
                // Only use atomic `:claim` (never an unconditional PATCH overwrite) so concurrent
                // owners or existing assignees can never be clobbered by a TOCTOU race.
                const claimed = yield* beads
                  .request(projectId, {
                    method: "POST",
                    path: `/issues/${encodeURIComponent(matched.id)}:claim`,
                    body: { actor },
                  })
                  .pipe(Effect.result);
                if (Result.isSuccess(claimed)) {
                  return {
                    status: "linked",
                    issueId: matched.id,
                    issueTitle: matched.title,
                  } as const;
                }
                return { status: "uncertain" } as const;
              }
            }
          }
        }

        // 3. No matching Bead found -> create one if allowed.
        if (input.allowCreate === false) return { status: "not-created" } as const;
        if (beads.createMagicComposerTask === undefined) return { status: "not-created" } as const;
        const created = yield* beads.createMagicComposerTask({
          projectId,
          threadId,
          messageId,
          title: input.title,
        });
        return created;
      }),
    );
  },
);

const holdBeadForOwner = (
  beads: BeadsService.BeadsService["Service"],
  projectId: ProjectId,
  bead: ThreadOpenBead,
  actor: string,
  note: string,
) =>
  bead.waitingOwner
    ? Effect.void
    : beads
        .request(projectId, {
          method: "POST",
          path: `/issues/${encodeURIComponent(bead.id)}/comments`,
          body: { author: actor, text: note },
        })
        .pipe(
          Effect.andThen(
            beads.request(projectId, {
              method: "PATCH",
              path: `/issues/${encodeURIComponent(bead.id)}`,
              body: { actor, patch: { add_labels: [BEADS_WAITING_OWNER_LABEL] } },
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not mark a Bead as waiting-owner", {
              projectId,
              beadId: bead.id,
              cause,
            }),
          ),
        );

/**
 * Judges each candidate open Bead individually against the run's evidence (fail-closed)
 * so a `"done"` verdict or multi-Bead PR merge never closes unrelated or future Beads.
 */
const judgeOpenBeadsDone = Effect.fn("BeadsOrchestration.judgeOpenBeadsDone")(function* (input: {
  readonly decisionEngine: DecisionEngine.DecisionEngine["Service"];
  readonly settings: ServerSettingsValue;
  readonly candidates: ReadonlyArray<ThreadOpenBead>;
  readonly evidence: string;
}): Effect.fn.Return<ReadonlySet<string>> {
  const { decisionEngine, settings, candidates, evidence } = input;
  if (candidates.length === 0 || !hasConfiguredDecisionKey(settings.decisionEngine)) {
    return new Set();
  }
  const questions: Record<string, DecisionEngineQuestion> = {};
  candidates.forEach((bead, index) => {
    questions[`b${index}`] = {
      type: "noul",
      instructions: `Is task ${bead.id} "${clip(bead.title, 300)}" finished?`,
      criteria: {
        true: "The recorded evidence shows the work this task asks for was carried out and nothing in it is left to do. The agent saying so is not enough.",
        false:
          "Work remains, it failed, it was only planned or discussed, or the evidence does not show it.",
      },
    };
  });
  const state = [
    "Open tasks on this thread:",
    ...candidates.map((bead) => {
      const desc = bead.description.trim() === "" ? "" : ` - ${clip(bead.description, 400)}`;
      return `- ${bead.id}: ${clip(bead.title, 300)}${desc}`;
    }),
    "",
    "Recorded evidence:",
    clip(evidence, 24_000),
  ].join("\n");
  const decided = yield* decisionEngine
    .decide({ state, questions })
    .pipe(Effect.timeout(JUDGE_TIMEOUT), Effect.result);
  if (Result.isFailure(decided)) return new Set();
  const { judgeDoneThreshold, judgeConfidence } = settings.beads;
  const doneIds = new Set<string>();
  candidates.forEach((bead, index) => {
    const answer = decided.success.answers[`b${index}`];
    if (
      answer?.type === "noul" &&
      answer.noul >= judgeDoneThreshold &&
      answer.confidence >= judgeConfidence
    ) {
      doneIds.add(bead.id);
    }
  });
  return doneIds;
});

/** Updates a thread's open Beads to match a `run_settled` decision verdict. */
export const syncThreadBeadsForDecision = Effect.fn(
  "BeadsOrchestration.syncThreadBeadsForDecision",
)(function* (input: {
  readonly beads: BeadsService.BeadsService["Service"];
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly ownerLabel: string;
  readonly route: LifecycleHookDecisionRoute;
  readonly reason: string;
  readonly note?: string;
  /** Respects `settings.beads.judgeEnabled`: when false, never auto-closes Beads on `done`. */
  readonly allowAutoClose?: boolean;
  /** Required to judge each open Bead individually before closing on `done` (fail-closed if omitted). */
  readonly decisionEngine?: DecisionEngine.DecisionEngine["Service"];
  readonly settings?: ServerSettingsValue;
  readonly evidence?: string;
  /** Re-checked after the Decision Engine returns so a thread that resumed meanwhile does not close Beads. */
  readonly checkThreadStillReady?: () => Effect.Effect<boolean>;
}): Effect.fn.Return<ReadonlyArray<string>> {
  const { beads, projectId, threadId, ownerLabel, route, reason, note } = input;
  const allowAutoClose = input.allowAutoClose !== false;
  if (!(yield* beads.canServe(projectId))) return [];
  const open = yield* openBeadsForThread(beads, projectId, threadId, ownerLabel);
  if (open.length === 0) return [];
  const updated: string[] = [];

  if (route === "done") {
    if (!allowAutoClose) return [];
    const candidates = open.filter((bead) => !bead.waitingOwner);
    if (
      candidates.length === 0 ||
      input.decisionEngine === undefined ||
      input.settings === undefined
    ) {
      return [];
    }
    const doneIds = yield* judgeOpenBeadsDone({
      decisionEngine: input.decisionEngine,
      settings: input.settings,
      candidates,
      evidence: input.evidence ?? reason,
    });
    if (doneIds.size === 0) return [];
    if (input.checkThreadStillReady !== undefined && !(yield* input.checkThreadStillReady())) {
      return [];
    }
    for (const bead of candidates) {
      if (!doneIds.has(bead.id)) continue;
      if (bead.ownerCloses) {
        yield* holdBeadForOwner(
          beads,
          projectId,
          bead,
          DECISION_ACTOR,
          `Decision hook marked work done (${reason}). Only you close this task, so it waits for you.`,
        );
        updated.push(bead.id);
      } else {
        const res = yield* beads
          .request(projectId, {
            expectedAssignee: bead.assignee,
            method: "POST",
            path: `/issues/${encodeURIComponent(bead.id)}:close`,
            body: { actor: DECISION_ACTOR, reason: `Closed by lifecycle decision: ${reason}` },
          })
          .pipe(Effect.orElseSucceed(() => BeadsService.AUTO_CLOSE_SKIPPED));
        if (res !== BeadsService.AUTO_CLOSE_SKIPPED) updated.push(bead.id);
      }
    }
    return updated;
  }

  for (const bead of open) {
    if (route === "notify") {
      yield* holdBeadForOwner(
        beads,
        projectId,
        bead,
        DECISION_ACTOR,
        `Waiting on owner after turn: ${reason}`,
      );
      updated.push(bead.id);
    } else if (note !== undefined && note.trim() !== "") {
      yield* beads
        .request(projectId, {
          method: "POST",
          path: `/issues/${encodeURIComponent(bead.id)}/comments`,
          body: { author: DECISION_ACTOR, text: note },
        })
        .pipe(Effect.catchCause(() => Effect.void));
      updated.push(bead.id);
    }
  }
  return updated;
});

/** Marks open Beads on a thread with `waiting-owner` when a `run_waiting` prompt needs the owner. */
export const markThreadBeadsWaitingOwner = Effect.fn(
  "BeadsOrchestration.markThreadBeadsWaitingOwner",
)(function* (input: {
  readonly beads: BeadsService.BeadsService["Service"];
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly ownerLabel: string;
  readonly reason: string;
}): Effect.fn.Return<ReadonlyArray<string>> {
  const { beads, projectId, threadId, ownerLabel, reason } = input;
  if (!(yield* beads.canServe(projectId))) return [];
  const open = yield* openBeadsForThread(beads, projectId, threadId, ownerLabel);
  if (open.length === 0) return [];
  for (const bead of open) {
    yield* holdBeadForOwner(beads, projectId, bead, WAITING_ACTOR, reason);
  }
  return open.map((bead) => bead.id);
});

export interface ChainedBeadLaunch {
  readonly beadId: string;
  readonly beadTitle: string;
  readonly threadId: ThreadId;
}

const noteNotStarted = (
  beads: BeadsService.BeadsService["Service"],
  projectId: ProjectId,
  beadId: string,
) =>
  beads
    .request(projectId, {
      method: "POST",
      path: `/issues/${encodeURIComponent(beadId)}/comments`,
      body: {
        author: MERGE_CHAIN_ACTOR,
        text: "This task was unblocked but could not be started automatically. Start it yourself.",
      },
    })
    .pipe(Effect.catchCause(() => Effect.void));

/** Picks an execution model for a chained Bead using Magic Composer's rotation + Decision Engine. */
const pickChainedBeadModel = Effect.fn("BeadsOrchestration.pickChainedBeadModel")(
  function* (input: {
    readonly settings: ServerSettingsValue;
    readonly projectId: ProjectId;
    readonly projectRow: ProjectStore.ProjectRow | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly decisionEngine: DecisionEngine.DecisionEngine["Service"];
    readonly taskText: string;
  }): Effect.fn.Return<ModelSelection | undefined> {
    const now = yield* Clock.currentTimeMillis;
    const mc = resolveEffectiveMagicComposerForScope(input.settings, {
      projectId: input.projectId,
    }).settings;
    const execOptions = buildExecOptions({
      rotation: mc.modelRotation,
      providers: input.providers,
      allowedEfforts: mc.allowedEfforts,
      now,
    });

    if (execOptions.length === 1) return execOptions[0]?.selection;
    if (execOptions.length >= 2 && hasConfiguredDecisionKey(input.settings.decisionEngine)) {
      const criteria = Object.fromEntries(
        execOptions.map((option, index) => [
          `m${index}`,
          clip(option.note ? `${option.label}: ${option.note}` : option.label, 400),
        ]),
      );
      const decided = yield* input.decisionEngine
        .decide({
          state: [
            "Select the best model from Magic Composer's rotation to work on this newly unblocked Bead task:",
            clip(input.taskText, 3_000),
            mc.modelInstructions.trim()
              ? `\nModel instructions:\n${clip(mc.modelInstructions, 1_500)}`
              : "",
          ].join("\n"),
          questions: {
            model: {
              type: "choice",
              instructions: "Which model and effort should run this task?",
              criteria,
            },
          },
        })
        .pipe(Effect.timeout(MATCH_TIMEOUT), Effect.result);
      if (Result.isSuccess(decided)) {
        const answer = decided.success.answers.model;
        const idx = answer?.type === "choice" ? /^m(\d+)$/.exec(answer.choice) : null;
        const picked = idx ? execOptions[Number(idx[1])] : undefined;
        if (picked !== undefined) return picked.selection;
      }
      return execOptions[0]?.selection;
    }
    if (execOptions.length > 0) return execOptions[0]?.selection;

    if (input.projectRow === undefined) return input.settings.defaultModelSelection ?? undefined;
    const resolved = resolveProjectSettings(
      input.settings,
      input.projectId,
      input.projectRow,
    ).settings;
    return (
      resolveNewThreadModelSelection({
        defaultSelection: resolved.defaultModelSelection,
        fallbackSelection: resolved.fallbackModelSelection,
        providers: input.providers,
        settings: resolved,
        projectId: input.projectId,
        now,
      }).selection ?? undefined
    );
  },
);

/**
 * After a merged branch closed its Bead, finds the Beads that were blocked by it and are now ready,
 * and launches each one at most once (deduped in SQLite) with a model chosen from Magic Composer's
 * rotation. A private source thread chains nothing.
 */
export const chainUnblockedBeadsAfterMerge = Effect.fn(
  "BeadsOrchestration.chainUnblockedBeadsAfterMerge",
)(function* (input: {
  readonly beads: BeadsService.BeadsService["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly decisionEngine: DecisionEngine.DecisionEngine["Service"];
  readonly launches: ThreadLaunch.ThreadLaunchService["Service"];
  readonly projectStore: ProjectStore.ProjectStoreV2["Service"];
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettingsValue;
  readonly projectId: ProjectId;
  readonly sourceThread: OrchestrationV2ThreadShell | null;
  readonly sourceRunId: string;
  /** Bead ids the merge closed, whose dependents should be checked. */
  readonly closedBeadIds: ReadonlyArray<string>;
  readonly mergeDescription: string;
}): Effect.fn.Return<{
  readonly closedBeadIds: ReadonlyArray<string>;
  readonly launched: ReadonlyArray<ChainedBeadLaunch>;
  readonly failedBeadIds: ReadonlyArray<string>;
}> {
  const { beads, sql, settings, projectId, sourceThread } = input;
  if (!(yield* beads.canServe(projectId))) {
    return { closedBeadIds: [], launched: [], failedBeadIds: [] };
  }

  if (sourceThread?.privacy !== undefined) {
    return { closedBeadIds: [], launched: [], failedBeadIds: [] };
  }
  const closedSet = new Set<string>(input.closedBeadIds);
  if (closedSet.size === 0) return { closedBeadIds: [], launched: [], failedBeadIds: [] };

  // Discover dependent Beads that were blocked by any of the closed Beads.
  const dependentIds = new Set<string>();
  for (const closedId of closedSet) {
    const detail = yield* beads
      .request(projectId, {
        method: "GET",
        path: `/issues/${encodeURIComponent(closedId)}`,
        query: { include_dependents: true, brief_deps: true },
      })
      .pipe(Effect.orElseSucceed(() => null));
    const record = asRecord(detail);
    const dependents = Array.isArray(record?.dependents) ? record.dependents : [];
    for (const dep of dependents) {
      const entry = asRecord(dep);
      const depId =
        typeof entry?.id === "string"
          ? entry.id
          : typeof entry?.issue_id === "string"
            ? entry.issue_id
            : null;
      const depType = typeof entry?.dependency_type === "string" ? entry.dependency_type : "blocks";
      if (depId !== null && depType === "blocks" && !closedSet.has(depId)) {
        dependentIds.add(depId);
      }
    }
  }

  if (dependentIds.size === 0) {
    return { closedBeadIds: [...closedSet], launched: [], failedBeadIds: [] };
  }

  // Intersect with `/ready` so only genuinely unblocked, unassigned open Beads qualify.
  const readyPage = yield* beads
    .request(projectId, {
      method: "GET",
      path: "/ready",
      query: { limit: 50, sort: "priority" },
    })
    .pipe(Effect.orElseSucceed(() => null));

  const readyToChain: Array<{
    readonly id: string;
    readonly title: string;
    readonly description: string;
  }> = [];
  for (const item of itemsOf(readyPage)) {
    const record = asRecord(item);
    if (
      typeof record?.id !== "string" ||
      typeof record.title !== "string" ||
      !dependentIds.has(record.id)
    ) {
      continue;
    }
    const status = typeof record.status === "string" ? record.status : "open";
    const assignee = typeof record.assignee === "string" ? record.assignee.trim() : "";
    const labels = Array.isArray(record.labels) ? record.labels : [];
    const waiting = labels.some(
      (label) =>
        typeof label === "string" && label.trim().toLowerCase() === BEADS_WAITING_OWNER_LABEL,
    );
    const meta = asRecord(record.metadata);
    const beadThread = typeof meta?.[BEADS_THREAD_KEY] === "string" ? meta[BEADS_THREAD_KEY] : "";
    // Allow an unassigned blocked follow-up created in the same thread to chain now that Step 1 merged.
    const alreadyThreadedElsewhere =
      beadThread !== "" && (sourceThread === null || beadThread !== sourceThread.id);
    if (status !== "open" || assignee !== "" || waiting || alreadyThreadedElsewhere) continue;
    readyToChain.push({
      id: record.id,
      title: record.title,
      description: typeof record.description === "string" ? record.description : "",
    });
    if (readyToChain.length >= MAX_CHAINED_BEADS_PER_MERGE) break;
  }

  if (readyToChain.length === 0) {
    return { closedBeadIds: [...closedSet], launched: [], failedBeadIds: [] };
  }

  const projectOpt = yield* input.projectStore
    .get(projectId)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  const projectRow = Option.getOrUndefined(projectOpt);
  const launched: ChainedBeadLaunch[] = [];
  const failedBeadIds: string[] = [];

  for (const nextBead of readyToChain) {
    const taskText = [
      `Automatically started because blocking Bead(s) ${[...closedSet].join(", ")} were merged (${input.mergeDescription}).`,
      "",
      `Bead: ${nextBead.id} (${nextBead.title})`,
      ...(nextBead.description.trim() === "" ? [] : ["", nextBead.description.trim()]),
    ].join("\n");

    // Pick a model before claiming the dedupe row so transient model unavailability never blocks retries.
    const modelSelection = yield* pickChainedBeadModel({
      settings,
      projectId,
      projectRow,
      providers: input.providers,
      decisionEngine: input.decisionEngine,
      taskText,
    });
    if (modelSelection === undefined) {
      failedBeadIds.push(nextBead.id);
      yield* noteNotStarted(beads, projectId, nextBead.id);
      continue;
    }

    const dedupeKey = `hook:unified:chain:${projectId}:${nextBead.id}`;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    // Dedupe active/completed launches atomically while allowing retries after transient failures or skips.
    const claimedRow = yield* sql<{ readonly hook_run_id: string }>`
      INSERT INTO lifecycle_hook_runs (
        hook_run_id, rule_id, rule_name, rule_version, action, event, outcome,
        thread_id, run_id, project_id, status, reason, result_json, created_at, updated_at
      ) VALUES (
        ${dedupeKey}, ${UNIFIED_CHAIN_BEAD_RULE_ID}, 'Chain unblocked Bead after merge', 'v1', 'off',
        'pull_request_merged', 'completed', ${sourceThread?.id ?? `project:${projectId}`},
        ${input.sourceRunId}, ${projectId}, 'running',
        ${`Chaining unblocked Bead ${nextBead.id}`}, NULL, ${nowIso}, ${nowIso}
      )
      ON CONFLICT(hook_run_id) DO UPDATE SET
        status = 'running',
        reason = excluded.reason,
        updated_at = excluded.updated_at
      WHERE lifecycle_hook_runs.status IN ('failed', 'skipped')
      RETURNING hook_run_id
    `.pipe(Effect.orElseSucceed(() => []));
    if (claimedRow.length === 0) continue;

    const newThreadId = ThreadId.make(`chain:${projectId}:${nextBead.id}`);
    const launchResult = yield* input.launches
      .launch({
        commandId: CommandId.make(`command:unified:chain:${projectId}:${nextBead.id}`),
        threadId: newThreadId,
        projectId,
        title: clip(nextBead.title, 80),
        titleRenamed: true,
        modelSelection,
        runtimeMode: sourceThread?.runtimeMode ?? settings.defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy:
          sourceThread?.worktreePath !== null && sourceThread?.worktreePath !== undefined
            ? { type: "worktree", baseRef: "HEAD" }
            : { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`message:unified:chain:${projectId}:${nextBead.id}`),
          text: taskText,
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.result);

    if (Result.isFailure(launchResult)) {
      yield* Effect.logWarning("Could not launch chained unblocked Bead", {
        projectId,
        beadId: nextBead.id,
        cause: launchResult.failure,
      });
      yield* sql`
        UPDATE lifecycle_hook_runs
        SET status = 'failed', reason = 'Could not launch chained Bead thread', updated_at = ${nowIso}
        WHERE hook_run_id = ${dedupeKey}
      `.pipe(Effect.orElseSucceed(() => undefined));
      failedBeadIds.push(nextBead.id);
      yield* noteNotStarted(beads, projectId, nextBead.id);
      continue;
    }

    // Claim the newly launched Bead immediately and record any claim warning visibly.
    const claimResult = yield* beads
      .request(projectId, {
        method: "POST",
        path: `/issues/${encodeURIComponent(nextBead.id)}:claim`,
        body: { actor: `${MATCH_ACTOR_PREFIX}${newThreadId}` },
      })
      .pipe(Effect.result);
    const claimFailed = Result.isFailure(claimResult);
    if (claimFailed) {
      yield* Effect.logWarning("Launched chained Bead thread but could not claim the Bead", {
        projectId,
        beadId: nextBead.id,
        threadId: newThreadId,
        cause: claimResult.failure,
      });
    }

    yield* sql`
      UPDATE lifecycle_hook_runs
      SET status = 'completed',
          reason = ${
            claimFailed
              ? `Launched ${nextBead.id} in thread ${newThreadId} (warning: auto-claim failed)`
              : `Launched ${nextBead.id} in thread ${newThreadId}`
          },
          updated_at = ${DateTime.formatIso(yield* DateTime.now)}
      WHERE hook_run_id = ${dedupeKey}
    `.pipe(Effect.orElseSucceed(() => undefined));

    launched.push({
      beadId: nextBead.id,
      beadTitle: nextBead.title,
      threadId: newThreadId,
    });
  }

  return { closedBeadIds: [...closedSet], launched, failedBeadIds };
});
