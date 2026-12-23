import { useAtomValue } from "@effect/atom-react";
import {
  checkLiveKey,
  isLiveKeyText,
  liveKeyDetail,
  liveKeyPatch,
  liveKeyRecipients,
  liveKeyServiceNames,
  liveKeySettingPath,
  savedLiveKey,
  wrapBidiIsolate,
  type LiveKeyState,
  type LiveProvider,
  type SavedLiveKey,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironments } from "../../state/environments";
import { environmentSession, useEnvironmentsWithScope } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { settingsTargetsForProject } from "./settings-environment-filter.logic";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

const keyCheckAtom = (provider: LiveProvider) =>
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      return prepared
        ? Effect.promise((signal) => runSpeech(checkLiveKey(prepared, provider), signal))
        : Effect.never;
    }).pipe(Atom.withLabel(`mobile-live-key:${provider}:${environmentId}`)),
  );
const keyChecks = { gemini: keyCheckAtom("gemini"), openai: keyCheckAtom("openai") };
const keyCheckList = (provider: LiveProvider) =>
  Atom.family((key: string) =>
    Atom.make((get) =>
      key === ""
        ? []
        : (key.split("\n") as EnvironmentId[]).map((id) => get(keyChecks[provider](id))),
    ),
  );
const keyCheckLists = { gemini: keyCheckList("gemini"), openai: keyCheckList("openai") };

export interface LiveKeyMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly state: LiveKeyState;
  readonly saved: SavedLiveKey;
  readonly canChange: boolean;
  readonly managedBy: string | undefined;
}

/** Each machine the settings filter covers, checked on open and again only when asked. */
export function useLiveKeys(provider: LiveProvider) {
  const { environments } = useEnvironments();
  const { selectedIds, selectedProjectKey, projectGroups } = useSettingsEnvironmentFilter();
  const covered = settingsTargetsForProject(
    environments.filter((e) => selectedIds === null || selectedIds.has(e.environmentId)),
    selectedProjectKey === null
      ? null
      : projectGroups.find((group) => group.key === selectedProjectKey),
  );
  const connected = covered.filter((e) => e.connection.phase === "connected");
  const writable = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const checks = useAtomValue(
    keyCheckLists[provider](connected.map((e) => e.environmentId).join("\n")),
  );
  const machines = covered.map((environment): LiveKeyMachine => {
    const index = connected.indexOf(environment);
    const check = index < 0 ? undefined : checks[index];
    const policy = environment.serverConfig?.managedPolicy;
    const managedBy = isManagedSettingPath(policy, liveKeySettingPath(provider))
      ? policy?.organization
      : undefined;
    return {
      environmentId: environment.environmentId,
      label: environment.label,
      state:
        check === undefined
          ? "offline"
          : check.waiting || AsyncResult.isInitial(check)
            ? "checking"
            : AsyncResult.isSuccess(check)
              ? check.value
              : "not-answering",
      saved: savedLiveKey(environment.serverConfig?.settings, provider),
      canChange:
        index >= 0 &&
        environment.serverConfig !== null &&
        writable.has(environment.environmentId) &&
        managedBy === undefined,
      managedBy,
    };
  });
  const recheck = () => {
    for (const environment of connected)
      appAtomRegistry.refresh(keyChecks[provider](environment.environmentId));
  };
  return { machines, recheck };
}

