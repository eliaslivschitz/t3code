import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  type LongResponseView,
  responseTimesCopy,
  responseTimesView,
} from "@t3tools/client-runtime/response-times";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { ChevronRightIcon, TimerIcon } from "lucide-react";
import { useState } from "react";

import { textDirection } from "~/textDirection";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const ROWS_AT_FIRST = 3;
const VERDICT_BADGES = { justified: "success", partly: "warning", unjustified: "error" } as const;

type Copy = ReturnType<typeof responseTimesCopy>;

/** How long the thread took to answer: one line, and a list of the answers that took long. */
export function ThreadResponseTimes({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const { data, isPending } = useEnvironmentQuery(
    threadEnvironment.responseTimes({ environmentId, input: { threadId } }),
  );
  const nowMs = toServerClock(environmentId, Date.parse(`${useNowMinute()}:00Z`));
  const m = useMessages();
  const locale = useFormattingLocale();
  const [rows, setRows] = useState(ROWS_AT_FIRST);
  // Holds the line's place, so the page does not move when it arrives.
  if (data === null) return isPending ? <div className="h-5" /> : null;
  const copy = responseTimesCopy(m);
  const { summary, long } = responseTimesView(data, nowMs, m, locale);
  if (summary === null) return null;

  return (
    <section>
      <p className="flex items-center gap-2 text-muted-foreground">
        <TimerIcon className="size-4 shrink-0" />
        {summary}
      </p>
      {long.length > 0 && (
        <>
          <h3 className="mt-4 flex items-center justify-between gap-2 font-medium">
            {copy.heading}
            <span className="text-xs text-muted-foreground tabular-nums">{long.length}</span>
          </h3>
          <ul className="mt-1 divide-y divide-border/60">
            {long.slice(0, rows).map((response) => (
              <LongResponse
                key={response.runId}
                threadRef={threadRef}
                response={response}
                copy={copy}
              />
            ))}
          </ul>
          {long.length > rows && (
            <Button size="sm" variant="ghost" onClick={() => setRows(rows + 10)}>
              {copy.more}
            </Button>
          )}
        </>
      )}
    </section>
  );
}

function LongResponse({
  threadRef: { environmentId, threadId },
  response,
  copy,
}: {
  threadRef: ScopedThreadRef;
  response: LongResponseView;
  copy: Copy;
}) {
  const [open, setOpen] = useState(false);
  const state = useAtomValue(threadEnvironment.responseCheckState(response.runId));
  const canCheck = useAtomValue(threadEnvironment.checkResponseTime.permissionAtom(environmentId));
  const requestCheck = useAtomCommand(threadEnvironment.checkResponseTime);
  const { check } = response;
  const checking = state === "checking";
  const justify = () => {
    setOpen(true);
    void requestCheck({ environmentId, input: { threadId, runId: response.runId } });
  };

  return (
    <li className="py-3">
      <div className="flex items-center gap-2">
        <span className="font-medium tabular-nums">{response.duration}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {response.detail}
        </span>
        {check ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`${check.verdictLabel} · ${response.duration}`}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Badge variant={check.verdict === null ? "secondary" : VERDICT_BADGES[check.verdict]}>
              {check.verdictLabel}
            </Badge>
            <ChevronRightIcon className={open ? "rotate-90" : undefined} />
          </Button>
        ) : (
          canCheck && (
            <Button
              size="sm"
              variant="outline"
              aria-label={`${checking ? copy.checking : copy.justify} · ${response.duration}`}
              disabled={checking}
              onClick={justify}
            >
              {checking ? copy.checking : copy.justify}
            </Button>
          )
        )}
      </div>
      {response.prompt !== "" && (
        <p
          dir={textDirection(response.prompt)}
          className="mt-1 line-clamp-2 text-muted-foreground [overflow-wrap:anywhere]"
        >
          {response.prompt}
        </p>
      )}
      {state === "failed" && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {copy.failed}
        </p>
      )}
      {open && check && (
        <div className="mt-3 flex flex-col gap-4 rounded-2xl bg-muted/50 p-3">
          <p dir={textDirection(check.why ?? copy.unexplained)} className="leading-relaxed">
            {check.why ?? copy.unexplained}
          </p>
          {check.faster !== null && (
            <div>
              <h4 className="text-xs text-muted-foreground">{copy.faster}</h4>
              <p dir={textDirection(check.faster)} className="mt-1 leading-relaxed">
                {check.faster}
              </p>
            </div>
          )}
          <div>
            <h4 className="text-xs text-muted-foreground">{copy.activities}</h4>
            <ul className="mt-2 flex flex-col gap-2.5">
              {check.activities.map(({ id, label, duration, percent }) => (
                <li key={id}>
                  <span className="flex justify-between gap-2">
                    {label}
                    <span className="text-muted-foreground tabular-nums">
                      {duration} · {percent}%
                    </span>
                  </span>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-primary"
                      style={{ width: `${percent}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {check.steps.length > 0 && (
            <div>
              <h4 className="text-xs text-muted-foreground">{copy.steps}</h4>
              <ul className="mt-2 flex flex-col gap-1.5">
                {check.steps.map(({ id, label, duration }) => (
                  <li key={id} className="flex justify-between gap-3">
                    <span dir="auto" className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">
                      {label}
                    </span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">{duration}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="flex-1">{check.covers}</span>
            {canCheck && (
              <Button
                size="sm"
                variant="outline"
                aria-label={`${checking ? copy.checking : copy.again} · ${response.duration}`}
                disabled={checking}
                onClick={justify}
              >
                {checking ? copy.checking : copy.again}
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
