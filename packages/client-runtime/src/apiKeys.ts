import {
  ApiKeyService,
  type ApiKeyState,
  type ApiKeyTarget,
  OtherApiKeyName,
  savedApiKey,
} from "@t3tools/contracts/apiKeys";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  type AuthSessionState,
  AuthSettingsWriteScope,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import { CloudSpeechApiKey } from "@t3tools/contracts/speech";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type {
  EnvironmentConnectionPhase,
  EnvironmentPresentation,
} from "./connection/presentation.ts";
import { wrapBidiIsolate } from "./voice-input/draftCorrectionDiff.ts";

export const API_KEY_SERVICES = ApiKeyService.literals;

const API_KEY_SERVICE_NAMES: Readonly<Record<ApiKeyService, string>> = {
  gemini: "Gemini",
  openai: "OpenAI",
  xai: "xAI",
  openrouter: "OpenRouter",
  elevenlabs: "ElevenLabs",
  jev: "Jev",
};

/** What stops working without the service's key. */
export function apiKeyServiceUses(service: ApiKeyService, resolve: M = mSource): string {
  switch (service) {
    case "gemini":
      return resolve(msg("Decision Engine and Gemini Live calls"));
    case "openai":
      return resolve(msg("Dictation and ChatGPT Live calls"));
    case "jev":
      return resolve(msg("Decision Engine"));
    default:
      return resolve(msg("Dictation and read aloud"));
  }
}

export const apiKeyName = (target: ApiKeyTarget) =>
  "service" in target ? API_KEY_SERVICE_NAMES[target.service] : target.name;

/** What a check found. A voice call can work and still miss a key for part of what it does. */
export type ApiKeyCheck = ApiKeyState | "ready-no-search";
/** By service. A service that wasn't asked about is left out. */
export type ApiKeyChecks = Readonly<Record<string, ApiKeyCheck>>;

/** One environment the settings picker covers. */
export interface ApiKeyMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** Null until it is connected. A server that predates this page leaves `apiKeys` out. */
  readonly config: Pick<ServerConfig, "settings" | "managedPolicy" | "apiKeys"> | null;
  /** Why `config` is null. */
  readonly unavailable: "connecting" | "reconnecting" | "offline" | null;
  readonly canChange: boolean;
  /** Null when it couldn't be asked. */
  readonly check: ApiKeyChecks | "checking" | "no-access" | null;
}

function unavailableReason(phase: EnvironmentConnectionPhase) {
  switch (phase) {
    // Connected, but its settings have not arrived yet.
    case "connected":
    case "connecting":
      return "connecting";
    case "reconnecting":
      return "reconnecting";
    default:
      return "offline";
  }
}

/** The machines a page covers, by environment id. Refreshing it checks their keys again. */
export function createApiKeyMachinesAtom(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  /** Asks one machine about its keys, which its server allows with `orchestration:operate`. */
  readonly check: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<ApiKeyChecks, unknown>>;
}) {
  const machinesAtom = Atom.family((idsKey: string) => {
    const environmentIds = idsKey === "" ? [] : (idsKey.split("\n") as Array<EnvironmentId>);
    return Atom.readable(
      (get) => {
        const presentations = get(input.presentationsAtom);
        return environmentIds.flatMap((environmentId): ReadonlyArray<ApiKeyMachine> => {
          const environment = presentations.get(environmentId);
          if (environment === undefined) return [];
          const { connection, entry, serverConfig } = environment;
          const { label } = entry.target;
          if (connection.phase !== "connected" || serverConfig === null) {
            const unavailable = unavailableReason(connection.phase);
            return [
              { environmentId, label, config: null, unavailable, canChange: false, check: null },
            ];
          }
          const session = get(input.sessionStateAtom(environmentId));
          const grants = (scope: AuthEnvironmentScope) =>
            AsyncResult.isSuccess(session) && sessionGrantsScope(session.value, scope);
          const check = (): ApiKeyMachine["check"] => {
            if (AsyncResult.isInitial(session)) return "checking";
            if (!grants(AuthOrchestrationOperateScope)) return "no-access";
            const answer = get(input.check(environmentId));
            if (AsyncResult.isFailure(answer)) return null;
            return answer.waiting || AsyncResult.isInitial(answer) ? "checking" : answer.value;
          };
          return [
            {
              environmentId,
              label,
              config: serverConfig,
              unavailable: null,
              canChange: grants(AuthSettingsWriteScope),
              check: check(),
            },
          ];
        });
      },
      (refresh) => {
        for (const environmentId of environmentIds) refresh(input.check(environmentId));
      },
    ).pipe(Atom.withLabel(`api-key-machines:${idsKey}`));
  });
  return (environmentIds: ReadonlyArray<EnvironmentId>) => machinesAtom(environmentIds.join("\n"));
}

