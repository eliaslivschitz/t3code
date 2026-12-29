import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import type { ThreadHandoffOption, ThreadHandoffProjectChoice } from "@t3tools/contracts/rpc";

import { isActivePeerProject, peerProjectKey } from "@t3tools/shared/peerProject";
import type { EnvironmentProject } from "./state/models.ts";
import type { LinkableMachine } from "./linkRequest.ts";

export type HandoffRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "handoff_request" }
>;

export type HandoffRequestDisplay =
  | { readonly kind: "pending" }
  /** Inherited by a fork: only the thread that asked can move. */
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | { readonly kind: "answered"; readonly accepted: boolean; readonly label: string };

export function handoffRequestDisplay(
  item: Pick<HandoffRequestItem, "handoffStatus" | "acceptedLabel">,
  visibility: "local" | "inherited" | "synthetic",
  resolve: M = mSource,
): HandoffRequestDisplay {
  switch (item.handoffStatus) {
    case "pending":
      return visibility === "local"
        ? { kind: "pending" }
        : { kind: "pending-elsewhere", label: resolve(msg("Waiting in the original thread")) };
    case "accepted":
      return {
        kind: "answered",
        accepted: true,
        label:
          item.acceptedLabel === undefined
            ? resolve(msg("Accepted"))
            : resolve(msg`Accepted for ${{ machine: item.acceptedLabel }}`),
      };
    case "declined":
      return { kind: "answered", accepted: false, label: resolve(msg("Declined")) };
    case "cancelled":
      return { kind: "answered", accepted: false, label: resolve(msg("Closed")) };
  }
}

/** What a link made from the move card lets agents here do there, until the user picks. */
export const HANDOFF_LINK_DEFAULT_ACCESS: AuthMcpClientAccess = "approval-required";

/**
 * Machines the thread's environment has no link to yet, which this client is connected to and
 * knows an address for: it can link them and then move the thread there. Whether its session
 * there may create the link is the caller's check.
 */
export const handoffLinkCandidates = (
  machines: ReadonlyArray<LinkableMachine>,
): ReadonlyArray<LinkableMachine> =>
  machines.filter((machine) => !machine.linked && machine.connected && machine.urls.length > 0);

/**
 * The machine the card starts on: the user's pick, else the agent's suggestion, while it can
 * take the thread. With neither the choice starts blank, since the card may also offer machines
 * to link.
 */
export const handoffRequestTarget = <
  Option extends {
    readonly environmentId: EnvironmentId;
    readonly reason: string | null;
    readonly projectSelectionRequired?: boolean;
  },
>(
  options: ReadonlyArray<Option>,
  wanted: EnvironmentId | null | undefined,
): Option | undefined =>
  options.find(
    (option) =>
      option.environmentId === wanted &&
      (option.reason === null || option.projectSelectionRequired),
  );

export function handoffNeedsProject(option: ThreadHandoffOption | undefined) {
  return option?.projectSelectionRequired === true || option?.projectId != null;
}

export type HandoffProjectPick = { environmentId: EnvironmentId; projectId: ProjectId | null };

export function handoffProjectSelection(input: {
  readonly source: Pick<Project, "repositoryIdentity" | "workspaceRoot"> | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly targetId: EnvironmentId | undefined;
  readonly option?: ThreadHandoffOption | undefined;
  readonly suggested?: ProjectId | undefined;
  readonly picked?: HandoffProjectPick | undefined;
}) {
  const { source, projects, targetId, option, suggested, picked } = input;
  const choices = option?.projectChoices;
  const local =
    targetId === undefined || choices !== undefined
      ? []
      : projects.filter((project) => project.environmentId === targetId);
  const synced = local.filter((project) => !project.isScratch && isActivePeerProject(project));
  // A peer's list is authoritative, even if a directly paired client still has deleted rows.
  const candidates: ReadonlyArray<ThreadHandoffProjectChoice> =
    choices ??
    (local.length === 0 && option?.projectId
      ? [{ id: option.projectId, title: option.projectId, workspaceRoot: "" }]
      : synced);
  const requested = picked && picked.environmentId === targetId ? picked.projectId : suggested;
  const key = source && peerProjectKey(source);
  const matches = key === null ? [] : synced.filter((project) => peerProjectKey(project) === key);
  // A legacy server's automatic choice could be another fork. Verify it from synced identities.
  const automatic =
    choices !== undefined ? option?.projectId : matches.length === 1 ? matches[0]?.id : undefined;
  const selected = requested === undefined ? automatic : requested;
  const project = candidates.find((candidate) => candidate.id === selected);
  const canAdd =
    key !== null &&
    (!source?.repositoryIdentity?.origin || !!source.repositoryIdentity.origin.remoteUrl) &&
    suggested === undefined &&
    !option?.projectId &&
    matches.length === 0 &&
    (option === undefined || choices !== undefined || synced.length > 0);
  return {
    candidates,
    project,
    canAdd,
    adding: canAdd && (requested === null || (requested === undefined && candidates.length === 0)),
  };
}
