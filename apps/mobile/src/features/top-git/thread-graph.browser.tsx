import type { TopGitGraphSnapshot } from "@t3tools/contracts/topGitGraph";
import { createRoot } from "react-dom/client";
import { ThreadGraphDom } from "@t3tools/thread-graph-dom";
import "@t3tools/thread-graph-dom/style.css";

import type { ThreadGraphBridgeAction, ThreadGraphBridgeMeta } from "./thread-graph-bridge";

declare global {
  interface Window {
    updateThreadGraph: (
      meta: ThreadGraphBridgeMeta,
      nextSnapshot?: TopGitGraphSnapshot | null,
    ) => void;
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
let cachedSnapshot: TopGitGraphSnapshot | null = null;

window.updateThreadGraph = (meta, nextSnapshot) => {
  // Preserve the previous snapshot reference when only titleMode/theme changes so ForceAtlas2
  // and the WebGL Sigma instance stay mounted without resetting the camera.
  if (nextSnapshot !== undefined) {
    cachedSnapshot = nextSnapshot;
  }
  const element = document.documentElement;
  element.lang = meta.locale;
  element.style.colorScheme = meta.theme.appearance;
  element.style.fontSize = `${meta.fontSize}px`;
  for (const [name, value] of Object.entries(meta.theme.variables)) {
    element.style.setProperty(name, value);
  }
  root.render(
    <div style={{ width: "100vw", height: "100vh", paddingBottom: meta.bottomInset }}>
      <ThreadGraphDom
        snapshot={cachedSnapshot}
        loading={meta.loading}
        error={meta.error}
        titleMode={meta.titleMode}
        {...(meta.strings ? { strings: meta.strings } : {})}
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
