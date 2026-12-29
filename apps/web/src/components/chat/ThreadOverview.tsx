import {
  overviewCopy,
  overviewMessage,
  toggleOverviewAction,
  overviewHistory,
  overviewPage,
  threadOverview,
  threadWorkTree,
} from "@t3tools/client-runtime/thread-overview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import {
  RefreshCwIcon,
  BotIcon,
  GraduationCapIcon,
  WorkflowIcon,
  GitForkIcon,
  SendIcon,
  ClipboardCheckIcon,
  ShieldAlertIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CheckCircle2Icon,
  CircleIcon,
  CircleDotIcon,
  WrenchIcon,
  FilesIcon,
  BookOpenIcon,
  AlertTriangleIcon,
  MessageSquareIcon,
  CircleHelpIcon,
  ListChecksIcon,
  ArrowUpRightIcon,
  CheckIcon,
  PanelsTopLeftIcon,
  ListTodoIcon,
  RouteIcon,
  TelescopeIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { ThreadResponseTimes } from "./ThreadResponseTimes";
import { ThreadStatistics } from "./ThreadStatistics";
import { useSideChat } from "./useSideChat";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  useQuietThreadProjection,
  useThreadHistory,
  useQuietThreadShell,
  useThreadStatus,
} from "../../state/entities";
import { ThreadWorkTreeView } from "./ThreadWorkTreeView";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useBeadsPrimary } from "../beads/BeadsThreadControl";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const icons = {
  waiting: CircleHelpIcon,
  tasks: ListChecksIcon,
  messages: MessageSquareIcon,
  tools: WrenchIcon,
  files: FilesIcon,
  skills: BookOpenIcon,
  failures: AlertTriangleIcon,
};
const actions = [
  PanelsTopLeftIcon,
  RouteIcon,
  BookOpenIcon,
  ListTodoIcon,
  TelescopeIcon,
  GraduationCapIcon,
  WorkflowIcon,
  GitForkIcon,
  SendIcon,
  ClipboardCheckIcon,
  ShieldAlertIcon,
];
export function ThreadOverview({
  threadRef,
  terminalMenu,
  reload,
}: {
  threadRef: ScopedThreadRef;
  terminalMenu?: ReactNode;
  reload?: () => void;
}) {
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const history = useThreadHistory(threadRef);
  const gt = useGT();
  const [selected, setSelected] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);

  const beads = useBeadsPrimary(
    threadRef.environmentId,
    projection?.thread.projectId ?? null,
    threadRef.threadId,
    true,
  );
  const m = useMessages();
  const locale = useFormattingLocale();
  const copy = overviewCopy(m);
  const shell = useQuietThreadShell(threadRef);
  const cached = useThreadStatus(threadRef) !== "live";
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [sendError, setSendError] = useState("");
  const sideChat = useSideChat({
    threadRef,
    readSettings: () => ({
      runtimeMode: shell?.runtimeMode ?? "approval-required",
      modelSelection: shell?.modelSelection,
    }),
    onError: setSendError,
  });
  const send = () => {
    const message = overviewMessage(threadRef.threadId, selected, copy.actions);
    if (!shell || !message || sending) return;
    setSending(true);
    setSendError("");
    void sideChat
      .open(message)
      .then((ok) => {
        if (ok) {
          setSelected([]);
          setSent(true);
        }
      })
      .finally(() => {
        setSending(false);
      });
  };

  const [sectionId, setSectionId] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(20);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useAtomCommand(threadEnvironment.loadEarlierHistory);
  const data = projection ? threadOverview(projection, m, locale) : null;
  if (!data || !projection) return null;
  const { section, rows, more } = overviewPage(data, sectionId, search, limit);
  const requests = overviewHistory(history, data.anchors);
  const select = (id: string) => {
    setSectionId(id);
    setSearch("");
    setLimit(20);
  };
  const loadMore = () => {
    setLoading(true);
    void Promise.all(
      requests.map((request) =>
        load({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, ...request },
        }),
      ),
    )
      .then((results) => {
        setFailed(results.some((r) => r._tag === "Failure" || r.value._tag === "error"));
      })
      .finally(() => {
        setLoading(false);
      });
  };

  return (
    <div key={sectionId} className="h-full scrollbar-gutter-both overflow-y-auto text-sm">
      <div className="mx-auto flex max-w-xl flex-col gap-5 px-4 pt-4 pb-8">
        <header className="flex items-center gap-2">
          {sectionId && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={copy.title}
              onClick={() => select("")}
            >
              <ChevronLeftIcon />
            </Button>
          )}
          <h2 className="flex-1 text-base font-semibold tracking-tight">
            {sectionId ? section.label : copy.title}
          </h2>
          {terminalMenu}
          {reload && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Reload thread page`}
              onClick={reload}
            >
              <RefreshCwIcon />
            </Button>
          )}
        </header>
        {!sectionId && <ThreadStatistics threadRef={threadRef} />}
        {!sectionId && <ThreadResponseTimes threadRef={threadRef} />}
        {requests.length > 0 && (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            {copy.partial}
            <Button
              size="sm"
              variant="outline"
              disabled={loading || history.loading}
              onClick={() => void loadMore()}
            >
              {failed || history.error ? copy.retry : copy.load}
            </Button>
          </div>
        )}

        {!sectionId ? (
          <>
            <ThreadWorkTreeView
              tree={threadWorkTree(projection, m, locale, requests.length > 0, shell, cached)}
            />
            <section className="rounded-2xl bg-muted/50 p-3">
              <h3 className="mb-3 flex items-center gap-2 px-1 font-medium">
                <BotIcon className="size-4 text-primary" />
                {copy.heading}
              </h3>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-1.5">
                {copy.actions.map((action, i) => {
                  const active = selected.includes(action.id);
                  if (i >= 8 && !showAll && !active) return null;
                  const Icon = actions[i] ?? BotIcon;
                  return (
                    <button
                      key={action.id}
                      type="button"
                      aria-pressed={active}
                      disabled={sending}
                      onClick={() => {
                        setSent(false);
                        setSelected((current) => toggleOverviewAction(current, action.id));
                      }}
                      className="flex min-h-11 items-center gap-2 rounded-lg border border-transparent bg-background/80 px-2.5 py-2 text-start text-xs font-medium hover:border-border aria-pressed:border-primary/40 aria-pressed:bg-primary/10 aria-pressed:text-primary"
                    >
                      {active ? (
                        <CheckIcon className="size-4 shrink-0" />
                      ) : (
                        <Icon className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      {action.label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={showAll}
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? copy.less : copy.more}
                </Button>
                <Button
                  size="sm"
                  disabled={sending || !shell || !selected.length}
                  onClick={() => void send()}
                >
                  {sent ? <CheckIcon /> : <ArrowUpRightIcon />}
                  {copy.send}
                  {selected.length ? " · " + selected.length : ""}
                </Button>
              </div>
              {sendError && (
                <p role="alert" className="text-sm text-destructive">
                  {sendError}
                </p>
              )}
            </section>
            {beads}
            {data.previews.map((group) => {
              const Icon = icons[group.id];
              return (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => select(group.id)}
                  className={
                    group.id === "waiting"
                      ? "group rounded-xl bg-warning/10 p-3 text-start hover:bg-warning/15"
                      : "group -mx-2 rounded-xl px-2 py-1 text-start hover:bg-muted/50"
                  }
                >
                  <span className="flex items-center gap-2 font-medium">
                    <Icon
                      className={
                        group.id === "waiting"
                          ? "size-4 text-warning"
                          : "size-4 text-muted-foreground"
                      }
                    />
                    {group.label}
                    <span className="ms-auto text-xs text-muted-foreground tabular-nums">
                      {group.id === "tasks" ? data.done + " / " : ""}
                      {group.rows.length}
                    </span>
                    <ChevronRightIcon className="size-4 text-muted-foreground group-hover:text-foreground" />
                  </span>
                  {group.id === "tasks" && (
                    <span className="mt-3 mb-4 block h-1 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-primary"
                        style={{ width: (100 * data.done) / group.rows.length + "%" }}
                      />
                    </span>
                  )}
                  {group.rows.slice(0, group.id === "tasks" ? 3 : 1).map((row) => (
                    <span key={row.id} dir="auto" className="mt-2 flex items-start gap-2.5">
                      {row.running ? (
                        <CircleDotIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                      ) : row.done === true ? (
                        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                      ) : row.done === false ? (
                        <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      ) : null}
                      <span
                        className={
                          row.done
                            ? "line-clamp-2 flex-1 text-start leading-relaxed text-muted-foreground line-through"
                            : "line-clamp-3 flex-1 text-start leading-relaxed [overflow-wrap:anywhere]"
                        }
                      >
                        {row.text}
                      </span>
                    </span>
                  ))}
                  {group.id === "messages" && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {group.rows[0]?.detail}
                    </span>
                  )}
                </button>
              );
            })}
            {data.links.length > 0 && (
              <nav className="divide-y divide-border/60 border-y border-border/60">
                {data.links.map((group) => {
                  const Icon = icons[group.id];
                  return (
                    <button
                      type="button"
                      key={group.id}
                      onClick={() => select(group.id)}
                      className="flex min-h-11 w-full items-center gap-3 text-start hover:text-primary"
                    >
                      <Icon className="size-4 text-muted-foreground" />
                      {group.label}
                      <span className="ms-auto text-xs text-muted-foreground tabular-nums">
                        {group.rows.length}
                      </span>
                      <ChevronRightIcon className="size-4 text-muted-foreground" />
                    </button>
                  );
                })}
              </nav>
            )}
          </>
        ) : (
          <>
            <Input
              type="search"
              aria-label={copy.search}
              placeholder={copy.search}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setLimit(20);
              }}
            />
            <ul className="divide-y divide-border/60">
              {rows.map((row) => (
                <li key={row.key}>
                  <details className="group py-3">
                    <summary
                      dir="auto"
                      className="flex cursor-pointer list-none items-start gap-2.5 [&::-webkit-details-marker]:hidden"
                    >
                      {row.running ? (
                        <CircleDotIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                      ) : row.done === true ? (
                        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                      ) : row.done === false ? (
                        <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      ) : null}
                      <span className="line-clamp-3 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] group-open:line-clamp-none">
                        {row.text}
                      </span>
                      {row.count && (
                        <span className="text-xs text-muted-foreground">{row.count}</span>
                      )}
                      <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
                    </summary>
                    <p
                      dir="auto"
                      className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
                    >
                      {row.detail}
                    </p>
                  </details>
                </li>
              ))}
            </ul>
            {!rows.length && <p className="text-center text-muted-foreground">{copy.empty}</p>}
            {more && (
              <Button variant="outline" onClick={() => setLimit(limit + 20)}>
                {copy.more}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
