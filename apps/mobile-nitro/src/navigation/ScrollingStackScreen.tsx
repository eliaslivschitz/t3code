import { useAtomValue } from "@effect/atom-react";
import { createScrollChromeTracker } from "@t3tools/client-runtime/scroll-chrome";
import { resolveAssistantThread } from "@t3tools/client-runtime/voice-input";
import { ScrollChromeView } from "app-t3uikit";
import { msg } from "gt-i18n";
import { type ComponentProps, useMemo } from "react";
import { StackScreen } from "nitro-ui-navigation";
import {
  registerView,
  type SharedViewProps,
  useKeyboardInset,
  viewPropsSetters,
} from "nitro-ui-renderer";

import { startQuickDictation } from "../features/voice/quickDictation.ts";
import { useMessages } from "../i18n/messages.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { environmentProjects, environmentThreadShells } from "../state/threads.ts";
import { useBottomInset } from "../ui/bottomInsets.ts";
import { RoundAction } from "../ui/RoundAction.tsx";
import { useSafeArea } from "../ui/safeArea.ts";
import { alert } from "../ui/uikit.ts";
import { collapsedChromeRouteAtom, collapseScrollChrome, openAppLink } from "./rootNavigation.ts";

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    ScrollChromeView: {
      view: ScrollChromeView;
      props: SharedViewProps;
    };
  }
}

const ScrollChrome = registerView(
  "ScrollChromeView",
  () => new ScrollChromeView(),
  viewPropsSetters,
);

function AssistantButton() {
  const m = useMessages();
  const bottom = useBottomInset() + 8;
  const { right } = useSafeArea("right");
  const keyboard = useKeyboardInset();
  const visible = useAtomValue(collapsedChromeRouteAtom, (key) => key === null);
  if (!visible || keyboard > 0) return null;
  return (
    <RoundAction
      title={m(msg("T3 Assistant"))}
      icon="sparkles"
      onPress={() => {
        const thread = resolveAssistantThread(
          appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
          appAtomRegistry.get(environmentProjects.projectsAtom),
        );
        if (!thread) {
          alert(
            m(msg("T3 Assistant")),
            m(msg("The assistant thread is unavailable. Check your connection and try again.")),
          );
          return;
        }
        openAppLink({ kind: "thread", environmentId: thread.environmentId, threadId: thread.id });
      }}
      longPress={{
        hint: m(msg("Hold to dictate a message")),
        run: () => startQuickDictation({ kind: "assistant" }),
      }}
      layout={{ position: "absolute", right: right + 18, bottom }}
    />
  );
}

export function ScrollingStackScreen({
  routeKey,
  tabRoot,
  children,
  ...props
}: ComponentProps<typeof StackScreen> & { readonly routeKey: string; readonly tabRoot: boolean }) {
  const hidden = useAtomValue(collapsedChromeRouteAtom, (key) => key === routeKey);
  const attach = useMemo(() => {
    return (view: ScrollChromeView | null) => {
      if (view === null) return;
      const tracker = createScrollChromeTracker();
      view.setOnDrag((delta) => {
        if (delta === 0) return tracker.reset();
        const collapse = tracker.move(delta);
        if (collapse !== null) collapseScrollChrome(collapse ? routeKey : null);
      });
      return () => view.setOnDrag(undefined);
    };
  }, [routeKey]);

  return (
    <StackScreen {...props} headerShown={props.headerShown && !hidden}>
      <ScrollChrome layout={{ flex: 1 }} ref={attach}>
        {children}
        {tabRoot ? <AssistantButton /> : null}
      </ScrollChrome>
    </StackScreen>
  );
}
