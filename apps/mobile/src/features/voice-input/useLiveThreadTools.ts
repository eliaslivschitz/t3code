import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { LiveCallOptions } from "@t3tools/client-runtime/voice-input";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { useNavigation, StackActions } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { use } from "react";
import { LiteAssistantContext } from "../connection/LiteAssistantContext";
import { liveScreenActions } from "./useLiveScreenActions";
import { uuidv4 } from "../../lib/uuid";
import {
  threadEnvironment,
  environmentThreadDetails,
  environmentThreadShells,
} from "../../state/threads";
import { readVisibleThreadShells } from "../../state/entities";
import { workspaceConnections } from "../../state/workspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { environmentProjects } from "../../state/projects";
import {
  buildProjectDirectoryRows,
  liveProjectActions,
} from "@t3tools/client-runtime/state/project-directory";
import { readMobileProjectGroupingSettings } from "../../state/project-grouping";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  liveQueueControl,
  liveRunReceipt,
  liveThreadFeed,
  matchLiveThread,
  type LiveUiControl,
} from "@t3tools/client-runtime/voice-input";
import { standaloneThreadMessage } from "@t3tools/client-runtime/operations";
import { useHomeListOptions } from "../home/home-list-options";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";

type LiveThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "projectId" | "runtimeMode"
>;

