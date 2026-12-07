import type { ProjectDashboard } from "@t3tools/contracts";
import { indexThreadTopics, groupVisibleThreads } from "@t3tools/shared/projectThreadTopics";
import {
  projectThreadLane,
  type ProjectThreadLane,
  type ProjectThreadMark,
} from "@t3tools/shared/projectThreadLane";
import { bbHistoryLabel, type ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { ActivityHistory, formatActivityTime } from "./ActivityHistory.tsx";

export type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";

export type ProjectDashboardTarget =
  | { kind: "project"; environmentId: string; projectId: string }
  | { kind: "thread"; threadId: string }
  | { kind: "task"; taskId: string }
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

function Hours({
  hours,
  labels,
  formatter,
}: {
  hours: ProjectDashboard["hours"];
  labels: ProjectDashboardLabels;
  formatter: Intl.NumberFormat;
}) {
  const values = [
    [labels.dailySpan, hours.dailySpanMs],
    [labels.threadUnion, hours.threadUnionMs],
    [labels.sessions, hours.sessionMs],
  ] as const;
  return (
    <dl className="pd-hours">
      {values.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{hours.messageCount ? formatter.format(value / 3_600_000) : labels.unavailable}</dd>
          <span className="pd-method-track" aria-hidden>
            <i
              style={{
                width: hours.dailySpanMs
                  ? Math.min(100, (value / hours.dailySpanMs) * 100) + "%"
                  : 0,
              }}
            />
          </span>
        </div>
      ))}
    </dl>
  );
}

