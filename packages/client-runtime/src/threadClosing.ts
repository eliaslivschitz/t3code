import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import { THREAD_PAGE_REQUEST_ID_PREFIX } from "@t3tools/contracts/threadPage";
import * as DateTime from "effect/DateTime";
import { msg, part, plural, type M } from "gt-i18n";

import {
  terminalRunStatus,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type ThreadStructure,
} from "./state/models.ts";
import { presentPendingBackgroundWork } from "./state/threadExecution.ts";

/** Where the reader answers a wait, or clears what holds the thread open. */
export type ThreadPlace =
  /** `itemId` names a card in the conversation; null is its live end, above the message box. */
  | { readonly kind: "chat"; readonly itemId: string | null }
  | { readonly kind: "page" }
  | { readonly kind: "changes" }
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

export type ThreadWaitKind =
  | "approval"
  | "question"
  | "secret"
  | "link"
  | "page"
  | "subagent"
  | "guest"
  | "background";

export interface ThreadWait {
  readonly id: string;
  readonly kind: ThreadWaitKind;
  readonly text: string;
  readonly detail: string;
  readonly place: ThreadPlace;
}

const CHAT_END: ThreadPlace = { kind: "chat", itemId: null };

/** Everything in the thread that only its user can answer. */
export function threadWaits(
  input: {
    readonly thread: ThreadStructure;
    readonly shell: EnvironmentThreadShell | null;
    /** The subagents and side chats that ask the user; see `childThreadInputsAtom`. */
    readonly children: ReadonlyArray<EnvironmentThreadShell>;
    /** All the questions the thread's page still asks, also those the chat asks too; null is not read yet. */
    readonly pageQuestions: number | null;
  },
  m: M,
  locale: string | undefined,
): ReadonlyArray<ThreadWait> {
  const { thread, shell } = input;
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  const detail = (label: string, at: DateTime.Utc) =>
    `${label} · ${format.format(DateTime.toEpochMillis(at))}`;
  const waits: ThreadWait[] = [];
  const requests = new Map(
    thread.runtimeRequests.map((request) => [request.id as string, request]),
  );
  // The one request or card the server still waits for, also in history this client has not loaded.
  const named = shell?.source.pendingRuntimeRequest ?? null;
  const namedId: string | undefined = named?.id;
  const settled = new Set<string>();
  const shown = new Set<string>();
  const liveRuns = new Set(
    thread.runs.filter((run) => !terminalRunStatus(run.status)).map((run) => run.id),
  );
  const answeredSince = (at: DateTime.Utc) => {
    const asked = DateTime.toEpochMillis(at);
    const wrote = shell?.latestUserAuthoredMessageAt;
    return (
      (wrote != null && Date.parse(wrote) > asked) ||
      thread.runs.some(
        (run) => run.status === "completed" && DateTime.toEpochMillis(run.requestedAt) > asked,
      )
    );
  };
  let askedForPage = 0;
  for (const { item, visibility } of thread.visibleTurnItems) {
    if (visibility !== "local" || item.type === "assistant_message" || item.type === "reasoning")
      continue;
    const at = item.startedAt ?? item.updatedAt;
    if (item.type === "approval_request" && requests.get(item.requestId)?.status === "pending") {
      shown.add(item.requestId);
      waits.push({
        id: item.requestId,
        kind: "approval",
        text: item.prompt ?? item.reason ?? item.title ?? item.requestKind,
        detail: detail(m(msg`Approval`), at),
        place: CHAT_END,
      });
    } else if (
      item.type === "user_input_request" &&
      requests.get(item.requestId)?.status === "pending"
    ) {
      shown.add(item.requestId);
      if (item.requestId.startsWith(THREAD_PAGE_REQUEST_ID_PREFIX))
        askedForPage += item.questions.length;
      for (const question of item.questions)
        waits.push({
          id: `${item.requestId}:${question.id}`,
          kind: "question",
          text: question.question,
          detail: detail(m(msg`Question`), at),
          place: CHAT_END,
        });
    } else if (item.type === "secret_request") {
      if (item.secretStatus !== "pending") settled.add(item.id);
      if (settled.has(item.id)) continue;
      if (namedId !== item.id && (item.runId === null || !liveRuns.has(item.runId))) continue;
      shown.add(item.id);
      waits.push({
        id: item.id,
        kind: "secret",
        text: item.label,
        detail: detail(m(msg`Secret`), at),
        // Its card is drawn at the end for as long as it waits.
        place: CHAT_END,
      });
    } else if (item.type === "link_request") {
      if (item.linkStatus !== "pending") settled.add(item.id);
      if (settled.has(item.id)) continue;
      // As on the server: writing again, or a later run, moves past the card.
      if (namedId !== item.id && answeredSince(at)) continue;
      shown.add(item.id);
      waits.push({
        id: item.id,
        kind: "link",
        text: item.reason || (item.url ?? m(msg`Link a machine`)),
        detail: detail(m(msg`Link request`), at),
        place: { kind: "chat", itemId: item.id },
      });
    }
  }
  const unshown = [
    ...thread.runtimeRequests.filter((request) => request.status === "pending"),
    ...(named !== null && !requests.has(named.id) && !settled.has(named.id) ? [named] : []),
  ].filter((request) => !shown.has(request.id));
  for (const request of unshown) {
    const question = request.kind === "user_input";
    waits.push({
      id: request.id,
      kind: question ? "question" : "approval",
      text: question ? m(msg`A question in the chat`) : m(msg`An approval in the chat`),
      detail: detail(question ? m(msg`Question`) : m(msg`Approval`), request.createdAt),
      place:
        "userOnly" in request && request.userOnly === true
          ? { kind: "chat", itemId: request.id }
          : CHAT_END,
    });
  }
  const background = presentPendingBackgroundWork(shell?.pendingBackgroundTasks ?? [], m);
  for (const task of background?.items ?? [])
    if (task.needsUserAction)
      waits.push({
        id: `background:${task.taskId}`,
        kind: "background",
        text: task.label,
        detail: m(msg`Only you can finish this`),
        place: CHAT_END,
      });
  const pageOnly = Math.max(0, (input.pageQuestions ?? 0) - askedForPage);
  if (pageOnly > 0)
    waits.push({
      id: "page",
      kind: "page",
      text: m(
        msg`${plural(
          { count: pageOnly },
          {
            one: part`${{ count: pageOnly }} open choice`,
            other: part`${{ count: pageOnly }} open choices`,
          },
        )}`,
      ),
      detail: m(msg`Thread page`),
      place: { kind: "page" },
    });
  for (const child of input.children)
    waits.push({
      id: `thread:${child.environmentId}:${child.id}`,
      kind: "subagent",
      text: child.title,
      detail: `${
        child.lineage.sideChat === true ? m(msg`Side chat`) : m(msg`Subagent`)
      } · ${child.hasPendingApprovals ? m(msg`Approval`) : m(msg`Question`)}`,
      place: { kind: "thread", environmentId: child.environmentId, threadId: child.id },
    });
  const share = thread.thread.guestShare;
  const guests = (share?.messages ?? []).filter((message) => message.status === "pending");
  for (const message of guests)
    waits.push({
      id: `guest:${message.id}`,
      kind: "guest",
      text: message.text || (message.attachments?.[0]?.name ?? m(msg`Guest message`)),
      detail: `${m(msg`Guest`)}${share?.guestName ? ` · ${share.guestName}` : ""}`,
      place: CHAT_END,
    });
  if (guests.length === 0 && (shell?.pendingGuestMessageCount ?? 0) > 0)
    waits.push({
      id: "guest",
      kind: "guest",
      text: m(msg`Guest message`),
      detail: m(msg`Guest`),
      place: CHAT_END,
    });
  return waits;
}

