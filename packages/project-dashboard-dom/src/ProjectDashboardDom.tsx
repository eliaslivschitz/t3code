import type { ProjectDashboard } from "@t3tools/contracts";
import { indexThreadTopics, groupVisibleThreads } from "@t3tools/shared/projectThreadTopics";
import {
  projectThreadLane,
  type ProjectThreadLane,
  type ProjectThreadMark,
} from "@t3tools/shared/projectThreadLane";
import { type ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useMemo, useState, type ReactNode } from "react";

export type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";

export type ProjectDashboardTarget =
  | { kind: "project"; environmentId: string; projectId: string }
  | { kind: "thread"; threadId: string }
  | { kind: "task"; taskId: string }
  | { kind: "whatsapp" }
  | { kind: "archive" };

export type DomLink<T extends ProjectDashboardTarget = ProjectDashboardTarget> = (
  target: T,
  children: ReactNode,
  className: string,
) => ReactNode;

interface DirectoryProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly createdAt?: string;
  readonly iconDataUrl?: string | null | undefined;
  readonly iconText?: string | null | undefined;
  readonly lastActiveAt?: string | null | undefined;
  readonly threadCount?: number | undefined;
  readonly activeCount?: number | undefined;
  readonly archivedAt?: string | null | undefined;
}

