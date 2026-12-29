import type { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BEADS_MESSAGE_KEY, BEADS_THREAD_KEY } from "@t3tools/contracts/beads";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as BeadBranchStatus from "../../../beads/BeadBranchStatus.ts";
import * as BeadsService from "../../../beads/BeadsService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertLiveCaller, loadCaller } from "../../threadAccess.ts";
import { BeadsToolkit } from "./tools.ts";

type Scope = "project" | "thread";

interface BeadsCaller {
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  /** The caller's branch and its worktree; a root thread has neither. */
  readonly branch: string | null;
  readonly worktreePath: string | null;
  /** Beads' audit actor and claim assignee. */
  readonly actor: string;
  /** The user message of the caller's active run, which a new bead records as its source. */
  readonly sourceMessage: Effect.Effect<MessageId | undefined>;
}

const DEFAULT_LIMIT = 20;

/** The rows of a full page whose id, title or description holds the text, cut to brief rows. */
const searchPage = (page: unknown, text: string, limit: number) => {
  const { items } = page as { readonly items: ReadonlyArray<Record<string, unknown>> };
  const needle = text.toLowerCase();
  const matched = items.filter(({ id, title, description }) =>
    [id, title, description].some(
      (field) => typeof field === "string" && field.toLowerCase().includes(needle),
    ),
  );
  return {
    items: matched
      .slice(0, limit)
      .map(({ description: _, design: __, acceptance_criteria: ___, notes: ____, ...row }) => row),
    has_more: matched.length > limit,
  };
};

const toFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

const callerOf = Effect.fn("BeadsToolkit.caller")(function* (writes: boolean) {
  const caller = yield* loadCaller();
  if (writes) {
    yield* assertLiveCaller(caller);
    yield* assertNotLinked(caller, "change Beads issues");
  }
  const threadId = caller.caller?.id ?? caller.scope.thread?.threadId ?? null;
  const shell = caller.caller;
  const runId = shell?.activeRunId ?? null;
  return {
    threadId,
    projectId: shell?.projectId ?? null,
    branch: shell?.branch ?? null,
    worktreePath: shell?.worktreePath ?? null,
    actor: threadId === null ? "t3" : `t3:${threadId}`,
    sourceMessage:
      shell === undefined || runId === null
        ? Effect.undefined
        : caller.threads.getThreadRecords(shell.id, ["runs"], { runIds: [runId] }).pipe(
            Effect.map(({ runs }) => runs.find((run) => run.id === runId)?.userMessageId),
            Effect.orElseSucceed(() => undefined),
          ),
  } satisfies BeadsCaller;
});

/** The whole project database, or the beads this thread made; never another project's. */
const scopeFilters = (caller: BeadsCaller, scope: Scope | undefined) => {
  if ((scope ?? "project") === "project") return Effect.succeed<ReadonlyArray<string>>([]);
  if (caller.threadId === null) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: 'This caller is not a thread. Use scope "project".',
      }),
    );
  }
  return Effect.succeed([`${BEADS_THREAD_KEY}=${caller.threadId}`]);
};

/** Each call goes to the caller's own project database. */
const send = (caller: BeadsCaller, request: BeadsService.BeadsHttpRequest) => {
  const { projectId } = caller;
  if (projectId === null) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "This thread has no project, so it has no Beads database. Beads databases belong to projects and are created in Settings → Beads.",
      }),
    );
  }
  return Effect.flatMap(BeadsService.BeadsService, (beads) =>
    beads.request(projectId, { ...request, byAgent: true }),
  ).pipe(Effect.mapError(toFailure));
};

