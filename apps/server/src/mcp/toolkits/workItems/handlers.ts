import {
  OrchestratorMcpFailure,
  ProjectId,
  type ThreadId,
  type WorkItemError,
  type WorkItemHome,
  WorkItemId,
  type WorkItemSubscribeScope,
  WorkItemTitle,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as WorkItemService from "../../../workItems/WorkItemService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { WORK_ITEM_READ_ACTIONS, WorkItemsToolkit } from "./tools.ts";

const DEFAULT_MCP_LIST_LIMIT = 25;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);

const decodeField = <A>(schema: Schema.Decoder<A>, value: unknown, field: string) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((error) => invalid(`Invalid \`${field}\`: ${error.message}`)),
  );

const decodeOptionalField = <A>(
  schema: Schema.Decoder<A>,
  value: unknown,
  field: string,
): Effect.Effect<A | undefined, OrchestratorMcpFailure> =>
  value === undefined ? Effect.undefined : decodeField(schema, value, field);

const isRead = (action: string): action is (typeof WORK_ITEM_READ_ACTIONS)[number] =>
  (WORK_ITEM_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const normalizeParentId = (
  value: WorkItemId | "" | null | undefined,
): WorkItemId | null | undefined => (value === "" ? null : value);

const resolveHomeInput = (
  home:
    | { readonly _tag: "environment" }
    | {
        readonly _tag: "project";
        readonly projectId: WorkItemHome & { _tag: "project" } extends { projectId: infer P }
          ? P
          : never;
      }
    | { readonly _tag: "thread"; readonly threadId?: ThreadId | undefined }
    | undefined,
  callingThreadId: ThreadId | undefined,
): Effect.Effect<WorkItemHome | undefined, OrchestratorMcpFailure> => {
  if (home === undefined) return Effect.undefined;
  if (home._tag !== "thread") return Effect.succeed(home);
  const threadId = home.threadId ?? callingThreadId;
  if (threadId === undefined) {
    return Effect.fail(invalid("`home.threadId` is required outside a thread context."));
  }
  return Effect.succeed({ _tag: "thread", threadId });
};

const resolveScopeInput = (
  scopeInput:
    | { readonly _tag: "all" }
    | { readonly _tag: "thread"; readonly threadId?: ThreadId | undefined }
    | undefined,
  callingThreadId: ThreadId | undefined,
): Effect.Effect<WorkItemSubscribeScope | undefined, OrchestratorMcpFailure> => {
  if (scopeInput === undefined) return Effect.undefined;
  if (scopeInput._tag !== "thread") return Effect.succeed(scopeInput);
  const threadId = scopeInput.threadId ?? callingThreadId;
  if (threadId === undefined) {
    return Effect.fail(invalid("`scope.threadId` is required outside a thread context."));
  }
  return Effect.succeed({ _tag: "thread", threadId });
};

const mapWorkItemError = (error: WorkItemError): OrchestratorMcpFailure => {
  switch (error._tag) {
    case "WorkItemOperationError":
      return new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
    case "WorkItemHomeError":
      return new OrchestratorMcpFailure({
        code: error.reason === "thread_not_found" ? "thread_not_found" : "invalid_request",
        message: error.message,
      });
    case "WorkItemNotFoundError":
    case "WorkItemParentCycleError":
    case "WorkItemRevisionConflictError":
    case "WorkItemIdConflictError":
      return invalid(error.message);
  }
};

export const layer = McpToolAccess.toLayer(WorkItemsToolkit, {
  t3_work_items: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const workItems = yield* WorkItemService.WorkItemService;
        const invocation = yield* McpInvocationContext.McpInvocationContext;
        if (input.action === "list") {
          const scope = yield* resolveScopeInput(input.scope, invocation.thread?.threadId);
          const home = yield* resolveHomeInput(input.home, invocation.thread?.threadId);
          const parentId = normalizeParentId(input.parentId);
          const projectId = yield* decodeOptionalField(ProjectId, input.projectId, "projectId");
          const { items, totalCount, truncated, order } = yield* workItems
            .list({
              ...(scope === undefined ? {} : { scope }),
              ...(home === undefined ? {} : { home }),
              ...(projectId === undefined ? {} : { projectId }),
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(parentId === undefined ? {} : { parentId }),
              limit: input.limit ?? DEFAULT_MCP_LIST_LIMIT,
            })
            .pipe(Effect.mapError(mapWorkItemError));
          return {
            items: items.map((item) => ({
              id: item.id,
              title: item.title,
              status: item.status,
              home: item.home,
              homeLabel: item.homeLabel,
              parentId: item.parentId,
              position: item.position,
              children: item.children,
            })),
            totalCount,
            truncated,
            order,
          };
        }
        const rawId = yield* required(input.id, "id");
        const id = yield* decodeField(WorkItemId, rawId, "id");
        const { item } = yield* workItems.get({ id }).pipe(Effect.mapError(mapWorkItemError));
        return { item };
      }),
    ),
    McpToolAccess.writes(
      (input) =>
        Effect.gen(function* () {
          const workItems = yield* WorkItemService.WorkItemService;
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const parentId = normalizeParentId(input.parentId);
          const resolvedHome = yield* resolveHomeInput(input.home, scope.thread?.threadId);
          if (input.action === "create") {
            if (input.id !== undefined) {
              return yield* invalid("`id` is not accepted on `create`.");
            }
            const rawTitle = yield* required(input.title, "title");
            const title = yield* decodeField(WorkItemTitle, rawTitle, "title");
            const defaultHome =
              resolvedHome !== undefined
                ? resolvedHome
                : parentId != null
                  ? undefined
                  : scope.thread !== undefined
                    ? ({ _tag: "thread", threadId: scope.thread.threadId } as const)
                    : ({ _tag: "environment" } as const);
            const { item } = yield* workItems
              .create({
                title,
                ...(input.notes === undefined ? {} : { notes: input.notes }),
                ...(input.status === undefined ? {} : { status: input.status }),
                ...(defaultHome === undefined ? {} : { home: defaultHome }),
                ...(parentId === undefined ? {} : { parentId }),
                origin: {
                  createdBy: "agent",
                  creationSource: "mcp",
                  threadId: scope.thread?.threadId ?? null,
                },
              })
              .pipe(Effect.mapError(mapWorkItemError));
            const homeLabel = yield* workItems
              .resolveHomeLabel(item.home)
              .pipe(Effect.mapError(mapWorkItemError));
            return {
              item: {
                id: item.id,
                title: item.title,
                status: item.status,
                home: item.home,
                homeLabel,
                parentId: item.parentId,
                revision: item.revision,
                children: item.children,
              },
            };
          }
          const rawId = yield* required(input.id, "id");
          const id = yield* decodeField(WorkItemId, rawId, "id");
          const title = yield* decodeOptionalField(WorkItemTitle, input.title, "title");
          const { item } = yield* workItems
            .update({
              id,
              ...(title === undefined ? {} : { title }),
              ...(input.notes === undefined ? {} : { notes: input.notes }),
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(resolvedHome === undefined ? {} : { home: resolvedHome }),
              ...(parentId === undefined ? {} : { parentId }),
              ...(input.expectedRevision === undefined
                ? {}
                : { expectedRevision: input.expectedRevision }),
            })
            .pipe(Effect.mapError(mapWorkItemError));
          const homeLabel = yield* workItems
            .resolveHomeLabel(item.home)
            .pipe(Effect.mapError(mapWorkItemError));
          return {
            item: {
              id: item.id,
              title: item.title,
              status: item.status,
              home: item.home,
              homeLabel,
              parentId: item.parentId,
              revision: item.revision,
              children: item.children,
            },
          };
        }),
      { action: "change this environment's tasks" },
    ),
  ),
});
