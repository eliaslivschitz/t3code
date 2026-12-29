import { apiKeyMachineText, apiKeyName, apiKeyRecipients } from "@t3tools/client-runtime/api-keys";
import { checkLiveKey, type LiveProvider } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { inEnvironmentSpeechRuntime } from "../../speech/runEnvironmentSpeech";
import { environmentSession } from "../../state/session";
import { Button } from "../ui/button";
import { ApiKeyDialog } from "./ApiKeyDialog";
import { SettingsRow, SettingsSearchTarget } from "./settingsLayout";
import { apiKeyMachinesAtom, useApiKeyMachines } from "./useApiKeyMachines";

const liveMachinesAtom = (provider: LiveProvider) =>
  apiKeyMachinesAtom(
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => {
        const prepared = Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(environmentId)),
        );
        return prepared
          ? inEnvironmentSpeechRuntime(checkLiveKey(prepared, provider))
          : Effect.never;
      }).pipe(Atom.withLabel(`web-live-key:${provider}:${environmentId}`)),
    ),
  );
const machinesAtoms = { gemini: liveMachinesAtom("gemini"), openai: liveMachinesAtom("openai") };

/** One machine's key, or the same key for every machine that can change it. */
export type EditedLiveKey = EnvironmentId | "all";

/** Each machine the settings picker covers, and whether it can start a call. */
export const useLiveKeys = (provider: LiveProvider) => useApiKeyMachines(machinesAtoms[provider]);

/** The rows that add and check keys: under the provider until one works, then under Advanced. */
export function LiveVoiceKeys({
  provider,
  machines,
  recheck,
  onEdit,
}: ReturnType<typeof useLiveKeys> & {
  provider: LiveProvider;
  onEdit: (edited: EditedLiveKey) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const target = { service: provider };
  const { writable, holding } = apiKeyRecipients(machines, target);
  return (
    <SettingsSearchTarget
      id="gemini-live-keys"
      role="group"
      aria-label={gt`Keys`}
      className="*:not-first:border-t *:not-first:border-border/50"
    >
      <SettingsRow
        title={gt`${{ service: apiKeyName(target) }} API key`}
        description={gt`Every machine that hosts your threads needs its own key.`}
        control={
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={recheck}>
              {gt`Check again`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={writable.length === 0}
              onClick={() => onEdit("all")}
            >
              {holding.length > 0 ? gt`Replace key` : gt`Add key`}
            </Button>
          </div>
        }
      />
      {machines.map((machine) => {
        const text = (
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">
              <bdi>{machine.label}</bdi>
            </span>
            <span className="block text-muted-foreground">
              {apiKeyMachineText(machine, target, messages)}
            </span>
          </span>
        );
        return writable.includes(machine) ? (
          <button
            type="button"
            key={machine.environmentId}
            className="flex w-full items-center gap-3 px-3 py-3 text-start text-sm hover:bg-muted/50 focus-visible:outline-ring sm:px-4"
            onClick={() => onEdit(machine.environmentId)}
          >
            {text}
            <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground rtl:rotate-180" />
          </button>
        ) : (
          <div key={machine.environmentId} className="flex px-3 py-3 text-sm sm:px-4">
            {text}
          </div>
        );
      })}
    </SettingsSearchTarget>
  );
}

/** Belongs to the page, because saving a key moves the rows that opened it to another section. */
export function LiveKeyDialog({
  provider,
  machines,
  recheck,
  edited,
  onClose,
}: ReturnType<typeof useLiveKeys> & {
  provider: LiveProvider;
  edited: EditedLiveKey;
  onClose: () => void;
}) {
  return (
    <ApiKeyDialog
      target={{ service: provider }}
      machines={
        edited === "all" ? machines : machines.filter((machine) => machine.environmentId === edited)
      }
      onSaved={recheck}
      onClose={onClose}
    />
  );
}
