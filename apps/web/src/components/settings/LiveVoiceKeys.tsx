import { apiKeyMachineText, apiKeyName, apiKeyRecipients } from "@t3tools/client-runtime/api-keys";
import { checkLiveKey, type LiveProvider } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { inEnvironmentSpeechRuntime } from "../../speech/runEnvironmentSpeech";
import { environmentSession } from "../../state/session";
import { Button } from "../ui/button";
import { ApiKeyDialog } from "./ApiKeyDialog";
import { SettingsRow, SettingsSection } from "./settingsLayout";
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

/** Each machine the settings picker covers, and whether it can start a call. */
export const useLiveKeys = (provider: LiveProvider) => useApiKeyMachines(machinesAtoms[provider]);

export function LiveVoiceKeys({
  provider,
  machines,
  recheck,
}: ReturnType<typeof useLiveKeys> & { provider: LiveProvider }) {
  const gt = useGT();
  const messages = useMessages();
  const [dialog, setDialog] = useState<EnvironmentId | "all" | null>(null);
  const target = { service: provider };
  const { writable, holding } = apiKeyRecipients(machines, target);
  return (
    <>
      <SettingsSection
        id="gemini-live-keys"
        title={gt`Keys`}
        headerAction={
          <Button size="xs" variant="ghost" onClick={recheck}>
            {gt`Check again`}
          </Button>
        }
      >
        <SettingsRow
          title={gt`${{ service: apiKeyName(target) }} API key`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={writable.length === 0}
              onClick={() => setDialog("all")}
            >
              {holding.length > 0 ? gt`Replace key` : gt`Add key`}
            </Button>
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
              onClick={() => setDialog(machine.environmentId)}
            >
              {text}
              <ChevronRightIcon
                aria-hidden
                className="size-4 text-muted-foreground rtl:rotate-180"
              />
            </button>
          ) : (
            <div key={machine.environmentId} className="flex px-3 py-3 text-sm sm:px-4">
              {text}
            </div>
          );
        })}
      </SettingsSection>
      {dialog !== null && (
        <ApiKeyDialog
          target={target}
          machines={
            dialog === "all"
              ? machines
              : machines.filter((machine) => machine.environmentId === dialog)
          }
          onSaved={recheck}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
