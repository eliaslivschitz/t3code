// The personal build uses a separate inbox from Lite. Titles and sidebar state can change.
export const assistantInbox = {
  environmentId: "db0adc8a-8db5-4f33-a9f2-4d5a8a6845e6",
  projectId: "d281fbc4-f90e-4a2b-b8eb-0a435951bdba",
  threadId: "mcp:launch:ad035a2f0c3b4cbf87c42a707526cddb3c01ab08c12c072d51be1aacb48b1ce4",
} as const;

export function isAssistantInbox(thread: { readonly id: string; readonly projectId: string }) {
  return thread.id === assistantInbox.threadId && thread.projectId === assistantInbox.projectId;
}
