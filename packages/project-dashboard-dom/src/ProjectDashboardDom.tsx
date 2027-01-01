import type { ProjectScript } from "@t3tools/contracts/project";
import type { ProjectDashboard } from "@t3tools/contracts/projectDashboard";
import type { T3ProjectFileLink } from "@t3tools/contracts/t3ProjectFile";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  DEFAULT_PROJECT_DIRECTORY_DENSITY,
  evaluatePinchZoomStep,
  evaluateWheelZoomStep,
  PROJECT_DIRECTORY_DENSITIES,
  type ProjectDirectoryDensity,
} from "@t3tools/client-runtime/semantic-zoom";
import {
  searchAndSortProjects,
  splitProjectsByRecency,
  type ProjectDirectorySort,
} from "@t3tools/client-runtime/state/project-recency";
import {
  laneWord,
  noteWord,
  stateWord,
  fillLabel,
  type ProjectDashboardLabels,
} from "@t3tools/shared/projectDashboardCopy";
import { projectThreadLane, type ProjectThreadMark } from "@t3tools/shared/projectThreadLane";
import { formatRelativeActivity } from "@t3tools/shared/projectVisit";
import {
  Fragment,
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { ActivityHistory, formatActivityTime } from "./ActivityHistory.tsx";
import { AutomationsBlock } from "./AutomationsBlock.tsx";
import { turnsCost } from "@t3tools/shared/usageFormat";
import {
  ProjectWorkSwitch,
  type ProjectTaskLabels,
  type ProjectWorkView,
} from "./ProjectTasksDom.tsx";
import { RunbookLinks, RunbookScripts } from "./RunbookBlock.tsx";
import {
  compactNumber,
  costLabel,
  projectOverview,
  projectPulse,
  type OverviewGroup,
  type OverviewThread,
  type ProjectPulseFilter,
  type ProjectPulsePullRequest,
  type ProjectPulseRepo,
  type ProjectPulseScheduledTask,
  type ProjectPulseStandingThread,
  type ProjectPulseThread,
  type ProjectPulseTasksSummary,
  type ProjectSinceVisitSummary,
  type ProjectStandingCheckout,
} from "./overview.ts";

export type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
export { AutomationsBlock };
export { projectPulse } from "./overview.ts";
export type {
  ProjectPulseFilter,
  ProjectPulsePullRequest,
  ProjectPulseRepo,
  ProjectPulseScheduledTask,
  ProjectPulseStandingThread,
  ProjectPulseTasksSummary,
  ProjectSinceVisitSummary,
  ProjectStandingCheckout,
} from "./overview.ts";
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
  readonly standingCount?: number | undefined;
  /** Counted labels the client resolved, so each language can pluralize them. */
  readonly activeLabel?: string | undefined;
  readonly waitingLabel?: string | undefined;
  readonly standingLabel?: string | undefined;
  readonly archivedAt?: string | null | undefined;
  /** What a selection toggles; a logical project spans machines, so no single checkout names it. */
  readonly selectionKey?: string | undefined;
  /** Search by host without adding machine labels to every row. */
  readonly machines?: readonly string[] | undefined;
  readonly checkoutPaths?: readonly string[] | undefined;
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

export type { ProjectDirectorySort } from "@t3tools/client-runtime/state/project-recency";
export type { ProjectDirectoryDensity } from "@t3tools/client-runtime/semantic-zoom";

export interface ProjectDirectoryDomProps<Project extends DirectoryProject = DirectoryProject> {
  readonly query?: string;
  readonly sort?: ProjectDirectorySort;
  readonly density?: ProjectDirectoryDensity | undefined;
  /** True when a narrow split pane forces an icon-only rail rather than an interactive icon grid. */
  readonly rail?: boolean | undefined;
  readonly onDensityChange?: ((density: ProjectDirectoryDensity) => void) | undefined;
  /** One row per logical project; `environmentId` and `id` name the checkout a click opens. */
  readonly projects: ReadonlyArray<Project & { readonly environmentId: string }>;
  readonly labels: ProjectDashboardLabels;
  readonly renderLink: DomLink<Extract<ProjectDashboardTarget, { kind: "project" }>>;
  readonly emptyMessage?: string | undefined;
  readonly locale?: string | undefined;
  readonly renderIcon?: (environmentId: string, project: Project) => ReactNode;
  /** Projects to mark selected, as `projectSelectionKey`s. Omit both props for a plain list. */
  readonly selected?: ReadonlySet<string> | undefined;
  readonly onToggleSelect?:
    | ((target: { environmentId: string; projectId: string; selectionKey: string }) => void)
    | undefined;
  readonly selectLabel?: string | undefined;
}

const PINCH_CLICK_SUPPRESS_MS = 350;
const WHEEL_RESET_MS = 220;

function touchDistance(touches: TouchList): number {
  const first = touches[0];
  const second = touches[1];
  if (!first || !second) return 0;
  return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
}

export const projectSelectionKey = (environmentId: string, projectId: string) =>
  JSON.stringify([environmentId, projectId]);

const selectionKeyOf = (environmentId: string, project: DirectoryProject) =>
  project.selectionKey ?? projectSelectionKey(environmentId, project.id);

export function ProjectDirectoryDom<Project extends DirectoryProject>({
  projects,
  query = "",
  sort = "recent",
  density,
  rail = false,
  onDensityChange,
  labels,
  renderLink,
  emptyMessage,
  renderIcon,
  locale,
  selected,
  onToggleSelect,
  selectLabel,
}: ProjectDirectoryDomProps<Project>) {
  const now = useCoarseNow();
  const [earlierOpen, setEarlierOpen] = useState(false);
  const directoryRef = useRef<HTMLDivElement>(null);
  const currentDensity = density ?? DEFAULT_PROJECT_DIRECTORY_DENSITY;
  const readDensity = useEffectEvent(() => currentDensity);
  const emitDensityChange = useEffectEvent((next: ProjectDirectoryDensity) => {
    onDensityChange?.(next);
  });
  const zoomInteractive = Boolean(onDensityChange) && !rail;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes non-passive pinch and ctrl/cmd-wheel DOM gestures so two-finger zoom steps card density without triggering browser optical zoom
  useEffect(() => {
    const element = directoryRef.current;
    if (!element || !zoomInteractive) return;
    let startDistance = 0;
    let anchorScale = 1;
    let gestureLevel: ProjectDirectoryDensity | null = null;
    let suppressClickUntil = -1;
    let wheelDelta = 0;
    let lastWheelAt = -Infinity;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        startDistance = touchDistance(event.touches);
        anchorScale = 1;
        gestureLevel = readDensity();
      } else {
        startDistance = 0;
        gestureLevel = null;
      }
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      event.preventDefault();
      const distance = touchDistance(event.touches);
      if (startDistance <= 0) {
        startDistance = distance;
        anchorScale = 1;
        gestureLevel = readDensity();
        return;
      }
      const result = evaluatePinchZoomStep(
        PROJECT_DIRECTORY_DENSITIES,
        gestureLevel ?? readDensity(),
        distance / startDistance,
        anchorScale,
      );
      anchorScale = result.anchorScale;
      if (result.stepped) {
        gestureLevel = result.level;
        suppressClickUntil = event.timeStamp + PINCH_CLICK_SUPPRESS_MS;
        emitDensityChange(result.level);
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (startDistance > 0 && event.touches.length < 2) {
        suppressClickUntil = Math.max(
          suppressClickUntil,
          event.timeStamp + PINCH_CLICK_SUPPRESS_MS,
        );
        startDistance = 0;
        anchorScale = 1;
        gestureLevel = null;
      }
    };
    const onClickCapture = (event: MouseEvent) => {
      if (event.timeStamp < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (event.timeStamp - lastWheelAt > WHEEL_RESET_MS) {
        wheelDelta = 0;
      }
      lastWheelAt = event.timeStamp;
      const result = evaluateWheelZoomStep(
        PROJECT_DIRECTORY_DENSITIES,
        readDensity(),
        wheelDelta,
        event.deltaY,
      );
      wheelDelta = result.accumulatedDelta;
      if (result.stepped) emitDensityChange(result.level);
    };

    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    element.addEventListener("touchend", onTouchEnd, { passive: true });
    element.addEventListener("touchcancel", onTouchEnd, { passive: true });
    element.addEventListener("click", onClickCapture, { capture: true });
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("touchend", onTouchEnd);
      element.removeEventListener("touchcancel", onTouchEnd);
      element.removeEventListener("click", onClickCapture, { capture: true });
      element.removeEventListener("wheel", onWheel);
    };
  }, [zoomInteractive]);

  const needle = query.trim().toLocaleLowerCase(locale);
  const rows = searchAndSortProjects(projects, {
    query,
    locale,
    sort,
    searchTerms: (project) => [
      ...(project.checkoutPaths ?? [project.workspaceRoot]),
      ...(project.machines ?? []),
    ],
  }).map((project) => ({ project, environmentId: project.environmentId }));
  const { recent, earlier } = splitProjectsByRecency(
    rows,
    ({ project }) => lastActivity(project),
    now,
  );
  const board = (list: typeof rows) => (
    <ProjectDirectoryBoard
      rows={list}
      labels={labels}
      density={density}
      renderLink={renderLink}
      renderIcon={renderIcon}
      locale={locale}
      now={now}
      selected={selected}
      onToggleSelect={onToggleSelect}
      selectLabel={selectLabel}
    />
  );
  return (
    <div
      ref={directoryRef}
      className="t3-projects pd-directory"
      data-density={density}
      data-rail={rail ? "true" : undefined}
    >
      {!rows.length && projects.length > 0 && (
        <p role="status" className="pd-muted">
          {labels.noProjectsMatch}
        </p>
      )}
      {emptyMessage && (
        <p role="status" className="pd-muted">
          {emptyMessage}
        </p>
      )}
      {recent.length > 0 && (
        <section>
          <h2 className="pd-group-heading">
            <span>{labels.recentProjects}</span>
            <small>{recent.length.toLocaleString(locale)}</small>
          </h2>
          {board(recent)}
        </section>
      )}
      {earlier.length > 0 && (
        <details
          className="pd-earlier"
          open={earlierOpen || needle !== ""}
          onToggle={(event) => {
            // A search opens the section for its results only; it closes again with the search.
            if (needle === "") setEarlierOpen(event.currentTarget.open);
          }}
        >
          <summary className="pd-group-heading">
            <span>{labels.earlierProjects}</span>
            <small>{earlier.length.toLocaleString(locale)}</small>
          </summary>
          {board(earlier)}
        </details>
      )}
    </div>
  );
}

