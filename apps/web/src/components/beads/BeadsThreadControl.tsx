import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  beadsIsSetUp,
  type BeadsOwnerActionInput,
  type BeadsProjectStatus,
  type BeadsThreadIssue,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon, CircleDotIcon, CircleIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";

type BeadsOwnerAction = BeadsOwnerActionInput["action"];

/**
 * A task as a sentence that opens the prompt it came from, with its state as quiet metadata. A
 * task only the owner closes opens a submenu with its prompt and the close or reopen.
 */
function BeadsTaskItem(props: {
  readonly issue: BeadsThreadIssue;
  readonly threadRef: ScopedThreadRef;
  readonly onOwnerAction: ((issue: BeadsThreadIssue, action: BeadsOwnerAction) => void) | null;
}) {
  const gt = useGT();
  const { issue, threadRef, onOwnerAction } = props;
  const { sourceMessageId } = issue;
  const openPrompt = () => {
    if (sourceMessageId !== null) {
      requestThreadMessageJump(scopedThreadKey(threadRef), sourceMessageId);
    }
  };
  const [Icon, statusLabel] =
    issue.status === "closed"
      ? [CheckIcon, gt({ context: "task status" })`Done`]
      : issue.status === "in_progress"
        ? [CircleDotIcon, gt({ context: "task status" })`In progress`]
        : issue.status === "blocked"
          ? [CircleIcon, gt({ context: "task status" })`Blocked`]
          : issue.status === "deferred"
            ? [CircleIcon, gt({ context: "task status" })`Deferred`]
            : [CircleIcon, gt({ context: "task status" })`Open`];
  const closed = issue.status === "closed";
  const label = (
    <>
      <Icon aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-2 wrap-anywhere">{issue.title}</span>
        <span className="text-xs text-muted-foreground">
          {statusLabel} · P{issue.priority}
          {issue.ownerCloses && !closed ? <> · {gt`You close it`}</> : null}
        </span>
      </span>
    </>
  );
  if (!issue.ownerCloses || onOwnerAction === null) {
    return (
      <MenuItem disabled={sourceMessageId === null} onClick={openPrompt}>
        {label}
      </MenuItem>
    );
  }
  return (
    <MenuSub>
      <MenuSubTrigger>{label}</MenuSubTrigger>
      <MenuSubPopup>
        <MenuItem disabled={sourceMessageId === null} onClick={openPrompt}>
          <T>Go to its prompt</T>
        </MenuItem>
        <MenuItem onClick={() => onOwnerAction(issue, closed ? "reopen" : "close")}>
          {closed ? <T>Reopen task</T> : <T>Close task</T>}
        </MenuItem>
        <MenuItem onClick={() => onOwnerAction(issue, "release")}>
          <T>Let agents close it</T>
        </MenuItem>
      </MenuSubPopup>
    </MenuSub>
  );
}

/**
 * The thread's main control while the project has a Beads database: the tasks this thread made,
 * each opening its prompt. The Git menu stays beside it.
 */
