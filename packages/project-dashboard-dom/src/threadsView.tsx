// @effect-diagnostics globalDate:off -- Relative labels follow the viewer's clock on a one-minute tick.
// @effect-diagnostics globalTimers:off -- That tick is a timer, not an Effect clock.
import type { ProjectDashboard } from "@t3tools/contracts";
import { fillLabel, type ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import {
  projectThreadLane,
  type ProjectThreadLane,
  type ProjectThreadMark,
} from "@t3tools/shared/projectThreadLane";
import {
  indexThreadTopics,
  presentTopicBrowser,
  PROJECT_THREAD_ROW_BUDGET,
  PROJECT_THREAD_ROW_STEP,
} from "@t3tools/shared/projectThreadTopics";
import { formatRelativeActivity, threadsSinceVisit } from "@t3tools/shared/projectVisit";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

type DashboardThread = ProjectDashboard["threads"][number];
type ThreadLink = (
  target: { readonly kind: "thread"; readonly threadId: string } | { readonly kind: "archive" },
  children: ReactNode,
  className: string,
) => ReactNode;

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

function laneWord(lane: ProjectThreadLane, labels: ProjectDashboardLabels) {
  switch (lane) {
    case "needsYou":
      return labels.needsYou;
    case "working":
      return labels.working;
    case "done":
      return labels.done;
    case "open":
      return labels.openLane;
  }
}

function changedSince(updatedAt: string, visitedAt: number) {
  if (!Number.isFinite(visitedAt)) return false;
  const updated = Date.parse(updatedAt);
  return Number.isFinite(updated) && updated > visitedAt;
}

export function useCoarseNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- relative labels follow the clock once a minute, not on every frame
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function useThreadSearchHotkey(enabled: boolean, field: RefObject<HTMLInputElement | null>) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps slash-to-search bound to this field while the page is mounted
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "/") return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (target.isContentEditable || target.closest("input, textarea, select")) return;
      } else if (target instanceof Element && target.closest("input, textarea, select")) {
        return;
      }
      if (document.querySelector("dialog[open], [role='dialog'][data-open]")) return;
      event.preventDefault();
      field.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, field]);
}

function SinceBucket({
  label,
  threads,
  labels,
  locale,
  renderLink,
}: {
  readonly label: string;
  readonly threads: readonly DashboardThread[];
  readonly labels: ProjectDashboardLabels;
  readonly locale: string;
  readonly renderLink: ThreadLink;
}) {
  const [count, setCount] = useState(4);
  if (!threads.length) return null;
  const shown = threads.slice(0, count);
  return (
    <div className="pd-since-bucket">
      <span className="pd-since-label">
        {label}
        <b>{threads.length.toLocaleString(locale)}</b>
      </span>
      <span className="pd-since-links">
        {shown.map((thread) =>
          thread.source === "bb" ? (
            <strong key={thread.threadId} className="pd-since-item" dir="auto">
              {thread.title}
            </strong>
          ) : (
            <span key={thread.threadId} className="pd-since-item">
              {renderLink(
                { kind: "thread", threadId: thread.threadId },
                <span dir="auto">{thread.title}</span>,
                "pd-since-link",
              )}
            </span>
          ),
        )}
        {threads.length > count && (
          <button type="button" className="pd-text-button" onClick={() => setCount(count + 20)}>
            {labels.more}
            <b>{(threads.length - count).toLocaleString(locale)}</b>
          </button>
        )}
      </span>
    </div>
  );
}

export function ProjectSinceVisit({
  threads,
  marks,
  lastVisitedAt,
  labels,
  locale,
  renderLink,
}: {
  readonly threads: readonly DashboardThread[];
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly lastVisitedAt?: string | null | undefined;
  readonly labels: ProjectDashboardLabels;
  readonly locale: string;
  readonly renderLink: ThreadLink;
}) {
  const buckets = useMemo(
    () => (lastVisitedAt ? threadsSinceVisit(threads, marks, lastVisitedAt) : null),
    [lastVisitedAt, marks, threads],
  );
  if (!buckets) return null;
  return (
    <section className="pd-since" aria-label={labels.sinceLastVisit}>
      <h2>{labels.sinceLastVisit}</h2>
      <SinceBucket
        label={labels.finishedSince}
        threads={buckets.finished}
        labels={labels}
        locale={locale}
        renderLink={renderLink}
      />
      <SinceBucket
        label={labels.waitingOnYou}
        threads={buckets.waiting}
        labels={labels}
        locale={locale}
        renderLink={renderLink}
      />
      <SinceBucket
        label={labels.newSince}
        threads={buckets.fresh}
        labels={labels}
        locale={locale}
        renderLink={renderLink}
      />
    </section>
  );
}

