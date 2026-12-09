// @effect-diagnostics globalDate:off -- Relative labels follow the viewer's clock on a one-minute tick.
// @effect-diagnostics globalTimers:off -- That tick is a timer, not an Effect clock.
import type { ProjectDashboard } from "@t3tools/contracts";
import {
  fillLabel,
  THREAD_TOPIC_MAX_LENGTH,
  threadTopicInput,
  type ProjectDashboardLabels,
} from "@t3tools/shared/projectDashboardCopy";
import {
  projectThreadLane,
  type ProjectThreadLane,
  type ProjectThreadMark,
} from "@t3tools/shared/projectThreadLane";
import {
  indexThreadTopics,
  NO_EXTRA_TOPIC_ROWS,
  NO_TOPIC_TOGGLES,
  presentTopicBrowser,
  showMoreTopicRows,
  toggleTopicSection,
} from "@t3tools/shared/projectThreadTopics";
import { formatRelativeActivity, threadsSinceVisit } from "@t3tools/shared/projectVisit";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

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

/** The clock for relative labels: one tick a minute while the page is visible, none while hidden. */
export function useCoarseNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- relative labels follow the clock once a minute, and stop while the page is hidden
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => setNow(Date.now());
    const start = () => {
      if (timer === undefined) timer = window.setInterval(tick, intervalMs);
    };
    const stop = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") return stop();
      tick();
      start();
    };
    if (document.visibilityState !== "hidden") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [intervalMs]);
  return now;
}

/** One topic editor is open at a time: a thread's move panel or a topic's rename form. */
type TopicEditor = `move:${string}` | `rename:${string}` | null;

type SetEditor = Dispatch<SetStateAction<TopicEditor>>;

/** What a click can land on and focus; a click anywhere else drops focus to the body. */
const CLICK_FOCUSABLE =
  "a[href], button, input, select, textarea, summary, label, [tabindex], [contenteditable]";

/**
 * Closes `editor` (this panel's key, or null while it is shut) on a click outside `root`, and
 * hands focus back to `trigger` unless the click landed on something that takes focus.
 * Click, not pointerdown: the panel sits inline, so closing on press would shift the rows
 * below before the click lands. Another editor opened by that click stays open.
 */
function useCloseOnOutsidePress(
  editor: TopicEditor,
  root: RefObject<HTMLElement | null>,
  trigger: RefObject<HTMLButtonElement | null>,
  setEditor: SetEditor,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a click outside the open editor closes it, like any popover
  useEffect(() => {
    if (editor === null) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node && root.current?.contains(target)) return;
      setEditor((current) => (current === editor ? null : current));
      if (!(target instanceof Element && target.closest(CLICK_FOCUSABLE))) {
        trigger.current?.focus();
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [editor, root, setEditor, trigger]);
}

/** Announced when it fills; kept mounted while empty so screen readers already track it. */
function FieldError({ id, message }: { readonly id: string; readonly message: string | null }) {
  return (
    <p id={id} className="pd-field-error" role="alert">
      {message}
    </p>
  );
}

function closeOnEscape(
  event: ReactKeyboardEvent,
  setEditor: SetEditor,
  trigger: RefObject<HTMLButtonElement | null>,
) {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  setEditor(null);
  trigger.current?.focus();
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

function MoveIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M12 11v5M9.5 13.5 12 16l2.5-2.5" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="m13.5 6.5 4 4" />
    </svg>
  );
}

