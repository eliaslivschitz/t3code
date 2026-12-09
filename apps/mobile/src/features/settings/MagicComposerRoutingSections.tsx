import { useAtomValue } from "@effect/atom-react";
import {
  MAGIC_COMPOSER_EFFORT_LEVELS,
  MAGIC_COMPOSER_MAX_ROTATION_ENTRIES,
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  MAGIC_COMPOSER_NOTE_MAX_CHARS,
  type EnvironmentId,
  type MagicComposerRotationEntry,
  type MagicComposerSettings,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { Sheet } from "../../components/ui/Sheet";
import { useProjects } from "../../state/entities";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { environmentPresentations } from "../../state/presentation";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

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

/** Import from BB, system projects, model rotation and effort levels. */
export function MagicComposerRoutingSections(props: {
  readonly environmentId: EnvironmentId | null;
  readonly mc: MagicComposerSettings;
  readonly disabled: boolean;
  readonly save: (patch: Partial<MagicComposerSettings>) => void;
}) {
  const gt = useGT();
  const { mc, save, disabled } = props;
  const projects = useProjects().filter((project) => project.environmentId === props.environmentId);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const providers =
    props.environmentId === null
      ? NO_PROVIDERS
      : (providersByEnvironment.get(props.environmentId) ?? NO_PROVIDERS);
  const canImport = useAtomValue(
    magicComposerEnvironment.importBb.permissionAtom(props.environmentId),
  );
  const runImport = useAtomCommand(magicComposerEnvironment.importBb, { reportFailure: false });
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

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

  const importFromBb = () => {
    if (props.environmentId === null) return;
    setImportStatus(gt`Importing…`);
    void runImport({ environmentId: props.environmentId, input: {} }).then((outcome) => {
      if (outcome._tag === "Success") {
        setImportStatus(
          gt`Imported ${{ count: outcome.value.imported.rotation }} models and ${{ instructions: outcome.value.imported.instructions }} instruction fields.`,
        );
        return;
      }
      const squashed = Cause.squash(outcome.cause);
      setImportStatus(squashed instanceof Error ? squashed.message : String(squashed));
    });
  };

  return (
    <>
      <SettingsSection
        title={gt`BB`}
        footer={
          importStatus ??
          gt`Copy the model rotation, notes, instructions and effort levels from BB Magic Compose on the host machine.`
        }
      >
        <ListRow
          label={gt`Import from BB`}
          disabled={!canImport || props.environmentId === null}
          onPress={importFromBb}
        />
      </SettingsSection>

      <SettingsSection
        title={gt`System projects`}
        footer={gt`Besides the project you are working in, Magic Composer can hand work to these projects, such as a T3 Code bug noticed while working elsewhere.`}
      >
        {projects.map((project) => (
          <SettingsSwitchRow
            key={project.id}
            label={project.title}
            value={mc.systemProjectIds.includes(project.id)}
            disabled={disabled}
            onValueChange={(checked) =>
              save({
                systemProjectIds: checked
                  ? [...mc.systemProjectIds, project.id as ProjectId].slice(
                      0,
                      MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
                    )
                  : mc.systemProjectIds.filter((id) => id !== project.id),
              })
            }
          />
        ))}
      </SettingsSection>

      <SettingsSection
        title={gt`Models & effort`}
        footer={gt`Models Magic Composer may pick for new threads. The note tells it when to use each one.`}
      >
        {mc.modelRotation.map((entry, index) => (
          <View key={rotationKey(entry)} className="gap-1.5 px-4 py-2.5">
            <View className="flex-row items-center justify-between gap-2">
              <Text numberOfLines={1} className="flex-1 text-sm text-foreground">
                {modelLabel(providers, entry)}
                {entry.effort ? ` · ${entry.effort}` : ""}
              </Text>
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
        footer={gt`Ultra and ultracode cost far more, so they start off.`}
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
                      (candidate) => candidate === level || mc.allowedEfforts.includes(candidate),
                    )
                  : mc.allowedEfforts.filter((candidate) => candidate !== level),
              })
            }
          />
        ))}
      </SettingsSection>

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
    </>
  );
}
