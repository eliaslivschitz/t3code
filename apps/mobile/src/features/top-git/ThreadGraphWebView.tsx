import { ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { RegistryContext } from "@effect/atom-react";
import threadGraphHtml from "@t3tools/mobile-thread-graph";
import { useGT, useLocale } from "gt-react-native";
import { use, useCallback, useEffect, useRef } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { Chip } from "../../components/ui/Chip";
import { AppText as Text } from "../../components/ui/AppText";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { topGitEnvironment, useTopGitTitleMode } from "../../state/topGit";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  isSafeHttpsUrl,
  isThreadGraphUrl,
  parseThreadGraphBridgeAction,
  threadGraphOrigin,
  type ThreadGraphBridgeMeta,
} from "./thread-graph-bridge";

const graphSource = { html: threadGraphHtml, baseUrl: `${threadGraphOrigin}/` };

export function ThreadGraphWebView(props: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId?: ProjectId | undefined;
  readonly onBack: () => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const registry = use(RegistryContext);
  const insets = useSafeAreaInsets();
  const { mode: titleMode, toggle: toggleTitleMode } = useTopGitTitleMode();
  const { themeId, themeAppearance, themeVariables, systemColorsActive, appearance } =
    useAppearancePreferences();

  const graphAtom =
    props.environmentId === null
      ? null
      : topGitEnvironment.graph({
          environmentId: props.environmentId,
          input: props.projectId === undefined ? {} : { projectId: props.projectId },
        });
  const query = useEnvironmentQuery(graphAtom);

  const theme = mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });

  const bridgeMeta: ThreadGraphBridgeMeta = {
    loading: query.isPending && !query.data,
    error: query.error,
    titleMode,
    theme,
    fontSize: appearance.baseFontSize,
    locale,
    bottomInset: insets.bottom,
    strings: {
      searchPlaceholder: gt`Search threads, branches, tasks...`,
      searchAriaLabel: gt`Search thread graph`,
      layerSemantic: gt`Semantic & Splits`,
      layerSubagents: gt`Subagents`,
      layerGit: gt`Git Links`,
      suggestedLinks: gt`Suggested Links`,
      refresh: gt`Refresh`,
      refreshAriaLabel: gt`Refresh graph`,
      loadErrorTitle: gt`Could not load thread graph`,
      loading: gt`Loading thread graph...`,
      emptyTitle: gt`No threads in graph yet`,
      emptyDescription: gt`Create threads or link work in Top Git to visualize connections.`,
      webglUnavailable: gt`WebGL unavailable`,
      zoomInAriaLabel: gt`Zoom in`,
      zoomOutAriaLabel: gt`Zoom out`,
      fitGraphAriaLabel: gt`Fit graph`,
      fit: gt`Fit`,
      inspectorAriaLabel: gt`Thread inspector`,
      close: gt`Close`,
      openThread: gt`Open Thread`,
      openPr: gt`Open PR`,
      gitPointers: gt`Git Pointers`,
      branch: gt`Branch`,
      baseRef: gt`Base Ref`,
      worktree: gt`Worktree`,
      commit: gt`Commit`,
      none: gt`none`,
      root: gt`root`,
      connections: gt`Connections`,
      noLinksYet: gt`No links yet.`,
      explicitLabel: gt`explicit`,
      derivedLabel: gt`derived`,
      unlink: gt`Unlink`,
      addThreadLink: gt`Add Thread Link`,
      targetThreadAriaLabel: gt`Target thread`,
      selectTargetThread: gt`Select target thread...`,
      relationshipKindAriaLabel: gt`Relationship kind`,
      optionalReasonPlaceholder: gt`Optional reason...`,
      linkThreads: gt`Link Threads`,
      suggestedHiddenLinksAriaLabel: gt`Suggested hidden links`,
      suggestedHiddenLinksTitle: gt`Suggested Hidden Links`,
      suggestedHiddenLinksSubtitle: gt`Threads sharing files, branches, or topics without an explicit link yet`,
      noSuggestions: gt`No unlinked overlaps discovered right now.`,
      linkAsPrefix: gt`Link as`,
      edgeRelatedTo: gt`Related`,
      edgeSplitFromOut: gt`Split from`,
      edgeSplitFromIn: gt`Split into`,
      edgeFeedsSpecOut: gt`Feeds spec to`,
      edgeFeedsSpecIn: gt`Spec from`,
      edgeBlocksOut: gt`Blocks`,
      edgeBlocksIn: gt`Blocked by`,
      edgeSupersedesOut: gt`Supersedes`,
      edgeSupersedesIn: gt`Superseded by`,
      taskKindTechnical: gt`Technical`,
      taskKindProductDecision: gt`Owner decision`,
      taskKindRelease: gt`Release`,
      taskStateOpen: gt`Open`,
      taskStateClosed: gt`Closed`,
      taskStateMerged: gt`Merged`,
      suggestionBothTouchPrefix: gt`Both touch`,
      suggestionActiveSameBranchPrefix: gt`Active on the same branch:`,
      suggestionSameBranchPrefix: gt`Same branch:`,
      suggestionSameWorktree: gt`Sharing the same worktree`,
      suggestionSimilarTopicPrefix: gt`Similar topic in`,
      suggestionOverlappingKeywords: gt`Overlapping topic keywords`,
      reasonTouchesPrefix: gt`Touches`,
      reasonSharedTaskPrefix: gt`Shared Top Git task`,
      reasonForkedFromParent: gt`Forked from parent thread`,
      reasonDelegatedSubagent: gt`Delegated subagent thread`,
      reasonAutoSplitPrefix: gt`Auto-split topic:`,
      reasonComposerSplitPrefix: gt`Split from composer prompt:`,
      reasonCoSplit: gt`Co-split from the same prompt`,
    },
  };

  const webViewRef = useRef<WebView<object>>(null);
  const readyRef = useRef(false);
  const lastSnapshotJsonRef = useRef<string | undefined>(undefined);
  const serializedMeta = JSON.stringify(bridgeMeta);
  const serializedSnapshot = JSON.stringify(query.data);

  const pushState = useCallback(
    (forceSnapshot = false) => {
      const includeSnapshot = forceSnapshot || serializedSnapshot !== lastSnapshotJsonRef.current;
      const snapshotArg = includeSnapshot ? `,${serializedSnapshot}` : "";
      webViewRef.current?.injectJavaScript(
        `window.updateThreadGraph?.(${serializedMeta}${snapshotArg}); true;`,
      );
      lastSnapshotJsonRef.current = serializedSnapshot;
    },
    [serializedMeta, serializedSnapshot],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- push graph metadata and changed snapshots into the mounted WebGL WebView without reloading it
  useEffect(() => {
    if (readyRef.current) pushState(false);
  }, [pushState]);

  const handleMessage = async (raw: string) => {
    const action = parseThreadGraphBridgeAction(raw);
    if (!action) return;
    switch (action.kind) {
      case "ready":
        readyRef.current = true;
        pushState(true);
        return;
      case "refresh":
        query.refresh();
        return;
      case "open-thread":
        if (props.environmentId !== null) {
          props.onOpenThread(props.environmentId, ThreadId.make(action.threadId));
        }
        return;
      case "open-pr-url":
        if (isSafeHttpsUrl(action.url)) {
          await tryOpenWebLink(action.url, "pull-request");
        }
        return;
      case "link-threads":
        if (props.environmentId !== null) {
          await runAtomCommand(registry, topGitEnvironment.linkThreads, {
            environmentId: props.environmentId,
            input: {
              sourceThreadId: ThreadId.make(action.sourceThreadId),
              targetThreadId: ThreadId.make(action.targetThreadId),
              kind: action.edgeKind,
              ...(action.reason ? { reason: action.reason } : {}),
            },
          });
          query.refresh();
        }
        return;
      case "unlink-threads":
        if (props.environmentId !== null) {
          await runAtomCommand(registry, topGitEnvironment.unlinkThreads, {
            environmentId: props.environmentId,
            input: { edgeId: action.edgeId },
          });
          query.refresh();
        }
        return;
    }
  };

  return (
    <View className="flex-1 bg-screen">
      <View className="flex-row items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
        <View className="flex-row items-center gap-2">
          <Chip size="small" label={gt`Pull requests`} onPress={props.onBack} />
          <Text className="text-sm font-t3-semibold text-foreground">{gt`Thread Graph`}</Text>
        </View>
        <Chip
          size="small"
          selected={titleMode === "concise"}
          label={titleMode === "original" ? gt`Original wording` : gt`Concise intent`}
          onPress={toggleTitleMode}
        />
      </View>
      <WebView<object>
        ref={webViewRef}
        source={graphSource}
        originWhitelist={[threadGraphOrigin]}
        onShouldStartLoadWithRequest={(request) => isThreadGraphUrl(request.url)}
        onMessage={(event) => void handleMessage(event.nativeEvent.data)}
        javaScriptEnabled
        domStorageEnabled={false}
        setBuiltInZoomControls={false}
        style={{ flex: 1, backgroundColor: "transparent" }}
      />
    </View>
  );
}