function MoveTopic({
  thread,
  topic,
  topicNames,
  labels,
  open,
  setEditor,
  onMoveThread,
}: {
  readonly thread: DashboardThread;
  readonly topic: string | null;
  readonly topicNames: readonly string[];
  readonly labels: ProjectDashboardLabels;
  readonly open: boolean;
  readonly setEditor: SetEditor;
  readonly onMoveThread: (threadId: string, topic: string | null) => void;
}) {
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useCloseOnOutsidePress(open ? `move:${thread.threadId}` : null, root, trigger, setEditor);
  const name = fillLabel(labels.moveThreadLabel, "{title}", thread.title);
  function move(next: string | null) {
    if (next !== topic) onMoveThread(thread.threadId, next);
    setDraft("");
    setInvalid(false);
    setEditor(null);
    trigger.current?.focus();
  }
  return (
    <div
      className="pd-move"
      ref={root}
      onKeyDown={(event) => closeOnEscape(event, setEditor, trigger)}
    >
      <button
        ref={trigger}
        type="button"
        className="pd-icon-button pd-quiet"
        aria-expanded={open}
        aria-label={name}
        onClick={() => {
          setInvalid(false);
          setEditor(open ? null : `move:${thread.threadId}`);
        }}
      >
        <MoveIcon />
      </button>
      {open && (
        <div className="pd-move-panel" role="group" aria-label={name}>
          <div className="pd-move-topics">
            {topicNames.map((entry, index) => (
              <button
                key={entry}
                type="button"
                className="pd-chip"
                autoFocus={index === 0}
                dir="auto"
                aria-label={fillLabel(labels.moveToTopicLabel, "{topic}", entry)}
                aria-pressed={entry === topic}
                onClick={() => move(entry)}
              >
                {entry}
              </button>
            ))}
            <button
              type="button"
              className="pd-chip"
              autoFocus={topicNames.length === 0}
              aria-label={fillLabel(labels.moveToTopicLabel, "{topic}", labels.other)}
              aria-pressed={topic === null}
              onClick={() => move(null)}
            >
              {labels.other}
            </button>
          </div>
          <form
            className="pd-rename"
            onSubmit={(event) => {
              event.preventDefault();
              const next = threadTopicInput(draft);
              if (next) return move(next);
              setInvalid(true);
              field.current?.focus();
            }}
          >
            <input
              ref={field}
              value={draft}
              dir="auto"
              maxLength={THREAD_TOPIC_MAX_LENGTH}
              aria-label={labels.newTopic}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? errorId : undefined}
              placeholder={labels.newTopic}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setInvalid(false);
              }}
            />
            <button type="submit" className="pd-text-button">
              {labels.moveThread}
            </button>
            <FieldError id={errorId} message={invalid ? labels.topicNameInvalid : null} />
          </form>
        </div>
      )}
    </div>
  );
}

