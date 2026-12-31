import { requireOptionalNativeModule } from "expo";

/** Whether this app is the phone's assistant. Only Android 12 and later let an app be one here. */
export type DefaultAssistant = "unsupported" | "other" | "chosen";

type AssistantModule = {
  defaultAssistant?(): DefaultAssistant;
  openAssistantSettings?(): Promise<boolean>;
  closeAssistant?(link: string | null): Promise<void>;
  takeAssistantPress?(): number | null;
  addListener(event: "onAssistantAgain", listener: () => void): { remove(): void };
};

const native = requireOptionalNativeModule<AssistantModule>("T3VoiceTranscription");

export const readDefaultAssistant = (): DefaultAssistant =>
  native?.defaultAssistant?.() ?? "unsupported";

export const openAssistantSettings = async () =>
  (await native?.openAssistantSettings?.().catch(() => false)) ?? false;

/** Closes the assistant's window. With a link it opens this app there, and an empty one just opens it. */
export const closeAssistantWindow = (link: string | null = null) =>
  void native?.closeAssistant?.(link).catch(() => {});

/** When the user pressed the assistant button that opened the window. Each press is given once. */
export const takeAssistantPress = (): number | null => native?.takeAssistantPress?.() ?? null;

/** The button was pressed again while the window is open. */
export function subscribeAssistantAgain(listener: () => void): () => void {
  if (!native?.closeAssistant) return () => {};
  const subscription = native.addListener("onAssistantAgain", listener);
  return () => subscription.remove();
}
