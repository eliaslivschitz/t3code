import { magicComposerSettingsFor } from "@t3tools/client-runtime/state/magic-composer";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  createQuickDictationMagicController,
  type QuickDictationDelivery,
  type QuickDictationMagicOverride,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type MagicComposerCandidateInput,
  type MagicComposerDeliverInput,
  type MagicComposerPrepareNewInput,
} from "@t3tools/contracts/magicComposer";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import { isMagicComposerOn } from "@t3tools/shared/magicComposerFlow";

import { appAtomRegistry } from "../../state/atom-registry";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { environmentServerConfigsAtom } from "../../state/server";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import type { useNewTaskFlow } from "../threads/new-task-flow-provider";

type NewTaskFlow = ReturnType<typeof useNewTaskFlow>;

const controller = createQuickDictationMagicController({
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

export const subscribeQuickDictationMagic = controller.subscribe;
export const getQuickDictationMagicState = controller.getState;
export const clearQuickDictationMagic = controller.clear;
export const confirmQuickDictationMagic = controller.confirm;
export const confirmQuickDictationMagicIndependent = controller.confirmIndependent;
export const sendQuickDictationMagicHere = controller.sendHere;
export const undoQuickDictationMagic = controller.undo;
export const retryQuickDictationMagic = controller.retry;
export const retryQuickDictationMagicAssessment = controller.retryAssessment;
export const refreshQuickDictationMagicStatus = controller.refreshStatus;

function isQuickDictationMagicEnabled(delivery: QuickDictationDelivery): boolean {
  if (delivery.kind !== "new-thread") return false;
  if (controller.hasBypass(delivery.ownerKey)) return false;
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
  readonly onFinish: (override?: QuickDictationMagicOverride) => void;
  readonly onBypassSend: () => void;
}): Promise<"proceed" | "hold"> {
  const { delivery, flow } = input;
  if (!isQuickDictationMagicEnabled(delivery)) {
    controller.consumeBypass(delivery.ownerKey);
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

  return controller.runSession({
    delivery,
    onFinish: input.onFinish,
    onBypassSend: input.onBypassSend,
    sessionInput: {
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
    },
  });
}