export interface ThreadCloseCheck {
  readonly id: "waiting" | "work" | "files" | "branch";
  readonly label: string;
  readonly text: string;
  /** `unknown` is never good news: nothing was checked. */
  readonly state: "blocked" | "clear" | "unknown";
  readonly place: ThreadPlace | null;
}

/** What still holds the thread open, out of a closed list; what is not known says so. */
export function threadCloseChecks(
  input: {
    readonly waits: ReadonlyArray<ThreadWait>;
    /** As in `threadWaits`. */
    readonly pageQuestions: number | null;
    readonly shell: EnvironmentThreadShell | null;
    /** The client shows its last copy, so nothing in it is known to be current. */
    readonly cached: boolean;
    /** Git's status of the thread's own worktree; null until it is read. */
    readonly git: VcsStatusResult | null;
  },
  m: M,
) {
  const { waits, cached, git } = input;
  const shell = cached ? null : input.shell;
  const unchecked = { text: m(msg`Not checked`), state: "unknown", place: null } as const;
  const own = (shell ?? input.shell)?.worktreePath != null;
  const shared = { ...unchecked, text: m(msg`Not checked: shared folder`) };
  const repo = shell !== null && own && git?.isRepo === true ? git : null;
  const changes = { kind: "changes" } as const;

  const waiting =
    waits.length > 0
      ? ({ text: String(waits.length), state: "blocked", place: waits[0]!.place } as const)
      : shell === null || input.pageQuestions === null
        ? unchecked
        : ({ text: m(msg`Nothing`), state: "clear", place: null } as const);

  const tasks = (shell?.pendingBackgroundTasks ?? []).filter((task) => !task.needsUserAction);
  const background = presentPendingBackgroundWork(tasks, m);
  const busy =
    threadRuntimeIsActive(shell?.runtime) || shell?.remoteWork === "working"
      ? m(msg`Working`)
      : shell?.remoteWork === "waiting"
        ? m(msg`Waiting on a thread`)
        : (background?.title ?? null);
  const work =
    shell === null || shell.remoteWork === "cached"
      ? unchecked
      : busy !== null
        ? ({ text: busy, state: "blocked", place: CHAT_END } as const)
        : ({ text: m(msg`Nothing running`), state: "clear", place: null } as const);

  const changed = repo?.workingTree.fileCount ?? repo?.workingTree.files.length ?? 0;
  const files =
    repo === null
      ? own || shell === null
        ? unchecked
        : shared
      : repo.hasWorkingTreeChanges
        ? ({
            text: m(
              msg`${plural(
                { count: changed },
                {
                  one: part`${{ count: changed }} file not committed`,
                  other: part`${{ count: changed }} files not committed`,
                },
              )}`,
            ),
            state: "blocked",
            place: changes,
          } as const)
        : ({ text: m(msg`All committed`), state: "clear", place: null } as const);

  // A detached commit, or a default branch nothing is compared with, counts as 0 without a check.
  const ahead =
    repo === null || repo.refName === null
      ? undefined
      : !repo.isDefaultRef
        ? repo.aheadOfDefaultCount
        : repo.hasUpstream
          ? repo.aheadCount
          : undefined;
  const branch =
    repo === null || ahead === undefined
      ? own || shell === null
        ? unchecked
        : shared
      : ahead > 0
        ? ({
            text: repo.isDefaultRef
              ? m(
                  msg`${plural(
                    { count: ahead },
                    {
                      one: part`${{ count: ahead }} commit not pushed`,
                      other: part`${{ count: ahead }} commits not pushed`,
                    },
                  )}`,
                )
              : m(
                  msg`${plural(
                    { count: ahead },
                    {
                      one: part`${{ count: ahead }} commit not merged`,
                      other: part`${{ count: ahead }} commits not merged`,
                    },
                  )}`,
                ),
            state: "blocked",
            place: changes,
          } as const)
        : ({ text: m(msg`Nothing left to merge`), state: "clear", place: null } as const);

  const checks: ReadonlyArray<ThreadCloseCheck> = [
    { id: "waiting", label: m(msg`Needs input`), ...waiting },
    { id: "work", label: m(msg`Running work`), ...work },
    { id: "files", label: m(msg`Files`), ...files },
    { id: "branch", label: m(msg`Branch`), ...branch },
  ];
  const state = checks.some((check) => check.state === "blocked")
    ? "blocked"
    : checks.some((check) => check.state === "unknown")
      ? "unknown"
      : "clear";
  return {
    checks,
    state,
    title: m(msg`Ready to settle?`),
    verdict:
      state === "blocked"
        ? m(msg`Not yet`)
        : state === "clear"
          ? m(msg`Yes`)
          : m(msg`Nothing open found`),
  } as const;
}
