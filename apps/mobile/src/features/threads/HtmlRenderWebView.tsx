import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import {
  HTML_RENDER_CITE_HEIGHT,
  htmlRenderCiteTop,
} from "@t3tools/client-runtime/html-render-citation";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { parseThreadLinkHref, threadLinkCandidates } from "@t3tools/shared/threadLinks";
import {
  THREAD_PAGE_APP_STATE_METHOD,
  THREAD_PAGE_GESTURE_MS,
  THREAD_PAGE_REACTIONS_CODE,
  isThreadPageAnswer,
  readThreadPageRequest,
  readThreadPageViewMessage,
  threadPageGestureAllows,
  threadPageStateMessage,
  threadPageViewCaptureMessage,
  type ThreadPageRequest,
  type ThreadPageShown,
} from "@t3tools/shared/threadPage";
import {
  HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
  HTML_RENDER_NATIVE_SELECTION_SCRIPT,
  readHtmlRenderSelection,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  injectHtmlRenderTheme,
  readHtmlRenderFileLinkRequest,
  readHtmlRenderImageRequest,
  readHtmlRenderPromptLinkRequest,
  readHtmlRenderThreadLinkRequest,
  type HtmlRenderReference,
  type HtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import { T, useGT } from "gt-react-native";
import { use, useEffect, useRef, useState } from "react";
import {
  Dimensions,
  Keyboard,
  Platform,
  Pressable,
  View,
  type ColorValue,
  type ViewInstance,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useBarOverlap, useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { SymbolView } from "../../components/ui/AppSymbol";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { checkRecentAndroidUserInteraction } from "../../lib/native/android-control";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { refreshAssetUrl, useAssetUrlState, useNewSession } from "../../state/assets";
import { flushThreadPageViews, openThreadPageView } from "../../state/threadPageViewState";
import { PromptLinkOpenerContext } from "../prompt-links/PromptLinkOpenerContext";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { htmlRenderNavigation, takeHtmlRenderTouch } from "./htmlRenderLinks";
import { ThreadPageSlotContext } from "./threadPageSlot";
import { useOpenThreadLink } from "./useOpenThreadLink";

const ROW_BOTTOM_MARGIN = 8;
const ACTION_ROW_HEIGHT = 32;
const FULL_SCREEN_GUTTER = 16;

const FIELD_FOCUS_MESSAGE = "t3:page-field-focus";
// The page's own controls sit in a shadow root, which only the event's path looks into. A press
// on a field that still has the cursor opens the keyboard again without a new focus.
const FIELD_FOCUS_SCRIPT = `;for(const type of ["focusin","click"])document.addEventListener(type,(event)=>{if(event.composedPath()[0].closest?.("textarea,[contenteditable],input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=range],[type=file],[type=color])"))window.ReactNativeWebView.postMessage("${FIELD_FOCUS_MESSAGE}")},true);`;
// The keyboard makes the page shorter here, and the page's own bar would lie over the words in it.
const BAR_ASIDE_SCRIPT = `;{let width=0,height=0;const room=()=>{height=width===innerWidth?Math.max(height,innerHeight):innerHeight;width=innerWidth;const bar=document.querySelector("body>t3-reactions");if(bar)bar.style.visibility=innerHeight<height*.8?"hidden":""};room();addEventListener("resize",room)}`;

export function htmlRenderRowHeight(frameHeight: number) {
  return ACTION_ROW_HEIGHT + frameHeight + ROW_BOTTOM_MARGIN;
}

export function useHtmlRenderTheme() {
  const { themeId, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  return mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
}

function postToPage(view: WebView<object> | null, message: unknown) {
  view?.injectJavaScript(`window.postMessage(${JSON.stringify(message)}, "*"); true;`);
}

function postTheme(view: WebView<object> | null, theme: HtmlRenderTheme) {
  postToPage(view, htmlRenderThemeMessage(theme));
}

const OVERFLOW_MESSAGE_TYPE = "t3-html-render-overflow";

const OVERFLOW_SCRIPT = `(function(){var last;function report(){var d=document.documentElement,b=document.body;var x=Math.max(d.scrollWidth,b?b.scrollWidth:0)>window.innerWidth+1,y=Math.max(d.scrollHeight,b?b.scrollHeight:0)>window.innerHeight+1,o=x+","+y;if(o===last)return;last=o;window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(OVERFLOW_MESSAGE_TYPE)},x:x,y:y}));}report();if(window.ResizeObserver){var r=new ResizeObserver(report);r.observe(document.documentElement);if(document.body)r.observe(document.body);}window.addEventListener("resize",report);})();true;`;

type Overflow = { readonly x: boolean; readonly y: boolean };

const NO_OVERFLOW: Overflow = { x: false, y: false };

function readOverflowMessage(message: unknown): Overflow | null {
  return typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === OVERFLOW_MESSAGE_TYPE &&
    "x" in message &&
    typeof message.x === "boolean" &&
    "y" in message &&
    typeof message.y === "boolean"
    ? { x: message.x, y: message.y }
    : null;
}

function parseMessage(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function imagePreviewSource(message: unknown): FilePreviewSource | null {
  const request = readHtmlRenderImageRequest(message);
  if (request === undefined) return null;
  const gallery = request.images.map((image) => ({
    kind: "image" as const,
    uri: image.src,
    name: image.name,
  }));
  const selected = gallery[request.index];
  return selected ? { ...selected, gallery } : null;
}

const LOCAL_THREAD_PAGE_BASE_URL = "https://thread-page.t3.invalid/";

export function HtmlRenderWebView(props: {
  readonly uri?: string;
  readonly html?: string;
  readonly title: string;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly nested: boolean;
  /** Where `t3-thread://` links in the page resolve from; without it they do nothing. */
  readonly environmentId?: EnvironmentId | null;
  readonly onLoad?: () => void;
  readonly onLoadError?: () => void;
  readonly timeline?: {
    readonly ref: React.RefObject<WebView<object> | null>;
    readonly open: () => void;
    readonly action: (value: string) => void;
    readonly close: () => void;
  };
  /** Set only where the thread's own page is shown, so no other document can speak for the thread. */
  readonly threadPage?:
    | {
        readonly state: ThreadPageShown | null;
        readonly onRequest: (request: ThreadPageRequest) => void;
        /** Opens the file behind a `file:` link the reader pressed. */
        readonly onOpenFile: (href: string) => void;
        /** The file on screen, so the reader comes back to where they left it on this device. */
        readonly page: {
          readonly threadRef: ScopedThreadRef;
          readonly fileRevision: string | undefined;
          /** The reader is looking at it: this screen has the focus and the app is in front. */
          readonly active: boolean;
        };
      }
    | undefined;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState("");
  const slot = use(ThreadPageSlotContext);
  const screenBarOverlap = useBarOverlap();
  const screenBottomInset = useUnadjustedBottomInset();
  const barOverlap = slot ? 0 : screenBarOverlap;
  const bottomInset = slot ? 0 : screenBottomInset;
  const [citeTop, setCiteTop] = useState(8);
  const container = useRef<ViewInstance>(null);
  const theme = useHtmlRenderTheme();
  const openLink = useOpenPullRequest();
  const environmentId = props.environmentId ?? null;
  const openThreadLink = useOpenThreadLink(environmentId);
  const openPromptLink = use(PromptLinkOpenerContext);
  const [initialTheme] = useState(theme);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const localRef = useRef<WebView<object>>(null);
  const webView = props.timeline?.ref ?? localRef;
  const crashes = useRef(0);
  const shownTheme = useRef<HtmlRenderTheme | null>(null);
  const isLocalHtml = props.html !== undefined;
  const source = isLocalHtml
    ? {
        html: injectHtmlRenderTheme(props.html!, initialTheme),
        baseUrl: LOCAL_THREAD_PAGE_BASE_URL,
      }
    : { uri: (props.uri ?? "") + htmlRenderThemeFragment(initialTheme) };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts theme changes into the already loaded WebView
  useEffect(() => {
    if (shownTheme.current === null || shownTheme.current === theme) return;
    shownTheme.current = theme;
    postTheme(webView.current, theme);
  }, [theme, webView]);
  // The page can post anything at any time, so it speaks for the reader only around a touch this
  // view saw itself, or one the page reports and the system confirms.
  const [openedAt] = useState(() => Date.now());
  const touchedAt = useRef(Number.NEGATIVE_INFINITY);
  const touched = () => {
    touchedAt.current = Date.now();
  };
  /** The system's record of a touch in the app, which the page shares with what is around it. */
  const nativeTouch = (windowMs: number, consume: boolean) =>
    checkRecentAndroidUserInteraction(slot?.touchWindow(windowMs) ?? windowMs, consume);
  // Giving a view back presses the page's own buttons again, which is not the reader's touch.
  const viewRestoredAt = useRef(Number.NEGATIVE_INFINITY);
  const takeTouch = () =>
    takeHtmlRenderTouch({
      touchedAt,
      openedAt: Math.max(openedAt, viewRestoredAt.current),
      now: Date.now(),
      takeNativeTouch: (windowMs) => nativeTouch(windowMs, true),
    });
  const openTouchedPromptLink = (appPath: string) => {
    if (takeTouch()) openPromptLink(appPath);
  };
  const pageState = props.threadPage?.state ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts the reactions' state into the already loaded WebView
  useEffect(() => {
    if (pageState === null) return;
    postToPage(webView.current, threadPageStateMessage(pageState, THREAD_PAGE_APP_STATE_METHOD));
  }, [pageState, webView]);
  // A page that loads again after its renderer died takes the view up from here.
  const [pageView] = useState(() =>
    props.threadPage === undefined
      ? null
      : openThreadPageView(props.threadPage.page.threadRef, props.threadPage.page.fileRevision),
  );
  const pageActive = props.threadPage?.page.active === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the page's view as the reader leaves the screen or the app, after which its scripts and timers may not run
  useEffect(() => {
    if (!pageActive) return;
    return () => {
      postToPage(webView.current, threadPageViewCaptureMessage);
      flushThreadPageViews();
    };
  }, [pageActive, webView]);
  const restart = () => {
    crashes.current += 1;
    if (crashes.current > 1) {
      props.onLoadError?.();
      return;
    }
    setSelected("");
    shownTheme.current = null;
    setLoaded(false);
    setOverflow(NO_OVERFLOW);
    setGeneration((value) => value + 1);
  };
  const cutLoad = useCutWebViewLoad(() => props.onLoadError?.());
  const scrollable = !props.nested || overflow.x || overflow.y;
  return (
    <View
      ref={container}
      collapsable={false}
      onTouchStartCapture={touched}
      onTouchEndCapture={touched}
      style={
        props.nested
          ? { flex: 1 }
          : {
              flex: 1,
              paddingHorizontal: FULL_SCREEN_GUTTER,
              paddingBottom: bottomInset,
              backgroundColor: theme.variables["--background"],
            }
      }
    >
      <WebView<object>
        key={generation}
        ref={webView}
        source={source}
        accessibilityLabel={props.title}
        style={{ flex: 1, backgroundColor: "transparent" }}
        allowsInlineMediaPlayback
        contentInsetAdjustmentBehavior={props.nested ? "never" : "automatic"}
        bounces={!props.nested}
        showsVerticalScrollIndicator={!props.nested}
        showsHorizontalScrollIndicator={!props.nested}
        scrollEnabled={scrollable}
        decelerationRate={webViewDecelerationRate}
        // Android's patched WebView always keeps horizontal drags. Full-screen pages always keep
        // vertical drags until an edge; nested pages only do so when they overflow vertically.
        nestedScrollEnabled={!props.nested || overflow.y}
        overScrollMode={props.nested ? "never" : "always"}
        setBuiltInZoomControls={false}
        allowFileAccess={!isLocalHtml}
        allowFileAccessFromFileURLs={false}
        // The default list hands every other scheme to Android before the check below sees it.
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={(request) => {
          const next = htmlRenderNavigation(request, {
            url: isLocalHtml ? LOCAL_THREAD_PAGE_BASE_URL : (props.uri ?? ""),
            local: isLocalHtml,
          });
          if (next.kind === "prompt-link") openTouchedPromptLink(next.appPath);
          else if (next.kind === "web-link") void tryOpenWebLink(next.url);
          return next.kind === "load";
        }}
        onOpenWindow={(event) => {
          const url = event.nativeEvent.targetUrl;
          const appPath = promptLinkAppPath(url);
          if (appPath !== null) openTouchedPromptLink(appPath);
          else if (/^https?:/i.test(url)) void openLink(url);
        }}
        onLoadStart={() => {
          props.timeline?.close();
          cutLoad.handleLoadStart();
        }}
        onLoadProgress={cutLoad.handleLoadProgress}
        onLoad={(event) => void (event.nativeEvent.loading || props.onLoad?.())}
        onLoadEnd={() => {
          cutLoad.handleLoadEnd();
          setLoaded(true);
          if (props.timeline) {
            webView.current?.injectJavaScript(
              "window.t3VoiceTimeline=1;window.dispatchEvent(new Event('t3-voice-timeline-ready'));true;",
            );
          }
          shownTheme.current = theme;
          if (theme !== initialTheme) postTheme(webView.current, theme);
        }}
        onError={props.onLoadError}
        onHttpError={props.onLoadError}
        onContentProcessDidTerminate={restart}
        onRenderProcessGone={restart}
        injectedJavaScript={
          (props.nested ? OVERFLOW_SCRIPT : "") +
          // The page's controls come with the app, so they do not wait for the server to update.
          (props.threadPage === undefined ? "" : THREAD_PAGE_REACTIONS_CODE) +
          (slot === null ? "" : FIELD_FOCUS_SCRIPT + BAR_ASIDE_SCRIPT) +
          HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT +
          HTML_RENDER_NATIVE_SELECTION_SCRIPT
        }
        onMessage={(event: WebViewMessageEvent) => {
          // Opening the trusted view only reads engine and profile status; it never starts capture
          // or sends audio back to the document. Every other action needs a touch this view saw.
          if (props.timeline && event.nativeEvent.data.startsWith("t3:voice-timeline:")) {
            const action = event.nativeEvent.data.slice("t3:voice-timeline:".length);
            if (action === "open") {
              props.timeline.open();
            } else {
              // Stopping playback right before starting a recording shares one tap.
              const consume = action !== "stop-play" && action !== "cancel-chain";
              // Only a touch in the page as it is now: not the one that opened it.
              const since = Date.now() - Math.max(openedAt, viewRestoredAt.current);
              const window = Math.min(2500, since);
              // The OS-level touch covers Android Fabric, where this view can miss the gesture.
              const localTouch = Date.now() - touchedAt.current < window;
              const systemTouch = nativeTouch(window, consume);
              if (localTouch || systemTouch) {
                if (consume) touchedAt.current = Number.NEGATIVE_INFINITY;
                if (action === "close") props.timeline.close();
                else if (
                  /^(?:(?:clip|tag):\d{1,3}:\d{1,3}:[0-3]|preview(?:-clear)?:[01]{1,300}|play-clear:\d{1,3}:\d{1,3}|chain:[01]{4}:(?:podcasts|spotify|youtube|broadcast|bypass):(?:40|70|100):[01]:(?:balanced|precision|recall)|start-live:[0-4]:0\.[0-8][0-9]|stop-live|clear-audio|cancel-chain|stop-play|enroll|enroll-mask:[01]{1,300}|reset-profile|set-learning:[01]|set-auto-who:[01]|undo-learning|set-model:(?:base|v2|large)|export-timeline)$/.test(
                    action,
                  )
                )
                  props.timeline.action(action);
              }
            }
            return;
          }
          if (slot !== null && event.nativeEvent.data === FIELD_FOCUS_MESSAGE) {
            // The page can say this at any time too, and would then take the composer's keyboard.
            const window = Math.min(THREAD_PAGE_GESTURE_MS, Date.now() - openedAt);
            if (Date.now() - touchedAt.current < window || nativeTouch(window, false))
              slot.onFieldFocus();
            return;
          }
          const message = parseMessage(event.nativeEvent.data);
          const viewMessage = pageView === null ? undefined : readThreadPageViewMessage(message);
          if (viewMessage !== undefined) {
            pageView?.receive(viewMessage, (reply) => {
              if (reply.params.snapshot !== null) viewRestoredAt.current = Date.now();
              postToPage(webView.current, reply);
            });
            return;
          }
          const image = imagePreviewSource(message);
          if (image !== null) {
            setPreview(image);
            return;
          }
          const promptLink = readHtmlRenderPromptLinkRequest(message);
          if (promptLink !== undefined) {
            openTouchedPromptLink(promptLink.appPath);
            return;
          }
          const fileLink =
            props.threadPage === undefined ? undefined : readHtmlRenderFileLinkRequest(message);
          if (fileLink !== undefined) {
            if (takeTouch()) props.threadPage?.onOpenFile(fileLink.url);
            return;
          }
          const threadLink = readHtmlRenderThreadLinkRequest(message);
          if (threadLink !== undefined) {
            const link = parseThreadLinkHref(threadLink.url);
            if (link !== null && environmentId !== null) {
              const [ref] = threadLinkCandidates(link, environmentId);
              if (ref !== undefined)
                openThreadLink(scopeThreadRef(ref.environmentId, ref.threadId));
            }
            return;
          }
          const pageRequest =
            props.threadPage === undefined ? undefined : readThreadPageRequest(message);
          if (pageRequest !== undefined) {
            // These change nothing in the thread, and the page asks for its state before any touch.
            if (pageRequest.type === "ready" || pageRequest.type === "place") {
              props.threadPage?.onRequest(pageRequest);
              return;
            }
            const now = Date.now();
            if (pageRequest.type === "gesture") {
              // Android Fabric can hide a touch from this view, but not from the activity. The
              // press that opened this page was not one in it.
              const window = Math.min(THREAD_PAGE_GESTURE_MS, now - openedAt);
              if (nativeTouch(window, false)) touchedAt.current = now;
              return;
            }
            const answers = isThreadPageAnswer(pageRequest);
            // An open keyboard is a reader still typing their answer, long after that touch.
            const typing =
              answers &&
              touchedAt.current >= openedAt &&
              Keyboard.isVisible() &&
              (slot === null || slot.ownsKeyboard());
            const lastTouch = typing ? now : touchedAt.current;
            if (!threadPageGestureAllows(pageRequest, lastTouch, now)) return;
            if (!answers) {
              // One press speaks once: what follows needs a new one.
              touchedAt.current = Number.NEGATIVE_INFINITY;
              checkRecentAndroidUserInteraction(THREAD_PAGE_GESTURE_MS, true);
            }
            props.threadPage?.onRequest(pageRequest);
            return;
          }
          const selection = readHtmlRenderSelection(message);
          if (selection !== undefined) setSelected(selection?.text ?? "");
          if (selection && props.nested) {
            container.current?.measureInWindow((_x, top, _width, height) =>
              setCiteTop(
                htmlRenderCiteTop({
                  selection,
                  frame: { top, height },
                  screen: { top: 0, height: Dimensions.get("window").height },
                }),
              ),
            );
          }
          const next = props.nested ? readOverflowMessage(message) : null;
          if (next !== null) setOverflow(next);
        }}
      />
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      {props.onCite && selected ? (
        <Pressable
          accessibilityRole="button"
          className="absolute right-3 justify-center rounded-lg bg-card px-4 py-2"
          style={{
            top: props.nested ? citeTop : barOverlap + 8,
            minHeight: HTML_RENDER_CITE_HEIGHT,
          }}
          onPress={() => {
            if (selected.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
              Dialog.alert(
                gt`Quote is too long`,
                gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
              );
              return;
            }
            if (props.onCite?.(selected)) setSelected("");
          }}
        >
          <Text className="text-foreground">{gt({
            context: "verb, quote selected text",
          })`Cite`}</Text>
        </Pressable>
      ) : null}
      {loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}

/** Mounted only for a page that failed: a thread can show many that need not follow the connection. */
function NewSessionListener(props: {
  readonly environmentId: EnvironmentId;
  readonly onSession: () => void;
}) {
  useNewSession(props.environmentId, props.onSession);
  return null;
}

export function ThreadHtmlRender(props: {
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly citeItemId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly render: HtmlRenderReference;
  readonly frameWidth: number;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { attachmentId, title } = props.render;
  const height = htmlRenderFrameHeight(props.render, props.frameWidth);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const asset = useAssetUrlState(props.environmentId, resource);
  const refresh = () => refreshAssetUrl(props.environmentId, resource).catch(() => null);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);
  const handleLoadError = () => {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    void refresh().then((next) => {
      setFailed(next === null);
      if (next === null) return;
      if (next !== uri) setUri(next);
      else setAttempt((value) => value + 1);
    });
  };
  const reload = () => {
    retried.current = false;
    setFailed(false);
    if (uri === null) void refresh().then((next) => next !== null && setUri(next));
  };

  return (
    <View style={{ marginBottom: ROW_BOTTOM_MARGIN }}>
      <View style={{ height: ACTION_ROW_HEIGHT }} className="flex-row items-start justify-end">
        {uri !== null && !failed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open ${{ title }}`}
            hitSlop={8}
            className="h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-card/80"
            onPress={() =>
              navigation.navigate("ThreadAttachment", {
                environmentId: String(props.environmentId),
                threadId: String(props.threadId),
                attachmentId,
                name: fileName,
                mimeType: "text/html",
                sizeBytes: "0",
                htmlRender: "1",
                ...(props.citeItemId ? { citeItemId: props.citeItemId } : {}),
              })
            }
          >
            <SymbolView
              name="arrow.up.left.and.arrow.down.right"
              size={12}
              tintColor={props.iconColor}
              type="monochrome"
            />
          </Pressable>
        ) : null}
      </View>
      <View style={{ height }}>
        {uri !== null && !failed ? (
          <HtmlRenderWebView
            key={`${uri}:${attempt}`}
            uri={uri}
            title={title}
            onCite={props.onCite}
            nested
            environmentId={props.environmentId}
            onLoadError={handleLoadError}
          />
        ) : failed || asset._tag === "Failure" ? (
          <>
            {failed ? (
              <NewSessionListener
                environmentId={props.environmentId}
                onSession={() => {
                  retried.current = false;
                  handleLoadError();
                }}
              />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reload ${{ title }}`}
              className="flex-1 items-center justify-center"
              onPress={reload}
            >
              <Text className="text-sm text-foreground-muted">
                <T>Page unavailable</T>
              </Text>
            </Pressable>
          </>
        ) : (
          <View className="flex-1 items-center justify-center">
            <AppActivityIndicator />
          </View>
        )}
      </View>
    </View>
  );
}
