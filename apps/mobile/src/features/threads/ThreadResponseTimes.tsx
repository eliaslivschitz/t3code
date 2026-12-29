import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  type LongResponseView,
  responseTimesCopy,
  responseTimesView,
} from "@t3tools/client-runtime/response-times";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { withTextDirectionMark } from "@t3tools/shared/textDirection";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { StatusPill } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const ROWS_AT_FIRST = 3;
const NATURAL_DIRECTION = { writingDirection: "auto" } as const;
const NO_VERDICT_TONE = { pillClassName: "bg-subtle", textClassName: "text-foreground-muted" };
const VERDICT_TONES = {
  justified: {
    pillClassName: "bg-adaptive-emerald-500-a12-a16",
    textClassName: "text-adaptive-emerald-700-300",
  },
  partly: { pillClassName: "bg-warning", textClassName: "text-warning-foreground" },
  unjustified: { pillClassName: "bg-danger", textClassName: "text-danger-foreground" },
} as const;

type Copy = ReturnType<typeof responseTimesCopy>;

/** How long the thread took to answer: one line, and a list of the answers that took long. */
export function ThreadResponseTimes({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const { data, isPending } = useEnvironmentQuery(
    threadEnvironment.responseTimes({ environmentId, input: { threadId } }),
  );
  const nowMs = toServerClock(environmentId, useNowMinuteMs(data?.latest?.endedAt === null));
  const m = useMessages();
  const locale = useFormattingLocale();
  const [rows, setRows] = useState(ROWS_AT_FIRST);
  // Holds the line's place, so the page does not move when it arrives.
  if (data === null) return isPending ? <View className="h-5" /> : null;
  const copy = responseTimesCopy(m);
  const { summary, long } = responseTimesView(data, nowMs, m, locale);
  if (summary === null) return null;

  return (
    <View className="gap-4">
      <View className="flex-row items-center gap-2">
        <SymbolView
          name="timer"
          size={18}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
        <Text className="flex-1 text-sm text-foreground-muted">{summary}</Text>
      </View>
      {long.length > 0 && (
        <View>
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 font-t3-bold text-base text-foreground">{copy.heading}</Text>
            <Text className="text-sm text-foreground-muted">{long.length}</Text>
          </View>
          {long.slice(0, rows).map((response) => (
            <LongResponse
              key={response.runId}
              threadRef={threadRef}
              response={response}
              copy={copy}
            />
          ))}
          {long.length > rows && (
            <Pressable
              accessibilityRole="button"
              className="min-h-11 justify-center"
              onPress={() => setRows(rows + 10)}
            >
              <Text className="text-sm text-primary">{copy.more}</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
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
    <View className="gap-2 border-b border-border py-3">
      <View className="min-h-11 flex-row items-center gap-2">
        <Text className="font-t3-bold text-base text-foreground">{response.duration}</Text>
        <Text numberOfLines={1} className="flex-1 text-xs text-foreground-muted">
          {response.detail}
        </Text>
        {check ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${check.verdictLabel} · ${response.duration}`}
            accessibilityState={{ expanded: open }}
            className="min-h-11 flex-row items-center gap-1.5"
            onPress={() => setOpen(!open)}
          >
            <StatusPill
              {...(check.verdict === null ? NO_VERDICT_TONE : VERDICT_TONES[check.verdict])}
              label={check.verdictLabel}
              size="compact"
            />
            <SymbolView
              name={open ? "chevron.up" : "chevron.down"}
              size={16}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </Pressable>
        ) : (
          canCheck && (
            <CheckButton
              label={checking ? copy.checking : copy.justify}
              duration={response.duration}
              checking={checking}
              onPress={justify}
            />
          )
        )}
      </View>
      {response.prompt !== "" && (
        <Text numberOfLines={2} style={NATURAL_DIRECTION} className="text-sm text-foreground-muted">
          {withTextDirectionMark(response.prompt)}
        </Text>
      )}
      {state === "failed" && (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {copy.failed}
        </Text>
      )}
      {open && check && (
        <View className="gap-4 rounded-2xl bg-card-alt p-3">
          <Text selectable style={NATURAL_DIRECTION} className="text-base text-foreground">
            {withTextDirectionMark(check.why ?? copy.unexplained)}
          </Text>
          {check.faster !== null && (
            <View className="gap-1">
              <Text className="text-xs text-foreground-muted">{copy.faster}</Text>
              <Text selectable style={NATURAL_DIRECTION} className="text-base text-foreground">
                {withTextDirectionMark(check.faster)}
              </Text>
            </View>
          )}
          <View className="gap-2.5">
            <Text className="text-xs text-foreground-muted">{copy.activities}</Text>
            {check.activities.map(({ id, label, duration, percent }) => (
              <View key={id} className="gap-1">
                <View className="flex-row justify-between gap-2">
                  <Text className="flex-1 text-sm text-foreground">{label}</Text>
                  <Text className="text-sm text-foreground-muted">
                    {duration} · {percent}%
                  </Text>
                </View>
                <View className="h-1 overflow-hidden rounded-full bg-border">
                  <View
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${percent}%` }}
                  />
                </View>
              </View>
            ))}
          </View>
          {check.steps.length > 0 && (
            <View className="gap-2">
              <Text className="text-xs text-foreground-muted">{copy.steps}</Text>
              {check.steps.map(({ id, label, duration }) => (
                <View key={id} className="flex-row justify-between gap-3">
                  <Text
                    numberOfLines={2}
                    style={NATURAL_DIRECTION}
                    className="flex-1 text-sm text-foreground"
                  >
                    {label}
                  </Text>
                  <Text className="text-sm text-foreground-muted">{duration}</Text>
                </View>
              ))}
            </View>
          )}
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 text-xs text-foreground-muted">{check.covers}</Text>
            {canCheck && (
              <CheckButton
                label={checking ? copy.checking : copy.again}
                duration={response.duration}
                checking={checking}
                onPress={justify}
              />
            )}
          </View>
        </View>
      )}
    </View>
  );
}

function CheckButton({
  label,
  duration,
  checking,
  onPress,
}: {
  label: string;
  duration: string;
  checking: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} · ${duration}`}
      accessibilityState={{ disabled: checking, busy: checking }}
      disabled={checking}
      className="min-h-11 justify-center rounded-xl border border-border px-4 active:opacity-70"
      onPress={onPress}
    >
      <Text
        className={
          checking ? "text-sm text-foreground-muted" : "font-t3-medium text-sm text-foreground"
        }
      >
        {label}
      </Text>
    </Pressable>
  );
}
