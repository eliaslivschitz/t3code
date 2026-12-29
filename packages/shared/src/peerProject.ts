import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import type { Project } from "@t3tools/contracts/project";

import { workspaceRelativeFilePath } from "./path.ts";

type ProjectRepositoryIdentity = NonNullable<Project["repositoryIdentity"]>;

/** A project list row may leave out the locator. */
export function peerProjectKey(
  project: Pick<Project, "workspaceRoot"> & {
    readonly repositoryIdentity?:
      | (Omit<ProjectRepositoryIdentity, "locator"> & {
          readonly locator?: ProjectRepositoryIdentity["locator"] | undefined;
        })
      | null
      | undefined;
  },
) {
  const identity = project.repositoryIdentity;
  // Older peers can report the upstream of a fork without reporting its origin.
  if (!identity || (!identity.origin && identity.locator?.remoteName !== "origin")) return null;
  const folder = workspaceRelativeFilePath(project.workspaceRoot, identity.rootPath);
  return folder === null
    ? null
    : `${repositoryGroupingKeyOf(identity)}\0${folder.replace(/\/+$/, "")}`;
}

export function isActivePeerProject(project: {
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
}) {
  return project.archivedAt == null && project.deletedAt == null;
}
