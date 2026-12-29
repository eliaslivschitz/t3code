import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  DEFAULT_STALL_WATCHDOG_SETTINGS,
  type StallWatchdogCounts,
  type StallWatchdogHealth,
  type StallWatchdogHistoryCursor,
  type StallWatchdogHistoryEntry,
  type StallWatchdogHistoryKind,
  type StallWatchdogSettingsPatch,
  type StallWatchdogTrigger,
} from "@t3tools/contracts/stallWatchdog";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { NumberField } from "../../components/ui/NumberField";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SliderRow } from "../../components/ui/SliderRow";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SharedSettingsNote } from "./components/SharedSettingsNote";
import { StudioSettingsRow } from "./components/StudioSettingsRow";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

const TRIGGERS: readonly StallWatchdogTrigger[] = [
  "cut_by_restart",
  "failed_run",
  "unanswered_message",
  "promised_next_step",
  "cut_mid_sentence",
  "silent_run",
  "wait_cycle",
  "turn_ended",
];

const HISTORY_KINDS: readonly StallWatchdogHistoryKind[] = [
  "judge",
  "nudge",
  "bead",
  "skip",
  "error",
];

function useStallWatchdogLabels() {
  const gt = useGT();
  return {
    health: (health: StallWatchdogHealth): string => {
      switch (health) {
        case "off":
          return gt`Off`;
        case "ok":
          return gt`Ok`;
        case "stale":
          return gt`Stale`;
        case "error":
          return gt`Error`;
      }
    },
    trigger: (trigger: StallWatchdogTrigger): string => {
      switch (trigger) {
        case "cut_by_restart":
          return gt`Cut by a restart`;
        case "failed_run":
          return gt`Failed run`;
        case "unanswered_message":
          return gt`Unanswered message`;
        case "promised_next_step":
          return gt`Promised a next step`;
        case "cut_mid_sentence":
          return gt`Cut mid-sentence`;
        case "silent_run":
          return gt`Silent run`;
        case "wait_cycle":
          return gt`Waiting in a cycle`;
        case "turn_ended":
          return gt`Turn ended`;
      }
    },
    kind: (kind: StallWatchdogHistoryKind): string => {
      switch (kind) {
        case "judge":
          return gt`Judged`;
        case "nudge":
          return gt`Nudged`;
        case "bead":
          return gt`Bead filed`;
        case "skip":
          return gt`Skipped`;
        case "error":
          return gt`Error`;
      }
    },
    counts: (counts: StallWatchdogCounts): string =>
      gt`${{ judged: counts.judgeCalls }} judged · ${{ nudged: counts.nudges }} nudged · ${{ beads: counts.beadsFiled }} beads · ${{ skipped: counts.skipped }} skipped · ${{ errors: counts.errors }} errors`,
  };
}

function countsSignature(counts: StallWatchdogCounts) {
  return `${counts.judgeCalls}.${counts.nudges}.${counts.beadsFiled}.${counts.skipped}.${counts.errors}`;
}

function StatusRow(props: {
  readonly label: string;
  readonly value: string;
  readonly danger?: boolean;
  readonly separated?: boolean;
}) {
  return (
    <View
      className={
        props.separated
          ? "flex-row items-center gap-3 border-t border-border-subtle px-4 py-3"
          : "flex-row items-center gap-3 px-4 py-3"
      }
    >
      <Text className="text-sm text-foreground">{props.label}</Text>
      <Text
        className={
          props.danger
            ? "flex-1 text-right text-sm text-danger-foreground"
            : "flex-1 text-right text-sm text-foreground-muted"
        }
        style={{ fontVariant: ["tabular-nums"] }}
      >
        {props.value}
      </Text>
    </View>
  );
}

