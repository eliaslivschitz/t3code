import { toServerClock } from "@t3tools/client-runtime/clock";
import { threadStatisticsView } from "@t3tools/client-runtime/thread-statistics";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function useThreadStatistics({ environmentId, threadId }: ScopedThreadRef) {
  const { data, isPending } = useEnvironmentQuery(
    threadEnvironment.statistics({ environmentId, input: { threadId } }),
  );
  const nowMs = toServerClock(environmentId, Date.parse(`${useNowMinute()}:00Z`));
  const m = useMessages();
  const locale = useFormattingLocale();
  return { isPending, view: data && threadStatisticsView(data, { nowMs, isPending, m, locale }) };
}

/** When the thread started, how long it took, and what it used. */
export function ThreadStatistics({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { view, isPending } = useThreadStatistics(threadRef);
  const gt = useGT();
  // About the size of the statistics, so the page moves little when they arrive.
  if (view === null) return isPending ? <div className="h-32" /> : null;

  return (
    <section aria-label={gt`Thread statistics`}>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-x-3 gap-y-3">
        {view.cells.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 font-medium tabular-nums">{value ?? "…"}</dd>
          </div>
        ))}
      </dl>
      {view.helpers && (
        <p className="mt-3 text-xs text-muted-foreground tabular-nums">{view.helpers}</p>
      )}
      <Collapsible className="mt-2">
        <CollapsibleTrigger className="group flex min-h-8 items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronRightIcon className="size-3.5 group-data-panel-open:rotate-90" aria-hidden />
          {view.howMeasured}
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ul className="flex flex-col gap-1.5 ps-4.5 pb-1 text-xs leading-relaxed text-muted-foreground">
            {view.explanations.map((explanation) => (
              <li key={explanation}>{explanation}</li>
            ))}
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}

/** The same in one line, for a page an agent wrote. */
export function ThreadStatisticsLine({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { view } = useThreadStatistics(threadRef);
  if (view === null) return null;
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums"
        />
      }
      label={view.line}
      side="bottom"
    >
      {view.line}
    </SharedTooltipTrigger>
  );
}
