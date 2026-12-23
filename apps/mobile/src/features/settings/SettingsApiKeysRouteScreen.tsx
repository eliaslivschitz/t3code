import {
  API_KEY_SERVICES,
  apiKeyForm,
  apiKeyName,
  apiKeyNeedsAttention,
  apiKeyServiceUses,
  apiKeySummary,
  otherApiKeyNames,
} from "@t3tools/client-runtime/api-keys";
import type { ApiKeyTarget } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { ApiKeySheet } from "./ApiKeySheet";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { apiKeyMachinesAtom, useApiKeyMachines } from "./useApiKeyMachines";

const machinesAtom = apiKeyMachinesAtom((environmentId) =>
  serverEnvironment.apiKeyStates({ environmentId, input: {} }),
);

export function SettingsApiKeysRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { machines, recheck } = useApiKeyMachines(machinesAtom);
  const [editing, setEditing] = useState<ApiKeyTarget | "new" | null>(null);
  const adding = apiKeyForm(machines, { target: null, name: "", key: "" }, m);

  const row = (target: ApiKeyTarget, description?: string) => {
    const name = apiKeyName(target);
    const form = apiKeyForm(machines, { target, name: "", key: "" }, m);
    const summary = apiKeySummary(machines, target, m);
    return (
      <ListActionRow
        key={name}
        label={name}
        accessibilityLabel={`${form.title}, ${summary}`}
        description={description}
        meta={
          <Text
            textRole="footnote"
            className={
              apiKeyNeedsAttention(machines, target) ? "text-danger-foreground" : "text-foreground"
            }
          >
            {summary}
          </Text>
        }
        disabled={form.save.machines.length === 0}
        onPress={() => setEditing(target)}
      />
    );
  };

  return (
    <SettingsScreen
      title={gt`API keys`}
      menus={[environmentMenu]}
      refresh={{ accessibilityLabel: gt`Check again`, onPress: recheck }}
    >
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        // Each row says when its key is being checked.
        refreshControl={<RefreshControl refreshing={false} onRefresh={recheck} />}
      >
        {machines.length === 0 ? (
          <Text className="text-foreground-muted">{gt`Select a connected environment.`}</Text>
        ) : (
          <>
            <SettingsSection
              title={gt`Keys T3 Code uses`}
              footer={gt`Every T3 Code feature that needs a service uses its key from here.`}
            >
              {API_KEY_SERVICES.map((service) => row({ service }, apiKeyServiceUses(service, m)))}
            </SettingsSection>
            <SettingsSection
              title={gt`Other keys`}
              footer={gt`For experiments. When an agent asks for a secret, you can answer with one of these.`}
            >
              {otherApiKeyNames(machines).map((name) => row({ name }))}
              <ListActionRow
                icon="plus"
                label={gt`Add key`}
                disabled={adding.save.machines.length === 0}
                onPress={() => setEditing("new")}
              />
            </SettingsSection>
          </>
        )}
      </ScreenScrollView>
      {editing !== null ? (
        <ApiKeySheet
          target={editing === "new" ? null : editing}
          machines={machines}
          onSaved={recheck}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SettingsScreen>
  );
}
