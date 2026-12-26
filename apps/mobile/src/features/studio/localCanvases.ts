import { createLocalCanvases } from "@t3tools/client-runtime/studio/local-canvases";
import Storage from "expo-sqlite/kv-store";

export const mobileLocalCanvases = createLocalCanvases({
  getItemSync: (key) => Storage.getItemSync(key),
  setItemSync: (key, value) => Storage.setItemSync(key, value),
});
