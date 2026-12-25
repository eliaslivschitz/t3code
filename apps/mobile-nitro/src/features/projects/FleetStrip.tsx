import { useAtomValue } from "@effect/atom-react";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import {
  type ConnectedPhone,
  createConnectedPhonesAtom,
  PHONE_APP_NAMES,
} from "@t3tools/client-runtime/machine-status";
import { environmentWorkingThreadCounts } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import {
  type EnvironmentId,
  type EnvironmentMachineKind,
  type HostPressure,
  type HostPressureLevel,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { projectCountLabels } from "@t3tools/shared/projectDashboardCopy";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";
import { steadyNavigationThreadShellsAtom } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { environmentStatusText, phaseColor } from "../settings/environmentStatus.ts";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../home/ThreadListRow.tsx";

const connectedPhonesAtom = createConnectedPhonesAtom({
  connectedEnvironmentIdsAtom,
  phoneBridgeDevices: serverEnvironment.phoneBridgeDevices,
});

export type FleetMachine = EnvironmentPresentation & {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind: EnvironmentMachineKind;
};

/** The enabled machines, in the catalog's order. Client-only devices are not among them. */
export function useFleetMachines(): ReadonlyArray<FleetMachine> {
  return [...useAtomValue(environmentPresentations.presentationsAtom).values()]
    .filter((presentation) => presentation.entry.enabled)
    .map((presentation) => ({
      ...presentation,
      environmentId: presentation.entry.target.environmentId,
      label: presentation.entry.target.label,
      machineKind: resolveEnvironmentMachineKind(presentation.serverConfig),
    }));
}

const CARD_LAYOUT = {
  flexGrow: 1,
  flexBasis: 150,
  minWidth: 150,
  gap: 6,
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 10,
  paddingBottom: 10,
} as const;

function CardHeader(props: {
  readonly color: string;
  readonly icon: string;
  readonly name: string;
  readonly trailing?: string | null;
  readonly chevron?: boolean;
}) {
  const theme = useTheme();
  const size = useTextRoles();
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View layout={{ width: 8, height: 8 }} style={{ background: props.color, cornerRadius: 4 }} />
      <Icon name={props.icon} size={14} color={theme.muted} />
      <Text
        fontSize={size("footnote")}
        fontWeight="semibold"
        color={theme.foreground}
        numberOfLines={1}
        layout={{ flex: 1 }}
      >
        {props.name}
      </Text>
      {props.trailing ? (
        <Text fontSize={size("caption")} color={theme.muted} numberOfLines={1}>
          {props.trailing}
        </Text>
      ) : null}
      {props.chevron === true ? <Icon name="chevron.right" size={12} color={theme.chevron} /> : null}
    </View>
  );
}

/**
 * The connected machines and phones above the projects, independent of the project list. A host
 * opens its machine page; a phone only runs the T3Code app, so it is not a place to open.
 */
export function FleetStrip() {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const focused = useIsFocused();
  const machines = useFleetMachines();
  const threads = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, focused);
  const phones = useAtomValueWhileVisible(connectedPhonesAtom, focused);
  const working = environmentWorkingThreadCounts(threads);
  if (machines.length === 0) return null;
  const labels = new Map(machines.map((machine) => [machine.environmentId, machine.label]));
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {machines.map((machine) => {
        const connected = machine.connection.phase === "connected";
        const count = connected ? (working.get(machine.environmentId) ?? 0) : 0;
        return (
          <Pressable
            key={machine.environmentId}
            layout={CARD_LAYOUT}
            style={{ background: theme.groupedCard, cornerRadius: 12 }}
            onPress={() => navigation.push("MachineDetail", { environmentId: machine.environmentId })}
          >
            <CardHeader
              color={phaseColor(theme, machine.connection.phase)}
              icon={ENVIRONMENT_MACHINE_SYMBOLS[machine.machineKind]}
              name={machine.label}
              trailing={count > 0 ? projectCountLabels(m).activeNow(count) : null}
              chevron
            />
            {connected ? (
              <MachineLoad
                environmentId={machine.environmentId}
                pressure={machine.serverConfig?.hostPressure}
                live={focused}
              />
            ) : (
              <Text fontSize={size("caption")} color={theme.muted} numberOfLines={2}>
                {environmentStatusText(machine.connection, m)}
              </Text>
            )}
          </Pressable>
        );
      })}
      {phones.map((phone) => (
        <PhoneCard
          key={phone.clientId}
          phone={phone}
          machines={phone.environmentIds.flatMap((id) => labels.get(id) ?? [])}
        />
      ))}
    </View>
  );
}

