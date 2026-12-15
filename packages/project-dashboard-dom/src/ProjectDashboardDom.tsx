import type { ProjectDashboard, ProjectScript, T3ProjectFileLink } from "@t3tools/contracts";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  laneWord,
  stateWord,
  type ProjectDashboardLabels,
} from "@t3tools/shared/projectDashboardCopy";
import { projectThreadLane, type ProjectThreadMark } from "@t3tools/shared/projectThreadLane";
import { formatRelativeActivity } from "@t3tools/shared/projectVisit";
import {
  Fragment,
  memo,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { AutomationsBlock } from "./AutomationsBlock.tsx";
import {
  ProjectWorkSwitch,
  type ProjectTaskLabels,
  type ProjectWorkView,
} from "./ProjectTasksDom.tsx";
import { RunbookLinks, RunbookScripts } from "./RunbookBlock.tsx";
import {
  compactNumber,
  messageDays,
  projectOverview,
  usd,
  type OverviewGroup,
  type OverviewThread,
} from "./overview.ts";

export type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
export { AutomationsBlock };
export * from "./ProjectTasksDom.tsx";

/** The clock for relative labels: epoch ms floored to the minute, shared with the rest of the app. */
export function useCoarseNow() {
  const minute = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  return Date.parse(`${minute}:00Z`);
}

export type ProjectDashboardTarget =
  | { kind: "project"; environmentId: string; projectId: string }
  | { kind: "thread"; threadId: string };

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
  readonly waitingCount?: number | undefined;
  /** Counted labels the client resolved, so each language can pluralize them. */
  readonly activeLabel?: string | undefined;
  readonly waitingLabel?: string | undefined;
  readonly archivedAt?: string | null | undefined;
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
  const now = useCoarseNow();
  const showGroups = groups.length > 1;
  const needle = query.trim().toLocaleLowerCase(locale);
  const visible = groups
    .map((group) => ({
      ...group,
      projects: group.projects
        .filter((project) =>
          [project.title, project.workspaceRoot, group.label].some((value) =>
            value.toLocaleLowerCase(locale).includes(needle),
          ),
        )
        .sort(
          (a, b) =>
            (sort === "recent"
              ? (lastActivity(b) ?? "").localeCompare(lastActivity(a) ?? "")
              : 0) ||
            (sort === "newest" ? (b.createdAt ?? "").localeCompare(a.createdAt ?? "") : 0) ||
            a.title.localeCompare(b.title, locale),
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
          {showGroups && (
            <h2 className="pd-group-heading">
              <span dir="auto">{group.label}</span>
              <small>{group.projects.length.toLocaleString(locale)}</small>
            </h2>
          )}
          <ProjectDirectoryBoard
            rows={group.projects.map((project) => ({
              project,
              environmentId: group.environmentId,
            }))}
            labels={labels}
            renderLink={renderLink}
            renderIcon={renderIcon}
            locale={locale}
            now={now}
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
  now,
}: Pick<ProjectDirectoryDomProps<Project>, "labels" | "renderLink"> & {
  readonly rows: ReadonlyArray<{
    readonly project: Project;
    readonly environmentId: string;
    readonly description?: string;
  }>;
  readonly renderIcon?: ProjectDirectoryDomProps<Project>["renderIcon"];
  readonly locale?: string | undefined;
  /** The page's one clock, from {@link useCoarseNow}. */
  readonly now: number;
}) {
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
    [locale],
  );
  return (
    <ul className="pd-board">
      {rows.map(({ project, environmentId, description }) => {
        const activityAt = lastActivity(project);
        const threadCount = project.threadCount ?? 0;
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
                <span className="pd-tile-copy">
                  <span className="pd-tile-line">
                    <strong className="pd-tile-title" dir="auto">
                      {project.title}
                    </strong>
                    {activityAt && (
                      <time className="pd-tile-activity" dateTime={activityAt}>
                        {formatRelativeActivity(activityAt, now, relative) ?? activityAt}
                      </time>
                    )}
                  </span>
                  <span className="pd-tile-stats">
                    {Boolean(project.activeCount) && project.activeLabel && (
                      <small className="pd-running">{project.activeLabel}</small>
                    )}
                    {Boolean(project.waitingCount) && project.waitingLabel && (
                      <small className="pd-waiting">{project.waitingLabel}</small>
                    )}
                    {threadCount > 0 && (
                      <span>
                        <small>{labels.threads}</small> <b>{threadCount.toLocaleString(locale)}</b>
                      </span>
                    )}
                    {description && (
                      <small className="pd-destination" dir="auto">
                        {description}
                      </small>
                    )}
                    {project.archivedAt && <small>{labels.archived}</small>}
                  </span>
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

function SettingsGlyph({ size }: { readonly size: number }) {
  return (
    <svg
      width={size}
      height={size}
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
  );
}

function MessagesPerDay({
  days,
  locale,
  labels,
}: {
  readonly days: NonNullable<ProjectDashboard["days"]>;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
}) {
  // oxlint-disable-next-line effecttsgo/global-date -- The chart is the viewer's local days, not a UTC instant.
  const week = messageDays(days, new Date(useCoarseNow()));
  const most = Math.max(1, ...week.map((entry) => entry.messages));
  // A date without a zone offset parses as local time, so the day number matches the key.
  // oxlint-disable-next-line effecttsgo/global-date -- A date-only key parses as local midnight so the day number matches.
  const dates = week.map((entry) => new Date(`${entry.day}T00:00:00`));
  const range = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).formatRange(
    dates[0]!,
    dates.at(-1)!,
  );
  const values = week.map((entry) => entry.messages.toLocaleString(locale)).join(", ");
  return (
    <div className="pd-messages">
      <small>
        {labels.messages}, {range}
      </small>
      <div
        className="pd-days"
        role="img"
        aria-label={`${labels.messagesPerDay}, ${range}: ${values}`}
      >
        {week.map((entry, index) => (
          <span key={entry.day}>
            <b>{entry.messages.toLocaleString(locale)}</b>
            <span>
              <i style={{ height: `${Math.round((entry.messages / most) * 100)}%` }} />
            </span>
            <small>{dates[index]!.getDate().toLocaleString(locale)}</small>
          </span>
        ))}
      </div>
    </div>
  );
}

type ThreadLink = DomLink<Extract<ProjectDashboardTarget, { kind: "thread" }>>;

const GroupThreads = memo(function GroupThreads({
  id,
  threads,
  marks,
  locale,
  labels,
  showUsage,
  renderLink,
}: {
  readonly id: string;
  readonly threads: readonly OverviewThread[];
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly showUsage: boolean;
  readonly renderLink: ThreadLink;
}) {
  const now = useCoarseNow();
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }),
    [locale],
  );
  return (
    <ul className="pd-group-threads" id={id}>
      {threads.map((thread) => {
        const mark = marks?.[thread.threadId];
        const done = projectThreadLane(thread, mark) === "done";
        const state = stateWord(mark, labels);
        const when = formatRelativeActivity(thread.updatedAt, now, relative);
        const { totalTokens, estimatedCostUsd } = thread.usage;
        const parts: ReadonlyArray<readonly [string, ReactNode]> = [
          ["state", !done && state],
          ["tokens", showUsage && totalTokens > 0 && <b>{compactNumber(totalTokens, locale)}</b>],
          [
            "cost",
            showUsage && estimatedCostUsd !== null && <b>{usd(estimatedCostUsd, locale)}</b>,
          ],
        ];
        const meta = parts.filter(([, part]) => part);
        const content = (
          <>
            <span className="pd-row-line">
              <span className="pd-row-title" dir="auto">
                {thread.title}
              </span>{" "}
              {done ? (
                <span className="pd-row-done">
                  <svg viewBox="0 0 16 16" aria-hidden>
                    <circle cx="8" cy="8" r="6.5" />
                    <path d="m5.3 8.2 1.8 1.8 3.6-3.8" />
                  </svg>
                  {state ?? (thread.archivedAt ? labels.archived : laneWord("done", labels))}
                </span>
              ) : (
                when && (
                  <time className="pd-row-when" dateTime={thread.updatedAt}>
                    {when}
                  </time>
                )
              )}
            </span>{" "}
            {meta.length > 0 && (
              <span className="pd-group-cap pd-row-meta">
                {meta.map(([key, part], index) => (
                  <Fragment key={key}>
                    {index > 0 && " · "}
                    {part}
                  </Fragment>
                ))}
              </span>
            )}
          </>
        );
        return (
          <li key={thread.threadId}>
            {thread.source === "bb" ? (
              <div className="pd-thread-row">{content}</div>
            ) : (
              renderLink({ kind: "thread", threadId: thread.threadId }, content, "pd-thread-row")
            )}
          </li>
        );
      })}
    </ul>
  );
});

function TopicGroup({
  group,
  open,
  onToggle,
  marks,
  locale,
  labels,
  showUsage,
  renderLink,
}: {
  readonly group: OverviewGroup;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly showUsage: boolean;
  readonly renderLink: ThreadLink;
}) {
  const listId = useId();
  const count = (value: number, word: string) => (
    <>
      <b>{value.toLocaleString(locale)}</b> {word}
    </>
  );
  const caption: ReadonlyArray<readonly [string, ReactNode]> = [
    ["open", group.open > 0 && count(group.open, labels.openWord)],
    ["settled", group.done > 0 && count(group.done, labels.settledWord)],
    ["unloaded", group.partial && labels.moreNotLoaded],
    ["tokens", showUsage && group.tokens > 0 && <b>{compactNumber(group.tokens, locale)}</b>],
    [
      "cost",
      showUsage && group.estimatedUsd !== null && (
        <>
          <b>{usd(group.estimatedUsd, locale)}</b> {labels.estimatedWord}
        </>
      ),
    ],
  ];
  return (
    <section className="pd-group">
      <button
        type="button"
        className="pd-group-row"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={onToggle}
      >
        <span className="pd-group-mark" data-tone={group.tone} aria-hidden />
        <span className="pd-group-body">
          <span className="pd-group-line">
            <strong className="pd-group-name" dir="auto">
              {group.topic ?? labels.other}
            </strong>{" "}
            <span className="pd-group-count">{group.total.toLocaleString(locale)}</span>
          </span>{" "}
          <span className="pd-progress" aria-hidden>
            {group.done > 0 && <i data-kind="done" style={{ flexGrow: group.done }} />}
            {group.open > 0 && <i data-kind="open" style={{ flexGrow: group.open }} />}
            {group.partial && <i data-kind="unloaded" />}
          </span>
          <span className="pd-group-cap">
            {caption
              .filter(([, part]) => part)
              .map(([key, part], index) => (
                <Fragment key={key}>
                  {index > 0 && " · "}
                  {part}
                </Fragment>
              ))}
          </span>
        </span>
      </button>
      {open && (
        <GroupThreads
          id={listId}
          threads={group.rows}
          marks={marks}
          locale={locale}
          labels={labels}
          showUsage={showUsage}
          renderLink={renderLink}
        />
      )}
    </section>
  );
}

export type ProjectDashboardDomProps = ProjectDashboardDomBaseProps &
  (
    | {
        /**
         * The host names the project and carries its actions itself (the app bar), so the page
         * opens with one quiet line (machine, connection status, project settings) and then the
         * activity chart.
         */
        readonly quiet: true;
        readonly title?: string;
        readonly refreshDisabled?: boolean;
        readonly onRefresh?: () => void;
        readonly onToggleUsage?: () => void;
      }
    | {
        readonly quiet?: false;
        readonly title: string;
        readonly refreshDisabled: boolean;
        readonly onRefresh: () => void;
        readonly onToggleUsage: () => void;
      }
  );

interface ProjectDashboardDomBaseProps {
  readonly environmentLabel: string;
  readonly data: ProjectDashboard | null;
  readonly marks?: Readonly<Record<string, ProjectThreadMark>>;
  /** The full read has not arrived, so older settled threads may be missing. */
  readonly detailPending?: boolean;
  readonly status: string | null;
  readonly error: string | null;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly onOpenSettings?: () => void;
  readonly renderLink: ThreadLink;
  readonly icon?: ReactNode;
  readonly onOpenAutomationHome?: (() => void) | undefined;
  readonly showUsage: boolean;
  /** The host lists the topics and their threads itself, under this page. */
  readonly hideThreads?: boolean;
  /** The Topics and Tasks switch; while Tasks is chosen, `tasks` shows in the topics' place. */
  readonly work?: {
    readonly view: ProjectWorkView;
    readonly onView: (view: ProjectWorkView) => void;
    readonly labels: ProjectTaskLabels;
    readonly tasks: ReactNode;
  };
  readonly links?: readonly T3ProjectFileLink[] | undefined;
  readonly scripts?: readonly ProjectScript[] | undefined;
  readonly projectFileInvalid?: boolean | undefined;
  /** Opens a link on the viewer's device; without it the links stay hidden. */
  readonly onOpenLink?: ((url: string) => void) | undefined;
}

const NO_LINKS: readonly T3ProjectFileLink[] = [];
const NO_SCRIPTS: readonly ProjectScript[] = [];

export function ProjectDashboardDom({
  title = "",
  environmentLabel,
  data,
  marks,
  detailPending = false,
  status,
  error,
  locale,
  labels,
  refreshDisabled = false,
  onRefresh,
  onOpenSettings,
  renderLink,
  icon,
  onOpenAutomationHome,
  showUsage,
  onToggleUsage,
  hideThreads = false,
  work,
  links = NO_LINKS,
  scripts = NO_SCRIPTS,
  projectFileInvalid = false,
  onOpenLink,
  quiet = false,
}: ProjectDashboardDomProps) {
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const threads = data?.threads;
  const overview = useMemo(
    () => threads && projectOverview({ threads, marks, locale, partial: detailPending }),
    [threads, marks, locale, detailPending],
  );
  const toggle = (key: string) =>
    setOpenGroups((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const totals = showUsage && overview && overview.tokens > 0 && (
    <p className="pd-totals">
      <b>{compactNumber(overview.tokens, locale)}</b> {labels.tokensWord}
      {overview.estimatedUsd !== null && (
        <>
          {" · "}
          <b>{usd(overview.estimatedUsd, locale)}</b> {labels.estimatedWord}
          {overview.unpriced && ` (${labels.partialWord})`}
        </>
      )}
      {detailPending && ` · ${labels.loadedOnly}`}
    </p>
  );
  const linkRow = (
    <RunbookLinks
      links={links}
      labels={labels}
      projectFileInvalid={projectFileInvalid}
      onOpenLink={onOpenLink}
    />
  );
  return (
    <div className="t3-projects pd-dashboard">
      {quiet ? (
        <div className="pd-quiet">
          <div className="pd-quiet-line">
            <small dir="auto">{environmentLabel}</small>
            {status && (
              <span role="status" className="pd-chip">
                {status}
              </span>
            )}
            {onOpenSettings && (
              <button type="button" className="pd-quiet-action" onClick={onOpenSettings}>
                <SettingsGlyph size={14} />
                {labels.projectSettings}
              </button>
            )}
          </div>
          {totals}
          {linkRow}
        </div>
      ) : (
        <div className="pd-heading">
          <span className="pd-heading-icon">{icon ?? <ProjectInitial title={title} />}</span>
          <div className="pd-title">
            <small dir="auto">{environmentLabel}</small>
            <h1 dir="auto">{title}</h1>
            {totals}
          </div>
          <div className="pd-heading-actions">
            <button
              className="pd-refresh"
              type="button"
              aria-label={labels.showUsage}
              aria-pressed={showUsage}
              onClick={onToggleUsage}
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
                <ellipse cx="12" cy="6" rx="7" ry="3" />
                <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
              </svg>
            </button>
            {onOpenSettings && (
              <button
                className="pd-refresh"
                type="button"
                aria-label={labels.projectSettings}
                onClick={onOpenSettings}
              >
                <SettingsGlyph size={16} />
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
      )}
      {error && (
        <p role="alert" className="pd-error">
          {error}
        </p>
      )}
      {status && !quiet && (
        <p role="status" className="pd-muted">
          {status}
        </p>
      )}
      {quiet ? null : linkRow}
      <RunbookScripts
        scripts={work?.view === "tasks" ? NO_SCRIPTS : scripts}
        labels={labels}
        locale={locale}
      />
      {data && overview && (
        <>
          <div className={quiet ? "pd-band pd-band-solo" : "pd-band"}>
            {quiet ? null : (
              <div className="pd-health">
                <small>{labels.health}</small>
                <svg width="52" height="52" viewBox="0 0 52 52" aria-hidden>
                  <circle
                    cx="26"
                    cy="26"
                    r="20"
                    fill="none"
                    strokeWidth="5"
                    strokeDasharray="3 4"
                  />
                </svg>
                <span>{labels.notChecked}</span>
              </div>
            )}
            {data.days && <MessagesPerDay days={data.days} locale={locale} labels={labels} />}
          </div>
          {work && <ProjectWorkSwitch view={work.view} onView={work.onView} labels={work.labels} />}
          {work?.view === "tasks" ? (
            work.tasks
          ) : hideThreads ? null : data.threads.length === 0 ? (
            <p className="pd-empty">{labels.noThreads}</p>
          ) : (
            <>
              <p className="pd-legend">
                <span>
                  <i data-kind="done" aria-hidden />
                  {labels.settled}
                </span>{" "}
                <span>
                  <i data-kind="open" aria-hidden />
                  {labels.openLane}
                </span>{" "}
                {detailPending && (
                  <span>
                    <i data-kind="unloaded" aria-hidden />
                    {labels.notLoaded}
                  </span>
                )}
              </p>
              <div>
                {overview.groups.map((group) => (
                  <TopicGroup
                    key={group.key}
                    group={group}
                    open={openGroups.has(group.key)}
                    onToggle={() => toggle(group.key)}
                    marks={marks}
                    locale={locale}
                    labels={labels}
                    showUsage={showUsage}
                    renderLink={renderLink}
                  />
                ))}
              </div>
            </>
          )}
          {data.androidRelease && (
            <AutomationsBlock
              release={data.androidRelease}
              labels={labels}
              locale={locale}
              {...(onOpenAutomationHome ? { onOpenHome: onOpenAutomationHome } : {})}
            />
          )}
        </>
      )}
    </div>
  );
}
