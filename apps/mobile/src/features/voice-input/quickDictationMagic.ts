import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { isMagicComposerOn } from "@t3tools/shared/magicComposerFlow";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import {
  magicComposerFinalSendContextKey,
  magicComposerSettingsFor,
} from "@t3tools/client-runtime/state/magic-composer";
import type {
  MagicComposerCandidateInput,
  MagicComposerDeliverInput,
  MagicComposerPrepareNewInput,
} from "@t3tools/contracts/magicComposer";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MAGIC_COMPOSER_SETTINGS } from "@t3tools/contracts/magicComposer";
import type { QuickDictationDelivery } from "@t3tools/client-runtime/voice-input";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  createMagicComposerSession,
  magicComposerEnvironment,
  type MagicComposerDeliveryOutcome,
  type MagicComposerSessionIdentity,
  type MagicComposerSessionInput,
  type MagicComposerSessionSnapshot,
} from "../../state/magicComposer";
import { environmentServerConfigsAtom } from "../../state/server";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import type { useNewTaskFlow } from "../threads/new-task-flow-provider";

type NewTaskFlow = ReturnType<typeof useNewTaskFlow>;

export type QuickDictationMagicState = {
  readonly delivery: QuickDictationDelivery;
  readonly snapshot: MagicComposerSessionSnapshot;
  readonly identity: MagicComposerSessionIdentity;
};

type Entry = {
  readonly delivery: QuickDictationDelivery;
  readonly session: ReturnType<typeof createMagicComposerSession>;
  readonly sessionInput: MagicComposerSessionInput;
  readonly unsubscribe: () => void;
  readonly identity: MagicComposerSessionIdentity;
  readonly onFinish: (
    override?: Partial<
      Pick<QuickDictationDelivery, "environmentId" | "projectId" | "threadId" | "projectTitle">
    >,
  ) => void;
  readonly onBypassSend: () => void;
  revision: number;
  bypassed: boolean;
  resolvedViaSendHere: boolean;
  activeState: boolean;
};

let current: Entry | null = null;
const bypassedOwners = new Set<string>();
const listeners = new Set<() => void>();
let snapshotCache: QuickDictationMagicState | null = null;

const notify = () => {
  snapshotCache =
    current && current.activeState
      ? {
          delivery: current.delivery,
          snapshot: current.session.getSnapshot(),
          identity: current.identity,
        }
      : null;
  for (const listener of listeners) listener();
};

