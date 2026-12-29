import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  buildEnvironmentMcpServerAvailabilityPatch,
  resolveMcpServerSettingsLink,
} from "@t3tools/client-runtime/mcp-servers";
import {
  resolveMcpServerAvailability,
  type McpServerAvailabilityMode,
} from "@t3tools/contracts/agentTools";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

type Service = "lobu" | "honcho";

function isLoopbackUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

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
  const availability = entry ? resolveMcpServerAvailability(entry) : "off";
  const overview = useEnvironmentQuery(
    allowed && entry && availability !== "off"
      ? serverEnvironment.memoryOverview({ environmentId, input: { service } })
      : null,
  );
  const [saving, setSaving] = useState(false);
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const entryLocked =
    isManagedSettingPath(config?.managedPolicy, "mcpServers") ||
    isManagedSettingPath(config?.managedPolicy, `mcpServers.${service}`) ||
    isManagedSettingPath(config?.managedPolicy, `mcpServers.${service}.enabled`);

  const setAvailability = async (next: McpServerAvailabilityMode) => {
    if (!allowed || saving || !entry || entryLocked) return;
    setSaving(true);
    await update({
      environmentId,
      input: {
        patch: buildEnvironmentMcpServerAvailabilityPatch(service, entry, next),
      },
    }).finally(() => setSaving(false));
  };

  const settingsLink = entry ? resolveMcpServerSettingsLink(service, entry) : null;

  function openSettingsUrl(url: string) {
    if (isLoopbackUrl(url)) {
      navigation.navigate("ThreadLocalPreview", { environmentId, url });
      return;
    }
    void tryOpenExternalUrl(url);
  }

  const availabilityOptions: ReadonlyArray<{
    readonly mode: McpServerAvailabilityMode;
    readonly label: string;
    readonly description: string;
  }> = [
    {
      mode: "always",
      label: gt`Always`,
      description: gt`Attach to every agent session automatically.`,
    },
    {
      mode: "on-demand",
      label: gt`On demand`,
      description: gt`Let agents discover and call tools when needed.`,
    },
    {
      mode: "off",
      label: gt`Off`,
      description: gt`Do not attach or allow on-demand calls.`,
    },
  ];

  return (
    <SettingsScreen title={service === "lobu" ? gt`Lobu` : gt`Honcho`}>
      <ScreenScrollView contentContainerClassName="gap-5 px-5 py-4">
        {entry ? (
          <>
            <SettingsSection title={gt`Availability`}>
              {availabilityOptions.map((option, index) => {
                const selected = availability === option.mode;
                return (
                  <View
                    key={option.mode}
                    className={index > 0 ? "border-t border-border-subtle" : undefined}
                  >
                    <ListActionRow
                      icon={selected ? "checkmark.circle.fill" : "circle"}
                      label={option.label}
                      description={option.description}
                      disabled={!allowed || entryLocked || saving || selected}
                      onPress={() => void setAvailability(option.mode)}
                    />
                  </View>
                );
              })}
            </SettingsSection>
            {allowed && availability !== "off" ? (
              <SettingsSection title={gt`Workspace memory`}>
                <View className="gap-3 px-4 py-3">
                  {overview.error ? <AppText>{overview.error}</AppText> : null}
                  {overview.data ? (
                    <>
                      <AppText>
                        {service === "lobu" ? gt`Memory records` : gt`Sessions`} ·{" "}
                        {overview.data.total.toLocaleString()}
                      </AppText>
                      {overview.data.peers !== null ? (
                        <AppText>
                          {gt`Participants`} · {overview.data.peers.toLocaleString()}
                        </AppText>
                      ) : null}
                      <AppText className="font-t3-medium">
                        {service === "lobu"
                          ? gt`Recent memories`
                          : gt`Messages in the newest session`}
                      </AppText>
                      {overview.data.recent.length === 0 ? (
                        <AppText>{gt`No entries yet`}</AppText>
                      ) : null}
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
            ) : null}
            {settingsLink !== null ? (
              <SettingsSection title={gt`Open in browser`}>
                <ListActionRow
                  label={settingsLink.label ?? gt`Open in browser`}
                  description={settingsLink.url}
                  onPress={() => openSettingsUrl(settingsLink.url)}
                />
              </SettingsSection>
            ) : null}
          </>
        ) : (
          <AppText>{gt`Unavailable`}</AppText>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
