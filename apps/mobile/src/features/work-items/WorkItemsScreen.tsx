import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  WorkItemId,
  type ThreadId,
  type WorkItemSummary,
} from "@t3tools/contracts";
import workItemsHtml from "@t3tools/mobile-work-items";
import type {
  WorkItemsEnvironmentInput,
  WorkItemsProjectRef,
  WorkItemsRestoreDraft,
  WorkItemsThreadRef,
  WorkItemsUndoState,
} from "@t3tools/work-items-dom";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { useDeviceType } from "../../native/native-layout-metrics";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useWorkItemList,
  workItemEnvironment,
  type WorkItemListTarget,
} from "../../state/workItems";
import { useWorkspaceState } from "../../state/workspace";
import { useCompactWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  isWorkItemsPageUrl,
  parseWorkItemsPageAction,
  workItemsPageOrigin,
  type WorkItemsPageAction,
  type WorkItemsPageState,
} from "./work-items-bridge";

const ALL_WORK_ITEMS_SCOPE = { _tag: "all" } as const;
const READ_ONLY_ERROR_MESSAGE = "This connection cannot change tasks right now.";
const source = { html: workItemsHtml, baseUrl: `${workItemsPageOrigin}/` };

export function WorkItemsScreen() {
  const locale = useLocale();
  const { themeId, themeAppearance, themeVariables, systemColorsActive, appearance } =
    useAppearancePreferences();
  const insets = useSafeAreaInsets();
  const deviceType = useDeviceType();
  const compactTabs = useCompactWorkspaceTabs();
  const workspaceControls = useWorkspaceTabControls();
  const { fontScale } = useWindowDimensions();

  const { environments: workspaceEnvironments } = useWorkspaceState();
  const projects = useProjects();
  const threadShells = useQuietThreadShells();

  const connectedIdsKey = workspaceEnvironments
    .filter((env) => env.connectionState === "connected")
    .map((env) => env.environmentId)
    .join("\n");
  const connectedRefs = useMemo(
    () =>
      connectedIdsKey === ""
        ? []
        : connectedIdsKey.split("\n").map((id) => ({ environmentId: EnvironmentId.make(id) })),
    [connectedIdsKey],
  );

  const readableIds = useEnvironmentsWithScope(connectedRefs, AuthOrchestrationReadScope);
  const writableIds = useEnvironmentsWithScope(connectedRefs, AuthOrchestrationOperateScope);

  const targets: Array<WorkItemListTarget> = [];
  for (const { environmentId } of connectedRefs) {
    if (readableIds.has(environmentId)) {
      targets.push({
        environmentId,
        input: { scope: ALL_WORK_ITEMS_SCOPE },
      });
    }
  }

  const list = useWorkItemList(targets);
  const createTask = useAtomCommand(workItemEnvironment.create, "create task");
  const updateTask = useAtomCommand(workItemEnvironment.update, "update task");
  const removeTask = useAtomCommand(workItemEnvironment.remove, "delete task");
  const restoreTask = useAtomCommand(workItemEnvironment.restore, "restore task");

  const [actionError, setActionError] = useState<string | null>(null);
  const [lastDeleted, setLastDeleted] = useState<WorkItemsUndoState | null>(null);
  const [restoreDraft, setRestoreDraft] = useState<WorkItemsRestoreDraft | null>(null);
  const [generation, setGeneration] = useState(0);

  const webViewRef = useRef<WebView<object>>(null);
  const documentReady = useRef(false);
  const restoreSeqRef = useRef(0);

  const labelByEnvironment = new Map<EnvironmentId, string>();
  for (const env of workspaceEnvironments) {
    labelByEnvironment.set(env.environmentId, env.environmentLabel);
  }

  const itemsByEnvironment = new Map<EnvironmentId, ReadonlyArray<WorkItemSummary>>();
  const referencedThreadsByEnvironment = new Map<EnvironmentId, Set<ThreadId>>();
  for (const [environmentId, feed] of list.byEnvironment) {
    itemsByEnvironment.set(environmentId, feed.items);
    const threadIds = new Set<ThreadId>();
    for (const item of feed.items) {
      if (item.home._tag === "thread") {
        threadIds.add(item.home.threadId);
      }
    }
    referencedThreadsByEnvironment.set(environmentId, threadIds);
  }

  const projectsByEnvironment = new Map<EnvironmentId, Array<WorkItemsProjectRef>>();
  for (const project of projects) {
    if (project.isScratch) continue;
    const bucket = projectsByEnvironment.get(project.environmentId);
    const ref: WorkItemsProjectRef = { id: project.id, title: project.title };
    if (bucket) bucket.push(ref);
    else projectsByEnvironment.set(project.environmentId, [ref]);
  }

  const threadsByEnvironment = new Map<EnvironmentId, Array<WorkItemsThreadRef>>();
  for (const thread of threadShells) {
    if (!referencedThreadsByEnvironment.get(thread.environmentId)?.has(thread.id)) continue;
    const bucket = threadsByEnvironment.get(thread.environmentId);
    const ref: WorkItemsThreadRef = {
      id: thread.id,
      title: thread.title,
      projectId: thread.projectId,
    };
    if (bucket) bucket.push(ref);
    else threadsByEnvironment.set(thread.environmentId, [ref]);
  }

  const environments: Array<WorkItemsEnvironmentInput> = targets.map(({ environmentId }) => ({
    environmentId,
    environmentLabel: labelByEnvironment.get(environmentId) ?? environmentId,
    canWrite: writableIds.has(environmentId),
    items: itemsByEnvironment.get(environmentId) ?? [],
    projects: projectsByEnvironment.get(environmentId) ?? [],
    threads: threadsByEnvironment.get(environmentId) ?? [],
  }));

  const theme = mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });

  const bottomInset = Math.max(
    insets.bottom + (deviceType === "pad" || compactTabs ? 80 : 0),
    workspaceControls?.bottomClearance ?? 0,
  );

  const serializedState = JSON.stringify({
    page: {
      environments,
      connectedWithoutReadAccess: connectedRefs.length > 0 && targets.length === 0,
      isPending: list.isPending,
      error: list.error,
      truncated: list.truncated,
      totalCount: list.totalCount,
      actionError,
      lastDeleted,
      restoreDraft,
    },
    theme,
    fontSize: appearance.baseFontSize,
    locale,
    bottomInset,
  } satisfies WorkItemsPageState);

  const pushState = useCallback(() => {
    webViewRef.current?.injectJavaScript(`window.updateWorkItemsPage?.(${serializedState}); true;`);
  }, [serializedState]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- push live task snapshots and theme updates into the mounted local HTML document without reloading it
  useEffect(() => {
    if (documentReady.current) pushState();
  }, [pushState]);

  const restartWebView = () => {
    documentReady.current = false;
    setGeneration((current) => current + 1);
  };

  const restoreDraftTitle = (title: string) => {
    restoreSeqRef.current += 1;
    setRestoreDraft({ id: restoreSeqRef.current, title });
  };

  const handleAction = (action: WorkItemsPageAction) => {
    switch (action.kind) {
      case "ready":
        return;
      case "retry":
        setActionError(null);
        list.retry();
        return;
      case "dismissUndo":
        setLastDeleted(null);
        return;
      case "dismissActionError":
        setActionError(null);
        return;
      case "create": {
        const environmentId = EnvironmentId.make(action.environmentId);
        if (!writableIds.has(environmentId)) {
          setActionError(READ_ONLY_ERROR_MESSAGE);
          restoreDraftTitle(action.title);
          return;
        }
        setActionError(null);
        void createTask({
          environmentId,
          input: {
            title: action.title,
            home: action.home,
            creationSource: "mobile",
          },
        }).then((result) => {
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            setActionError(formatEnvironmentQueryError(result.cause));
            restoreDraftTitle(action.title);
          }
        });
        return;
      }
      case "toggle": {
        const environmentId = EnvironmentId.make(action.environmentId);
        if (!writableIds.has(environmentId)) {
          setActionError(READ_ONLY_ERROR_MESSAGE);
          return;
        }
        setActionError(null);
        void updateTask({
          environmentId,
          input: {
            id: WorkItemId.make(action.id),
            status: action.status,
          },
        }).then((result) => {
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            setActionError(formatEnvironmentQueryError(result.cause));
          }
        });
        return;
      }
      case "delete": {
        const environmentId = EnvironmentId.make(action.environmentId);
        if (!writableIds.has(environmentId)) {
          setActionError(READ_ONLY_ERROR_MESSAGE);
          return;
        }
        const id = WorkItemId.make(action.id);
        const fallbackTitle =
          itemsByEnvironment.get(environmentId)?.find((item) => item.id === id)?.title ?? "";
        setActionError(null);
        void removeTask({
          environmentId,
          input: { id },
        }).then((result) => {
          if (result._tag === "Success") {
            setLastDeleted({
              environmentId,
              id,
              title: result.value.removedItems[0]?.title ?? fallbackTitle,
              removedCount: result.value.removedIds.length,
            });
          } else if (!isAtomCommandInterrupted(result)) {
            setActionError(formatEnvironmentQueryError(result.cause));
          }
        });
        return;
      }
      case "restore": {
        const environmentId = EnvironmentId.make(action.environmentId);
        if (!writableIds.has(environmentId)) {
          setActionError(READ_ONLY_ERROR_MESSAGE);
          return;
        }
        const id = WorkItemId.make(action.id);
        setActionError(null);
        void restoreTask({
          environmentId,
          input: { id },
        }).then((result) => {
          if (result._tag === "Success") {
            setLastDeleted((current) =>
              current?.environmentId === environmentId && current.id === id ? null : current,
            );
          } else if (!isAtomCommandInterrupted(result)) {
            setActionError(formatEnvironmentQueryError(result.cause));
          }
        });
        return;
      }
    }
  };

  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- English-only label per owner decision
    <SettingsScreen title="Tasks" workspaceRoot>
      <View className="flex-1">
        <WebView<object>
          key={generation}
          ref={webViewRef}
          source={source}
          // oxlint-disable-next-line t3code/no-untranslated-copy -- English-only label per owner decision
          accessibilityLabel="Tasks"
          contentInsetAdjustmentBehavior="automatic"
          {...(Platform.OS === "android" ? { textZoom: Math.round(fontScale * 100) } : {})}
          style={{ flex: 1, backgroundColor: theme.variables["--background"] }}
          originWhitelist={["*"]}
          allowFileAccess={false}
          mixedContentMode="never"
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(request) => isWorkItemsPageUrl(request.url)}
          onLoadStart={() => {
            documentReady.current = false;
          }}
          onContentProcessDidTerminate={restartWebView}
          onRenderProcessGone={restartWebView}
          onMessage={(event) => {
            if (!isWorkItemsPageUrl(event.nativeEvent.url)) return;
            const action = parseWorkItemsPageAction(event.nativeEvent.data);
            if (action?.kind === "ready") {
              documentReady.current = true;
              pushState();
            } else if (action && documentReady.current) {
              handleAction(action);
            }
          }}
        />
      </View>
    </SettingsScreen>
  );
}
