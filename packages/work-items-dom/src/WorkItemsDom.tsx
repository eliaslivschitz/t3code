import type { EnvironmentId, WorkItemHome, WorkItemId, WorkItemStatus } from "@t3tools/contracts";
import { useRef, useState, type FormEvent } from "react";

import {
  WORK_ITEM_TITLE_MAX_LENGTH,
  buildWorkItemsBoard,
  isValidWorkItemTitle,
  nextToggleStatus,
  type WorkItemFilter,
  type WorkItemsEnvironmentInput,
  type WorkItemsProjectRef,
  type WorkItemsThreadRef,
  type WorkItemsTreeRow,
} from "./workItemsViewModel.ts";

export type { WorkItemFilter, WorkItemsEnvironmentInput, WorkItemsProjectRef, WorkItemsThreadRef };

export interface WorkItemsUndoState {
  readonly environmentId: EnvironmentId;
  readonly id: WorkItemId;
  readonly title: string;
  readonly removedCount: number;
}

export interface WorkItemsRestoreDraft {
  readonly id: number;
  readonly title: string;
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
  readonly restoreDraft?: WorkItemsRestoreDraft | null | undefined;
  readonly showHeading?: boolean | undefined;
  readonly onCreate: (input: {
    readonly environmentId: EnvironmentId;
    readonly title: string;
    readonly home: WorkItemHome;
  }) => void;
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

function TaskRowNode({
  row,
  depth,
  confirmDeleteKey,
  onRequestConfirmDelete,
  onCancelConfirmDelete,
  onToggleStatus,
  onDelete,
}: {
  readonly row: WorkItemsTreeRow;
  readonly depth: number;
  readonly confirmDeleteKey: string | null;
  readonly onRequestConfirmDelete: (key: string) => void;
  readonly onCancelConfirmDelete: () => void;
  readonly onToggleStatus: WorkItemsDomProps["onToggleStatus"];
  readonly onDelete: WorkItemsDomProps["onDelete"];
}) {
  const rowKey = `${row.environmentId}:${row.item.id}`;
  const confirming = confirmDeleteKey === rowKey;
  const nextStatus = nextToggleStatus(row.item.status);
  const toggleLabel = row.isClosed ? `Reopen ${row.item.title}` : `Mark ${row.item.title} done`;
  const subtaskCount = row.item.children.total;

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
          {row.item.status === "in_progress" ||
          row.item.status === "canceled" ||
          subtaskCount > 0 ||
          row.item.origin.createdBy === "agent" ? (
            <div className="wi-row-meta">
              {row.item.status === "in_progress" ? (
                <span className="wi-badge wi-badge-progress">In progress</span>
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
            </div>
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
              confirmDeleteKey={confirmDeleteKey}
              onRequestConfirmDelete={onRequestConfirmDelete}
              onCancelConfirmDelete={onCancelConfirmDelete}
              onToggleStatus={onToggleStatus}
              onDelete={onDelete}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function WorkItemsDom(props: WorkItemsDomProps) {
  const [filter, setFilter] = useState<WorkItemFilter>("open");
  const [draftTitle, setDraftTitle] = useState("");
  const [seenRestoreId, setSeenRestoreId] = useState(0);
  const [selectedHomeKey, setSelectedHomeKey] = useState<string>("");
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  if (props.restoreDraft && props.restoreDraft.id !== seenRestoreId) {
    setSeenRestoreId(props.restoreDraft.id);
    if (draftTitle.trim().length === 0) {
      setDraftTitle(props.restoreDraft.title);
    }
  }

  const board = buildWorkItemsBoard(props.environments, filter);
  const activeHomeOption =
    board.homeOptions.find((option) => option.key === selectedHomeKey) ?? board.homeOptions[0];
  const trimmedDraft = draftTitle.trim();
  const canSubmit = activeHomeOption !== undefined && isValidWorkItemTitle(draftTitle);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || activeHomeOption === undefined) return;
    props.onCreate({
      environmentId: activeHomeOption.environmentId,
      title: trimmedDraft,
      home: activeHomeOption.home,
    });
    setDraftTitle("");
    setConfirmDeleteKey(null);
    if (filter === "done") {
      setFilter("open");
    }
    inputRef.current?.focus();
  };

  const shownCount = props.environments.reduce((sum, env) => sum + env.items.length, 0);
  const errorMessage = props.actionError || props.error;

  return (
    <div className="t3-work-items">
      {props.showHeading ? (
        <header className="wi-header">
          <h1>Tasks</h1>
          <span className="wi-summary wi-tabular">{board.counts.open} open</span>
        </header>
      ) : null}

      {board.homeOptions.length > 0 ? (
        <form className="wi-composer" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            type="text"
            dir="auto"
            className="wi-input"
            placeholder="Add a task…"
            aria-label="New task title"
            maxLength={WORK_ITEM_TITLE_MAX_LENGTH}
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
          />
          {board.homeOptions.length > 1 ? (
            <select
              className="wi-select"
              aria-label="Task destination"
              value={activeHomeOption?.key ?? ""}
              onChange={(event) => setSelectedHomeKey(event.target.value)}
            >
              {board.homeOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : null}
          <button type="submit" className="wi-btn wi-btn-primary" disabled={!canSubmit}>
            Add
          </button>
        </form>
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
              <p className="wi-empty-hint">
                Add one above, or ask an agent in any thread to track a task for you.
              </p>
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
                    confirmDeleteKey={confirmDeleteKey}
                    onRequestConfirmDelete={setConfirmDeleteKey}
                    onCancelConfirmDelete={() => setConfirmDeleteKey(null)}
                    onToggleStatus={props.onToggleStatus}
                    onDelete={props.onDelete}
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