export function ProjectDirectoryBoard<Project extends DirectoryProject>({
  rows,
  labels,
  density,
  renderLink,
  renderIcon,
  locale,
  now,
  selected,
  onToggleSelect,
  selectLabel,
}: Pick<
  ProjectDirectoryDomProps<Project>,
  "labels" | "density" | "renderLink" | "selected" | "onToggleSelect" | "selectLabel"
> & {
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
            key={selectionKeyOf(environmentId, project)}
            data-selected={selected?.has(selectionKeyOf(environmentId, project)) || undefined}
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
                  {project.waitingCount ? (
                    <span className="pd-tile-badge" data-tone="warn" aria-hidden />
                  ) : project.activeCount ? (
                    <span className="pd-tile-badge" data-tone="live" aria-hidden />
                  ) : null}
                </span>
                <span className="pd-tile-copy">
                  <span className="pd-tile-line">
                    <strong className="pd-tile-title" dir="auto">
                      {project.title}
                    </strong>
                    {threadCount > 0 && (
                      <span className="pd-tile-compact-count" aria-hidden>
                        {threadCount.toLocaleString(locale)}
                      </span>
                    )}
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
                    {Boolean(project.standingCount) && project.standingLabel && (
                      <small>{project.standingLabel}</small>
                    )}
                    {description && (
                      <small className="pd-destination" dir="auto">
                        {description}
                      </small>
                    )}
                    {project.archivedAt && <small>{labels.archived}</small>}
                  </span>
                  {density === "expanded" &&
                    (Boolean(project.machines?.length) ||
                      (!description && Boolean(project.workspaceRoot))) && (
                      <span className="pd-tile-extra">
                        {project.machines?.map((machine) => (
                          <small key={machine} className="pd-tile-machine">
                            {machine}
                          </small>
                        ))}
                        {!description && project.workspaceRoot && (
                          <small className="pd-tile-path" dir="ltr">
                            {project.workspaceRoot}
                          </small>
                        )}
                      </span>
                    )}
                </span>
              </>,
              "pd-project-link",
            )}
            {onToggleSelect && (
              <button
                type="button"
                className="pd-select"
                aria-pressed={selected?.has(selectionKeyOf(environmentId, project)) ?? false}
                aria-label={`${selectLabel ?? ""} ${project.title}`.trim()}
                onClick={() =>
                  onToggleSelect({
                    environmentId,
                    projectId: project.id,
                    selectionKey: selectionKeyOf(environmentId, project),
                  })
                }
              />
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
        const { totalTokens } = thread.usage;
        const cost = turnsCost(thread.usage);
        const parts: ReadonlyArray<readonly [string, ReactNode]> = [
          ["state", !done && state],
          ["tokens", showUsage && totalTokens > 0 && <b>{compactNumber(totalTokens, locale)}</b>],
          ["cost", showUsage && cost && <b>{costLabel(cost, locale, labels.partialWord)}</b>],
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
            {renderLink({ kind: "thread", threadId: thread.threadId }, content, "pd-thread-row")}
          </li>
        );
      })}
    </ul>
  );
});

