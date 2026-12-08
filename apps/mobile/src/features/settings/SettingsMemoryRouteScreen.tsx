import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  AuthProvidersManageScope,
  DEFAULT_SERVER_SETTINGS,
  isManagedSettingPath,
  isProviderTextGenerationCapable,
  resolveMcpServerAvailability,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveContinuityMemoryExtractionModelSelection } from "@t3tools/shared/serverSettings";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

function EnvironmentMemorySection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const [saving, setSaving] = useState(false);
  const [pickingModel, setPickingModel] = useState(false);

  const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const managedPolicy = config?.managedPolicy;
  const continuityEnabled = settings.enableContinuityMemory === true;
  const continuityLocked = isManagedSettingPath(managedPolicy, "enableContinuityMemory");
  const extractionLocked = isManagedSettingPath(
    managedPolicy,
    "continuityMemoryExtractionModelSelection",
  );
  const providers = config?.providers ?? [];
  const effectiveExtraction = resolveContinuityMemoryExtractionModelSelection(settings, providers);
  const isDedicatedModel = settings.continuityMemoryExtractionModelSelection !== null;

  const modelChoices: Array<{ readonly label: string; readonly selection: ModelSelection }> = [];
  for (const [id, generator] of Object.entries(settings.textGenerators)) {
    if (!generator.enabled) continue;
    const provider = providers.find((item) => item.instanceId === id);
    const models = provider?.models ?? [];
    for (const model of models) {
      modelChoices.push({
        label: `${generator.label || id} · ${model.name || model.slug}`,
        selection: createModelSelection(id as ModelSelection["instanceId"], model.slug),
      });
    }
  }
  for (const provider of providers) {
    if (!provider.enabled || !isProviderTextGenerationCapable(provider)) continue;
    for (const model of provider.models) {
      if (model.supportsTextGeneration === false) continue;
      modelChoices.push({
        label: `${provider.displayName} · ${model.name || model.slug}`,
        selection: createModelSelection(provider.instanceId, model.slug),
      });
    }
  }

  const configuredServices = (["honcho", "lobu"] as const).flatMap((service) => {
    const entry = settings.mcpServers?.[service];
    return entry ? [{ service, entry }] : [];
  });

  const availabilityLabel = (mode: ReturnType<typeof resolveMcpServerAvailability>) =>
    mode === "always" ? gt`Always` : mode === "on-demand" ? gt`On demand` : gt`Off`;

  const savePatch = async (patch: Parameters<typeof update>[0]["input"]["patch"]) => {
    if (!allowed || saving) return;
    setSaving(true);
    try {
      await update({ environmentId, input: { patch } });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <SettingsSection
        title={gt`Continuity memory`}
        footer={gt`Recalls personal context across threads, projects, and providers on ${{ environment: environmentLabel }} and extracts durable preferences in the background.`}
      >
        <SettingsSwitchRow
          label={gt`Automatic continuity memory`}
          value={continuityEnabled}
          disabled={!allowed || continuityLocked || saving}
          onValueChange={(enableContinuityMemory) => void savePatch({ enableContinuityMemory })}
        />
        <ListRow
          label={gt`Extraction model`}
          detail={isDedicatedModel ? effectiveExtraction.model : gt`Default`}
          description={
            isDedicatedModel
              ? `${effectiveExtraction.instanceId} · ${effectiveExtraction.model}`
              : gt`Uses text generation model (${{ model: effectiveExtraction.model }})`
          }
          disabled={!allowed || extractionLocked || saving}
          onPress={() => setPickingModel(true)}
        />
      </SettingsSection>

      <SettingsSection title={gt`Memory engines`}>
        {configuredServices.length === 0 ? (
          <ListActionRow
            icon="wrench.and.screwdriver"
            label={gt`Open MCP servers`}
            description={gt`Add Honcho or Lobu in MCP servers to sync workspace memory.`}
            onPress={() => navigation.navigate("SettingsMcpServers")}
          />
        ) : (
          configuredServices.map(({ service, entry }, index) => (
            <View key={service} className={index > 0 ? "border-t border-border-subtle" : undefined}>
              <ListRow
                label={service === "lobu" ? gt`Lobu` : gt`Honcho`}
                description={
                  service === "honcho"
                    ? gt`Session archive, representations, and peer dreaming.`
                    : gt`Structured episodic memory records.`
                }
                detail={availabilityLabel(resolveMcpServerAvailability(entry))}
                onPress={() =>
                  navigation.navigate("SettingsMemoryService", { environmentId, service })
                }
              />
            </View>
          ))
        )}
      </SettingsSection>

      {pickingModel ? (
        <Sheet title={gt`Extraction model`} onClose={() => setPickingModel(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 px-4 pt-3 pb-8"
          >
            <SettingsSection>
              <ListChoiceRow
                selected={!isDedicatedModel}
                label={gt`Use text generation default`}
                description={settings.textGenerationModelSelection.model}
                onPress={() => {
                  setPickingModel(false);
                  void savePatch({ continuityMemoryExtractionModelSelection: null });
                }}
              />
              {modelChoices.map((choice) => {
                const selected =
                  isDedicatedModel &&
                  effectiveExtraction.instanceId === choice.selection.instanceId &&
                  effectiveExtraction.model === choice.selection.model;
                return (
                  <ListChoiceRow
                    key={`${choice.selection.instanceId}:${choice.selection.model}`}
                    selected={selected}
                    label={choice.label}
                    onPress={() => {
                      setPickingModel(false);
                      void savePatch({
                        continuityMemoryExtractionModelSelection: choice.selection,
                      });
                    }}
                  />
                );
              })}
            </SettingsSection>
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

export function SettingsMemoryRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();

  return (
    <SettingsScreen title={gt`Memory`} menus={[environmentMenu]}>
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            {gt`Connect an environment to configure continuity memory and memory engines.`}
          </Text>
        ) : (
          selectedTargets.map((target) => (
            <EnvironmentMemorySection
              key={target.environmentId}
              environmentId={target.environmentId}
              environmentLabel={target.label}
            />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
