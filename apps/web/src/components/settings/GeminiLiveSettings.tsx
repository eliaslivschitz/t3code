import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { Button } from "../ui/button";
import {
  buildGeminiLiveContext,
  getGeminiLiveVoices,
  formatLiveCost,
  liveNotebook,
  liveCallTotals,
  liveHistoryCost,
  liveThinkingLevels,
  type LivePreferences,
} from "@t3tools/client-runtime/voice-input";
import { useState, useEffect } from "react";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import type { EnvironmentId, GeminiLiveVoice } from "@t3tools/contracts";
import { environmentSession } from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useGT } from "gt-react";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";

export const webLiveNotebook = () =>
  liveNotebook({
    read: (key) => localStorage.getItem(key),
    write: (key, value) => localStorage.setItem(key, value),
    keys: () => Object.keys(localStorage),
  });

export function GeminiLiveSettings({ environment }: { environment: EnvironmentId }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<number | null>(null);
  const book = webLiveNotebook();
  const [prefs, setPrefs] = useState(book.preferences);
  const [calls] = useState(book.calls);
  const prepared = useAtomValue(environmentSession.preparedConnectionValueAtom(environment));
  const [voices, setVoices] = useState<readonly GeminiLiveVoice[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Google's current voice catalog from the paired environment while the dialog is open
  useEffect(() => {
    if (Option.isNone(prepared)) return;
    const abort = new AbortController();
    void runEnvironmentSpeech(getGeminiLiveVoices(prepared.value), { signal: abort.signal })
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
  const context = buildGeminiLiveContext(prefs, true, true).setup;
  function change(patch: Partial<LivePreferences>) {
    const next = { ...prefs, ...patch };
    book.savePreferences(next);
    setPrefs(next);
  }
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{gt`Changes apply to your next call.`}</p>
      <label className="grid gap-1">
        {gt`Voice`}
        <Input
          list="gemini-live-voices"
          value={prefs.voice}
          onChange={(e) => change({ voice: e.target.value })}
        />
      </label>
      <datalist id="gemini-live-voices">
        {catalog
          .filter((v) =>
            (v.name + " " + v.id + " " + v.language)
              .toLowerCase()
              .includes(prefs.voice.toLowerCase()),
          )
          .slice(0, 100)
          .map((v) => (
            <option key={v.id} value={v.id}>
              {v.name} {v.language}
            </option>
          ))}
      </datalist>
      <label className="grid gap-1">
        {gt`Language code`}
        <Input
          placeholder={"he-IL"}
          value={prefs.language}
          onChange={(e) => change({ language: e.target.value })}
        />
      </label>
      <label className="flex items-center justify-between">
        {gt`Proactive vision`}
        <Switch
          checked={prefs.proactiveVideo}
          onCheckedChange={(value) => change({ proactiveVideo: value })}
        />
      </label>
      <label className="flex items-center justify-between">
        {gt`Thinking level`}
        <select
          value={prefs.thinking}
          onChange={(e) =>
            change({ thinking: liveThinkingLevels.find((v) => v === e.target.value)! })
          }
        >
          {liveThinkingLevels.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center justify-between">
        {gt`Interrupt Gemini when I speak`}
        <Switch
          checked={prefs.interruptible}
          onCheckedChange={(interruptible) => change({ interruptible })}
        />
      </label>
      <label className="grid gap-1">
        {gt`Custom instructions`}
        <Input
          value={prefs.instructions}
          onChange={(e) => change({ instructions: e.target.value })}
        />
      </label>
      <h3 className="font-semibold">{gt`Call startup context`}</h3>
      <p>
        {gt`Tools in a writable thread`}{" "}
        {context.tools
          ?.flatMap((group) => group.functionDeclarations.map((tool) => tool.name))
          .join(", ")}
      </p>
      <p>{gt`MCP servers: none attached to Gemini Live.`}</p>
      <p>{gt`Earlier thread messages are not included in the call.`}</p>
      <details>
        <summary>{gt`Show setup details`}</summary>
        <pre className="whitespace-pre-wrap break-all text-xs">
          {JSON.stringify(context, null, 2)}
        </pre>
      </details>
      <h3 className="font-semibold">{gt`Call history on this device`}</h3>
      <p>
        {gt`Estimated paid-tier cost`} · {formatLiveCost(liveHistoryCost(calls))}
      </p>
      {calls.length === 0 && <p>{gt`No calls recorded yet.`}</p>}
      {calls.map((call) => {
        const totals = liveCallTotals(call);
        return (
          <div key={call.started}>
            <Button
              variant="ghost"
              className="w-full justify-between"
              onClick={() => setExpanded(call.started)}
            >
              <span>{new Date(call.started).toLocaleString()}</span>
              <span>{formatLiveCost(totals.usd)}</span>
            </Button>
            {expanded === call.started && (
              <Dialog
                open={expanded === call.started}
                onOpenChange={(open) => {
                  if (!open) setExpanded(null);
                }}
              >
                <DialogPopup>
                  <DialogHeader>
                    <DialogTitle>{new Date(call.started).toLocaleString()}</DialogTitle>
                  </DialogHeader>
                  <DialogPanel>
                    <p>
                      {call.thread} · {Math.round((call.ended - call.started) / 1000)}s
                    </p>
                    <p>
                      {gt`Tokens`} · {call.usage.length ? totals.total : "-"} ·{" "}
                      {gt`Estimated paid-tier cost`} · {formatLiveCost(totals.usd)}
                    </p>
                    <p>
                      {gt`Input tokens`} {totals.input} / {gt`Output tokens`} {totals.output} /{" "}
                      {gt`Thinking tokens`} {totals.thinking}
                    </p>
                    {call.transcript.map((line, i) => (
                      // oxlint-disable-next-line react/no-array-index-key -- completed transcripts are immutable and repeated utterances are distinct
                      <p key={line.speaker + i}>
                        <strong>{line.speaker === "user" ? gt`You` : gt`Gemini Live`}</strong>{" "}
                        {line.text}
                      </p>
                    ))}
                    <details>
                      <summary>{gt`Usage details`}</summary>
                      <pre className="text-xs whitespace-pre-wrap">
                        {JSON.stringify(call.usage, null, 2)}
                      </pre>
                    </details>
                  </DialogPanel>
                </DialogPopup>
              </Dialog>
            )}
          </div>
        );
      })}
    </div>
  );
}
