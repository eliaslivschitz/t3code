import {
  beginProjectVisit,
  finishProjectVisit,
  type ProjectVisitStorage,
} from "@t3tools/shared/projectVisit";
import Storage from "expo-sqlite/kv-store";
import { useCallback, useEffect } from "react";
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

export function beginMobileProjectVisit(projectKey: string) {
  try {
    return beginProjectVisit(persistentStorage, sessionStorage, projectKey);
  } catch {
    return null;
  }
}

export function finishMobileProjectVisit(projectKey: string, seenAt: string | null) {
  finishProjectVisit(persistentStorage, projectKey, seenAt);
}

export function useFinishMobileProjectVisit(projectKey: string, seenAt: string | null) {
  useFocusEffect(
    useCallback(() => {
      return () => finishMobileProjectVisit(projectKey, seenAt);
    }, [projectKey, seenAt]),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the visit when the app leaves the foreground
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") finishMobileProjectVisit(projectKey, seenAt);
    });
    return () => subscription.remove();
  }, [projectKey, seenAt]);
}
