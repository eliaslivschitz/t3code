import { createRoot } from "react-dom/client";
import { ThreadGraphDom } from "@t3tools/thread-graph-dom";
import "@t3tools/thread-graph-dom/style.css";

import type { ThreadGraphBridgeAction, ThreadGraphBridgeState } from "./thread-graph-bridge";

declare global {
  interface Window {
    updateThreadGraph: (state: ThreadGraphBridgeState) => void;
  }
}

function send(action: ThreadGraphBridgeAction) {
  const bridge = (
    window as Window & { ReactNativeWebView?: { postMessage: (message: string) => void } }
  ).ReactNativeWebView;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- React Native's WebView bridge accepts only the message body.
  bridge?.postMessage(JSON.stringify(action));
}

const root = createRoot(document.getElementById("root")!);

window.updateThreadGraph = (state) => {
  const element = document.documentElement;
  element.lang = state.locale;
  element.style.colorScheme = state.theme.appearance;
  element.style.fontSize = `${state.fontSize}px`;
  for (const [name, value] of Object.entries(state.theme.variables)) {
    element.style.setProperty(name, value);
  }
  root.render(
    <div style={{ width: "100vw", height: "100vh", paddingBottom: state.bottomInset }}>
      <ThreadGraphDom
        snapshot={state.snapshot}
        loading={state.loading}
        error={state.error}
        titleMode={state.titleMode}
        onRefresh={() => send({ kind: "refresh" })}
        onOpenThread={(threadId) => send({ kind: "open-thread", threadId })}
        onOpenPrUrl={(url) => send({ kind: "open-pr-url", url })}
        onLinkThreads={(input) =>
          send({
            kind: "link-threads",
            sourceThreadId: input.sourceThreadId,
            targetThreadId: input.targetThreadId,
            edgeKind: input.kind,
            ...(input.reason ? { reason: input.reason } : {}),
          })
        }
        onUnlinkThreads={(edgeId) => send({ kind: "unlink-threads", edgeId })}
      />
    </div>,
  );
};

send({ kind: "ready" });
