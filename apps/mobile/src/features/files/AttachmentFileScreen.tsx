import { overviewRevision } from "@t3tools/client-runtime/thread-overview";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import { useSideChats, useThreadShell } from "../../state/entities";
import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import * as Dialog from "../../components/ui/Dialog";
import { defaultThreadStudioPlace } from "@t3tools/client-runtime/studio/thread";
import {
  CommonActions,
  StackActions,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { parseThreadPageScripts } from "@t3tools/shared/threadPage";
import {
  clampFileAttachmentUploadBytes,
  formatAttachmentSize,
} from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { msg, useGT, useMessages } from "gt-react-native";
import { Activity, useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";

import { AppBar, type AppBarMenu } from "../../components/ui/AppBar";

import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { useAttachmentDocument } from "../../lib/attachmentDocument";
import { attachmentRouteMetadata } from "../../lib/attachmentDocumentPresentation";
import { nativeViewerErrorMessage } from "../../lib/attachmentDownload";
import { isFileBackedComposerAttachment } from "../../lib/composerImages";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  insertComposerCitation,
  removeComposerDraftAttachment,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useRefreshAssetUrl } from "../../state/assets";
import {
  requestThreadPageSync,
  saveCachedThreadPageState,
  useCachedThreadPage,
} from "../../state/threadPageCache";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  queuedEditDraftKey,
  useQueuedRunEdit,
  useQueuedRunEditSaving,
} from "../../state/queued-run-edit";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadOverview } from "../threads/ThreadOverview";
import { useThreadStatistics } from "../threads/useThreadStatistics";
import { threadTerminalMenu } from "../threads/ThreadGitControls";
import { useThreadTerminalControls } from "../threads/useThreadTerminalControls";
import { useOpensOnPageMenuItem } from "../threads/useOpenOnThreadPage";
import { useThreadCanvasLook } from "../threads/useThreadCanvasLook";
import { hasStudio } from "../studio/openStudio";
import { isZipFile, ZipArchiveView } from "./ZipArchiveView";
import { AttachmentDocumentBody, nativeViewerKind } from "./AttachmentDocumentBody";

export type AttachmentFileRouteParams = {
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly attachmentId: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: string;
  readonly draftKey?: string;
  readonly htmlRender?: "1";
  readonly threadPage?: "1";
  readonly citeItemId?: string;
};

type AttachmentFileScreenProps = StaticScreenProps<AttachmentFileRouteParams>;

