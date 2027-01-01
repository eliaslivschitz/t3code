import type { StudioLocalCanvases, StudioLocalShelf, StudioLocalShelfUpdate } from "./host.ts";
import type { Json } from "./protocol.ts";

export interface SyncKeyValueStorage {
  readonly getItemSync: (key: string) => string | null;
  readonly setItemSync: (key: string, value: string) => void;
}

const keyOf = (feature: string) => `t3code.studio.shelf.v1:${feature}`;
const corruptKeyOf = (feature: string) => `${keyOf(feature)}.corrupt`;

const idOf = (value: unknown): string | null => {
  if (!value || typeof value !== "object") return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
};

/** An id is the base-36 save time. Older ids were shorter random strings. */
const savedAt = (value: unknown) => {
  const id = idOf(value);
  return id && id.length >= 8 ? parseInt(id, 36) : 0;
};

export function readShelf(storage: SyncKeyValueStorage, feature: string): StudioLocalShelf {
  const key = keyOf(feature);
  const raw = storage.getItemSync(key);
  if (!raw) return { canvases: [], dropped: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    // Preserve unreadable bytes instead of silently overwriting them on the next write.
    if (storage.getItemSync(corruptKeyOf(feature)) === null) {
      storage.setItemSync(corruptKeyOf(feature), raw);
    }
    throw error;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (storage.getItemSync(corruptKeyOf(feature)) === null) {
      storage.setItemSync(corruptKeyOf(feature), raw);
    }
    throw new Error(`Invalid local canvas shelf for ${feature}`);
  }
  const shelf = parsed as Partial<StudioLocalShelf>;
  return {
    canvases: Array.isArray(shelf.canvases) ? (shelf.canvases as readonly Json[]) : [],
    dropped: Array.isArray(shelf.dropped)
      ? shelf.dropped.filter((id): id is string => typeof id === "string")
      : [],
  };
}

function applyShelfUpdate(
  current: StudioLocalShelf,
  patch: StudioLocalShelfUpdate,
): StudioLocalShelf {
  const undrop = new Set(patch.undrop ?? []);
  const dropped = [
    ...new Set([...current.dropped.filter((id) => !undrop.has(id)), ...(patch.drop ?? [])]),
  ];
  const gone = new Set(dropped);
  const removed = new Set([...(patch.remove ?? []), ...dropped]);
  const incoming = patch.put ?? [];
  const nextById = new Map<string, Json>();
  const withoutId: Json[] = [];
  for (const item of current.canvases) {
    const id = idOf(item);
    if (id === null) {
      withoutId.push(item);
      continue;
    }
    if (!removed.has(id)) nextById.set(id, item);
  }
  for (const item of incoming) {
    const id = idOf(item);
    if (id === null) {
      withoutId.push(item);
      continue;
    }
    if (!gone.has(id) && !removed.has(id)) nextById.set(id, item);
  }
  return {
    canvases: [...[...nextById.values()].sort((a, b) => savedAt(b) - savedAt(a)), ...withoutId],
    dropped,
  };
}

export function createLocalCanvases(storage: SyncKeyValueStorage): StudioLocalCanvases {
  return {
    read: async (feature) => {
      const raw = storage.getItemSync(keyOf(feature));
      if (!raw) return null;
      return readShelf(storage, feature);
    },
    update: async (patch) => {
      const current = readShelf(storage, patch.feature);
      const next = applyShelfUpdate(current, patch);
      storage.setItemSync(keyOf(patch.feature), JSON.stringify(next));
      return next;
    },
  };
}
