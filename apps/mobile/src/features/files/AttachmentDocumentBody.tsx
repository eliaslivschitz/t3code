import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { fileLinkPanelTarget } from "@t3tools/client-runtime/project-entry-path";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPageState } from "@t3tools/contracts/threadPage";
import { useGT } from "gt-react-native";
import { useFocusEffect, useIsFocused, useNavigation } from "@react-navigation/native";
import { useCallback, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import {
  AppState,
  Platform,
  UIManager,
  View,
  requireNativeComponent,
  type NativeSyntheticEvent,
  type ViewProps,
} from "react-native";
import type { WebView } from "react-native-webview";

import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useContentTopInset, useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import type { useAttachmentDocument } from "../../lib/attachmentDocument";
import { dispatchAndroidVoiceTimelineAction } from "../../lib/native/android-control";
import { useProject, useThreadShell } from "../../state/entities";
import { HtmlRenderWebView } from "../threads/HtmlRenderWebView";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { RecordingPlayer } from "./RecordingPlayer";
import { AudioFilePreview } from "./AudioFilePreview";
import { DelimitedFilePreview } from "./DelimitedFilePreview";
import { EpubFilePreview } from "./EpubFilePreview";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import { FilePreviewLoading, FilePreviewNotice } from "./FilePreviewFeedback";
import { fileRoutePathSegments } from "./filePath";
import { SourceFileSurface } from "./SourceFileSurface";
import { useThreadPageInteractions } from "./useThreadPageInteractions";
import { WorkspaceFileWebPreview } from "./WorkspaceFileWebPreview";

export function nativeViewerKind(kind: ReturnType<typeof useAttachmentDocument>["kind"]) {
  if (kind === "image") return "image" as const;
  if (kind === "pdf") return "pdf" as const;
  if (kind === "video" || kind === "unsupported") return "document" as const;
  return null;
}

type ShownDocument = Pick<
  ReturnType<typeof useAttachmentDocument>,
  | "kind"
  | "activeMode"
  | "uri"
  | "content"
  | "table"
  | "error"
  | "errorMissing"
  | "needsText"
  | "refreshUrl"
  | "retry"
  | "revision"
> &
  Partial<Pick<ReturnType<typeof useAttachmentDocument>, "loadEvents">> & {
    readonly fileRevision?: string | undefined;
  };

type DocumentLoad = Pick<ShownDocument, "uri" | "revision" | "fileRevision">;

// An address stays the same for an hour, also when the page behind it changed or is tried again.
const loadKey = (load: DocumentLoad) => `${load.revision}:${load.fileRevision}:${load.uri}`;

/**
 * What a thread page on screen was loaded from. Loading it again interrupts the reader, so it
 * stays while the connection is away and through newly signed addresses, until the page's file
 * changes, it failed to load, or it is asked for again.
 */
function useOpenPage(document: ShownDocument | null, failed: string | null) {
  const [open, setOpen] = useState<DocumentLoad | null>(null);
  if (document === null) return null;
  const { uri, revision, fileRevision } = document;
  if (uri === null) return open;
  const same =
    open !== null &&
    open.revision === revision &&
    (open.fileRevision ?? open.uri) === (fileRevision ?? uri);
  if (same && (open.uri === uri || loadKey(open) !== failed)) return open;
  const next = { uri, revision, fileRevision };
  setOpen(next);
  return next;
}

export interface LocalThreadPage {
  readonly html: string;
  readonly fileRevision: string;
}

function AttachmentError(props: ComponentProps<typeof EmptyState>) {
  const bottom = useUnadjustedBottomInset();
  return (
    <ScreenScrollView
      className="flex-1 bg-sheet"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="flex-grow items-center justify-center px-6 pt-4"
      contentContainerStyle={{ paddingBottom: bottom + 16 }}
    >
      <EmptyState {...props} />
    </ScreenScrollView>
  );
}

export function AttachmentDocumentBody(props: {
  readonly sizeBytes?: number;
  readonly draft?: boolean;
  readonly document: ShownDocument;
  readonly name: string;
  readonly environmentId: EnvironmentId | null;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly htmlRender: boolean;
  readonly threadPage?: boolean;
  /** The thread whose page this is; with it the page's reactions reach that thread. */
  readonly threadPageOf?: ScopedThreadRef | undefined;
  readonly localPage?: LocalThreadPage | null;
  readonly localPageChecked?: boolean;
  readonly localPageState?: ThreadPageState | null;
  readonly onThreadPageState?: (state: ThreadPageState) => void;
  readonly onRetry?: () => void;
  readonly nativeViewer: "pending" | "open" | "unavailable" | null;
  readonly nativeError: string | null;
  readonly onOpenNative: () => void;
}) {
  const { document } = props;
  const gt = useGT();
  const headerInset = useContentTopInset();
  // The address minted fine but the server then refused it; the next load clears this.
  const [failed, setFailed] = useState<string | null>(null);
  const localPage =
    props.threadPage && props.htmlRender && props.threadPageOf ? (props.localPage ?? null) : null;
  const page = useOpenPage(
    props.threadPageOf && !document.needsText && localPage === null ? document : null,
    failed,
  );
  const { uri } = page ?? document;
  const load =
    localPage !== null
      ? `local:${document.revision}:${localPage.fileRevision}`
      : loadKey(page ?? document);
  const loadFailed = props.htmlRender && failed === load;
  const handleRetry = props.onRetry ?? document.retry;
  if (localPage !== null && props.threadPageOf && !loadFailed) {
    return (
      <InteractiveThreadPage
        load={load}
        fileRevision={localPage.fileRevision}
        html={localPage.html}
        title={props.name}
        threadRef={props.threadPageOf}
        initialState={props.localPageState ?? null}
        onState={props.onThreadPageState}
        onLoadError={() => setFailed(load)}
      />
    );
  }
  if (props.threadPage && props.htmlRender && props.localPageChecked === false && !loadFailed) {
    return <FilePreviewLoading message={gt`Loading file...`} />;
  }
  if ((page === null && document.error) || loadFailed) {
    const noPageYet = props.threadPage && document.errorMissing && !loadFailed;
    return (
      <AttachmentError
        title={
          noPageYet
            ? gt`No thread page yet`
            : props.threadPage
              ? gt`Thread page unavailable`
              : gt`File unavailable`
        }
        detail={
          noPageYet
            ? gt`Ask the agent to build this thread's page: status, decisions, links, files and commands in one place it keeps up to date.`
            : (document.error ?? gt`The page could not be loaded.`)
        }
        actionLabel={noPageYet ? gt`Check again` : gt`Try again`}
        onAction={handleRetry}
      />
    );
  }
  if (props.nativeViewer !== null && props.nativeViewer !== "unavailable") {
    return <FilePreviewLoading message={gt`Opening in file viewer...`} />;
  }
  // ZIP text entries are read into memory and have no file URI.
  if (document.needsText ? !document.content : !uri) {
    return <FilePreviewLoading message={gt`Loading file...`} />;
  }
  if (document.needsText && document.content) {
    const { content, table } = document;
    return (
      <View className="flex-1 bg-sheet" style={{ paddingTop: content.truncated ? headerInset : 0 }}>
        {content.truncated ? (
          <FilePreviewNotice title={gt`Partial file`}>
            {gt`Preview limited to the first 1 MB. Save or share the file to read it in full.`}
          </FilePreviewNotice>
        ) : null}
        {table && document.activeMode === "table" ? (
          <DelimitedFilePreview table={table} />
        ) : document.activeMode === "markdown" && props.environmentId ? (
          <FileMarkdownPreview
            cwd=""
            relativePath=""
            environmentId={props.environmentId}
            threadId={null}
            markdown={content.text}
            captured
          />
        ) : (
          <SourceFileSurface contents={content.text} path={props.name} selectable />
        )}
      </View>
    );
  }
  if (!uri) return null;
  if (document.kind === "epub")
    return <EpubFilePreview key={uri} uri={uri} name={props.name} {...document.loadEvents} />;
  if (document.kind === "audio") {
    const recording = { name: props.name, sizeBytes: props.sizeBytes ?? 0 };
    const duration = voiceMessageDuration(recording);
    if (props.environmentId && duration !== null)
      return (
        <RecordingPlayer
          key={JSON.stringify([
            props.environmentId,
            props.name,
            props.sizeBytes,
            document.revision,
          ])}
          uri={uri}
          refreshUrl={document.refreshUrl}
          recording={recording}
          duration={duration}
          draft={!!props.draft}
          environmentId={props.environmentId}
          onRetry={document.retry}
        />
      );
    return (
      <AudioFilePreview
        key={document.revision}
        uri={uri}
        environmentId={props.environmentId}
        onRetry={document.retry}
      />
    );
  }
  if (document.kind === "html") {
    return props.htmlRender && props.threadPageOf ? (
      <InteractiveThreadPage
        load={load}
        fileRevision={(page ?? document).fileRevision}
        uri={uri}
        title={props.name}
        threadRef={props.threadPageOf}
        initialState={props.localPageState ?? null}
        onState={props.onThreadPageState}
        onLoadError={() => setFailed(load)}
      />
    ) : props.htmlRender ? (
      <HtmlRenderWebView
        onCite={props.onCite}
        key={load}
        uri={uri}
        title={props.name}
        nested={false}
        environmentId={props.environmentId}
        onLoad={document.loadEvents?.onLoad}
        onLoadError={document.loadEvents?.onLoadError ?? (() => setFailed(load))}
      />
    ) : (
      <WorkspaceFileWebPreview uri={uri} {...document.loadEvents} />
    );
  }
  return (
    <AttachmentError
      title={gt`No preview for this file`}
      detail={
        props.nativeError ??
        gt`No app on this device can show this format. Save or share it to open it elsewhere.`
      }
      actionLabel={gt`Try again`}
      onAction={props.onOpenNative}
    />
  );
}

const NativeTimeline =
  Platform.OS === "android" && UIManager.hasViewManagerConfig("T3VoiceTimeline")
    ? requireNativeComponent<
        ViewProps & {
          timelineAction: string;
          onVoiceTimeline: (event: NativeSyntheticEvent<{ payload: string }>) => void;
        }
      >("T3VoiceTimeline")
    : null;

const ACTION_FAILED_STATUS = "הפעולה לא הגיעה למנוע הקול. נסו שוב.";

function TimelineThreadPage(props: {
  readonly uri?: string;
  readonly html?: string;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly onLoadError: () => void;
  readonly threadPage: ComponentProps<typeof HtmlRenderWebView>["threadPage"];
}) {
  const ref = useRef<WebView<object>>(null);
  const actionId = useRef(0);
  const readyRef = useRef(false);
  const openRef = useRef(false);
  const unavailableRef = useRef(false);
  const lastReadyPayloadRef = useRef<string | null>(null);
  const lastProfileStatePayloadRef = useRef<string | null>(null);
  const pendingAction = useRef<string | null>(null);
  const [action, setAction] = useState("");
  const [open, setOpen] = useState(false);
  const [engineGeneration, setEngineGeneration] = useState(0);
  const publish = useCallback((payload: string) => {
    ref.current?.injectJavaScript(
      `window.dispatchEvent(new CustomEvent("t3-voice-timeline",{detail:JSON.parse(${JSON.stringify(payload)})}));true;`,
    );
  }, []);
  // A native build with direct dispatch hands the action straight to the view, skipping the prop
  // path that dropped taps on the Fold. Older builds return null and keep the prop.
  const sendAction = useCallback(
    (value: string) => {
      const wrapped = `${++actionId.current}:${value}`;
      const delivered = dispatchAndroidVoiceTimelineAction(wrapped);
      if (delivered === null) setAction(wrapped);
      else if (!delivered)
        publish(
          JSON.stringify({ version: 1, type: "status", err: true, message: ACTION_FAILED_STATUS }),
        );
    },
    [publish],
  );
  const close = useCallback(() => {
    openRef.current = false;
    readyRef.current = false;
    unavailableRef.current = false;
    pendingAction.current = null;
    lastReadyPayloadRef.current = null;
    lastProfileStatePayloadRef.current = null;
    setOpen(false);
    setAction("");
  }, []);
  useFocusEffect(
    useCallback(() => {
      if (!open) return;
      return () => {
        publish('{"version":1,"type":"closed"}');
        close();
      };
    }, [open, close, publish]),
  );

  return (
    <View className="flex-1">
      <HtmlRenderWebView
        {...props}
        nested={false}
        timeline={
          NativeTimeline === null
            ? undefined
            : {
                ref,
                close,
                open: () => {
                  if (!openRef.current) {
                    openRef.current = true;
                    unavailableRef.current = false;
                    setOpen(true);
                  } else if (unavailableRef.current) {
                    readyRef.current = false;
                    unavailableRef.current = false;
                    setEngineGeneration((g) => g + 1);
                  } else if (readyRef.current) {
                    if (lastReadyPayloadRef.current !== null) publish(lastReadyPayloadRef.current);
                    if (lastProfileStatePayloadRef.current !== null)
                      publish(lastProfileStatePayloadRef.current);
                  }
                },
                action: (value) => {
                  if (!openRef.current) {
                    pendingAction.current = value;
                    openRef.current = true;
                    unavailableRef.current = false;
                    setOpen(true);
                  } else if (unavailableRef.current) {
                    pendingAction.current = value;
                    readyRef.current = false;
                    unavailableRef.current = false;
                    setEngineGeneration((g) => g + 1);
                  } else if (!readyRef.current) {
                    pendingAction.current = value;
                  } else {
                    sendAction(value);
                  }
                },
              }
        }
      />
      {open && NativeTimeline ? (
        // Android HWUI skips opacity:0 views and can throttle a headless WebView; a 2x2 dot at 0.01 stays invisible but active.
        <View
          pointerEvents="none"
          collapsable={false}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            width: 2,
            height: 2,
            left: 0,
            top: 0,
            opacity: 0.01,
            overflow: "hidden",
          }}
        >
          <NativeTimeline
            key={engineGeneration}
            style={{ width: 2, height: 2 }}
            timelineAction={action}
            onVoiceTimeline={(event) => {
              const payload = event.nativeEvent.payload;
              publish(payload);
              try {
                const parsed = JSON.parse(payload) as { type?: unknown };
                if (parsed.type === "ready") {
                  lastReadyPayloadRef.current = payload;
                  readyRef.current = true;
                  unavailableRef.current = false;
                  const queued = pendingAction.current;
                  if (queued !== null) {
                    pendingAction.current = null;
                    sendAction(queued);
                  }
                } else if (parsed.type === "profileState") {
                  lastProfileStatePayloadRef.current = payload;
                } else if (parsed.type === "unavailable") {
                  readyRef.current = false;
                  unavailableRef.current = true;
                  pendingAction.current = null;
                }
              } catch {
                // Ignore malformed event payloads.
              }
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

const subscribeAppState = (notify: () => void) => {
  const subscription = AppState.addEventListener("change", notify);
  return () => subscription.remove();
};
const readAppActive = () => AppState.currentState === "active";

function InteractiveThreadPage(props: {
  readonly load: string;
  readonly fileRevision: string | undefined;
  readonly uri?: string;
  readonly html?: string;
  readonly title: string;
  readonly threadRef: ScopedThreadRef;
  readonly initialState?: ThreadPageState | null;
  readonly onState?: ((state: ThreadPageState) => void) | undefined;
  readonly onLoadError: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const focused = useIsFocused();
  const active = useSyncExternalStore(subscribeAppState, readAppActive, () => true) && focused;
  const navigation = useNavigation();
  const thread = useThreadShell(props.threadRef);
  const project = useProject(
    thread === null ? null : scopeProjectRef(environmentId, thread.projectId),
  );
  const { state, editing, onRequest } = useThreadPageInteractions(props.threadRef, {
    focused,
    active,
    initialState: props.initialState ?? null,
    ...(props.onState === undefined ? {} : { onState: props.onState }),
  });
  // Reloading sends the host a new "ready" and commits the partial comment. Keep just the
  // document stable while editing, so acknowledgements and the send timer stay live.
  const [held, setHeld] = useState(props);
  const hold =
    editing &&
    held.threadRef.environmentId === environmentId &&
    held.threadRef.threadId === threadId;
  if (!hold && held.load !== props.load) setHeld(props);
  const document = hold ? held : props;
  return (
    <TimelineThreadPage
      // The page is loaded again after each change; what the reader did on it is kept out here.
      key={`${environmentId}:${threadId}:${document.load}`}
      {...(document.html !== undefined ? { html: document.html } : { uri: document.uri ?? "" })}
      title={props.title}
      environmentId={environmentId}
      onLoadError={document.onLoadError}
      threadPage={{
        state,
        onRequest,
        onOpenFile: (href) => {
          const file = fileLinkPanelTarget(href, thread?.worktreePath ?? project?.workspaceRoot);
          if (file === null) return;
          navigation.navigate("ThreadFile", {
            environmentId: String(environmentId),
            threadId: String(threadId),
            path: fileRoutePathSegments(file.path),
            ...(file.line === undefined ? {} : { line: String(file.line) }),
          });
        },
        page: { threadRef: props.threadRef, fileRevision: document.fileRevision, active },
      }}
    />
  );
}