export function AttachmentFileScreen(props: AttachmentFileScreenProps) {
  const navigation = useNavigation();
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { appearance, setCodeWordBreak } = useAppearancePreferences();
  const { pendingSendOwnerKey } = useGlobalVoiceInput();
  const route = props.route.params;
  const draftKey = route.draftKey ?? null;
  const draft = useComposerDraft(draftKey);
  const draftAttachment = draftKey
    ? draft.attachments.find((entry) => entry.id === route.attachmentId)
    : undefined;
  const params = { ...route, ...attachmentRouteMetadata(route, draftAttachment) };
  const environmentId = params.environmentId?.trim()
    ? EnvironmentId.make(params.environmentId)
    : null;
  const threadId = params.threadId ? ThreadId.make(params.threadId) : null;
  const threadKey = environmentId && threadId ? scopedThreadKey(environmentId, threadId) : null;
  const saving = useQueuedRunEditSaving(threadKey);
  const edit = useQueuedRunEdit(threadKey);
  const citeDraft = threadKey && edit ? queuedEditDraftKey(threadKey, edit.runId) : threadKey;
  const { sizeBytes } = params;
  const localAttachment =
    draftAttachment && isFileBackedComposerAttachment(draftAttachment) ? draftAttachment : null;
  const document = useAttachmentDocument({
    name: params.name,
    mimeType: params.mimeType,
    sizeBytes,
    attachmentId: params.attachmentId,
    environmentId,
    attachment: localAttachment,
  });
  const [nativeOpen, setNativeOpen] = useState(false);
  const nativeKind = nativeViewerKind(document.kind);
  const [nativeViewer, setNativeViewer] = useState<"pending" | "open" | "unavailable" | null>(
    nativeKind ? "pending" : null,
  );
  const [nativeError, setNativeError] = useState<string | null>(null);
  const pendingNativeError = useRef<string | null>(null);
  const handleBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  const { uri, resource } = document;
  const threadPage = params.threadPage === "1";
  const pageRef =
    threadPage && environmentId && params.threadId
      ? { environmentId, threadId: ThreadId.make(params.threadId) }
      : null;
  const pageLineage = useThreadShell(pageRef)?.lineage;
  const viewsThread = !pageLineage?.sideChat && hasStudio() ? pageRef : null;
  const canvasLook = useThreadCanvasLook(pageRef?.threadId);
  const openThreadView = (canvas: boolean) => {
    if (!viewsThread) return;
    const state = navigation.getState();
    const previous = state?.routes[state.index - 1];
    const target = previous?.params as
      | { threadId?: string; environmentId?: string; studio?: object }
      | undefined;
    const studio = canvas
      ? target?.threadId === viewsThread.threadId && target.studio
        ? target.studio
        : defaultThreadStudioPlace({
            threadId: viewsThread.threadId,
            env: viewsThread.environmentId,
          })
      : undefined;
    if (
      previous?.name === "Thread" &&
      target?.threadId === viewsThread.threadId &&
      target.environmentId === viewsThread.environmentId
    ) {
      navigation.dispatch({ ...CommonActions.setParams({ studio }), source: previous.key });
      navigation.goBack();
    } else navigation.dispatch(StackActions.push("Thread", { ...viewsThread, studio }));
  };
  const pageEnvId = pageRef?.environmentId ?? null;
  const pageThreadId = pageRef?.threadId ?? null;
  const pageKey = pageRef && scopedThreadKey(pageRef.environmentId, pageRef.threadId);
  const cachedPage = useCachedThreadPage(pageRef);
  const localPage =
    cachedPage.entry && !cachedPage.entry.meta.missing && cachedPage.entry.html !== null
      ? { html: cachedPage.entry.html, fileRevision: cachedPage.entry.meta.fileRevision }
      : null;
  const confirmedMissing =
    cachedPage.entry?.meta.missing === true ||
    (cachedPage.loaded && localPage === null && document.errorMissing);
  const [overview, setOverview] = useState<{ key: string; open: boolean } | null>(null);
  const showOverview =
    pageKey !== null && (confirmedMissing || (overview?.key === pageKey && overview.open));
  const { view: statistics } = useThreadStatistics(showOverview ? null : pageRef);
  const [pageScripts, setPageScripts] = useState<{
    readonly uri: string;
    readonly scripts: ReadonlyArray<ProjectScript>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers a background check for a newer page version whenever a thread page opens
  useEffect(() => {
    if (pageEnvId === null || pageThreadId === null) return;
    requestThreadPageSync({ environmentId: pageEnvId, threadId: pageThreadId }, { force: true });
  }, [pageEnvId, pageThreadId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads scripts from the remote page only when no cached copy is already on the phone
  useEffect(() => {
    if (!threadPage || !uri || localPage !== null || !cachedPage.loaded) return;
    let cancelled = false;
    void fetch(uri, { headers: { "Cache-Control": "no-cache" } })
      .then((response) => (response.ok ? response.text() : ""))
      .then(
        (html) => {
          if (!cancelled) setPageScripts({ uri, scripts: parseThreadPageScripts(html) });
        },
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [threadPage, uri, localPage, cachedPage.loaded]);
  const terminalMenu = threadTerminalMenu(
    useThreadTerminalControls({
      // T3 Lite shows pages too, but has no terminal screen to open.
      enabled: threadPage && navigation.getState()?.routeNames.includes("ThreadTerminal") === true,
      threadScripts:
        localPage !== null
          ? (cachedPage.entry?.meta.scripts ?? [])
          : pageScripts?.uri === uri
            ? pageScripts.scripts
            : [],
    }),
    messages,
  );
  // A file only the native viewer can show opens it as soon as the file resolves.
  if (nativeKind && (nativeViewer === "pending" || nativeViewer === null) && uri) {
    setNativeViewer("open");
    setNativeOpen(true);
  }
  // Mint a fresh URL: cached URLs may expire in the background before Quick Look or ACTION_VIEW opens.
  const nativeSource = ((): FilePreviewSource | null => {
    const kind = nativeKind ?? "document";
    const base = { kind, name: params.name, mimeType: params.mimeType };
    if (localAttachment) return { ...base, attachment: localAttachment };
    if (environmentId) return { ...base, environmentId, resource };
    return uri ? { ...base, uri } : null;
  })();
  const handleNativeOpenError = (error: unknown) => {
    pendingNativeError.current = nativeViewerErrorMessage(error, messages);
  };
  const handleNativeClose = () => {
    setNativeOpen(false);
    const message = pendingNativeError.current;
    pendingNativeError.current = null;
    if (nativeViewer === null) {
      if (message) Dialog.alert(messages(msg("Could not open document")), message);
      return;
    }
    if (message) {
      setNativeError(message);
      setNativeViewer("unavailable");
      return;
    }
    handleBack();
  };
  const removeFromDraft = () => {
    if (!draftKey) return;
    removeComposerDraftAttachment(draftKey, params.attachmentId);
    handleBack();
  };

  const { content, renderedMode, activeMode, setRendered, share, sharing } = document;
  const menuActions = [
    renderedMode
      ? ({
          id: "preview",
          title:
            renderedMode === "table"
              ? gt({ context: "file view mode" })`Table`
              : gt({ context: "file view mode" })`Preview`,
          icon: renderedMode === "table" ? "tablecells" : "eye",
          inline: true,
          onPress: () => setRendered(true),
        } as const)
      : null,
    renderedMode
      ? ({
          id: "source",
          title: gt({ context: "file view mode, raw source text" })`Source`,
          icon: "doc.text",
          inline: true,
          onPress: () => setRendered(false),
        } as const)
      : null,
    content && activeMode === "source"
      ? ({
          id: "word-wrap",
          title: appearance.codeWordBreak ? gt`Disable word wrap` : gt`Enable word wrap`,
          icon: "text.alignleft",
          inline: false,
          onPress: () => setCodeWordBreak(!appearance.codeWordBreak),
        } as const)
      : null,
    content
      ? ({
          id: "copy",
          title: content.truncated ? gt`Copy preview` : gt`Copy contents`,
          icon: "doc.on.doc",
          inline: false,
          onPress: () => copyTextWithHaptic(content.text),
        } as const)
      : null,
    uri
      ? ({
          id: "share",
          title: sharing ? gt`Opening share sheet…` : gt`Save or share`,
          icon: "square.and.arrow.up",
          inline: false,
          onPress: () => void share(),
        } as const)
      : null,
    uri
      ? ({
          id: "open-viewer",
          title: gt`Open in file viewer`,
          icon: "arrow.up.left.and.arrow.down.right",
          inline: false,
          onPress: () => {
            setNativeViewer((current) => (current === null ? null : "open"));
            setNativeOpen(true);
          },
        } as const)
      : null,
    draftKey
      ? ({
          id: "remove",
          title: gt`Remove from draft`,
          icon: "trash",
          inline: false,
          destructive: true,
          onPress: removeFromDraft,
        } as const)
      : null,
  ].filter((action) => action !== null);
  const selectedAction = activeMode === "source" ? "source" : "preview";
  const opensOnPageItem = useOpensOnPageMenuItem(pageRef);
  const fileMenu: AppBarMenu = {
    title: gt`File actions`,
    icon: "ellipsis",
    items: [
      ...(renderedMode
        ? [
            {
              id: "modes",
              inline: true,
              items: menuActions
                .filter(({ inline }) => inline)
                .map((action) => ({
                  id: action.id,
                  title: action.title,
                  icon: action.icon,
                  selected: action.id === selectedAction,
                  onPress: action.onPress,
                })),
            },
          ]
        : []),
      ...(opensOnPageItem ? [opensOnPageItem] : []),
      ...menuActions
        .filter(({ inline }) => !inline)
        .map((action) => ({
          id: action.id,
          title: action.title,
          icon: action.icon,
          destructive: "destructive" in action,
          onPress: action.onPress,
        })),
    ],
  };
  const subtitle = threadPage
    ? showOverview
      ? gt`Thread overview`
      : (statistics?.line ?? gt`Thread page`)
    : sizeBytes > 0
      ? draftKey
        ? gt`Draft attachment · ${{ size: formatAttachmentSize(sizeBytes, messages, locale) }}`
        : gt`Attachment · ${{ size: formatAttachmentSize(sizeBytes, messages, locale) }}`
      : draftKey
        ? gt`Draft attachment`
        : gt`Attachment`;
  const refresh = useRefreshAssetUrl(environmentId, resource);
  const capabilities = useEnvironmentServerConfig(environmentId)?.environment.capabilities;

  if (document.kind === "archive" && isZipFile(params) && !document.error) {
    return (
      <ZipArchiveView
        name={params.name}
        subtitle={subtitle}
        sizeBytes={sizeBytes}
        uri={uri}
        isLocal={localAttachment !== null}
        refresh={refresh}
        environmentId={environmentId}
        // Entries go to the thread's chat composer, also from a question-answer draft.
        draftKey={threadKey ?? draftKey}
        maxAttachmentBytes={
          capabilities?.attachmentUploads && capabilities.fileAttachments
            ? clampFileAttachmentUploadBytes(capabilities.fileAttachments.maxUploadBytes)
            : undefined
        }
        onSave={() => void share()}
        onRemove={draftKey ? removeFromDraft : null}
      />
    );
  }

  return (
    <View className="flex-1 bg-sheet">
      {pageRef && (
        <PageUpdates
          key={pageKey}
          threadRef={pageRef}
          onOverview={() => {
            requestThreadPageSync(pageRef, { force: true });
            document.retry();
            setOverview(null);
          }}
        />
      )}
      <AppBar
        title={voiceMessageDuration(params) === null ? params.name : gt`Audio`}
        subtitle={subtitle}
        onBack={handleBack}
        actions={[
          ...(viewsThread
            ? [
                {
                  accessibilityLabel: canvasLook.title,
                  icon: canvasLook.icon,
                  onPress: () => openThreadView(true),
                  separateBackground: false,
                  pinned: true,
                },
                {
                  accessibilityLabel: gt`Thread page`,
                  icon: "doc.text" as const,
                  selected: !showOverview,
                  onPress: () => setOverview(null),
                  separateBackground: false,
                  pinned: true,
                },
                {
                  accessibilityLabel: gt`Show chat`,
                  icon: "bubble.left.and.bubble.right" as const,
                  onPress: () => openThreadView(false),
                  separateBackground: false,
                  pinned: true,
                },
              ]
            : []),
          ...(pageKey && (localPage !== null || (uri && !confirmedMissing))
            ? [
                {
                  accessibilityLabel: gt`Thread overview`,
                  icon: "square.grid.2x2" as const,
                  selected: showOverview,
                  pinned: true,
                  separateBackground: false,
                  onPress: () => setOverview({ key: pageKey, open: !showOverview }),
                },
              ]
            : []),
        ]}
        menus={terminalMenu && threadPage ? [terminalMenu, fileMenu] : [fileMenu]}
      />
      {pageRef && (confirmedMissing || overview?.key === pageKey) && (
        <Activity mode={showOverview ? "visible" : "hidden"}>
          <ThreadOverview
            key={pageKey}
            threadRef={pageRef}
            onBack={handleBack}
            reload={() => {
              requestThreadPageSync(pageRef, { force: true });
              document.retry();
            }}
          />
        </Activity>
      )}
      {!showOverview && (
        <AttachmentDocumentBody
          sizeBytes={sizeBytes}
          draft={!!draftKey}
          document={document}
          name={params.name}
          environmentId={environmentId}
          htmlRender={params.htmlRender === "1"}
          onCite={
            environmentId &&
            threadId &&
            params.citeItemId &&
            citeDraft &&
            !saving &&
            pendingSendOwnerKey !== citeDraft
              ? (text) => {
                  const citation = htmlRenderCitation(
                    { environmentId, threadId },
                    params.citeItemId!,
                    text,
                  );
                  const inserted = insertComposerCitation(citeDraft, citation);
                  if (inserted) handleBack();
                  else
                    Dialog.alert(
                      gt`Could not add quote`,
                      gt`This quote would make the message too long to send. Shorten the draft or select less text.`,
                    );
                  return inserted;
                }
              : undefined
          }
          threadPage={threadPage}
          threadPageOf={
            threadPage && environmentId && params.threadId
              ? { environmentId, threadId: ThreadId.make(params.threadId) }
              : undefined
          }
          localPage={localPage}
          localPageChecked={cachedPage.loaded}
          localPageState={cachedPage.entry?.meta.state ?? null}
          onThreadPageState={
            pageRef ? (state) => saveCachedThreadPageState(pageRef, state) : undefined
          }
          onRetry={
            pageRef
              ? () => {
                  requestThreadPageSync(pageRef, { force: true });
                  document.retry();
                }
              : undefined
          }
          nativeViewer={nativeViewer}
          nativeError={nativeError}
          onOpenNative={() => {
            setNativeViewer((current) => (current === null ? null : "open"));
            setNativeOpen(true);
          }}
        />
      )}
      {nativeOpen && nativeSource ? (
        <FilePreviewModal
          source={nativeSource}
          onRequestClose={handleNativeClose}
          onOpenError={handleNativeOpenError}
        />
      ) : null}
    </View>
  );
}

function PageUpdates(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOverview: () => void;
}) {
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const run = `${shell?.latestRun?.runId ?? ""}:${shell?.latestRun?.completedAt ?? ""}:${
    shell?.pendingBackgroundTasks.length ?? 0
  }`;
  const overviews = overviewRevision(useSideChats(threadRef));
  const previous = useRef({ run, overviews });
  const onMoved = useEffectEvent((before: typeof previous.current) => {
    if (before.overviews !== overviews) return props.onOverview();
    if (before.run === run) return;
    requestThreadPageSync(threadRef, { force: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the thread's run, its children and its overview side chats write the page on the server
  useEffect(() => {
    const before = previous.current;
    previous.current = { run, overviews };
    void onMoved(before);
  }, [run, overviews]);
  return null;
}
