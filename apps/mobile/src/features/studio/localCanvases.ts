import { createLocalCanvases, readShelf } from "@t3tools/client-runtime/studio/local-canvases";
import Storage from "expo-sqlite/kv-store";

const storage = {
  getItemSync: (key: string) => Storage.getItemSync(key),
  setItemSync: (key: string, value: string) => Storage.setItemSync(key, value),
};
export const mobileLocalCanvases = createLocalCanvases(storage);
export function readCameraMenu() {
  const hidden = new Set<string>();
  let first: string | undefined;
  try {
    for (const row of readShelf(storage, "menu.camera").canvases) {
      if (row && typeof row === "object" && "id" in row && typeof row.id === "string") {
        if ("available" in row && row.available === false) hidden.add(row.id);
        if ("current" in row && row.current === true) first = row.id;
      }
    }
  } catch {
    /* Leave the camera usable when preferences cannot be read. */
  }
  return { first, hidden };
}