const savedOn = ({ config }: ApiKeyMachine, target: ApiKeyTarget) =>
  config === null ? "" : savedApiKey(config.settings, target);

type ApiKeyStatus =
  | ApiKeyCheck
  | "saved"
  | "checking"
  | "no-access"
  | "unchecked"
  | "outdated"
  | NonNullable<ApiKeyMachine["unavailable"]>;

export function apiKeyStatus(machine: ApiKeyMachine, target: ApiKeyTarget): ApiKeyStatus {
  const { config, unavailable, check } = machine;
  if (config === null) return unavailable ?? "offline";
  const saved = savedOn(machine, target) !== "";
  if ("name" in target) {
    return config.apiKeys !== true ? "outdated" : saved ? "saved" : "missing-key";
  }
  const answer = typeof check === "object" ? check?.[target.service] : undefined;
  // The answer goes first: a call also works with a key from the server's environment.
  if (answer !== undefined) return answer;
  if (!saved) return "missing-key";
  return check === "checking" || check === "no-access" ? check : "unchecked";
}

function apiKeyStatusText(status: ApiKeyStatus, resolve: M): string {
  switch (status) {
    case "ready":
      return resolve(msg("Ready"));
    case "ready-no-search":
      return resolve(msg("Ready. Add a Gemini key to look up earlier messages."));
    case "saved":
      return resolve(msg("Saved"));
    case "missing-key":
      return resolve(msg("No key"));
    case "rejected-key":
      return resolve(msg("Key rejected"));
    case "unreadable-key":
      return resolve(msg("Key can't be read"));
    case "rate-limit":
      return resolve(msg("Limited by the provider"));
    case "not-answering":
      return resolve(msg("Not answering"));
    case "no-access":
      return resolve(msg("No access"));
    case "unchecked":
      return resolve(msg("Couldn't check"));
    case "checking":
      return resolve(msg("Checking…"));
    case "connecting":
      return resolve(msg("Connecting…"));
    case "reconnecting":
      return resolve(msg("Reconnecting…"));
    case "offline":
      return resolve(msg("Offline"));
    case "outdated":
      return resolve(msg("Update T3 Code"));
  }
}

/** The setting that holds a key, as the dot path an administrator's policy locks. */
function apiKeySettingPath(target: ApiKeyTarget): string {
  if ("name" in target) return `otherApiKeys.${target.name}`;
  switch (target.service) {
    case "gemini":
      return "decisionEngine.geminiKey";
    case "jev":
      return "decisionEngine.jevKey";
    default:
      return `cloudSpeechCredentials.${target.service}`;
  }
}

/** The organization that locks this key on `machine`. */
const apiKeyManagedBy = ({ config }: ApiKeyMachine, target: ApiKeyTarget) =>
  isManagedSettingPath(config?.managedPolicy, apiKeySettingPath(target))
    ? config?.managedPolicy?.organization
    : undefined;

