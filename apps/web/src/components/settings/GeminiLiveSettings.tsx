import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { Button } from "../ui/button";
import { apiKeyReadiness, apiKeyStatus, apiKeySummary } from "@t3tools/client-runtime/api-keys";
import {
  buildGeminiLiveContext,
  buildOpenAIRealtimeSetup,
  liveProviderNames,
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
import { useState, useEffect, useSyncExternalStore, type ReactNode } from "react";

import * as Option from "effect/Option";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GeminiLiveVoice } from "@t3tools/contracts/environmentHttp";
import { usePreparedConnection } from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { part, plural, useGT, useMessages } from "gt-react";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";

import { webAssistantPipelines } from "../../speech/assistantPipeline";
import { webLiveNotebook } from "../../speech/geminiLiveNotebook";
import { AdvancedSettings } from "./AdvancedSettings";
import { SettingsSection, SettingsRow, useSettingsSearchTargetId } from "./settingsLayout";
import { OpenStudioButton } from "./StudioSettingsRow";
import { type EditedLiveKey, LiveKeyDialog, LiveVoiceKeys, useLiveKeys } from "./LiveVoiceKeys";
import {
  SelectButton,
  Select,
  SelectTrigger,
  SelectPopup,
  SelectItem,
  SelectValue,
} from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  Combobox,
  ComboboxTrigger,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxEmpty,
  ComboboxList,
  ComboboxItem,
} from "../ui/combobox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ChevronRightIcon } from "lucide-react";

const ADVANCED_TARGET_IDS = ["live-voice-instructions", "gemini-live-keys"];

