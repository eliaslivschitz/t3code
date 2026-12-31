import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { GrokCloudSettings } from "@t3tools/contracts/settings";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  parseCliVersionResult,
  type ServerProviderDraft,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { readStoredCursorApiKey } from "@t3tools/provider-cursor/server/credentialStore";
import * as CursorSdkCatalog from "@t3tools/provider-cursor/server/CursorSdkCatalog";
import {
  buildInitialCursorProviderSnapshot,
  checkCursorProviderStatus,
} from "@t3tools/provider-cursor/server/status";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ProviderDriverError } from "../provider/Errors.ts";
import {
  type CloudMachineProgram,
  cloudMachineSnapshot,
  noTextGeneration,
} from "./cloudMachineDriver.ts";
import { cloudMachineCapabilities, GROK_CLOUD_DRIVER } from "./cloudMachineCapabilities.ts";

const GROK_BUILD_INSTANCE = ProviderInstanceId.make("cursor");
const DEFAULT_COMMAND = "grok";
const decodeSettings = Schema.decodeSync(GrokCloudSettings);

const PROGRAM: CloudMachineProgram = {
  machine: "Grok Cloud",
  program: "unified Grok",
  minimumVersion: "2.0.1",
};

/** The plan covers these in the cloud. For every other vendor's model it asks for bought credit. */
const isPlanModel = (slug: string) => /^(?:default$|grok-|composer-)/u.test(slug);

export type GrokCloudDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | ProviderHost.ProviderHost;

export const GrokCloudDriver: ProviderDriver<GrokCloudSettings, GrokCloudDriverEnv> = {
  driverKind: GROK_CLOUD_DRIVER,
  metadata: { displayName: "Grok Cloud", supportsMultipleInstances: true },
  configSchema: GrokCloudSettings,
  defaultConfig: (): GrokCloudSettings => decodeSettings({}),
  create: Effect.fn("GrokCloudDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const httpClient = yield* HttpClient.HttpClient;
    const host = yield* ProviderHost.ProviderHost;
    const home = yield* HostProcess.HomeDirectory;
    const windows = (yield* HostProcess.Platform) === "win32";
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      environment,
      yield* HostProcess.Environment,
    );
    // Its installer changes PATH only for programs started later.
    const installed = path.join(home, ".grok", "bin", windows ? "grok.exe" : "grok");
    const binaryPath = Effect.gen(function* () {
      const exists = yield* fileSystem.exists(installed).pipe(Effect.orElseSucceed(() => false));
      const program =
        config.binaryPath === DEFAULT_COMMAND && exists
          ? installed
          : expandHomePath(config.binaryPath, home);
      const command = yield* resolveSpawnCommand(program, [], { env: processEnvironment });
      // A launcher script would cut the message at its first line break.
      return command.shell ? undefined : program;
    });
    const apiKey = readStoredCursorApiKey(GROK_BUILD_INSTANCE).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.map((stored) => processEnvironment.CURSOR_API_KEY?.trim() || stored),
      Effect.provideService(ProviderHost.ProviderHost, host),
    );
    const effectiveConfig = { ...config, enabled } satisfies GrokCloudSettings;
    const catalogSettings = { enabled, customModels: config.customModels };
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: GROK_CLOUD_DRIVER,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: GROK_CLOUD_DRIVER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const toSnapshot = (draft: ServerProviderDraft) =>
      stampIdentity(
        cloudMachineSnapshot(
          PROGRAM,
          {
            ...draft,
            models: draft.models.filter(({ slug, isCustom }) => isCustom || isPlanModel(slug)),
          },
          undefined,
        ),
      );
    const readVersion = Effect.gen(function* () {
      const program = yield* binaryPath;
      if (program === undefined) return null;
      const command = yield* resolveSpawnCommand(program, ["--version"], {
        env: processEnvironment,
      });
      return parseCliVersionResult(
        yield* spawnAndCollect(
          DEFAULT_COMMAND,
          ChildProcess.make(command.command, command.args, {
            env: processEnvironment,
            stdin: "ignore",
          }),
        ).pipe(Effect.timeout("15 seconds")),
      );
    }).pipe(Effect.orElseSucceed(() => null));
    const checkProvider = Effect.gen(function* () {
      const key = yield* apiKey;
      const [draft, version] = yield* Effect.all(
        [
          checkCursorProviderStatus(catalogSettings, {
            ...processEnvironment,
            CURSOR_API_KEY: key,
          }),
          enabled ? readVersion : Effect.succeed(null),
        ],
        { concurrency: "unbounded" },
      );
      // Without its program or a sign-in there is no cloud to offer, so menus leave it out.
      const missing =
        key === undefined
          ? "Sign in to Grok Build first: Grok Cloud uses the same sign-in. If you use an API key instead, add CURSOR_API_KEY to the Grok Cloud settings too."
          : version === null
            ? `Grok Cloud needs the unified Grok program on this computer. To install it, run: ${
                windows
                  ? "irm https://x.ai/cli/unified/install.ps1 | iex"
                  : "curl -fsSL https://x.ai/cli/unified/install.sh | bash"
              }`
            : undefined;
      return toSnapshot(
        !enabled
          ? draft
          : missing === undefined
            ? { ...draft, version }
            : { ...draft, installed: false, version, status: "error", message: missing },
      );
    });
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<GrokCloudSettings>>({
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: GROK_CLOUD_DRIVER,
            packageName: null,
          }),
        ),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      // Grok Build watches the same sign-in once this one is ready.
      refreshOnInterval: (current) => current.status !== "ready",
      initialSnapshot: () =>
        buildInitialCursorProviderSnapshot(catalogSettings).pipe(Effect.map(toSnapshot)),
      checkProvider: checkProvider.pipe(
        Effect.provide(CursorSdkCatalog.layer),
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: GROK_CLOUD_DRIVER,
            instanceId,
            detail: "Failed to build the Grok Cloud snapshot.",
            cause,
          }),
      ),
    );
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: GROK_CLOUD_DRIVER,
      getCapabilities: () => Effect.succeed(cloudMachineCapabilities),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("./GrokCloudAdapter.ts"),
      create: ({ makeGrokCloudAdapter }) =>
        makeGrokCloudAdapter({
          instanceId,
          binaryPath,
          environment: processEnvironment,
          apiKey,
        }),
    });
    return {
      instanceId,
      driverKind: GROK_CLOUD_DRIVER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration: noTextGeneration(PROGRAM.machine),
    } satisfies ProviderInstance;
  }),
};
