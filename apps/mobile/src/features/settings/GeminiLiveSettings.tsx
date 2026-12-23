import { apiKeyStatus } from "@t3tools/client-runtime/api-keys";
import {
  buildGeminiLiveContext,
  buildOpenAIRealtimeSetup,
  liveProviderNames,
  liveProviders,
  openaiLiveVoices,
  type LiveProvider,
  getGeminiLiveVoices,
  formatLiveCost,
  liveCallTotals,
  liveHistoryCost,
  liveLanguageCode,
  livePatienceLevels,
  type LivePreferences,
  type LiveCallRecord,
} from "@t3tools/client-runtime/voice-input";
import { useState, useEffect, useSyncExternalStore, useRef } from "react";

import * as Option from "effect/Option";
import type { GeminiLiveVoice } from "@t3tools/contracts";
import { usePreparedConnection } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { mobileLiveNotebook } from "../voice-input/geminiLiveNotebook";
import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { View, type TextInputInstance } from "react-native";
import { useGT } from "gt-react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SearchField } from "../../components/ui/SearchField";
import { Sheet } from "../../components/ui/Sheet";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";

import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { LiveVoiceKeys, useLiveKeys } from "./LiveVoiceKeys";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";

export function GeminiLiveSettings() {
  const book = mobileLiveNotebook();
  const provider = useSyncExternalStore(book.subscribeCalls, book.provider);
  return <ProviderSettings key={provider} provider={provider} select={book.selectProvider} />;
}