export function GeminiLiveSettings() {
  const book = webLiveNotebook();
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
  const gt = useGT();
  const [expanded, setExpanded] = useState<LiveCallRecord | null>(null);
  const [dialog, setDialog] = useState<"context" | "instructions" | null>(null);
  const book = webLiveNotebook();
  const [prefs, setPrefs] = useState(() => book.preferences(provider));
  const calls = useSyncExternalStore(book.subscribeCalls, book.calls);
  const m = useMessages();
  const keys = useLiveKeys(provider);
  const target = { service: provider };
  const [editedKey, setEditedKey] = useState<EditedLiveKey | null>(null);
  const readiness = apiKeyReadiness(keys.machines, target);
  // Checking again keeps the key rows where they are.
  const [settled, setSettled] = useState(readiness);
  if (readiness !== "checking" && settled !== readiness) setSettled(readiness);
  const working = keys.machines.find((machine) => apiKeyStatus(machine, target) === "ready");
  const connected = keys.machines.find((machine) => machine.config !== null);
  const prepared = usePreparedConnection(working?.environmentId ?? null);
  const [voices, setVoices] = useState<readonly GeminiLiveVoice[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Google's current voice catalog from a machine whose key works
  useEffect(() => {
    if (provider === "openai" || Option.isNone(prepared)) return;
    const abort = new AbortController();
    void runEnvironmentSpeech(getGeminiLiveVoices(prepared.value), { signal: abort.signal })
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
  const context = buildGeminiLiveContext(prefs, true, true, true).setup;
  const setupDetails =
    provider === "openai"
      ? buildOpenAIRealtimeSetup({ preferences: prefs }, context).session
      : context;
  function change(patch: Partial<LivePreferences>) {
    const next = { ...prefs, ...patch };
    book.savePreferences(next, provider);
    setPrefs(next);
  }
  const total = liveHistoryCost(calls);
  const notALanguage = prefs.language.trim() !== "" && !liveLanguageCode(prefs.language);
  const patienceNames = { quick: gt`Quick`, balanced: gt`Balanced`, patient: gt`Patient` };
  return (
    <>
      <SettingsSection id="gemini-live" title={gt`Live voice`}>
        <SettingsRow
          title={gt`Voice provider`}
          control={
            <Select
              value={provider}
              onValueChange={(value) => {
                if (value) select(value);
              }}
            >
              <SelectTrigger aria-label={gt`Voice provider`} size="sm">
                <SelectValue>{liveProviderNames[provider]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="gemini">{liveProviderNames.gemini}</SelectItem>
                <SelectItem value="openai">{liveProviderNames.openai}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        {settled === "setup" ? (
          <LiveVoiceKeys provider={provider} {...keys} onEdit={setEditedKey} />
        ) : (
          <SettingsRow
            title={gt`Connection`}
            description={
              <span aria-live="polite" className="whitespace-pre-line">
                {apiKeySummary(keys.machines, target, m)}
              </span>
            }
          />
        )}
        <SettingsRow
          title={gt`Voice`}
          control={
            <Combobox
              items={catalog}
              itemToStringLabel={(voice: GeminiLiveVoice) => voice.name}
              itemToStringValue={(voice: GeminiLiveVoice) => voice.id}
              isItemEqualToValue={(a, b) => a.id === b.id}
              filter={(voice, query) =>
                [voice.name, voice.id, voice.language]
                  .join(" ")
                  .toLowerCase()
                  .includes(query.trim().toLowerCase())
              }
              value={catalog.find((v) => v.id === prefs.voice) ?? null}
              onValueChange={(voice) => {
                if (voice) change({ voice: voice.id });
              }}
              autoHighlight
            >
              <ComboboxTrigger aria-label={gt`Voice`} render={<SelectButton size="sm" />}>
                {catalog.find((v) => v.id === prefs.voice)?.name ?? prefs.voice}
              </ComboboxTrigger>
              <ComboboxPopup align="end">
                <ComboboxSearchInput
                  autoFocus
                  aria-label={gt`Search voices`}
                  placeholder={gt`Search voices`}
                />
                <ComboboxEmpty>{gt`No results`}</ComboboxEmpty>
                <ComboboxList scrollAreaClassName="max-h-64">
                  {(voice: GeminiLiveVoice) => (
                    <ComboboxItem key={voice.id} value={voice}>
                      {voice.name} {voice.language}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxPopup>
            </Combobox>
          }
        />
        <SettingsRow
          title={gt`Language`}
          description={
            notALanguage
              ? gt`That isn't a language code, so the call will use Automatic.`
              : gt`Automatic follows the language you speak.`
          }
          control={
            <Input
              aria-label={gt`Language`}
              placeholder={gt`Automatic`}
              value={prefs.language}
              onChange={(e) => change({ language: e.target.value })}
            />
          }
        />
      </SettingsSection>
      <AssistantPipelineSection
        environmentId={working?.environmentId ?? connected?.environmentId}
      />
      <SettingsSection title={gt`Conversation`} description={gt`Changes apply to your next call.`}>
        <SettingsRow
          title={gt`Wait before answering`}
          description={gt`Balanced and Patient let you pause to think without being cut off. Quick answers at the first pause.`}
          control={
            <Select
              value={prefs.patience}
              onValueChange={(patience) => {
                if (patience) change({ patience });
              }}
            >
              <SelectTrigger aria-label={gt`Wait before answering`} size="sm">
                <SelectValue>{patienceNames[prefs.patience]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {livePatienceLevels.map((level) => (
                  <SelectItem key={level} value={level}>
                    {patienceNames[level]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title={gt`Interrupt when I speak`}
          control={
            <Switch
              aria-label={gt`Interrupt when I speak`}
              checked={prefs.interruptible}
              onCheckedChange={(interruptible) => change({ interruptible })}
            />
          }
        />
        <SettingsRow
          title={gt`Show captions`}
          description={gt`Shows what you said, the reply, and what the call did above the message box.`}
          control={
            <Switch
              aria-label={gt`Show captions`}
              checked={prefs.captions}
              onCheckedChange={(captions) => change({ captions })}
            />
          }
        />
        {provider === "gemini" && (
          <SettingsRow
            title={gt`Proactive vision`}
            control={
              <Switch
                aria-label={gt`Proactive vision`}
                checked={prefs.proactiveVideo}
                onCheckedChange={(proactiveVideo) => change({ proactiveVideo })}
              />
            }
          />
        )}
      </SettingsSection>
      <SettingsSection hideTitle title={gt`Advanced`}>
        <AdvancedSettings targetIds={ADVANCED_TARGET_IDS}>
          <SettingsRow
            id="live-voice-instructions"
            title={gt`Custom instructions`}
            description={
              prefs.instructions ? (
                <span className="line-clamp-1">{prefs.instructions}</span>
              ) : undefined
            }
            control={
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDialog("instructions")}
              >{gt`Edit`}</Button>
            }
          />
          <SettingsRow
            title={gt`Call startup context`}
            description={gt`Recent visible messages are included. During the call the voice assistant reads what the agent is doing now, searches the thread, and tells you when a run ends or waits for you.`}
            control={
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDialog("context")}
              >{gt`Show setup details`}</Button>
            }
          />
          {settled === "ready" && (
            <LiveVoiceKeys provider={provider} {...keys} onEdit={setEditedKey} />
          )}
        </AdvancedSettings>
      </SettingsSection>
      <SettingsSection id="live-call-history" title={gt`Call history`}>
        <CallHistoryDisclosure
          summary={
            <>
              {calls.length === 0
                ? gt`No calls recorded yet.`
                : gt`${plural(
                    { count: calls.length },
                    {
                      one: part`${{ count: calls.length }} call on this device`,
                      other: part`${{ count: calls.length }} calls on this device`,
                    },
                  )}`}
              {calls.length > 0 && (
                <span className="tabular-nums">
                  {" · "}
                  {gt`Estimated paid-tier cost`} {formatLiveCost(total.usd)}
                </span>
              )}
              {total.unpriced > 0 && (
                <span>
                  {" · "}
                  {gt`Calls without a price: ${{ count: total.unpriced }}`}
                </span>
              )}
            </>
          }
          empty={calls.length === 0}
        >
          {calls.map((call) => (
            <button
              type="button"
              key={call.key}
              className="flex w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-muted/50 focus-visible:outline-ring"
              onClick={() => setExpanded(call)}
            >
              <span className="min-w-0 flex-1 truncate">
                {new Date(call.started).toLocaleString()}
                <span className="ms-2 text-muted-foreground">
                  {liveProviderNames[call.provider ?? "gemini"]}
                </span>
              </span>
              <span className="tabular-nums text-muted-foreground">
                {formatLiveCost(liveCallTotals(call).usd)}
              </span>
              <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
            </button>
          ))}
        </CallHistoryDisclosure>
      </SettingsSection>
      {dialog === "instructions" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Custom instructions`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <Textarea
                aria-label={gt`Custom instructions`}
                rows={5}
                autoFocus
                value={prefs.instructions}
                onChange={(e) => change({ instructions: e.target.value })}
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
      {dialog === "context" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Call startup context`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-4 text-sm">
                <p>{gt`Recent visible messages are included. During the call the voice assistant reads what the agent is doing now, searches the thread, and tells you when a run ends or waits for you.`}</p>
                <p>
                  {gt`Tools in a writable thread`} ·{" "}
                  {context.tools
                    ?.flatMap((group) => group.functionDeclarations.map((tool) => tool.name))
                    .join(", ")}
                </p>
                <p>{gt`MCP servers: none attached.`}</p>
                <details>
                  <summary>{gt`Show setup details`}</summary>
                  <pre className="mt-2 whitespace-pre-wrap break-all text-xs">
                    {JSON.stringify(setupDetails, null, 2)}
                  </pre>
                </details>
              </div>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
      {editedKey !== null && (
        <LiveKeyDialog
          provider={provider}
          {...keys}
          edited={editedKey}
          onClose={() => setEditedKey(null)}
        />
      )}
      {expanded && <HistoryDetails call={expanded} onClose={() => setExpanded(null)} />}
    </>
  );
}

/** Which pipeline an Assistant call goes through. The studio keeps an applied copy on this device. */
function AssistantPipelineSection({ environmentId }: { environmentId: EnvironmentId | undefined }) {
  const gt = useGT();
  const selection = useSyncExternalStore(
    webAssistantPipelines.subscribe,
    webAssistantPipelines.selection,
  );
  return (
    <SettingsSection title={gt`Pipeline`}>
      <SettingsRow
        id="assistant-pipeline"
        title={gt`Assistant pipeline`}
        description={
          selection === null ? (
            gt`Default`
          ) : selection.broken ? (
            <span role="alert" className="text-destructive">
              {gt`The saved pipeline can't be read, so Assistant calls can't start. Choose one again or use the default.`}
            </span>
          ) : (
            <>
              <bdi className="block text-foreground">{selection.name}</bdi>
              {selection.provider &&
                gt`Assistant calls use the provider selected in this pipeline.`}
            </>
          )
        }
        control={
          <div className="flex flex-wrap items-center gap-1.5">
            {selection !== null && (
              <Button size="xs" variant="ghost" onClick={() => webAssistantPipelines.select(null)}>
                {gt`Use default`}
              </Button>
            )}
            <OpenStudioButton
              feature="assistant"
              at="select"
              environmentId={environmentId}
              label={gt`Choose`}
            />
            <OpenStudioButton
              feature="assistant"
              environmentId={environmentId}
              label={gt`Open in Studio`}
            />
          </div>
        }
      />
    </SettingsSection>
  );
}

/** One line until asked, so a long history never pushes the settings apart. */
function CallHistoryDisclosure({
  summary,
  empty,
  children,
}: {
  summary: ReactNode;
  empty: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const targetId = useSettingsSearchTargetId();
  const [seenTargetId, setSeenTargetId] = useState<string | null>(null);
  if (seenTargetId !== targetId) {
    setSeenTargetId(targetId);
    if (targetId === "live-call-history") setOpen(true);
  }
  if (empty) return <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">{summary}</p>;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-3 text-start text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4">
        <span className="min-w-0 flex-1">{summary}</span>
        <ChevronRightIcon
          aria-hidden
          className="size-4 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="border-t border-border/50">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function HistoryDetails({ call, onClose }: { call: LiveCallRecord; onClose: () => void }) {
  const gt = useGT();
  const totals = liveCallTotals(call);
  const rows = [
    ...(call.thread ? [[gt`Thread`, call.thread]] : []),
    [gt`Duration`, Math.round((call.ended - call.started) / 1000) + "s"],
    ...(call.failed ? [[gt`Status`, gt`Failed`]] : []),
    [gt`Estimated paid-tier cost`, formatLiveCost(totals.usd)],
    ...(call.usage.length
      ? [
          [gt`Tokens`, totals.total.toLocaleString()],
          [gt`Input tokens`, totals.input.toLocaleString()],
          [gt`Output tokens`, totals.output.toLocaleString()],
          [gt`Thinking tokens`, totals.thinking.toLocaleString()],
        ]
      : []),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{new Date(call.started).toLocaleString()}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5 text-sm">
            <dl className="divide-y divide-border">
              {rows.map(([label, value]) => (
                <div className="flex items-baseline justify-between gap-4 py-2" key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 text-end break-words tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {call.transcript.length > 0 && (
              <section className="space-y-3">
                <h3 className="font-medium">{gt`Transcript`}</h3>
                {call.transcript.map((line, i) => (
                  // oxlint-disable-next-line react/no-array-index-key -- completed transcripts are immutable
                  <p key={i}>
                    <span className="block text-xs text-muted-foreground">
                      {line.speaker === "user"
                        ? gt`You`
                        : liveProviderNames[call.provider ?? "gemini"]}
                    </span>
                    {line.text}
                  </p>
                ))}
              </section>
            )}
            {call.usage.length > 0 && (
              <details>
                <summary>{gt`Usage details`}</summary>
                <pre className="mt-2 whitespace-pre-wrap break-all text-xs">
                  {JSON.stringify(call.usage, null, 2)}
                </pre>
              </details>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
