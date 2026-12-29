import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import {
  type ConnectedPhone,
  createConnectedPhonesAtom,
  PHONE_APP_NAMES,
  runningPrograms,
} from "@t3tools/client-runtime/machine-status";
import { environmentWorkingThreadCounts } from "@t3tools/client-runtime/state/thread-inbox";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { projectCountLabels } from "@t3tools/shared/projectDashboardCopy";
import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useLocale, useMessages } from "gt-react";
import { ChevronRightIcon, SmartphoneIcon } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { formatBytes } from "../../lib/formatBytes";
import { useQuietThreadShells } from "../../state/entities";
import {
  type EnvironmentPresentation,
  useEnvironmentMachine,
  useEnvironments,
} from "../../state/environments";
import { environmentSummaries } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { ThreadDetailsMachineLoad } from "../chat/ThreadDetailsMachineLoad";
import { ConnectionStatusDot, connectionPhaseDotClassName } from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

const connectedPhonesAtom = createConnectedPhonesAtom({
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  phoneBridgeDevices: serverEnvironment.phoneBridgeDevices,
});

const NO_PHONES_ATOM = Atom.make<ReadonlyArray<ConnectedPhone>>([]);

const OpenMachinesSchema = Schema.Array(Schema.String);

/** Nothing here is polled for a tab nobody sees. */
const useTabVisible = () =>
  useSyncExternalStore(subscribeDocumentActivity, () => getDocumentActivity().visible);

/** The connected machines and phones above the projects: load, running work and processes. */
export function ProjectsFleetStrip() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const threads = useQuietThreadShells();
  const phones = useAtomValue(useTabVisible() ? connectedPhonesAtom : NO_PHONES_ATOM);
  const [openMachines, setOpenMachines] = useLocalStorage(
    "t3code:projects-open-processes",
    [],
    OpenMachinesSchema,
  );
  const working = environmentWorkingThreadCounts(threads);
  const machines = environments.filter((environment) => environment.entry.enabled);
  if (machines.length === 0) return null;
  const labels = new Map(
    machines.map((environment) => [environment.environmentId, environment.label] as const),
  );
  return (
    <section
      aria-label={gt`Devices`}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] items-start gap-2"
    >
      {machines.map((environment) => (
        <MachineCard
          key={environment.environmentId}
          environment={environment}
          workingCount={working.get(environment.environmentId) ?? 0}
          processesOpen={openMachines.includes(environment.environmentId)}
          onProcessesOpenChange={(open) =>
            setOpenMachines((ids) => [
              ...ids.filter((id) => id !== environment.environmentId),
              ...(open ? [environment.environmentId] : []),
            ])
          }
        />
      ))}
      {phones.map((phone) => (
        <PhoneCard
          key={phone.clientId}
          name={phone.deviceName}
          app={`${PHONE_APP_NAMES[phone.appVariant]} ${phone.appVersion}`}
          machines={phone.environmentIds.flatMap((id) => labels.get(id) ?? [])}
        />
      ))}
    </section>
  );
}

function CardHeader({
  dotClassName,
  icon,
  name,
  detail,
}: {
  readonly dotClassName: string;
  readonly icon: ReactNode;
  readonly name: string;
  readonly detail: string | null;
}) {
  return (
    <div className="flex items-center gap-2 px-4.5 pt-2.5 text-sm">
      <ConnectionStatusDot dotClassName={dotClassName} />
      {icon}
      <span dir="auto" className="min-w-0 flex-1 truncate font-medium">
        {name}
      </span>
      {detail ? <span className="shrink-0 text-xs text-muted-foreground">{detail}</span> : null}
    </div>
  );
}

