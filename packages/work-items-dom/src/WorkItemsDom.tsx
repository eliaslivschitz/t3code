import type {
  EnvironmentId,
  ThreadId,
  WorkItemId,
  WorkItemStatus,
  WorkItemVerification,
} from "@t3tools/contracts";
import { useState } from "react";

import {
  buildWorkItemsBoard,
  formatVerificationProbability,
  judgeRejectedLabel,
  nextToggleStatus,
  verificationGapLabel,
  verificationVerdictLabel,
  workingThreadStateLabel,
  type WorkItemFilter,
  type WorkItemsDetailState,
  type WorkItemsEnvironmentInput,
  type WorkItemsProjectRef,
  type WorkItemsThreadRef,
  type WorkItemsTreeRow,
} from "./workItemsViewModel.ts";

export type {
  WorkItemFilter,
  WorkItemsDetailState,
  WorkItemsEnvironmentInput,
  WorkItemsProjectRef,
  WorkItemsThreadRef,
};

export interface WorkItemsExpandedRef {
  readonly environmentId: EnvironmentId;
  readonly id: WorkItemId;
}

export interface WorkItemsUndoState {
  readonly environmentId: EnvironmentId;
  readonly id: WorkItemId;
  readonly title: string;
  readonly removedCount: number;
}

export interface WorkItemsDomProps {
  readonly environments: ReadonlyArray<WorkItemsEnvironmentInput>;
  readonly connectedWithoutReadAccess?: boolean | undefined;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly truncated: boolean;
  readonly totalCount: number;
  readonly actionError?: string | null | undefined;
  readonly lastDeleted?: WorkItemsUndoState | null | undefined;
  readonly showHeading?: boolean | undefined;
  readonly onToggleStatus: (input: {
    readonly environmentId: EnvironmentId;
    readonly id: WorkItemId;
    readonly status: WorkItemStatus;
  }) => void;
  readonly onDelete: (input: {
    readonly environmentId: EnvironmentId;
    readonly id: WorkItemId;
  }) => void;
  readonly onRestore?:
    | ((input: { readonly environmentId: EnvironmentId; readonly id: WorkItemId }) => void)
    | undefined;
  readonly onDismissUndo?: (() => void) | undefined;
  readonly onDismissActionError?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenThread?:
    | ((input: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) => void)
    | undefined;
  /** The one task whose verification history is open; the host loads its detail. */
  readonly expanded?: WorkItemsExpandedRef | null | undefined;
  readonly expandedDetail?: WorkItemsDetailState | null | undefined;
  readonly onToggleExpanded?: ((input: WorkItemsExpandedRef | null) => void) | undefined;
}

// Claims longer than this get a Show more toggle over the 3-line clamp.
const LONG_CLAIM_CHARS = 180;

const verificationTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatVerificationTime(iso: string): string {
  const millis = Date.parse(iso);
  return Number.isNaN(millis) ? iso : verificationTimeFormat.format(millis);
}