function PhoneCard(props: { readonly phone: ConnectedPhone; readonly machines: string[] }) {
  const m = useMessages();
  const locale = useLocale();
  const theme = useTheme();
  const size = useTextRoles();
  const { phone } = props;
  return (
    <View layout={CARD_LAYOUT} style={{ background: theme.groupedCard, cornerRadius: 12 }}>
      <CardHeader color={theme.online} icon="iphone" name={phone.deviceName} />
      <Text fontSize={size("caption")} color={theme.muted} numberOfLines={1}>
        {`${PHONE_APP_NAMES[phone.appVariant]} ${phone.appVersion}`}
      </Text>
      <Text fontSize={size("caption")} color={theme.muted} numberOfLines={2}>
        {m(msg`Connected to ${{ machines: formatConjunctionList(props.machines, locale, m) }}`)}
      </Text>
    </View>
  );
}

/** CPU, memory and disk of a connected machine, refreshed while `live`. */
export function MachineLoad(props: {
  readonly environmentId: EnvironmentId;
  readonly pressure: HostPressure | undefined;
  readonly live: boolean;
}) {
  const m = useMessages();
  const result = useAtomValueWhileVisible(
    serverEnvironment.liveHostResources({ environmentId: props.environmentId, input: {} }),
    props.live,
  );
  const sample = AsyncResult.getOrElse(result, () => null);
  const cpu = sample?.cpuUtilization ?? null;
  const usedMemory = sample ? sample.totalMemoryBytes - sample.availableMemoryBytes : 0;
  const disk = sample ? summarizeHostStorage(sample)?.primary : undefined;
  return (
    <View layout={{ gap: 4 }}>
      <LoadRow
        label={m(msg({ context: "machine load row label" })`CPU`)}
        percent={cpu === null ? 0 : percentOf(cpu)}
        value={cpu === null ? null : `${percentOf(cpu)}%`}
        level={props.pressure?.cpu}
      />
      <LoadRow
        label={m(msg({ context: "machine load row label" })`Memory`)}
        percent={sample?.totalMemoryBytes ? percentOf(usedMemory / sample.totalMemoryBytes) : 0}
        value={
          sample ? `${formatBytes(usedMemory)} / ${formatBytes(sample.totalMemoryBytes)}` : null
        }
        level={props.pressure?.memory}
      />
      {sample === null || disk ? (
        <LoadRow
          label={m(msg({ context: "machine load row label" })`Disk`)}
          percent={disk?.usedPercent ?? 0}
          value={disk ? `${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}` : null}
          level={props.pressure?.disk}
        />
      ) : null}
    </View>
  );
}

function LoadRow(props: {
  readonly label: string;
  readonly percent: number;
  readonly value: string | null;
  readonly level: HostPressureLevel | undefined;
}) {
  const theme = useTheme();
  const size = useTextRoles();
  const percent = Math.max(0, Math.min(100, props.percent));
  const fill =
    props.level === "severe"
      ? theme.danger
      : props.level === "elevated"
        ? theme.warningForeground
        : theme.muted;
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text fontSize={size("caption")} color={theme.muted} layout={{ minWidth: rem(3) }}>
        {props.label}
      </Text>
      <View
        layout={{ flex: 1, height: 4, flexDirection: "row" }}
        style={{ background: theme.separator, cornerRadius: 2 }}
      >
        <View layout={{ flex: percent }} style={{ background: fill, cornerRadius: 2 }} />
        <View layout={{ flex: 100 - percent }} />
      </View>
      <Text fontSize={size("caption")} color={theme.foreground} numberOfLines={1}>
        {props.value ?? "–"}
      </Text>
    </View>
  );
}
