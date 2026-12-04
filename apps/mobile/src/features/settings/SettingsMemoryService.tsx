import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthProvidersManageScope,
  isManagedSettingPath,
  type EnvironmentId,
  type McpServerConfig,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useEnvironmentQuery } from "../../state/query";
import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

type Service = "lobu" | "honcho";

export function SettingsMemoryService({
  route,
}: StaticScreenProps<{ environmentId: EnvironmentId; service: Service }>) {
  const { environmentId, service } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const entry =
    service === "honcho" || service === "lobu" ? config?.settings.mcpServers?.[service] : undefined;
  const allowed = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const overview = useEnvironmentQuery(
    allowed && (entry?.enabled || entry?.onDemand)
      ? serverEnvironment.memoryOverview({ environmentId, input: { service } })
      : null,
  );
  const [saving, setSaving] = useState(false);
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const save = async (next: McpServerConfig) => {
    if (!allowed || saving) return;
    setSaving(true);
    try {
      await update({ environmentId, input: { patch: { mcpServers: { [service]: next } } } });
    } finally {
      setSaving(false);
    }
  };
  const local =
    entry?.transport.type === "stdio" &&
    entry.transport.args.some((arg) =>
      arg.replaceAll("\\", "/").endsWith("/local-memory/start.mjs"),
    ) &&
    entry.transport.args.includes(service);
  return (
    <SettingsScreen title={service === "lobu" ? gt`Lobu` : gt`Honcho`}>
      <ScreenScrollView contentContainerClassName="gap-5 px-5 py-4">
        {entry ? (
          <>
            <SettingsSection title="MCP">
              <SettingsSwitchRow
                label={gt`Enabled`}
                value={entry.enabled}
                disabled={
                  !allowed ||
                  saving ||
                  isManagedSettingPath(config?.managedPolicy, `mcpServers.${service}.enabled`)
                }
                onValueChange={(enabled) => void save({ ...entry, enabled })}
              />
              <SettingsSwitchRow
                label={gt`Automatic continuity memory`}
                value={config?.settings.enableContinuityMemory === true}
                disabled={
                  !allowed ||
                  saving ||
                  isManagedSettingPath(config?.managedPolicy, "enableContinuityMemory")
                }
                onValueChange={(enableContinuityMemory) => {
                  if (!allowed || saving) return;
                  setSaving(true);
                  void update({
                    environmentId,
                    input: { patch: { enableContinuityMemory } },
                  }).finally(() => setSaving(false));
                }}
              />
            </SettingsSection>
            {allowed && (entry.enabled || entry.onDemand) && (
              <SettingsSection title={gt`Workspace memory`}>
                <View className="gap-3 px-4 py-3">
                  {overview.error && <AppText>{overview.error}</AppText>}
                  {overview.data ? (
                    <>
                      <AppText>
                        {service === "lobu" ? gt`Memory records` : gt`Sessions`} ·{" "}
                        {overview.data.total.toLocaleString()}
                      </AppText>
                      {overview.data.peers !== null && (
                        <AppText>
                          {gt`Participants`} · {overview.data.peers.toLocaleString()}
                        </AppText>
                      )}
                      <AppText className="font-t3-medium">
                        {service === "lobu"
                          ? gt`Recent memories`
                          : gt`Messages in the newest session`}
                      </AppText>
                      {overview.data.recent.length === 0 && <AppText>{gt`No entries yet`}</AppText>}
                      {overview.data.recent.map((row) => (
                        <View key={`${row.date ?? ""}:${row.detail ?? ""}:${row.title}`}>
                          <AppText>{row.title}</AppText>
                          <AppText textRole="footnote" className="text-foreground-muted">
                            {[row.detail, row.date && new Date(row.date).toLocaleString()]
                              .filter(Boolean)
                              .join(" · ")}
                          </AppText>
                        </View>
                      ))}
                    </>
                  ) : (
                    !overview.error && <AppText>{gt`Loading…`}</AppText>
                  )}
                </View>
                <ListActionRow
                  label={gt`Refresh`}
                  disabled={overview.isPending}
                  onPress={overview.refresh}
                />
              </SettingsSection>
            )}
            {local && (
              <SettingsSection title={gt`Open in browser`}>
                <ListActionRow
                  label={service === "lobu" ? gt`Lobu` : gt`Honcho API · Swagger UI`}
                  onPress={() =>
                    navigation.navigate("ThreadLocalPreview", {
                      environmentId,
                      url:
                        service === "lobu"
                          ? "http://localhost:8787/"
                          : "http://localhost:38940/docs",
                    })
                  }
                />
              </SettingsSection>
            )}
          </>
        ) : (
          <AppText>{gt`Unavailable`}</AppText>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
