import {
  buildProjectMcpServerRemovePatch,
  buildProjectOpenWaSavePatch,
  PROJECT_OPENWA_MCP_SERVER_NAME,
  readProjectOpenWaConnection,
} from "@t3tools/client-runtime/mcp-servers";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as Result from "effect/Result";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function ProjectOpenWaMcpSection({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const environment = useEnvironment(environmentId);
  const projectSettingsOverrides = useEnvironmentSettings(
    environmentId,
    (settings) => settings.projectSettingsOverrides,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const managedPolicy = environment?.serverConfig?.managedPolicy ?? undefined;
  const canEdit =
    environment?.connection.phase === "connected" &&
    environment.serverConfig !== null &&
    canWriteSettings &&
    canManageProviders &&
    !isManagedSettingPath(managedPolicy, "mcpServers") &&
    !isManagedSettingPath(managedPolicy, `mcpServers.${PROJECT_OPENWA_MCP_SERVER_NAME}`);

  const settings = { projectSettingsOverrides };
  const connection = readProjectOpenWaConnection(settings, projectId);
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const url = urlDraft ?? connection?.url ?? "";
  const validation = buildProjectOpenWaSavePatch(settings, projectId, { url, key }, messages);
  const issues = submitted && Result.isFailure(validation) ? validation.failure : {};

  const persist = (patch: ServerSettingsPatch) => {
    setSaving(true);
    updateSettings(patch, {
      onSaved: () => {
        setSaving(false);
        setKey("");
        setUrlDraft(null);
        setSubmitted(false);
      },
      onFailed: () => setSaving(false),
    });
  };

  const save = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (!canEdit || saving || Result.isFailure(validation)) return;
    persist(validation.success);
  };

  const editable = canEdit && !saving;

  return (
    <form className="flex flex-col gap-3 rounded-lg border border-border p-4" onSubmit={save}>
      <h2 className="text-sm font-medium text-foreground">{gt`OpenWA`}</h2>
      <label className="flex flex-col gap-1 text-sm text-foreground">
        {gt`MCP URL`}
        <Input
          type="url"
          value={url}
          disabled={!editable}
          spellCheck={false}
          aria-invalid={issues.url !== undefined}
          onChange={(event) => setUrlDraft(event.target.value)}
        />
        {issues.url !== undefined ? (
          <span role="alert" className="text-destructive">
            {issues.url}
          </span>
        ) : null}
      </label>
      <label className="flex flex-col gap-1 text-sm text-foreground">
        {gt`Access key`}
        <Input
          type="password"
          autoComplete="off"
          value={key}
          disabled={!editable}
          placeholder={connection?.keyStored ? gt`Stored secret (leave blank to keep)` : undefined}
          spellCheck={false}
          aria-invalid={issues.key !== undefined}
          onChange={(event) => setKey(event.target.value)}
        />
        {issues.key !== undefined ? (
          <span role="alert" className="text-destructive">
            {issues.key}
          </span>
        ) : null}
      </label>
      {canEdit ? (
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={saving}>
            {gt`Save`}
          </Button>
          {connection ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() =>
                persist(
                  buildProjectMcpServerRemovePatch(
                    settings,
                    projectId,
                    PROJECT_OPENWA_MCP_SERVER_NAME,
                  ),
                )
              }
            >
              {gt`Remove`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
