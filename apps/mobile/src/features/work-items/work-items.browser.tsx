import { createRoot } from "react-dom/client";
import { WorkItemsDom } from "@t3tools/work-items-dom";
import "@t3tools/work-items-dom/style.css";

import type { WorkItemsPageAction, WorkItemsPageState } from "./work-items-bridge";

declare global {
  interface Window {
    updateWorkItemsPage: (value: WorkItemsPageState) => void;
  }
}

function send(action: WorkItemsPageAction) {
  const bridge = (
    window as Window & { ReactNativeWebView?: { postMessage: (message: string) => void } }
  ).ReactNativeWebView;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- React Native's WebView bridge accepts only the message body.
  bridge?.postMessage(JSON.stringify(action));
}

const root = createRoot(document.getElementById("root")!);

window.updateWorkItemsPage = ({ page, theme, fontSize, locale, bottomInset }) => {
  const element = document.documentElement;
  element.lang = locale;
  element.style.colorScheme = theme.appearance;
  element.style.fontSize = `${fontSize}px`;
  element.style.paddingBottom = `${bottomInset}px`;
  for (const [name, value] of Object.entries(theme.variables)) {
    element.style.setProperty(name, value);
  }

  root.render(
    <WorkItemsDom
      environments={page.environments}
      connectedWithoutReadAccess={page.connectedWithoutReadAccess}
      isPending={page.isPending}
      error={page.error}
      truncated={page.truncated}
      totalCount={page.totalCount}
      actionError={page.actionError}
      lastDeleted={page.lastDeleted}
      onToggleStatus={(input) =>
        send({
          kind: "toggle",
          environmentId: input.environmentId,
          id: input.id,
          status: input.status,
        })
      }
      onDelete={(input) =>
        send({
          kind: "delete",
          environmentId: input.environmentId,
          id: input.id,
        })
      }
      onRestore={(input) =>
        send({
          kind: "restore",
          environmentId: input.environmentId,
          id: input.id,
        })
      }
      onDismissUndo={() => send({ kind: "dismissUndo" })}
      onDismissActionError={() => send({ kind: "dismissActionError" })}
      onRetry={() => send({ kind: "retry" })}
      onOpenThread={(input) =>
        send({ kind: "openThread", environmentId: input.environmentId, threadId: input.threadId })
      }
      expanded={page.expanded}
      expandedDetail={page.expandedDetail}
      onToggleExpanded={(input) =>
        send(
          input === null
            ? { kind: "collapse" }
            : { kind: "expand", environmentId: input.environmentId, id: input.id },
        )
      }
    />,
  );
};

send({ kind: "ready" });
