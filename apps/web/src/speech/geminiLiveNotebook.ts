import { liveNotebook } from "@t3tools/client-runtime/voice-input";

const notebook = liveNotebook({
  read: (key) => localStorage.getItem(key),
  write: (key, value) => localStorage.setItem(key, value),
  keys: () => Object.keys(localStorage),
});

const deviceNotebook = {
  ...notebook,
  subscribeCalls(listener: () => void) {
    const unsubscribe = notebook.subscribeCalls(listener);
    const changed = (event: StorageEvent) => {
      if (
        event.storageArea === localStorage &&
        (!event.key || event.key.startsWith("t3.gemini-live."))
      ) {
        notebook.invalidateCalls();
      }
    };
    window.addEventListener("storage", changed);
    notebook.invalidateCalls();
    return () => {
      window.removeEventListener("storage", changed);
      unsubscribe();
    };
  },
};

export const webLiveNotebook = () => deviceNotebook;