function MachineCard({
  environment,
  workingCount,
  processesOpen,
  onProcessesOpenChange,
}: {
  readonly environment: EnvironmentPresentation;
  readonly workingCount: number;
  readonly processesOpen: boolean;
  readonly onProcessesOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { environmentId, connection, label } = environment;
  const kind = useEnvironmentMachine(environmentId);
  const canReadProcesses = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const connected = connection.phase === "connected";
  const header = (
    <CardHeader
      dotClassName={connectionPhaseDotClassName(connection.phase)}
      icon={
        <EnvironmentMachineIcon
          aria-hidden
          kind={kind}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      }
      name={label}
      detail={
        !connected
          ? connectionStatusTitle(connection, resolve)
          : workingCount > 0
            ? projectCountLabels(resolve).activeNow(workingCount)
            : null
      }
    />
  );
  const headerLink = (
    <Link
      to="/projects"
      search={{ machine: environmentId }}
      aria-label={gt`Open ${{ name: label }}`}
      className="block rounded-t-xl pb-1 outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {header}
    </Link>
  );
  if (!connected) return <div className="rounded-xl border bg-card pb-2.5">{headerLink}</div>;
  return (
    <div className="rounded-xl border bg-card">
      {headerLink}
      {/* The load appears with its first sample; the room is kept so the projects do not jump. */}
      <div className="min-h-22.5">
        <ThreadDetailsMachineLoad environmentId={environmentId} />
      </div>
      {canReadProcesses ? (
        <Collapsible open={processesOpen} onOpenChange={onProcessesOpenChange}>
          <div className="flex items-center justify-between gap-2 px-2.5 pb-2">
            <CollapsibleTrigger render={<Button size="xs" variant="ghost" />}>
              <ChevronRightIcon aria-hidden className="[[data-panel-open]_&]:rotate-90" />
              {gt`T3 Code processes`}
            </CollapsibleTrigger>
            {processesOpen ? (
              <Button
                size="xs"
                variant="ghost"
                render={<Link to="/settings/diagnostics" search={{ machine: environmentId }} />}
              >
                {gt`Diagnostics`}
              </Button>
            ) : null}
          </div>
          <CollapsiblePanel>
            <MachineProcesses environmentId={environmentId} />
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}

export function MachineProcesses({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const visible = useTabVisible();
  const diagnostics = useEnvironmentQuery(
    visible ? serverEnvironment.liveProcessDiagnostics({ environmentId, input: {} }) : null,
  );
  const host = useEnvironmentQuery(
    visible ? serverEnvironment.liveHostResources({ environmentId, input: {} }) : null,
  );
  const programs = runningPrograms(diagnostics.data?.processes ?? [], host.data?.cpuCount ?? null);
  if (programs.length === 0) {
    const error =
      diagnostics.error ??
      (diagnostics.data ? Option.getOrNull(diagnostics.data.error)?.message : undefined);
    return (
      <p className="px-4.5 pb-3 text-xs text-muted-foreground">
        {error ?? (diagnostics.data ? gt`No processes running.` : gt`Loading…`)}
      </p>
    );
  }
  return (
    <ul className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 gap-y-1 px-4.5 pb-3 text-xs tabular-nums">
      {programs.map((program) => (
        <li key={program.name} className="col-span-3 grid grid-cols-subgrid">
          <span className="flex min-w-0 gap-1.5">
            <span dir="ltr" className="truncate">
              {program.name}
            </span>
            {program.processCount > 1 ? (
              <span className="text-muted-foreground">{`×${program.processCount}`}</span>
            ) : null}
          </span>
          <span className="text-end text-muted-foreground">
            {program.cpuPercent === null ? null : `${Math.round(program.cpuPercent)}%`}
          </span>
          <span className="text-end">{formatBytes(program.memoryBytes)}</span>
        </li>
      ))}
    </ul>
  );
}

function PhoneCard({
  name,
  app,
  machines,
}: {
  readonly name: string;
  readonly app: string;
  readonly machines: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  return (
    <div className="rounded-xl border bg-card pb-2.5">
      <CardHeader
        dotClassName={connectionPhaseDotClassName("connected")}
        icon={<SmartphoneIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
        name={name}
        detail={app}
      />
      <p dir="auto" className="truncate px-4.5 pt-1 text-xs text-muted-foreground">
        {gt`Connected to ${{ machines: formatConjunctionList(machines, locale, resolve) }}`}
      </p>
    </div>
  );
}