function MoveTopic({
  thread,
  topic,
  topicNames,
  labels,
  onMoveThread,
}: {
  readonly thread: DashboardThread;
  readonly topic: string | null;
  readonly topicNames: readonly string[];
  readonly labels: ProjectDashboardLabels;
  readonly onMoveThread: (threadId: string, topic: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const name = fillLabel(labels.moveThreadLabel, "{title}", thread.title);
  return (
    <div className="pd-move">
      <button
        type="button"
        className="pd-text-button"
        aria-expanded={open}
        aria-label={name}
        onClick={() => setOpen(!open)}
      >
        {labels.moveToTopic}
      </button>
      {open && (
        <div className="pd-move-panel" role="group" aria-label={labels.moveToTopic}>
          <div className="pd-move-topics">
            {topicNames.map((entry) => (
              <button
                key={entry}
                type="button"
                className="pd-chip"
                dir="auto"
                aria-label={fillLabel(labels.moveToTopicLabel, "{topic}", entry)}
                aria-pressed={entry === topic}
                onClick={() => {
                  if (entry !== topic) onMoveThread(thread.threadId, entry);
                  setOpen(false);
                }}
              >
                {entry}
              </button>
            ))}
            <button
              type="button"
              className="pd-chip"
              aria-label={fillLabel(labels.moveToTopicLabel, "{topic}", labels.other)}
              aria-pressed={topic === null}
              onClick={() => {
                if (topic !== null) onMoveThread(thread.threadId, null);
                setOpen(false);
              }}
            >
              {labels.other}
            </button>
          </div>
          <form
            className="pd-rename"
            onSubmit={(event) => {
              event.preventDefault();
              const next = draft.trim();
              if (!next || next === topic) return;
              onMoveThread(thread.threadId, next);
              setDraft("");
              setOpen(false);
            }}
          >
            <input
              value={draft}
              dir="auto"
              maxLength={80}
              aria-label={labels.newTopic}
              placeholder={labels.newTopic}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            <button type="submit" className="pd-text-button">
              {labels.moveThread}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

function ThreadRow({
  thread,
  topic,
  topicNames,
  mark,
  fresh,
  locale,
  labels,
  absolute,
  relative,
  now,
  expanded,
  renderLink,
  renderThreadPreview,
  onExpandThread,
  onMoveThread,
}: {
  readonly thread: DashboardThread;
  readonly topic: string | null;
  readonly topicNames: readonly string[];
  readonly mark: ProjectThreadMark | undefined;
  readonly fresh: boolean;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly absolute: Intl.DateTimeFormat;
  readonly relative: Intl.RelativeTimeFormat;
  readonly now: number;
  readonly expanded: boolean;
  readonly renderLink: ThreadLink;
  readonly renderThreadPreview?: ((threadId: string) => ReactNode) | undefined;
  readonly onExpandThread?: ((threadId: string) => void) | undefined;
  readonly onMoveThread?: ((threadId: string, topic: string | null) => void) | undefined;
}) {
  const historical = thread.source === "bb";
  const lane = projectThreadLane(thread, mark);
  const when = formatRelativeActivity(thread.updatedAt, locale, now, relative);
  const dated = Number.isFinite(Date.parse(thread.updatedAt))
    ? absolute.format(Date.parse(thread.updatedAt))
    : thread.updatedAt;
  const status = stateWord(mark, labels) ?? (thread.archivedAt ? null : laneWord(lane, labels));
  const note = noteWord(mark?.note ?? null, labels);
  const canExpand = !historical && !thread.archivedAt && Boolean(renderThreadPreview);
  const title = (
    <>
      {fresh ? <span className="pd-sr">{labels.updatedSinceVisit}</span> : null}
      <span dir="auto">{thread.title}</span>
    </>
  );
  return (
    <li className="pd-thread" data-lane={lane} data-fresh={fresh ? "true" : undefined}>
      <div className="pd-thread-line">
        <div className="pd-thread-title">
          <span className="pd-thread-name">
            {historical ? (
              <strong>{title}</strong>
            ) : (
              renderLink({ kind: "thread", threadId: thread.threadId }, title, "pd-thread-link")
            )}
          </span>
          <span className="pd-thread-meta">
            <time dateTime={thread.updatedAt}>
              {when ?? dated}
              {when ? <span className="pd-sr">{dated}</span> : null}
            </time>
            {status && (
              <span className="pd-state" data-state={mark?.state ?? lane}>
                {status}
              </span>
            )}
            {note && <span>{note}</span>}
            {thread.archivedAt &&
              (historical ? (
                <span>{labels.archived}</span>
              ) : (
                renderLink({ kind: "archive" }, labels.archived, "pd-archive-link")
              ))}
          </span>
        </div>
        {onMoveThread && (
          <MoveTopic
            thread={thread}
            topic={topic}
            topicNames={topicNames}
            labels={labels}
            onMoveThread={onMoveThread}
          />
        )}
        {canExpand && (
          <button
            type="button"
            className="pd-expand"
            aria-label={fillLabel(labels.threadDetailsLabel, "{title}", thread.title)}
            aria-expanded={expanded}
            onClick={() => onExpandThread?.(thread.threadId)}
          >
            <i className="pd-chevron" aria-hidden />
          </button>
        )}
      </div>
      {expanded && canExpand && (
        <div className="pd-thread-details">{renderThreadPreview?.(thread.threadId)}</div>
      )}
    </li>
  );
}

function TopicSection({
  topic,
  threads,
  limit,
  open,
  topicNames,
  marks,
  visitedAt,
  locale,
  labels,
  absolute,
  relative,
  now,
  expanded,
  current,
  renderLink,
  renderThreadPreview,
  onExpandThread,
  onMoveThread,
  onRenameTopic,
  onToggle,
}: {
  readonly topic: string | null;
  readonly threads: readonly DashboardThread[];
  readonly limit: number;
  readonly open: boolean;
  readonly topicNames: readonly string[];
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly visitedAt: number;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly absolute: Intl.DateTimeFormat;
  readonly relative: Intl.RelativeTimeFormat;
  readonly now: number;
  readonly expanded: string | null;
  readonly current: boolean;
  readonly renderLink: ThreadLink;
  readonly renderThreadPreview?: ((threadId: string) => ReactNode) | undefined;
  readonly onExpandThread?: ((threadId: string) => void) | undefined;
  readonly onMoveThread?: ((threadId: string, topic: string | null) => void) | undefined;
  readonly onRenameTopic?: ((from: string, to: string) => void) | undefined;
  readonly onToggle: () => void;
}) {
  const name = topic ?? labels.other;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(topic ?? "");
  const counts = { needsYou: 0, working: 0, open: 0, done: 0 };
  for (const thread of threads) counts[projectThreadLane(thread, marks?.[thread.threadId])] += 1;
  const legend = (
    [
      ["needsYou", labels.needsYou],
      ["working", labels.working],
      ["open", labels.openLane],
      ["done", labels.done],
    ] as const
  ).filter(([lane]) => counts[lane] > 0);
  return (
    <section
      className="pd-topic"
      data-topic-current={current ? "true" : undefined}
      data-topic={topic ?? ""}
    >
      <div className="pd-topic-head">
        {renaming && topic ? (
          <form
            className="pd-rename"
            onSubmit={(event) => {
              event.preventDefault();
              const next = draft.trim();
              if (next && next !== topic) onRenameTopic?.(topic, next);
              setRenaming(false);
            }}
          >
            <input
              autoFocus
              value={draft}
              dir="auto"
              maxLength={80}
              aria-label={labels.topicName}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setRenaming(false);
                }
              }}
            />
            <button type="submit" className="pd-text-button">
              {labels.rename}
            </button>
            <button type="button" className="pd-text-button" onClick={() => setRenaming(false)}>
              {labels.cancel}
            </button>
          </form>
        ) : (
          <h3>
            <button
              type="button"
              className="pd-topic-toggle"
              aria-expanded={open}
              onClick={onToggle}
            >
              <i className="pd-chevron" aria-hidden />
              <span className="pd-topic-name" dir="auto">
                {name}
              </span>
            </button>
          </h3>
        )}
        <small className="pd-topic-count">{threads.length.toLocaleString(locale)}</small>
        {topic && onRenameTopic && !renaming && (
          <button
            type="button"
            className="pd-text-button"
            aria-label={fillLabel(labels.renameTopicLabel, "{topic}", topic)}
            onClick={() => {
              setDraft(topic);
              setRenaming(true);
            }}
          >
            {labels.rename}
          </button>
        )}
      </div>
      {legend.length > 0 && (
        <>
          <div className="pd-topic-bar" aria-hidden>
            {legend.map(([lane]) => (
              <i key={lane} data-lane={lane} style={{ flexGrow: counts[lane] }} />
            ))}
          </div>
          <p className="pd-topic-legend">
            {legend.map(([lane, word]) => (
              <span key={lane}>
                <i data-lane={lane} aria-hidden />
                <b>{counts[lane].toLocaleString(locale)}</b>
                {word}
              </span>
            ))}
          </p>
        </>
      )}
      {open && limit > 0 && (
        <ul className="pd-rows pd-thread-list">
          {threads.slice(0, limit).map((thread) => (
            <ThreadRow
              key={thread.threadId}
              thread={thread}
              topic={topic}
              topicNames={topicNames}
              mark={marks?.[thread.threadId]}
              fresh={changedSince(thread.updatedAt, visitedAt)}
              locale={locale}
              labels={labels}
              absolute={absolute}
              relative={relative}
              now={now}
              expanded={expanded === thread.threadId}
              renderLink={renderLink}
              renderThreadPreview={renderThreadPreview}
              onExpandThread={onExpandThread}
              onMoveThread={onMoveThread}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function ProjectThreadBrowser({
  threads,
  marks,
  labels,
  locale,
  renderLink,
  renderThreadPreview,
  onExpandThread,
  onOrganizeTopics,
  organizingTopics = false,
  onMoveThread,
  onRenameTopic,
  searchHotkey = false,
  lastVisitedAt,
}: {
  readonly threads: readonly DashboardThread[];
  readonly marks?: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly labels: ProjectDashboardLabels;
  readonly locale: string;
  readonly renderLink: ThreadLink;
  readonly renderThreadPreview?: ((threadId: string) => ReactNode) | undefined;
  readonly onExpandThread?: ((threadId: string | null) => void) | undefined;
  readonly onOrganizeTopics?: (() => void) | undefined;
  readonly organizingTopics?: boolean | undefined;
  readonly onMoveThread?: ((threadId: string, topic: string | null) => void) | undefined;
  readonly onRenameTopic?: ((from: string, to: string) => void) | undefined;
  readonly searchHotkey?: boolean;
  readonly lastVisitedAt?: string | null | undefined;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const topicRoot = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [lane, setLane] = useState<ProjectThreadLane | "all">("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [topicFocus, setTopicFocus] = useState<string | null | undefined>(undefined);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [rowBudget, setRowBudget] = useState(PROJECT_THREAD_ROW_BUDGET);
  const now = useCoarseNow();
  const visitedAt = lastVisitedAt ? Date.parse(lastVisitedAt) : Number.NaN;
  useThreadSearchHotkey(searchHotkey, searchRef);
  const topicIndex = useMemo(() => indexThreadTopics(threads), [threads]);
  const topicNames = useMemo(() => {
    const names = new Set(topicIndex.values());
    return [...names].sort((left, right) => left.localeCompare(right, locale));
  }, [locale, topicIndex]);
  const model = useMemo(
    () =>
      presentTopicBrowser({
        threads,
        marks,
        query,
        locale,
        lane,
        topicIndex,
        overrides,
        rowBudget,
        topicFocus,
      }),
    [lane, locale, marks, overrides, query, rowBudget, threads, topicFocus, topicIndex],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scroll the topic the reader chose into view once it is marked current
  useEffect(() => {
    if (model.focused === undefined) return;
    topicRoot.current
      ?.querySelector<HTMLElement>("[data-topic-current='true']")
      ?.scrollIntoView({ block: "nearest" });
  }, [model.focused]);
  const absolute = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
    [locale],
  );
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
    [locale],
  );
  function chooseTopic(topic: string | null) {
    setTopicFocus(topicFocus === topic ? undefined : topic);
  }
  function toggle(threadId: string) {
    const next = expanded === threadId ? null : threadId;
    setExpanded(next);
    onExpandThread?.(next);
  }
  return (
    <section className="pd-threads">
      <div className="pd-section-head">
        <h2>
          {labels.threads} <small>{threads.length.toLocaleString(locale)}</small>
        </h2>
        {onOrganizeTopics && (
          <button
            type="button"
            className="pd-text-button"
            disabled={organizingTopics}
            aria-busy={organizingTopics || undefined}
            onClick={onOrganizeTopics}
          >
            {organizingTopics ? labels.organizingTopics : labels.organizeTopics}
          </button>
        )}
      </div>
      {threads.length > 0 && (
        <div className="pd-toolbar">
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
              id !== "all" && model.laneCounts[id] === 0 ? null : (
                <button
                  key={id}
                  type="button"
                  className="pd-chip"
                  aria-pressed={model.visibleLane === id}
                  onClick={() => setLane(id)}
                >
                  {label}
                  <b>{model.laneCounts[id].toLocaleString(locale)}</b>
                </button>
              ),
            )}
          </div>
          <input
            ref={searchRef}
            type="search"
            value={query}
            autoComplete="off"
            aria-label={labels.threadSearch}
            placeholder={labels.threadSearch}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query) return;
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }}
          />
        </div>
      )}
      {threads.length > 0 && (
        <div className="pd-topic-layout" ref={topicRoot}>
          {model.showNavigator && (
            <nav className="pd-topic-nav" aria-label={labels.topics}>
              <button
                type="button"
                className="pd-chip"
                aria-pressed={model.focused === undefined}
                onClick={() => setTopicFocus(undefined)}
              >
                {labels.allTopics}
              </button>
              {model.navigation.map((item) => {
                const name = item.topic ?? labels.other;
                return (
                  <button
                    key={item.topic ?? ""}
                    type="button"
                    className="pd-chip"
                    dir="auto"
                    aria-pressed={model.focused === item.topic}
                    onClick={() => chooseTopic(item.topic)}
                  >
                    <span>{name}</span>
                    <b>{item.count.toLocaleString(locale)}</b>
                  </button>
                );
              })}
            </nav>
          )}
          <div className="pd-topic-list">
            {model.sections.length ? (
              model.sections.map((section) => (
                <TopicSection
                  key={section.key}
                  topic={section.topic}
                  threads={section.threads}
                  limit={section.limit}
                  open={section.open}
                  topicNames={topicNames}
                  marks={marks}
                  visitedAt={visitedAt}
                  locale={locale}
                  labels={labels}
                  absolute={absolute}
                  relative={relative}
                  now={now}
                  expanded={expanded}
                  current={model.focused !== undefined}
                  renderLink={renderLink}
                  renderThreadPreview={renderThreadPreview}
                  onExpandThread={toggle}
                  onMoveThread={onMoveThread}
                  onRenameTopic={onRenameTopic}
                  onToggle={() =>
                    setOverrides((current) => ({ ...current, [section.key]: !section.open }))
                  }
                />
              ))
            ) : (
              <p className="pd-empty">{threads.length ? labels.noMatches : labels.noThreads}</p>
            )}
            {model.hiddenRows > 0 && (
              <button
                type="button"
                className="pd-more"
                onClick={() => setRowBudget(rowBudget + PROJECT_THREAD_ROW_STEP)}
              >
                {labels.more}
                <b>{model.hiddenRows.toLocaleString(locale)}</b>
              </button>
            )}
          </div>
        </div>
      )}
      {!threads.length && <p className="pd-empty">{labels.noThreads}</p>}
    </section>
  );
}
