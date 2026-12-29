import { useNavigation } from "@react-navigation/native";
import { AuthTerminalOperateScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { ProjectScript } from "@t3tools/contracts/project";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  projectScriptCwd,
  projectScriptRuntimeEnv,
  projectScriptTerminalInput,
  resolveProjectScripts,
} from "@t3tools/shared/projectScripts";
import { useMessages } from "gt-react-native";

import { uuidv4 } from "../../lib/uuid";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { useKnownTerminalSessions } from "../../state/use-terminal-session";
import { useThreadSelection } from "../../state/use-thread-selection";
import {
  resolvePreferredThreadWorktreePath,
  stagePendingTerminalLaunch,
} from "../terminal/terminalLaunchContext";
import {
  buildTerminalMenuSessions,
  nextOpenTerminalId,
  resolveProjectScriptTerminalId,
} from "../terminal/terminalMenu";

/** The routed thread's terminals and scripts: what the thread page's terminal menu lists. */
export function useThreadTerminalControls(input: {
  readonly enabled: boolean;
  readonly threadDetailWorktreePath?: string | null;
  readonly threadScripts?: ReadonlyArray<ProjectScript>;
}) {
  const m = useMessages();
  const navigation = useNavigation();
  const { selectedThread: routedThread, selectedThreadProject } = useThreadSelection();
  const selectedThread = input.enabled ? routedThread : null;
  const environmentId = selectedThread?.environmentId ?? null;
  const canReadTerminal = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const settings =
    useRemoteEnvironmentRuntime(environmentId)?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const { sessions: knownTerminalSessions } = useKnownTerminalSessions({
    environmentId,
    threadId: selectedThread?.id ?? null,
  });
  const terminalSessions = buildTerminalMenuSessions(
    {
      knownSessions: knownTerminalSessions ?? [],
      workspaceRoot: selectedThreadProject?.workspaceRoot ?? null,
    },
    m,
  );
  const workspaceRoot = selectedThread ? (selectedThreadProject?.workspaceRoot ?? null) : null;

  const onOpenTerminal = (nextTerminalId?: string | null) => {
    if (
      !selectedThread ||
      !workspaceRoot ||
      (!readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope) &&
        !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope))
    ) {
      return;
    }
    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      ...(nextTerminalId ? { terminalId: nextTerminalId } : {}),
    });
  };

  const onOpenNewTerminal = () => {
    if (
      !selectedThread ||
      !workspaceRoot ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }
    const nextId = nextOpenTerminalId({
      listedTerminalIds: terminalSessions.map((session) => session.terminalId),
      ...(knownTerminalSessions === null ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope)
        ? { uniqueSuffix: uuidv4() }
        : {}),
    });
    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      terminalId: nextId,
    });
  };

  const onRunProjectScript = async (script: ProjectScript) => {
    if (
      !selectedThread ||
      !workspaceRoot ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }
    const targetTerminalId = resolveProjectScriptTerminalId({
      existingTerminalIds: terminalSessions.map((session) => session.terminalId),
      ...(knownTerminalSessions === null ||
      !readEnvironmentScope(selectedThread.environmentId, AuthTerminalReadScope)
        ? { uniqueSuffix: uuidv4() }
        : {}),
      hasRunningTerminal: terminalSessions.some(
        (session) => session.status === "running" || session.status === "starting",
      ),
    });
    const worktreePath = resolvePreferredThreadWorktreePath({
      threadShellWorktreePath: selectedThread.worktreePath ?? null,
      threadDetailWorktreePath: input.threadDetailWorktreePath ?? null,
    });
    const project = { cwd: workspaceRoot };
    stagePendingTerminalLaunch({
      target: {
        environmentId: selectedThread.environmentId,
        threadId: selectedThread.id,
        terminalId: targetTerminalId,
      },
      launch: {
        cwd: projectScriptCwd({ project, worktreePath }),
        worktreePath,
        env: projectScriptRuntimeEnv({ project, worktreePath }),
        initialInput: projectScriptTerminalInput(script.command),
        stopOnSettle: script.stopOnSettle ?? false,
      },
    });
    void navigation.navigate("ThreadTerminal", {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      terminalId: targetTerminalId,
    });
  };

  return {
    canOpenTerminal: workspaceRoot !== null && (canReadTerminal || canOperateTerminal),
    canOperateTerminal,
    projectScripts:
      selectedThread && selectedThreadProject
        ? resolveProjectScripts(settings, selectedThreadProject)
        : [],
    threadScripts: input.threadScripts ?? [],
    terminalSessions,
    onOpenTerminal,
    onOpenNewTerminal,
    onRunProjectScript,
  };
}
