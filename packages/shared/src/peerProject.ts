import { repositoryGroupingKeyOf, type Project } from "@t3tools/contracts";

import { workspaceRelativeFilePath } from "./path.ts";

export function peerProjectKey(project: Pick<Project, "repositoryIdentity" | "workspaceRoot">) {
  const identity = project.repositoryIdentity;
  // Older peers can report the upstream of a fork without reporting its origin.
  if (!identity || (!identity.origin && identity.locator.remoteName !== "origin")) return null;
  const folder = workspaceRelativeFilePath(project.workspaceRoot, identity.rootPath);
  return folder === null
    ? null
    : `${repositoryGroupingKeyOf(identity)}\0${folder.replace(/\/+$/, "")}`;
}

export function isActivePeerProject(project: Partial<Pick<Project, "archivedAt" | "deletedAt">>) {
  return project.archivedAt == null && project.deletedAt == null;
}