function StepperRow(props: {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly value: number;
  readonly disabled: boolean;
  readonly onValueChange: (value: number) => void;
  readonly separated?: boolean;
}) {
  return (
    <View
      className={
        props.separated
          ? "flex-row items-center gap-4 border-t border-border-subtle px-4 py-3 android:min-h-14"
          : "flex-row items-center gap-4 px-4 py-3 android:min-h-14"
      }
    >
      <Text className="flex-1 text-base text-foreground">{props.label}</Text>
      <NumberField
        label={props.label}
        min={props.min}
        max={props.max}
        value={props.value}
        disabled={props.disabled}
        onValueChange={props.onValueChange}
      />
    </View>
  );
}

function Separated(props: { readonly children: ReactNode }) {
  return <View className="border-t border-border-subtle">{props.children}</View>;
}

function EnvironmentStallWatchdogSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const messages = useMessages();
  const labels = useStallWatchdogLabels();
  const locale = useFormattingLocale();
  const openThread = useOpenThread();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const serverSettings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const settings = serverSettings.stallWatchdog;
  const { useJudge: judgeOn } = settings;
  const locked =
    isManagedSettingPath(config?.managedPolicy, "stallWatchdog") ||
    isManagedSettingPath(config?.managedPolicy, "nudgeStalledThreads");
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope) && !locked;
  const canOperate = useAtomValue(
    serverEnvironment.runStallWatchdogNow.permissionAtom(environmentId),
  );
  const status = useEnvironmentQuery(
    serverEnvironment.stallWatchdogStatus({ environmentId, input: {} }),
  );
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const runNow = useAtomCommand(serverEnvironment.runStallWatchdogNow);
  const clearHistory = useAtomCommand(serverEnvironment.clearStallWatchdogHistory);
  /** "settings" while a settings write runs, or "clear" while the history is cleared. */
  const [busy, setBusy] = useState<"settings" | "clear" | null>(null);
  const [passRunning, setPassRunning] = useState(false);
  const [kind, setKind] = useState<StallWatchdogHistoryKind | null>(null);
  const [morePages, setMorePages] = useState<readonly StallWatchdogHistoryCursor[]>([]);
  const firstPage = useEnvironmentQuery(
    serverEnvironment.stallWatchdogHistory({
      environmentId,
      input: kind === null ? {} : { kind },
    }),
  );
  const data = status.data;
  const refreshKey =
    data === null
      ? null
      : `${data.passCount}:${countsSignature(data.counts)}:${countsSignature(data.counts24h)}`;
  const seenRefreshKey = useRef(refreshKey);
  const refreshFirstPage = firstPage.refresh;
  const atTop = morePages.length === 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the status stream is the server's signal that new history exists; older pages stay a stable snapshot while loaded.
  useEffect(() => {
    if (seenRefreshKey.current === refreshKey) return;
    seenRefreshKey.current = refreshKey;
    if (atTop) refreshFirstPage();
  }, [refreshKey, atTop, refreshFirstPage]);

  const timeFormat = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  const secondsFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const percentFormat = new Intl.NumberFormat(locale, { style: "percent" });

  const run = (key: "settings" | "clear", action: () => Promise<unknown>) => {
    setBusy(key);
    return action().finally(() => setBusy(null));
  };
  const write = (patch: StallWatchdogSettingsPatch) =>
    void run("settings", () =>
      update({ environmentId, input: { patch: { stallWatchdog: patch } } }),
    );
  const settingsDisabled = !canWrite || busy !== null;
  const isDefault = JSON.stringify(settings) === JSON.stringify(DEFAULT_STALL_WATCHDOG_SETTINGS);
  const lastPage = morePages.at(-1);
  const pickKind = (next: StallWatchdogHistoryKind | null) => {
    setKind(next);
    setMorePages([]);
  };
  const confirmClear = () =>
    Alert.alert(gt`Clear watchdog history?`, gt`This deletes every stored entry on this server.`, [
      { text: gt`Cancel`, style: "cancel" },
      {
        text: gt`Clear`,
        style: "destructive",
        onPress: () =>
          void run("clear", () => clearHistory({ environmentId, input: {} })).then(() => {
            setMorePages([]);
            firstPage.refresh();
          }),
      },
    ]);

  return (
    <>
      <SettingsSection
        title={props.environmentLabel}
        footer={gt`Checks recent threads every few minutes. When one stopped with work still owed, it asks the Decision Engine and nudges the thread to continue.`}
      >
        <SettingsSwitchRow
          icon="bell.badge"
          label={gt`Nudge stalled threads`}
          subtitle={locked ? gt`Managed by your organization.` : undefined}
          value={serverSettings.nudgeStalledThreads}
          disabled={settingsDisabled}
          onValueChange={(nudgeStalledThreads) =>
            void run("settings", () =>
              update({ environmentId, input: { patch: { nudgeStalledThreads } } }),
            )
          }
        />
        <StudioSettingsRow feature="threads" environmentId={environmentId} />
      </SettingsSection>

      <SettingsSection title={gt`Status`}>
        {status.error ? (
          <View className="gap-1 px-4 py-3">
            <Text className="text-sm text-foreground">{gt`Could not load the watchdog status`}</Text>
            <Text className="text-xs text-danger-foreground">{status.error}</Text>
          </View>
        ) : data === null ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">{gt`Loading status…`}</Text>
          </View>
        ) : (
          <>
            <StatusRow
              label={gt`Health`}
              value={labels.health(data.health)}
              danger={data.health === "stale" || data.health === "error"}
            />
            <StatusRow
              separated
              label={gt`Last pass`}
              value={
                data.lastPassAt === null
                  ? gt`Not yet`
                  : data.lastPassMs === null
                    ? timeFormat.format(new Date(data.lastPassAt))
                    : gt`${{ time: timeFormat.format(new Date(data.lastPassAt)) }} · ${{ seconds: secondsFormat.format(data.lastPassMs / 1000) }} s`
              }
            />
            <StatusRow
              separated
              label={gt`Next pass`}
              value={
                data.nextPassAt === null
                  ? gt`Not scheduled`
                  : timeFormat.format(new Date(data.nextPassAt))
              }
            />
            <StatusRow separated label={gt`Since start`} value={labels.counts(data.counts)} />
            <StatusRow separated label={gt`Last 24 hours`} value={labels.counts(data.counts24h)} />
            {data.lastError ? (
              <View className="gap-1 border-t border-border-subtle px-4 py-3">
                <Text className="text-sm text-foreground">{gt`Last error`}</Text>
                <Text className="text-xs text-danger-foreground">{data.lastError}</Text>
              </View>
            ) : null}
            <Separated>
              <ListActionRow
                icon="play"
                label={gt`Run a pass now`}
                loading={passRunning}
                disabled={!canOperate || passRunning}
                onPress={() => {
                  setPassRunning(true);
                  void runNow({ environmentId, input: {} }).finally(() => setPassRunning(false));
                }}
              />
            </Separated>
          </>
        )}
      </SettingsSection>

      {data !== null && data.suspects.length > 0 ? (
        <SettingsSection title={gt`Suspects`}>
          {data.suspects.map((suspect, index) => {
            const row = (
              <ListActionRow
                label={suspect.title}
                description={
                  suspect.stage === "cleared"
                    ? gt`${{ trigger: labels.trigger(suspect.trigger) }} · cleared`
                    : labels.trigger(suspect.trigger)
                }
                detail={formatRelativeTimeLabel(suspect.sinceAt, messages)}
                onPress={() => openThread({ environmentId, threadId: suspect.threadId })}
              />
            );
            return index === 0 ? (
              <View key={suspect.threadId}>{row}</View>
            ) : (
              <Separated key={suspect.threadId}>{row}</Separated>
            );
          })}
        </SettingsSection>
      ) : null}

      {data !== null && data.nudged.length > 0 ? (
        <SettingsSection title={gt`Nudged threads`}>
          {data.nudged.map((thread, index) => {
            const row = (
              <ListActionRow
                label={thread.title}
                description={
                  thread.givenUp
                    ? gt`${{ count: thread.count }} nudges · gave up`
                    : gt`${{ count: thread.count }} nudges`
                }
                detail={formatRelativeTimeLabel(thread.lastAt, messages)}
                onPress={() => openThread({ environmentId, threadId: thread.threadId })}
              />
            );
            return index === 0 ? (
              <View key={thread.threadId}>{row}</View>
            ) : (
              <Separated key={thread.threadId}>{row}</Separated>
            );
          })}
        </SettingsSection>
      ) : null}

      <SettingsSection title={gt`Timing`}>
        <StepperRow
          label={gt`Minutes between passes`}
          min={1}
          max={60}
          value={settings.tickMinutes}
          disabled={settingsDisabled}
          onValueChange={(tickMinutes) => write({ tickMinutes })}
        />
        <StepperRow
          separated
          label={gt`Hours of threads checked`}
          min={1}
          max={72}
          value={settings.recentHours}
          disabled={settingsDisabled}
          onValueChange={(recentHours) => write({ recentHours })}
        />
        <Separated>
          <SliderRow
            icon="clock"
            label={gt`Quiet minutes before a check`}
            valueLabel={String(settings.quietMinutes)}
            min={2}
            max={120}
            step={1}
            value={settings.quietMinutes}
            disabled={settingsDisabled}
            onChange={(quietMinutes) => write({ quietMinutes })}
          />
        </Separated>
        <Separated>
          <SliderRow
            icon="timer"
            label={gt`Silent run minutes`}
            valueLabel={String(settings.silentRunMinutes)}
            min={5}
            max={240}
            step={5}
            value={settings.silentRunMinutes}
            disabled={settingsDisabled}
            onChange={(silentRunMinutes) => write({ silentRunMinutes })}
          />
        </Separated>
      </SettingsSection>

      <SettingsSection
        title={gt`Judge`}
        footer={gt`Without the judge, only a thread cut by a restart is nudged.`}
      >
        <SettingsSwitchRow
          label={gt`Ask the Decision Engine`}
          value={judgeOn}
          disabled={settingsDisabled}
          onValueChange={(value) => write({ useJudge: value })}
        />
        <Separated>
          <SettingsSwitchRow
            label={gt`Judge every settled turn`}
            subtitle={gt`Off: only turns a trigger flags are judged.`}
            value={settings.judgeEveryTurn}
            disabled={settingsDisabled || !judgeOn}
            onValueChange={(judgeEveryTurn) => write({ judgeEveryTurn })}
          />
        </Separated>
        <Separated>
          <SliderRow
            icon="target"
            label={gt`Stalled when at least`}
            valueLabel={percentFormat.format(settings.stalledThreshold)}
            min={0.5}
            max={0.95}
            step={0.05}
            value={settings.stalledThreshold}
            disabled={settingsDisabled || !judgeOn}
            onChange={(stalledThreshold) => write({ stalledThreshold })}
          />
        </Separated>
        <Separated>
          <SliderRow
            icon="checkmark.circle"
            label={gt`Act when confidence is at least`}
            valueLabel={percentFormat.format(settings.actionConfidence)}
            min={0.3}
            max={0.95}
            step={0.05}
            value={settings.actionConfidence}
            disabled={settingsDisabled || !judgeOn}
            onChange={(actionConfidence) => write({ actionConfidence })}
          />
        </Separated>
      </SettingsSection>

      <SettingsSection title={gt`Nudge budget`}>
        <StepperRow
          label={gt`Nudges per thread`}
          min={1}
          max={5}
          value={settings.maxNudges}
          disabled={settingsDisabled}
          onValueChange={(maxNudges) => write({ maxNudges })}
        />
        <StepperRow
          separated
          label={gt`Window in hours`}
          min={1}
          max={24}
          value={settings.nudgeWindowHours}
          disabled={settingsDisabled}
          onValueChange={(nudgeWindowHours) => write({ nudgeWindowHours })}
        />
        <Separated>
          <SliderRow
            icon="alarm"
            label={gt`Minutes between nudges`}
            valueLabel={String(settings.nudgeCooldownMinutes)}
            min={5}
            max={240}
            step={5}
            value={settings.nudgeCooldownMinutes}
            disabled={settingsDisabled}
            onChange={(nudgeCooldownMinutes) => write({ nudgeCooldownMinutes })}
          />
        </Separated>
      </SettingsSection>

      <SettingsSection title={gt`Triggers`} footer={gt`A turned-off trigger never flags a thread.`}>
        {TRIGGERS.map((trigger, index) => {
          const row = (
            <SettingsSwitchRow
              label={labels.trigger(trigger)}
              value={settings.triggers[trigger]}
              disabled={settingsDisabled}
              onValueChange={(value) => write({ triggers: { [trigger]: value } })}
            />
          );
          return index === 0 ? (
            <View key={trigger}>{row}</View>
          ) : (
            <Separated key={trigger}>{row}</Separated>
          );
        })}
      </SettingsSection>

      <SettingsSection title={gt`History`}>
        <SliderRow
          icon="archivebox"
          label={gt`Entries kept`}
          valueLabel={String(settings.historyKept)}
          min={50}
          max={5000}
          step={50}
          value={settings.historyKept}
          disabled={settingsDisabled}
          onChange={(historyKept) => write({ historyKept })}
        />
        <Separated>
          <ListActionRow
            icon="arrow.uturn.backward"
            label={gt`Reset watchdog settings`}
            disabled={settingsDisabled || isDefault}
            onPress={() => write(DEFAULT_STALL_WATCHDOG_SETTINGS)}
          />
        </Separated>
        <View className="flex-row flex-wrap gap-2 border-t border-border-subtle px-4 py-3">
          <Chip label={gt`All`} selected={kind === null} onPress={() => pickKind(null)} />
          {HISTORY_KINDS.map((option) => (
            <Chip
              key={option}
              label={labels.kind(option)}
              selected={kind === option}
              onPress={() => pickKind(option)}
            />
          ))}
        </View>
        {firstPage.error ? (
          <View className="gap-1 border-t border-border-subtle px-4 py-3">
            <Text className="text-sm text-foreground">{gt`Could not load the history`}</Text>
            <Text className="text-xs text-danger-foreground">{firstPage.error}</Text>
          </View>
        ) : firstPage.data === null ? (
          <View className="border-t border-border-subtle px-4 py-3">
            <Text className="text-sm text-foreground-muted">{gt`Loading history…`}</Text>
          </View>
        ) : firstPage.data.entries.length === 0 ? (
          <View className="border-t border-border-subtle px-4 py-3">
            <Text className="text-sm text-foreground-muted">
              {kind === null ? gt`Nothing recorded yet.` : gt`No entries of this kind.`}
            </Text>
          </View>
        ) : (
          <>
            {firstPage.data.entries.map((entry) => (
              <HistoryRow
                key={entry.id}
                entry={entry}
                onOpen={(threadId) => openThread({ environmentId, threadId })}
              />
            ))}
            {morePages.map((before, index) => (
              <HistoryPage
                key={before}
                environmentId={environmentId}
                kind={kind}
                before={before}
                isLast={index === morePages.length - 1}
                onLoadMore={(next) => setMorePages((pages) => [...pages, next])}
                onOpen={(threadId) => openThread({ environmentId, threadId })}
              />
            ))}
            {lastPage === undefined && firstPage.data.nextBefore !== null ? (
              <LoadMoreRow
                onPress={() => {
                  const next = firstPage.data?.nextBefore;
                  if (next) setMorePages([next]);
                }}
              />
            ) : null}
          </>
        )}
        <Separated>
          <ListActionRow
            icon="trash"
            tone="danger"
            label={gt`Clear history`}
            loading={busy === "clear"}
            disabled={!canOperate || busy !== null}
            onPress={confirmClear}
          />
        </Separated>
      </SettingsSection>
    </>
  );
}

