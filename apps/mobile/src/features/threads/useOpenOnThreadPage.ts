import { useIsFocused, useNavigation, useRoute } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { use, useEffect, useEffectEvent } from "react";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useEnvironmentServerConfig, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

// Kept per route, not per mount: the thread screen remounts its content while it waits on data.
const openedThreadByRoute = new Map<string, string>();

/**
 * Opens the page of a page-first thread, once per open, unless the thread waits on the reader;
 * Back returns to the chat. `thread` is null until it loads.
 */
export function useOpenOnThreadPage(
  threadKey: string | null,
  thread: Pick<
    EnvironmentThreadShell,
    "opensOnPage" | "hasPendingApprovals" | "hasPendingUserInput"
  > | null,
  openPage: (() => void) | undefined,
): void {
  const routeKey = useRoute().key;
  const navigation = useNavigation();
  // A retained tab stays focused while another tab is shown.
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const focused = useIsFocused() && tabActive;
  const opensOnPage = thread === null ? undefined : thread.opensOnPage === true;
  const awaitingReader =
    thread !== null && (thread.hasPendingApprovals || thread.hasPendingUserInput);
  const canOpen = openPage !== undefined;
  const showPage = useEffectEvent(() => openPage?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- every way of opening a thread (list, sidebar, link, notification) lands on this screen, so it pushes the page once per open; later changes leave the reader's view alone
  useEffect(() => {
    if (!focused || threadKey === null || opensOnPage === undefined || !canOpen) return;
    // T3 Lite and the cover screen have no page route.
    if (navigation.getState()?.routeNames.includes("ThreadAttachment") !== true) return;
    if (openedThreadByRoute.get(routeKey) === threadKey) return;
    openedThreadByRoute.set(routeKey, threadKey);
    if (opensOnPage && !awaitingReader) showPage();
  }, [focused, threadKey, opensOnPage, awaitingReader, canOpen, navigation, routeKey]);
}

/** The page's menu switch: whether opening the thread lands on this page. */
export function useOpensOnPageMenuItem(pageRef: ScopedThreadRef | null): AppBarMenuItem | null {
  const gt = useGT();
  const shell = useThreadShell(pageRef);
  // A thread outside the shell list still opens on its page, so it needs the way back too.
  const detail = useEnvironmentThread(
    shell === null ? (pageRef?.environmentId ?? null) : null,
    shell === null ? (pageRef?.threadId ?? null) : null,
  );
  const thread = shell ?? Option.getOrNull(detail.data)?.thread ?? null;
  const supported =
    useEnvironmentServerConfig(pageRef?.environmentId ?? null)?.environment.capabilities
      .threadOpensOnPage === true;
  const canOperate = useEnvironmentScope(
    pageRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const setOpensOnPage = useAtomCommand(threadEnvironment.setOpensOnPage, {
    label: "set thread opens on page",
  });
  if (pageRef === null || thread === null || !supported) return null;
  const on = thread.opensOnPage === true;
  return {
    id: "opens-on-page",
    title: gt`Open thread here first`,
    subtitle: gt`Opening this thread shows this page before the chat`,
    icon: "square.grid.2x2",
    selected: on,
    disabled: !canOperate,
    onPress: () =>
      void setOpensOnPage({
        environmentId: pageRef.environmentId,
        input: { threadId: pageRef.threadId, enabled: !on },
      }),
  };
}
