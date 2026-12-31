import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ClaudeCloudSettings, ClaudeSettings } from "@t3tools/contracts/settings";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { resolveClaudeModelCatalog } from "../provider/ClaudeModelCatalog.ts";
import {
  checkClaudeProviderStatus,
  makePendingClaudeProvider,
  probeClaudeCapabilities,
} from "../provider/ClaudeProvider.ts";
import {
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
} from "../provider/Drivers/ClaudeHome.ts";
import { ProviderDriverError } from "../provider/Errors.ts";
import {
  type CloudMachineProgram,
  cloudMachineSnapshot,
  noTextGeneration,
} from "./cloudMachineDriver.ts";
import { CLAUDE_CLOUD_DRIVER, cloudMachineCapabilities } from "./cloudMachineCapabilities.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const decodeSettings = Schema.decodeSync(ClaudeCloudSettings);
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const PROGRAM: CloudMachineProgram = {
  machine: "Claude Cloud",
  program: "Claude Code",
  minimumVersion: "2.1.358",
  effortOption: "effort",
};

/** Sign-ins that reach models without a Claude account, so they own no cloud sessions. */
const OTHER_SIGN_INS: ReadonlySet<string> = new Set([
  "apiKey",
  "bedrock",
  "cloudProvider",
  "customEndpoint",
]);

export type ClaudeCloudDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | IdAllocator.IdAllocatorV2
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderHost.ProviderHost
  | ServerConfig.ServerConfig;

export const ClaudeCloudDriver: ProviderDriver<ClaudeCloudSettings, ClaudeCloudDriverEnv> = {
  driverKind: CLAUDE_CLOUD_DRIVER,
  metadata: { displayName: "Claude Cloud", supportsMultipleInstances: true },
  configSchema: ClaudeCloudSettings,
  defaultConfig: (): ClaudeCloudSettings => decodeSettings({}),
  create: Effect.fn("ClaudeCloudDriver.create")(function* ({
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
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const home = yield* HostProcess.HomeDirectory;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const homePath = expandHomePath(config.homePath, home);
    const claudeSettings = {
      ...decodeClaudeSettings({}),
      enabled,
      binaryPath: expandHomePath(config.binaryPath, home),
      homePath,
      customModels: config.customModels,
    } satisfies ClaudeSettings;
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: claudeSettings.binaryPath,
      homePath,
    } satisfies ClaudeCloudSettings;
    const processEnvironment = yield* mergeClaudeProcessEnvironment(
      claudeSettings,
      environment,
      yield* HostProcess.Environment,
    );
    const claudeEnvironment = yield* makeClaudeEnvironment(claudeSettings, processEnvironment);
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: CLAUDE_CLOUD_DRIVER,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: CLAUDE_CLOUD_DRIVER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const currentCatalog = modelCatalog
      .current(CLAUDE_DRIVER)
      .pipe(Effect.map(resolveClaudeModelCatalog));
    const toSnapshot = (draft: ServerProviderDraft) =>
      stampIdentity(
        cloudMachineSnapshot(
          PROGRAM,
          draft,
          draft.auth.type === undefined || !OTHER_SIGN_INS.has(draft.auth.type)
            ? undefined
            : "Claude Cloud needs a Claude subscription sign-in. Run `claude auth login`.",
        ),
      );
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<ClaudeCloudSettings>
    >({
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: CLAUDE_CLOUD_DRIVER,
            packageName: null,
          }),
        ),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      // The Claude provider watches the same sign-in; this check starts one more Claude.
      refreshOnInterval: (current) =>
        current.status !== "ready" &&
        (current.auth.type === undefined || !OTHER_SIGN_INS.has(current.auth.type)),
      initialSnapshot: () =>
        currentCatalog.pipe(
          Effect.flatMap((catalog) => makePendingClaudeProvider(claudeSettings, catalog)),
          Effect.map(toSnapshot),
        ),
      checkProvider: currentCatalog.pipe(
        Effect.flatMap((catalog) =>
          checkClaudeProviderStatus(
            claudeSettings,
            () =>
              probeClaudeCapabilities(claudeSettings, processEnvironment, stateDir).pipe(
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
              ),
            processEnvironment,
            stateDir,
            catalog,
          ),
        ),
        Effect.map(toSnapshot),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: CLAUDE_CLOUD_DRIVER,
            instanceId,
            detail: "Failed to build the Claude Cloud snapshot.",
            cause,
          }),
      ),
    );
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: CLAUDE_CLOUD_DRIVER,
      getCapabilities: () => Effect.succeed(cloudMachineCapabilities),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("./ClaudeCloudAdapter.ts"),
      create: ({ makeClaudeCloudAdapter }) =>
        makeClaudeCloudAdapter({
          instanceId,
          binaryPath: effectiveConfig.binaryPath,
          environment: claudeEnvironment,
          folder: path.join(stateDir, "claude-cloud"),
        }),
    });
    return {
      instanceId,
      driverKind: CLAUDE_CLOUD_DRIVER,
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
