import { assistantInbox } from "@t3tools/shared/assistantInbox";

export function isLiteInbox(environmentId: string, threadId: string) {
  return environmentId === liteEnvironmentId && threadId === liteThreadId;
}

export const previousLiteThreadId = "mcp:eee9fb48-92b6-486c-8fae-221736d7301c";
export const liteEnvironmentId =
  process.env.EXPO_PUBLIC_T3_LITE_ENVIRONMENT ?? assistantInbox.environmentId;
export const liteThreadId =
  process.env.EXPO_PUBLIC_T3_LITE_THREAD ??
  (liteEnvironmentId === assistantInbox.environmentId
    ? assistantInbox.threadId
    : previousLiteThreadId);
