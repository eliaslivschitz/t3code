import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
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
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useChildThreadInputs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useCachedThreadPageState } from "../../state/threadPageCache";
import { vcsEnvironment } from "../../state/vcs";
import { useThreadListActions } from "../home/useThreadListActions";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

const waitIcons = {
  approval: "exclamationmark.shield",
  question: "questionmark.bubble",
  secret: "key",
  link: "link",
  page: "doc.text",
  subagent: "robot",
  guest: "person.crop.circle",
  background: "person.badge.clock",
} as const;
const checkIcons = {
  blocked: { name: "exclamationmark.circle", tint: "accent-warning-foreground" },
  clear: { name: "checkmark.circle", tint: "accent-icon" },
  unknown: { name: "circle.dashed", tint: "accent-icon-subtle" },
} as const;
const SHOWN_WAITS = 5;

/** What waits for the reader and what still holds the thread open, each a way to its place. */
export function ThreadClosing(props: {
  readonly threadRef: ScopedThreadRef;
  readonly thread: ThreadStructure;
  readonly shell: EnvironmentThreadShell | null;
  readonly cached: boolean;
  readonly copy: ReturnType<typeof overviewCopy>;
  readonly onShowChat: () => void;
  /** Missing while the thread has no page of its own. */
  readonly onOpenPage: (() => void) | undefined;
}) {
  const { threadRef, thread, shell, cached, copy, onShowChat, onOpenPage } = props;
  const { environmentId, threadId } = threadRef;
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation();
  const openLinkedThread = useOpenLinkedThread();
  const { settleThread, unsettleThread } = useThreadListActions();
  const canSettle = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canAnswerPage = useAtomValue(
    serverEnvironment.threadPageInteract.permissionAtom(environmentId),
  );
  const openQuestions = useCachedThreadPageState(threadRef)?.openQuestions;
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
    if (place.kind === "thread") openLinkedThread(place);
    else if (place.kind === "page") onOpenPage?.();
    else if (place.kind === "changes") {
      navigation.navigate("ThreadReview", { environmentId, threadId });
    } else {
      requestThreadMessageJump(
        scopedThreadKey(environmentId, threadId),
        place.itemId === null ? THREAD_END : MessageId.make(place.itemId),
      );
      onShowChat();
    }
  };
  const settled = shell?.settledOverride === "settled";
  const settleDisabled = !canSettle || cached;

  return (
    <>
      {waits.length > 0 && (
        <View className="gap-2 rounded-2xl bg-warning p-3">
          <View className="flex-row items-center gap-2 px-1">
            <SymbolView
              name="questionmark.bubble"
              size={18}
              tintColorClassName="accent-warning-foreground"
              type="monochrome"
            />
            <Text className="flex-1 font-t3-bold text-base text-foreground">{copy.waiting}</Text>
            <Text className="text-sm text-foreground-muted">{waits.length}</Text>
          </View>
          {waits.slice(0, all ? undefined : SHOWN_WAITS).map((wait) => (
            <Pressable
              key={wait.id}
              accessibilityRole="button"
              accessibilityLabel={`${wait.text}, ${wait.detail}`}
              onPress={() => openPlace(wait.place)}
              className="min-h-12 flex-row items-center gap-3 rounded-xl bg-sheet px-3 py-2 active:opacity-70"
            >
              <SymbolView
                name={waitIcons[wait.kind]}
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
              <View className="flex-1">
                <Text numberOfLines={2} className="text-base text-foreground">
                  {wait.text}
                </Text>
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  {wait.detail}
                </Text>
              </View>
              <SymbolView
                name="arrow.up.right"
                size={16}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
            </Pressable>
          ))}
          {waits.length > SHOWN_WAITS && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: all }}
              className="min-h-11 justify-center px-2"
              onPress={() => setAll(!all)}
            >
              <Text className="text-sm text-foreground">{all ? copy.less : copy.more}</Text>
            </Pressable>
          )}
        </View>
      )}
      {shell !== null && threadIsTriaged(shell) && (
        <View className="gap-3 rounded-2xl bg-subtle p-3">
          <View className="min-h-11 flex-row items-center gap-2 px-1">
            <View className="flex-1">
              <Text className="font-t3-bold text-base text-foreground">{closing.title}</Text>
              <Text className="text-sm text-foreground-muted">
                {settled ? copy.settled : closing.verdict}
              </Text>
            </View>
            {(settled || closing.state !== "blocked") && (
              <Pressable
                accessibilityRole="button"
                disabled={settleDisabled}
                accessibilityState={{ disabled: settleDisabled }}
                onPress={() => void (settled ? unsettleThread(shell) : settleThread(shell))}
                className={
                  settled || settleDisabled
                    ? "min-h-11 flex-row items-center justify-center gap-2 rounded-xl bg-sheet px-4 active:opacity-70"
                    : "min-h-11 flex-row items-center justify-center gap-2 rounded-xl bg-primary px-4 active:opacity-70"
                }
              >
                <SymbolView
                  name={settled ? "arrow.uturn.backward" : "checkmark"}
                  size={16}
                  tintColorClassName={
                    settled || settleDisabled ? "accent-icon" : "accent-primary-foreground"
                  }
                  type="monochrome"
                />
                <Text
                  className={
                    settled || settleDisabled
                      ? "font-t3-bold text-sm text-foreground"
                      : "font-t3-bold text-sm text-primary-foreground"
                  }
                >
                  {settled ? copy.unsettle : copy.settle}
                </Text>
              </Pressable>
            )}
          </View>
          <View className="flex-row flex-wrap gap-2">
            {closing.checks.map(({ id, label, text, state, place }) => {
              const icon = checkIcons[state];
              return (
                <Pressable
                  key={id}
                  accessibilityRole={place === null ? "text" : "button"}
                  accessibilityLabel={`${label}: ${text}`}
                  disabled={place === null}
                  onPress={() => place !== null && openPlace(place)}
                  className="min-h-12 min-w-[45%] flex-1 flex-row items-center gap-2 rounded-xl bg-sheet p-2 active:opacity-70"
                >
                  <SymbolView
                    name={icon.name}
                    size={18}
                    tintColorClassName={icon.tint}
                    type="monochrome"
                  />
                  <View className="flex-1">
                    <Text numberOfLines={1} className="text-xs text-foreground-muted">
                      {label}
                    </Text>
                    <Text numberOfLines={2} className="text-sm text-foreground">
                      {text}
                    </Text>
                  </View>
                  {place !== null && (
                    <SymbolView
                      name="arrow.up.right"
                      size={14}
                      tintColorClassName="accent-icon-subtle"
                      type="monochrome"
                    />
                  )}
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </>
  );
}
