import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildProjectMcpServerRemovePatch,
  buildProjectOpenWaSavePatch,
  PROJECT_OPENWA_MCP_SERVER_NAME,
  readProjectOpenWaConnection,
} from "@t3tools/client-runtime/mcp-servers";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import * as Result from "effect/Result";
import { useNavigation } from "@react-navigation/native";
import { mSource as m, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView, View } from "react-native";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { Sheet } from "../../components/ui/Sheet";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openSettings } from "../settings/settings-navigation";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";

function useProjectOpenWa(environmentId: EnvironmentId, projectId: ProjectId) {
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const serverConfig = environment?.serverConfig ?? null;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const managedPolicy = serverConfig?.managedPolicy;
  const settings = {
    projectSettingsOverrides: serverConfig?.settings.projectSettingsOverrides ?? {},
  };
  const phase = environment?.connection.phase;
  return {
    settings,
    loaded: serverConfig !== null,
    waiting: phase === "connected" || phase === "connecting" || phase === "reconnecting",
    connection: readProjectOpenWaConnection(settings, projectId),
    canEdit:
      phase === "connected" &&
      serverConfig !== null &&
      canWriteSettings &&
      canManageProviders &&
      !isManagedSettingPath(managedPolicy, "mcpServers") &&
      !isManagedSettingPath(managedPolicy, `mcpServers.${PROJECT_OPENWA_MCP_SERVER_NAME}`),
  };
}

