import { assistantInput, createAssistantPipelines } from "@t3tools/client-runtime/voice-input";
import Storage from "expo-sqlite/kv-store";
import { phoneSteps } from "./phoneSteps";

export const mobileAssistantPipelines = createAssistantPipelines(Storage);
export const openMobileAssistantInput = assistantInput((input) =>
  phoneSteps.open({ ...input, localOnly: true }),
);