function ProviderSettings({
  provider,
  select,
}: {
  provider: LiveProvider;
  select: (provider: LiveProvider) => void;
}) {
  const keys = useLiveKeys(provider);
  const environmentMenu = useSettingsEnvironmentMenu();
  const gt = useGT();
  const book = mobileLiveNotebook();
  const [prefs, setPrefs] = useState(() => book.preferences(provider));
  const calls = useSyncExternalStore(book.subscribeCalls, book.calls);
  const prepared = usePreparedConnection(
    keys.machines.find((machine) => apiKeyStatus(machine, { service: provider }) === "ready")
      ?.environmentId ?? null,
  );
  const [voices, setVoices] = useState<readonly GeminiLiveVoice[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Google's current voice catalog from a machine whose key works
  useEffect(() => {
    if (provider === "openai" || Option.isNone(prepared)) return;
    const abort = new AbortController();
    void runSpeech(getGeminiLiveVoices(prepared.value), abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) setVoices(result);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [prepared, provider]);
  const catalog =
    provider === "openai"
      ? openaiLiveVoices.map((name) => ({ name, id: name, language: "" }))
      : voices.length
        ? voices
        : ["Zephyr", "Kore", "Puck", "Aoede", "Charon", "Fenrir"].map((name) => ({
            id: name,
            name,
            language: "",
          }));
  const [panel, setPanel] = useState<
    "voice" | "language" | "instructions" | "patience" | "context" | null
  >(null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<TextInputInstance | null>(null);
  const total = liveHistoryCost(calls);
  const patienceNames = { quick: gt`Quick`, balanced: gt`Balanced`, patient: gt`Patient` };
  const panelTitles = {
    voice: gt`Voice`,
    language: gt`Language code`,
    instructions: gt`Custom instructions`,
    patience: gt`Wait before answering`,
    context: gt`Call startup context`,
  };
  const [expanded, setExpanded] = useState<LiveCallRecord | null>(null);

  const context = buildGeminiLiveContext(prefs, true, true, true).setup;
  const language = liveLanguageCode(prefs.language);
  const languageHint =
    prefs.language.trim() !== "" && !language
      ? gt`That isn't a language code, so the call will use Automatic.`
      : gt`Automatic follows the language you speak.`;
  const setupDetails =
    provider === "openai"
      ? buildOpenAIRealtimeSetup({ preferences: prefs }, context).session
      : context;
  function change(patch: Partial<LivePreferences>) {
    const next = { ...prefs, ...patch };
    book.savePreferences(next, provider);
    setPrefs(next);
  }
  return (
    <SettingsScreen title={gt`Live voice`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-4 pb-12"
      >
        <SettingsSection title={gt`Provider`}>
          {liveProviders.map((id) => (
            <ListChoiceRow
              key={id}
              selected={provider === id}
              label={liveProviderNames[id]}
              onPress={() => select(id)}
            />
          ))}
        </SettingsSection>
        <LiveVoiceKeys provider={provider} {...keys} />
        <SettingsSection title={liveProviderNames[provider]}>
          <ListRow
            icon="mic"
            label={gt`Voice`}
            detail={catalog.find((v) => v.id === prefs.voice)?.name ?? prefs.voice}
            onPress={() => {
              setQuery("");
              setPanel("voice");
            }}
          />
          <ListRow
            icon="globe"
            label={gt`Language`}
            detail={language ?? gt`Automatic`}
            onPress={() => setPanel("language")}
          />
        </SettingsSection>
        <SettingsSection title={gt`Conversation`} footer={gt`Changes apply to your next call.`}>
          {provider === "gemini" && (
            <ListToggleRow
              label={gt`Proactive vision`}
              value={prefs.proactiveVideo}
              onValueChange={(proactiveVideo) => change({ proactiveVideo })}
            />
          )}
          <ListRow
            label={gt`Wait before answering`}
            detail={patienceNames[prefs.patience]}
            onPress={() => setPanel("patience")}
          />
          <ListToggleRow
            label={gt`Show captions`}
            value={prefs.captions}
            onValueChange={(captions) => change({ captions })}
          />
          <ListToggleRow
            label={gt`Interrupt when I speak`}
            value={prefs.interruptible}
            onValueChange={(interruptible) => change({ interruptible })}
          />
          <ListRow
            label={gt`Custom instructions`}
            {...(prefs.instructions && { detail: prefs.instructions })}
            onPress={() => setPanel("instructions")}
          />
          <ListRow label={gt`Call startup context`} onPress={() => setPanel("context")} />
        </SettingsSection>
        <SettingsSection title={gt`Call history on this device`}>
          <ListRowLayout
            label={gt`Estimated paid-tier cost`}
            detail={formatLiveCost(total.usd)}
            {...(total.unpriced
              ? { description: gt`Calls without a price: ${{ count: total.unpriced }}` }
              : {})}
          />
          {calls.length === 0 && (
            <Text
              className="px-4 pb-4 text-foreground-muted"
              textRole="footnote"
            >{gt`No calls recorded yet.`}</Text>
          )}
          {calls.map((call) => (
            <ListRow
              key={call.key}
              description={liveProviderNames[call.provider ?? "gemini"]}
              label={new Date(call.started).toLocaleString()}
              detail={formatLiveCost(liveCallTotals(call).usd)}
              onPress={() => setExpanded(call)}
            />
          ))}
        </SettingsSection>
      </ScrollView>
      {panel === "voice" && (
        <Sheet title={panelTitles.voice} onClose={() => setPanel(null)}>
          <LegendList
            renderScrollComponent={NativeScrollView}
            className="flex-1"
            estimatedItemSize={58}
            extraData={prefs}
            recycleItems
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 }}
            data={catalog.filter((v) =>
              [v.name, v.id, v.language]
                .join(" ")
                .toLowerCase()
                .includes(query.trim().toLowerCase()),
            )}
            keyExtractor={(v) => v.id}
            ListHeaderComponent={
              <View className="mb-3 flex-row">
                <SearchField
                  inputRef={searchRef}
                  autoFocus={false}
                  value={query}
                  onChangeText={setQuery}
                  accessibilityLabel={gt`Search voices`}
                  placeholder={gt`Search voices`}
                  clearAccessibilityLabel={gt`Clear search`}
                />
              </View>
            }
            ListEmptyComponent={
              <Text
                textRole="footnote"
                className="px-4 py-3 text-foreground-muted"
              >{gt`No results`}</Text>
            }
            renderItem={({ item }) => (
              <ListChoiceRow
                label={item.name}
                {...(item.language ? { description: item.language } : {})}
                selected={prefs.voice === item.id}
                onPress={() => {
                  change({ voice: item.id });
                  setPanel(null);
                }}
              />
            )}
          />
        </Sheet>
      )}
      {panel !== null && panel !== "voice" && (
        <Sheet title={panelTitles[panel]} onClose={() => setPanel(null)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-3 px-5 pt-4 pb-10"
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            {panel === "patience" && (
              <SettingsSection
                footer={gt`Balanced and Patient let you pause to think without being cut off. Quick answers at the first pause.`}
              >
                {livePatienceLevels.map((level) => (
                  <ListChoiceRow
                    key={level}
                    label={patienceNames[level]}
                    selected={prefs.patience === level}
                    onPress={() => {
                      change({ patience: level });
                      setPanel(null);
                    }}
                  />
                ))}
              </SettingsSection>
            )}
            {panel === "language" && (
              <>
                <AppTextInput
                  accessibilityLabel={panelTitles.language}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="he-IL"
                  value={prefs.language}
                  onChangeText={(language) => change({ language })}
                />
                <Text textRole="footnote" className="px-4 text-foreground-muted">
                  {languageHint}
                </Text>
              </>
            )}
            {panel === "instructions" && (
              <AppTextInput
                accessibilityLabel={panelTitles.instructions}
                multiline
                textAlignVertical="top"
                className="min-h-32"
                value={prefs.instructions}
                onChangeText={(instructions) => change({ instructions })}
              />
            )}
            {panel === "context" && (
              <SettingsSection>
                <ListRowLayout
                  label={gt`Thread context`}
                  description={gt`Recent visible messages are included. During the call the voice assistant reads what the agent is doing now, searches the thread, and tells you when a run ends or waits for you.`}
                />
                <ListRowLayout
                  label={gt`Tools in a writable thread`}
                  description={
                    context.tools
                      ?.flatMap((group) => group.functionDeclarations.map((tool) => tool.name))
                      .join(", ") ?? ""
                  }
                />
                <ListRowLayout label={gt`MCP servers`} detail={gt`None`} />
                <SetupDetails value={setupDetails} />
              </SettingsSection>
            )}
          </ScrollView>
        </Sheet>
      )}
      {expanded && <HistoryDetails call={expanded} onClose={() => setExpanded(null)} />}
    </SettingsScreen>
  );
}

function SetupDetails({ value }: { value: unknown }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <ListRow
        label={open ? gt`Hide setup details` : gt`Show setup details`}
        onPress={() => setOpen(!open)}
      />
      {open && (
        <Text selectable className="px-4 pb-4 font-mono text-xs">
          {JSON.stringify(value, null, 2)}
        </Text>
      )}
    </>
  );
}

function HistoryDetails({ call, onClose }: { call: LiveCallRecord; onClose: () => void }) {
  const gt = useGT();
  const totals = liveCallTotals(call);
  const [raw, setRaw] = useState(false);
  return (
    <Sheet title={new Date(call.started).toLocaleString()} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4 pb-12"
      >
        <SettingsSection>
          {call.thread && <ListRowLayout label={gt`Thread`} detail={call.thread} />}
          <ListRowLayout
            label={gt`Duration`}
            detail={Math.round((call.ended - call.started) / 1000) + "s"}
          />
          {call.failed && <ListRowLayout label={gt`Status`} detail={gt`Failed`} />}
          <ListRowLayout label={gt`Estimated paid-tier cost`} detail={formatLiveCost(totals.usd)} />
        </SettingsSection>
        {call.usage.length > 0 && (
          <SettingsSection title={gt`Tokens`}>
            <ListRowLayout label={gt`Total`} detail={totals.total.toLocaleString()} />
            <ListRowLayout label={gt`Input tokens`} detail={totals.input.toLocaleString()} />
            <ListRowLayout label={gt`Output tokens`} detail={totals.output.toLocaleString()} />
            <ListRowLayout label={gt`Thinking tokens`} detail={totals.thinking.toLocaleString()} />
            <ListRow label={gt`Usage details`} onPress={() => setRaw(!raw)} />
            {raw && (
              <Text selectable className="px-4 pb-4 font-mono text-xs">
                {JSON.stringify(call.usage, null, 2)}
              </Text>
            )}
          </SettingsSection>
        )}
        {call.transcript.length > 0 && (
          <SettingsSection title={gt`Transcript`}>
            {call.transcript.map((line, i) => (
              // oxlint-disable-next-line react/no-array-index-key -- completed transcripts are immutable
              <View key={i} className="gap-1 px-4 py-3">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {line.speaker === "user" ? gt`You` : liveProviderNames[call.provider ?? "gemini"]}
                </Text>
                <Text selectable>{line.text}</Text>
              </View>
            ))}
          </SettingsSection>
        )}
      </ScrollView>
    </Sheet>
  );
}
