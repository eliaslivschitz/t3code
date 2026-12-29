import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

const MODEL_KEY_PREFIX = "model:";
const MAGIC_KEY_PREFIX = "magic:";
const LEGACY_SECTION_KEY_PREFIX = "legacy-models:";
const SUB_PROVIDER_SECTION_KEY_PREFIX = "sub-provider:";

export function modelPickerModelKey(instanceId: ProviderInstanceId, slug: string): string {
  return `${MODEL_KEY_PREFIX}${instanceId.length}:${instanceId}${slug}`;
}

/** A model's row in the Magic Composer section, apart from its row in Favorites below it. */
export function modelPickerMagicKey(instanceId: ProviderInstanceId, slug: string): string {
  return `${MAGIC_KEY_PREFIX}${modelPickerModelKey(instanceId, slug)}`;
}

/** Reads a model row's key, including a Magic Composer row's. */
export function parseModelPickerModelKey(
  key: string,
): { instanceId: ProviderInstanceId; slug: string } | null {
  const modelKey = key.startsWith(MAGIC_KEY_PREFIX) ? key.slice(MAGIC_KEY_PREFIX.length) : key;
  if (!modelKey.startsWith(MODEL_KEY_PREFIX)) {
    return null;
  }
  const encoded = modelKey.slice(MODEL_KEY_PREFIX.length);
  const separatorIndex = encoded.indexOf(":");
  if (separatorIndex === -1) {
    return null;
  }

  const instanceIdLengthText = encoded.slice(0, separatorIndex);
  if (!/^\d+$/.test(instanceIdLengthText)) {
    return null;
  }

  const instanceIdLength = Number(instanceIdLengthText);
  const value = encoded.slice(separatorIndex + 1);
  if (!Number.isSafeInteger(instanceIdLength) || instanceIdLength > value.length) {
    return null;
  }

  return {
    instanceId: value.slice(0, instanceIdLength) as ProviderInstanceId,
    slug: value.slice(instanceIdLength),
  };
}

export function modelPickerLegacySectionKey(instanceId: ProviderInstanceId): string {
  return `${LEGACY_SECTION_KEY_PREFIX}${instanceId}`;
}

export function parseModelPickerLegacySectionKey(key: string): ProviderInstanceId | null {
  return key.startsWith(LEGACY_SECTION_KEY_PREFIX)
    ? (key.slice(LEGACY_SECTION_KEY_PREFIX.length) as ProviderInstanceId)
    : null;
}

export function modelPickerSubProviderSectionKey(
  instanceId: ProviderInstanceId,
  subProvider: string,
): string {
  return `${SUB_PROVIDER_SECTION_KEY_PREFIX}${instanceId.length}:${instanceId}${subProvider}`;
}
