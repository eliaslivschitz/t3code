import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

/** A value kept on the phone. Every screen shows and edits the same one. */
export function storedValue<T>(options: {
  readonly key: string;
  readonly fallback: T;
  readonly read: (saved: string) => T;
  readonly write: (value: T) => string;
}) {
  const { key, fallback, read, write } = options;
  let value = fallback;
  /** What the phone surely holds, once it was read. */
  let stored: { readonly value: T } | undefined;
  let loading: Promise<void> | undefined;
  let writing = Promise.resolve(true);
  let edits = 0;
  const listeners = new Set<() => void>();
  const show = (next: T) => {
    value = next;
    for (const listener of listeners) listener();
  };
  const parsed = (saved: string | null) => {
    try {
      return saved === null ? fallback : read(saved);
    } catch {
      return fallback;
    }
  };
  /** Undefined when the phone could not read it. What is saved is then unknown, not the fallback. */
  const load = async (): Promise<T | undefined> => {
    if (stored) return value;
    loading ??= SecureStore.getItemAsync(key)
      .then(
        (saved) => {
          stored = { value: parsed(saved) };
          show(stored.value);
        },
        () => undefined,
      )
      .finally(() => {
        loading = undefined;
      });
    await loading;
    return stored && value;
  };
  return {
    load,
    snapshot: (): T => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** How the last edit ended, once it did. */
    settled: () => writing,
    /** Everyone sees the edit at once, and loses it again when the phone could not store it. */
    update: async (edit: (current: T) => T): Promise<boolean> => {
      // An edit of something unknown would replace what is saved.
      if (!stored) await load();
      if (!stored) return false;
      const next = edit(value);
      const mine = ++edits;
      show(next);
      // Android does not promise to finish two writes in the order they were asked for.
      const written = writing
        .then(() => SecureStore.setItemAsync(key, write(next)))
        .then(
          () => {
            stored = { value: next };
            return true;
          },
          () => {
            if (stored && mine === edits) show(stored.value);
            return false;
          },
        );
      writing = written;
      return written;
    },
  };
}

export function useStoredValue<T>(
  store: Pick<ReturnType<typeof storedValue<T>>, "subscribe" | "snapshot">,
): T {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
