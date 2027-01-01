import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookFlow, LifecycleHookRule } from "@t3tools/contracts/lifecycleHooks";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { namesMagicComposerProject } from "@t3tools/shared/magicComposer";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import type * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";

type AnyRule = LifecycleHookRule | LifecycleHookFlow;

const isChildThread = (thread: Pick<OrchestrationV2ThreadShell, "lineage">) =>
  thread.lineage.relationshipToParent === "subagent" || thread.lineage.sideChat === true;

/** A rule reaches child threads only when it says so, or names the one it is for. */
export const reachesThread = (
  rule: AnyRule,
  thread: Pick<OrchestrationV2ThreadShell, "lineage">,
): boolean =>
  !isChildThread(thread) || rule.includeChildThreads === true || rule.scope.type === "thread";

/** The rules whose scope covers a project, and with `threadId` also those for that thread of it. */
export const rulesInScope = Effect.fn("LifecycleHooks.rulesInScope")(function* <
  Rule extends AnyRule,
>(
  rules: ReadonlyArray<Rule>,
  target: { readonly projectId: ProjectId; readonly threadId?: ThreadId },
  sources: {
    readonly projects: Pick<ProjectStore.ProjectStoreV2["Service"], "get">;
    readonly enrichment: Option.Option<
      Pick<ProjectEnrichmentService.ProjectEnrichmentService["Service"], "readRepositoryIdentity">
    >;
  },
) {
  // A rule from another of the user's computers names a project by its repository.
  const needsRepository = rules.some(
    ({ scope }) => scope.type === "project" && scope.projectId.startsWith("repository:"),
  );
  const row =
    needsRepository && Option.isSome(sources.enrichment)
      ? yield* sources.projects.get(target.projectId)
      : Option.none();
  const project =
    Option.isNone(row) || Option.isNone(sources.enrichment)
      ? { id: target.projectId, workspaceRoot: "" }
      : {
          id: target.projectId,
          workspaceRoot: row.value.workspaceRoot,
          repositoryIdentity: yield* sources.enrichment.value.readRepositoryIdentity(
            row.value.workspaceRoot,
          ),
        };
  return rules.filter(
    ({ scope }) =>
      scope.type === "global" ||
      (scope.type === "project" && namesMagicComposerProject([scope.projectId], project)) ||
      (scope.type === "thread" && scope.threadId === target.threadId),
  );
});
