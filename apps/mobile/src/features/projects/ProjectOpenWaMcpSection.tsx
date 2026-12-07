import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildProjectMcpServerRemovePatch,
  buildProjectOpenWaSavePatch,
  PROJECT_OPENWA_MCP_SERVER_NAME,
  projectOpenWaCanEdit,
  readProjectOpenWaConnection,
} from "@t3tools/client-runtime/mcp-servers";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProjectId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Result from "effect/Result";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView, View } from "react-native";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListSection } from "../../components/ui/ListSection";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { Sheet } from "../../components/ui/Sheet";
import { m } from "../../i18n/messages";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function useProjectOpenWa(environmentId: EnvironmentId, projectId: ProjectId) {
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const serverConfig = environment?.serverConfig ?? null;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const managedPolicy = serverConfig?.managedPolicy;
  const settings = {
    projectSettingsOverrides: serverConfig?.settings.projectSettingsOverrides ?? {},
  };
  return {
    settings,
    connection: readProjectOpenWaConnection(settings, projectId),
    canEdit: projectOpenWaCanEdit({
      connected: environment?.connection.phase === "connected" && serverConfig !== null,
      canWriteSettings,
      canManageProviders,
      managedPolicy,
    }),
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
  const { settings, connection, canEdit } = useProjectOpenWa(environmentId, projectId);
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

  return (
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
  );
}

export function ProjectOpenWaMcpSection({
  environmentId,
  projectId,
  embedded = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const form = <ProjectOpenWaMcpForm environmentId={environmentId} projectId={projectId} />;
  return embedded ? form : <ListSection title={gt`OpenWA`}>{form}</ListSection>;
}

/** Android opens this from the project conversation slot. The WebView stays on screen. */
export function ProjectOpenWaMcpSheet({
  environmentId,
  projectId,
  open,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  if (!open) return null;
  return (
    <Sheet title={gt`OpenWA`} dismissDisabled={pending} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="pt-2 pb-8"
      >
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
