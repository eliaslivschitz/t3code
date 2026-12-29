import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BeadsThreadIssue } from "@t3tools/contracts/beads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { RefreshCwIcon, SettingsIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import {
  splitBeadsTasks,
  useBeadsTaskStatus,
  useSetUpThreadBeads,
  useThreadBeadsActions,
  type BeadsOwnerAction,
} from "./useThreadBeads";

const ROW_CLASS =
  "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-muted/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent";

function TaskRow(props: {
  readonly issue: BeadsThreadIssue;
  readonly threadRef: ScopedThreadRef;
  readonly onOwnerAction: ((issue: BeadsThreadIssue, action: BeadsOwnerAction) => void) | null;
}) {
  const gt = useGT();
  const { issue, threadRef, onOwnerAction } = props;
  const [Icon, statusLabel] = useBeadsTaskStatus(issue.status);
  const closed = issue.status === "closed";
  const hasPrompt = issue.sourceMessageId !== null;
  const openPrompt = () => {
    if (issue.sourceMessageId !== null) {
      requestThreadMessageJump(scopedThreadKey(threadRef), issue.sourceMessageId);
    }
  };
  const content = (
    <>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span dir="auto" className="line-clamp-2 wrap-anywhere">
          {issue.title}
        </span>
        <span className="text-xs text-muted-foreground">
          {statusLabel} · P{issue.priority}
          {issue.ownerCloses && !closed ? <> · {gt`You close it`}</> : null}
        </span>
      </span>
    </>
  );
  if (!issue.ownerCloses || onOwnerAction === null) {
    return (
      <button type="button" className={ROW_CLASS} disabled={!hasPrompt} onClick={openPrompt}>
        {content}
      </button>
    );
  }
  return (
    <Menu>
      <MenuTrigger render={<button type="button" className={ROW_CLASS} />}>{content}</MenuTrigger>
      <MenuPopup align="start">
        <MenuItem disabled={!hasPrompt} onClick={openPrompt}>
          <T>Go to its prompt</T>
        </MenuItem>
        <MenuItem onClick={() => onOwnerAction(issue, closed ? "reopen" : "close")}>
          {closed ? <T>Reopen task</T> : <T>Close task</T>}
        </MenuItem>
        <MenuItem onClick={() => onOwnerAction(issue, "release")}>
          <T>Let agents close it</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function Group(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** The thread's Beads tasks docked in the right panel, with the same owner actions as the menu. */
export function ThreadBeadsPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId | null;
}) {
  const { threadRef } = props;
  const { environmentId, threadId } = threadRef;
  const beads = useSetUpThreadBeads(environmentId, props.projectId, threadId);
  if (beads === null) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        <T>Beads is not running</T>
      </div>
    );
  }
  return (
    <LoadedPanel
      threadRef={threadRef}
      status={beads.status}
      refresh={beads.refresh}
      key={scopedThreadKey(threadRef)}
    />
  );
}

function LoadedPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly status: NonNullable<ReturnType<typeof useSetUpThreadBeads>>["status"];
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { threadRef, status, refresh } = props;
  const { onRestart, onOwnerAction } = useThreadBeadsActions(
    threadRef.environmentId,
    status,
    refresh,
  );
  const openSettings = () => void navigate({ to: "/settings/beads" });
  const { openTasks, doneTasks } = splitBeadsTasks(status);
  const rows = (tasks: ReadonlyArray<BeadsThreadIssue>) =>
    tasks.map((issue) => (
      <TaskRow key={issue.id} issue={issue} threadRef={threadRef} onOwnerAction={onOwnerAction} />
    ));
  return (
    <div data-testid="thread-beads-panel" className="flex h-full min-h-0 flex-col">
      <ScrollArea scrollFade className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 p-1.5">
          {status.state === "embedded" ? (
            <button type="button" className={ROW_CLASS} onClick={openSettings}>
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
              <T>Beads cannot open this database</T>
            </button>
          ) : status.state !== "running" ? (
            <button type="button" className={ROW_CLASS} onClick={onRestart}>
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
              <span className="flex min-w-0 flex-1 flex-col">
                <T>Beads is not running</T>
                <span className="line-clamp-3 text-xs text-muted-foreground wrap-anywhere">
                  {status.error ?? gt`It starts the next time a thread or agent uses it.`}
                </span>
              </span>
            </button>
          ) : (
            <>
              {openTasks.length > 0 || doneTasks.length === 0 ? (
                <Group title={<T>This thread</T>}>
                  {openTasks.length === 0 ? (
                    <p className="px-2 py-1.5 text-sm text-muted-foreground">
                      <T>No tasks from this thread yet</T>
                    </p>
                  ) : (
                    rows(openTasks)
                  )}
                </Group>
              ) : null}
              {doneTasks.length > 0 ? (
                <Group title={<T context="task status">Done</T>}>{rows(doneTasks)}</Group>
              ) : null}
            </>
          )}
        </div>
      </ScrollArea>
      <div className="flex items-center gap-1 border-t border-border/60 p-1.5">
        <Button size="xs" variant="ghost" onClick={refresh}>
          <RefreshCwIcon aria-hidden />
          <T>Refresh</T>
        </Button>
        <Button size="xs" variant="ghost" onClick={openSettings}>
          <SettingsIcon aria-hidden />
          <T>Beads settings</T>
        </Button>
      </div>
    </div>
  );
}
