import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { CodexCloudSettings, CodexSettings } from "@t3tools/contracts/settings";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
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
import * as Scope from "effect/Scope";
import type * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { applyCodexModelCatalog } from "../provider/codexModelCatalog.ts";
import { checkCodexProviderStatus, makePendingCodexProvider } from "../provider/CodexProvider.ts";
import { ProviderDriverError } from "../provider/Errors.ts";
import {
  type CloudMachineProgram,
  cloudMachineSnapshot,
  noTextGeneration,
} from "./cloudMachineDriver.ts";
import { CODEX_CLOUD_DRIVER, cloudMachineCapabilities } from "./cloudMachineCapabilities.ts";

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const decodeSettings = Schema.decodeSync(CodexCloudSettings);
const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const PROGRAM: CloudMachineProgram = {
  machine: "Codex Cloud",
  program: "Codex",
  minimumVersion: "0.180.0",
  effortOption: "reasoningEffort",
};

export type CodexCloudDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | IdAllocator.IdAllocatorV2
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderHost.ProviderHost;

export const CodexCloudDriver: ProviderDriver<CodexCloudSettings, CodexCloudDriverEnv> = {
  driverKind: CODEX_CLOUD_DRIVER,
  metadata: { displayName: "Codex Cloud", supportsMultipleInstances: true },
  configSchema: CodexCloudSettings,
  defaultConfig: (): CodexCloudSettings => decodeSettings({}),
  create: Effect.fn("CodexCloudDriver.create")(function* ({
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
    const providerScope = yield* Scope.Scope;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const home = yield* HostProcess.HomeDirectory;
    const instanceEnvironment = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(environment, yield* HostProcess.Environment),
    );
    const homePath = expandHomePath(config.homePath, home);
    const processEnvironment = homePath
      ? { ...instanceEnvironment, CODEX_HOME: homePath }
      : instanceEnvironment;
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, home),
      homePath,
    } satisfies CodexCloudSettings;
    const codexSettings = {
      ...decodeCodexSettings({}),
      enabled,
      binaryPath: effectiveConfig.binaryPath,
      homePath,
      customModels: config.customModels,
    } satisfies CodexSettings;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: CODEX_CLOUD_DRIVER,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: CODEX_CLOUD_DRIVER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const currentCatalog = modelCatalog.current(CODEX_DRIVER);
    const toSnapshot = (
      draft: ServerProviderDraft,
      catalog: Effect.Success<typeof currentCatalog>,
    ) =>
      stampIdentity(
        cloudMachineSnapshot(
          PROGRAM,
          applyCodexModelCatalog(draft, catalog),
          draft.auth.type === "chatgpt"
            ? undefined
            : "Codex Cloud needs a ChatGPT sign-in. Run `codex login`.",
        ),
      );
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CodexCloudSettings>>(
      {
        resolveMaintenance: () =>
          Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({
              provider: CODEX_CLOUD_DRIVER,
              packageName: null,
            }),
          ),
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        // The Codex provider keeps its own usage fresh; a second probe here would add nothing.
        refreshOnInterval: (current) =>
          current.status !== "ready" && current.auth.status !== "unauthenticated",
        initialSnapshot: () =>
          Effect.zipWith(makePendingCodexProvider(codexSettings), currentCatalog, toSnapshot),
        checkProvider: Effect.zipWith(
          checkCodexProviderStatus(codexSettings, undefined, processEnvironment).pipe(
            Effect.provideService(Scope.Scope, providerScope),
          ),
          currentCatalog,
          toSnapshot,
          { concurrent: true },
        ).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: CODEX_CLOUD_DRIVER,
            instanceId,
            detail: "Failed to build the Codex Cloud snapshot.",
            cause,
          }),
      ),
    );
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: CODEX_CLOUD_DRIVER,
      getCapabilities: () => Effect.succeed(cloudMachineCapabilities),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("./CodexCloudAdapter.ts"),
      create: ({ makeCodexCloudAdapter }) =>
        makeCodexCloudAdapter({
          instanceId,
          binaryPath: effectiveConfig.binaryPath,
          environment: processEnvironment,
        }),
    });
    return {
      instanceId,
      driverKind: CODEX_CLOUD_DRIVER,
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