/** Links a claimed bead to the caller's branch. A link that fails is logged; the claim stands. */
const linkClaimedBranch = (caller: BeadsCaller, claimed: unknown, requestedId: string) => {
  const { projectId, branch } = caller;
  if (projectId === null || branch === null) return Effect.void;
  // bd answers with the issue under its full id, which the agent may have shortened.
  const beadId =
    typeof claimed === "object" &&
    claimed !== null &&
    "id" in claimed &&
    typeof claimed.id === "string"
      ? claimed.id
      : requestedId;
  return Effect.flatMap(BeadBranchStatus.BeadBranchStatus, (branches) =>
    branches.link({
      projectId,
      beadId,
      branch,
      threadId: caller.threadId,
      cwd: caller.worktreePath,
    }),
  ).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("linking a claimed bead to its branch failed", { beadId, branch, cause }),
    ),
  );
};

const issuePath = (id: string, suffix = "") => `/issues/${encodeURIComponent(id)}${suffix}`;

/** Only the keys the agent passed, so a PATCH changes nothing else. */
const defined = <T extends Record<string, unknown>>(record: T) =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

const setupStatus = Effect.fn("BeadsToolkit.setupStatus")(function* () {
  const beads = yield* BeadsService.BeadsService;
  const { projectId } = yield* callerOf(false);
  const { enabled, binary, projects } = yield* beads.status;
  const project = projects.find((entry) => entry.projectId === projectId);
  return {
    enabled,
    bd: { path: binary.path, version: binary.version },
    dolt: yield* beads.dolt,
    project:
      project === undefined
        ? null
        : {
            name: project.name,
            state: project.state,
            beadsDir: project.beadsDir,
            error: project.error,
          },
  };
});

const setEnabled = Effect.fn("BeadsToolkit.setEnabled")(function* (enabled: boolean) {
  const settings = yield* ServerSettings.ServerSettingsService;
  yield* settings.updateSettings({ beads: { enabled } }).pipe(Effect.mapError(toFailure));
});

const initProject = Effect.fn("BeadsToolkit.initProject")(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const current = yield* settings.getSettings.pipe(Effect.mapError(toFailure));
  if (!current.beads.enabled) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: 'Beads is off on this environment. Call beads_setup with action "enable" first.',
    });
  }
  const { projectId } = yield* callerOf(false);
  if (projectId === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This thread has no project, so there is nowhere to create a Beads database.",
    });
  }
  const beads = yield* BeadsService.BeadsService;
  yield* beads.initialize(projectId).pipe(Effect.mapError(toFailure));
});

