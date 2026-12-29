import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_STALL_WATCHDOG_SETTINGS,
  STALL_WATCHDOG_HISTORY_DEFAULT_LIMIT,
  type StallWatchdogCounts,
  type StallWatchdogHealth,
  type StallWatchdogHistoryCursor,
  type StallWatchdogHistoryEntry,
  type StallWatchdogHistoryKind,
  type StallWatchdogSettings as StallWatchdogSettingsValue,
  type StallWatchdogSettingsPatch,
  type StallWatchdogStatus,
  type StallWatchdogTrigger,
} from "@t3tools/contracts/stallWatchdog";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { scheduledRelativeLabel } from "./scheduledTasksSettings.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { StudioSettingsRow } from "./StudioSettingsRow";
import { useSearchableSetting } from "./settingsSearch";

type NumericKey = {
  [K in keyof StallWatchdogSettingsValue]: StallWatchdogSettingsValue[K] extends number ? K : never;
}[keyof StallWatchdogSettingsValue];

interface NumericField {
  readonly key: NumericKey;
  readonly title: Msg | string;
  readonly description: Msg | string;
  readonly min: number;
  readonly max: number;
  /** Stored as a fraction, edited as a whole percent. */
  readonly percent?: true;
}

const TIMING_FIELDS: ReadonlyArray<NumericField> = [
  {
    key: "tickMinutes",
    title: msg("Check every (minutes)"),
    description: msg("How often the watchdog looks at recent threads."),
    min: 1,
    max: 60,
  },
  {
    key: "recentHours",
    title: msg("Look back (hours)"),
    description: msg("Threads that last moved longer ago than this are left alone."),
    min: 1,
    max: 72,
  },
  {
    key: "quietMinutes",
    title: msg("Quiet time (minutes)"),
    description: msg("How long a stopped thread stays quiet before it counts as stalled."),
    min: 2,
    max: 120,
  },
  {
    key: "silentRunMinutes",
    title: msg("Silent run (minutes)"),
    description: msg(
      "How long a running turn may record nothing. With background work it waits at least 45 minutes.",
    ),
    min: 5,
    max: 240,
  },
];

const JUDGE_FIELDS: ReadonlyArray<NumericField> = [
  {
    key: "stalledThreshold",
    title: msg("Stalled threshold (%)"),
    description: msg("How sure the Decision Engine must be that a thread stalled."),
    min: 50,
    max: 95,
    percent: true,
  },
  {
    key: "actionConfidence",
    title: msg("Action confidence (%)"),
    description: msg("How sure it must be about what to do before the watchdog acts."),
    min: 30,
    max: 95,
    percent: true,
  },
];

const BUDGET_FIELDS: ReadonlyArray<NumericField> = [
  {
    key: "maxNudges",
    title: msg("Nudges per thread"),
    description: msg("After this many nudges without progress, the thread becomes a Beads task."),
    min: 1,
    max: 5,
  },
  {
    key: "nudgeCooldownMinutes",
    title: msg("Wait between nudges (minutes)"),
    description: msg("The least time between two nudges of one thread."),
    min: 5,
    max: 240,
  },
  {
    key: "nudgeWindowHours",
    title: msg("Nudge window (hours)"),
    description: msg("Nudges older than this no longer count toward the limit."),
    min: 1,
    max: 24,
  },
];

const HISTORY_FIELDS: ReadonlyArray<NumericField> = [
  {
    key: "historyKept",
    title: msg("Entries kept"),
    description: msg("Older history entries are deleted once there are more than this."),
    min: 50,
    max: 5000,
  },
];

const TRIGGERS: ReadonlyArray<{
  readonly key: StallWatchdogTrigger;
  readonly title: Msg | string;
  readonly description: Msg | string;
}> = [
  {
    key: "cut_by_restart",
    title: msg("Cut by a restart"),
    description: msg("A server restart cut the last turn short and it was not resumed."),
  },
  {
    key: "failed_run",
    title: msg("Failed turn"),
    description: msg("The last turn failed and nothing ran after it."),
  },
  {
    key: "unanswered_message",
    title: msg("Unanswered message"),
    description: msg("A message the thread received got no real answer."),
  },
  {
    key: "promised_next_step",
    title: msg("Promised next step"),
    description: msg("The last message says what comes next, and nothing ran after it."),
  },
  {
    key: "cut_mid_sentence",
    title: msg("Cut mid-sentence"),
    description: msg("The last message stops in the middle."),
  },
  {
    key: "silent_run",
    title: msg("Silent run"),
    description: msg("A turn is running but has recorded nothing for a long time."),
  },
  {
    key: "wait_cycle",
    title: msg("Wait cycle"),
    description: msg("The thread waits for a thread that is waiting for it."),
  },
  {
    key: "turn_ended",
    title: msg("Turn ended"),
    description: msg("The turn ended, but the record may still show unfinished work."),
  },
];

