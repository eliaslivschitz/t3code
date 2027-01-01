import { useAtomValue } from "@effect/atom-react";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { machineStandingThreads } from "@t3tools/client-runtime/state/project-board";
import { environmentWorkingThreads } from "@t3tools/client-runtime/state/thread-inbox";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import type { StaticScreenProps } from "@react-navigation/native";
import { isolateText } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useAppForeground } from "../../lib/appState";
import { useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { environmentThreadShells } from "../../state/threads";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { MachineLoad, MachineProcesses } from "./ProjectsFleetStrip";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

/** One host machine in full: status, load, the threads running on it and its processes. */
export function MachineDetailScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: string }>) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const { environments, isReady } = useEnvironments();
  const configs = useServerConfigs();
  const threads = useQuietThreadShells();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const live = focused && foreground;
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  const connected = environment?.connection.phase === "connected";
  const running = connected ? environmentWorkingThreads(threads, environmentId) : [];
  // Another server may hold these, so they show while this machine is offline too.
  const operations = machineStandingThreads(
    useAtomValue(environmentThreadShells.standingThreadsAtom),
    environmentId,
  );
  return (
    <SettingsScreen title={environment?.label ?? gt`Machine`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {!environment ? (
          <AppText textRole="body" className="px-4 py-3 text-foreground-muted">
            {isReady ? gt`This machine is unavailable.` : gt`Loading…`}
          </AppText>
        ) : (
          <>
            <View className="gap-2 rounded-xl border border-border-subtle bg-card px-3 py-2.5">
              <View className="flex-row items-center gap-2">
                <ConnectionStatusDot state={environment.connection.phase} pulse={false} size={8} />
                <EnvironmentMachineSymbol
                  kind={resolveEnvironmentMachineKind(environment.serverConfig)}
                  size={16}
                  tintColorClassName="accent-foreground-muted"
                />
                <AppText
                  numberOfLines={1}
                  className="min-w-0 flex-1 font-t3-semibold"
                  style={NATURAL_DIRECTION}
                >
                  {environment.label}
                </AppText>
                <AppText textRole="footnote" className="text-foreground-muted">
                  {connected
                    ? gt`Connected`
                    : connectionStatusTitle(environment.connection, resolve)}
                </AppText>
              </View>
              {connected ? (
                <MachineLoad
                  environmentId={environmentId}
                  pressure={configs.get(environmentId)?.hostPressure}
                  live={live}
                />
              ) : null}
            </View>
            {operations.length > 0 ? (
              <ListSection title={gt`Operations`}>
                {operations.map((thread) => (
                  <ListActionRow
                    key={`${thread.environmentId}:${thread.id}`}
                    label={thread.title}
                    accessibilityLabel={isolateText(thread.title)}
                    onPress={() =>
                      navigation.dispatch(
                        StackActions.push("Thread", {
                          environmentId: thread.environmentId,
                          threadId: thread.id,
                        }),
                      )
                    }
                  />
                ))}
              </ListSection>
            ) : null}
            <ListSection title={gt`Running threads`}>
              {running.length === 0 ? (
                <AppText textRole="body" className="px-4 py-3 text-foreground-muted">
                  {connected
                    ? gt`No threads running.`
                    : gt`Not connected, so running threads are unknown.`}
                </AppText>
              ) : (
                running.map((thread) => (
                  <ListActionRow
                    key={thread.id}
                    label={thread.title}
                    accessibilityLabel={isolateText(thread.title)}
                    onPress={() =>
                      navigation.dispatch(
                        StackActions.push("Thread", { environmentId, threadId: thread.id }),
                      )
                    }
                  />
                ))
              )}
            </ListSection>
            {connected ? <MachineProcesses environmentId={environmentId} live={live} /> : null}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