export const layer = McpToolAccess.toLayer(BeadsToolkit, {
  beads_setup: McpToolAccess.either(
    ({ action }) => action === "status",
    McpToolAccess.readsAsCaller(() => setupStatus()),
    McpToolAccess.writesEnvironment(({ action }) =>
      (action === "init" ? initProject() : setEnabled(action === "enable")).pipe(
        Effect.andThen(setupStatus()),
      ),
    ),
  ),
  beads_ready: McpToolAccess.readsAsCaller(({ scope, limit }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(false);
      return yield* send(caller, {
        method: "GET",
        path: "/ready",
        query: {
          metadata_field: yield* scopeFilters(caller, scope),
          limit: limit ?? DEFAULT_LIMIT,
          brief: true,
          sort: "priority",
        },
      });
    }),
  ),
  beads_list: McpToolAccess.readsAsCaller(({ scope, status, query, assignee, limit }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(false);
      const filters = {
        metadata_field: yield* scopeFilters(caller, scope),
        status,
        assignee,
      };
      const max = limit ?? DEFAULT_LIMIT;
      // bd 1.3.4 has no text filter on /issues, and /issues:query takes none of these filters,
      // so a search reads every full row (limit 0) and matches here.
      const page = yield* send(caller, {
        method: "GET",
        path: "/issues",
        query:
          query === undefined ? { ...filters, limit: max, brief: true } : { ...filters, limit: 0 },
      });
      return query === undefined ? page : searchPage(page, query, max);
    }),
  ),
  beads_show: McpToolAccess.readsAsCaller(({ id }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(false);
      return yield* send(caller, {
        method: "GET",
        path: issuePath(id),
        query: { include_comments: true, include_dependents: true, brief_deps: true },
      });
    }),
  ),
  beads_create: McpToolAccess.actsAsCaller(
    ({ title, description, type, priority, labels, parentId, dependsOn }) =>
      Effect.gen(function* () {
        const caller = yield* callerOf(true);
        const sourceMessageId = yield* caller.sourceMessage;
        const dedupeMessageCreate =
          sourceMessageId !== undefined &&
          description === undefined &&
          type === undefined &&
          priority === undefined &&
          labels === undefined &&
          parentId === undefined &&
          dependsOn === undefined;
        return yield* send(caller, {
          method: "POST",
          path: "/issues",
          ...(dedupeMessageCreate ? { dedupeMessageCreate: true } : {}),
          body: defined({
            actor: caller.actor,
            title,
            description,
            // bd refuses a create without a type, and its own default priority is 0 (highest).
            issue_type: type ?? "task",
            priority: priority ?? 2,
            labels,
            parent_id: parentId,
            dependencies: dependsOn?.map((id) => ({ depends_on_id: id, type: "blocks" })),
            metadata: defined({
              [BEADS_THREAD_KEY]: caller.threadId ?? undefined,
              [BEADS_MESSAGE_KEY]: sourceMessageId,
            }),
          }),
        });
      }),
  ),
  beads_claim: McpToolAccess.actsAsCaller(({ id }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(true);
      const claimed = yield* send(caller, {
        method: "POST",
        path: issuePath(id, ":claim"),
        body: { actor: caller.actor },
      });
      const settings = yield* Effect.flatMap(
        ServerSettings.ServerSettingsService,
        (service) => service.getSettings,
      ).pipe(Effect.orElseSucceed(() => null));
      if (settings?.beads.linkClaimsToBranch !== false) {
        yield* linkClaimedBranch(caller, claimed, id);
      }
      return claimed;
    }),
  ),
  beads_update: McpToolAccess.actsAsCaller(
    ({
      id,
      title,
      description,
      appendNotes,
      status,
      priority,
      assignee,
      addLabels,
      removeLabels,
    }) =>
      Effect.gen(function* () {
        const caller = yield* callerOf(true);
        const patch = defined({
          title,
          description,
          append_notes: appendNotes,
          status,
          priority,
          assignee,
          add_labels: addLabels,
          remove_labels: removeLabels,
        });
        if (Object.keys(patch).length === 0) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Pass at least one field to change.",
          });
        }
        return yield* send(caller, {
          method: "PATCH",
          path: issuePath(id),
          body: { actor: caller.actor, patch },
        });
      }),
  ),
  beads_close: McpToolAccess.actsAsCaller(({ id, reason }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(true);
      return yield* send(caller, {
        method: "POST",
        path: issuePath(id, ":close"),
        body: defined({ actor: caller.actor, reason }),
      });
    }),
  ),
  beads_reopen: McpToolAccess.actsAsCaller(({ id, reason }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(true);
      return yield* send(caller, {
        method: "POST",
        path: issuePath(id, ":reopen"),
        body: defined({ actor: caller.actor, reason }),
      });
    }),
  ),
  beads_dep: McpToolAccess.actsAsCaller(({ action, issueId, dependsOnId, type }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(true);
      return yield* action === "add"
        ? send(caller, {
            method: "POST",
            path: "/dependencies:add",
            body: {
              actor: caller.actor,
              edges: [{ issue_id: issueId, depends_on_id: dependsOnId, type: type ?? "blocks" }],
            },
          })
        : send(caller, {
            method: "POST",
            path: "/dependencies:remove",
            body: { actor: caller.actor, issue_id: issueId, depends_on_id: dependsOnId },
          });
    }),
  ),
  beads_comment: McpToolAccess.actsAsCaller(({ id, text }) =>
    Effect.gen(function* () {
      const caller = yield* callerOf(true);
      return yield* send(caller, {
        method: "POST",
        path: issuePath(id, "/comments"),
        body: { author: caller.actor, text },
      });
    }),
  ),
});