function LoadMoreRow(props: { readonly onPress: () => void }) {
  const gt = useGT();
  return (
    <Separated>
      <ListActionRow label={gt`Load more`} onPress={props.onPress} />
    </Separated>
  );
}

function HistoryPage(props: {
  readonly environmentId: EnvironmentId;
  readonly kind: StallWatchdogHistoryKind | null;
  readonly before: StallWatchdogHistoryCursor;
  readonly isLast: boolean;
  readonly onLoadMore: (before: StallWatchdogHistoryCursor) => void;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const page = useEnvironmentQuery(
    serverEnvironment.stallWatchdogHistory({
      environmentId: props.environmentId,
      input:
        props.kind === null ? { before: props.before } : { before: props.before, kind: props.kind },
    }),
  );
  if (page.error) {
    return (
      <View className="border-t border-border-subtle px-4 py-3">
        <Text className="text-xs text-danger-foreground">{page.error}</Text>
      </View>
    );
  }
  if (page.data === null) {
    return (
      <View className="border-t border-border-subtle px-4 py-3">
        <Text className="text-sm text-foreground-muted">{gt`Loading history…`}</Text>
      </View>
    );
  }
  const next = page.data.nextBefore;
  return (
    <>
      {page.data.entries.map((entry) => (
        <HistoryRow key={entry.id} entry={entry} onOpen={props.onOpen} />
      ))}
      {props.isLast && next !== null ? (
        <LoadMoreRow onPress={() => props.onLoadMore(next)} />
      ) : null}
    </>
  );
}

function HistoryRow(props: {
  readonly entry: StallWatchdogHistoryEntry;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const labels = useStallWatchdogLabels();
  const percentFormat = new Intl.NumberFormat(useFormattingLocale(), { style: "percent" });
  const { entry } = props;
  const parts = [
    labels.kind(entry.kind),
    entry.outcome,
    entry.trigger === null ? null : labels.trigger(entry.trigger),
    entry.stalled === null ? null : gt`stalled ${{ value: percentFormat.format(entry.stalled) }}`,
    entry.confidence === null
      ? null
      : gt`confidence ${{ value: percentFormat.format(entry.confidence) }}`,
  ].filter((part): part is string => part !== null && part.length > 0);
  const threadId = entry.threadId;
  const meta =
    entry.detail.length > 0 ? (
      <Text className="text-xs text-foreground-muted" numberOfLines={2}>
        {entry.detail}
      </Text>
    ) : undefined;
  const content = {
    label: entry.threadTitle ?? gt`Whole pass`,
    description: parts.join(" · "),
    detail: formatRelativeTimeLabel(entry.at, messages),
    meta,
  };
  return (
    <Separated>
      {threadId === null ? (
        <View className="bg-grouped-card">
          <ListRowLayout {...content} />
        </View>
      ) : (
        <ListActionRow {...content} onPress={() => props.onOpen(threadId)} />
      )}
    </Separated>
  );
}

export function SettingsStallWatchdogRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const targets = selectedTargets.filter(
    (target) => target.serverConfig.environment.capabilities.stallWatchdog === true,
  );

  return (
    <SettingsScreen title={gt`Stall watchdog`} menus={[environmentMenu]}>
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        <SharedSettingsNote />
        {targets.length === 0 ? (
          <Text className="text-foreground-muted">
            {gt`Connect an environment whose server has the stall watchdog.`}
          </Text>
        ) : (
          targets.map((target) => (
            <EnvironmentStallWatchdogSection
              key={target.environmentId}
              environmentId={target.environmentId}
              environmentLabel={target.label}
            />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
