import { liveNotebook } from "@t3tools/client-runtime/voice-input";
import Storage from "expo-sqlite/kv-store";

const notebook = liveNotebook({
  read: (key) => Storage.getItemSync(key),
  write: (key, value) => Storage.setItemSync(key, value),
  keys: () => Storage.getAllKeysSync(),
});

export const mobileLiveNotebook = () => notebook;
