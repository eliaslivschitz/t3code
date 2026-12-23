import { useIsFocused } from "@react-navigation/native";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import {
  type ConnectedPhone,
  createConnectedPhonesAtom,
  PHONE_APP_NAMES,
  runningPrograms,
} from "@t3tools/client-runtime/machine-status";
import { environmentWorkingThreadCounts } from "@t3tools/client-runtime/state/thread-inbox";
import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type HostPressure,
  type HostPressureLevel,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { projectCountLabels } from "@t3tools/shared/projectDashboardCopy";
import * as Option from "effect/Option";
import type { AsyncResult, Atom } from "effect/reactivity";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { type ComponentProps, type ReactNode, use, useState } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAppForeground } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { type EnvironmentPresentation, useEnvironments } from "../../state/environments";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

const connectedPhonesAtom = createConnectedPhonesAtom({
  connectedEnvironmentIdsAtom,
  phoneBridgeDevices: serverEnvironment.phoneBridgeDevices,
});

/**
 * The connected machines and phones above the projects: load, running work and processes. A compact
 * directory leaves a narrower gutter, and a card never exceeds the pane, whose edge hides its values.
 */
export function ProjectsFleetStrip({ compact = false }: { readonly compact?: boolean }) {
  const { environments } = useEnvironments();
  const gutter = compact ? 10 : 16;
  const paneWidth = useWorkspaceSettledContentWidth() ?? Infinity;
  const cardWidth = Math.min(264, paneWidth - 2 * gutter);
  const configs = useServerConfigs();
  const threads = useQuietThreadShells();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  // The page stays mounted under a thread or another tab, where nothing should be polled.
  const live = focused && foreground && tabActive;
  const phones = useAtomValueWhileVisible(connectedPhonesAtom, live);
  const [openId, setOpenId] = useState<EnvironmentId | null>(null);
  const working = environmentWorkingThreadCounts(threads);
  const machines = environments.filter((environment) => environment.entry.enabled);
  if (machines.length === 0) return null;
  const openMachine = machines.find(
    ({ environmentId, connection }) => environmentId === openId && connection.phase === "connected",
  );
  const labels = new Map(
    machines.map((environment) => [environment.environmentId, environment.label] as const),
  );
  return (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="gap-2 pt-3 pb-1"
        contentContainerStyle={{ paddingHorizontal: gutter }}
      >
        {machines.map((environment) => {
          const { environmentId } = environment;
          const open = environmentId === openMachine?.environmentId;
          return (
            <MachineCard
              key={environmentId}
              width={cardWidth}
              environment={environment}
              pressure={configs.get(environmentId)?.hostPressure}
              workingCount={working.get(environmentId) ?? 0}
              live={live}
              open={open}
              onPress={() => setOpenId(open ? null : environmentId)}
            />
          );
        })}
        {phones.map((phone) => (
          <PhoneCard
            key={phone.clientId}
            width={Math.min(216, cardWidth)}
            phone={phone}
            machines={phone.environmentIds.flatMap((id) => labels.get(id) ?? [])}
          />
        ))}
      </ScrollView>
      {openMachine ? (
        <View className="mt-1" style={{ marginHorizontal: gutter }}>
          <MachineProcesses
            key={openMachine.environmentId}
            environmentId={openMachine.environmentId}
            live={live}
          />
        </View>
      ) : null}
    </View>
  );
}

/** A query read only while `live`. Its last answer stays until the next one arrives. */
function useLiveQuery<A>(atom: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>, live: boolean) {
  const { data, error } = useEnvironmentQuery(live ? atom : null);
  const [held, setHeld] = useState(data);
  if (data !== null && data !== held) setHeld(data);
  return { data: data ?? held, error };
}

