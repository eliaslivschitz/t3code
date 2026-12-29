import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { isActivePeerProject, peerProjectKey } from "@t3tools/shared/peerProject";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import { ProjectToolkit, type ProjectListRow } from "../mcp/toolkits/project/tools.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PeerForwarding from "./PeerForwarding.ts";

export const makePeerProjects = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const forwarding = yield* PeerForwarding.PeerForwarding;

  const validate = Effect.fn("PeerProjects.validate")(function* (
    scope: McpThreadInvocationScope,
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) {
    const project = yield* forwarding.call(
      scope,
      ProjectToolkit.tools.t3_project_read,
      environmentId,
      { projectId },
    );
    if (project.id !== projectId || !isActivePeerProject(project)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The destination project is unavailable. Choose another project.",
      });
    }
    return project.id;
  });

  const inspect = Effect.fn("PeerProjects.inspect")(function* (
    scope: McpThreadInvocationScope,
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) {
    const here = yield* projects.getById(projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    // The local project's cached identity can be blank until enrichment runs.
    const repositoryIdentity =
      here &&
      (yield* identities.resolve(here.workspaceRoot).pipe(Effect.orElseSucceed(() => null)));
    const key = here
      ? peerProjectKey({ workspaceRoot: here.workspaceRoot, repositoryIdentity })
      : null;
    const byId = new Map<ProjectId, ProjectListRow>();
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: { projects: ReadonlyArray<ProjectListRow>; nextCursor: number | null } =
        yield* forwarding.call(scope, ProjectToolkit.tools.t3_project_list, environmentId, {
          limit: 100,
          cursor,
        });
      for (const project of page.projects) byId.set(project.id, project);
      cursor = page.nextCursor;
    }
    const active = [...byId.values()].filter(isActivePeerProject);
    const matches = key === null ? [] : active.filter((project) => peerProjectKey(project) === key);
    return { active, matches, identified: key !== null };
  });
  return { inspect, validate };
});