export function LiveVoiceKeys({
  provider,
  machines,
  recheck,
}: ReturnType<typeof useLiveKeys> & { provider: LiveProvider }) {
  const gt = useGT();
  const messages = useMessages();
  const [sheet, setSheet] = useState<EnvironmentId | "all" | null>(null);
  const { recipients } = liveKeyRecipients(machines);
  const replace = recipients.some((machine) => machine.saved === "saved");
  return (
    <>
      <SettingsSection title={gt`Keys`}>
        {machines.map((machine) => {
          const description = liveKeyDetail(machine, messages);
          return machine.canChange && machine.saved !== "secret-provider" ? (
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
          label={replace ? gt`Replace key` : gt`Add key`}
          disabled={recipients.length === 0}
          onPress={() => setSheet("all")}
        />
        <ListActionRow icon="arrow.clockwise" label={gt`Check again`} onPress={recheck} />
      </SettingsSection>
      {sheet !== null && (
        <LiveKeySheet
          provider={provider}
          machines={
            sheet === "all"
              ? machines
              : machines.filter((machine) => machine.environmentId === sheet)
          }
          single={sheet !== "all"}
          onSaved={recheck}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  );
}

function LiveKeySheet({
  provider,
  machines,
  single,
  onSaved,
  onClose,
}: {
  provider: LiveProvider;
  machines: readonly LiveKeyMachine[];
  /** One machine's row, which can also remove its key. */
  single: boolean;
  onSaved: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const writeSettings = useSettingsWriter();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const service = liveKeyServiceNames[provider];
  const { recipients, kept, skipped } = liveKeyRecipients(machines);
  const names = (list: readonly LiveKeyMachine[]) =>
    list.map((machine) => wrapBidiIsolate(machine.label)).join(", ");
  const only = single ? machines[0] : undefined;
  const replace = recipients.some((machine) => machine.saved === "saved");
  const alsoUsedBy =
    provider === "gemini"
      ? gt`Decision Engine uses this key too.`
      : gt`Dictation and read aloud use this key too.`;

  // The writer reports the machines that failed by name.
  const save = async (key: string) => {
    if (busy || recipients.length === 0) return;
    setBusy(true);
    const ids = new Set(recipients.map((machine) => machine.environmentId));
    const targets = resolveMobileSettingsTargets(
      availableTargets.filter((target) => ids.has(target.environmentId)),
      null,
    );
    await writeSettings(
      targets,
      targets.map((target) => ({
        environmentId: target.environment.environmentId,
        patch: liveKeyPatch(provider, key),
      })),
    );
    onSaved();
    onClose();
  };

  return (
    <Sheet
      title={replace ? gt`Replace ${{ service }} key` : gt`Add ${{ service }} key`}
      dismissDisabled={busy}
      confirm={{
        label: gt`Save`,
        disabled: recipients.length === 0 || !isLiveKeyText(draft),
        loading: busy,
        onPress: () => void save(draft),
      }}
      onClose={onClose}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-4 pb-10"
        keyboardShouldPersistTaps="handled"
      >
        <SettingsSection
          {...(draft.trim() && !isLiveKeyText(draft) ? { problem: gt`Paste only the key.` } : {})}
          footer={[
            ...(recipients.length > 0 ? [gt`Saves to ${{ machines: names(recipients) }}.`] : []),
            ...(kept.length > 0
              ? [gt`Keeps the secret provider key on ${{ machines: names(kept) }}.`]
              : []),
            ...(skipped.length > 0 ? [gt`Can't change ${{ machines: names(skipped) }} now.`] : []),
            alsoUsedBy,
          ].join("\n")}
        >
          <ListInputRow
            accessibilityLabel={gt`API key`}
            placeholder={
              only?.saved === "saved" ? gt`Saved. Type to replace it.` : gt`Paste the key`
            }
            secret
            keyboard="verbatim"
            disabled={busy}
            value={draft}
            onChangeText={setDraft}
          />
        </SettingsSection>
        {only?.saved === "saved" && (
          <SettingsSection>
            <ListActionRow
              label={gt`Remove key`}
              tone="danger"
              disabled={busy || recipients.length === 0}
              onPress={() =>
                Dialog.confirm({
                  title: gt`Remove the ${{ service }} key?`,
                  message: `${gt`Removes it from ${{ machines: names(recipients) }}.`} ${alsoUsedBy}`,
                  confirmText: gt`Remove key`,
                  destructive: true,
                  onConfirm: () => void save(""),
                })
              }
            />
          </SettingsSection>
        )}
      </ScrollView>
    </Sheet>
  );
}
