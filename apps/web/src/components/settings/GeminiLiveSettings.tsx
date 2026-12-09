import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { Button } from "../ui/button";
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
  liveThinkingLevels,
  livePatienceLevels,
  type LivePreferences,
  type LiveCallRecord,
} from "@t3tools/client-runtime/voice-input";
import { useState, useEffect, useSyncExternalStore } from "react";

import * as Option from "effect/Option";
import type { GeminiLiveVoice } from "@t3tools/contracts";
import { usePreparedConnection } from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useGT } from "gt-react";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";

import { useEnvironments } from "../../state/environments";
import { webLiveNotebook } from "../../speech/geminiLiveNotebook";
import { SettingsSection, SettingsRow } from "./settingsLayout";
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
import { ChevronRightIcon } from "lucide-react";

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
  const { environments } = useEnvironments();
  const prepared = usePreparedConnection(
    environments.find((e) => e.connection.phase === "connected")?.environmentId ?? null,
  );
  const [voices, setVoices] = useState<readonly GeminiLiveVoice[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Google's current voice catalog from the paired environment while the dialog is open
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
  const levels = { MINIMAL: gt`Minimal`, LOW: gt`Low`, MEDIUM: gt`Medium`, HIGH: gt`High` };
  const patienceNames = { quick: gt`Quick`, balanced: gt`Balanced`, patient: gt`Patient` };
  return (
    <>
      <SettingsSection id="gemini-live" title={gt`Voice`}>
        <SettingsRow
          title={gt`Provider`}
          control={
            <Select
              value={provider}
              onValueChange={(value) => {
                if (value) select(value);
              }}
            >
              <SelectTrigger aria-label={gt`Provider`} size="sm">
                <SelectValue>{liveProviderNames[provider]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="gemini">{liveProviderNames.gemini}</SelectItem>
                <SelectItem value="openai">{liveProviderNames.openai}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          title={gt`Voice`}
          description={gt`Changes apply to your next call.`}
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
          title={gt`Language code`}
          control={
            <Input
              aria-label={gt`Language code`}
              placeholder={gt`Automatic`}
              value={prefs.language}
              onChange={(e) => change({ language: e.target.value })}
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={gt`Conversation`}>
        {provider === "gemini" && (
          <>
            <SettingsRow
              title={gt`Thinking level`}
              control={
                <Select
                  value={prefs.thinking}
                  onValueChange={(thinking) => {
                    if (thinking) change({ thinking });
                  }}
                >
                  <SelectTrigger aria-label={gt`Thinking level`} size="sm">
                    <SelectValue>{levels[prefs.thinking]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {liveThinkingLevels.map((level) => (
                      <SelectItem key={level} value={level}>
                        {levels[level]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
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
          </>
        )}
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
      </SettingsSection>
      <SettingsSection title={gt`Call history on this device`}>
        <SettingsRow
          title={gt`Estimated paid-tier cost`}
          description={
            total.unpriced ? gt`Calls without a price: ${{ count: total.unpriced }}` : undefined
          }
          control={
            <span className="text-sm font-medium tabular-nums">{formatLiveCost(total.usd)}</span>
          }
        />
        {calls.length === 0 && (
          <p className="px-4 py-3 text-sm text-muted-foreground">{gt`No calls recorded yet.`}</p>
        )}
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
      {expanded && <HistoryDetails call={expanded} onClose={() => setExpanded(null)} />}
    </>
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