export function subscribeQuickDictationMagic(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getQuickDictationMagicState(): QuickDictationMagicState | null {
  return snapshotCache;
}

export function clearQuickDictationMagic(ownerKey?: string) {
  if (ownerKey !== undefined && current?.delivery.ownerKey !== ownerKey) return;
  if (ownerKey !== undefined) bypassedOwners.delete(ownerKey);
  if (!current) return;
  const old = current;
  current = null;
  old.unsubscribe();
  old.session.dispose();
  notify();
}

function finishFromDeliveryOutcome(entry: Entry, outcome: MagicComposerDeliveryOutcome) {
  const snap = entry.session.getSnapshot();
  const hasRemainder =
    snap.remainingText.length > 0 ||
    (snap.delivery?.unsentText.length ?? 0) > 0 ||
    (snap.delivery?.unresolvedText.length ?? 0) > 0;
  if (hasRemainder || outcome.receipts.some((r) => r.status !== "accepted")) {
    notify();
    return;
  }
  const accepted = outcome.receipts.find((r) => r.status === "accepted" && r.delivery?.threadId);
  const override = accepted?.delivery?.threadId
    ? {
        threadId: accepted.delivery.threadId,
        ...(accepted.delivery.environmentId
          ? { environmentId: accepted.delivery.environmentId }
          : {}),
      }
    : undefined;
  const onFinish = entry.onFinish;
  clearQuickDictationMagic(entry.delivery.ownerKey);
  onFinish(override);
}

function isQuickDictationMagicEnabled(delivery: QuickDictationDelivery): boolean {
  if (delivery.kind !== "new-thread") return false;
  if (bypassedOwners.has(delivery.ownerKey)) return false;
  const draft = getComposerDraftSnapshot(delivery.ownerKey);
  if (draft.attachments.length > 0 || draft.text.trim().length === 0) return false;
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(delivery.environmentId);
  if (!config) return false;
  const effective = magicComposerSettingsFor(config, { projectId: delivery.projectId });
  const mc = effective?.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;
  if (!isMagicComposerOn(mc, "new")) return false;
  return appAtomRegistry.get(
    magicComposerEnvironment.assess.permissionAtom(delivery.environmentId),
  );
}

/**
 * Assesses a quick-dictation new-thread send through Magic Composer.
 * Returns "proceed" to send normally, or "hold" to show MagicRouteCard inside QuickDictationPill.
 */
export async function beforeDeliverQuickDictation(input: {
  readonly delivery: QuickDictationDelivery;
  readonly flow: NewTaskFlow;
  readonly onFinish: Entry["onFinish"];
  readonly onBypassSend: () => void;
}): Promise<"proceed" | "hold"> {
  const { delivery, flow } = input;
  if (!isQuickDictationMagicEnabled(delivery)) {
    bypassedOwners.delete(delivery.ownerKey);
    return "proceed";
  }
  const draft = getComposerDraftSnapshot(delivery.ownerKey);
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(delivery.environmentId);
  const effective = magicComposerSettingsFor(config, { projectId: delivery.projectId });
  const mc = effective?.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;
  const text = draft.text.trim();
  const canAssess = appAtomRegistry.get(
    magicComposerEnvironment.assess.permissionAtom(delivery.environmentId),
  );

  if (!canAssess || !flow.selectedModel) return "proceed";

  clearQuickDictationMagic(delivery.ownerKey);
  let createdEntry: Entry | null = null;
  const session = createMagicComposerSession({
    sendHere: () => {
      if (createdEntry) {
        if (createdEntry.activeState) {
          createdEntry.bypassed = true;
          bypassedOwners.add(delivery.ownerKey);
          const bypass = createdEntry.onBypassSend;
          clearQuickDictationMagic(delivery.ownerKey);
          bypass();
        } else {
          createdEntry.resolvedViaSendHere = true;
        }
      }
      return "accepted" as const;
    },
    transport: {
      candidate: async (
        environmentId: EnvironmentId,
        candidateInput: MagicComposerCandidateInput,
      ) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          magicComposerEnvironment.candidate,
          { environmentId, input: candidateInput },
          { reportFailure: false },
        );
        if (result._tag !== "Success") throw new Error("Magic Composer candidate failed.");
        return result.value;
      },
      prepareNew: async (
        environmentId: EnvironmentId,
        prepareInput: MagicComposerPrepareNewInput,
      ) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          magicComposerEnvironment.prepareNew,
          { environmentId, input: prepareInput },
          { reportFailure: false },
        );
        if (result._tag !== "Success") throw new Error("Magic Composer prepare failed.");
        return result.value;
      },
      deliver: async (environmentId: EnvironmentId, deliverInput: MagicComposerDeliverInput) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          magicComposerEnvironment.deliver,
          { environmentId, input: deliverInput },
          { reportFailure: false },
        );
        if (result._tag !== "Success") throw new Error("Magic Composer delivery failed.");
        return result.value;
      },
    },
  });

  const baseInput: Omit<MagicComposerSessionInput, "revision"> = {
    draftKey: delivery.ownerKey,
    text,
    environmentId: delivery.environmentId,
    target: { kind: "new", projectId: delivery.projectId },
    settingsKey: JSON.stringify(mc),
    enabled: true,
    canAssess: true,
    hasAttachments: false,
    unsupportedTarget: false,
    projectId: delivery.projectId,
    modelSelection: flow.selectedModel,
    explicitProject: flow.magicComposerChoices.project,
    explicitModel: flow.magicComposerChoices.model,
    explicitEffort: flow.magicComposerChoices.effort,
    explicitEnvironment: flow.magicComposerChoices.environment,
    explicitWorkspace: flow.magicComposerChoices.workspace,
    ...(flow.magicComposerChoices.effortValue
      ? { effort: flow.magicComposerChoices.effortValue }
      : {}),
    runtimeMode: flow.runtimeMode,
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    creationSource: "mobile",
    entryPoint: "quick-new-thread",
    assess: (args, options) =>
      runAtomCommand(appAtomRegistry, magicComposerEnvironment.assess, args, {
        ...options,
        reportFailure: false,
      }),
    detailLevel: mc.detailLevel,
    previewEnabled: false,
  };
  const revision = 1;
  const sessionInput: MagicComposerSessionInput = { ...baseInput, revision };
  const identity: MagicComposerSessionIdentity = {
    draftKey: delivery.ownerKey,
    revision,
    text,
    environmentId: delivery.environmentId,
  };
  // Ensure context key includes entryPoint so retries stay keyed cleanly.
  void magicComposerFinalSendContextKey({ ...sessionInput, source: "user" });

  const unsubscribe = session.subscribe(() => {
    if (current?.session === session && current.activeState) notify();
  });
  createdEntry = {
    delivery,
    session,
    sessionInput,
    unsubscribe,
    identity,
    onFinish: input.onFinish,
    onBypassSend: input.onBypassSend,
    revision,
    bypassed: false,
    resolvedViaSendHere: false,
    activeState: false,
  };
  current = createdEntry;
  session.sync(sessionInput);
  await session.submit(sessionInput);

  if (current !== createdEntry) return "hold";
  if (createdEntry.resolvedViaSendHere) {
    clearQuickDictationMagic(delivery.ownerKey);
    return "proceed";
  }
  const snap = session.getSnapshot();
  if (snap.status === "accepted" || snap.status === "handed-off" || snap.status === "bypassed") {
    clearQuickDictationMagic(delivery.ownerKey);
    return "proceed";
  }
  createdEntry.activeState = true;
  notify();
  return "hold";
}

export function confirmQuickDictationMagic() {
  const entry = current;
  if (!entry) return;
  void entry.session.confirm().then((outcome) => {
    if (outcome && current === entry) finishFromDeliveryOutcome(entry, outcome);
  });
}

export function confirmQuickDictationMagicIndependent() {
  const entry = current;
  if (!entry) return;
  void entry.session.confirmIndependent().then((outcome) => {
    if (outcome && current === entry) finishFromDeliveryOutcome(entry, outcome);
  });
}

export function sendQuickDictationMagicHere() {
  const entry = current;
  if (!entry) return;
  bypassedOwners.add(entry.delivery.ownerKey);
  const bypass = entry.onBypassSend;
  clearQuickDictationMagic(entry.delivery.ownerKey);
  bypass();
}

export function undoQuickDictationMagic() {
  const entry = current;
  if (!entry) return;
  void entry.session.undo(entry.identity);
}

export function retryQuickDictationMagic() {
  const entry = current;
  if (!entry) return;
  void entry.session.retry().then((outcome) => {
    if (outcome && current === entry) finishFromDeliveryOutcome(entry, outcome);
  });
}

export function retryQuickDictationMagicAssessment() {
  const entry = current;
  if (!entry) return;
  void entry.session.submit(entry.sessionInput);
}

export function refreshQuickDictationMagicStatus() {
  const entry = current;
  if (!entry) return;
  void entry.session.refreshStatus();
}