function BeadsThreadControl(props: {
  readonly status: BeadsProjectStatus;
  readonly onOpen: () => void;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { status, threadRef } = props;
  const { environmentId } = threadRef;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const restart = useAtomCommand(serverEnvironment.beadsRestart, { label: "restart beads" });
  const ownerAction = useAtomCommand(serverEnvironment.beadsOwnerAction, {
    label: "change a bead as the owner",
  });
  const onOwnerAction = canOperate
    ? (issue: BeadsThreadIssue, action: BeadsOwnerAction) =>
        void ownerAction({
          environmentId,
          input: { projectId: status.projectId, issueId: issue.id, action },
        }).then((result) => {
          props.onOpen();
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: gt`Could not change ${{ title: issue.title }}`,
              description: error instanceof Error ? error.message : gt`An error occurred.`,
            });
          }
        })
    : null;
  const unhealthy = status.state !== "running";
  const openTasks = status.thread.filter((issue) => issue.status !== "closed");
  const doneTasks = status.thread.filter((issue) => issue.status === "closed");
  const summary = openTasks.length === 0 ? null : gt`${{ count: openTasks.length }} open`;
  const openSettings = () => void navigate({ to: "/settings/beads" });

  return (
    <Menu
      onOpenChange={(open) => {
        if (open) props.onOpen();
      }}
    >
      <MenuTrigger
        render={
          <ThreadDetailsControl
            data-toolbar-control=""
            variant="ghost"
            size="xs"
            part="primary"
            panel
          />
        }
      >
        {unhealthy ? (
          <TriangleAlertIcon className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-warning")} />
        ) : (
          <CircleDotIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        )}
        <span className={cn("ml-0.5 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
          <T>Beads</T>
        </span>
        {summary ? " " : null}
        {summary ? (
          <span className="ms-auto ps-2 font-mono text-xs text-muted-foreground tabular-nums">
            {summary}
          </span>
        ) : null}
      </MenuTrigger>
      <MenuPopup align="start" className="w-80">
        {status.state === "embedded" ? (
          <MenuItem onClick={openSettings}>
            <TriangleAlertIcon aria-hidden />
            <span className="min-w-0 flex-1">
              <T>Beads cannot open this database</T>
            </span>
          </MenuItem>
        ) : unhealthy ? (
          <MenuItem
            onClick={() => {
              if (!canOperate) {
                props.onOpen();
                return;
              }
              void restart({ environmentId, input: { projectId: status.projectId } }).then(
                props.onOpen,
              );
            }}
          >
            <TriangleAlertIcon aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>
                <T>Beads is not running</T>
              </span>
              <span className="line-clamp-3 text-xs text-muted-foreground wrap-anywhere">
                {status.error ?? gt`It starts the next time a thread or agent uses it.`}
              </span>
            </span>
          </MenuItem>
        ) : (
          <>
            <MenuGroup>
              <MenuGroupLabel>
                <T>This thread</T>
              </MenuGroupLabel>
              {status.thread.length === 0 ? (
                <MenuItem disabled>
                  <T>No tasks from this thread yet</T>
                </MenuItem>
              ) : (
                openTasks.map((issue) => (
                  <BeadsTaskItem
                    key={issue.id}
                    issue={issue}
                    threadRef={threadRef}
                    onOwnerAction={onOwnerAction}
                  />
                ))
              )}
            </MenuGroup>
            {doneTasks.length > 0 ? (
              <MenuGroup>
                <MenuGroupLabel>
                  <T context="task status">Done</T>
                </MenuGroupLabel>
                {doneTasks.map((issue) => (
                  <BeadsTaskItem
                    key={issue.id}
                    issue={issue}
                    threadRef={threadRef}
                    onOwnerAction={onOwnerAction}
                  />
                ))}
              </MenuGroup>
            ) : null}
          </>
        )}
        <MenuSeparator />
        <MenuItem variant="ghost" onClick={props.onOpen}>
          <T>Refresh</T>
        </MenuItem>
        <MenuItem variant="ghost" onClick={openSettings}>
          <T>Beads settings</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** Beads in the main control only once this project is known to have a database; Git otherwise. */
export function beadsPrimaryFor(
  status: BeadsProjectStatus | null,
  onOpen: () => void,
  threadRef: ScopedThreadRef,
): ReactNode | undefined {
  if (status === null || !beadsIsSetUp(status.state)) return undefined;
  return <BeadsThreadControl status={status} onOpen={onOpen} threadRef={threadRef} />;
}

export function useBeadsPrimary(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: ThreadId,
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const enabled =
    useEnvironmentSettings(environmentId, (settings) => settings.beads.enabled) && canRead;
  const query = useEnvironmentQuery(
    enabled
      ? serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId, threadId } })
      : null,
  );
  return enabled
    ? beadsPrimaryFor(query.data, query.refresh, { environmentId, threadId })
    : undefined;
}
