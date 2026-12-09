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

function beginMobileVisit(projectKey: string) {
  try {
    return beginProjectVisit(persistentStorage, projectKey, Date.now());
  } catch {
    return null;
  }
}

/**
 * The baseline this visit compares against. The dashboard stays mounted under a pushed thread
 * and in the background, so every return asks again: a short hop keeps the baseline, and a
 * longer absence starts a new visit.
 */
export function useMobileProjectVisitBaseline(projectKey: string): string | null {
  const [lastVisitedAt, setLastVisitedAt] = useState(() => beginMobileVisit(projectKey));
  useFocusEffect(
    useCallback(() => {
      setLastVisitedAt(beginMobileVisit(projectKey));
    }, [projectKey]),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a return to the foreground may start a new visit
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") setLastVisitedAt(beginMobileVisit(projectKey));
    });
    return () => subscription.remove();
  }, [projectKey]);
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newest settled stamp for the leave listeners; the first one is stored right away
  useEffect(() => {
    if (seen === null) return;
    const seenAt = newestSeenUpdatedAt(
      seen.map((thread) => thread.updatedAt),
      Date.now(),
    );
    if (seenAt === null) return;
    const first = latest.current === null;
    latest.current = seenAt;
    if (first) recordMobileVisit(projectKey, seenAt);
  }, [projectKey, seen]);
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
