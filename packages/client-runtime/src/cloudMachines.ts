import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  defaultInstanceIdForDriver,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { normalizeSelectionOptions } from "@t3tools/shared/model";

import { getProviderClient } from "./providerClients.ts";
import {
  isProviderSnapshotPickerReady,
  resolveProviderInstanceDisplayName,
} from "./state/providerInstanceDisplay.ts";

/** Whether this provider works on its vendor's machines instead of the user's. */
export function isCloudMachineDriver(driver: string | null | undefined): boolean {
  return getProviderClient(driver)?.cloudFor !== undefined;
}

/**
 * The provider a cloud machine belongs to. Clients show the two as one provider with a
 * Regular or Cloud choice; to the server they stay two instances.
 */
export function cloudMachineParentId(
  driver: string | null | undefined,
): ProviderInstanceId | undefined {
  const cloudFor = getProviderClient(driver)?.cloudFor;
  return cloudFor === undefined ? undefined : defaultInstanceIdForDriver(cloudFor);
}

/** `items` without the cloud machines whose own provider is enabled and among them. */
export function withoutCloudMachines<T>(
  items: ReadonlyArray<T>,
  read: (item: T) => {
    readonly instanceId: string;
    readonly driver: string;
    readonly enabled?: boolean;
  },
): ReadonlyArray<T> {
  const ids = new Set<string>(
    items
      .map(read)
      .filter(({ enabled }) => enabled !== false)
      .map(({ instanceId }) => instanceId),
  );
  return items.filter((item) => {
    const parent = cloudMachineParentId(read(item).driver);
    return parent === undefined || !ids.has(parent);
  });
}

export interface CloudChoice {
  /** The provider the model menu shows, whichever machine works. */
  readonly parentId: ProviderInstanceId;
  readonly cloudId: ProviderInstanceId;
  /** The cloud machine's own name, such as "Codex Cloud". */
  readonly label: string;
  readonly isCloud: boolean;
  /** What the choice that is not active selects; null while it can't take work. */
  readonly other: ModelSelection | null;
}

const canReceiveWork = (provider: ServerProvider): boolean =>
  provider.installed &&
  provider.availability !== "unavailable" &&
  provider.auth.status === "authenticated" &&
  isProviderSnapshotPickerReady(provider);

const optionIds = (provider: ServerProvider, model: string) =>
  new Set(
    provider.models
      .find(({ slug }) => slug === model)
      ?.capabilities?.optionDescriptors?.map(({ id }) => id),
  );

/**
 * The Regular or Cloud choice for the selected model, or null when its provider has no cloud to
 * offer. `providers` are the ones turned on for the project.
 */
export function resolveCloudChoice(
  providers: ReadonlyArray<ServerProvider>,
  current: ModelSelection | null,
  remembered: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => ReadonlyArray<ProviderOptionSelection> | undefined,
  isHidden: (instanceId: ProviderInstanceId, model: string) => boolean,
): CloudChoice | null {
  const selected = providers.find(({ instanceId }) => instanceId === current?.instanceId);
  if (current === null || selected === undefined) return null;
  const isCloud = isCloudMachineDriver(selected.driver);
  const cloud = isCloud
    ? selected
    : providers.find(
        (provider) =>
          cloudMachineParentId(provider.driver) === selected.instanceId && canReceiveWork(provider),
      );
  const parentId = isCloud ? cloudMachineParentId(selected.driver) : selected.instanceId;
  if (cloud === undefined || parentId === undefined) return null;
  const choice = {
    parentId,
    cloudId: cloud.instanceId,
    label: resolveProviderInstanceDisplayName(cloud),
    isCloud,
  };
  const target = isCloud ? providers.find(({ instanceId }) => instanceId === parentId) : cloud;
  if (target === undefined) return { ...choice, other: null };
  const models = target.models.filter(({ slug }) => !isHidden(target.instanceId, slug));
  const model =
    models.find(({ slug }) => slug === current.model) ??
    // Going back always works; going to the cloud never swaps the model.
    (isCloud ? (models.find(({ isDefault }) => isDefault) ?? models[0]) : undefined);
  if (model === undefined) return { ...choice, other: null };
  // The cloud takes fewer options, so its selection says nothing about the rest, such as Fast.
  const known = isCloud ? optionIds(cloud, current.model) : null;
  const rest = known
    ? (remembered(target.instanceId, model.slug)?.filter(({ id }) => !known.has(id)) ?? [])
    : [];
  return {
    ...choice,
    other: normalizeSelectionOptions(
      {
        instanceId: target.instanceId,
        model: model.slug,
        options: [...(current.options ?? []), ...rest],
      },
      target.driver,
      model.capabilities,
    ),
  };
}
