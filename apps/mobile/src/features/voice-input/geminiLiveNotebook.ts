import { liveNotebook, type LiveProvider } from "@t3tools/client-runtime/voice-input";
import Storage from "expo-sqlite/kv-store";

const notebook = liveNotebook({
  read: (key) => Storage.getItemSync(key),
  write: (key, value) => Storage.setItemSync(key, value),
  keys: () => Storage.getAllKeysSync(),
});

// A choice made from Lite must not switch the provider for project calls in Plus.
const personalProvider = "t3.assistant.provider.v1";
const personal = {
  ...notebook,
  provider: () => {
    const saved = Storage.getItemSync(personalProvider);
    return saved === "openai" || saved === "gemini" ? saved : notebook.provider();
  },
  selectProvider: (provider: LiveProvider) => {
    Storage.setItemSync(personalProvider, provider);
    notebook.invalidateCalls();
  },
};
// Lite's side chats can have different preferences. Reuse the original history and
// fall back to the existing installation's settings until the first exchange.
const liteSettings = liveNotebook({
  read: (key) => Storage.getItemSync("assistant." + key) ?? Storage.getItemSync(key),
  write: (key, value) => Storage.setItemSync("assistant." + key, value),
  keys: () => Storage.getAllKeysSync(),
});
export const liteAssistantBook = {
  ...personal,
  preferences: liteSettings.preferences,
  savePreferences: liteSettings.savePreferences,
};

export const selectLiveDefault = (provider: LiveProvider) => {
  Storage.removeItemSync(personalProvider);
  notebook.selectProvider(provider);
};

export const mobileLiveNotebook = (assistant = false) => (assistant ? personal : notebook);