function CardHeader({
  state,
  icon,
  name,
  children,
}: {
  readonly state: ComponentProps<typeof ConnectionStatusDot>["state"];
  readonly icon: ReactNode;
  readonly name: string;
  readonly children?: ReactNode;
}) {
  return (
    <View className="flex-row items-center gap-1.5">
      <ConnectionStatusDot state={state} pulse={false} size={8} />
      {icon}
      <Text
        numberOfLines={1}
        className="min-w-0 flex-1 text-sm font-t3-semibold"
        style={NATURAL_DIRECTION}
      >
        {name}
      </Text>
      {children}
    </View>
  );
}

function MachineCard({
  width,
  environment,
  pressure,
  workingCount,
  live,
  open,
  onPress,
}: {
  readonly width: number;
  readonly environment: EnvironmentPresentation;
  readonly pressure: HostPressure | undefined;
  readonly workingCount: number;
  readonly live: boolean;
  readonly open: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { environmentId, connection, label, serverConfig } = environment;
  const canReadProcesses = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const connected = connection.phase === "connected";
  const expandable = connected && canReadProcesses;
  return (
    <Pressable
      accessibilityRole={expandable ? "button" : undefined}
      accessibilityState={expandable ? { expanded: open } : undefined}
      accessibilityHint={expandable ? gt`T3 Code processes` : undefined}
      disabled={!expandable}
      onPress={onPress}
      className={cn(
        "gap-1.5 rounded-xl border bg-card px-3 py-2.5 active:opacity-70",
        open ? "border-primary" : "border-border-subtle",
      )}
      style={{ width }}
    >
      <CardHeader
        state={connection.phase}
        icon={
          <EnvironmentMachineSymbol
            kind={resolveEnvironmentMachineKind(serverConfig)}
            size={14}
            tintColorClassName="accent-foreground-muted"
          />
        }
        name={label}
      >
        {connected && workingCount > 0 ? (
          <Text className="text-xs text-foreground-muted">
            {projectCountLabels(resolve).activeNow(workingCount)}
          </Text>
        ) : null}
        {expandable ? (
          <SymbolView
            name={open ? "chevron.up" : "chevron.down"}
            size={13}
            tintColorClassName="accent-icon-muted"
          />
        ) : null}
      </CardHeader>
      {connected ? (
        <MachineLoad environmentId={environmentId} pressure={pressure} live={live} />
      ) : (
        <Text className="text-xs text-foreground-muted" style={NATURAL_DIRECTION}>
          {connectionStatusTitle(connection, resolve)}
        </Text>
      )}
    </Pressable>
  );
}

function MachineLoad({
  environmentId,
  pressure,
  live,
}: {
  readonly environmentId: EnvironmentId;
  readonly pressure: HostPressure | undefined;
  readonly live: boolean;
}) {
  const gt = useGT();
  const { data: sample } = useLiveQuery(
    serverEnvironment.liveHostResources({ environmentId, input: {} }),
    live,
  );
  const cpu = sample?.cpuUtilization ?? null;
  const usedMemory = sample ? sample.totalMemoryBytes - sample.availableMemoryBytes : 0;
  const disk = sample ? summarizeHostStorage(sample)?.primary : undefined;
  return (
    <View className="gap-1">
      <LoadRow
        label={gt({ context: "machine load row label" })`CPU`}
        percent={cpu === null ? 0 : percentOf(cpu)}
        value={cpu === null ? null : `${percentOf(cpu)}%`}
        level={pressure?.cpu}
      />
      <LoadRow
        label={gt({ context: "machine load row label" })`Memory`}
        percent={sample?.totalMemoryBytes ? percentOf(usedMemory / sample.totalMemoryBytes) : 0}
        value={
          sample ? `${formatBytes(usedMemory)} / ${formatBytes(sample.totalMemoryBytes)}` : null
        }
        level={pressure?.memory}
      />
      {/* Drawn before the first sample too, so the projects below do not jump. */}
      {sample === null || disk ? (
        <LoadRow
          label={gt({ context: "machine load row label" })`Disk`}
          percent={disk?.usedPercent ?? 0}
          value={disk ? `${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}` : null}
          level={pressure?.disk}
        />
      ) : null}
    </View>
  );
}

function LoadRow({
  label,
  percent,
  value,
  level,
}: {
  readonly label: string;
  readonly percent: number;
  readonly value: string | null;
  readonly level: HostPressureLevel | undefined;
}) {
  return (
    <View className="flex-row items-center gap-2">
      <Text className="min-w-12 text-xs text-foreground-muted">{label}</Text>
      <View className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-subtle-strong">
        <View
          className={cn(
            "h-full rounded-full",
            level === "severe"
              ? "bg-danger-foreground"
              : level === "elevated"
                ? "bg-warning-foreground"
                : "bg-foreground-muted",
          )}
          style={{ width: `${percent}%` }}
        />
      </View>
      <Text numberOfLines={1} className="shrink text-xs tabular-nums">
        {value ?? "–"}
      </Text>
    </View>
  );
}

function MachineProcesses({
  environmentId,
  live,
}: {
  readonly environmentId: EnvironmentId;
  readonly live: boolean;
}) {
  const gt = useGT();
  const { height } = useWindowDimensions();
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const diagnostics = useLiveQuery(
    serverEnvironment.liveProcessDiagnostics({ environmentId, input: {} }),
    live && canRead,
  );
  const host = useLiveQuery(
    serverEnvironment.liveHostResources({ environmentId, input: {} }),
    live && canRead,
  );
  if (!canRead) return null;
  const programs = runningPrograms(diagnostics.data?.processes ?? [], host.data?.cpuCount ?? null);
  const error =
    diagnostics.error ??
    (diagnostics.data ? Option.getOrNull(diagnostics.data.error)?.message : undefined);
  return (
    <View className="gap-1.5 rounded-xl border border-border-subtle bg-card px-3 py-2.5">
      <Text className="text-xs font-t3-semibold text-foreground-muted">{gt`T3 Code processes`}</Text>
      {programs.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          {error ?? (diagnostics.data ? gt`No processes running.` : gt`Loading…`)}
        </Text>
      ) : (
        <ScrollView
          // Android's project list scrolls on its own below this, so it must keep some room.
          style={Platform.OS === "android" ? { maxHeight: height * 0.25 } : undefined}
          contentContainerClassName="gap-1"
        >
          {programs.map((program) => (
            <View key={program.name} accessible className="flex-row items-center gap-3">
              <Text
                numberOfLines={1}
                className="min-w-0 flex-1 text-xs"
                style={{ writingDirection: "ltr" }}
              >
                {program.name}
                {program.processCount > 1 ? (
                  <Text className="text-foreground-muted">{` ×${program.processCount}`}</Text>
                ) : null}
              </Text>
              <Text className="text-xs tabular-nums text-foreground-muted">
                {program.cpuPercent === null ? "" : `${Math.round(program.cpuPercent)}%`}
              </Text>
              <Text className="min-w-14 text-right text-xs tabular-nums">
                {formatBytes(program.memoryBytes)}
              </Text>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function PhoneCard({
  width,
  phone,
  machines,
}: {
  readonly width: number;
  readonly phone: ConnectedPhone;
  readonly machines: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  return (
    <View
      className="gap-1.5 rounded-xl border border-border-subtle bg-card px-3 py-2.5"
      style={{ width }}
    >
      <CardHeader
        state="connected"
        icon={<SymbolView name="iphone" size={14} tintColorClassName="accent-foreground-muted" />}
        name={phone.deviceName}
      />
      <Text className="text-xs text-foreground-muted">
        {`${PHONE_APP_NAMES[phone.appVariant]} ${phone.appVersion}`}
      </Text>
      <Text numberOfLines={2} className="text-xs text-foreground-muted" style={NATURAL_DIRECTION}>
        {gt`Connected to ${{ machines: formatConjunctionList(machines, locale, resolve) }}`}
      </Text>
    </View>
  );
}