/** No topic key starts with a space. */
const OPERATIONS_KEY = " operations";

function markTone(mark: ProjectThreadMark) {
  const lane = projectThreadLane({ archivedAt: null }, mark);
  return lane === "needsYou" ? "warn" : lane === "working" ? "live" : "idle";
}

/** The Operations topic, whose threads the thread lists leave out. */
function OperationsTopic({
  threads,
  elsewhere,
  onOpenCheckout,
  open,
  onToggle,
  labels,
  now,
  relative,
  renderLink,
}: {
  readonly threads: readonly ProjectPulseStandingThread[];
  readonly elsewhere: readonly ProjectStandingCheckout[];
  readonly onOpenCheckout: ((checkout: ProjectStandingCheckout) => void) | undefined;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly labels: ProjectDashboardLabels;
  readonly now: number;
  readonly relative: Intl.RelativeTimeFormat;
  readonly renderLink: ThreadLink;
}) {
  const listId = useId();
  const tones = threads.map((thread) => markTone(thread.mark));
  const needsYou = tones.filter((tone) => tone === "warn").length;
  const working = tones.filter((tone) => tone === "live").length;
  const caption = (
    [
      ["needsYou", needsYou, labels.needsYou],
      ["working", working, labels.working],
      ["open", threads.length - needsYou - working, labels.openWord],
    ] as const
  ).filter(([, count]) => count > 0);
  return (
    <section className="pd-group">
      <button
        type="button"
        className="pd-group-row"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={onToggle}
      >
        <span className="pd-group-mark" aria-hidden />
        <span className="pd-group-body">
          <span className="pd-group-line">
            <strong className="pd-group-name">{labels.standingThreads}</strong>{" "}
            {threads.length > 0 && <span className="pd-group-count">{threads.length}</span>}
          </span>{" "}
          {threads.length > 0 && (
            <span className="pd-progress" aria-hidden>
              {working > 0 && <i data-kind="working" style={{ flexGrow: working }} />}
              {threads.length > working && (
                <i data-kind="open" style={{ flexGrow: threads.length - working }} />
              )}
            </span>
          )}
          <span className="pd-group-cap">
            {caption.map(([key, count, word], index) => (
              <Fragment key={key}>
                {index > 0 && " · "}
                <b>{count}</b> {word}
              </Fragment>
            ))}
          </span>
        </span>
      </button>
      {open && (
        <ul id={listId} className="pd-group-threads">
          {threads.map((thread) => {
            const state = stateWord(thread.mark, labels) ?? noteWord(thread.mark.note, labels);
            const next =
              thread.nextRunAt && formatRelativeActivity(thread.nextRunAt, now, relative);
            const meta = [
              thread.paused && labels.paused,
              thread.schedule ?? labels.noSchedule,
              !thread.paused && next && fillLabel(labels.standingNextRun, "{time}", next),
            ].filter(Boolean);
            return (
              <li key={thread.id}>
                {renderLink(
                  { kind: "thread", threadId: thread.id },
                  <>
                    <span className="pd-row-line">
                      <span className="pd-row-title" dir="auto">
                        <i className="pd-dot" data-tone={markTone(thread.mark)} aria-hidden />{" "}
                        {thread.title}
                      </span>{" "}
                      {state && <span className="pd-row-when">{state}</span>}
                    </span>{" "}
                    <span className="pd-group-cap">{meta.join(" · ")}</span>
                  </>,
                  "pd-thread-row",
                )}
              </li>
            );
          })}
          {elsewhere.map((checkout) => (
            <li key={`${checkout.environmentId}:${checkout.projectId}`}>
              <button
                type="button"
                className="pd-thread-row"
                onClick={() => onOpenCheckout?.(checkout)}
              >
                <span dir="auto">{checkout.label}</span>
                {checkout.path && (
                  <span className="pd-group-cap" dir="ltr">
                    {checkout.path}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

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
  const now = useCoarseNow();
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }),
    [locale],
  );
  const latest = group.latestUpdatedAt
    ? formatRelativeActivity(group.latestUpdatedAt, now, relative)
    : null;
  const count = (value: number, word: string) => (
    <>
      <b>{value.toLocaleString(locale)}</b> {word}
    </>
  );
  const caption: ReadonlyArray<readonly [string, ReactNode]> = [
    [
      "needsYou",
      group.needsYou > 0 && (
        <span className="pd-accent" data-lane="needsYou">
          {count(group.needsYou, labels.needsYou)}
        </span>
      ),
    ],
    [
      "working",
      group.working > 0 && (
        <span className="pd-accent" data-lane="working">
          {count(group.working, labels.working)}
        </span>
      ),
    ],
    ["open", group.openOnly > 0 && count(group.openOnly, labels.openWord)],
    ["settled", group.done > 0 && count(group.done, labels.settledWord)],
    ["unloaded", group.partial && labels.moreNotLoaded],
    ["tokens", showUsage && group.tokens > 0 && <b>{compactNumber(group.tokens, locale)}</b>],
    [
      "cost",
      showUsage && group.costUsd !== null && (
        <b>
          {costLabel(
            {
              costUsd: group.costUsd,
              estimated: group.costEstimated,
              partial: group.costPartial,
            },
            locale,
            labels.partialWord,
          )}
        </b>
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
            <span className="pd-group-count">
              {latest && group.latestUpdatedAt && (
                <time dateTime={group.latestUpdatedAt}>{latest} · </time>
              )}
              {group.total.toLocaleString(locale)}
            </span>
          </span>{" "}
          <span className="pd-progress" aria-hidden>
            {group.done > 0 && <i data-kind="done" style={{ flexGrow: group.done }} />}
            {group.working > 0 && <i data-kind="working" style={{ flexGrow: group.working }} />}
            {group.needsYou + group.openOnly > 0 && (
              <i data-kind="open" style={{ flexGrow: group.needsYou + group.openOnly }} />
            )}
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

type ChecksTone = "pass" | "fail" | "pending";

function checksTone(state: string | null | undefined): ChecksTone | null {
  switch (state?.toLowerCase()) {
    case "success":
    case "passing":
    case "pass":
      return "pass";
    case "failure":
    case "failing":
    case "fail":
    case "error":
      return "fail";
    case "pending":
    case "expected":
    case "queued":
    case "in_progress":
    case "running":
      return "pending";
    default:
      return null;
  }
}

function checksWord(tone: ChecksTone, labels: ProjectDashboardLabels) {
  return tone === "pass"
    ? labels.checksPassing
    : tone === "fail"
      ? labels.checksFailing
      : labels.checksPending;
}

/** The worst state wins: a failing check outranks a running one, which outranks a pass. */
function overallChecks(prs: readonly ProjectPulsePullRequest[]): ChecksTone | null {
  const tones = prs.map((pr) => checksTone(pr.checksState));
  return tones.includes("fail")
    ? "fail"
    : tones.includes("pending")
      ? "pending"
      : tones.includes("pass")
        ? "pass"
        : null;
}

function threadBadge(mark: ProjectThreadMark | undefined, labels: ProjectDashboardLabels) {
  if (mark?.state === "approval") return labels.approval;
  if (mark?.state === "input") return labels.input;
  if (mark?.note === "plan") return labels.planReady;
  if (mark?.note === "guest") return labels.guestWaiting;
  return null;
}

function LiveThreadRow({
  thread,
  badge,
  lane,
  renderLink,
  relative,
  now,
}: {
  readonly thread: ProjectPulseThread;
  readonly badge: string | null;
  readonly lane: "needsYou" | "working";
  readonly renderLink: ThreadLink;
  readonly relative: Intl.RelativeTimeFormat;
  readonly now: number;
}) {
  const when = formatRelativeActivity(thread.updatedAt, now, relative);
  return (
    <li>
      {renderLink(
        { kind: "thread", threadId: thread.threadId },
        <>
          <i className="pd-dot" data-tone={lane === "needsYou" ? "warn" : "live"} aria-hidden />
          <span className="pd-live-title" dir="auto">
            {thread.title}
          </span>
          {badge && <span className="pd-live-badge">{badge}</span>}
          {when && (
            <time className="pd-row-when" dateTime={thread.updatedAt}>
              {when}
            </time>
          )}
        </>,
        "pd-live-row",
      )}
    </li>
  );
}

function LiveActionRow({
  tone,
  label,
  detail,
  onClick,
}: {
  readonly tone: "warn" | "live";
  readonly label: string;
  readonly detail?: string | undefined;
  readonly onClick: (() => void) | undefined;
}) {
  const content = (
    <>
      <i className="pd-dot" data-tone={tone} aria-hidden />
      <span className="pd-live-title">{label}</span>
      {detail && <span className="pd-live-badge">{detail}</span>}
    </>
  );
  return (
    <li>
      {onClick ? (
        <button type="button" className="pd-live-row" onClick={onClick}>
          {content}
        </button>
      ) : (
        <div className="pd-live-row">{content}</div>
      )}
    </li>
  );
}

function PulseCell({
  label,
  value,
  note,
  tone,
  pressed,
  disabled = false,
  onClick,
}: {
  readonly label: string;
  readonly value: string;
  readonly note?: ReactNode;
  readonly tone?: "warn" | "live" | "pass" | "fail" | "pending" | undefined;
  readonly pressed: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="pd-pulse-cell"
      aria-pressed={pressed}
      disabled={disabled}
      data-tone={tone}
      onClick={onClick}
    >
      <span className="pd-pulse-label">{label}</span>
      <span className="pd-pulse-value">
        {tone && <i className="pd-dot" data-tone={tone} aria-hidden />}
        <b>{value}</b>
        {note}
      </span>
    </button>
  );
}

function Icon({ path }: { readonly path: string }) {
  return (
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
      <path d={path} />
    </svg>
  );
}

const ICON_USAGE =
  "M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zM5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6";
const ICON_REFRESH = "M20 7v5h-5M4 17v-5h5M4.9 8a8 8 0 0 1 13-3L20 8M4 16l2.1 3a8 8 0 0 0 13-3";
const ICON_PLUS = "M12 5v14M5 12h14";

export type ProjectDashboardDomProps = ProjectDashboardDomBaseProps &
  (
    | {
        /**
         * The host names the project and carries its actions itself (the app bar), so the page
         * opens straight on the pulse strip; a status, totals or links add one small block above.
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
  readonly repo?: ProjectPulseRepo | undefined;
  readonly openPullRequests?: readonly ProjectPulsePullRequest[] | undefined;
  readonly tasksSummary?: ProjectPulseTasksSummary | undefined;
  readonly scheduledTasks?: readonly ProjectPulseScheduledTask[] | undefined;
  /** Empty shows how to add one; without it, as on a server that has none, the section is hidden. */
  readonly standingThreads?: readonly ProjectPulseStandingThread[] | undefined;
  readonly standingElsewhere?: readonly ProjectStandingCheckout[] | undefined;
  readonly onOpenCheckout?: ((checkout: ProjectStandingCheckout) => void) | undefined;
  readonly sinceVisit?: ProjectSinceVisitSummary | null | undefined;
  readonly onNewThread?: (() => void) | undefined;
  readonly onOpenPullRequest?: ((pr: ProjectPulsePullRequest) => void) | undefined;
  readonly onOpenScheduledTask?: ((taskId: string) => void) | undefined;
  /** The open pulse filter; without it the page keeps its own. */
  readonly pulseFilter?: ProjectPulseFilter | undefined;
  readonly onPulseFilterChange?: ((filter: ProjectPulseFilter) => void) | undefined;
  /** Whether topics without open threads are hidden; without it the page keeps its own. */
  readonly openOnly?: boolean | undefined;
  readonly onOpenOnlyChange?: ((openOnly: boolean) => void) | undefined;
  /** The host shows scripts, automations and history itself. */
  readonly hideFooter?: boolean | undefined;
}

const NO_LINKS: readonly T3ProjectFileLink[] = [];
const NO_SCRIPTS: readonly ProjectScript[] = [];
const NO_PULL_REQUESTS: readonly ProjectPulsePullRequest[] = [];
const NO_SCHEDULED: readonly ProjectPulseScheduledTask[] = [];
const NO_STANDING: readonly ProjectPulseStandingThread[] = [];
const NO_CHECKOUTS: readonly ProjectStandingCheckout[] = [];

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
  repo,
  openPullRequests = NO_PULL_REQUESTS,
  tasksSummary,
  scheduledTasks = NO_SCHEDULED,
  standingThreads,
  standingElsewhere = NO_CHECKOUTS,
  onOpenCheckout,
  sinceVisit,
  onNewThread,
  onOpenPullRequest,
  onOpenScheduledTask,
  pulseFilter,
  onPulseFilterChange,
  openOnly,
  onOpenOnlyChange,
  hideFooter = false,
}: ProjectDashboardDomProps) {
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [localFilter, setLocalFilter] = useState<ProjectPulseFilter>(null);
  const [localOpenOnly, setLocalOpenOnly] = useState(false);
  const [footerOpen, setFooterOpen] = useState(false);
  const footerId = useId();
  const now = useCoarseNow();
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }),
    [locale],
  );
  const threads = data?.threads;
  const days = data?.days;
  const overview = useMemo(
    () => threads && projectOverview({ threads, marks, locale, partial: detailPending }),
    [threads, marks, locale, detailPending],
  );
  const pulse = useMemo(
    () =>
      threads &&
      projectPulse({
        threads,
        marks,
        days,
        // oxlint-disable-next-line effecttsgo/global-date -- The week is the viewer's local days, not a UTC instant.
        today: new Date(now),
        nowMs: now,
        standing: standingThreads,
      }),
    [threads, marks, days, now, standingThreads],
  );
  const activeFilter = pulseFilter !== undefined ? pulseFilter : localFilter;
  const effectiveOpenOnly = openOnly ?? localOpenOnly;
  const setFilter = (next: ProjectPulseFilter) => {
    setLocalFilter(next);
    onPulseFilterChange?.(next);
  };
  const toggleFilter = (next: Exclude<ProjectPulseFilter, null>) =>
    setFilter(activeFilter === next ? null : next);
  const setOpenOnly = (next: boolean) => {
    setLocalOpenOnly(next);
    onOpenOnlyChange?.(next);
  };
  const toggle = (key: string) =>
    setOpenGroups((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const openTasksView = () => {
    setFilter(null);
    work?.onView("tasks");
  };
  // The project's own total: subagents and the imported history count here but have no row to sum.
  const usage = data?.usage;
  const totalCost = usage && turnsCost(usage);
  const totals = showUsage && usage && usage.totalTokens > 0 && (
    <p className="pd-totals">
      <b>{compactNumber(usage.totalTokens, locale)}</b> {labels.tokensWord}
      {totalCost && (
        <>
          {" · "}
          <b>{costLabel(totalCost, locale, labels.partialWord)}</b>
        </>
      )}
    </p>
  );
  const hasLinks = Boolean((onOpenLink && links.length > 0) || projectFileInvalid);
  const linkRow = (
    <RunbookLinks
      links={links}
      labels={labels}
      projectFileInvalid={projectFileInvalid}
      onOpenLink={onOpenLink}
    />
  );
  const release = data?.androidRelease;
  const releaseFailed = release?.status === "failed";
  const releaseBuilding = release?.status === "building";
  const waitingTasks = tasksSummary?.waitingOwner ?? 0;
  const needsYouCount =
    (pulse?.needsYouThreads.length ?? 0) + waitingTasks + (releaseFailed ? 1 : 0);
  const runningCount = (pulse?.workingThreads.length ?? 0) + (releaseBuilding ? 1 : 0);
  const prTone = overallChecks(openPullRequests);
  const showFooter =
    !hideFooter &&
    Boolean(data) &&
    Boolean(release || scheduledTasks.length > 0 || scripts.length > 0 || pulse?.hasHistory);
  const enabledScheduled = scheduledTasks.filter((task) => task.enabled).length;
  const releaseWord = release
    ? release.status === "building"
      ? labels.automationBuilding
      : release.status === "failed"
        ? labels.automationFailed
        : labels.automationIdle
    : null;
  const drawer = (heading: string, body: ReactNode) => (
    <div className="pd-live-box" data-open="true">
      <div className="pd-live-head">
        <strong>{heading}</strong>
        <button type="button" className="pd-live-clear" onClick={() => setFilter(null)}>
          {labels.clearFilter}
        </button>
      </div>
      {body}
    </div>
  );
  const sinceShown = sinceVisit
    ? (
        [
          [labels.finishedSince, sinceVisit.finished],
          [labels.waitingOnYou, sinceVisit.waiting],
          [labels.newSince, sinceVisit.updated],
        ] as const
      ).filter(([, value]) => value > 0)
    : [];
  const renderLive = () => {
    if (!pulse || !data) return null;
    const threadRows = (rows: readonly ProjectPulseThread[], lane: "needsYou" | "working") =>
      rows.map((thread) => (
        <LiveThreadRow
          key={thread.threadId}
          thread={thread}
          lane={lane}
          badge={
            lane === "needsYou"
              ? threadBadge(thread.mark ?? marks?.[thread.threadId], labels)
              : null
          }
          renderLink={renderLink}
          relative={relative}
          now={now}
        />
      ));
    const failedRow = releaseFailed ? (
      <LiveActionRow
        key="release-failed"
        tone="warn"
        label={labels.automations}
        detail={labels.automationFailed}
        onClick={onOpenAutomationHome}
      />
    ) : null;
    const buildingRow = releaseBuilding ? (
      <LiveActionRow
        key="release-building"
        tone="live"
        label={labels.automations}
        detail={labels.automationBuilding}
        onClick={onOpenAutomationHome}
      />
    ) : null;
    if (activeFilter === "needsYou") {
      const tasksRow =
        waitingTasks > 0 ? (
          <LiveActionRow
            key="tasks-waiting"
            tone="warn"
            label={labels.reviewTasks}
            detail={waitingTasks.toLocaleString(locale)}
            onClick={work ? openTasksView : undefined}
          />
        ) : null;
      const empty = pulse.needsYouThreads.length === 0 && !failedRow && !tasksRow;
      return drawer(
        labels.needsYou,
        empty ? (
          <p className="pd-live-empty">{labels.nothingWaiting}</p>
        ) : (
          <ul className="pd-live-list">
            {failedRow}
            {threadRows(pulse.needsYouThreads, "needsYou")}
            {tasksRow}
          </ul>
        ),
      );
    }
    if (activeFilter === "running") {
      const empty = pulse.workingThreads.length === 0 && !buildingRow;
      return drawer(
        labels.running,
        empty ? (
          <p className="pd-live-empty">{labels.nothingRunning}</p>
        ) : (
          <ul className="pd-live-list">
            {threadRows(pulse.workingThreads, "working")}
            {buildingRow}
          </ul>
        ),
      );
    }
    if (activeFilter === "prs") {
      return drawer(
        labels.openPullRequests,
        openPullRequests.length === 0 ? (
          <p className="pd-live-empty">{labels.noOpenPullRequests}</p>
        ) : (
          <ul className="pd-live-list">
            {openPullRequests.map((pr) => {
              const tone = checksTone(pr.checksState);
              const content = (
                <>
                  <span className="pd-mono pd-live-number">#{pr.number}</span>
                  {tone && (
                    <i
                      className="pd-dot"
                      data-tone={tone}
                      role="img"
                      aria-label={checksWord(tone, labels)}
                    />
                  )}
                  <span className="pd-live-title" dir="auto">
                    {pr.title}
                  </span>
                </>
              );
              return (
                <li key={`${pr.threadId}:${pr.number}`}>
                  {onOpenPullRequest ? (
                    <button
                      type="button"
                      className="pd-live-row"
                      onClick={() => onOpenPullRequest(pr)}
                    >
                      {content}
                    </button>
                  ) : (
                    renderLink({ kind: "thread", threadId: pr.threadId }, content, "pd-live-row")
                  )}
                </li>
              );
            })}
          </ul>
        ),
      );
    }
    if (activeFilter === "history") {
      return drawer(
        labels.activity,
        <ActivityHistory days={data.days ?? []} locale={locale} labels={labels} />,
      );
    }
    const preview = [
      ...(failedRow ? [failedRow] : []),
      ...threadRows(pulse.needsYouThreads, "needsYou"),
      ...threadRows(pulse.workingThreads, "working"),
    ].slice(0, 2);
    if (preview.length === 0 && sinceShown.length === 0) return null;
    return (
      <div className="pd-live-box">
        {preview.length > 0 && <ul className="pd-live-list">{preview}</ul>}
        {sinceShown.length > 0 && (
          <p className="pd-since-bar">
            <span className="pd-since-label">{labels.sinceLastVisit}</span>
            {sinceShown.map(([word, value]) => (
              <span key={word}>
                <b>{value.toLocaleString(locale)}</b> {word}
              </span>
            ))}
          </p>
        )}
      </div>
    );
  };
  const hasOperations = Boolean(standingThreads?.length) || standingElsewhere.length > 0;
  const visibleGroups =
    overview && effectiveOpenOnly
      ? overview.groups.filter((group) => group.open > 0)
      : overview?.groups;
  return (
    <div className="t3-projects pd-dashboard">
      {quiet ? (
        (status || totals || hasLinks) && (
          <div className="pd-quiet">
            {status && (
              <span role="status" className="pd-chip">
                {status}
              </span>
            )}
            {totals}
            {linkRow}
          </div>
        )
      ) : (
        <div className="pd-heading">
          <span className="pd-heading-icon">{icon ?? <ProjectInitial title={title} />}</span>
          <div className="pd-title">
            <h1 dir="auto">{title}</h1>
            <small className="pd-subtitle">
              <span dir="auto">{environmentLabel}</span>
              {repo?.branch && (
                <>
                  {" · "}
                  <span className="pd-mono" dir="ltr">
                    {repo.branch}
                  </span>
                  {Boolean(repo.aheadCount) && (
                    <span className="pd-mono" dir="ltr">
                      {" "}
                      ↑{repo.aheadCount}
                    </span>
                  )}
                  {Boolean(repo.behindCount) && (
                    <span className="pd-mono" dir="ltr">
                      {" "}
                      ↓{repo.behindCount}
                    </span>
                  )}
                </>
              )}
              {Boolean(repo?.dirtyFileCount) && (
                <>
                  {" · "}
                  <b>{repo?.dirtyFileCount?.toLocaleString(locale)}</b> {labels.dirtyFiles}
                </>
              )}
              {Boolean(repo?.worktreeCount) && (
                <>
                  {" · "}
                  <b>{repo?.worktreeCount?.toLocaleString(locale)}</b> {labels.worktreesWord}
                </>
              )}
            </small>
            {totals}
          </div>
          <div className="pd-heading-actions">
            {onNewThread && (
              <button
                className="pd-refresh"
                type="button"
                aria-label={labels.newThread}
                onClick={onNewThread}
              >
                <Icon path={ICON_PLUS} />
              </button>
            )}
            <button
              className="pd-refresh"
              type="button"
              aria-label={labels.showUsage}
              aria-pressed={showUsage}
              onClick={onToggleUsage}
            >
              <Icon path={ICON_USAGE} />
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
              <Icon path={ICON_REFRESH} />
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
      {data && overview && pulse && (
        <>
          <div className="pd-pulse-strip">
            <PulseCell
              label={labels.needsYou}
              value={needsYouCount.toLocaleString(locale)}
              tone={needsYouCount > 0 ? "warn" : undefined}
              pressed={activeFilter === "needsYou"}
              onClick={() => toggleFilter("needsYou")}
            />
            <PulseCell
              label={labels.running}
              value={runningCount.toLocaleString(locale)}
              tone={runningCount > 0 ? "live" : undefined}
              pressed={activeFilter === "running"}
              onClick={() => toggleFilter("running")}
            />
            {openPullRequests.length > 0 || !tasksSummary ? (
              <PulseCell
                label={labels.openPullRequests}
                value={openPullRequests.length.toLocaleString(locale)}
                tone={prTone ?? undefined}
                pressed={activeFilter === "prs"}
                onClick={() => toggleFilter("prs")}
              />
            ) : (
              <PulseCell
                label={labels.tasks}
                value={tasksSummary.open.toLocaleString(locale)}
                tone={waitingTasks > 0 ? "warn" : undefined}
                pressed={work?.view === "tasks"}
                disabled={!work}
                onClick={openTasksView}
              />
            )}
            <PulseCell
              label={labels.settled7d}
              value={pulse.settled7d.toLocaleString(locale)}
              note={
                pulse.sessionMs7d > 0 && (
                  <small className="pd-pulse-note">
                    {formatActivityTime(pulse.sessionMs7d, locale)}
                  </small>
                )
              }
              pressed={activeFilter === "history"}
              onClick={() => toggleFilter("history")}
            />
          </div>
          {renderLive()}
          {(work || (!hideThreads && data.threads.length > 0)) && (
            <div className="pd-work-bar">
              <div className="pd-work-left">
                {work?.view !== "tasks" && data.threads.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="pd-filter-chip"
                      aria-pressed={effectiveOpenOnly}
                      onClick={() => setOpenOnly(!effectiveOpenOnly)}
                    >
                      <i className="pd-dot" data-tone="warn" aria-hidden />
                      <b>{pulse.openCount.toLocaleString(locale)}</b> {labels.openWord}
                    </button>
                    <span className="pd-muted pd-work-settled">
                      <b>{pulse.settledCount.toLocaleString(locale)}</b> {labels.settledWord}
                      {detailPending && (
                        <>
                          {" · "}
                          <span>{labels.notLoaded}</span>
                        </>
                      )}
                    </span>
                  </>
                )}
              </div>
              {work && (
                <ProjectWorkSwitch
                  view={work.view}
                  onView={work.onView}
                  labels={work.labels}
                  topicCount={overview.groups.length + (hasOperations ? 1 : 0)}
                  openTasks={tasksSummary?.open}
                  warnTasks={waitingTasks > 0}
                  locale={locale}
                />
              )}
            </div>
          )}
          {work?.view !== "tasks" && hasOperations && (
            <OperationsTopic
              threads={standingThreads ?? NO_STANDING}
              elsewhere={standingElsewhere}
              onOpenCheckout={onOpenCheckout}
              open={openGroups.has(OPERATIONS_KEY)}
              onToggle={() => toggle(OPERATIONS_KEY)}
              labels={labels}
              now={now}
              relative={relative}
              renderLink={renderLink}
            />
          )}
          {work?.view === "tasks" ? (
            work.tasks
          ) : hideThreads ? null : data.threads.length === 0 ? (
            !hasOperations && <p className="pd-empty">{labels.noThreads}</p>
          ) : visibleGroups && visibleGroups.length === 0 ? (
            <div className="pd-empty">
              <p>{labels.noOpenTopics}</p>
              <button type="button" className="pd-filter-chip" onClick={() => setOpenOnly(false)}>
                {labels.showAll}
              </button>
            </div>
          ) : (
            <div>
              {visibleGroups?.map((group) => (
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
          )}
        </>
      )}
      {showFooter && data && (
        <div className="pd-footer">
          <div className="pd-footer-bar">
            <span className="pd-footer-summary">
              {release && (
                <span className="pd-footer-item">
                  <i
                    className="pd-dot"
                    data-tone={releaseFailed ? "fail" : releaseBuilding ? "live" : "idle"}
                    aria-hidden
                  />
                  {releaseWord}
                </span>
              )}
              {scheduledTasks.length > 0 && (
                <span className="pd-footer-item">
                  <b>{enabledScheduled.toLocaleString(locale)}</b> {labels.scheduledTasks}
                </span>
              )}
            </span>
            <button
              type="button"
              className="pd-footer-toggle"
              aria-expanded={footerOpen}
              aria-controls={footerOpen ? footerId : undefined}
              onClick={() => setFooterOpen(!footerOpen)}
            >
              {labels.scriptsAndHistory}
              <span className="pd-chevron" aria-hidden />
            </button>
          </div>
          {footerOpen && (
            <div className="pd-footer-body" id={footerId}>
              <RunbookScripts scripts={scripts} labels={labels} locale={locale} />
              {release && (
                <AutomationsBlock
                  release={release}
                  labels={labels}
                  locale={locale}
                  {...(onOpenAutomationHome ? { onOpenHome: onOpenAutomationHome } : {})}
                />
              )}
              {scheduledTasks.length > 0 && (
                <ul className="pd-sched-list" aria-label={labels.scheduledTasks}>
                  {scheduledTasks.map((task) => {
                    const content = (
                      <>
                        <span className="pd-live-title" dir="auto">
                          {task.title}
                        </span>
                        <span className="pd-live-badge">
                          {task.enabled ? labels.enabled : labels.paused}
                        </span>
                      </>
                    );
                    return (
                      <li key={task.id}>
                        {onOpenScheduledTask ? (
                          <button
                            type="button"
                            className="pd-live-row"
                            onClick={() => onOpenScheduledTask(task.id)}
                          >
                            {content}
                          </button>
                        ) : (
                          <div className="pd-live-row">{content}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {pulse?.hasHistory && activeFilter !== "history" && (
                <ActivityHistory days={data.days ?? []} locale={locale} labels={labels} />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
