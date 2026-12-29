import {
  matchLiveThread,
  searchLiveThreads,
  type LiveUiControl,
} from "@t3tools/client-runtime/voice-input";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  buildProjectDirectoryRows,
  liveProjectActions,
} from "@t3tools/client-runtime/state/project-directory";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects, readThreadShells } from "../state/entities";
import { readPrimaryEnvironmentId } from "../state/environments";
import { environmentSummaries } from "../state/presentation";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { LiveAction } from "./useLiveThreadActions";

/** Settings pages a caller can name, which are the routes under /settings. */
const SETTINGS_PAGES = [
  "general",
  "appearance",
  "chat",
  "providers",
  "connections",
  "devices",
  "voice",
  "gemini-live",
  "keybindings",
  "archived",
  "projects",
  "threads",
  "worktrees",
  "mcp",
  "skills",
  "hooks",
  "scheduled-tasks",
  "storage",
  "diagnostics",
  "about",
] as const;

type SettingsPage = (typeof SETTINGS_PAGES)[number];
export type LiveRoute =
  | "/"
  | "/projects"
  | "/pull-requests"
  | "/issues"
  | "/new"
  | "/settings"
  | `/settings/${SettingsPage}`;

/**
 * The web client's screen actions for a live call. Each is a route the sidebar or command palette
 * already links to, so the call moves the same way the user's own click would.
 */
export function webLiveUiControl(input: {
  navigate: (to: LiveRoute) => unknown;
  openThread: (ref: ScopedThreadRef) => unknown;
  openMachine: (machine: EnvironmentId) => unknown;
  openProject: (environment: EnvironmentId, project: ProjectId) => unknown;
  readThreads: () => ReadonlyArray<EnvironmentThreadShell>;
  /** Actions on the thread the call began in. */
  threadActions?: ReadonlyArray<LiveAction>;
}): LiveUiControl {
  const go = (to: LiveRoute, note: string) => async () => {
    await input.navigate(to);
    return note;
  };
  /* oxlint-disable t3code/no-untranslated-copy -- live model actions and receipts */
  const actions = [
    ...liveProjectActions({
      match: matchLiveThread,
      readProjects: () =>
        buildProjectDirectoryRows({
          projects: readProjects(),
          activity: new Map(),
          settings: selectProjectGroupingSettings(getClientSettings()),
          preferredEnvironmentId: readPrimaryEnvironmentId(),
        }),
      readMachines: () =>
        appAtomRegistry
          .get(environmentSummaries.environmentsAtom)
          .filter((machine) => machine.isEnabled)
          .map((machine) => ({
            title: machine.environmentLabel,
            environmentId: machine.environmentId,
          })),
      setFilter: (row) => {
        useThreadSelectionStore.getState().clearSelection();
        useUiStateStore.getState().setSidebarProjectScopeKeys(row ? [row.key] : []);
      },
      openMachine: input.openMachine,
      openProject: (project) => input.openProject(project.environmentId, project.id),
    }),
    {
      id: "open_home",
      description: "Go to the thread list",
      run: go("/", "Opened home."),
    },
    {
      id: "open_projects",
      description: "Open the Projects page",
      run: go("/projects", "Opened projects."),
    },
    {
      id: "open_pull_requests",
      description: "Open pull requests",
      run: go("/pull-requests", "Opened pull requests."),
    },
    {
      id: "open_issues",
      description: "Open issues",
      run: go("/issues", "Opened issues."),
    },
    {
      id: "open_new_thread",
      description: "Start a new thread",
      run: go("/new", "Opened a new thread."),
    },
    {
      id: "open_connections",
      description: "Open the connections page, where machines are added and removed",
      run: go("/settings/connections", "Opened connections."),
    },
    {
      id: "open_settings",
      description: "Open settings, optionally one page",
      value: `optional page: ${SETTINGS_PAGES.join(", ")}`,
      run: async (value: string | undefined) => {
        const wanted = value?.trim().toLowerCase().replaceAll(" ", "-");
        const page = SETTINGS_PAGES.find((candidate) => candidate === wanted);
        if (wanted && !page)
          throw new Error(`Unknown settings page. Pages: ${SETTINGS_PAGES.join(", ")}.`);
        await input.navigate(page ? `/settings/${page}` : "/settings");
        return `Opened settings${page ? ` ${page}` : ""}.`;
      },
    },
    {
      id: "open_thread",
      description: "Open a thread by its id or title",
      value: "the thread's id, or its title (or part of it)",
      run: async (value: string | undefined) => {
        const query = value ?? "";
        const thread =
          matchLiveThread(input.readThreads(), query) ??
          readThreadShells().find((candidate) => String(candidate.id) === query.trim()) ??
          null;
        if (thread === null) throw new Error("No thread has that title.");
        if (thread === "many") throw new Error("Several threads match. Ask the caller which one.");
        await input.openThread(scopeThreadRef(thread.environmentId, thread.id));
        return `Opened ${thread.title}.`;
      },
    },
    {
      id: "search_threads",
      description:
        "Search threads by title, project, or group across connected machines without opening any; returns ids and titles. Leave value empty for recent threads.",
      value: "keywords from the thread title, project, or group, or empty for recent threads",
      run: async (value: string | undefined) => {
        const found = searchLiveThreads(input.readThreads(), readProjects(), value ?? "");
        return found.length ? JSON.stringify(found) : "No visible thread matched those keywords.";
      },
    },
    ...(input.threadActions ?? []),
  ];
  /* oxlint-enable t3code/no-untranslated-copy */
  return {
    list: () =>
      actions.map((action) => ({
        id: action.id,
        description: action.description,
        ...("value" in action && action.value ? { value: action.value } : {}),
      })),
    run: async (id, value) => {
      const action = actions.find((candidate) => candidate.id === id);
      if (!action) throw new Error("Unknown action. Call list_ui_actions.");
      if (
        id.startsWith("open_") &&
        document.startViewTransition &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        let receipt: string | void = undefined;
        const transition = document.startViewTransition(async () => {
          receipt = await action.run(value);
        });
        await transition.updateCallbackDone;
        return receipt;
      }
      return action.run(value);
    },
  };
}