function ProjectOpenWaMcpForm({
  environmentId,
  projectId,
  onDone,
  onPendingChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onDone?: () => void;
  readonly onPendingChange?: (pending: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { settings, loaded, waiting, connection, canEdit } = useProjectOpenWa(
    environmentId,
    projectId,
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const url = urlDraft ?? connection?.url ?? "";
  const validation = buildProjectOpenWaSavePatch(settings, projectId, { url, key }, messages);
  const issues = submitted && Result.isFailure(validation) ? validation.failure : {};

  async function persist(patch: ServerSettingsPatch) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    onPendingChange?.(true);
    setSaveError(null);
    const result = await update({ environmentId, input: { patch } });
    pendingRef.current = false;
    setPending(false);
    onPendingChange?.(false);
    if (result._tag === "Success") {
      setKey("");
      setUrlDraft(null);
      setSubmitted(false);
      onDone?.();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setSaveError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : gt`Could not save MCP server settings.`,
      );
    }
  }

  function save(latestKey: string) {
    setKey(latestKey);
    setSubmitted(true);
    const patch = buildProjectOpenWaSavePatch(
      settings,
      projectId,
      { url, key: latestKey },
      messages,
    );
    if (canEdit && Result.isSuccess(patch)) void persist(patch.success);
  }

  const editable = canEdit && !pending;

  // Without the server's settings, empty fields would read as "nothing saved".
  if (!loaded) {
    return (
      <ListSection title={gt`OpenWA`}>
        <AppText className="px-4 py-3 text-sm text-foreground-muted">
          {waiting
            ? gt`Loading this project's settings…`
            : gt`Connect to this environment to see this project's settings.`}
        </AppText>
      </ListSection>
    );
  }

  return (
    <ListSection
      title={gt`OpenWA`}
      footer={
        connection === null
          ? gt`Not set up for this project.`
          : connection.keyStored
            ? gt`Access key stored.`
            : gt`No access key stored.`
      }
    >
      <View className="gap-3 px-4 py-3">
        <AppTextInput
          accessibilityLabel={gt`MCP URL`}
          placeholder={gt`MCP URL`}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          editable={editable}
          value={url}
          onChangeText={setUrlDraft}
        />
        {issues.url !== undefined ? (
          <AppText accessibilityRole="alert" className="text-xs text-danger-foreground">
            {issues.url}
          </AppText>
        ) : null}
        <SecretTextInput
          accessibilityLabel={gt`Access key`}
          placeholder={
            connection?.keyStored ? gt`Stored secret (leave blank to keep)` : gt`Access key`
          }
          value={key}
          onChangeText={setKey}
          onSubmitEditing={save}
          editable={editable}
        />
        {issues.key !== undefined ? (
          <AppText accessibilityRole="alert" className="text-xs text-danger-foreground">
            {issues.key}
          </AppText>
        ) : null}
        {saveError !== null ? (
          <AppText accessibilityRole="alert" className="text-xs text-danger-foreground">
            {saveError}
          </AppText>
        ) : null}
        {canEdit ? (
          <View className="flex-row flex-wrap justify-end gap-2">
            {connection ? (
              <Button
                label={gt`Remove`}
                tone="danger"
                size="compact"
                disabled={pending}
                onPress={() =>
                  void persist(
                    buildProjectMcpServerRemovePatch(
                      settings,
                      projectId,
                      PROJECT_OPENWA_MCP_SERVER_NAME,
                    ),
                  )
                }
              />
            ) : null}
            <Button
              label={gt`Save`}
              tone="primary"
              size="compact"
              loading={pending}
              onPress={() => save(key)}
            />
          </View>
        ) : null}
      </View>
    </ListSection>
  );
}

function ProjectSettingsLink({
  environmentId,
  projectId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { projectGroups, selectProject } = useSettingsEnvironmentFilter();
  const group = projectGroups.find((entry) =>
    entry.members.some(
      (member) => member.project.environmentId === environmentId && member.project.id === projectId,
    ),
  );
  return (
    <ListSection>
      <ListActionRow
        label={gt`Project settings`}
        icon="gearshape"
        onPress={() => {
          onClose();
          openSettings(navigation, "SettingsProjectOverview");
          selectProject(group?.key ?? null);
        }}
      />
    </ListSection>
  );
}

export type ProjectTopicActions = {
  readonly canOrganize: boolean;
  readonly organizing: boolean;
  readonly onOrganize: () => void;
  readonly canExpandAll: boolean;
  readonly canCollapseAll: boolean;
  readonly onExpandAll: () => void;
  readonly onCollapseAll: () => void;
};

export function ProjectSettingsSheet({
  environmentId,
  projectId,
  open,
  onClose,
  usage,
  topics,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly usage?: { readonly enabled: boolean; readonly onToggle: () => void };
  readonly topics?: ProjectTopicActions;
}) {
  const gt = useGT();
  const labels = projectDashboardLabels(useMessages());
  const [pending, setPending] = useState(false);
  if (!open) return null;
  return (
    <Sheet title={gt`Project settings`} dismissDisabled={pending} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-4 pt-2 pb-8"
      >
        {usage ? (
          <ListSection>
            <ListToggleRow
              label={gt`Show tokens and cost`}
              description={gt`Hidden by default`}
              value={usage.enabled}
              onValueChange={() => usage.onToggle()}
            />
          </ListSection>
        ) : null}
        {topics ? (
          <ListSection>
            {topics.canOrganize ? (
              <ListActionRow
                label={topics.organizing ? labels.organizingTopics : labels.organizeTopics}
                loading={topics.organizing}
                onPress={topics.onOrganize}
              />
            ) : null}
            <ListActionRow
              label={labels.expandAllTopics}
              disabled={!topics.canExpandAll}
              onPress={topics.onExpandAll}
            />
            <ListActionRow
              label={labels.collapseAllTopics}
              disabled={!topics.canCollapseAll}
              onPress={topics.onCollapseAll}
            />
          </ListSection>
        ) : null}
        <ProjectSettingsLink
          environmentId={environmentId}
          projectId={projectId}
          onClose={onClose}
        />
        <ProjectOpenWaMcpForm
          environmentId={environmentId}
          projectId={projectId}
          onPendingChange={setPending}
          onDone={onClose}
        />
      </ScrollView>
    </Sheet>
  );
}