function Usage({
  usage,
  labels,
  locale,
}: {
  usage: ProjectDashboard["usage"];
  labels: ProjectDashboardLabels;
  locale: string;
}) {
  const count = new Intl.NumberFormat(locale);
  const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD" });
  const amount = (value: number | null) =>
    value === null ? labels.unavailable : usd.format(value);
  const breakdown = [
    [labels.inputTokens, usage.inputTokens],
    [labels.outputTokens, usage.outputTokens],
    [labels.cachedTokens, usage.cachedInputTokens],
    [labels.cacheCreation, usage.cacheCreationTokens],
    [labels.reasoningTokens, usage.reasoningTokens],
  ] as const;
  return (
    <details className="pd-usage">
      <summary>
        <span className="pd-usage-name">{labels.allTimeUsage}</span>
        <span>
          <small>
            {usage.measuredTurns && usage.completeTurns < usage.totalTurns
              ? labels.tokensPartial
              : labels.tokens}
          </small>
          <strong>
            {usage.measuredTurns ? count.format(usage.totalTokens) : labels.unavailable}
          </strong>
        </span>
        <span>
          <small>
            {usage.pricedTurns && usage.pricedTurns < usage.totalTurns
              ? labels.costPartial
              : usage.estimatedCostUsd !== null && usage.reportedCostUsd === null
                ? labels.estimatedCost
                : labels.cost}
          </small>
          <strong>{amount(usage.costUsd)}</strong>
        </span>
        <i className="pd-chevron" aria-hidden />
        <span className="pd-price-coverage">
          {labels.pricedTurns} · {count.format(usage.pricedTurns)} /{" "}
          {count.format(usage.totalTurns)}
        </span>
      </summary>
      <dl className="pd-breakdown">
        {breakdown.map(([label, value]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>
              {value !== null && usage.measuredTurns ? count.format(value) : labels.unavailable}
            </dd>
          </Fragment>
        ))}
        <dt>{labels.reportedCost}</dt>
        <dd>{amount(usage.reportedCostUsd)}</dd>
        <dt>{labels.estimatedCost}</dt>
        <dd>{amount(usage.estimatedCostUsd)}</dd>
        <dt>{labels.measuredTurns}</dt>
        <dd>
          {count.format(usage.measuredTurns)} / {count.format(usage.totalTurns)}
        </dd>
        <dt>{labels.pricedTurns}</dt>
        <dd>
          {count.format(usage.pricedTurns)} / {count.format(usage.totalTurns)}
        </dd>
      </dl>
    </details>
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
  readonly conversation?: ReactNode;
  readonly openWa?: {
    readonly url: string | null;
    readonly label: string;
    readonly editable: boolean;
  } | null;
  readonly onOpenWa?: () => void;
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
  renderLink,
  onExpandThread,
  renderThreadPreview,
  preview,
  icon,
  detailPending = false,
  marks,
  client = null,
  conversation = null,
  openWa = null,
  onOpenWa,
}: ProjectDashboardDomProps) {
  const [limit, setLimit] = useState(40);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("all");
  const [sort, setSort] = useState("recent");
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
        (source === "all" || (thread.source ?? "t3") === source) &&
        (!search || thread.title.toLocaleLowerCase(locale).includes(search)),
    );
    if (sort === "recent")
      filtered.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    if (sort === "time")
      filtered.sort((left, right) => right.hours.sessionMs - left.hours.sessionMs);
    if (sort === "tokens")
      filtered.sort((left, right) => right.usage.totalTokens - left.usage.totalTokens);
    return filtered;
  }, [data?.threads, locale, marks, query, sort, source, visibleLane]);
  const history = data?.history;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const tokenCount = new Intl.NumberFormat(locale, { notation: "compact" });
  const bbState = history && bbHistoryLabel(history.bbStatus, labels);
  const hours = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "hour",
    maximumFractionDigits: 2,
  });
  function expand(threadId: string) {
    const next = expanded === threadId ? null : threadId;
    setExpanded(next);
    onExpandThread?.(next);
  }
  return (
    <div className="t3-projects pd-dashboard">
      <div className="pd-heading">
        <span className="pd-heading-icon">{icon ?? <ProjectInitial title={title} />}</span>
        <div className="pd-title">
          <small>{environmentLabel}</small>
          <h1>{title}</h1>
        </div>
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
      {client && (
        <section className="pd-client">
          <h2 dir="auto">
            {client.name}
            <small>
              {labels.whatsApp}
              {client.unread > 0 && (
                <>
                  {" "}
                  · {labels.unread} {client.unread.toLocaleString(locale)}
                </>
              )}
            </small>
          </h2>
          {client.lastMessage && <p dir="auto">{client.lastMessage}</p>}
        </section>
      )}
      <section
        className="pd-conversation"
        data-conversation-scope="project"
        aria-label={labels.conversation}
      >
        <h2>{labels.conversation}</h2>
        {openWa && (openWa.url !== null || openWa.editable) ? (
          <div className="pd-openwa">
            {openWa.url !== null ? <p dir="auto">{openWa.url}</p> : null}
            {openWa.editable ? (
              <button type="button" onClick={onOpenWa}>
                {openWa.label}
              </button>
            ) : null}
          </div>
        ) : null}
        {conversation}
      </section>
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
      {data && !detailPending && (
        <>
          <div className="pd-overview">
            {data.days && <ActivityHistory days={data.days} locale={locale} labels={labels} />}
            <Usage usage={data.usage} labels={labels} locale={locale} />
          </div>
          <div className="pd-coverage">
            <div>
              <small>{labels.recordedPeriod}</small>
              <strong>
                {history?.firstActivityAt && history.lastActivityAt
                  ? date.formatRange(
                      Date.parse(history.firstActivityAt),
                      Date.parse(history.lastActivityAt),
                    )
                  : labels.unavailable}
              </strong>
            </div>
            <div>
              <small>{labels.historySources}</small>
              <span className="pd-sources">
                <b>T3 Code</b>
                {history?.bbStatus === "included" && <b>BB</b>}
              </span>
            </div>
            <div>
              <small>{labels.bbThreads}</small>
              <strong>
                {history?.bbStatus === "included"
                  ? history.bbThreads.toLocaleString(locale)
                  : labels.unavailable}
              </strong>
              <span className="pd-coverage-status">{bbState ?? labels.unknownCoverage}</span>
            </div>
          </div>
          <section className="pd-estimates">
            <h2>{labels.hours}</h2>
            <Hours hours={data.hours} labels={labels} formatter={hours} />
            <details className="pd-methods">
              <summary>
                <i className="pd-chevron" aria-hidden />
                {labels.howHours}
              </summary>
              <ul>
                <li>{labels.dailyExplanation}</li>
                <li>{labels.unionExplanation}</li>
                <li>{labels.sessionExplanation}</li>
              </ul>
            </details>
          </section>
          {preview}
        </>
      )}
      {data && (
        <section>
          <h2>
            {labels.threads} <small>{data.threads.length.toLocaleString(locale)}</small>
          </h2>
          {detailPending && data.threads.length > 0 && (
            <p className="pd-muted">{labels.usagePending}</p>
          )}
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
              {!detailPending && (
                <>
                  <select
                    aria-label={labels.threadSource}
                    value={source}
                    onChange={(event) => {
                      setSource(event.currentTarget.value);
                      setLimit(40);
                    }}
                  >
                    <option value="all">{labels.allSources}</option>
                    <option value="t3">T3 Code</option>
                    <option value="bb">BB</option>
                  </select>
                  <select
                    aria-label={labels.threadSort}
                    value={sort}
                    onChange={(event) => {
                      setSort(event.currentTarget.value);
                      setLimit(40);
                    }}
                  >
                    <option value="recent">{labels.recentFirst}</option>
                    <option value="time">{labels.mostTime}</option>
                    <option value="tokens">{labels.mostTokens}</option>
                  </select>
                </>
              )}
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
                      historical ? "BB" : "T3 Code",
                      date.format(Date.parse(thread.updatedAt)),
                      stateWord(mark, labels),
                      noteWord(mark?.note ?? null, labels),
                    ].filter((word) => word !== null);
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
                              {thread.usage.measuredTurns > 0 && (
                                <>
                                  {" "}
                                  {"\u00b7"}{" "}
                                  {thread.usage.completeTurns < thread.usage.totalTurns
                                    ? labels.tokensPartial
                                    : labels.tokens}{" "}
                                  {tokenCount.format(thread.usage.totalTokens)}
                                </>
                              )}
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
                          {!detailPending && (
                            <div className="pd-thread-amount">
                              <strong>
                                {thread.hours.messageCount
                                  ? formatActivityTime(thread.hours.sessionMs, locale)
                                  : labels.unavailable}
                              </strong>
                              <small>{labels.activeTime}</small>
                            </div>
                          )}
                          <button
                            type="button"
                            className="pd-expand"
                            aria-label={labels.threadDetails + " · " + thread.title}
                            aria-expanded={isExpanded}
                            onClick={() => {
                              if (historical) {
                                setExpanded(isExpanded ? null : thread.threadId);
                                onExpandThread?.(null);
                              } else expand(thread.threadId);
                            }}
                          >
                            <i className="pd-chevron" aria-hidden />
                          </button>
                        </div>
                        {isExpanded && (
                          <div className="pd-thread-details">
                            {!detailPending && (
                              <>
                                <Hours hours={thread.hours} labels={labels} formatter={hours} />
                                <Usage usage={thread.usage} labels={labels} locale={locale} />
                              </>
                            )}
                            {!historical &&
                              !thread.archivedAt &&
                              renderThreadPreview?.(thread.threadId)}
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
