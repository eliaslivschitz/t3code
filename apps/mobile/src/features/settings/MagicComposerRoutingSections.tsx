import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type MagicComposerModelTier,
  type MagicComposerRotationEntry,
  type MagicComposerSettings,
  type MagicComposerSettingsPatch,
} from "@t3tools/contracts/magicComposer";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  magicComposerSystemProjectState,
  mergeMagicComposerProviders,
  missingMagicComposerSystemProjects,
  toggleMagicComposerSystemProject,
} from "@t3tools/client-runtime/state/magic-composer-sync";
import { useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { Sheet } from "../../components/ui/Sheet";
import { useProjects } from "../../state/entities";
import { magicComposerSync } from "../../state/magicComposerSync";
import { environmentPresentations } from "../../state/presentation";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { MagicComposerDecisionSections } from "./MagicComposerDecisionSections";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

const TIER_ORDER: ReadonlyArray<MagicComposerModelTier> = ["light", "standard", "strong"];
const nextModelTier = (current: MagicComposerModelTier | undefined): MagicComposerModelTier => {
  const index = TIER_ORDER.indexOf(current ?? "standard");
  return TIER_ORDER[(index + 1) % TIER_ORDER.length] ?? "standard";
};

const rotationKey = (entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">) =>
  `${entry.instanceId}:${entry.model}`;

function modelLabel(
  providers: ReadonlyArray<ServerProvider>,
  entry: Pick<MagicComposerRotationEntry, "instanceId" | "model">,
) {
  const provider = providers.find((candidate) => candidate.instanceId === entry.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === entry.model);
  return `${provider?.displayName ?? entry.instanceId} · ${model?.name ?? entry.model}`;
}

function RotationNote(props: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onSave: (note: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.value);
  const [prev, setPrev] = useState(props.value);
  if (prev !== props.value) {
    setPrev(props.value);
    setDraft(props.value);
  }
  return (
    <AppTextInput
      multiline
      editable={!props.disabled}
      maxLength={MAGIC_COMPOSER_NOTE_MAX_CHARS}
      value={draft}
      onChangeText={setDraft}
      onBlur={() => {
        if (draft !== props.value) props.onSave(draft);
      }}
      placeholder={gt`When to use this model`}
      className="min-h-12 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
    />
  );
}

type TriStateKey = "openDestination" | "useMemory" | "recordTasks";

/** How it decides, models and effort, guidance, after-sending behavior, and system projects. */
export function MagicComposerRoutingSections(props: {
  /** The computer whose copy is shown, where the studio opens. */
  readonly environmentId: EnvironmentId | null;
  readonly mc: MagicComposerSettings;
  readonly disabled: boolean;
  readonly save: (patch: MagicComposerSettingsPatch) => void;
  /** Rendered between the models and the after-sending settings. */
  readonly guidance: ReactNode;
}) {
  const gt = useGT();
  const { mc, save, disabled } = props;
  const { projectGroups } = useSettingsEnvironmentFilter();
  const machineNames = useSavedEnvironmentLabels();
  const machines = useAtomValue(magicComposerSync.machinesAtom);
  const { systemProjectIds } = mc;
  // What a drawn way says itself has no other place where it could be changed.
  const isDrawn = mc.flow !== undefined;
  const missing = missingMagicComposerSystemProjects(systemProjectIds, useProjects());
  const providers = mergeMagicComposerProviders(
    useAtomValue(environmentPresentations.providersByEnvironmentAtom).values(),
  );
  const [addOpen, setAddOpen] = useState(false);
  const [detailLevelOpen, setDetailLevelOpen] = useState(false);
  const [triStateOpen, setTriStateOpen] = useState<TriStateKey | null>(null);

  const inRotation = new Set(mc.modelRotation.map(rotationKey));
  const addable = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((model) => !inRotation.has(`${provider.instanceId}:${model.slug}`))
        .map((model) => ({ instanceId: provider.instanceId, model: model.slug })),
    );
  const replaceEntry = (index: number, next: MagicComposerRotationEntry) =>
    save({ modelRotation: mc.modelRotation.map((entry, i) => (i === index ? next : entry)) });
  const onLabel = gt`On`;
  const offLabel = gt`Off`;
  const triStateRows = [
    {
      key: "openDestination",
      title: gt`Open destination`,
      description: gt`Open the destination thread after a routed send is accepted.`,
      fallback: gt`Default (Off)`,
    },
    {
      key: "useMemory",
      title: gt`Use memory`,
      description: gt`Let Magic Composer use saved memory while routing.`,
      fallback: gt`Default (On)`,
    },
    {
      key: "recordTasks",
      title: gt`Create Beads tasks`,
      description: gt`Create Beads tasks when Magic Composer routes work.`,
      fallback: gt`Default (On)`,
    },
  ] as const;
  const openTriState = triStateRows.find((row) => row.key === triStateOpen);
  const triStateChoose = (key: TriStateKey, value: boolean | null) => {
    save({ [key]: value });
    setTriStateOpen(null);
  };

  return (
    <>
      {props.environmentId === null ? null : (
        <MagicComposerDecisionSections
          environmentId={props.environmentId}
          mc={mc}
          providers={providers}
          disabled={disabled}
          save={save}
        />
      )}

      {isDrawn ? null : (
        <>
          <SettingsSection
            title={gt`Models & effort`}
            footer={gt`Models Magic Composer may pick for new threads. The note tells it when to use each one.`}
          >
            {mc.modelRotation.map((entry, index) => (
              <View key={rotationKey(entry)} className="gap-1.5 px-4 py-2.5">
                <View className="flex-row items-center justify-between gap-2">
                  <Text numberOfLines={1} className="flex-1 text-sm text-foreground">
                    {modelLabel(providers, entry)}
                  </Text>
                  <Button
                    size="compact"
                    tone="secondary"
                    label={
                      entry.tier === "strong"
                        ? gt`Strong`
                        : entry.tier === "light"
                          ? gt`Light`
                          : gt`Standard`
                    }
                    disabled={disabled}
                    onPress={() =>
                      replaceEntry(index, { ...entry, tier: nextModelTier(entry.tier) })
                    }
                  />
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Remove`}
                    disabled={disabled}
                    onPress={() =>
                      save({ modelRotation: mc.modelRotation.filter((_, i) => i !== index) })
                    }
                  />
                </View>
                <RotationNote
                  value={entry.note}
                  disabled={disabled}
                  onSave={(note) => replaceEntry(index, { ...entry, note })}
                />
              </View>
            ))}
            {addable.length > 0 && mc.modelRotation.length < MAGIC_COMPOSER_MAX_ROTATION_ENTRIES ? (
              <ListRow label={gt`Add model`} disabled={disabled} onPress={() => setAddOpen(true)} />
            ) : null}
          </SettingsSection>

          <SettingsSection
            title={gt`Allowed effort levels`}
            footer={gt`Ultra, ultracode, ultrathink, and persistent cost far more, so they start off.`}
          >
            {MAGIC_COMPOSER_EFFORT_LEVELS.map((level) => (
              <SettingsSwitchRow
                key={level}
                label={level}
                value={mc.allowedEfforts.includes(level)}
                disabled={disabled}
                onValueChange={(checked) =>
                  save({
                    allowedEfforts: checked
                      ? MAGIC_COMPOSER_EFFORT_LEVELS.filter(
                          (candidate) =>
                            candidate === level || mc.allowedEfforts.includes(candidate),
                        )
                      : mc.allowedEfforts.filter((candidate) => candidate !== level),
                  })
                }
              />
            ))}
          </SettingsSection>

          {props.guidance}
        </>
      )}

      <SettingsSection title={gt`After sending & integrations`}>
        <ListRow
          label={gt`Detail level`}
          detail={mc.detailLevel === "expanded" ? gt`Expanded` : gt`Compact`}
          disabled={disabled}
          onPress={() => setDetailLevelOpen(true)}
        />
        {triStateRows
          .filter((row) => !(isDrawn && row.key === "useMemory"))
          .map((row) => (
            <ListRow
              key={row.key}
              label={row.title}
              description={row.description}
              detail={mc[row.key] === undefined ? row.fallback : mc[row.key] ? onLabel : offLabel}
              disabled={disabled}
              onPress={() => setTriStateOpen(row.key)}
            />
          ))}
      </SettingsSection>

      {isDrawn ? null : (
        <SettingsSection
          title={gt`System projects`}
          footer={gt`Besides the project you are working in, Magic Composer can hand work to up to ${{ count: MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS }} of these projects, such as a T3 Code bug noticed while working elsewhere. When none are selected, the T3 Code project is included automatically on every environment that has it.`}
        >
          {projectGroups.map((group) => {
            const members = group.members.map((member) => member.project);
            const state = magicComposerSystemProjectState(systemProjectIds, members);
            const toggled = (selected: boolean) =>
              toggleMagicComposerSystemProject({ systemProjectIds, members, selected, machines });
            return (
              <SettingsSwitchRow
                key={group.key}
                label={group.label}
                subtitle={
                  projectGroups.some((other) => other !== group && other.label === group.label)
                    ? [
                        ...new Set(
                          group.memberProjectRefs.map(
                            (ref) => machineNames.get(ref.environmentId) ?? ref.environmentId,
                          ),
                        ),
                      ].join(", ")
                    : undefined
                }
                value={state === "some" ? null : state === "all"}
                disabled={disabled || (state !== "all" && toggled(true) === null)}
                onValueChange={(selected) => {
                  const next = toggled(selected);
                  if (next !== null) save({ systemProjectIds: next });
                }}
              />
            );
          })}
          {missing.map(({ name, label, remaining }) => (
            <SettingsSwitchRow
              key={name}
              label={label}
              subtitle={gt`Not on a connected environment`}
              value
              disabled={disabled}
              onValueChange={() => save({ systemProjectIds: remaining })}
            />
          ))}
        </SettingsSection>
      )}

      {addOpen ? (
        <Sheet title={gt`Add model`} onClose={() => setAddOpen(false)}>
          {addable.map((candidate) => (
            <ListChoiceRow
              key={rotationKey(candidate)}
              label={modelLabel(providers, candidate)}
              selected={false}
              onPress={() => {
                save({
                  modelRotation: [
                    ...mc.modelRotation,
                    {
                      instanceId: candidate.instanceId,
                      model: candidate.model,
                      note: "",
                      effort: null,
                    },
                  ],
                });
                setAddOpen(false);
              }}
            />
          ))}
        </Sheet>
      ) : null}
      {detailLevelOpen ? (
        <Sheet title={gt`Detail level`} onClose={() => setDetailLevelOpen(false)}>
          <ListChoiceRow
            label={gt`Compact`}
            selected={mc.detailLevel === "compact"}
            onPress={() => {
              save({ detailLevel: "compact" });
              setDetailLevelOpen(false);
            }}
          />
          <ListChoiceRow
            label={gt`Expanded`}
            selected={mc.detailLevel === "expanded"}
            onPress={() => {
              save({ detailLevel: "expanded" });
              setDetailLevelOpen(false);
            }}
          />
        </Sheet>
      ) : null}
      {openTriState ? (
        <Sheet title={openTriState.title} onClose={() => setTriStateOpen(null)}>
          <ListChoiceRow
            label={openTriState.fallback}
            selected={mc[openTriState.key] === undefined}
            onPress={() => triStateChoose(openTriState.key, null)}
          />
          <ListChoiceRow
            label={onLabel}
            selected={mc[openTriState.key] === true}
            onPress={() => triStateChoose(openTriState.key, true)}
          />
          <ListChoiceRow
            label={offLabel}
            selected={mc[openTriState.key] === false}
            onPress={() => triStateChoose(openTriState.key, false)}
          />
        </Sheet>
      ) : null}
    </>
  );
}