function WorkMark({ done }: { readonly done: boolean }) {
  return (
    <svg className="pd-check" data-done={done ? "true" : "false"} viewBox="0 0 16 16" aria-hidden>
      <rect
        x="1.5"
        y="1.5"
        width="13"
        height="13"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      {done && (
        <path
          d="M4.2 8.2 6.7 10.7 11.8 5.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function stateWord(mark: ProjectThreadMark | undefined, labels: ProjectDashboardLabels) {
  switch (mark?.state) {
    case "approval":
      return labels.approval;
    case "input":
      return labels.input;
    case "working":
      return labels.working;
    case "settled":
      return labels.settled;
    default:
      return null;
  }
}

function noteWord(note: ProjectThreadMark["note"], labels: ProjectDashboardLabels) {
  switch (note) {
    case "plan":
      return labels.planReady;
    case "guest":
      return labels.guestWaiting;
    case "pullRequest":
      return labels.openPullRequest;
    case "issue":
      return labels.linkedIssue;
    default:
      return null;
  }
}

function lastActivity(project: DirectoryProject) {
  return project.lastActiveAt ?? project.createdAt;
}

function ProjectInitial({ title }: { title: string }) {
  return (
    <span className="pd-project-initial" aria-hidden>
      {title
        .trim()
        .split(/\s+/u)
        .slice(0, 2)
        .map((word) => Array.from(word)[0])
        .join("")
        .toLocaleUpperCase()}
    </span>
  );
}

export type ProjectDirectorySort = "recent" | "name" | "newest";

export interface ProjectDirectoryDomProps<Project extends DirectoryProject = DirectoryProject> {
  readonly query?: string;
  readonly sort?: ProjectDirectorySort;
  readonly groups: ReadonlyArray<{
    environmentId: string;
    label: string;
    projects: readonly Project[];
  }>;
  readonly labels: ProjectDashboardLabels;
  readonly renderLink: DomLink<Extract<ProjectDashboardTarget, { kind: "project" }>>;
  readonly emptyMessage?: string | undefined;
  readonly locale?: string | undefined;
  readonly renderIcon?: (environmentId: string, project: Project) => ReactNode;
}

export function ProjectDirectoryDom<Project extends DirectoryProject>({
  groups,
  query = "",
  sort = "recent",
  labels,
  renderLink,
  emptyMessage,
  renderIcon,
  locale,
}: ProjectDirectoryDomProps<Project>) {
  const needle = query.trim().toLocaleLowerCase();
  const visible = groups
    .map((group) => ({
      ...group,
      projects: group.projects
        .filter((project) =>
          [project.title, project.workspaceRoot, group.label].some((value) =>
            value.toLocaleLowerCase().includes(needle),
          ),
        )
        .sort(
          (a, b) =>
            (sort === "recent"
              ? (lastActivity(b) ?? "").localeCompare(lastActivity(a) ?? "")
              : 0) ||
            (sort === "newest" ? (b.createdAt ?? "").localeCompare(a.createdAt ?? "") : 0) ||
            a.title.localeCompare(b.title),
        ),
    }))
    .filter((group) => group.projects.length > 0);
  return (
    <div className="t3-projects pd-directory">
      {!visible.length && groups.length > 0 && (
        <p role="status" className="pd-muted">
          {labels.noProjectsMatch}
        </p>
      )}
      {emptyMessage && (
        <p role="status" className="pd-muted">
          {emptyMessage}
        </p>
      )}
      {visible.map((group) => (
        <section key={group.environmentId}>
          <h2 className="pd-group-heading">
            {group.label}
            <small>{group.projects.length.toLocaleString(locale)}</small>
          </h2>
          <ProjectDirectoryBoard
            rows={group.projects.map((project) => ({
              project,
              environmentId: group.environmentId,
            }))}
            labels={labels}
            renderLink={renderLink}
            renderIcon={renderIcon}
            locale={locale}
          />
        </section>
      ))}
    </div>
  );
}

export function ProjectDirectoryBoard<Project extends DirectoryProject>({
  rows,
  labels,
  renderLink,
  renderIcon,
  locale,
}: Pick<ProjectDirectoryDomProps<Project>, "labels" | "renderLink"> & {
  readonly rows: ReadonlyArray<{
    readonly project: Project;
    readonly environmentId: string;
    readonly description?: string;
  }>;
  readonly renderIcon?: ProjectDirectoryDomProps<Project>["renderIcon"];
  readonly locale?: string | undefined;
}) {
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" });
  return (
    <ul className="pd-board">
      {rows.map(({ project, environmentId, description }) => {
        const activityAt = lastActivity(project);
        return (
          <li
            key={JSON.stringify([environmentId, project.id])}
            data-tone={
              Array.from(project.title).reduce((v, c) => (v * 31 + c.charCodeAt(0)) >>> 0, 0) % 5
            }
          >
            {renderLink(
              { kind: "project", environmentId, projectId: project.id },
              <>
                <span className="pd-tile-top">
                  <span className="pd-tile-icon">
                    {renderIcon?.(environmentId, project) ??
                      (project.iconDataUrl ? (
                        <img src={project.iconDataUrl} alt="" />
                      ) : project.iconText ? (
                        <span aria-hidden>{project.iconText}</span>
                      ) : (
                        <ProjectInitial title={project.title} />
                      ))}
                  </span>
                  {Boolean(project.activeCount) && (
                    <small className="pd-running">
                      {labels.activeNow} {project.activeCount}
                    </small>
                  )}
                  <i className="pd-chevron" aria-hidden />
                </span>
                <strong className="pd-tile-title">{project.title}</strong>
                {description && <small className="pd-destination">{description}</small>}
                {project.archivedAt && <small>{labels.archived}</small>}
                <span className="pd-tile-stats">
                  {project.threadCount !== undefined && project.threadCount > 0 && (
                    <span>
                      <small>{labels.threads} &middot; T3</small>
                      <b>{project.threadCount.toLocaleString(locale)}</b>
                    </span>
                  )}
                  {activityAt && (
                    <span>
                      <small>{labels.latestActivity}</small>
                      <time dateTime={activityAt}>{date.format(Date.parse(activityAt))}</time>
                    </span>
                  )}
                </span>
              </>,
              "pd-project-link",
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface ProjectDashboardDomProps {
  readonly title: string;
  readonly workspaceRoot: string;
  readonly environmentLabel: string;
  readonly data: ProjectDashboard | null;
  readonly tasks: ReadonlyArray<{
    id: string;
    title: string;
    enabled: boolean;
    nextRunAt?: string | null;
  }>;
  readonly liveThreads?: readonly {
    id: string;
    title: string;
    state: "approval" | "input" | "working";
  }[];
  readonly taskStatus: string | null;
  readonly status: string | null;
  readonly error: string | null;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly refreshDisabled: boolean;
  readonly onRefresh: () => void;
  readonly onOpenSettings?: () => void;
  readonly renderLink: DomLink<Exclude<ProjectDashboardTarget, { kind: "project" }>>;
  readonly onExpandThread?: (threadId: string | null) => void;
  readonly renderThreadPreview?: (threadId: string) => ReactNode;
  readonly preview?: ReactNode;
  readonly icon?: ReactNode;
  readonly detailPending?: boolean;
  readonly marks?: Readonly<Record<string, ProjectThreadMark>>;
  readonly client?: {
    readonly name: string;
    readonly unread: number;
    readonly lastMessage: string | null;
  } | null;
  readonly showWhatsApp?: boolean;
}

export function ProjectDashboardDom({
  title,
  environmentLabel,
  data,
  tasks,
  taskStatus,
  liveThreads,
  status,
  error,
  locale,
  labels,
  refreshDisabled,
  onRefresh,
  onOpenSettings,
  renderLink,
  onExpandThread,
  renderThreadPreview,
  preview,
  icon,
  marks,
  client = null,
  showWhatsApp = false,
}: ProjectDashboardDomProps) {
  const [limit, setLimit] = useState(40);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [lane, setLane] = useState<ProjectThreadLane | "all">("all");
  const topics = useMemo(() => indexThreadTopics(data?.threads ?? []), [data?.threads]);
  const lanes = useMemo(() => {
    const counts = { all: 0, needsYou: 0, working: 0, open: 0, done: 0 };
    for (const thread of data?.threads ?? []) {
      counts.all += 1;
      counts[projectThreadLane(thread, marks?.[thread.threadId])] += 1;
    }
    return counts;
  }, [data?.threads, marks]);
  const visibleLane = lane !== "all" && lanes[lane] === 0 ? "all" : lane;
  const list = useMemo(() => {
    const search = query.trim().toLocaleLowerCase(locale);
    const filtered = (data?.threads ?? []).filter(
      (thread) =>
        (visibleLane === "all" ||
          projectThreadLane(thread, marks?.[thread.threadId]) === visibleLane) &&
        (!search || thread.title.toLocaleLowerCase(locale).includes(search)),
    );
    filtered.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return filtered;
  }, [data?.threads, locale, marks, query, visibleLane]);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  function expand(threadId: string) {
    const next = expanded === threadId ? null : threadId;
    setExpanded(next);
    onExpandThread?.(next);
  }
  const hasWhatsAppAction = Boolean(client || showWhatsApp);
  return (
    <div className="t3-projects pd-dashboard">
      <div className="pd-heading">
        <span className="pd-heading-icon">{icon ?? <ProjectInitial title={title} />}</span>
        <div className="pd-title">
          <small>{environmentLabel}</small>
          <h1>{title}</h1>
        </div>
        <div className="pd-heading-actions">
          {onOpenSettings && (
            <button
              className="pd-refresh"
              type="button"
              aria-label={labels.projectSettings}
              onClick={onOpenSettings}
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
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          )}
          <button
            className="pd-refresh"
            type="button"
            disabled={refreshDisabled}
            aria-label={labels.refresh}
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
      </div>
      {error && (
        <p role="alert" className="pd-error">
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="pd-muted">
          {status}
        </p>
      )}
      {hasWhatsAppAction && (
        <section className="pd-whatsapp">
          {renderLink(
            { kind: "whatsapp" },
            <>
              <span className="pd-whatsapp-icon" aria-hidden>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                </svg>
              </span>
              <span className="pd-whatsapp-body">
                <strong dir="auto">{client ? client.name : labels.whatsAppChats}</strong>
                <small dir="auto">
                  {client
                    ? client.lastMessage
                      ? client.lastMessage
                      : client.unread > 0
                        ? `${labels.whatsApp} · ${labels.unread} ${client.unread.toLocaleString(locale)}`
                        : labels.whatsApp
                    : labels.whatsApp}
                </small>
              </span>
              {client && client.unread > 0 && (
                <span className="pd-whatsapp-badge">{client.unread.toLocaleString(locale)}</span>
              )}
              <i className="pd-chevron" aria-hidden />
            </>,
            "pd-whatsapp-button",
          )}
        </section>
      )}
      {liveThreads && liveThreads.length > 0 && (
        <section className="pd-live">
          <h2>
            {labels.activeNow} <small>{liveThreads.length.toLocaleString(locale)}</small>
          </h2>
          <ul className="pd-rows">
            {liveThreads.map((thread) => (
              <li key={thread.id}>
                {renderLink(
                  { kind: "thread", threadId: thread.id },
                  <>
                    <strong>{thread.title}</strong>
                    <span data-state={thread.state}>
                      {thread.state === "working"
                        ? labels.working
                        : thread.state === "input"
                          ? labels.input
                          : labels.approval}
                    </span>
                  </>,
                  "pd-live-link",
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {preview}
      {data && (
        <section>
          <h2>
            {labels.threads} <small>{data.threads.length.toLocaleString(locale)}</small>
          </h2>
          {data.threads.length > 0 && (
            <div className="pd-lanes" role="group" aria-label={labels.threadLane}>
              {(
                [
                  ["all", labels.allThreads],
                  ["needsYou", labels.needsYou],
                  ["working", labels.working],
                  ["open", labels.openLane],
                  ["done", labels.done],
                ] as const
              ).map(([id, label]) =>
                id !== "all" && lanes[id] === 0 ? null : (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={visibleLane === id}
                    onClick={() => {
                      setLane(id);
                      setLimit(40);
                    }}
                  >
                    {label}
                    <b>{lanes[id].toLocaleString(locale)}</b>
                  </button>
                ),
              )}
            </div>
          )}
          {data.threads.length > 0 && (
            <div className="pd-thread-controls">
              <input
                type="search"
                value={query}
                aria-label={labels.threadSearch}
                placeholder={labels.threadSearch}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setLimit(40);
                }}
              />
            </div>
          )}
          {list.length ? (
            groupVisibleThreads(list.slice(0, limit), topics).map(([topic, threads]) => (
              <section key={JSON.stringify(topic)} className="pd-thread-topic">
                <h3 dir="auto">{topic ?? labels.other}</h3>
                <ul className="pd-rows pd-thread-list">
                  {threads.map((thread) => {
                    const historical = thread.source === "bb";
                    const isExpanded = expanded === thread.threadId;
                    const mark = marks?.[thread.threadId];
                    const laneOf = projectThreadLane(thread, mark);
                    const words = [
                      date.format(Date.parse(thread.updatedAt)),
                      stateWord(mark, labels),
                      noteWord(mark?.note ?? null, labels),
                    ].filter((word) => word !== null);
                    const canExpand =
                      !historical && !thread.archivedAt && Boolean(renderThreadPreview);
                    return (
                      <li key={thread.threadId} className="pd-thread" data-lane={laneOf}>
                        <div className="pd-thread-line">
                          <WorkMark done={laneOf === "done"} />
                          <div className="pd-thread-title">
                            {historical ? (
                              <strong>{thread.title}</strong>
                            ) : (
                              renderLink(
                                { kind: "thread", threadId: thread.threadId },
                                thread.title,
                                "pd-thread-link",
                              )
                            )}
                            <small>
                              {words.join(" · ")}
                              {thread.archivedAt &&
                                (historical ? (
                                  <> · {labels.archived}</>
                                ) : (
                                  <>
                                    {" "}
                                    ·{" "}
                                    {renderLink(
                                      { kind: "archive" },
                                      labels.archived,
                                      "pd-archive-link",
                                    )}
                                  </>
                                ))}
                            </small>
                          </div>
                          {canExpand && (
                            <button
                              type="button"
                              className="pd-expand"
                              aria-label={labels.threadDetails + " · " + thread.title}
                              aria-expanded={isExpanded}
                              onClick={() => expand(thread.threadId)}
                            >
                              <i className="pd-chevron" aria-hidden />
                            </button>
                          )}
                        </div>
                        {isExpanded && canExpand && (
                          <div className="pd-thread-details">
                            {renderThreadPreview?.(thread.threadId)}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          ) : (
            <p className="pd-empty">{data.threads.length ? labels.noMatches : labels.noThreads}</p>
          )}
          {list.length > limit && (
            <button type="button" className="pd-more" onClick={() => setLimit(limit + 40)}>
              {labels.more}
            </button>
          )}
        </section>
      )}
      {(tasks.length > 0 || taskStatus) && (
        <section>
          <h2>
            {labels.scheduledTasks}{" "}
            <small>{tasks.length > 0 && tasks.length.toLocaleString(locale)}</small>
          </h2>
          {tasks.length ? (
            <ul className="pd-rows">
              {tasks.map((task) => (
                <li key={task.id}>
                  {renderLink(
                    { kind: "task", taskId: task.id },
                    <>
                      <span className="pd-task-name">
                        <strong>{task.title}</strong>
                        {task.enabled && task.nextRunAt && (
                          <small>
                            {labels.nextRun} ·{" "}
                            {new Intl.DateTimeFormat(locale, {
                              dateStyle: "medium",
                              timeStyle: "short",
                            }).format(Date.parse(task.nextRunAt))}
                          </small>
                        )}
                      </span>
                      <small>{task.enabled ? labels.enabled : labels.paused}</small>
                    </>,
                    "pd-task-link",
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="pd-muted">{taskStatus ?? labels.noTasks}</p>
          )}
        </section>
      )}
    </div>
  );
}