// Read here: the compiler takes a `use*` member of an imported value for a hook.
const DEFAULT_ASK_JUDGE = DEFAULT_STALL_WATCHDOG_SETTINGS.useJudge;
const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };
const HISTORY_KINDS: ReadonlyArray<StallWatchdogHistoryKind> = [
  "judge",
  "nudge",
  "bead",
  "skip",
  "error",
];

const selectWatchdogSettings = (settings: { readonly stallWatchdog: StallWatchdogSettingsValue }) =>
  settings.stallWatchdog;
const selectMasterSwitch = (settings: { readonly nudgeStalledThreads: boolean }) =>
  settings.nudgeStalledThreads;

function countsSignature(counts: StallWatchdogCounts) {
  return `${counts.judgeCalls}.${counts.nudges}.${counts.beadsFiled}.${counts.skipped}.${counts.errors}`;
}

export function StallWatchdogSettings() {
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  if (!environment || !environmentId) return null;
  return (
    <StallWatchdogSettingsBody
      environmentId={environmentId}
      connected={environment.connection.phase === "connected"}
      supported={environment.serverConfig?.environment.capabilities.stallWatchdog === true}
    />
  );
}

function useTriggerLabel() {
  const m = useMessages();
  return (trigger: StallWatchdogTrigger) =>
    m(TRIGGERS.find((candidate) => candidate.key === trigger)?.title ?? trigger);
}

function useKindLabel() {
  const gt = useGT();
  return (kind: StallWatchdogHistoryKind): string => {
    switch (kind) {
      case "judge":
        return gt({ context: "stall watchdog history kind" })`Judged`;
      case "nudge":
        return gt({ context: "stall watchdog history kind" })`Nudged`;
      case "bead":
        return gt`Bead filed`;
      case "skip":
        return gt({ context: "stall watchdog history kind" })`Skipped`;
      case "error":
        return gt({ context: "stall watchdog history kind" })`Error`;
    }
  };
}

function useHealthLabel() {
  const gt = useGT();
  return (health: StallWatchdogHealth): string => {
    switch (health) {
      case "ok":
        return gt({ context: "stall watchdog health" })`Ok`;
      case "stale":
        return gt({ context: "stall watchdog health" })`Stale`;
      case "off":
        return gt({ context: "stall watchdog health" })`Off`;
      case "error":
        return gt({ context: "stall watchdog health" })`Error`;
    }
  };
}

function healthBadgeVariant(health: StallWatchdogHealth) {
  switch (health) {
    case "ok":
      return "success";
    case "stale":
      return "warning";
    case "error":
      return "error";
    case "off":
      return "secondary";
  }
}

function ThreadLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
}) {
  const gt = useGT();
  return (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId: props.environmentId, threadId: props.threadId }}
      className="wrap-anywhere underline-offset-2 hover:underline"
    >
      {props.title.trim() === "" ? gt`Untitled thread` : props.title}
    </Link>
  );
}

