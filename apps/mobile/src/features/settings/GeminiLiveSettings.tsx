import { apiKeyReadiness, apiKeyStatus, apiKeySummary } from "@t3tools/client-runtime/api-keys";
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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GeminiLiveVoice } from "@t3tools/contracts/environmentHttp";
import { usePreparedConnection } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { mobileAssistantPipelines } from "../voice-input/assistantPipeline";
import { mobileLiveNotebook, selectLiveDefault } from "../voice-input/geminiLiveNotebook";
import { hasStudio } from "../studio/openStudio";
import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { View, type TextInputInstance } from "react-native";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SearchField } from "../../components/ui/SearchField";
import { Sheet } from "../../components/ui/Sheet";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";

import { SettingsDisclosure } from "./components/SettingsDisclosure";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";
import { StudioSettingsRow } from "./components/StudioSettingsRow";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { type EditedLiveKey, LiveKeySheet, LiveVoiceKeys, useLiveKeys } from "./LiveVoiceKeys";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";

export function GeminiLiveSettings() {
  const book = mobileLiveNotebook(true);
  const provider = useSyncExternalStore(book.subscribeCalls, book.provider);
  return <ProviderSettings key={provider} provider={provider} select={selectLiveDefault} />;
}

function ProviderSettings({
  provider,
  select,
}: {
  provider: LiveProvider;
  select: (provider: LiveProvider) => void;
}) {
  const keys = useLiveKeys(provider);
  const target = { service: provider };
  const [editedKey, setEditedKey] = useState<EditedLiveKey | null>(null);
  const readiness = apiKeyReadiness(keys.machines, target);
  // Checking again keeps the key rows where they are.
  const [settled, setSettled] = useState(readiness);
  if (readiness !== "checking" && settled !== readiness) setSettled(readiness);
  const working = keys.machines.find((machine) => apiKeyStatus(machine, target) === "ready");
  const connected = keys.machines.find((machine) => machine.config !== null);
  const environmentMenu = useSettingsEnvironmentMenu();
  const m = useMessages();
  const gt = useGT();
  const book = mobileLiveNotebook();
  const [prefs, setPrefs] = useState(() => book.preferences(provider));
  const calls = useSyncExternalStore(book.subscribeCalls, book.calls);
  const prepared = usePreparedConnection(working?.environmentId ?? null);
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
        <SettingsSection title={gt`Live voice`}>
          <ListRowLayout label={gt`Voice provider`} />
          {liveProviders.map((id) => (
            <ListChoiceRow
              key={id}
              selected={provider === id}
              label={liveProviderNames[id]}
              onPress={() => select(id)}
            />
          ))}
          {settled === "setup" ? (
            <LiveVoiceKeys provider={provider} {...keys} onEdit={setEditedKey} />
          ) : (
            <ListRowLayout
              label={gt`Connection`}
              description={apiKeySummary(keys.machines, target, m)}
            />
          )}
          <ListRow
            label={gt`Voice`}
            detail={catalog.find((v) => v.id === prefs.voice)?.name ?? prefs.voice}
            onPress={() => {
              setQuery("");
              setPanel("voice");
            }}
          />
          <ListRow
            label={gt`Language`}
            detail={language ?? gt`Automatic`}
            onPress={() => setPanel("language")}
          />
        </SettingsSection>
        {hasStudio() && (
          <AssistantPipelineSection
            environmentId={working?.environmentId ?? connected?.environmentId}
          />
        )}
        <SettingsSection title={gt`Conversation`} footer={gt`Changes apply to your next call.`}>
          <ListRow
            label={gt`Wait before answering`}
            detail={patienceNames[prefs.patience]}
            onPress={() => setPanel("patience")}
          />
          <ListToggleRow
            label={gt`Interrupt when I speak`}
            value={prefs.interruptible}
            onValueChange={(interruptible) => change({ interruptible })}
          />
          <ListToggleRow
            label={gt`Show captions`}
            value={prefs.captions}
            onValueChange={(captions) => change({ captions })}
          />
          {provider === "gemini" && (
            <ListToggleRow
              label={gt`Proactive vision`}
              value={prefs.proactiveVideo}
              onValueChange={(proactiveVideo) => change({ proactiveVideo })}
            />
          )}
        </SettingsSection>
        <SettingsSection>
          <SettingsDisclosure icon="slider.horizontal.3" label={gt`Advanced`}>
            <ListRow
              label={gt`Custom instructions`}
              {...(prefs.instructions && { detail: prefs.instructions })}
              onPress={() => setPanel("instructions")}
            />
            <ListRow label={gt`Call startup context`} onPress={() => setPanel("context")} />
            {settled === "ready" && (
              <LiveVoiceKeys provider={provider} {...keys} onEdit={setEditedKey} />
            )}
          </SettingsDisclosure>
        </SettingsSection>
        <SettingsSection>
          {calls.length === 0 ? (
            <ListRowLayout label={gt`Call history`} description={gt`No calls recorded yet.`} />
          ) : (
            <SettingsDisclosure
              label={gt`Call history`}
              description={[
                gt`${plural(
                  { count: calls.length },
                  {
                    one: part`${{ count: calls.length }} call on this device`,
                    other: part`${{ count: calls.length }} calls on this device`,
                  },
                )}`,
                `${gt`Estimated paid-tier cost`} ${formatLiveCost(total.usd)}`,
                ...(total.unpriced
                  ? [gt`Calls without a price: ${{ count: total.unpriced }}`]
                  : []),
              ].join(" · ")}
            >
              {calls.map((call) => (
                <ListRow
                  key={call.key}
                  description={liveProviderNames[call.provider ?? "gemini"]}
                  label={new Date(call.started).toLocaleString()}
                  detail={formatLiveCost(liveCallTotals(call).usd)}
                  onPress={() => setExpanded(call)}
                />
              ))}
            </SettingsDisclosure>
          )}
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
      {editedKey !== null && (
        <LiveKeySheet
          provider={provider}
          {...keys}
          edited={editedKey}
          onClose={() => setEditedKey(null)}
        />
      )}
      {expanded && <HistoryDetails call={expanded} onClose={() => setExpanded(null)} />}
    </SettingsScreen>
  );
}

/** Which pipeline an Assistant call goes through. The studio keeps an applied copy on this device. */
function AssistantPipelineSection({ environmentId }: { environmentId: EnvironmentId | undefined }) {
  const gt = useGT();
  const selection = useSyncExternalStore(
    mobileAssistantPipelines.subscribe,
    mobileAssistantPipelines.selection,
  );
  const broken = selection?.broken === true;
  return (
    <SettingsSection
      title={gt`Pipeline`}
      {...(selection?.broken === false && selection.provider
        ? { footer: gt`Assistant calls use the provider selected in this pipeline.` }
        : {})}
    >
      <StudioSettingsRow
        feature="assistant"
        at="select"
        environmentId={environmentId}
        label={gt`Assistant pipeline`}
        description={
          broken
            ? gt`The saved pipeline can't be read, so Assistant calls can't start. Choose one again or use the default.`
            : (selection?.name ?? gt`Default`)
        }
        {...(broken ? { tone: "danger" as const } : {})}
      />
      {selection !== null && (
        <ListActionRow
          icon="arrow.uturn.backward"
          label={gt`Use default`}
          onPress={() => mobileAssistantPipelines.select(null)}
        />
      )}
      <StudioSettingsRow
        feature="assistant"
        environmentId={environmentId}
        label={gt`Open in Studio`}
      />
    </SettingsSection>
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
