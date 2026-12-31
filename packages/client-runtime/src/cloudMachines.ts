import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { normalizeSelectionOptions } from "@t3tools/shared/model";

import { getProviderClient } from "./providerClients.ts";
import {
  isProviderSnapshotPickerReady,
  resolveProviderInstanceDisplayName,
} from "./state/providerInstanceDisplay.ts";

export interface CloudMachineOption {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
  /** What choosing this machine selects. */
  readonly selection: ModelSelection;
}

export interface CloudMachines {
  readonly options: ReadonlyArray<CloudMachineOption>;
  readonly selected: CloudMachineOption | null;
  /** What choosing one of the user's own machines selects while a cloud machine is selected. */
  readonly localSelection: ModelSelection | null;
}

/** Whether this provider works on its vendor's machines instead of the user's. */
export function isCloudMachineDriver(driver: string | null | undefined): boolean {
  return getProviderClient(driver)?.cloudFor !== undefined;
}

const canReceiveWork = (provider: ServerProvider): boolean =>
  provider.enabled &&
  provider.installed &&
  provider.availability !== "unavailable" &&
  isProviderSnapshotPickerReady(provider);

/** The same model on another provider where it has it, otherwise that provider's default model. */
function moveSelection(current: ModelSelection | null, to: ServerProvider): ModelSelection | null {
  const same = to.models.find((model) => model.slug === current?.model);
  if (same !== undefined && current !== null) {
    return normalizeSelectionOptions(
      { ...current, instanceId: to.instanceId },
      to.driver,
      same.capabilities,
    );
  }
  const model = to.models.find((candidate) => candidate.isDefault) ?? to.models[0];
  return model === undefined ? null : { instanceId: to.instanceId, model: model.slug };
}

/**
 * The cloud machines "Run on" offers. One that cannot take work now shows only while selected.
 * `lastLocal` is the model the user last chose for their own machines.
 */
export function resolveCloudMachines(
  providers: ReadonlyArray<ServerProvider>,
  current: ModelSelection | null,
  lastLocal: ModelSelection | null,
): CloudMachines {
  const options = providers.flatMap((provider): CloudMachineOption[] => {
    const isSelected = provider.instanceId === current?.instanceId;
    if (
      !isCloudMachineDriver(provider.driver) ||
      !(isSelected || (canReceiveWork(provider) && provider.auth.status === "authenticated"))
    ) {
      return [];
    }
    const selection = isSelected ? current : moveSelection(current, provider);
    return selection === null
      ? []
      : [
          {
            instanceId: provider.instanceId,
            label: resolveProviderInstanceDisplayName(provider),
            selection,
          },
        ];
  });
  const selected = options.find((option) => option.instanceId === current?.instanceId) ?? null;
  if (selected === null) return { options, selected, localSelection: null };
  const cloudFor = getProviderClient(
    providers.find((provider) => provider.instanceId === selected.instanceId)?.driver,
  )?.cloudFor;
  const own = providers.filter(
    (provider) => provider.enabled && !isCloudMachineDriver(provider.driver),
  );
  const ready = own.filter(canReceiveWork);
  // Going back always works: a provider that needs attention says so in the composer.
  const target =
    ready.find((provider) => provider.instanceId === lastLocal?.instanceId) ??
    ready.find((provider) => provider.driver === cloudFor) ??
    ready[0] ??
    own.find((provider) => provider.models.length > 0);
  return {
    options,
    selected,
    localSelection:
      target === undefined
        ? null
        : moveSelection(target.instanceId === lastLocal?.instanceId ? lastLocal : current, target),
  };
}
