import { minuteTick } from "@t3tools/client-runtime/clock";
import { type ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { type ProjectThreadMark } from "@t3tools/shared/projectThreadLane";
import {
  indexThreadTopics,
  NO_EXTRA_TOPIC_ROWS,
  NO_TOPIC_TOGGLES,
  presentTopicBrowser,
  showMoreTopicRows,
  toggleAllTopicSections,
  toggleTopicSection,
} from "@t3tools/shared/projectThreadTopics";
import { threadsSinceVisit } from "@t3tools/shared/projectVisit";
import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import {
  TopicSection,
  type DashboardThread,
  type ThreadLink,
  type TopicEditor,
} from "./topicSection.tsx";

/** The clock for relative labels: epoch ms floored to the minute, shared with the rest of the app. */
export function useCoarseNow() {
  const minute = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  return Date.parse(`${minute}:00Z`);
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
        {label} <b>{threads.length.toLocaleString(locale)}</b>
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
            {labels.more} <b>{(threads.length - count).toLocaleString(locale)}</b>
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
  readonly lastVisitedAt?: string | null | undefined;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [toggles, setToggles] = useState(NO_TOPIC_TOGGLES);
  const [editor, setEditor] = useState<TopicEditor>(null);
  const [extraRows, setExtraRows] = useState(NO_EXTRA_TOPIC_ROWS);
  const now = useCoarseNow();
  const visitedAt = lastVisitedAt ? Date.parse(lastVisitedAt) : Number.NaN;
  const topicIndex = useMemo(() => indexThreadTopics(threads), [threads]);
  const topicNames = useMemo(() => {
    const names = new Set(topicIndex.values());
    return [...names].sort((left, right) => left.localeCompare(right, locale));
  }, [locale, topicIndex]);
  const sections = useMemo(
    () =>
      presentTopicBrowser({
        threads,
        marks,
        locale,
        topicIndex,
        toggles,
        extraRows,
        lastVisitedAt,
      }),
    [extraRows, lastVisitedAt, locale, marks, threads, toggles, topicIndex],
  );
  const absolute = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
    [locale],
  );
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
    [locale],
  );
  // Stable, so a memoized row the minute tick reaches keeps its props.
  const toggle = useCallback(
    (threadId: string, open: boolean) => {
      const next = open ? threadId : null;
      setExpanded(next);
      onExpandThread?.(next);
    },
    [onExpandThread],
  );
  return (
    <section className="pd-threads">
      <div className="pd-section-head">
        <h2>
          {labels.threads} <small>{threads.length.toLocaleString(locale)}</small>
        </h2>
        <div className="pd-topic-tools">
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
          {sections.length > 1 && (
            <>
              <button
                type="button"
                className="pd-text-button"
                disabled={sections.every((section) => section.open)}
                onClick={() => setToggles(toggleAllTopicSections(sections, true))}
              >
                {labels.expandAllTopics}
              </button>
              <button
                type="button"
                className="pd-text-button"
                disabled={sections.every((section) => !section.open)}
                onClick={() => setToggles(toggleAllTopicSections(sections, false))}
              >
                {labels.collapseAllTopics}
              </button>
            </>
          )}
        </div>
      </div>
      {threads.length > 0 && (
        <div className="pd-topic-list">
          {sections.map((section) => (
            <TopicSection
              key={section.key}
              topic={section.topic}
              threads={section.threads}
              limit={section.limit}
              hidden={section.hidden}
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
              editor={editor}
              setEditor={setEditor}
              renderLink={renderLink}
              renderThreadPreview={renderThreadPreview}
              onExpandThread={toggle}
              onMoveThread={onMoveThread}
              onRenameTopic={onRenameTopic}
              onToggle={() => setToggles(toggleTopicSection(toggles, section.key, !section.open))}
              onShowMore={() => setExtraRows(showMoreTopicRows(extraRows, section.key))}
            />
          ))}
        </div>
      )}
      {!threads.length && <p className="pd-empty">{labels.noThreads}</p>}
    </section>
  );
}
