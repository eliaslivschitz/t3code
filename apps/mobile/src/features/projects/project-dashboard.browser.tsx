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
import type { BeadsProjectTasks } from "@t3tools/contracts/beads";
import type { ProjectDashboard } from "@t3tools/contracts/projectDashboard";
import type { ProjectPageAction, ProjectPageState } from "./project-page-bridge";
import { projectWorkProps } from "./project-work-dom";

declare global {
  interface Window {
    updateProjectPage: (
      value: ProjectPageState,
      data?: ProjectDashboard | null,
      tasks?: BeadsProjectTasks | null,
    ) => void;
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
const container = document.getElementById("root")!;
const root = createRoot(container);
// A dashboard whose topics the app lists natively sits above that list at its content height.
let reportedHeight = 0;
new ResizeObserver(() => {
  const height = Math.ceil(container.getBoundingClientRect().height);
  if (height === reportedHeight) return;
  reportedHeight = height;
  send({ kind: "height", height });
}).observe(container);
let snapshot: ProjectDashboard | null = null;
let tasksSnapshot: BeadsProjectTasks | null = null;
window.updateProjectPage = ({ page, theme, fontSize, locale, bottomInset }, data, tasks) => {
  if (data !== undefined) snapshot = data;
  if (tasks !== undefined) tasksSnapshot = tasks;
  const element = document.documentElement;
  element.lang = locale;
  element.style.colorScheme = theme.appearance;
  element.style.fontSize = fontSize + "px";
  element.style.paddingBottom = bottomInset + "px";
  for (const [name, value] of Object.entries(theme.variables))
    element.style.setProperty(name, value);
  if (page.kind === "directory") {
    const { selected, zoomable, ...content } = page.content;
    root.render(
      <ProjectDirectoryDom
        {...content}
        locale={locale}
        renderLink={link}
        {...(zoomable ? { onDensityChange: (density) => send({ kind: "density", density }) } : {})}
        {...(selected ? { selected: new Set(selected) } : {})}
      />,
    );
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
  root.render(
    <ProjectDashboardDom
      {...page.content}
      quiet
      data={snapshot}
      renderLink={link}
      {...projectWorkProps(
        page.work && { ...page.work, tasks: { ...page.work.tasks, data: tasksSnapshot } },
        locale,
        send,
      )}
      onOpenSettings={() => send({ kind: "settings" })}
      onOpenOnlyChange={(openOnly) => send({ kind: "open-only", openOnly })}
      onPulseFilterChange={(filter) => send({ kind: "pulse-filter", filter })}
      onOpenScheduledTask={(taskId) => send({ kind: "open-scheduled-task", taskId })}
      onOpenCheckout={({ environmentId, projectId }) =>
        send({ kind: "project", environmentId, projectId })
      }
      onOpenLink={(url) => send({ kind: "open-link", url })}
    />,
  );
};
send({ kind: "ready" });
