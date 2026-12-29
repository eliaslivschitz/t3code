import { BEADS_ABANDON_REASON_MAX_LENGTH, type BeadsProjectTasks } from "@t3tools/contracts/beads";
import type { ProjectTaskLabels } from "@t3tools/shared/projectTasksCopy";
import { Fragment, useId, useMemo, useState, type ReactNode } from "react";

import {
  PROJECT_WORK_VIEWS,
  abandonReason,
  branchWord,
  branchesWord,
  laneWord,
  listedTasks,
  projectTaskBoard,
  taskStatusWord,
  tasksBlocked,
  type BranchActionRequest,
  type ProjectWorkView,
  type TaskBranch,
  type TaskLane,
  type TaskRow,
} from "./tasks.ts";

export type { ProjectTaskLabels } from "@t3tools/shared/projectTasksCopy";
export { PROJECT_WORK_VIEWS, type BranchActionRequest, type ProjectWorkView } from "./tasks.ts";

export function ProjectWorkSwitch({
  view,
  onView,
  labels,
  topicCount,
  openTasks,
  warnTasks = false,
  locale,
}: {
  readonly view: ProjectWorkView;
  readonly onView: (view: ProjectWorkView) => void;
  readonly labels: ProjectTaskLabels;
  readonly topicCount?: number | undefined;
  readonly openTasks?: number | undefined;
  /** Something in Tasks waits on the viewer. */
  readonly warnTasks?: boolean;
  readonly locale?: string | undefined;
}) {
  return (
    <div className="pd-work-switch" role="group" aria-label={labels.workView}>
      {PROJECT_WORK_VIEWS.map((option) => {
        const count = option === "topics" ? topicCount : openTasks;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={view === option}
            onClick={() => onView(option)}
          >
            {option === "topics" ? labels.topics : labels.tasks}
            {count !== undefined && (
              <small className="pd-work-count" aria-hidden>
                {count.toLocaleString(locale)}
              </small>
            )}
            {option === "tasks" && warnTasks && (
              <i className="pd-dot" data-tone="warn" aria-hidden />
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Pieces joined with a middle dot, the way the topic captions read. */
function Dotted({ parts }: { readonly parts: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <>
      {parts
        .filter(([, part]) => part)
        .map(([key, part], index) => (
          <Fragment key={key}>
            {index > 0 && " · "}
            {part}
          </Fragment>
        ))}
    </>
  );
}

interface TaskViewContext {
  readonly labels: ProjectTaskLabels;
  readonly locale: string;
  readonly titles: ReadonlyMap<string, string>;
  /** Null when the owner cannot change links here. */
  readonly onBranchAction: ((request: BranchActionRequest) => void) | null;
  /** Null when the owner cannot close tasks here. */
  readonly onCloseTask: ((issueId: string) => void) | null;
  /** Null when the owner cannot keep tasks open here. */
  readonly onKeepTask: ((issueId: string) => void) | null;
  readonly pending: boolean;
  /** False when the branches could not be read, so no task may claim it has none. */
  readonly branchesKnown: boolean;
}

function OtherTasks({
  label,
  ids,
  titles,
}: {
  readonly label: string;
  readonly ids: ReadonlyArray<string>;
  readonly titles: ReadonlyMap<string, string>;
}) {
  if (ids.length === 0) return null;
  return (
    <small className="pd-task-others">
      {label}{" "}
      {ids.map((id, index) => (
        <Fragment key={id}>
          {index > 0 && ", "}
          <span dir="auto">{titles.get(id) ?? id}</span>
        </Fragment>
      ))}
    </small>
  );
}

function BranchItem({
  issueId,
  branch,
  context,
}: {
  readonly issueId: string;
  readonly branch: TaskBranch;
  readonly context: TaskViewContext;
}) {
  const { labels, titles, onBranchAction, pending } = context;
  const [draft, setDraft] = useState<string | null>(null);
  const reason = draft === null ? "" : abandonReason(draft);
  const editing = onBranchAction !== null && draft !== null && branch.state === "open";
  const settledFor = branch.sharedWith.filter((id) => !branch.alsoWaiting.includes(id));
  return (
    <li className="pd-task-branch">
      <div className="pd-task-branch-line">
        <span className="pd-mono pd-task-branch-name" dir="ltr">
          {branch.branch}
        </span>
        <span className="pd-task-chip" data-state={branch.state}>
          {branchWord(branch.state, labels)}
        </span>
        {branch.sharedWith.length > 0 && (
          <span className="pd-task-chip" data-state="shared">
            {labels.shared}
          </span>
        )}
        {onBranchAction && draft === null && branch.state === "open" && (
          <button
            type="button"
            className="pd-task-action"
            disabled={pending}
            onClick={() => setDraft("")}
          >
            {labels.abandon}
          </button>
        )}
        {onBranchAction && branch.state === "abandoned" && (
          <button
            type="button"
            className="pd-task-action"
            disabled={pending}
            onClick={() => onBranchAction({ action: "restore", issueId, branch: branch.branch })}
          >
            {labels.restore}
          </button>
        )}
      </div>
      {branch.state === "abandoned" && branch.abandonReason && (
        <small className="pd-task-reason" dir="auto">
          {branch.abandonReason}
        </small>
      )}
      <OtherTasks label={labels.alsoWaiting} ids={branch.alsoWaiting} titles={titles} />
      <OtherTasks label={labels.sharedWith} ids={settledFor} titles={titles} />
      {editing && (
        <form
          className="pd-task-abandon"
          onSubmit={(event) => {
            event.preventDefault();
            if (reason === "" || pending) return;
            onBranchAction({ action: "abandon", issueId, branch: branch.branch, reason });
            setDraft(null);
          }}
        >
          <input
            className="pd-task-input"
            autoFocus
            dir="auto"
            maxLength={BEADS_ABANDON_REASON_MAX_LENGTH}
            value={draft}
            placeholder={labels.abandonReason}
            aria-label={labels.abandonReason}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setDraft(null);
            }}
          />
          <span className="pd-task-abandon-actions">
            <button
              type="submit"
              className="pd-task-action"
              data-tone="danger"
              disabled={reason === "" || pending}
            >
              {labels.abandon}
            </button>
            <button type="button" className="pd-task-action" onClick={() => setDraft(null)}>
              {labels.cancel}
            </button>
          </span>
          <small>{labels.abandonHint}</small>
        </form>
      )}
    </li>
  );
}

function TaskItem({ row, context }: { readonly row: TaskRow; readonly context: TaskViewContext }) {
  const { labels, locale, branchesKnown, onCloseTask, onKeepTask, pending } = context;
  const listId = useId();
  const [open, setOpen] = useState(false);
  const { task, counts } = row;
  const number = (value: number, word: string) => (
    <>
      <b>{value.toLocaleString(locale)}</b> {word}
    </>
  );
  const branchCounts: ReadonlyArray<readonly [string, ReactNode]> =
    counts.linked === 0
      ? [["none", branchesKnown && labels.noBranches]]
      : [
          ["linked", number(counts.linked, branchesWord(counts.linked, labels))],
          ["merged", number(counts.merged, labels.mergedWord)],
          ["open", number(counts.open, labels.unmergedWord)],
          ["gone", counts.gone > 0 && number(counts.gone, labels.goneWord)],
          ["abandoned", counts.abandoned > 0 && number(counts.abandoned, labels.abandonedWord)],
        ];
  const shared = row.branches.some((branch) => branch.sharedWith.length > 0);
  const hasList = row.branches.length > 0 || branchesKnown;
  const waiting = task.waitingOwner && task.status !== "closed";
  const rowButton = (
    <button
      type="button"
      className="pd-task-row"
      aria-expanded={open}
      aria-controls={open && hasList ? listId : undefined}
      onClick={() => setOpen(!open)}
    >
      <span className="pd-row-line">
        <span className="pd-row-title" dir="auto">
          {task.title}
        </span>
        {waiting && (
          <span className="pd-task-chip" data-state="waiting-owner">
            {labels.waitingForYou}
          </span>
        )}
        <span className="pd-task-status" data-status={task.status}>
          {taskStatusWord(task.status, labels)}
        </span>
      </span>
      <span className="pd-group-cap">
        <Dotted
          parts={[
            [
              "id",
              <span key="id" className="pd-mono">
                {task.id}
              </span>,
            ],
            [
              "owner",
              task.ownerCloses && task.status !== "closed" && (
                <span className="pd-task-owner">{labels.ownerCloses}</span>
              ),
            ],
            ["shared", shared && labels.shared],
            [
              "branches",
              (counts.linked > 0 || branchesKnown) && (
                <Dotted key="branches" parts={branchCounts} />
              ),
            ],
          ]}
        />
      </span>
    </button>
  );
  return (
    <li className="pd-task" data-lane={row.lane}>
      {waiting && onCloseTask ? (
        <div className="pd-task-head">
          {rowButton}
          <div className="pd-task-actions">
            <button
              type="button"
              className="pd-task-action"
              disabled={pending}
              aria-label={`${labels.closeTask} ${task.title}`}
              onClick={() => onCloseTask(task.id)}
            >
              {labels.closeTask}
            </button>
            {onKeepTask ? (
              <button
                type="button"
                className="pd-task-action"
                disabled={pending}
                aria-label={`${labels.keepTask} ${task.title}`}
                onClick={() => onKeepTask(task.id)}
              >
                {labels.keepTask}
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        rowButton
      )}
      {open && hasList && (
        <ul className="pd-task-branches" id={listId}>
          {row.branches.length === 0 ? (
            <li className="pd-task-branch pd-muted">{labels.noBranches}</li>
          ) : (
            row.branches.map((branch) => (
              <BranchItem
                // A new state starts a new row, so a reason typed before a refresh settled or
                // restored the branch never comes back.
                key={`${branch.state} ${branch.branch}`}
                issueId={task.id}
                branch={branch}
                context={context}
              />
            ))
          )}
        </ul>
      )}
    </li>
  );
}

function Lane({
  lane,
  rows,
  context,
}: {
  readonly lane: TaskLane;
  readonly rows: ReadonlyArray<TaskRow>;
  readonly context: TaskViewContext;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="pd-task-lane" data-lane={lane}>
      <h3 className="pd-task-lane-title">
        <i aria-hidden />
        {laneWord(lane, context.labels)}{" "}
        <span className="pd-group-count">{rows.length.toLocaleString(context.locale)}</span>
      </h3>
      <ul className="pd-task-list">
        {rows.map((row) => (
          <TaskItem key={row.task.id} row={row} context={context} />
        ))}
      </ul>
    </section>
  );
}

export interface ProjectTasksDomProps {
  readonly data: BeadsProjectTasks | null;
  /** A read or a branch change is in flight. */
  readonly pending: boolean;
  /** The last read or branch change failed. */
  readonly error: string | null;
  readonly locale: string;
  readonly labels: ProjectTaskLabels;
  /** The owner may abandon and restore branch links here. */
  readonly canChange: boolean;
  /** False while disconnected, with nothing to read from. */
  readonly canRefresh: boolean;
  readonly onRefresh: () => void;
  readonly onBranchAction: (request: BranchActionRequest) => void;
  /** The owner closes a task waiting for them; `canChange` gates it like a branch change. */
  readonly onCloseTask: (issueId: string) => void;
  /** The owner keeps a task waiting for them open, which drops its waiting label. */
  readonly onKeepTask: (issueId: string) => void;
}

/**
 * The project's Beads tasks by lane: open, closed but waiting on a branch, and recently done. Each task
 * opens to its branches, where the owner abandons a link (with a reason) or restores it.
 */
export function ProjectTasksDom({
  data,
  pending,
  error,
  locale,
  labels,
  canChange,
  canRefresh,
  onRefresh,
  onBranchAction,
  onCloseTask,
  onKeepTask,
}: ProjectTasksDomProps) {
  const [showDone, setShowDone] = useState(false);
  const running = listedTasks(data);
  const board = useMemo(
    () =>
      running && projectTaskBoard(running.tasks, running.branches, running.branchesError === null),
    [running],
  );
  const titles = useMemo(
    () => new Map(running?.tasks.map((task) => [task.id, task.title]) ?? []),
    [running],
  );
  const context: TaskViewContext = {
    labels,
    locale,
    titles,
    onBranchAction: canChange ? onBranchAction : null,
    onCloseTask: canChange ? onCloseTask : null,
    onKeepTask: canChange ? onKeepTask : null,
    pending,
    branchesKnown: running?.branchesError === null,
  };
  const number = (value: number, word: string) =>
    value > 0 && (
      <>
        <b>{value.toLocaleString(locale)}</b> {word}
      </>
    );
  const blocked = tasksBlocked(data, labels);
  return (
    <section className="pd-tasks" aria-busy={pending}>
      <div className="pd-tasks-head">
        <p className="pd-group-cap">
          {board && (
            <Dotted
              parts={[
                ["open", number(board.open.length, labels.openWord)],
                ["waiting", number(board.waiting.length, labels.waitingWord)],
                ["done", number(board.done.length, labels.doneWord)],
              ]}
            />
          )}
        </p>
        <button
          className="pd-refresh"
          type="button"
          disabled={pending || !canRefresh}
          aria-label={labels.refreshTasks}
          onClick={onRefresh}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M20 7v5h-5M4 17v-5h5" />
            <path d="M4.9 8a8 8 0 0 1 13-3L20 8M4 16l2.1 3a8 8 0 0 0 13-3" />
          </svg>
        </button>
      </div>
      {error && (
        <p role="alert" className="pd-error">
          {error}
        </p>
      )}
      {data === null && pending && (
        <p role="status" className="pd-muted">
          {labels.loading}
        </p>
      )}
      {blocked && <p className="pd-muted">{blocked}</p>}
      {running?.branchesError && (
        <p className="pd-muted">
          {labels.branchesUnread} {running.branchesError}
        </p>
      )}
      {running?.closedError && (
        <p className="pd-muted">
          {labels.closedUnread} {running.closedError}
        </p>
      )}
      {board && running && (
        <>
          {running.tasks.length === 0 && !running.closedError && (
            <p className="pd-empty">{labels.noTasks}</p>
          )}
          <Lane lane="open" rows={board.open} context={context} />
          {running.truncated && <p className="pd-muted">{labels.truncated}</p>}
          <Lane lane="waiting" rows={board.waiting} context={context} />
          {board.done.length > 0 && (
            <button
              type="button"
              className="pd-task-more"
              aria-expanded={showDone}
              onClick={() => setShowDone(!showDone)}
            >
              {showDone ? labels.hideDone : labels.showDone}{" "}
              <span className="pd-group-count">{board.done.length.toLocaleString(locale)}</span>
            </button>
          )}
          {showDone && <Lane lane="done" rows={board.done} context={context} />}
        </>
      )}
    </section>
  );
}