function StallWatchdogSettingsBody(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly supported: boolean;
}) {
  const { environmentId, connected, supported } = props;
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId, selectWatchdogSettings);
  const enabled = useEnvironmentSettings(environmentId, selectMasterSwitch);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update stall watchdog settings",
  });
  const [saving, setSaving] = useState(false);
  const locked = !canWrite || saving || !connected;

  const save = (patch: {
    nudgeStalledThreads?: boolean;
    stallWatchdog?: StallWatchdogSettingsPatch;
  }) => {
    setSaving(true);
    void updateSettings({ environmentId, input: { patch } }).finally(() => setSaving(false));
  };
  const saveWatchdog = (stallWatchdog: StallWatchdogSettingsPatch) => save({ stallWatchdog });

  const numericRow = (field: NumericField) => {
    const stored = settings[field.key];
    const fallback = DEFAULT_STALL_WATCHDOG_SETTINGS[field.key];
    const shown = field.percent ? Math.round(stored * 100) : stored;
    const title = m(field.title);
    return (
      <SettingsRow
        key={field.key}
        title={title}
        description={m(field.description)}
        resetAction={
          stored !== fallback ? (
            <SettingResetButton
              ariaLabel={gt`Reset ${{ setting: title }} to default`}
              disabled={locked}
              onClick={() => saveWatchdog({ [field.key]: fallback })}
            />
          ) : null
        }
        control={
          <NumberField
            min={field.min}
            max={field.max}
            step={1}
            format={NO_GROUPING}
            value={shown}
            disabled={locked}
            onValueCommitted={(next) => {
              if (typeof next !== "number" || !Number.isFinite(next)) return;
              const clamped = Math.min(field.max, Math.max(field.min, Math.round(next)));
              const value = field.percent ? clamped / 100 : clamped;
              if (value !== stored) saveWatchdog({ [field.key]: value });
            }}
          >
            <NumberFieldGroup className="w-24">
              <NumberFieldInput aria-label={title} onKeyDown={commitNumberFieldOnEnter} />
            </NumberFieldGroup>
          </NumberField>
        }
      />
    );
  };

  const switchRow = (input: {
    readonly id?: string;
    readonly title: string;
    readonly description: ReactNode;
    readonly checked: boolean;
    readonly fallback: boolean;
    readonly disabled?: boolean;
    readonly onChange: (checked: boolean) => void;
  }) => (
    <SettingsRow
      key={input.title}
      title={input.title}
      description={input.description}
      resetAction={
        input.checked !== input.fallback ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ setting: input.title }} to default`}
            disabled={locked || input.disabled === true}
            onClick={() => input.onChange(input.fallback)}
          />
        ) : null
      }
      control={
        <Switch
          aria-label={input.title}
          checked={input.checked}
          disabled={locked || input.disabled === true}
          onCheckedChange={(checked) => input.onChange(Boolean(checked))}
        />
      }
    />
  );

  const masterSection = (
    <SettingsSection {...setting("stall-watchdog-settings")}>
      <SettingsRow
        {...setting("nudge-stalled-threads")}
        description={gt`Every few minutes, find threads that stopped with work still owed and ask them to continue. A thread that does not move after its nudges becomes a Beads task for you.`}
        status={
          connected ? undefined : gt`Reconnect this environment to change the stall watchdog.`
        }
        resetAction={
          enabled !== true ? (
            <SettingResetButton
              ariaLabel={gt`Reset nudge stalled threads to default`}
              disabled={locked}
              onClick={() => save({ nudgeStalledThreads: true })}
            />
          ) : null
        }
        control={
          <Switch
            aria-label={gt`Nudge stalled threads`}
            checked={enabled}
            disabled={locked}
            onCheckedChange={(checked) => save({ nudgeStalledThreads: Boolean(checked) })}
          />
        }
      />
      <StudioSettingsRow feature="threads" environmentId={environmentId} />
    </SettingsSection>
  );

  if (!supported) {
    return (
      <div className="grid gap-6">
        {masterSection}
        <SettingsSection title={gt`Status`}>
          <SettingsRow
            title={
              connected ? gt`This server is too old to show the stall watchdog.` : gt`Not connected`
            }
            description={
              connected
                ? gt`Update the server to see its status, history and settings here.`
                : gt`Reconnect this environment to see the stall watchdog.`
            }
          />
        </SettingsSection>
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      <WatchdogStatusAndHistory environmentId={environmentId} />
      {masterSection}

      <SettingsSection title={gt`Timing`}>{TIMING_FIELDS.map(numericRow)}</SettingsSection>

      <SettingsSection title={gt`Judge`}>
        {switchRow({
          title: gt`Ask the Decision Engine`,
          description: gt`Off: only a turn cut by a restart can be nudged, and nothing asks the Decision Engine.`,
          checked: settings["useJudge"],
          fallback: DEFAULT_ASK_JUDGE,
          onChange: (value) => saveWatchdog({ useJudge: value }),
        })}
        {switchRow({
          title: gt`Judge every ended turn`,
          description: gt`Off: an ended turn is judged only when a trigger below flags it. On also judges ended turns no trigger flags, as Turn ended, which costs far more calls.`,
          checked: settings.judgeEveryTurn,
          fallback: DEFAULT_STALL_WATCHDOG_SETTINGS.judgeEveryTurn,
          disabled: !settings["useJudge"],
          onChange: (judgeEveryTurn) => saveWatchdog({ judgeEveryTurn }),
        })}
        {JUDGE_FIELDS.map(numericRow)}
      </SettingsSection>

      <SettingsSection title={gt`Nudge budget`}>{BUDGET_FIELDS.map(numericRow)}</SettingsSection>

      <SettingsSection
        title={gt`Triggers`}
        description={gt`What makes a thread look stalled. A trigger that is off is never checked.`}
      >
        {TRIGGERS.map((trigger) =>
          switchRow({
            title: m(trigger.title),
            description: m(trigger.description),
            checked: settings.triggers[trigger.key],
            fallback: DEFAULT_STALL_WATCHDOG_SETTINGS.triggers[trigger.key],
            onChange: (value) => saveWatchdog({ triggers: { [trigger.key]: value } }),
          }),
        )}
      </SettingsSection>

      <SettingsSection title={gt`History`}>{HISTORY_FIELDS.map(numericRow)}</SettingsSection>
    </div>
  );
}

function WatchdogStatusAndHistory(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const status = useEnvironmentQuery(
    serverEnvironment.stallWatchdogStatus({ environmentId, input: {} }),
  );
  const data = status.data;
  const historyKey = data
    ? `${data.passCount}:${countsSignature(data.counts)}:${countsSignature(data.counts24h)}`
    : "";
  return (
    <>
      <WatchdogStatusSection environmentId={environmentId} status={data} error={status.error} />
      <WatchdogHistorySection environmentId={environmentId} refreshKey={historyKey} />
    </>
  );
}

function WatchdogStatusSection(props: {
  readonly environmentId: EnvironmentId;
  readonly status: StallWatchdogStatus | null;
  readonly error: string | null;
}) {
  const { environmentId, status, error } = props;
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const healthLabel = useHealthLabel();
  const triggerLabel = useTriggerLabel();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const canOperate = useAtomValue(
    serverEnvironment.runStallWatchdogNow.permissionAtom(environmentId),
  );
  const runNow = useAtomCommand(serverEnvironment.runStallWatchdogNow, {
    label: "run stall watchdog pass",
  });
  const [running, setRunning] = useState(false);

  const countsLine = (counts: StallWatchdogCounts) =>
    gt`Judge calls ${{ judgeCalls: counts.judgeCalls }} · Nudges ${{ nudges: counts.nudges }} · Beads filed ${{ beadsFiled: counts.beadsFiled }} · Skipped ${{ skipped: counts.skipped }} · Errors ${{ errors: counts.errors }}`;
  const duration = (ms: number) =>
    ms < 1000 ? gt`took ${{ ms }} ms` : gt`took ${{ seconds: (ms / 1000).toFixed(1) }} s`;

  return (
    <SettingsSection
      {...setting("stall-watchdog-status")}
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={!canOperate || running || status === null}
          onClick={() => {
            setRunning(true);
            void runNow({ environmentId, input: {} }).finally(() => setRunning(false));
          }}
        >
          {running ? <T>Running…</T> : <T>Run a pass now</T>}
        </Button>
      }
    >
      {error && status === null ? (
        <SettingsRow title={gt`Could not load the stall watchdog status`} description={error} />
      ) : status === null ? (
        <SettingsRow title={gt`Loading status…`} role="status" />
      ) : (
        <>
          <SettingsRow
            title={gt`Health`}
            description={status.health === "error" ? (status.lastError ?? undefined) : undefined}
            control={
              <Badge variant={healthBadgeVariant(status.health)} size="sm">
                {healthLabel(status.health)}
              </Badge>
            }
          />
          <SettingsRow
            title={gt`Last pass`}
            description={
              status.lastPassAt === null
                ? status.health === "off"
                  ? gt`The watchdog is off.`
                  : gt`Waiting for the first pass.`
                : status.lastPassMs === null
                  ? formatRelativeTimeLabel(status.lastPassAt, m, nowMs)
                  : `${formatRelativeTimeLabel(status.lastPassAt, m, nowMs)} · ${duration(status.lastPassMs)}`
            }
          />
          <SettingsRow
            title={gt`Next pass`}
            description={
              status.nextPassAt === null
                ? gt`Not scheduled`
                : scheduledRelativeLabel(status.nextPassAt, nowMs, m)
            }
          />
          <SettingsRow
            title={gt`Since the server started`}
            description={countsLine(status.counts)}
          />
          <SettingsRow title={gt`Last 24 hours`} description={countsLine(status.counts24h)} />
          <SettingsRow
            title={gt`Suspects`}
            description={
              status.suspects.length === 0 ? (
                gt`No thread looks stalled right now.`
              ) : (
                <ul className="grid gap-1 pt-1">
                  {status.suspects.map((suspect) => (
                    <li key={suspect.threadId} className="flex flex-wrap items-center gap-x-2">
                      <ThreadLink
                        environmentId={environmentId}
                        threadId={suspect.threadId}
                        title={suspect.title}
                      />
                      <span>
                        {suspect.stage === "cleared"
                          ? gt`${{ trigger: triggerLabel(suspect.trigger) }} · cleared · since ${{ since: formatRelativeTimeLabel(suspect.sinceAt, m, nowMs) }}`
                          : gt`${{ trigger: triggerLabel(suspect.trigger) }} · watching · since ${{ since: formatRelativeTimeLabel(suspect.sinceAt, m, nowMs) }}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )
            }
          />
          <SettingsRow
            title={gt`Nudged threads`}
            description={
              status.nudged.length === 0 ? (
                gt`No thread was nudged recently.`
              ) : (
                <ul className="grid gap-1 pt-1">
                  {status.nudged.map((nudged) => (
                    <li key={nudged.threadId} className="flex flex-wrap items-center gap-x-2">
                      <ThreadLink
                        environmentId={environmentId}
                        threadId={nudged.threadId}
                        title={nudged.title}
                      />
                      <span>
                        {gt`Nudges ${{ count: nudged.count }} · last ${{ last: formatRelativeTimeLabel(nudged.lastAt, m, nowMs) }}`}
                      </span>
                      {nudged.givenUp ? (
                        <Badge variant="warning" size="sm">
                          <T>Given up</T>
                        </Badge>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )
            }
          />
        </>
      )}
    </SettingsSection>
  );
}

function WatchdogHistorySection(props: {
  readonly environmentId: EnvironmentId;
  readonly refreshKey: string;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const setting = useSearchableSetting();
  const kindLabel = useKindLabel();
  const canOperate = useAtomValue(
    serverEnvironment.clearStallWatchdogHistory.permissionAtom(environmentId),
  );
  const clearHistory = useAtomCommand(serverEnvironment.clearStallWatchdogHistory, {
    label: "clear stall watchdog history",
  });
  const [kind, setKind] = useState<StallWatchdogHistoryKind | "all">("all");
  const [pages, setPages] = useState(1);
  const [clears, setClears] = useState(0);
  const [clearing, setClearing] = useState(false);

  const clear = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Clear the stall watchdog history? Its status and settings stay.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setClearing(true);
    await clearHistory({ environmentId, input: {} });
    setClearing(false);
    setPages(1);
    setClears((value) => value + 1);
  };

  return (
    <SettingsSection
      {...setting("stall-watchdog-history")}
      headerAction={
        <div className="flex items-center gap-2">
          <Select
            value={kind}
            onValueChange={(value) => {
              if (value === null) return;
              setKind(value);
              setPages(1);
            }}
          >
            <SelectTrigger aria-label={gt`Show history of kind`} size="sm">
              <SelectValue>{kind === "all" ? gt`All kinds` : kindLabel(kind)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">
                <T>All kinds</T>
              </SelectItem>
              {HISTORY_KINDS.map((candidate) => (
                <SelectItem key={candidate} value={candidate}>
                  {kindLabel(candidate)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            size="xs"
            variant="ghost"
            disabled={!canOperate || clearing}
            onClick={() => void clear()}
          >
            <T>Clear history</T>
          </Button>
        </div>
      }
    >
      <WatchdogHistoryPage
        key={kind}
        environmentId={environmentId}
        kind={kind === "all" ? undefined : kind}
        before={undefined}
        morePages={pages - 1}
        refreshKey={`${props.refreshKey}:${clears}`}
        onLoadMore={() => setPages((value) => value + 1)}
      />
    </SettingsSection>
  );
}

/** Each page reads on from the page above it, so a refreshed first page leaves no gap below. */
function WatchdogHistoryPage(props: {
  readonly environmentId: EnvironmentId;
  readonly kind: StallWatchdogHistoryKind | undefined;
  readonly before: StallWatchdogHistoryCursor | undefined;
  readonly morePages: number;
  readonly refreshKey: string;
  readonly onLoadMore: () => void;
}) {
  const { environmentId, kind, before } = props;
  const gt = useGT();
  const m = useMessages();
  const kindLabel = useKindLabel();
  const triggerLabel = useTriggerLabel();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const history = useEnvironmentQuery(
    serverEnvironment.stallWatchdogHistory({
      environmentId,
      input: {
        limit: STALL_WATCHDOG_HISTORY_DEFAULT_LIMIT,
        ...(before === undefined ? {} : { before }),
        ...(kind === undefined ? {} : { kind }),
      },
    }),
  );
  const seenRefreshKey = useRef(props.refreshKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- history lives on the server; a new pass or count in the live status means new rows to read
  useEffect(() => {
    // Refetching the first page re-keys every page below it, so live refresh waits for one page.
    if (before !== undefined || props.morePages > 0) return;
    if (seenRefreshKey.current === props.refreshKey) return;
    seenRefreshKey.current = props.refreshKey;
    history.refresh();
  }, [before, history, props.morePages, props.refreshKey]);

  const data = history.data;
  if (data === null) {
    return history.error ? (
      <SettingsRow title={gt`Could not load the history`} description={history.error} />
    ) : (
      <SettingsRow title={gt`Loading history…`} role="status" />
    );
  }
  if (data.entries.length === 0 && before === undefined) {
    return (
      <SettingsRow
        title={gt`No history yet`}
        description={gt`Judge verdicts, nudges, Beads tasks, skips and errors show here after a pass.`}
      />
    );
  }

  const entryTitle = (entry: StallWatchdogHistoryEntry) =>
    entry.threadId === null ? (
      gt`Whole pass`
    ) : (
      <ThreadLink
        environmentId={environmentId}
        threadId={entry.threadId}
        title={entry.threadTitle ?? ""}
      />
    );
  const entrySummary = (entry: StallWatchdogHistoryEntry) =>
    [
      entry.outcome,
      entry.trigger === null ? null : triggerLabel(entry.trigger),
      entry.stalled === null ? null : gt`stalled ${{ percent: Math.round(entry.stalled * 100) }}%`,
      entry.confidence === null
        ? null
        : gt`confidence ${{ percent: Math.round(entry.confidence * 100) }}%`,
      entry.action,
    ]
      .filter((part) => part !== null && part !== "")
      .join(" · ");

  return (
    <>
      {data.entries.map((entry) => (
        <SettingsRow
          key={entry.id}
          title={entryTitle(entry)}
          description={
            <span className="grid gap-0.5">
              <span className="wrap-anywhere">{entrySummary(entry)}</span>
              {entry.detail ? <span className="wrap-anywhere">{entry.detail}</span> : null}
            </span>
          }
          control={
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {formatRelativeTimeLabel(entry.at, m, nowMs)}
              </span>
              <Badge variant={entry.kind === "error" ? "error" : "secondary"} size="sm">
                {kindLabel(entry.kind)}
              </Badge>
            </div>
          }
        />
      ))}
      {data.nextBefore === null ? null : props.morePages > 0 ? (
        <WatchdogHistoryPage
          environmentId={environmentId}
          kind={kind}
          before={data.nextBefore}
          morePages={props.morePages - 1}
          refreshKey={props.refreshKey}
          onLoadMore={props.onLoadMore}
        />
      ) : (
        <SettingsRow
          title={
            <Button size="xs" variant="outline" onClick={props.onLoadMore}>
              <T>Load more</T>
            </Button>
          }
        />
      )}
    </>
  );
}
