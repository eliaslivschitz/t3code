import { assistantInbox } from "@t3tools/contracts/assistantInbox";

export { assistantInbox };

export function isAssistantInbox(thread: { readonly id: string; readonly projectId: string }) {
  return thread.id === assistantInbox.threadId && thread.projectId === assistantInbox.projectId;
}