/** Whether a machine's key works, where it comes from when not from here, and who decides about it. */
export function apiKeyMachineText(
  machine: ApiKeyMachine,
  target: ApiKeyTarget,
  resolve: M = mSource,
): string {
  const status = apiKeyStatus(machine, target);
  const saved = savedOn(machine, target);
  const managedBy = apiKeyManagedBy(machine, target);
  return [
    apiKeyStatusText(status, resolve),
    ...(isSecretReference(saved) ? [resolve(msg("Key from a secret provider"))] : []),
    // Without this, a key that was just removed here seems to be saved still.
    ...(saved === "" && (status === "ready" || status === "ready-no-search")
      ? [resolve(msg("Key from the server's environment"))]
      : []),
    ...(managedBy === undefined ? [] : [resolve(msg`Managed by ${{ organization: managedBy }}.`)]),
  ].join(" · ");
}

/**
 * What a page that needs the key shows first: `setup` offers to add one, and `ready` says that at
 * least one machine works. A key nobody has answered about yet is `checking`.
 */
export function apiKeyReadiness(
  machines: ReadonlyArray<ApiKeyMachine>,
  target: ApiKeyTarget,
): "ready" | "checking" | "setup" {
  const statuses = machines.map((machine) => apiKeyStatus(machine, target));
  if (statuses.some((status) => status === "ready" || status === "ready-no-search")) return "ready";
  return statuses.some((status) => status === "checking" || status === "connecting")
    ? "checking"
    : "setup";
}

/** One text when every machine agrees, otherwise a line for each machine. */
export function apiKeySummary(
  machines: ReadonlyArray<ApiKeyMachine>,
  target: ApiKeyTarget,
  resolve: M = mSource,
): string {
  const lines = machines.map((machine) => ({
    machine: wrapBidiIsolate(machine.label),
    text: apiKeyMachineText(machine, target, resolve),
  }));
  return lines.every(({ text }) => text === lines[0]?.text)
    ? (lines[0]?.text ?? "")
    : lines.map(({ machine, text }) => `${machine}: ${text}`).join("\n");
}

/** Whether a saved key needs the user: the service refused it, or it can't be read. */
export const apiKeyNeedsAttention = (
  machines: ReadonlyArray<ApiKeyMachine>,
  target: ApiKeyTarget,
) =>
  machines.some((machine) =>
    ["rejected-key", "unreadable-key"].includes(apiKeyStatus(machine, target)),
  );

/** The names keys are saved under across `machines`; one name on two machines is one key. */
export const otherApiKeyNames = (machines: ReadonlyArray<ApiKeyMachine>): ReadonlyArray<string> =>
  [
    ...new Set(
      machines.flatMap(({ config }) =>
        // Removing a secret provider empties the keys it held but leaves their names.
        Object.entries(config?.settings.otherApiKeys ?? {}).flatMap(([name, key]) =>
          key === "" ? [] : [name],
        ),
      ),
    ),
  ].sort((left, right) => left.localeCompare(right));

/** Which machines one change writes to, which keep the key a secret provider holds, and which can't be changed now. */
export function apiKeyRecipients(machines: ReadonlyArray<ApiKeyMachine>, target: ApiKeyTarget) {
  const changeable = machines.filter(
    (machine) =>
      machine.canChange &&
      apiKeyManagedBy(machine, target) === undefined &&
      ("service" in target || machine.config?.apiKeys === true),
  );
  const kept = changeable.filter((machine) => isSecretReference(savedOn(machine, target)));
  const writable = changeable.filter((machine) => !kept.includes(machine));
  return {
    writable,
    /** The writable machines that have this key, which removing it changes. */
    holding: writable.filter((machine) => savedOn(machine, target) !== ""),
    kept,
    locked: machines.filter((machine) => !changeable.includes(machine)),
  };
}

const machineNames = (machines: ReadonlyArray<ApiKeyMachine>) =>
  machines.map(({ label }) => wrapBidiIsolate(label)).join(", ");

/** Saves `key` for `target`, or removes it with null. */
export function apiKeyPatch(target: ApiKeyTarget, key: string | null): ServerSettingsPatch {
  if ("name" in target) return { otherApiKeys: { [target.name]: key?.trim() ?? null } };
  const value = key?.trim() ?? "";
  switch (target.service) {
    case "gemini":
      return { decisionEngine: { geminiKey: value } };
    case "jev":
      return { decisionEngine: { jevKey: value } };
    default:
      return { cloudSpeechCredentials: { [target.service]: value } };
  }
}

