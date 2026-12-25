import { environmentWorkingThreads } from "@t3tools/client-runtime/state/thread-inbox";
import { msg } from "gt-i18n";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import type { DetailRoutes, SettingsRoutes } from "../../routes.ts";
import { threadParams } from "../../navigation/rootNavigation.ts";
import { steadyNavigationThreadShellsAtom } from "../../state/threads.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../home/ThreadListRow.tsx";
import { environmentStatusText, phaseColor } from "../settings/environmentStatus.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import { MachineLoad, useFleetMachines } from "./FleetStrip.tsx";

/** One host machine in full: status, load and the threads running on it. */
export function MachineDetailScreen() {
  const { environmentId } = useRoute().params as SettingsRoutes["MachineDetail"];
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes & DetailRoutes>>();
  const focused = useIsFocused();
  const machine = useFleetMachines().find((candidate) => candidate.environmentId === environmentId);
  const threads = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, focused);
  if (machine === undefined) {
    return (
      <SettingsPage lazy>
        <Note>{m(msg("This machine is unavailable."))}</Note>
      </SettingsPage>
    );
  }
  const connected = machine.connection.phase === "connected";
  const running = connected ? environmentWorkingThreads(threads, environmentId) : [];
  return (
    <SettingsPage lazy>
      <View
        key="status"
        layout={{ gap: 8, padding: 14 }}
        style={{ background: theme.groupedCard, cornerRadius: 12 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            layout={{ width: 8, height: 8 }}
            style={{ background: phaseColor(theme, machine.connection.phase), cornerRadius: 4 }}
          />
          <Icon name={ENVIRONMENT_MACHINE_SYMBOLS[machine.machineKind]} size={16} color={theme.muted} />
          <Text
            fontSize={size("body")}
            fontWeight="semibold"
            color={theme.foreground}
            numberOfLines={1}
            layout={{ flex: 1 }}
          >
            {machine.label}
          </Text>
          <Text fontSize={size("footnote")} color={theme.muted} numberOfLines={1}>
            {connected ? m(msg("Connected")) : environmentStatusText(machine.connection, m)}
          </Text>
        </View>
        {connected ? (
          <MachineLoad
            environmentId={environmentId}
            pressure={machine.serverConfig?.hostPressure}
            live={focused}
          />
        ) : null}
      </View>
      <GroupedSection key="running" title={m(msg("Running threads"))}>
        {running.length === 0 ? (
          <GroupedRow
            title={
              connected
                ? m(msg("No threads running."))
                : m(msg("Not connected, so running threads are unknown."))
            }
          />
        ) : (
          running.map((thread) => (
            <GroupedRow
              key={thread.id}
              title={thread.title}
              chevron
              onPress={() => navigation.push("Thread", threadParams(environmentId, thread.id))}
            />
          ))
        )}
      </GroupedSection>
    </SettingsPage>
  );
}
