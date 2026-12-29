import { toServerClock } from "@t3tools/client-runtime/clock";
import { threadStatisticsView } from "@t3tools/client-runtime/thread-statistics";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";

import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";

/** When the thread started, how long it took, and what it used. */
export function useThreadStatistics(threadRef: ScopedThreadRef | null) {
  const { data, isPending } = useEnvironmentQuery(
    threadRef &&
      threadEnvironment.statistics({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      }),
  );
  const nowMs = useNowMinuteMs(data?.workingAt != null);
  const m = useMessages();
  const locale = useFormattingLocale();
  return {
    isPending,
    view:
      threadRef &&
      data &&
      threadStatisticsView(data, {
        nowMs: toServerClock(threadRef.environmentId, nowMs),
        isPending,
        m,
        locale,
      }),
  };
}
