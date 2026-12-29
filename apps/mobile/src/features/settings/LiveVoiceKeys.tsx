import { apiKeyMachineText, apiKeyRecipients } from "@t3tools/client-runtime/api-keys";
import { checkLiveKey, type LiveProvider } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { ApiKeySheet } from "./ApiKeySheet";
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

/** One machine's key, or the same key for every machine that can change it. */
export type EditedLiveKey = EnvironmentId | "all";

/** Each machine the settings filter covers, and whether it can start a call. */
export const useLiveKeys = (provider: LiveProvider) => useApiKeyMachines(machinesAtoms[provider]);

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
    <>
      {machines.map((machine) => {
        const description = apiKeyMachineText(machine, target, messages);
        return writable.includes(machine) ? (
          <ListRow
            key={machine.environmentId}
            label={machine.label}
            description={description}
            onPress={() => onEdit(machine.environmentId)}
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
        onPress={() => onEdit("all")}
      />
      <ListActionRow icon="arrow.clockwise" label={gt`Check again`} onPress={recheck} />
    </>
  );
}

/** Belongs to the page, because saving a key moves the rows that opened it to another section. */
export function LiveKeySheet({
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
    <ApiKeySheet
      target={{ service: provider }}
      machines={
        edited === "all" ? machines : machines.filter((machine) => machine.environmentId === edited)
      }
      onSaved={recheck}
      onClose={onClose}
    />
  );
}
