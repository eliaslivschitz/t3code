import type { BbHistoryStatus } from "@t3tools/contracts/projectDashboard";

interface BbThread {
  id: string;
  title: string;
  provider: string;
  updated: number;
  archived: number | null;
}
interface BbMessage {
  role: "user" | "assistant";
  timestampMs: number;
  threadId: string;
  nativeSessionId: string | null;
  nativeTurnId: string | null;
}
interface BbUsageTurn {
  startedAt?: string;
  completedAt?: string;
  threadId: string;
  providerId: string;
  providerThreadId: string;
  nativeSessionId: string | null;
  nativeTurnId: string;
  model: string | null;
  complete: number;
  reportedUsd: null;
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  cacheCreationTokens: number | null;
  reasoningTokens: number | null;
}
interface Archive {
  status: BbHistoryStatus;
  threads: BbThread[];
  messages: BbMessage[];
  turns: BbUsageTurn[];
}

export const emptyBbHistory = (status: BbHistoryStatus): Archive => ({
  status,
  threads: [],
  messages: [],
  turns: [],
});
