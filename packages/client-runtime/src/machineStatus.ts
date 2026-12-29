import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PhoneBridgeDeviceSummary,
  PhoneBridgeListResult,
  PhoneBridgeVariant,
} from "@t3tools/contracts/phoneBridge";
import type { ServerProcessDiagnosticsEntry } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";
import type * as AsyncResult from "effect/reactivity/AsyncResult";

export interface RunningProgram {
  readonly name: string;
  readonly processCount: number;
  /** Share of the whole machine, like its CPU gauge. Null until the CPU count is known. */
  readonly cpuPercent: number | null;
  readonly memoryBytes: number;
}

/** Linux reports a process by its main thread's name, and Node gives that thread its own. */
const NODE_MAIN_THREAD = /^(node-)?MainThread$/;

/** The processes T3 Code started on a machine, one row per program, largest first. */
export function runningPrograms(
  processes: ReadonlyArray<
    Pick<ServerProcessDiagnosticsEntry, "name" | "command" | "cpuPercent" | "rssBytes">
  >,
  cpuCount: number | null,
): ReadonlyArray<RunningProgram> {
  const programs = new Map<string, RunningProgram>();
  for (const process of processes) {
    const name = (process.name ?? process.command).replace(NODE_MAIN_THREAD, "node");
    const program = programs.get(name);
    programs.set(name, {
      name,
      processCount: (program?.processCount ?? 0) + 1,
      // A process reports its share of one CPU.
      cpuPercent: cpuCount ? (program?.cpuPercent ?? 0) + process.cpuPercent / cpuCount : null,
      memoryBytes: (program?.memoryBytes ?? 0) + process.rssBytes,
    });
  }
  return [...programs.values()].sort((left, right) => right.memoryBytes - left.memoryBytes);
}

export const PHONE_APP_NAMES: Record<PhoneBridgeVariant, string> = {
  plus: "T3Code+",
  host: "T3 Host",
};

export interface ConnectedPhone extends PhoneBridgeDeviceSummary {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
}

/** Phones with the app connected now. It connects to every machine it knows, so each is listed once. */
function connectedPhones(
  machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly devices: ReadonlyArray<PhoneBridgeDeviceSummary>;
  }>,
): ReadonlyArray<ConnectedPhone> {
  const phones = new Map<string, ConnectedPhone>();
  for (const { environmentId, devices } of machines) {
    for (const device of devices) {
      // A local door is the phone a server runs on, which is already listed as a machine.
      if (device.source !== "ws") continue;
      const phone = phones.get(device.clientId);
      phones.set(device.clientId, {
        ...(phone ?? device),
        environmentIds: [...(phone?.environmentIds ?? []), environmentId],
      });
    }
  }
  return [...phones.values()];
}

export function createConnectedPhonesAtom(input: {
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly phoneBridgeDevices: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: {};
  }) => Atom.Atom<AsyncResult.AsyncResult<PhoneBridgeListResult, unknown>>;
}): Atom.Atom<ReadonlyArray<ConnectedPhone>> {
  return Atom.make((get) =>
    connectedPhones(
      get(input.connectedEnvironmentIdsAtom).map((environmentId) => {
        const result = get(input.phoneBridgeDevices({ environmentId, input: {} }));
        return { environmentId, devices: result._tag === "Success" ? result.value.devices : [] };
      }),
    ),
  ).pipe(Atom.withLabel("connected-phones"));
}
