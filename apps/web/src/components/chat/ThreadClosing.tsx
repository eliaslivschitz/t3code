import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadIsTriaged } from "@t3tools/client-runtime/state/thread-list";
import { requestThreadMessageJump, THREAD_END } from "@t3tools/client-runtime/thread-message-jump";
import {
  threadCloseChecks,
  threadWaits,
  type overviewCopy,
  type ThreadPlace,
} from "@t3tools/client-runtime/thread-overview";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  HandIcon,
  KeyRoundIcon,
  LayoutTemplateIcon,
  Link2Icon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  Undo2Icon,
  UserRoundIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { openSideThread } from "../../lib/sideChatPane";
import { useRightPanelStore } from "../../rightPanelStore";
import { settleAndAdvance } from "../../settleAndAdvance";
import { useChildThreadInputs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { vcsEnvironment } from "../../state/vcs";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useThreadPageQuestionsStore } from "./useThreadPage";

const waitIcons = {
  approval: ShieldQuestionIcon,
  question: MessageCircleQuestionIcon,
  secret: KeyRoundIcon,
  link: Link2Icon,
  page: LayoutTemplateIcon,
  subagent: BotIcon,
  guest: UserRoundIcon,
  background: HandIcon,
};
const checkIcons = {
  blocked: <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />,
  clear: <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />,
  unknown: <CircleDashedIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
};
const SHOWN_WAITS = 5;

/** What waits for the reader and what still holds the thread open, each a way to its place. */
export function ThreadClosing(props: {
  readonly threadRef: ScopedThreadRef;
  readonly thread: ThreadStructure;
  readonly shell: EnvironmentThreadShell | null;
  readonly cached: boolean;
  readonly copy: ReturnType<typeof overviewCopy>;
  /** Missing while the thread has no page of its own. */
  readonly onOpenPage: (() => void) | undefined;
}) {
  const { threadRef, thread, shell, cached, copy, onOpenPage } = props;
  const { environmentId } = threadRef;
  const threadKey = scopedThreadKey(threadRef);
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const { settleThread, unsettleThread } = useThreadActions();
  const canSettle = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canAnswerPage = useAtomValue(
    serverEnvironment.threadPageInteract.permissionAtom(environmentId),
  );
  const openQuestions = useThreadPageQuestionsStore((state) => state[threadKey]);
  const children = useChildThreadInputs(threadRef);
  const worktree = shell?.worktreePath ?? null;
  const git = useEnvironmentQuery(
    worktree === null ? null : vcsEnvironment.status({ environmentId, input: { cwd: worktree } }),
  ).data;
  const [all, setAll] = useState(false);
  const pageQuestions = onOpenPage && canAnswerPage ? (openQuestions ?? null) : 0;
  const waits = threadWaits({ thread, shell, children, pageQuestions }, m, locale);
  const closing = threadCloseChecks({ waits, pageQuestions, shell, cached, git }, m);

  const openPlace = (place: ThreadPlace) => {
    if (place.kind === "chat") {
      requestThreadMessageJump(
        threadKey,
        place.itemId === null ? THREAD_END : MessageId.make(place.itemId),
      );
    } else if (place.kind === "page") onOpenPage?.();
    else if (place.kind === "changes") useRightPanelStore.getState().open(threadRef, "diff");
  };
  const placeProps = (place: ThreadPlace) =>
    place.kind === "thread"
      ? trigger((intent) =>
          openSideThread({
            threadRef: place,
            panelRef: threadRef,
            intent,
            navigate: (ref) =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(ref),
              }),
          }),
        )
      : { onClick: () => openPlace(place) };
  const settled = shell?.settledOverride === "settled";
  const toggleSettled = async () => {
    if (!settled && settleAndAdvance(threadRef)) return;
    const result = await (settled ? unsettleThread(threadRef) : settleThread(threadRef));
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const description = thrownErrorMessage(squashAtomCommandFailure(result), m);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: settled ? copy.unsettleFailed : copy.settleFailed,
        ...(description ? { description } : {}),
      }),
    );
  };

  return (
    <>
      {waits.length > 0 && (
        <section className="rounded-2xl bg-warning/10 p-3">
          <h3 className="mb-2 flex items-center gap-2 px-1 font-medium">
            <CircleHelpIcon className="size-4 text-warning" />
            {copy.waiting}
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">
              {waits.length}
            </span>
          </h3>
          <ul className="flex flex-col gap-1.5">
            {waits.slice(0, all ? undefined : SHOWN_WAITS).map((wait) => {
              const Icon = waitIcons[wait.kind];
              return (
                <li key={wait.id}>
                  <button
                    type="button"
                    {...placeProps(wait.place)}
                    className="group flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-transparent bg-background/80 px-2.5 py-2 text-start hover:border-border"
                  >
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span dir="auto" className="line-clamp-2 text-start wrap-anywhere">
                        {wait.text}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {wait.detail}
                      </span>
                    </span>
                    <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
          {waits.length > SHOWN_WAITS && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? copy.less : copy.more}
            </Button>
          )}
        </section>
      )}
      {shell !== null && threadIsTriaged(shell) && (
        <section className="rounded-2xl bg-muted/50 p-3">
          <div className="mb-2.5 flex min-h-7 flex-wrap items-center gap-2 px-1">
            <h3 className="font-medium">{closing.title}</h3>
            <Badge
              variant={
                settled
                  ? "secondary"
                  : closing.state === "blocked"
                    ? "warning"
                    : closing.state === "clear"
                      ? "success"
                      : "secondary"
              }
            >
              {settled ? copy.settled : closing.verdict}
            </Badge>
            {(settled || closing.state !== "blocked") && (
              <Button
                size="sm"
                variant={settled ? "outline" : "default"}
                className="ms-auto"
                disabled={!canSettle || cached}
                onClick={() => void toggleSettled()}
              >
                {settled ? <Undo2Icon /> : <CheckIcon />}
                {settled ? copy.unsettle : copy.settle}
              </Button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {closing.checks.map((check) => (
              <CheckCell
                key={check.id}
                label={check.label}
                text={check.text}
                icon={checkIcons[check.state]}
                place={check.place === null ? undefined : placeProps(check.place)}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function CheckCell(props: {
  readonly label: string;
  readonly text: string;
  readonly icon: ReactNode;
  readonly place: object | undefined;
}) {
  const content = (
    <>
      {props.icon}
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-muted-foreground">{props.label}</span>
        <span dir="auto" className="line-clamp-2 text-start text-xs font-medium wrap-anywhere">
          {props.text}
        </span>
      </span>
    </>
  );
  return props.place ? (
    <button
      type="button"
      {...props.place}
      className="flex min-h-11 items-start gap-2 rounded-lg border border-transparent bg-background/80 px-2.5 py-2 text-start hover:border-border"
    >
      {content}
      <ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
    </button>
  ) : (
    <div className="flex min-h-11 items-start gap-2 rounded-lg bg-background/40 px-2.5 py-2">
      {content}
    </div>
  );
}