function VerificationEntry({ verification }: { readonly verification: WorkItemVerification }) {
  const [showFullClaim, setShowFullClaim] = useState(false);
  const probability = formatVerificationProbability(verification.probability);
  const claim = verification.claim.trim();
  const long = claim.length > LONG_CLAIM_CHARS || claim.split("\n").length > 3;
  return (
    <li className="wi-verification">
      <div className="wi-verification-meta">
        <span className={`wi-verdict wi-verdict-${verification.verdict}`}>
          {verificationVerdictLabel(verification.verdict)}
        </span>
        {verification.gap !== null ? (
          <span className="wi-verification-gap">{verificationGapLabel(verification.gap)}</span>
        ) : null}
        {probability !== null ? (
          <span className="wi-tabular">{probability} likely done</span>
        ) : null}
        <time className="wi-verification-time" dateTime={verification.createdAt}>
          {formatVerificationTime(verification.createdAt)}
        </time>
      </div>
      {claim.length > 0 ? (
        <>
          <p className={showFullClaim ? "wi-claim" : "wi-claim wi-claim-clamped"} dir="auto">
            {claim}
          </p>
          {long ? (
            <button
              type="button"
              className="wi-link-btn"
              aria-expanded={showFullClaim}
              onClick={() => setShowFullClaim((value) => !value)}
            >
              {showFullClaim ? "Show less" : "Show more"}
            </button>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

function VerificationHistory({
  detail,
  regionId,
}: {
  readonly detail: WorkItemsDetailState | null | undefined;
  readonly regionId: string;
}) {
  return (
    <div className="wi-verifications" id={regionId} role="region" aria-label="Verification history">
      {detail == null || (detail.isPending && detail.verifications.length === 0) ? (
        <p className="wi-verifications-hint">Loading verification history…</p>
      ) : detail.error !== null && detail.verifications.length === 0 ? (
        <p className="wi-verifications-hint wi-verifications-error">{detail.error}</p>
      ) : detail.verifications.length === 0 ? (
        <p className="wi-verifications-hint">No verifications yet.</p>
      ) : (
        <ol className="wi-verification-list">
          {detail.verifications.map((verification) => (
            <VerificationEntry key={verification.id} verification={verification} />
          ))}
        </ol>
      )}
    </div>
  );
}

function StatusGlyph({ status }: { readonly status: WorkItemStatus }) {
  if (status === "done") {
    return (
      <svg className="wi-glyph wi-glyph-done" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="7.5" fill="currentColor" />
        <path
          d="M5.75 9.25L8 11.5L12.5 6.75"
          fill="none"
          stroke="var(--background, #fff)"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === "canceled") {
    return (
      <svg className="wi-glyph wi-glyph-canceled" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M6.25 6.25L11.75 11.75"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (status === "in_progress") {
    return (
      <svg className="wi-glyph wi-glyph-progress" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="9" cy="9" r="3.4" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="wi-glyph wi-glyph-todo" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function TrashGlyph() {
  return (
    <svg className="wi-trash-glyph" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 4.5h10M6.2 4.5V3.3c0-.44.36-.8.8-.8h2c.44 0 .8.36.8.8v1.2M11.8 4.5l-.45 8.1a1 1 0 0 1-1 .94H5.65a1 1 0 0 1-1-.94L4.2 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface TaskRowHandlers {
  readonly confirmDeleteKey: string | null;
  readonly onRequestConfirmDelete: (key: string) => void;
  readonly onCancelConfirmDelete: () => void;
  readonly onToggleStatus: WorkItemsDomProps["onToggleStatus"];
  readonly onDelete: WorkItemsDomProps["onDelete"];
  readonly onOpenThread: WorkItemsDomProps["onOpenThread"];
  readonly expanded: WorkItemsExpandedRef | null | undefined;
  readonly expandedDetail: WorkItemsDetailState | null | undefined;
  readonly onToggleExpanded: WorkItemsDomProps["onToggleExpanded"];
}

function TaskRowNode({
  row,
  depth,
  handlers,
}: {
  readonly row: WorkItemsTreeRow;
  readonly depth: number;
  readonly handlers: TaskRowHandlers;
}) {
  const {
    confirmDeleteKey,
    onRequestConfirmDelete,
    onCancelConfirmDelete,
    onToggleStatus,
    onDelete,
    onOpenThread,
    expanded,
    expandedDetail,
    onToggleExpanded,
  } = handlers;
  const rowKey = `${row.environmentId}:${row.item.id}`;
  const confirming = confirmDeleteKey === rowKey;
  const nextStatus = nextToggleStatus(row.item.status);
  const toggleLabel = row.isClosed ? `Reopen ${row.item.title}` : `Mark ${row.item.title} done`;
  const subtaskCount = row.item.children.total;
  const canShowHistory = row.item.review !== null && onToggleExpanded !== undefined;
  const historyOpen =
    canShowHistory && expanded?.environmentId === row.environmentId && expanded.id === row.item.id;
  const historyRegionId = `wi-history-${rowKey}`;
  const showMeta =
    row.item.status === "in_progress" ||
    row.item.status === "canceled" ||
    subtaskCount > 0 ||
    row.item.origin.createdBy === "agent" ||
    row.workingThread !== null ||
    row.review !== null ||
    canShowHistory;

  return (
    <li className={depth > 0 ? "wi-item wi-item-nested" : "wi-item"}>
      <div
        className={[
          "wi-row",
          row.isClosed ? "wi-row-closed" : "",
          row.dimmedContext ? "wi-row-context" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <button
          type="button"
          className="wi-toggle"
          aria-label={toggleLabel}
          disabled={!row.canWrite}
          onClick={() =>
            onToggleStatus({
              environmentId: row.environmentId,
              id: row.item.id,
              status: nextStatus,
            })
          }
        >
          <StatusGlyph status={row.item.status} />
        </button>

        <div className="wi-row-body">
          <span className="wi-row-title" dir="auto">
            {row.item.title}
          </span>
          {showMeta ? (
            <div className="wi-row-meta">
              {row.review?.kind === "awaiting_confirmation" ? (
                <span className="wi-badge wi-badge-attention">Awaiting your confirmation</span>
              ) : row.item.status === "in_progress" ? (
                <span className="wi-badge wi-badge-progress">In progress</span>
              ) : null}
              {row.workingThread !== null ? (
                <span className="wi-working-thread">
                  {onOpenThread ? (
                    <button
                      type="button"
                      className="wi-link-btn wi-working-thread-title"
                      dir="auto"
                      aria-label={`Open thread ${row.workingThread.title}`}
                      onClick={() => {
                        const thread = row.workingThread;
                        if (thread === null) return;
                        onOpenThread({ environmentId: row.environmentId, threadId: thread.id });
                      }}
                    >
                      {row.workingThread.title}
                    </button>
                  ) : (
                    <span className="wi-working-thread-title" dir="auto">
                      {row.workingThread.title}
                    </span>
                  )}
                  <span
                    className={
                      row.workingThread.running
                        ? "wi-run-state wi-run-state-running"
                        : "wi-run-state"
                    }
                  >
                    {workingThreadStateLabel(row.workingThread.running)}
                  </span>
                </span>
              ) : null}
              {row.review?.kind === "judge_rejected" ? (
                <span className="wi-judge-hint">{judgeRejectedLabel(row.review.gap)}</span>
              ) : null}
              {row.item.status === "canceled" ? <span className="wi-badge">Canceled</span> : null}
              {subtaskCount > 0 ? (
                <span className="wi-badge wi-tabular">
                  {row.item.children.closed}/{subtaskCount} subtasks
                </span>
              ) : null}
              {row.item.origin.createdBy === "agent" ? (
                <span className="wi-badge">Agent</span>
              ) : null}
              {canShowHistory ? (
                <button
                  type="button"
                  className="wi-link-btn"
                  aria-expanded={historyOpen}
                  aria-controls={historyOpen ? historyRegionId : undefined}
                  onClick={() =>
                    onToggleExpanded?.(
                      historyOpen ? null : { environmentId: row.environmentId, id: row.item.id },
                    )
                  }
                >
                  {historyOpen ? "Hide verifications" : "Verifications"}
                </button>
              ) : null}
            </div>
          ) : null}
          {row.review?.kind === "awaiting_confirmation" && row.canWrite ? (
            <div className="wi-row-actions">
              <button
                type="button"
                className="wi-btn wi-btn-primary"
                aria-label={`Confirm ${row.item.title} done`}
                onClick={() =>
                  onToggleStatus({
                    environmentId: row.environmentId,
                    id: row.item.id,
                    status: "done",
                  })
                }
              >
                Confirm done
              </button>
            </div>
          ) : null}
          {historyOpen ? (
            <VerificationHistory detail={expandedDetail} regionId={historyRegionId} />
          ) : null}
        </div>

        {row.canWrite ? (
          confirming ? (
            <div
              className="wi-confirm"
              role="group"
              aria-label={`Confirm deleting ${row.item.title}`}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  onCancelConfirmDelete();
                }
              }}
            >
              <span className="wi-confirm-text">Delete with subtasks?</span>
              <button
                type="button"
                className="wi-btn wi-btn-danger"
                onClick={() => {
                  onCancelConfirmDelete();
                  onDelete({ environmentId: row.environmentId, id: row.item.id });
                }}
              >
                Delete
              </button>
              <button type="button" className="wi-btn wi-btn-ghost" onClick={onCancelConfirmDelete}>
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="wi-delete"
              aria-label={`Delete ${row.item.title}`}
              onClick={() => {
                if (subtaskCount > 0) {
                  onRequestConfirmDelete(rowKey);
                } else {
                  onCancelConfirmDelete();
                  onDelete({ environmentId: row.environmentId, id: row.item.id });
                }
              }}
            >
              <TrashGlyph />
            </button>
          )
        ) : null}
      </div>

      {row.children.length > 0 ? (
        <ul className="wi-children">
          {row.children.map((child) => (
            <TaskRowNode
              key={`${child.environmentId}:${child.item.id}`}
              row={child}
              depth={depth + 1}
              handlers={handlers}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function WorkItemsDom(props: WorkItemsDomProps) {
  const [filter, setFilter] = useState<WorkItemFilter>("open");
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const board = buildWorkItemsBoard(props.environments, filter);
  const shownCount = props.environments.reduce((sum, env) => sum + env.items.length, 0);
  const errorMessage = props.actionError || props.error;
  const rowHandlers: TaskRowHandlers = {
    confirmDeleteKey,
    onRequestConfirmDelete: setConfirmDeleteKey,
    onCancelConfirmDelete: () => setConfirmDeleteKey(null),
    onToggleStatus: props.onToggleStatus,
    onDelete: props.onDelete,
    onOpenThread: props.onOpenThread,
    expanded: props.expanded,
    expandedDetail: props.expandedDetail,
    onToggleExpanded: props.onToggleExpanded,
  };

  return (
    <div className="t3-work-items">
      {props.showHeading ? (
        <header className="wi-header">
          <h1>Tasks</h1>
          <span className="wi-summary wi-tabular">
            {board.counts.toConfirm > 0
              ? `${board.counts.open} open · ${board.counts.toConfirm} to confirm`
              : `${board.counts.open} open`}
          </span>
        </header>
      ) : null}

      <div className="wi-toolbar">
        <div className="wi-filters" role="group" aria-label="Filter tasks">
          {(
            [
              { id: "open", label: "Open", count: board.counts.open },
              { id: "all", label: "All", count: board.counts.all },
              { id: "done", label: "Done", count: board.counts.done },
            ] as const
          ).map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={filter === entry.id ? "wi-filter wi-filter-active" : "wi-filter"}
              aria-pressed={filter === entry.id}
              onClick={() => {
                setFilter(entry.id);
                setConfirmDeleteKey(null);
              }}
            >
              <span>{entry.label}</span>
              <span className="wi-filter-count wi-tabular">{entry.count}</span>
            </button>
          ))}
        </div>
        {board.counts.toConfirm > 0 ? (
          <span className="wi-to-confirm wi-tabular" role="status">
            {board.counts.toConfirm} awaiting your confirmation
          </span>
        ) : null}
        {props.truncated ? (
          <span className="wi-truncated wi-tabular">
            Showing {shownCount} of {props.totalCount}
          </span>
        ) : null}
      </div>

      {errorMessage ? (
        <div className="wi-banner wi-banner-error" role="alert">
          <span className="wi-banner-text">{errorMessage}</span>
          <div className="wi-banner-actions">
            {props.error && props.onRetry ? (
              <button type="button" className="wi-btn wi-btn-ghost" onClick={props.onRetry}>
                Retry
              </button>
            ) : null}
            {props.actionError && props.onDismissActionError ? (
              <button
                type="button"
                className="wi-btn wi-btn-ghost"
                aria-label="Dismiss error"
                onClick={props.onDismissActionError}
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {props.lastDeleted ? (
        <div className="wi-banner wi-banner-undo" role="status">
          <span className="wi-banner-text" dir="auto">
            Deleted “{props.lastDeleted.title}”
            {props.lastDeleted.removedCount > 1
              ? ` and ${props.lastDeleted.removedCount - 1} ${
                  props.lastDeleted.removedCount - 1 === 1 ? "subtask" : "subtasks"
                }`
              : ""}
          </span>
          <div className="wi-banner-actions">
            {props.onRestore ? (
              <button
                type="button"
                className="wi-btn wi-btn-ghost"
                onClick={() => {
                  const deleted = props.lastDeleted;
                  if (!deleted) return;
                  props.onRestore?.({
                    environmentId: deleted.environmentId,
                    id: deleted.id,
                  });
                }}
              >
                Undo
              </button>
            ) : null}
            {props.onDismissUndo ? (
              <button
                type="button"
                className="wi-btn wi-btn-ghost"
                aria-label="Dismiss"
                onClick={props.onDismissUndo}
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {props.environments.length === 0 ? (
        <div className="wi-empty" role="status">
          {props.connectedWithoutReadAccess ? (
            <>
              <p className="wi-empty-title">Tasks unavailable</p>
              <p className="wi-empty-hint">
                This connection does not have permission to view tasks.
              </p>
            </>
          ) : (
            <>
              <p className="wi-empty-title">No environment connected</p>
              <p className="wi-empty-hint">
                Connect to a T3 Code server to view and manage your tasks.
              </p>
            </>
          )}
        </div>
      ) : props.isPending && board.counts.all === 0 ? (
        <div className="wi-empty" role="status">
          <p className="wi-empty-hint">Loading tasks…</p>
        </div>
      ) : props.error && board.counts.all === 0 ? null : board.sections.length === 0 ? (
        <div className="wi-empty" role="status">
          {filter === "open" && board.counts.done > 0 ? (
            <>
              <p className="wi-empty-title">All open tasks are done</p>
              <button
                type="button"
                className="wi-btn wi-btn-ghost"
                onClick={() => setFilter("done")}
              >
                Show completed ({board.counts.done})
              </button>
            </>
          ) : filter === "done" && board.counts.open > 0 ? (
            <>
              <p className="wi-empty-title">No completed tasks yet</p>
              <button
                type="button"
                className="wi-btn wi-btn-ghost"
                onClick={() => setFilter("open")}
              >
                Show open ({board.counts.open})
              </button>
            </>
          ) : (
            <>
              <p className="wi-empty-title">No tasks yet</p>
              <p className="wi-empty-hint">Ask an agent in any thread to track a task for you.</p>
            </>
          )}
        </div>
      ) : (
        <div className="wi-sections">
          {board.sections.map((section) => (
            <section key={section.key} className="wi-section" aria-label={section.label}>
              <header className="wi-section-header">
                <div className="wi-section-title-group">
                  <h2 dir="auto">{section.label}</h2>
                  {section.projectBadge ? (
                    <span className="wi-section-badge" dir="auto">
                      {section.projectBadge}
                    </span>
                  ) : null}
                  {section.environmentLabel ? (
                    <span className="wi-section-badge" dir="auto">
                      {section.environmentLabel}
                    </span>
                  ) : null}
                </div>
                <span className="wi-section-count wi-tabular">
                  {section.openCount}/{section.totalCount}
                </span>
              </header>
              <ul className="wi-list">
                {section.roots.map((row) => (
                  <TaskRowNode
                    key={`${row.environmentId}:${row.item.id}`}
                    row={row}
                    depth={0}
                    handlers={rowHandlers}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
