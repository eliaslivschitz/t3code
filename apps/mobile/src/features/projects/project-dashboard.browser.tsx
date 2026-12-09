import { createRoot } from "react-dom/client";
import {
  ProjectDashboardDom,
  ProjectDirectoryDom,
  ProjectDirectoryBoard,
  useCoarseNow,
  type DomLink,
} from "@t3tools/project-dashboard-dom";
import type { ComponentProps } from "react";
import "@t3tools/project-dashboard-dom/style.css";
import type { ProjectDashboard } from "@t3tools/contracts";
import type { ProjectPageAction, ProjectPageState } from "./project-page-bridge";

declare global {
  interface Window {
    updateProjectPage: (value: ProjectPageState, data?: ProjectDashboard | null) => void;
  }
}

function send(action: ProjectPageAction) {
  const bridge = (
    window as Window & { ReactNativeWebView?: { postMessage: (message: string) => void } }
  ).ReactNativeWebView;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- React Native's WebView bridge accepts only the message body.
  bridge?.postMessage(JSON.stringify(action));
}

function ProjectPicker(props: Omit<ComponentProps<typeof ProjectDirectoryBoard>, "now">) {
  const now = useCoarseNow();
  return (
    <div className="t3-projects pd-directory">
      <ProjectDirectoryBoard {...props} now={now} />
    </div>
  );
}

const link: DomLink = (target, children, className) => (
  <button type="button" className={className} onClick={() => send(target)}>
    {children}
  </button>
);
const root = createRoot(document.getElementById("root")!);
let snapshot: ProjectDashboard | null = null;
window.updateProjectPage = ({ page, theme, fontSize, locale, bottomInset }, data) => {
  if (data !== undefined) snapshot = data;
  const element = document.documentElement;
  element.lang = locale;
  element.style.colorScheme = theme.appearance;
  element.style.fontSize = fontSize + "px";
  element.style.paddingBottom = bottomInset + "px";
  for (const [name, value] of Object.entries(theme.variables))
    element.style.setProperty(name, value);
  if (page.kind === "directory") {
    root.render(<ProjectDirectoryDom {...page.content} locale={locale} renderLink={link} />);
    return;
  }
  if (page.kind === "picker") {
    root.render(
      <ProjectPicker
        {...page.content}
        locale={locale}
        renderLink={(target, children, className) => (
          <button
            type="button"
            className={className}
            disabled={page.disabled}
            onClick={() => send(target)}
          >
            {children}
          </button>
        )}
      />,
    );
    return;
  }
  const preview = page.preview;
  const actions = page.topicActions;
  // The WebView delivers the click after this render, so each message carries its own ids.
  root.render(
    <ProjectDashboardDom
      {...page.content}
      searchHotkey
      onOrganizeTopics={actions?.organize ? () => send({ kind: "organizeTopics" }) : undefined}
      onMoveThread={
        actions?.move
          ? (threadId, topic) => send({ kind: "moveThread", threadId, topic })
          : undefined
      }
      onRenameTopic={
        actions?.rename ? (from, to) => send({ kind: "renameTopic", from, to }) : undefined
      }
      icon={
        page.iconDataUrl ? (
          <img className="pd-project-image" src={page.iconDataUrl} width={40} height={40} alt="" />
        ) : page.iconText ? (
          <span className="pd-project-initial" aria-hidden>
            {page.iconText}
          </span>
        ) : undefined
      }
      data={snapshot}
      renderLink={link}
      onOpenSettings={() => send({ kind: "settings" })}
      onRefresh={() => send({ kind: "refresh" })}
      onExpandThread={(threadId) => send({ kind: "expand", threadId })}
      renderThreadPreview={(threadId) =>
        preview?.threadId === threadId &&
        (preview.action ? (
          <button
            className="pd-preview-button"
            type="button"
            onClick={() => send({ kind: "preview", threadId })}
          >
            {preview.action} · {preview.title}
          </button>
        ) : (
          <span>{preview.title}</span>
        ))
      }
    />,
  );
};
send({ kind: "ready" });
