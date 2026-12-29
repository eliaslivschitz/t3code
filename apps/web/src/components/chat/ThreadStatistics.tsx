import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { quotaBreakdownDriver } from "@t3tools/client-runtime/state/usage-attribution";
import { threadStatisticsView } from "@t3tools/client-runtime/thread-statistics";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useThreadShell } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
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

/** Opens the thread's provider in "Who used it", when that provider reports a limit. */
function useOpenUsageLimits(threadRef: ScopedThreadRef) {
  const shell = useThreadShell(threadRef);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const navigate = useNavigate();
  if (!shell) return null;
  const { environmentId } = threadRef;
  const instanceId = shell.providerInstanceId;
  const driver = quotaBreakdownDriver(presentations, { environmentId, instanceId });
  if (driver === null) return null;
  return () =>
    void navigate({
      to: "/usage",
      search: { breakdown: driver, environment: environmentId, instance: instanceId },
    });
}

/** When the thread started, how long it took, and what it used. */
export function ThreadStatistics({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { view, isPending } = useThreadStatistics(threadRef);
  const openLimits = useOpenUsageLimits(threadRef);
  const gt = useGT();
  // About the size of the statistics, so the page moves little when they arrive.
  if (view === null) return isPending ? <div className="h-32" /> : null;

  return (
    <section aria-label={gt`Thread statistics`}>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-x-3 gap-y-3">
        {view.cells.map(({ label, value, usage }) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 font-medium tabular-nums">
              {usage && openLimits ? (
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-0.5 underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground"
                  aria-label={gt`${{ label }} ${{ value: value ?? "…" }}. See usage limits`}
                  onClick={openLimits}
                >
                  {value ?? "…"}
                </button>
              ) : (
                (value ?? "…")
              )}
            </dd>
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
  const openLimits = useOpenUsageLimits(threadRef);
  if (view === null) return null;
  const className = "min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums";
  return (
    <SharedTooltipTrigger
      render={
        openLimits ? (
          <button
            type="button"
            className={`${className} cursor-pointer text-start hover:text-foreground`}
            onClick={openLimits}
          />
        ) : (
          <span tabIndex={0} className={className} />
        )
      }
      label={view.line}
      side="bottom"
    >
      {view.line}
    </SharedTooltipTrigger>
  );
}
