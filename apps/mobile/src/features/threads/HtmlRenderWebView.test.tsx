/* oxlint-disable t3code/no-mock-soup-in-tests -- the page view imports React Native and its WebView, which only load on a device; the view store behind it is real */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, useImperativeHandle, type ReactNode, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";

interface WebViewProps {
  readonly ref: Ref<{ injectJavaScript: (code: string) => void }>;
  readonly onMessage: (event: { nativeEvent: { data: string } }) => void;
  readonly onRenderProcessGone: () => void;
}

const webView = vi.hoisted(() => ({
  props: null as WebViewProps | null,
  mounts: 0,
  injected: [] as Array<string>,
}));
const nativeTouch = vi.hoisted(() => vi.fn((_windowMs: number, _consume: boolean) => false));

vi.mock("react-native", () => {
  const Slot = (props: { readonly children?: ReactNode }) => <div>{props.children}</div>;
  return {
    View: Slot,
    Pressable: Slot,
    Keyboard: { isVisible: () => false },
    Platform: { OS: "android" },
  };
});
vi.mock("react-native-webview", () => ({
  WebView: (props: WebViewProps) => {
    webView.props = props;
    useImperativeHandle(
      props.ref,
      () => {
        webView.mounts += 1;
        return { injectJavaScript: (code) => void webView.injected.push(code) };
      },
      [],
    );
    return null;
  },
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({
  useBarOverlap: () => 0,
  useUnadjustedBottomInset: () => 0,
}));
vi.mock("../../lib/native/android-control", () => ({
  checkRecentAndroidUserInteraction: nativeTouch,
}));
vi.mock("../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => () => {} }));
vi.mock("../../state/assets", () => ({
  useAssetUrlState: () => ({ _tag: "Loading" }),
  useRefreshAssetUrl: () => async () => null,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeId: "default",
    themeAppearance: "dark",
    themeVariables: {},
    systemColorsActive: false,
  }),
}));
vi.mock("../../lib/htmlRenderTheme", () => {
  const theme = { appearance: "dark", variables: {} };
  return { mobileHtmlRenderTheme: () => theme };
});
vi.mock("./useOpenThreadLink", () => ({ useOpenThreadLink: () => () => {} }));

import { attachThreadPageViewDatabase } from "../../state/threadPageViewState";
import { HtmlRenderWebView } from "./HtmlRenderWebView";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const threadRef = (id: string) => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(id),
});
const at = (y: number) => ({
  scroll: { x: 0, y },
  containers: [],
  details: [],
  controls: [],
});

const say = (method: string, params: object) =>
  webView.props!.onMessage({
    nativeEvent: { data: JSON.stringify({ jsonrpc: "2.0", method, params }) },
  });
const ready = (load: string) => say("t3/thread-page/view-ready", { load });
const save = (load: string, seq: number, y: number, final = false) =>
  say("t3/thread-page/view-save", { load, seq, final, snapshot: at(y) });
/** The messages the app put into the page, in order. */
const posted = () =>
  webView.injected.flatMap((code) => {
    const message = /^window\.postMessage\((.*), "\*"\); true;$/.exec(code)?.[1];
    return message === undefined ? [] : [JSON.parse(message)];
  });
const restored = (load: string) =>
  posted().find(({ params }) => params?.load === load)?.params.snapshot;

const rows = new Map<string, string>();

function setup(id: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const onRequest = vi.fn();
  const action = vi.fn();
  const timeline = { ref: { current: null }, open: vi.fn(), action, close: vi.fn() };
  const show = (active: boolean) =>
    act(() =>
      root.render(
        <HtmlRenderWebView
          html="<p>Page</p>"
          title="Page"
          nested={false}
          timeline={timeline}
          threadPage={{
            state: null,
            onRequest,
            onOpenFile: () => {},
            page: { threadRef: threadRef(id), fileRevision: "r1", active },
          }}
        />,
      ),
    );
  show(true);
  return { show, onRequest, action };
}

beforeEach(() => {
  rows.clear();
  webView.injected.length = 0;
  nativeTouch.mockClear();
  attachThreadPageViewDatabase({
    loadCache: (_environmentId, kind, key) =>
      Effect.sync(() => Option.fromUndefinedOr(rows.get(`${kind}:${key}`))),
    saveCache: (_environmentId, kind, key, _version, payload) =>
      Effect.sync(() => void rows.set(`${kind}:${key}`, String(payload))),
    removeCache: (_environmentId, kind, key) =>
      Effect.sync(() => void rows.delete(`${kind}:${key}`)),
  });
});

it("gives the view back after the renderer died, without speaking for the reader", async () => {
  const { onRequest } = setup("crash");
  ready("one");
  await vi.waitFor(() => expect(restored("one")).toBeNull());
  save("one", 1, 640);
  const { mounts } = webView;
  act(() => webView.props!.onRenderProcessGone());
  expect(webView.mounts).toBe(mounts + 1);
  ready("two");
  expect(restored("two")).toEqual(at(640));
  expect(onRequest).not.toHaveBeenCalled();
  expect(nativeTouch).not.toHaveBeenCalled();
});

it("saves the view as the reader leaves, also when the page answers from the background", async () => {
  const { show } = setup("leave");
  ready("one");
  await vi.waitFor(() => expect(restored("one")).toBeNull());
  save("one", 1, 100);
  show(false);
  expect(posted().at(-1)).toMatchObject({ method: "t3/thread-page/view-capture" });
  const stored = () => JSON.parse(rows.get("thread-page-view:leave") ?? "null")?.snapshot.scroll.y;
  await vi.waitFor(() => expect(stored()).toBe(100));
  save("one", 2, 180, true);
  await vi.waitFor(() => expect(stored()).toBe(180));
});

it("does not take a button that came back pressed for the reader's touch", async () => {
  // The last touch the device saw is the one that opened this page, half a second before the button.
  const openedAt = Date.UTC(2026, 0, 1);
  vi.setSystemTime(openedAt);
  nativeTouch.mockImplementation((windowMs) => windowMs > 501);
  onTestFinished(() => {
    vi.useRealTimers();
    nativeTouch.mockImplementation(() => false);
  });
  const { action } = setup("voice");
  ready("one");
  await vi.waitFor(() => expect(restored("one")).toBeNull());
  vi.setSystemTime(openedAt + 500);
  webView.props!.onMessage({
    nativeEvent: { data: "t3:voice-timeline:start-live:0:0.50" },
  });
  expect(nativeTouch).toHaveBeenCalled();
  expect(action).not.toHaveBeenCalled();
});
