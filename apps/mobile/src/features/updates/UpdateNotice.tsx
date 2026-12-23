import { useAtom } from "@effect/atom-react";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Toast } from "../../components/ui/Toast";
import { useWorkspaceTabsSelector } from "../layout/workspace/WorkspaceTabsContext";
import { coversPage, pagesOnScreen, updateChanges } from "./private-update-rules";
import { startUpdateNow, updateAskedAtom } from "./private-updates";
import { reportPlaceOnScreen } from "./restart-place";
import { PRIVATE_UPDATES } from "./start-waiting-update";

/** Below a page's own header, whose height this layer above the pages does not know. */
const HEADER_HEIGHT = 64;

/**
 * Offers a waiting update on the pages it changes, or on every page once the user asked for it.
 * Everywhere else it starts by itself later.
 */
export function UpdateNotice(props: { readonly pages: readonly string[] }) {
  return PRIVATE_UPDATES ? <PrivateUpdateNotice {...props} /> : null;
}

function PrivateUpdateNotice(props: { readonly pages: readonly string[] }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { downloadedUpdate, isUpdatePending, isRestarting } = Updates.useUpdates();
  const [asked, setAsked] = useAtom(updateAskedAtom);
  const [dismissedId, setDismissedId] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string>();
  if (!isUpdatePending || !downloadedUpdate) return null;
  if (!asked && downloadedUpdate.updateId === dismissedId) return null;
  const changes = updateChanges(downloadedUpdate.manifest, Constants.expoConfig?.version).filter(
    (change) => asked || change.pages.some((page) => props.pages.includes(page)),
  );
  if (!asked && changes.length === 0) return null;
  return (
    <View
      className="absolute inset-x-3 z-[100] items-center"
      style={{ top: insets.top + HEADER_HEIGHT }}
      pointerEvents="box-none"
    >
      <View className="w-full max-w-md">
        <Toast
          message={gt`Update ready`}
          description={
            failure ??
            changes
              .slice(0, 2)
              .map((change) => change.subject)
              .join(" · ")
          }
          tone={failure === undefined ? "default" : "danger"}
          busy={starting || isRestarting}
          action={{
            label: gt({ context: "button, reloads the app to apply a downloaded update" })`Reload`,
            onPress: () => {
              setFailure(undefined);
              void startUpdateNow({
                onFailure: setFailure,
                onStateChange: (state) => setStarting(state === "restarting"),
              });
            },
          }}
          dismissMode="swipe"
          onDismiss={() => {
            setAsked(false);
            setDismissedId(downloadedUpdate.updateId);
          }}
        />
      </View>
    </View>
  );
}

/**
 * The notice for the main workspace, whose pages are named by their path and, on the main list, by
 * the selected tab. It also reports that place, so that a restart can come back to it.
 */
export function WorkspaceUpdateNotice(props: {
  readonly pathname: string;
  readonly stack: Parameters<typeof coversPage>[0];
}) {
  const tab = useWorkspaceTabsSelector((tabs) => tabs.selectedTab) ?? "threads";
  const conversationOpen = useWorkspaceTabsSelector((tabs) => tabs.whatsAppConversationOpen);
  const pathname = props.pathname.split("?")[0] ?? "/";
  const inUse = coversPage(props.stack) || (tab === "whatsapp" && conversationOpen === true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a restart into an update reads the place outside React, while the app is hidden
  useEffect(() => reportPlaceOnScreen({ pathname, tab, inUse }), [pathname, tab, inUse]);
  return <UpdateNotice pages={pagesOnScreen(pathname, tab)} />;
}
