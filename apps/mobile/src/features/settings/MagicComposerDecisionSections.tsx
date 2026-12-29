import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type MagicComposerSettings,
  type MagicComposerSettingsPatch,
} from "@t3tools/contracts/magicComposer";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  MAGIC_COMPOSER_DESTINATION_KINDS,
  type MagicComposerDestinationKind,
} from "@t3tools/shared/magicComposer";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { Sheet } from "../../components/ui/Sheet";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { StudioSettingsRow } from "./components/StudioSettingsRow";

const CONFIDENCE_PERCENT_OPTIONS = [
  0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100,
] as const;
const UNDO_MS_OPTIONS = [0, 3_000, 6_000, 10_000, 15_000, 30_000] as const;

interface ChoiceRow {
  /** A drawn way says this itself. */
  readonly replaced?: true;
  readonly title: string;
  /** The saved value, which can be one that is not on the list. */
  readonly detail: string;
  readonly warning?: string | undefined;
  readonly description?: string;
  readonly choices: ReadonlyArray<{
    readonly label: string;
    readonly selected: boolean;
    readonly patch: MagicComposerSettingsPatch;
  }>;
}

/** The way to the canvas, and the settings of its steps as plain rows. */
export function MagicComposerDecisionSections(props: {
  readonly environmentId: EnvironmentId;
  readonly mc: MagicComposerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly save: (patch: MagicComposerSettingsPatch) => void;
}) {
  const gt = useGT();
  const { mc, save, disabled } = props;
  const [openTitle, setOpenTitle] = useState<string | null>(null);
  const allowed = mc.allowedDestinations;
  const agent = mc.agentModelSelection ?? null;
  const agentModelMissing = agent === null && (mc.pipeline?.includes("agent") ?? false);
  const autoPercent = Math.round(mc.autoConfidence * 100);
  const defaultAutoPercent = Math.round(DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence * 100);
  const agentChoices = props.providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        label: `${provider.displayName ?? provider.instanceId} · ${model.name}`,
        selected: agent?.instanceId === provider.instanceId && agent.model === model.slug,
        patch: { agentModelSelection: { instanceId: provider.instanceId, model: model.slug } },
      })),
    );
  const seconds = (undoMs: number) =>
    undoMs === 0 ? gt`0s (no timer)` : `${Math.round(undoMs / 1000)}s`;

  const isDrawn = mc.flow !== undefined;
  const backToRules = () =>
    Alert.alert(
      gt`Go back to the usual way?`,
      gt`The way you drew is deleted, and the settings you had before it apply again.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Go back`, style: "destructive", onPress: () => save({ flow: null }) },
      ],
    );

  const skipShortPresets = [3, 6, 10] as const;
  const rows: readonly ChoiceRow[] = [
    {
      replaced: true,
      title: gt`Skip short replies`,
      detail:
        mc.skipShortFollowUpWords === undefined
          ? gt`Always check`
          : gt`Up to ${{ count: mc.skipShortFollowUpWords }} words`,
      description: gt`Send short replies in open threads straight here without checking.`,
      choices: [
        {
          label: gt`Always check`,
          selected: mc.skipShortFollowUpWords === undefined,
          patch: { skipShortFollowUpWords: null },
        },
        ...skipShortPresets.map((words) => ({
          label: gt`Up to ${{ count: words }} words`,
          selected: mc.skipShortFollowUpWords === words,
          patch: { skipShortFollowUpWords: words },
        })),
      ],
    },
    {
      replaced: true,
      title: gt`Fast agent model`,
      detail:
        agent === null
          ? gt`Unset / none`
          : (agentChoices.find((choice) => choice.selected)?.label ?? agent.model),
      warning: agentModelMissing
        ? gt`Choose a fast agent model for Agent stages to run`
        : undefined,
      choices: [
        {
          label: gt`Unset / none`,
          selected: agent === null,
          patch: { agentModelSelection: null },
        },
        ...agentChoices,
      ],
    },
    {
      replaced: true,
      title: gt`Run on its own above`,
      detail: `${autoPercent}%`,
      choices: [
        {
          label: gt`Default (${{ percent: defaultAutoPercent }}%)`,
          selected: false,
          patch: { autoConfidence: DEFAULT_MAGIC_COMPOSER_SETTINGS.autoConfidence },
        },
        ...CONFIDENCE_PERCENT_OPTIONS.map((percent) => ({
          label: `${percent}%`,
          selected: autoPercent === percent,
          patch: { autoConfidence: percent / 100 },
        })),
      ],
    },
    {
      replaced: true,
      title: gt`Require confirmation`,
      detail:
        mc.requireConfirmation === undefined
          ? gt`Default (Auto)`
          : mc.requireConfirmation
            ? gt`Always confirm`
            : gt`Auto when confident`,
      choices: [
        {
          label: gt`Default (Auto)`,
          selected: mc.requireConfirmation === undefined,
          patch: { requireConfirmation: null },
        },
        {
          label: gt`Auto when confident`,
          selected: mc.requireConfirmation === false,
          patch: { requireConfirmation: false },
        },
        {
          label: gt`Always confirm`,
          selected: mc.requireConfirmation === true,
          patch: { requireConfirmation: true },
        },
      ],
    },
    {
      title: gt`Undo window`,
      detail: mc.undoMs === undefined ? gt`Default` : seconds(mc.undoMs),
      choices: [
        { label: gt`Default`, selected: mc.undoMs === undefined, patch: { undoMs: null } },
        ...UNDO_MS_OPTIONS.map((undoMs) => ({
          label: seconds(undoMs),
          selected: mc.undoMs === undoMs,
          patch: { undoMs },
        })),
      ],
    },
    {
      title: gt`Undo action`,
      detail:
        mc.undoAction === undefined
          ? gt`Default`
          : mc.undoAction === "keepDraft"
            ? gt`Keep draft`
            : gt`Send here`,
      choices: [
        { label: gt`Default`, selected: mc.undoAction === undefined, patch: { undoAction: null } },
        {
          label: gt`Send here`,
          selected: mc.undoAction === "sendHere",
          patch: { undoAction: "sendHere" },
        },
        {
          label: gt`Keep draft`,
          selected: mc.undoAction === "keepDraft",
          patch: { undoAction: "keepDraft" },
        },
      ],
    },
    {
      replaced: true,
      title: gt`On no decision`,
      detail:
        mc.onNoDecision === undefined
          ? gt`Default`
          : mc.onNoDecision === "hold"
            ? gt`Hold in composer`
            : gt`Continue here`,
      description: gt`Default stops and asks rather than silently continuing.`,
      choices: [
        {
          label: gt`Default`,
          selected: mc.onNoDecision === undefined,
          patch: { onNoDecision: null },
        },
        {
          label: gt`Hold in composer`,
          selected: mc.onNoDecision === "hold",
          patch: { onNoDecision: "hold" },
        },
        {
          label: gt`Continue here`,
          selected: mc.onNoDecision === "continue",
          patch: { onNoDecision: "continue" },
        },
      ],
    },
    {
      replaced: true,
      title: gt`On dependent tasks`,
      detail:
        mc.onDependency === undefined
          ? gt`Default`
          : mc.onDependency === "hold"
            ? gt`Hold`
            : mc.onDependency === "together"
              ? gt`Keep together`
              : gt`Ask to review`,
      description: gt`Default runs plain sequences and asks when a task needs another's result or a condition.`,
      choices: [
        {
          label: gt`Default`,
          selected: mc.onDependency === undefined,
          patch: { onDependency: null },
        },
        { label: gt`Hold`, selected: mc.onDependency === "hold", patch: { onDependency: "hold" } },
        {
          label: gt`Keep together`,
          selected: mc.onDependency === "together",
          patch: { onDependency: "together" },
        },
        {
          label: gt`Ask to review`,
          selected: mc.onDependency === "review",
          patch: { onDependency: "review" },
        },
      ],
    },
  ];
  const open = rows.find((row) => row.title === openTitle);
  const destinationLabels: Record<MagicComposerDestinationKind, string> = {
    here: gt`Allow staying here`,
    thread: gt`Allow existing threads`,
    sideChat: gt`Allow side chats`,
    fork: gt`Allow forks`,
    new: gt`Allow new threads`,
  };

  return (
    <>
      <SettingsSection
        title={gt`How it decides`}
        footer={
          isDrawn
            ? gt`You drew the way of your messages in the studio. What it knows, which models it uses and when it asks you are all set there.`
            : undefined
        }
      >
        <StudioSettingsRow feature="magic" at="all" environmentId={props.environmentId} />
        {isDrawn ? (
          <ListRow label={gt`Back to the usual way`} disabled={disabled} onPress={backToRules} />
        ) : mc.pipeline === undefined && mc.questions === undefined ? null : (
          <ListRow
            label={gt`Reset pipeline to default`}
            disabled={disabled}
            onPress={() => save({ pipeline: null, questions: null })}
          />
        )}
        {rows
          .filter((row) => !(isDrawn && row.replaced))
          .map((row) => (
            <ListRow
              key={row.title}
              label={row.title}
              description={row.warning}
              detail={row.detail}
              disabled={disabled}
              onPress={() => setOpenTitle(row.title)}
            />
          ))}
      </SettingsSection>

      <SettingsSection
        title={gt`Allowed destinations`}
        footer={
          !isDrawn && mc.modelRotation.length === 0
            ? gt`Add a model below to enable automatic new-thread routing`
            : undefined
        }
      >
        {MAGIC_COMPOSER_DESTINATION_KINDS.map((kind) => (
          <SettingsSwitchRow
            key={kind}
            label={destinationLabels[kind]}
            value={allowed?.includes(kind) ?? true}
            disabled={disabled}
            onValueChange={(checked) =>
              save({
                allowedDestinations: MAGIC_COMPOSER_DESTINATION_KINDS.filter((candidate) =>
                  candidate === kind ? checked : (allowed?.includes(candidate) ?? true),
                ),
              })
            }
          />
        ))}
        {allowed === undefined ? null : (
          <ListRow
            label={gt`Reset all`}
            disabled={disabled}
            onPress={() => save({ allowedDestinations: null })}
          />
        )}
      </SettingsSection>

      {open ? (
        <Sheet title={open.title} onClose={() => setOpenTitle(null)}>
          {open.description ? (
            <Text className="px-4 pb-2 text-xs text-foreground-muted">{open.description}</Text>
          ) : null}
          {open.choices.map((choice) => (
            <ListChoiceRow
              key={choice.label}
              label={choice.label}
              selected={choice.selected}
              onPress={() => {
                save(choice.patch);
                setOpenTitle(null);
              }}
            />
          ))}
        </Sheet>
      ) : null}
    </>
  );
}