const isApiKey = Schema.is(CloudSpeechApiKey);
const isOtherApiKeyName = Schema.is(OtherApiKeyName);

/** What the user typed into the form that adds, replaces or removes a key. */
export interface ApiKeyDraft {
  /** Null for a new key, which `name` names. */
  readonly target: ApiKeyTarget | null;
  readonly name: string;
  readonly key: string;
}

/** What that form says about `draft`, and which machines saving or removing the key changes. */
export function apiKeyForm(
  machines: ReadonlyArray<ApiKeyMachine>,
  draft: ApiKeyDraft,
  resolve: M = mSource,
) {
  const typedName = draft.name.trim();
  const sameName = (name: string) => name.toLowerCase() === typedName.toLowerCase();
  const ownRow =
    draft.target === null
      ? API_KEY_SERVICES.find((service) => sameName(API_KEY_SERVICE_NAMES[service]))
      : undefined;
  const target: ApiKeyTarget | null =
    draft.target ??
    (ownRow === undefined && isOtherApiKeyName(typedName)
      ? { name: otherApiKeyNames(machines).find(sameName) ?? typedName }
      : null);
  const name = target === null ? "" : apiKeyName(target);
  const key = draft.key.trim();
  const { writable, holding, kept, locked } = apiKeyRecipients(machines, target ?? { name });
  const everyChange = [
    ...(kept.length > 0
      ? [resolve(msg`Keeps the secret provider key on ${{ machines: machineNames(kept) }}.`)]
      : []),
    ...(locked.length > 0
      ? [resolve(msg`Can't change ${{ machines: machineNames(locked) }} now.`)]
      : []),
    ...(target !== null && "service" in target
      ? [resolve(msg`Used by: ${{ features: apiKeyServiceUses(target.service, resolve) }}`)]
      : []),
  ];
  return {
    target,
    title:
      draft.target === null
        ? resolve(msg("Add key"))
        : holding.length > 0
          ? resolve(msg`Replace ${{ name }} key`)
          : resolve(msg`Add ${{ name }} key`),
    removeTitle: resolve(msg`Remove the ${{ name }} key?`),
    problem:
      ownRow !== undefined
        ? resolve(
            msg`${{ service: API_KEY_SERVICE_NAMES[ownRow] }} has its own row. Add its key there, or choose another name.`,
          )
        : target === null && (typedName !== "" || key !== "")
          ? resolve(msg("Start the name with a letter or number, up to 40 characters."))
          : key !== "" && !isApiKey(key)
            ? resolve(msg("Paste only the key."))
            : null,
    canSave: target !== null && writable.length > 0 && isApiKey(key),
    save: {
      machines: writable,
      notes: [
        ...(draft.target === null && holding.length > 0
          ? [resolve(msg`Replaces the key saved as ${{ name }}.`)]
          : []),
        ...(writable.length > 0
          ? [resolve(msg`Saves to ${{ machines: machineNames(writable) }}.`)]
          : []),
        ...everyChange,
      ],
    },
    remove: {
      machines: holding,
      notes: [
        ...(holding.length > 0
          ? [resolve(msg`Removes it from ${{ machines: machineNames(holding) }}.`)]
          : []),
        ...everyChange,
      ],
    },
  };
}

/** Saves `key`, or removes it with null. Returns what to tell the user when a machine refuses. */
export async function writeApiKey(
  machines: ReadonlyArray<ApiKeyMachine>,
  target: ApiKeyTarget,
  key: string | null,
  update: (value: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  }) => Promise<{ readonly _tag: "Success" | "Failure" }>,
  resolve: M = mSource,
): Promise<string | null> {
  const input = { patch: apiKeyPatch(target, key) };
  const results = await Promise.all(
    machines.map(({ environmentId }) => update({ environmentId, input })),
  );
  const refused = machines.filter((_, index) => results[index]?._tag === "Failure");
  return refused.length === 0
    ? null
    : resolve(msg`Couldn't save on ${{ machines: machineNames(refused) }}.`);
}
