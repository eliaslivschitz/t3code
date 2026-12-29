import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { resolveMcpServerAvailability } from "@t3tools/contracts/agentTools";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderTextGenerationCapable } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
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
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { StudioSettingsRow } from "./components/StudioSettingsRow";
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
  const diagnostics = useEnvironmentQuery(
    allowed ? serverEnvironment.memoryDiagnostics({ environmentId, input: {} }) : null,
  );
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
    await update({ environmentId, input: { patch } }).finally(() => setSaving(false));
  };

  return (
    <>
      <SettingsSection
        title={gt`Continuity memory`}
        footer={gt`Keeps your preferences, decisions and notes, and brings them back in any thread, project or provider on ${{ environment: environmentLabel }}. The studio has the choices of what is saved and when it comes back.`}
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
              : gt`Auto (most available usage, simplest model)`
          }
          disabled={!allowed || extractionLocked || saving}
          onPress={() => setPickingModel(true)}
        />
        <StudioSettingsRow feature="memory" environmentId={environmentId} />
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
                    ? gt`Keeps a copy of each saved memory and searches it on recall. Forgetting a memory hides it in T3 Code, while the copy already sent to Honcho stays there.`
                    : gt`Stores each saved memory. An edited memory replaces the older one.`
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

      {allowed ? (
        <SettingsSection
          title={gt`Recent activity`}
          footer={
            diagnostics.data?.backends.honcho.lastError || diagnostics.data?.backends.lobu.lastError
              ? [
                  diagnostics.data.backends.honcho.lastError
                    ? `Honcho: ${diagnostics.data.backends.honcho.lastError}`
                    : null,
                  diagnostics.data.backends.lobu.lastError
                    ? `Lobu: ${diagnostics.data.backends.lobu.lastError}`
                    : null,
                ]
                  .filter(Boolean)
                  .join("\n")
              : undefined
          }
        >
          <ListActionRow
            label={diagnostics.isPending ? gt`Refreshing…` : gt`Refresh activity`}
            detail={
              diagnostics.data
                ? `${diagnostics.data.activeCount.toLocaleString()} active`
                : undefined
            }
            disabled={diagnostics.isPending}
            onPress={() => diagnostics.refresh()}
          />
          {diagnostics.error ? (
            <View className="px-4 py-3">
              <Text className="text-xs text-danger-foreground">{diagnostics.error}</Text>
            </View>
          ) : diagnostics.data ? (
            <>
              <View className="gap-1 border-t border-border/60 px-4 py-3">
                <Text className="text-xs text-foreground-muted">
                  {gt`Effective extraction model`}
                </Text>
                <Text className="font-mono text-xs text-foreground">
                  {diagnostics.data.extractionModel ?? gt`Auto (most available usage)`}
                </Text>
              </View>
              <View className="gap-1 border-t border-border/60 px-4 py-3">
                <Text className="text-xs text-foreground-muted">{gt`Backend sync`}</Text>
                <Text className="text-xs text-foreground">
                  {gt`Honcho: ${{ hDone: diagnostics.data.backends.honcho.done }} ok, ${{ hPending: diagnostics.data.backends.honcho.pending }} pending, ${{ hFailed: diagnostics.data.backends.honcho.failed }} failed. Lobu: ${{ lDone: diagnostics.data.backends.lobu.done }} ok, ${{ lPending: diagnostics.data.backends.lobu.pending }} pending, ${{ lFailed: diagnostics.data.backends.lobu.failed }} failed.`}
                </Text>
              </View>
              {diagnostics.data.recentEvents.length === 0 ? (
                <View className="border-t border-border/60 px-4 py-3">
                  <Text className="text-xs text-foreground-muted">
                    {gt`No recall or extraction runs recorded since the server started.`}
                  </Text>
                </View>
              ) : (
                diagnostics.data.recentEvents.slice(0, 6).map((evt) => (
                  <View key={evt.id} className="gap-1 border-t border-border/60 px-4 py-3">
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="text-xs font-medium text-foreground">
                        {`${evt.kind === "recall" ? gt`Recall` : gt`Extract`} · ${evt.status}`}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {gt`${{ ms: Math.round(evt.durationMs) }} ms`}
                      </Text>
                    </View>
                    <Text className="text-xs text-foreground-muted">{evt.detail}</Text>
                  </View>
                ))
              )}
              {diagnostics.data.activeItems.slice(0, 5).map((item) => (
                <View
                  key={item.id}
                  className="flex-row items-start justify-between gap-2 border-t border-border/60 px-4 py-2.5"
                >
                  <Text className="flex-1 text-xs text-foreground">{item.text}</Text>
                  <Text className="text-xs text-foreground-muted">{item.kind}</Text>
                </View>
              ))}
            </>
          ) : (
            <View className="px-4 py-3">
              <Text className="text-xs text-foreground-muted">{gt`Loading…`}</Text>
            </View>
          )}
        </SettingsSection>
      ) : null}

      {pickingModel ? (
        <Sheet title={gt`Extraction model`} onClose={() => setPickingModel(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 px-4 pt-3 pb-8"
          >
            <SettingsSection>
              <ListChoiceRow
                selected={!isDedicatedModel}
                label={gt`Auto (most available usage)`}
                description={gt`Picks the simplest available model from the provider with the most remaining usage.`}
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
