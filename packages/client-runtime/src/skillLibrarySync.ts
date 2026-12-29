// Carries T3's single central personal skill library between connected environments:
// primary environments sync two-way; secondary environments pull from the primaries.

import type {
  SkillSyncExportResult,
  SkillSyncImportInput,
  SkillSyncImportResult,
  SkillSyncManifest,
} from "@t3tools/contracts/agentTools";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { planSkillLibrarySync, type SkillSyncMachine } from "@t3tools/shared/skillLibrarySync";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { type AtomCommand, runAtomCommand } from "./state/runtime.ts";
import { sessionHasScope } from "./state/session.ts";

export function createSkillLibrarySync(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly skillSyncManifest: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<AsyncResult.AsyncResult<SkillSyncManifest, unknown>>;
  readonly skillList: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<unknown>;
  readonly skillSyncExport: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: { readonly name: string } },
    SkillSyncExportResult,
    unknown
  >;
  readonly skillSyncImport: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: SkillSyncImportInput },
    SkillSyncImportResult,
    unknown
  >;
}) {
  const machinesAtom = Atom.make((get): ReadonlyArray<SkillSyncMachine> => {
    const connected = [...get(input.presentationsAtom)].flatMap(
      ([environmentId, { connection, serverConfig }]) => {
        if (
          connection.phase !== "connected" ||
          serverConfig?.environment.capabilities.skillLibrarySync !== true
        ) {
          return [];
        }
        const session = get(input.sessionStateAtom(environmentId));
        const canRead = sessionHasScope(session, AuthFilesystemReadScope);
        const canWrite = sessionHasScope(session, AuthFilesystemWriteScope);
        if (!canRead && !canWrite) return [];
        return [{ environmentId, canRead, canWrite }];
      },
    );
    if (connected.length < 2) return [];
    return connected.flatMap(({ environmentId, canRead, canWrite }) => {
      const result = get(input.skillSyncManifest({ environmentId, input: {} }));
      const manifest = AsyncResult.getOrElse(result, () => null);
      if (manifest === null) return [];
      return [
        {
          environmentId,
          role: manifest.role,
          entries: manifest.entries,
          canRead,
          canWrite,
        },
      ];
    });
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("skill-library-sync-machines"));

  const planAtom = Atom.make((get) => planSkillLibrarySync(get(machinesAtom))).pipe(
    Atom.withEquality(Equal.equals),
    Atom.withLabel("skill-library-sync-plan"),
  );

  return {
    /** True when at least two sync-capable environments are connected (with at least one primary). */
    activeAtom: Atom.make((get) => {
      const machines = get(machinesAtom);
      return machines.length > 1 && machines.some((machine) => machine.role === "primary");
    }),
    /** True when two or more primary environments are connected for two-way sync. */
    primaryCountAtom: Atom.make(
      (get) => get(machinesAtom).filter((machine) => machine.role === "primary").length,
    ),

    start(registry: AtomRegistry.AtomRegistry): () => void {
      const tried = new Set<string>();
      let running = false;
      let queued = false;

      const drain = async () => {
        if (running) {
          queued = true;
          return;
        }
        running = true;
        try {
          do {
            queued = false;
            const transfers = registry.get(planAtom);
            for (const transfer of transfers) {
              const key = JSON.stringify([
                transfer.fromEnvironmentId,
                transfer.toEnvironmentId,
                transfer.entry.name,
                transfer.entry.digest,
                transfer.entry.state,
                transfer.entry.updatedAt,
                transfer.stateOnly,
              ]);
              if (tried.has(key)) continue;
              tried.add(key);

              let importInput: SkillSyncImportInput;
              if (transfer.stateOnly) {
                importInput = { entry: transfer.entry, stateOnly: true };
              } else {
                const exported = await runAtomCommand(
                  registry,
                  input.skillSyncExport,
                  {
                    environmentId: transfer.fromEnvironmentId,
                    input: { name: transfer.entry.name },
                  },
                  { reportFailure: false, reportDefect: false },
                );
                if (exported._tag !== "Success") continue;
                importInput = {
                  entry: exported.value.entry,
                  files: exported.value.files,
                };
              }

              const imported = await runAtomCommand(
                registry,
                input.skillSyncImport,
                { environmentId: transfer.toEnvironmentId, input: importInput },
                { reportFailure: false, reportDefect: false },
              );
              if (imported._tag === "Success" && imported.value.applied) {
                registry.refresh(
                  input.skillSyncManifest({ environmentId: transfer.toEnvironmentId, input: {} }),
                );
                registry.refresh(
                  input.skillList({ environmentId: transfer.toEnvironmentId, input: {} }),
                );
              }
            }
          } while (queued);
        } finally {
          running = false;
        }
      };

      const stopPlan = registry.subscribe(planAtom, () => void drain(), { immediate: true });
      const stopMachines = registry.subscribe(machinesAtom, (machines) => {
        const connected = new Set(machines.map((machine) => machine.environmentId));
        for (const key of tried) {
          const parsed = JSON.parse(key) as [EnvironmentId, EnvironmentId];
          if (!connected.has(parsed[0]) || !connected.has(parsed[1])) tried.delete(key);
        }
      });
      return () => {
        stopPlan();
        stopMachines();
      };
    },
  };
}
