// @effect-diagnostics globalDate:off -- Visit records use the device clock, like the stamps they compare.
import {
  beginProjectVisit,
  newestSeenUpdatedAt,
  recordProjectVisit,
  type ProjectVisitStorage,
} from "@t3tools/shared/projectVisit";
import Storage from "expo-sqlite/kv-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "@react-navigation/native";

const sessionBox = new Map<string, string>();

const sessionStorage: ProjectVisitStorage = {
  getItem: (key) => sessionBox.get(key) ?? null,
  setItem: (key, value) => {
    sessionBox.set(key, value);
  },
};

const persistentStorage: ProjectVisitStorage = {
  getItem: (key) => {
    try {
      return Storage.getItemSync(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    Storage.setItemSync(key, value);
  },
};

function recordMobileVisit(projectKey: string, seenAt: string | null) {
  recordProjectVisit(persistentStorage, projectKey, seenAt, Date.now());
}

/** The baseline this visit compares against, chosen once when the dashboard mounts. */
export function useMobileProjectVisitBaseline(projectKey: string): string | null {
  const [lastVisitedAt] = useState(() => {
    try {
      return beginProjectVisit(persistentStorage, sessionStorage, projectKey, Date.now());
    } catch {
      return null;
    }
  });
  return lastVisitedAt;
}

/**
 * Records what the reader saw. `seen` is null until a live load settles; the first settled
 * stamp is stored at once so a killed app keeps it, and every blur, unmount or trip to the
 * background stores the newest one. A component, not a hook, so the dashboard calls no hook
 * after its derivations and React Compiler can cache them.
 */
export function MobileProjectVisitRecorder({
  projectKey,
  seen,
}: {
  readonly projectKey: string;
  readonly seen: readonly { readonly updatedAt: string }[] | null;
}) {
  const latest = useRef<string | null>(null);
  const seenAt = seen ? newestSeenUpdatedAt(seen.map((thread) => thread.updatedAt)) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newest settled stamp for the leave listeners; the first one is stored right away
  useEffect(() => {
    if (seenAt === null) return;
    const first = latest.current === null;
    latest.current = seenAt;
    if (first) recordMobileVisit(projectKey, seenAt);
  }, [projectKey, seenAt]);
  useFocusEffect(
    useCallback(() => {
      return () => recordMobileVisit(projectKey, latest.current);
    }, [projectKey]),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the visit when the app leaves the foreground
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") recordMobileVisit(projectKey, latest.current);
    });
    return () => subscription.remove();
  }, [projectKey]);
  return null;
}