/** Memoized so the minute tick re-renders only rows whose relative time changed. */
const ThreadRow = memo(function ThreadRow({
  thread,
  topic,
  topicNames,
  mark,
  fresh,
  labels,
  absolute,
  when,
  expanded,
  moving,
  setEditor,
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
  readonly labels: ProjectDashboardLabels;
  readonly absolute: Intl.DateTimeFormat;
  readonly when: string | null;
  readonly expanded: boolean;
  readonly moving: boolean;
  readonly setEditor: SetEditor;
  readonly renderLink: ThreadLink;
  readonly renderThreadPreview?: ((threadId: string) => ReactNode) | undefined;
  readonly onExpandThread?: ((threadId: string, open: boolean) => void) | undefined;
  readonly onMoveThread?: ((threadId: string, topic: string | null) => void) | undefined;
}) {
  const historical = thread.source === "bb";
  const lane = projectThreadLane(thread, mark);
  const dated = Number.isFinite(Date.parse(thread.updatedAt))
    ? absolute.format(Date.parse(thread.updatedAt))
    : thread.updatedAt;
  const status = stateWord(mark, labels) ?? (thread.archivedAt ? null : laneWord(lane, labels));
  const note = noteWord(mark?.note ?? null, labels);
  const canExpand = !historical && !thread.archivedAt && Boolean(renderThreadPreview);
  // Spaces and the comma give screen readers word breaks the hidden spans would otherwise glue.
  const title = (
    <>
      {fresh ? <span className="pd-sr">{labels.updatedSinceVisit}, </span> : null}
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
              {when ? <span className="pd-sr">, {dated}</span> : null}
            </time>{" "}
            {status && (
              <span className="pd-state" data-state={mark?.state ?? lane}>
                {status}
              </span>
            )}{" "}
            {note && <span>{note}</span>}{" "}
            {thread.archivedAt &&
              (historical ? (
                <span>{labels.archived}</span>
              ) : (
                renderLink({ kind: "archive" }, labels.archived, "pd-archive-link")
              ))}
          </span>
        </div>
        {onMoveThread && !historical && (
          <MoveTopic
            thread={thread}
            topic={topic}
            topicNames={topicNames}
            labels={labels}
            open={moving}
            setEditor={setEditor}
            onMoveThread={onMoveThread}
          />
        )}
        {canExpand && (
          <button
            type="button"
            className="pd-expand"
            aria-label={fillLabel(labels.threadDetailsLabel, "{title}", thread.title)}
            aria-expanded={expanded}
            onClick={() => onExpandThread?.(thread.threadId, !expanded)}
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
});

function TopicSection({
  topic,
  threads,
  limit,
  hidden,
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
  editor,
  setEditor,
  renderLink,
  renderThreadPreview,
  onExpandThread,
  onMoveThread,
  onRenameTopic,
  onToggle,
  onShowMore,
}: {
  readonly topic: string | null;
  readonly threads: readonly DashboardThread[];
  readonly limit: number;
  readonly hidden: number;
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
  readonly editor: TopicEditor;
  readonly setEditor: SetEditor;
  readonly renderLink: ThreadLink;
  readonly renderThreadPreview?: ((threadId: string) => ReactNode) | undefined;
  readonly onExpandThread?: ((threadId: string, open: boolean) => void) | undefined;
  readonly onMoveThread?: ((threadId: string, topic: string | null) => void) | undefined;
  readonly onRenameTopic?: ((from: string, to: string) => void) | undefined;
  readonly onToggle: () => void;
  readonly onShowMore: () => void;
}) {
  const name = topic ?? labels.other;
  const renaming = topic !== null && editor === `rename:${topic}`;
  const [draft, setDraft] = useState(topic ?? "");
  const [invalid, setInvalid] = useState(false);
  const nameId = useId();
  const errorId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const revealedFrom = useRef<number | null>(null);
  useCloseOnOutsidePress(renaming ? `rename:${topic}` : null, root, trigger, setEditor);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- when "Show more" revealed the last rows and left, focus moves to the first of them that takes focus, else to the topic
  useEffect(() => {
    const from = revealedFrom.current;
    revealedFrom.current = null;
    if (from === null || hidden > 0) return;
    const revealed = list.current?.querySelector<HTMLElement>(
      `:scope > :nth-child(n + ${from + 1}) :is(a[href], button)`,
    );
    (revealed ?? toggleButton.current)?.focus();
  }, [hidden]);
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
  function finishRename() {
    setEditor(null);
    trigger.current?.focus();
  }
  return (
    <section
      className="pd-topic"
      data-topic-current={current ? "true" : undefined}
      data-topic={topic ?? ""}
    >
      <div
        className="pd-topic-editor"
        ref={root}
        onKeyDown={renaming ? (event) => closeOnEscape(event, setEditor, trigger) : undefined}
      >
        <div className="pd-topic-head">
          <h3>
            <button
              ref={toggleButton}
              type="button"
              className="pd-topic-toggle"
              aria-expanded={open}
              onClick={onToggle}
            >
              <i className="pd-chevron" aria-hidden />
              <span className="pd-topic-name" id={nameId} dir="auto">
                {name}
              </span>
            </button>
          </h3>
          <small className="pd-topic-count">{threads.length.toLocaleString(locale)}</small>
          {topic && onRenameTopic && (
            <button
              ref={trigger}
              type="button"
              className="pd-icon-button pd-quiet"
              aria-expanded={renaming}
              aria-label={fillLabel(labels.renameTopicLabel, "{topic}", topic)}
              onClick={() => {
                setDraft(topic);
                setInvalid(false);
                setEditor(renaming ? null : `rename:${topic}`);
              }}
            >
              <PencilIcon />
            </button>
          )}
        </div>
        {renaming && (
          <form
            className="pd-rename"
            onSubmit={(event) => {
              event.preventDefault();
              const next = threadTopicInput(draft);
              if (next === null) {
                setInvalid(true);
                field.current?.focus();
                return;
              }
              if (topic !== null && next !== topic) onRenameTopic?.(topic, next);
              finishRename();
            }}
          >
            <input
              ref={field}
              autoFocus
              value={draft}
              dir="auto"
              maxLength={THREAD_TOPIC_MAX_LENGTH}
              aria-label={labels.topicName}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? errorId : undefined}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setInvalid(false);
              }}
            />
            <button type="submit" className="pd-text-button">
              {labels.rename}
            </button>
            <button type="button" className="pd-text-button" onClick={finishRename}>
              {labels.cancel}
            </button>
            <FieldError id={errorId} message={invalid ? labels.topicNameInvalid : null} />
          </form>
        )}
      </div>
      {legend.length > 1 && (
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
                <b>{counts[lane].toLocaleString(locale)}</b> {word}
              </span>
            ))}
          </p>
        </>
      )}
      {open && limit > 0 && (
        <ul className="pd-rows pd-thread-list" ref={list}>
          {threads.slice(0, limit).map((thread) => (
            <ThreadRow
              key={thread.threadId}
              thread={thread}
              topic={topic}
              topicNames={topicNames}
              mark={marks?.[thread.threadId]}
              fresh={changedSince(thread.updatedAt, visitedAt)}
              labels={labels}
              absolute={absolute}
              when={formatRelativeActivity(thread.updatedAt, now, relative)}
              expanded={expanded === thread.threadId}
              moving={editor === `move:${thread.threadId}`}
              setEditor={setEditor}
              renderLink={renderLink}
              renderThreadPreview={renderThreadPreview}
              onExpandThread={onExpandThread}
              onMoveThread={onMoveThread}
            />
          ))}
        </ul>
      )}
      {open && hidden > 0 && (
        <button
          type="button"
          className="pd-more"
          aria-describedby={nameId}
          onClick={() => {
            revealedFrom.current = limit;
            onShowMore();
          }}
        >
          {labels.more} <b>{hidden.toLocaleString(locale)}</b>
        </button>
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
  const [toggles, setToggles] = useState(NO_TOPIC_TOGGLES);
  const [editor, setEditor] = useState<TopicEditor>(null);
  const [extraRows, setExtraRows] = useState(NO_EXTRA_TOPIC_ROWS);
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
        toggles,
        extraRows,
        topicFocus,
        lastVisitedAt,
      }),
    [
      extraRows,
      lane,
      lastVisitedAt,
      locale,
      marks,
      query,
      threads,
      toggles,
      topicFocus,
      topicIndex,
    ],
  );
  // A lane or topic left with nothing to show lapses, so it never narrows the list again unasked.
  if (lane !== model.visibleLane) setLane(model.visibleLane);
  if (topicFocus !== model.focused) setTopicFocus(model.focused);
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
                  {label} <b>{model.laneCounts[id].toLocaleString(locale)}</b>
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
                    aria-pressed={model.focused === item.topic}
                    onClick={() => chooseTopic(item.topic)}
                  >
                    <span dir="auto">{name}</span> <b>{item.count.toLocaleString(locale)}</b>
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
                  current={model.focused !== undefined}
                  editor={editor}
                  setEditor={setEditor}
                  renderLink={renderLink}
                  renderThreadPreview={renderThreadPreview}
                  onExpandThread={toggle}
                  onMoveThread={onMoveThread}
                  onRenameTopic={onRenameTopic}
                  onToggle={() =>
                    setToggles(
                      toggleTopicSection(toggles, model.filterKey, section.key, !section.open),
                    )
                  }
                  onShowMore={() => setExtraRows(showMoreTopicRows(extraRows, section.key))}
                />
              ))
            ) : (
              <p className="pd-empty">{threads.length ? labels.noMatches : labels.noThreads}</p>
            )}
          </div>
        </div>
      )}
      {!threads.length && <p className="pd-empty">{labels.noThreads}</p>}
    </section>
  );
}
