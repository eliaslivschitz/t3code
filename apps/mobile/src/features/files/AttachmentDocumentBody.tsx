import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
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
import { useContentTopInset } from "../../components/ui/useBarInset";
import type { useAttachmentDocument } from "../../lib/attachmentDocument";
import { dispatchAndroidVoiceTimelineAction } from "../../lib/native/android-control";
import { HtmlRenderWebView } from "../threads/HtmlRenderWebView";
import { AudioFilePreview } from "./AudioFilePreview";
import { DelimitedFilePreview } from "./DelimitedFilePreview";
import { EpubFilePreview } from "./EpubFilePreview";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import { FilePreviewLoading, FilePreviewNotice } from "./FilePreviewFeedback";
import { SourceFileSurface } from "./SourceFileSurface";
import { ThreadPageVoice, type ThreadPageVoiceHandle } from "./ThreadPageVoice";
import { useThreadPageInteractions } from "./useThreadPageInteractions";
import { WorkspaceFileWebPreview } from "./WorkspaceFileWebPreview";

export function nativeViewerKind(kind: ReturnType<typeof useAttachmentDocument>["kind"]) {
  if (kind === "image") return "image" as const;
  if (kind === "pdf") return "pdf" as const;
  if (kind === "video" || kind === "unsupported") return "document" as const;
  return null;
}

export function AttachmentDocumentBody(props: {
  readonly document: Pick<
    ReturnType<typeof useAttachmentDocument>,
    | "kind"
    | "activeMode"
    | "uri"
    | "content"
    | "table"
    | "error"
    | "errorMissing"
    | "needsText"
    | "retry"
    | "revision"
  >;
  readonly name: string;
  readonly environmentId: EnvironmentId | null;
  readonly htmlRender: boolean;
  readonly threadPage?: boolean;
  /** The thread whose page this is; with it the page's reactions reach that thread. */
  readonly threadPageOf?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly nativeViewer: "pending" | "open" | "unavailable" | null;
  readonly nativeError: string | null;
  readonly onOpenNative: () => void;
}) {
  const { document } = props;
  const gt = useGT();
  const headerInset = useContentTopInset();
  // The address minted fine but the server then refused it; a new address clears this.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const loadFailed = props.htmlRender && failedUri !== null && failedUri === document.uri;
  if (document.error || loadFailed) {
    const noPageYet = props.threadPage && document.errorMissing && !loadFailed;
    return (
      <View className="flex-1 items-center justify-center bg-sheet px-6">
        <EmptyState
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
          onAction={document.retry}
        />
      </View>
    );
  }
  if (props.nativeViewer !== null && props.nativeViewer !== "unavailable") {
    return <FilePreviewLoading message={gt`Opening in file viewer...`} />;
  }
  // ZIP text entries are read into memory and have no file URI.
  if (document.needsText ? !document.content : !document.uri) {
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
  if (!document.uri) return null;
  if (document.kind === "epub")
    return <EpubFilePreview key={document.uri} uri={document.uri} name={props.name} />;
  if (document.kind === "audio") {
    return <AudioFilePreview key={document.revision} uri={document.uri} onRetry={document.retry} />;
  }
  if (document.kind === "html") {
    const uri = document.uri;
    return THREAD_PAGE_REACTIONS && props.htmlRender && props.threadPageOf ? (
      <InteractiveThreadPage
        key={uri}
        uri={uri}
        title={props.name}
        top={headerInset + 8}
        {...props.threadPageOf}
        onLoadError={() => setFailedUri(uri)}
      />
    ) : props.htmlRender && props.threadPageOf && NativeTimeline ? (
      <TimelineThreadPage
        key={uri}
        uri={uri}
        title={props.name}
        environmentId={props.threadPageOf.environmentId}
        onLoadError={() => setFailedUri(uri)}
      />
    ) : props.htmlRender ? (
      <HtmlRenderWebView
        key={uri}
        uri={uri}
        title={props.name}
        nested={false}
        environmentId={props.environmentId}
        onLoadError={() => setFailedUri(uri)}
      />
    ) : (
      <WorkspaceFileWebPreview uri={document.uri} />
    );
  }
  return (
    <View className="flex-1 items-center justify-center bg-sheet px-6">
      <EmptyState
        title={gt`No preview for this file`}
        detail={
          props.nativeError ??
          gt`No app on this device can show this format. Save or share it to open it elsewhere.`
        }
        actionLabel={gt`Try again`}
        onAction={props.onOpenNative}
      />
    </View>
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
  readonly uri: string;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly onLoadError: () => void;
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
        timeline={{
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
        }}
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

// desktop-only: thread page reactions and voice wait for a run on a real phone; until then the page stays read-only here
const THREAD_PAGE_REACTIONS: boolean = false;

const subscribeAppState = (notify: () => void) => {
  const subscription = AppState.addEventListener("change", notify);
  return () => subscription.remove();
};
const readAppActive = () => AppState.currentState === "active";

function InteractiveThreadPage(props: {
  readonly uri: string;
  readonly title: string;
  readonly top: number;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onLoadError: () => void;
}) {
  const voice = useRef<ThreadPageVoiceHandle>(null);
  const [listening, setListening] = useState(false);
  const focused = useIsFocused();
  const active = useSyncExternalStore(subscribeAppState, readAppActive, () => true) && focused;
  const interactions = useThreadPageInteractions(props.environmentId, props.threadId, {
    active,
    speech: {
      take: (heldMs) => voice.current?.take(heldMs) ?? Promise.resolve(undefined),
      restore: (said) => voice.current?.restore(said),
    },
  });
  return (
    <View className="flex-1">
      <HtmlRenderWebView
        uri={props.uri}
        title={props.title}
        nested={false}
        environmentId={props.environmentId}
        onLoadError={props.onLoadError}
        threadPage={{ state: interactions.state, listening, onRequest: interactions.onRequest }}
      />
      {interactions.canOperate ? (
        <ThreadPageVoice
          ref={voice}
          threadKey={`${props.environmentId}:${props.threadId}`}
          top={props.top}
          active={active}
          onListeningChange={setListening}
        />
      ) : null}
    </View>
  );
}
