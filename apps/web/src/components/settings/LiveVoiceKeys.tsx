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
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { inEnvironmentSpeechRuntime } from "../../speech/runEnvironmentSpeech";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { environmentSession, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { SecretInput } from "./SecretInput";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const keyCheckAtom = (provider: LiveProvider) =>
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      return prepared ? inEnvironmentSpeechRuntime(checkLiveKey(prepared, provider)) : Effect.never;
    }).pipe(Atom.withLabel(`web-live-key:${provider}:${environmentId}`)),
  );
const keyChecks = { gemini: keyCheckAtom("gemini"), openai: keyCheckAtom("openai") };
const keyCheckLists = {
  gemini: environmentAtomList("web-live-keys:gemini", keyChecks.gemini),
  openai: environmentAtomList("web-live-keys:openai", keyChecks.openai),
};

export interface LiveKeyMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly state: LiveKeyState;
  readonly saved: SavedLiveKey;
  readonly canChange: boolean;
  readonly managedBy: string | undefined;
}

/** Each machine the settings picker covers, checked on open and again only when asked. */
export function useLiveKeys(provider: LiveProvider) {
  const { environments } = useSettingsScope();
  const connected = environments.filter((e) => e.connection.phase === "connected");
  const writable = useEnvironmentsWithScope(connected, AuthSettingsWriteScope);
  const checks = useAtomValue(
    keyCheckLists[provider](environmentIdsKey(connected.map((e) => e.environmentId))),
  );
  const machines = environments.map((environment): LiveKeyMachine => {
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
  const [dialog, setDialog] = useState<EnvironmentId | "all" | null>(null);
  const service = liveKeyServiceNames[provider];
  const { recipients } = liveKeyRecipients(machines);
  const replace = recipients.some((machine) => machine.saved === "saved");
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
          title={gt`${{ service }} API key`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={recipients.length === 0}
              onClick={() => setDialog("all")}
            >
              {replace ? gt`Replace key` : gt`Add key`}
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
                {liveKeyDetail(machine, messages)}
              </span>
            </span>
          );
          return machine.canChange && machine.saved !== "secret-provider" ? (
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
        <LiveKeyDialog
          provider={provider}
          machines={
            dialog === "all"
              ? machines
              : machines.filter((machine) => machine.environmentId === dialog)
          }
          single={dialog !== "all"}
          onSaved={recheck}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function LiveKeyDialog({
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
  const formId = useId();
  const inputId = useId();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save live voice key",
    // A failure's cause can hold what was typed, so it's shown here and not logged.
    reportFailure: false,
    reportDefect: false,
  });
  const [draft, setDraft] = useState("");
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const service = liveKeyServiceNames[provider];
  const { recipients, kept, skipped } = liveKeyRecipients(machines);
  const names = (list: readonly LiveKeyMachine[]) =>
    list.map((machine) => wrapBidiIsolate(machine.label)).join(", ");
  const only = single ? machines[0] : undefined;
  const replace = recipients.some((machine) => machine.saved === "saved");

  const save = async (key: string) => {
    if (busy || recipients.length === 0) return;
    setBusy(true);
    setFailed([]);
    const results = await Promise.all(
      recipients.map(async (machine) => ({
        machine,
        result: await updateSettings({
          environmentId: machine.environmentId,
          input: { patch: liveKeyPatch(provider, key) },
        }),
      })),
    );
    setBusy(false);
    onSaved();
    const unsaved = results.filter(({ result }) => result._tag === "Failure");
    if (unsaved.length === 0) onClose();
    else setFailed(unsaved.map(({ machine }) => machine.label));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {removing
              ? gt`Remove the ${{ service }} key?`
              : replace
                ? gt`Replace ${{ service }} key`
                : gt`Add ${{ service }} key`}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-2 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              if (isLiveKeyText(draft)) void save(draft);
            }}
          >
            {!removing && (
              <>
                <Label htmlFor={inputId}>{gt`API key`}</Label>
                <SecretInput
                  id={inputId}
                  autoFocus
                  placeholder={gt`Paste the key`}
                  configured={only?.saved === "saved"}
                  value={draft}
                  disabled={busy}
                  maxLength={4096}
                  onChange={(event) => setDraft(event.target.value)}
                />
                {draft.trim() && !isLiveKeyText(draft) ? (
                  <p className="text-destructive">{gt`Paste only the key.`}</p>
                ) : null}
              </>
            )}
            {recipients.length > 0 && (
              <p className="text-muted-foreground">
                {removing
                  ? gt`Removes it from ${{ machines: names(recipients) }}.`
                  : gt`Saves to ${{ machines: names(recipients) }}.`}
              </p>
            )}
            {kept.length > 0 && (
              <p className="text-muted-foreground">
                {gt`Keeps the secret provider key on ${{ machines: names(kept) }}.`}
              </p>
            )}
            {skipped.length > 0 && (
              <p className="text-muted-foreground">
                {gt`Can't change ${{ machines: names(skipped) }} now.`}
              </p>
            )}
            <p className="text-muted-foreground">
              {provider === "gemini"
                ? gt`Decision Engine uses this key too.`
                : gt`Dictation and read aloud use this key too.`}
            </p>
            {failed.length > 0 && (
              <p role="alert" className="text-destructive">
                {gt`Couldn't save on ${{ machines: failed.map(wrapBidiIsolate).join(", ") }}.`}
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          {only?.saved === "saved" && !removing && (
            <div className="sm:me-auto">
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(true)}>
                {gt`Remove key`}
              </Button>
            </div>
          )}
          <Button size="sm" variant="outline" disabled={busy} onClick={onClose}>
            {gt`Cancel`}
          </Button>
          {removing ? (
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void save("")}>
              {gt`Remove key`}
            </Button>
          ) : (
            <Button
              type="submit"
              form={formId}
              size="sm"
              disabled={busy || recipients.length === 0 || !isLiveKeyText(draft)}
            >
              {gt`Save`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