/** What a call may do to its thread. It needs no screen, so the assistant's own window uses it too. */
export function useLiveThreadCommands() {
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, "thread interrupt");
  const continueThreadRun = useAtomCommand(threadEnvironment.startTurn, {
    label: "continue thread",
    reportFailure: false,
  });
  const cancelQueuedRunForCall = useAtomCommand(threadEnvironment.cancelQueuedRun, {
    reportFailure: false,
  });
  const editQueuedRunForCall = useAtomCommand(threadEnvironment.editQueuedRun, {
    reportFailure: false,
  });
  const reorderQueuedRunForCall = useAtomCommand(threadEnvironment.reorderQueuedRun, {
    reportFailure: false,
  });
  const promoteQueuedRunForCall = useAtomCommand(threadEnvironment.promoteQueuedRun, {
    reportFailure: false,
  });
  const resumeQueueForCall = useAtomCommand(threadEnvironment.resumeThreadQueue, {
    reportFailure: false,
  });
  return (
    selectedThread: LiveThread,
    draft: boolean,
    missingWorkspace: boolean,
  ): LiveCallOptions => {
    const liveFeed = !draft
      ? liveThreadFeed(
          appAtomRegistry,
          environmentThreadDetails.quietThreadAtom({
            environmentId: selectedThread.environmentId,
            threadId: selectedThread.id,
          }),
        )
      : undefined;
    return {
      threadFeed: liveFeed,
      queue:
        liveFeed && !missingWorkspace
          ? liveQueueControl({
              list: liveFeed.queue,
              cancel: async (runId) => {
                const result = await cancelQueuedRunForCall({
                  environmentId: selectedThread.environmentId,
                  input: { threadId: selectedThread.id, runId: RunId.make(runId) },
                });
                if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              },
              edit: async (runId, text) => {
                const result = await editQueuedRunForCall({
                  environmentId: selectedThread.environmentId,
                  input: { threadId: selectedThread.id, runId: RunId.make(runId), text },
                });
                if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              },
              reorder: async (runId, beforeRunId) => {
                const result = await reorderQueuedRunForCall({
                  environmentId: selectedThread.environmentId,
                  input: {
                    threadId: selectedThread.id,
                    runId: RunId.make(runId),
                    beforeRunId: beforeRunId === null ? null : RunId.make(beforeRunId),
                  },
                });
                if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              },
              promote: async (runId) => {
                const result = await promoteQueuedRunForCall({
                  environmentId: selectedThread.environmentId,
                  input: {
                    threadId: selectedThread.id,
                    queuedRunId: RunId.make(runId),
                    targetRunId: liveFeed.queueSteerTarget(),
                  },
                });
                if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              },
              resume: async (runId) => {
                const result = await resumeQueueForCall({
                  environmentId: selectedThread.environmentId,
                  input: {
                    threadId: selectedThread.id,
                    ...(runId ? { runId: RunId.make(runId) } : {}),
                  },
                });
                if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              },
            })
          : undefined,
      onStopThread: !draft
        ? async () => {
            const result = await interruptThreadTurn({
              environmentId: selectedThread.environmentId,
              input: { threadId: selectedThread.id },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          }
        : undefined,
      onSendMessage:
        !draft && !missingWorkspace
          ? async (text) => {
              const messageId = MessageId.make(uuidv4());
              const result = await continueThreadRun({
                environmentId: selectedThread.environmentId,
                input: standaloneThreadMessage({
                  creationSource: "mobile",
                  threadId: selectedThread.id,
                  messageId,
                  runtimeMode: selectedThread.runtimeMode,
                  text,
                }),
              });
              if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              return liveRunReceipt(
                appAtomRegistry,
                environmentThreadDetails.threadAtom({
                  environmentId: selectedThread.environmentId,
                  threadId: selectedThread.id,
                }),
                messageId,
              );
            }
          : undefined,
    };
  };
}

/** The thread a caller means by a spoken title or an id. */
export function findLiveThread(query: string) {
  const thread =
    matchLiveThread(readVisibleThreadShells(), query) ??
    appAtomRegistry
      .get(environmentThreadShells.allThreadShellsAtom)
      .find((candidate) => String(candidate.id) === query.trim()) ??
    null;
  if (thread === null) throw new Error("No thread has that title.");
  if (thread === "many") throw new Error("Several threads match. Ask the caller which one.");
  return thread;
}

/** Calls from the workspace and the composer use the same commands, without selecting their thread. */
export function useLiveThreadTools(select?: ReturnType<typeof useSelectWorkspaceDetail>) {
  const m = useMessages();
  const lite = use(LiteAssistantContext);
  const navigation = useNavigation();
  const defaultSelect = useSelectWorkspaceDetail();
  const selectDetail = select ?? defaultSelect;
  const commands = useLiveThreadCommands();
  const selectTab = useSelectWorkspaceTab();
  const listFilters = useHomeListOptions(
    new Set(
      appAtomRegistry
        .get(workspaceConnections.environmentsAtom)
        .filter((entry) => entry.isEnabled)
        .map((entry) => entry.environmentId),
    ),
  );

  return (
    selectedThread: LiveThread,
    draft: boolean,
    missingWorkspace: boolean,
    target: "thread" | "workspace" = "thread",
  ): LiveCallOptions => {
    // The screens a call can open are the app's own routes, reached the way a tap would reach them.
    const projectActions = liveProjectActions({
      match: matchLiveThread,
      readProjects: () =>
        buildProjectDirectoryRows(
          {
            projects: appAtomRegistry.get(environmentProjects.projectsAtom),
            activity: new Map(),
            settings: readMobileProjectGroupingSettings(),
          },
          m,
        ),
      readMachines: () =>
        appAtomRegistry
          .get(workspaceConnections.environmentsAtom)
          .filter((machine) => machine.isEnabled)
          .map((machine) => ({
            title: machine.environmentLabel,
            environmentId: machine.environmentId,
          })),
      setFilter: (row) => {
        // A machine filter left on would hide the project's threads on other machines.
        if (row) listFilters.setSelectedEnvironmentId(null);
        listFilters.setSelectedProjectKey(row?.key ?? null);
      },
      openProject: (project) =>
        navigation.dispatch(
          StackActions.push("ProjectDashboard", {
            environmentId: project.environmentId,
            projectId: project.id,
          }),
        ),
      openMachine: (machine) =>
        navigation.dispatch(StackActions.push("MachineDetail", { environmentId: machine })),
    });
    /* oxlint-disable t3code/no-untranslated-copy -- live model actions and receipts */
    const screen = liveScreenActions.control(
      selectedThread.environmentId,
      target === "workspace" ? undefined : selectedThread.id,
    );
    const liveUi: LiveUiControl = {
      list: () => [
        ...screen.list(),
        ...projectActions.map(({ id, description, value }) => ({ id, description, value })),
        { id: "open_projects", description: "Open the Projects page" },
        {
          id: "open_home",
          description: "Go to the thread list",
        },
        {
          id: "open_settings",
          description: "Open the settings list",
        },
        {
          id: "open_connections",
          description: "Open the connections screen",
        },
        {
          id: "open_thread",
          description: "Open a thread by its id or title",
          value: "the thread's id, or its title (or part of it)",
        },
        {
          id: "new_thread_in_project",
          description: "Start a new thread in the project of the current thread",
        },
      ],
      run: async (id, value) => {
        // Each opens through the workspace's own selection, so the call survives the move.
        const action = projectActions.find((candidate) => candidate.id === id);
        if (action) return action.run(value);
        if (id === "open_projects") {
          navigation.dispatch(StackActions.push("ProjectDirectory"));
          return "Opened projects.";
        }
        if (id === "open_home") {
          selectTab("threads");
          return "Opened home.";
        }
        if (id === "open_settings") {
          selectTab("settings");
          return "Opened settings.";
        }
        if (id === "open_connections") {
          if (!navigation.getState()?.routeNames.includes("Connections"))
            throw new Error("The connections screen is not available here.");
          void navigation.navigate("Connections");
          return "Opened connections.";
        }
        if (id === "open_thread") {
          const thread = findLiveThread(value ?? "");
          selectDetail({
            name: "Thread",
            params: {
              environmentId: String(thread.environmentId),
              threadId: String(thread.id),
            },
          });
          return `Opened ${thread.title}.`;
        }
        if (id === "new_thread_in_project") {
          selectDetail({
            name: "Thread",
            params: {
              draft: {
                requestId: uuidv4(),
                environmentId: String(selectedThread.environmentId),
                projectId: String(selectedThread.projectId),
              },
            },
          });
          return "Started a new thread in this project.";
        }
        return screen.run(id, value);
      },
    };

    /* oxlint-enable t3code/no-untranslated-copy */
    return {
      ...commands(selectedThread, draft, missingWorkspace),
      uiActions: lite ? screen : liveUi,
    };
  };
}
