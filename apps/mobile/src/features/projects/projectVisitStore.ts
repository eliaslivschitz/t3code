import { stampProjectVisit } from "@t3tools/shared/projectVisit";
import Storage from "expo-sqlite/kv-store";

export function stampMobileProjectVisit(projectKey: string) {
  try {
    return stampProjectVisit(
      {
        getItem: (key) => Storage.getItemSync(key),
        setItem: (key, value) => {
          Storage.setItemSync(key, value);
        },
      },
      projectKey,
    );
  } catch {
    return null;
  }
}
