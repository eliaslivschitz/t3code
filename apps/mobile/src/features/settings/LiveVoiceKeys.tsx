import { apiKeyMachineText, apiKeyRecipients } from "@t3tools/client-runtime/api-keys";
import { checkLiveKey, type LiveProvider } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { ApiKeySheet } from "./ApiKeySheet";
import { SettingsSection } from "./components/SettingsSection";
import { apiKeyMachinesAtom, useApiKeyMachines } from "./useApiKeyMachines";

const liveMachinesAtom = (provider: LiveProvider) =>
  apiKeyMachinesAtom(
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => {
        const prepared = Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(environmentId)),
        );
        return prepared
          ? Effect.promise((signal) => runSpeech(checkLiveKey(prepared, provider), signal))
          : Effect.never;
      }).pipe(Atom.withLabel(`mobile-live-key:${provider}:${environmentId}`)),
    ),
  );
const machinesAtoms = { gemini: liveMachinesAtom("gemini"), openai: liveMachinesAtom("openai") };

/** Each machine the settings filter covers, and whether it can start a call. */
export const useLiveKeys = (provider: LiveProvider) => useApiKeyMachines(machinesAtoms[provider]);

export function LiveVoiceKeys({
  provider,
  machines,
  recheck,
}: ReturnType<typeof useLiveKeys> & { provider: LiveProvider }) {
  const gt = useGT();
  const messages = useMessages();
  const [sheet, setSheet] = useState<EnvironmentId | "all" | null>(null);
  const target = { service: provider };
  const { writable, holding } = apiKeyRecipients(machines, target);
  return (
    <>
      <SettingsSection title={gt`Keys`}>
        {machines.map((machine) => {
          const description = apiKeyMachineText(machine, target, messages);
          return writable.includes(machine) ? (
            <ListRow
              key={machine.environmentId}
              label={machine.label}
              description={description}
              onPress={() => setSheet(machine.environmentId)}
            />
          ) : (
            <ListRowLayout
              key={machine.environmentId}
              label={machine.label}
              description={description}
            />
          );
        })}
        <ListActionRow
          icon="plus"
          label={holding.length > 0 ? gt`Replace key` : gt`Add key`}
          disabled={writable.length === 0}
          onPress={() => setSheet("all")}
        />
        <ListActionRow icon="arrow.clockwise" label={gt`Check again`} onPress={recheck} />
      </SettingsSection>
      {sheet !== null && (
        <ApiKeySheet
          target={target}
          machines={
            sheet === "all"
              ? machines
              : machines.filter((machine) => machine.environmentId === sheet)
          }
          onSaved={recheck}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  );
}
