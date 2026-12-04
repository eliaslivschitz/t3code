import { liveNotebook } from "@t3tools/client-runtime/voice-input";
import Storage from "expo-sqlite/kv-store";

export const mobileLiveNotebook = () =>
  liveNotebook({
    read: (key) => Storage.getItemSync(key),
    write: (key, value) => Storage.setItemSync(key, value),
    keys: () => Storage.getAllKeysSync(),
  });
