import { useIsFocused } from "@react-navigation/native";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useRef } from "react";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useEnvironmentServerConfig, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * Opens the page of a thread set to open on it, once each time the thread opens; Back returns to
 * the chat. `opensOnPage` is undefined until the thread's shell loads.
 */
export function useOpenOnThreadPage(
  threadKey: string | null,
  opensOnPage: boolean | undefined,
  openPage: (() => void) | undefined,
): void {
  const focused = useIsFocused();
  const openedKey = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- every way of opening a thread (list, sidebar, link, notification) lands on this screen, so it pushes the page once per open; later changes leave the reader's view alone
  useEffect(() => {
    if (!focused || threadKey === null || opensOnPage === undefined || openPage === undefined) {
      return;
    }
    if (openedKey.current === threadKey) return;
    openedKey.current = threadKey;
    if (opensOnPage) openPage();
  }, [focused, threadKey, opensOnPage, openPage]);
}

/** The page's menu switch: whether opening the thread lands on this page. */
export function useOpensOnPageMenuItem(pageRef: ScopedThreadRef | null): AppBarMenuItem | null {
  const gt = useGT();
  const shell = useThreadShell(pageRef);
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
  if (pageRef === null || shell === null || !supported) return null;
  const on = shell.opensOnPage === true;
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
