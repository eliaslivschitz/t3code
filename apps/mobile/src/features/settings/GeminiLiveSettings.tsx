import {
  buildGeminiLiveContext,
  getGeminiLiveVoices,
  formatLiveCost,
  liveCallTotals,
  liveHistoryCost,
  liveThinkingLevels,
  type LivePreferences,
} from "@t3tools/client-runtime/voice-input";
import { useState, useEffect } from "react";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import type { GeminiLiveVoice } from "@t3tools/contracts";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { mobileLiveNotebook } from "../voice-input/geminiLiveNotebook";
import { Switch, TextInput, View } from "react-native";
import { useGT } from "gt-react-native";
import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments } from "../../state/environments";
import { EnvironmentId as Id } from "@t3tools/contracts";

export function GeminiLiveSettings() {
  const { environments } = useEnvironments();
  const environment = environments[0]?.environmentId ?? Id.make("local");
  const gt = useGT();
  const book = mobileLiveNotebook();
  const [prefs, setPrefs] = useState(book.preferences);
  const [calls] = useState(book.calls);
  const prepared = useAtomValue(environmentSession.preparedConnectionValueAtom(environment));
  const [voices, setVoices] = useState<readonly GeminiLiveVoice[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Google's current voice catalog from the paired environment while the dialog is open
  useEffect(() => {
    if (Option.isNone(prepared)) return;
    const abort = new AbortController();
    void runSpeech(getGeminiLiveVoices(prepared.value), abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) setVoices(result);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [prepared]);
  const catalog = voices.length
    ? voices
    : ["Zephyr", "Kore", "Puck", "Aoede", "Charon", "Fenrir"].map((name) => ({
        id: name,
        name,
        language: "",
      }));
  const [query, setQuery] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [showContext, setShowContext] = useState(false);
  const context = buildGeminiLiveContext(prefs, true, true).setup;
  function change(patch: Partial<LivePreferences>) {
    const next = { ...prefs, ...patch };
    book.savePreferences(next);
    setPrefs(next);
  }
  return (
    <SettingsScreen title={gt`Gemini Live`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4 pb-12"
      >
        <SettingsSection title={gt`Voice`} footer={gt`Changes apply to your next call.`}>
          <ListActionRow label={gt`Voice`} detail={prefs.voice} onPress={() => setQuery("")} />
          <View className="gap-3 p-4">
            {query !== null && (
              <Sheet title={gt`Choose voice`} onClose={() => setQuery(null)}>
                <ScrollView
                  contentContainerClassName="gap-2 p-4"
                  keyboardShouldPersistTaps="handled"
                >
                  <TextInput
                    accessibilityLabel={gt`Search voices`}
                    placeholder={gt`Search voices`}
                    value={query}
                    onChangeText={setQuery}
                    className="rounded-lg bg-subtle-strong p-3 text-foreground"
                  />
                  {catalog
                    .filter((v) =>
                      (v.name + " " + v.id + " " + v.language)
                        .toLowerCase()
                        .includes(query.toLowerCase()),
                    )
                    .slice(0, 40)
                    .map((v) => (
                      <ListChoiceRow
                        key={v.id}
                        label={v.name + " " + v.language}
                        selected={prefs.voice === v.id}
                        onPress={() => {
                          change({ voice: v.id });
                          setQuery(null);
                        }}
                      />
                    ))}
                </ScrollView>
              </Sheet>
            )}
            <Text>{gt`Language code`}</Text>
            <TextInput
              className="rounded-lg bg-subtle-strong p-3 text-foreground"
              accessibilityLabel={gt`Language code`}
              placeholder={"he-IL"}
              value={prefs.language}
              onChangeText={(language) => change({ language })}
            />
          </View>
        </SettingsSection>
        <SettingsSection title={gt`Gemini Live`}>
          <View className="gap-4 p-4">
            <View className="flex-row items-center justify-between">
              <Text>{gt`Proactive vision`}</Text>
              <Switch
                accessibilityLabel={gt`Proactive vision`}
                value={prefs.proactiveVideo}
                onValueChange={(v) => change({ proactiveVideo: v })}
              />
            </View>
            <Text>{gt`Thinking level`}</Text>
            <SegmentedControl
              options={liveThinkingLevels.map((value) => ({
                value,
                label: value[0] + value.slice(1).toLowerCase(),
              }))}
              selected={prefs.thinking}
              onSelect={(thinking) => change({ thinking })}
            />

            <View className="flex-row items-center justify-between">
              <Text>{gt`Interrupt Gemini when I speak`}</Text>
              <Switch
                accessibilityLabel={gt`Interrupt Gemini when I speak`}
                value={prefs.interruptible}
                onValueChange={(interruptible) => change({ interruptible })}
              />
            </View>
            <Text>{gt`Custom instructions`}</Text>
            <TextInput
              className="rounded-lg bg-subtle-strong p-3 text-foreground"
              accessibilityLabel={gt`Custom instructions`}
              value={prefs.instructions}
              onChangeText={(instructions) => change({ instructions })}
              multiline
            />
          </View>
        </SettingsSection>
        <SettingsSection title={gt`Call startup context`}>
          <View className="gap-3 p-4">
            <Text>
              {gt`Tools in a writable thread`}{" "}
              {context.tools
                ?.flatMap((group) => group.functionDeclarations.map((tool) => tool.name))
                .join(", ")}
            </Text>
            <Text>{gt`MCP servers: none attached to Gemini Live.`}</Text>
            <Text>{gt`Earlier thread messages are not included in the call.`}</Text>
            <Button
              label={showContext ? gt`Hide setup details` : gt`Show setup details`}
              onPress={() => setShowContext(!showContext)}
            />
            {showContext && <Text selectable>{JSON.stringify(context, null, 2)}</Text>}
          </View>
        </SettingsSection>
        <SettingsSection title={gt`Call history on this device`}>
          <Text className="px-4 py-3 font-t3-medium">
            {gt`Estimated paid-tier cost`} · {formatLiveCost(liveHistoryCost(calls))}
          </Text>
          {calls.length === 0 && <Text>{gt`No calls recorded yet.`}</Text>}
          {calls.map((call) => {
            const totals = liveCallTotals(call);
            return (
              <View key={call.started} className="gap-2">
                <ListActionRow
                  label={new Date(call.started).toLocaleString()}
                  detail={formatLiveCost(totals.usd)}
                  onPress={() => setExpanded(call.started)}
                />
                {expanded === call.started && (
                  <Sheet
                    title={new Date(call.started).toLocaleString()}
                    onClose={() => setExpanded(null)}
                  >
                    <ScrollView contentContainerClassName="gap-3 p-5">
                      <Text>
                        {call.thread} · {Math.round((call.ended - call.started) / 1000)}s
                      </Text>
                      <Text>
                        {gt`Tokens`} · {call.usage.length ? totals.total : "-"} ·{" "}
                        {gt`Estimated paid-tier cost`} · {formatLiveCost(totals.usd)}
                      </Text>
                      <Text>
                        {gt`Input tokens`} {totals.input} / {gt`Output tokens`} {totals.output} /{" "}
                        {gt`Thinking tokens`} {totals.thinking}
                      </Text>
                      {call.transcript.map((line, i) => (
                        // oxlint-disable-next-line react/no-array-index-key -- completed transcripts are immutable and repeated utterances are distinct
                        <Text key={line.speaker + i}>
                          {line.speaker === "user" ? gt`You` : gt`Gemini Live`} · {line.text}
                        </Text>
                      ))}
                      <Text selectable>{JSON.stringify(call.usage, null, 2)}</Text>
                    </ScrollView>
                  </Sheet>
                )}
              </View>
            );
          })}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
