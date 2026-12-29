import {
  buildEnvironmentMcpServerAvailabilityPatch,
  buildEnvironmentMcpServerRemovePatch,
  buildEnvironmentMcpServerSavePatch,
  buildProjectMcpServerAvailabilityPatch,
  buildProjectMcpServerRemovePatch,
  buildProjectMcpServerSavePatch,
  listScopedMcpServers,
  resolveMcpServerSettingsLink,
  type ScopedMcpServerRow,
} from "@t3tools/client-runtime/mcp-servers";
import {
  type McpServerAvailabilityMode,
  mcpServerTransportSummary,
  type McpServerConfig,
  type McpServerName,
  type McpServerOAuthStatusEntry,
  resolveMcpServerAvailability,
} from "@t3tools/contracts/agentTools";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  PlusIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { part, plural, T, useGT, Var } from "gt-react";

import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { McpServerSettingsDialog } from "./McpServerSettingsDialog";
import { McpServerOAuthDialog } from "./McpServerOAuthDialog";
import {
  classifyProviderEnvironmentAccess,
  resolveRemoteOperateAccess,
} from "@t3tools/client-runtime/provider-instance-settings";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function McpServersSettingsPanel() {
  const setting = useSearchableSetting();
  const { scope, environment, target } = useSettingsScope();
  const connected = environment?.connection.phase === "connected";
  const projectId =
    scope.kind === "project" || scope.kind === "checkout" ? (target?.projectId ?? null) : null;
  const projectLabel = scope.kind === "project" || scope.kind === "checkout" ? scope.label : null;

  return (
    <SettingsPageContainer>
      {connected && environment !== null ? (
        <EnvironmentMcpServers
          key={`${environment.environmentId}:${projectId ?? "env"}`}
          environment={environment}
          projectId={projectId}
          projectLabel={projectLabel}
        />
      ) : (
        <SettingsSection {...setting("mcp-servers")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to view and manage its MCP servers.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentMcpServers({
  environment,
  projectId,
  projectLabel,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
  readonly projectLabel: string | null;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = environment.environmentId;
  const sessionState = useEnvironmentSessionState(environmentId);
  const providerAccess = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess: resolveRemoteOperateAccess({
      session: sessionState.data,
      isPending: sessionState.isPending,
      hasError: sessionState.hasError,
    }),
  });
  const canManageServers = providerAccess.kind === "editable";
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const mcpServers = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const projectSettingsOverrides = useEnvironmentSettings(
    environmentId,
    (settings) => settings.projectSettingsOverrides,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const disconnectOAuth = useAtomCommand(serverEnvironment.mcpOAuthDisconnect, "MCP OAuth");
  const oauthStatusQuery = useEnvironmentQuery(
    serverEnvironment.mcpOAuthStatus({
      environmentId,
      input: projectId === null ? {} : { projectId },
    }),
  );
  const oauthByServer = new Map(
    (oauthStatusQuery.data?.servers ?? []).map((entry) => [entry.name, entry] as const),
  );
  const managedPolicy = environment.serverConfig?.managedPolicy ?? undefined;

  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  const settingsSlice = { mcpServers, projectSettingsOverrides };
  const rows = listScopedMcpServers(settingsSlice, projectId);
  const existingNames = new Set<string>(
    projectId === null
      ? Object.keys(mcpServers)
      : [
          ...Object.keys(mcpServers),
          ...Object.keys(projectSettingsOverrides[projectId]?.mcpServers ?? {}),
        ],
  );

  const [selectedServerName, setSelectedServerName] = useState<McpServerName | null>(null);
  const [dialog, setDialog] = useState<
    | null
    | { readonly mode: "add" }
    | {
        readonly mode: "edit";
        readonly name: McpServerName;
        readonly config: McpServerConfig;
        readonly lockName: boolean;
      }
  >(null);
  const [connecting, setConnecting] = useState<{
    readonly name: McpServerName;
    readonly connectedAtBefore: string | null;
  } | null>(null);

  const scopeLabel = projectLabel ?? environment.label;
  const sectionLocked = isManagedSettingPath(managedPolicy, "mcpServers");
  const selectedRow =
    selectedServerName === null
      ? null
      : (rows.find((row) => row.name === selectedServerName) ?? null);

  const handleAvailabilityChange = (
    row: ScopedMcpServerRow,
    availability: McpServerAvailabilityMode,
  ) => {
    if (projectId === null) {
      updateSettings(
        buildEnvironmentMcpServerAvailabilityPatch(row.name, row.config, availability),
      );
    } else {
      updateSettings(
        buildProjectMcpServerAvailabilityPatch(settingsSlice, projectId, row.name, availability),
      );
    }
  };

  const handleSave = (
    entry: { readonly name: McpServerName; readonly config: McpServerConfig },
    originalName?: McpServerName,
  ) => {
    if (projectId === null) {
      updateSettings(buildEnvironmentMcpServerSavePatch(entry, originalName));
    } else {
      updateSettings(buildProjectMcpServerSavePatch(settingsSlice, projectId, entry, originalName));
    }
    if (selectedServerName !== null && originalName === selectedServerName) {
      setSelectedServerName(entry.name);
    }
  };

  const handleRemove = (name: McpServerName) => {
    if (projectId === null) {
      updateSettings(buildEnvironmentMcpServerRemovePatch(name));
      if (selectedServerName === name) setSelectedServerName(null);
    } else {
      updateSettings(buildProjectMcpServerRemovePatch(settingsSlice, projectId, name));
      const row = rows.find((item) => item.name === name);
      if (selectedServerName === name && row?.source === "project") {
        setSelectedServerName(null);
      }
    }
  };

  const handleDisconnectOAuth = async (name: McpServerName) => {
    await disconnectOAuth({
      environmentId,
      input: projectId === null ? { name } : { name, projectId },
    });
    oauthStatusQuery.refresh();
  };

  const rowPermissions = (row: ScopedMcpServerRow) => {
    const entryLocked =
      sectionLocked ||
      isManagedSettingPath(managedPolicy, `mcpServers.${row.name}`) ||
      isManagedSettingPath(managedPolicy, `mcpServers.${row.name}.enabled`);
    const canToggleRow =
      !entryLocked &&
      (projectId === null
        ? canManageServers
        : row.overridesTransport
          ? canManageServers
          : canWriteSettings);
    const canEditRow = !entryLocked && canManageServers;
    const canResetOverride =
      projectId !== null &&
      row.source === "overridden" &&
      !entryLocked &&
      (row.overridesTransport ? canManageServers : canWriteSettings);
    const canRemoveRow =
      !entryLocked && canManageServers && (projectId === null || row.source === "project");
    return { entryLocked, canToggleRow, canEditRow, canResetOverride, canRemoveRow };
  };

  return (
    <>
      {selectedRow !== null ? (
        <McpServerDetailView
          row={selectedRow}
          environmentLabel={environment.label}
          projectId={projectId}
          scopeLabel={scopeLabel}
          oauthStatus={
            selectedRow.config.transport.type === "http"
              ? oauthByServer.get(selectedRow.name)
              : undefined
          }
          oauthStatusPending={oauthStatusQuery.isPending}
          canManageServers={canManageServers}
          permissions={rowPermissions(selectedRow)}
          onBack={() => setSelectedServerName(null)}
          onAvailabilityChange={(availability) =>
            handleAvailabilityChange(selectedRow, availability)
          }
          onEdit={() =>
            setDialog({
              mode: "edit",
              name: selectedRow.name,
              config: selectedRow.config,
              lockName: projectId !== null && selectedRow.source !== "project",
            })
          }
          onConnect={() => {
            if (oauthStatusQuery.isPending) return;
            if (oauthStatusQuery.error !== null) oauthStatusQuery.refresh();
            setConnecting({
              name: selectedRow.name,
              connectedAtBefore: oauthByServer.get(selectedRow.name)?.connectedAt ?? null,
            });
          }}
          onOpenSettingsUrl={(url) => {
            void openInSystemBrowser(url).catch((error: unknown) => {
              toastManager.add({
                type: "error",
                title: gt`Could not open settings page`,
                description:
                  error instanceof Error ? error.message : gt`Check that the server is reachable.`,
              });
            });
          }}
          onDisconnect={() => void handleDisconnectOAuth(selectedRow.name)}
          onResetOverride={() => handleRemove(selectedRow.name)}
          onRemove={() => handleRemove(selectedRow.name)}
        />
      ) : (
        <SettingsSection
          {...setting("mcp-servers")}
          headerAction={
            canManageServers && !sectionLocked ? (
              <Button size="xs" variant="outline" onClick={() => setDialog({ mode: "add" })}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add server</T>
              </Button>
            ) : null
          }
        >
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            {projectLabel !== null
              ? gt`MCP servers applied to agent sessions in ${{ project: projectLabel }} on ${{ environment: environment.label }}. Select a server to manage its settings, sign-in, and links.`
              : gt`MCP servers injected into every agent session on ${{ environment: environment.label }}. Select a server to manage its settings, sign-in, and links.`}
          </p>
          {!canManageServers ? (
            <p className="px-4 pt-3 text-xs text-muted-foreground">
              {projectId !== null && canWriteSettings ? (
                <T>
                  You can toggle inherited servers for this project, but adding or editing MCP
                  server definitions requires provider management access.
                </T>
              ) : (
                <T>This session can view MCP servers but cannot change them.</T>
              )}
            </p>
          ) : null}

          {rows.length === 0 ? (
            <SettingsRow
              title={gt`No MCP servers configured.`}
              description={gt`Add an HTTP or stdio MCP server to make its tools available to agents on this environment.`}
            />
          ) : (
            rows.map((row) => {
              const { canToggleRow } = rowPermissions(row);
              const availability = resolveMcpServerAvailability(row.config);
              const summary = mcpServerTransportSummary(row.config.transport);
              const isHttp = row.config.transport.type === "http";
              const oauthStatus = isHttp ? oauthByServer.get(row.name) : undefined;
              const oauthConnected = oauthStatus?.connected === true;
              const oauthNeedsReauth = oauthStatus?.needsReauth === true;
              const settingsLink = resolveMcpServerSettingsLink(row.name, row.config);
              const isMemoryEngine = row.name === "honcho" || row.name === "lobu";
              const isOpenWaProject = projectId !== null && row.name === "openwa";

              return (
                <SettingsRow
                  key={row.name}
                  title={
                    <button
                      type="button"
                      className="flex min-w-0 cursor-pointer flex-wrap items-center gap-1.5 text-left hover:underline"
                      onClick={() => setSelectedServerName(row.name)}
                    >
                      <span className="min-w-0 font-mono text-sm wrap-anywhere">{row.name}</span>
                      <Badge variant="outline" size="sm">
                        {isHttp ? "HTTP" : "stdio"}
                      </Badge>
                      {isMemoryEngine ? (
                        <Badge variant="secondary" size="sm">
                          <T>Memory</T>
                        </Badge>
                      ) : null}
                      {isOpenWaProject ? (
                        <Badge variant="secondary" size="sm">
                          <T>WhatsApp</T>
                        </Badge>
                      ) : null}
                      {availability === "on-demand" ? (
                        <Badge variant="secondary" size="sm">
                          <T>On demand</T>
                        </Badge>
                      ) : null}
                      {oauthConnected ? (
                        <Badge variant="success" size="sm">
                          <T>Connected</T>
                        </Badge>
                      ) : oauthNeedsReauth ? (
                        <Badge variant="warning" size="sm">
                          <T>Reconnect required</T>
                        </Badge>
                      ) : null}
                      {row.source === "project" ? (
                        <Badge variant="secondary" size="sm">
                          <T>Project</T>
                        </Badge>
                      ) : null}
                      {row.source === "overridden" ? (
                        <Badge variant="info" size="sm">
                          <T>Overridden</T>
                        </Badge>
                      ) : null}
                    </button>
                  }
                  description={
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="max-w-full truncate font-mono text-xs">{summary}</span>
                      {settingsLink !== null ? (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          <T>· Settings page</T>
                        </span>
                      ) : null}
                      {isOpenWaProject ? (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          <T>· Configured in project dashboard</T>
                        </span>
                      ) : null}
                    </span>
                  }
                  control={
                    <div className="flex items-center gap-2">
                      {isMemoryEngine ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void navigate({ to: "/settings/memory" })}
                        >
                          <T>Memory</T>
                        </Button>
                      ) : null}
                      <Select
                        value={availability}
                        disabled={!canToggleRow}
                        onValueChange={(value) => {
                          if (value === "always" || value === "on-demand" || value === "off") {
                            handleAvailabilityChange(row, value);
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          className="w-32"
                          aria-label={gt`Availability for ${{ name: row.name }}`}
                        >
                          <SelectValue>
                            {availability === "always"
                              ? gt`Always`
                              : availability === "on-demand"
                                ? gt`On demand`
                                : gt`Off`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="always">{gt`Always`}</SelectItem>
                          <SelectItem value="on-demand">{gt`On demand`}</SelectItem>
                          <SelectItem value="off">{gt`Off`}</SelectItem>
                        </SelectPopup>
                      </Select>
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={gt`Configure ${{ name: row.name }}`}
                        onClick={() => setSelectedServerName(row.name)}
                      >
                        <T>Settings</T>
                        <ChevronRightIcon className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  }
                />
              );
            })
          )}
        </SettingsSection>
      )}

      {dialog !== null ? (
        <McpServerSettingsDialog
          scopeLabel={scopeLabel}
          existingNames={existingNames}
          existing={
            dialog.mode === "edit" ? { name: dialog.name, config: dialog.config } : undefined
          }
          lockName={dialog.mode === "edit" ? dialog.lockName : false}
          onSave={handleSave}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {connecting !== null ? (
        <McpServerOAuthDialog
          environmentId={environmentId}
          environmentLabel={environment.label}
          projectId={projectId}
          serverName={connecting.name}
          connectedAtBefore={connecting.connectedAtBefore}
          currentConnectedAt={oauthByServer.get(connecting.name)?.connectedAt ?? null}
          onRefreshStatus={oauthStatusQuery.refresh}
          onClose={() => setConnecting(null)}
        />
      ) : null}
    </>
  );
}

function McpServerDetailView({
  row,
  environmentLabel,
  projectId,
  scopeLabel,
  oauthStatus,
  oauthStatusPending,
  canManageServers,
  permissions,
  onBack,
  onAvailabilityChange,
  onEdit,
  onConnect,
  onOpenSettingsUrl,
  onDisconnect,
  onResetOverride,
  onRemove,
}: {
  readonly row: ScopedMcpServerRow;
  readonly environmentLabel: string;
  readonly projectId: ProjectId | null;
  readonly scopeLabel: string;
  readonly oauthStatus: McpServerOAuthStatusEntry | undefined;
  readonly oauthStatusPending: boolean;
  readonly canManageServers: boolean;
  readonly permissions: {
    readonly entryLocked: boolean;
    readonly canToggleRow: boolean;
    readonly canEditRow: boolean;
    readonly canResetOverride: boolean;
    readonly canRemoveRow: boolean;
  };
  readonly onBack: () => void;
  readonly onAvailabilityChange: (availability: McpServerAvailabilityMode) => void;
  readonly onEdit: () => void;
  readonly onConnect: () => void;
  readonly onOpenSettingsUrl: (url: string) => void;
  readonly onDisconnect: () => void;
  readonly onResetOverride: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const isHttp = row.config.transport.type === "http";
  const availability = resolveMcpServerAvailability(row.config);
  const summary = mcpServerTransportSummary(row.config.transport);
  const hasManualAuthHeader =
    row.config.transport.type === "http" &&
    row.config.transport.headers.some(
      (header) => header.name.trim().toLowerCase() === "authorization",
    );
  const oauthConnected = oauthStatus?.connected === true;
  const oauthNeedsReauth = oauthStatus?.needsReauth === true;
  const canManageOAuth =
    isHttp && !hasManualAuthHeader && !permissions.entryLocked && canManageServers;
  const settingsLink = resolveMcpServerSettingsLink(row.name, row.config);

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="xs" variant="ghost" onClick={onBack}>
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            <T>MCP servers</T>
          </Button>
          <span className="text-muted-foreground">/</span>
          <span className="min-w-0 font-mono text-sm font-medium text-foreground wrap-anywhere">
            {row.name}
          </span>
          <Badge variant="outline" size="sm">
            {isHttp ? "HTTP" : "stdio"}
          </Badge>
          {oauthConnected ? (
            <Badge variant="success" size="sm">
              <T>Connected</T>
            </Badge>
          ) : oauthNeedsReauth ? (
            <Badge variant="warning" size="sm">
              <T>Reconnect required</T>
            </Badge>
          ) : null}
          {row.source === "project" ? (
            <Badge variant="secondary" size="sm">
              <T>Project</T>
            </Badge>
          ) : null}
          {row.source === "overridden" ? (
            <Badge variant="info" size="sm">
              <T>Overridden</T>
            </Badge>
          ) : null}
        </div>
      </div>

      <SettingsSection title={gt`Status`}>
        <SettingsRow
          title={gt`Availability`}
          description={gt`Always attaches ${{ name: row.name }} to every session on ${{ scope: scopeLabel }}. On demand lets agents discover and call its tools when needed without loading it up front.`}
          control={
            <Select
              value={availability}
              disabled={!permissions.canToggleRow}
              onValueChange={(value) => {
                if (value === "always" || value === "on-demand" || value === "off") {
                  onAvailabilityChange(value);
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-36"
                aria-label={gt`Availability for ${{ name: row.name }}`}
              >
                <SelectValue>
                  {availability === "always"
                    ? gt`Always`
                    : availability === "on-demand"
                      ? gt`On demand`
                      : gt`Off`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="always">{gt`Always`}</SelectItem>
                <SelectItem value="on-demand">{gt`On demand`}</SelectItem>
                <SelectItem value="off">{gt`Off`}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        {permissions.canResetOverride ? (
          <SettingsRow
            title={gt`Project override`}
            description={gt`This project overrides the environment setting for ${{ name: row.name }}.`}
            control={
              <Button size="xs" variant="outline" onClick={onResetOverride}>
                <T>Reset</T>
              </Button>
            }
          />
        ) : null}
      </SettingsSection>

      {settingsLink !== null ? (
        <SettingsSection title={gt`Settings page`}>
          <SettingsRow
            title={settingsLink.label ?? gt`Open server dashboard`}
            description={<span className="font-mono text-xs break-all">{settingsLink.url}</span>}
            control={
              <div className="flex items-center gap-1.5">
                <Button size="xs" variant="ghost" onClick={() => copyToClipboard(settingsLink.url)}>
                  {isCopied ? (
                    <CheckIcon className="size-3.5" aria-hidden />
                  ) : (
                    <CopyIcon className="size-3.5" aria-hidden />
                  )}
                  <T>Copy URL</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onOpenSettingsUrl(settingsLink.url)}
                >
                  <ExternalLinkIcon className="size-3.5" aria-hidden />
                  <T>Open</T>
                </Button>
              </div>
            }
          />
        </SettingsSection>
      ) : null}

      {isHttp && !hasManualAuthHeader ? (
        <SettingsSection title={gt`Account`}>
          <SettingsRow
            title={
              oauthConnected ? (
                <span className="flex items-center gap-2">
                  <span>
                    <T>Connected to T3 Code</T>
                  </span>
                  <Badge variant="success" size="sm">
                    <T>Shared</T>
                  </Badge>
                </span>
              ) : oauthNeedsReauth ? (
                <span className="flex items-center gap-2">
                  <span>
                    <T>Session expired</T>
                  </span>
                  <Badge variant="warning" size="sm">
                    <T>Reconnect required</T>
                  </Badge>
                </span>
              ) : (
                gt`Not connected`
              )
            }
            description={
              oauthConnected
                ? oauthStatus?.scope
                  ? gt`Shared across every provider on ${{ environment: environmentLabel }}. Scopes: ${{ scopes: oauthStatus.scope }}.`
                  : gt`Shared across every provider on ${{ environment: environmentLabel }}.`
                : oauthNeedsReauth
                  ? gt`Your saved OAuth token expired or was revoked. Reconnect to keep sharing this server across providers on ${{ environment: environmentLabel }}.`
                  : gt`Sign in once on ${{ environment: environmentLabel }} so every provider (Claude, Codex, Antigravity, and others) shares this MCP connection.`
            }
            control={
              canManageOAuth ? (
                oauthConnected || oauthNeedsReauth ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={oauthStatusPending}
                      onClick={onConnect}
                    >
                      <T>Reconnect</T>
                    </Button>
                    <DisconnectMcpOAuthButton
                      name={row.name}
                      scopeLabel={scopeLabel}
                      onConfirm={onDisconnect}
                    />
                  </div>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={oauthStatusPending}
                    onClick={onConnect}
                  >
                    <T>Connect</T>
                  </Button>
                )
              ) : null
            }
          />
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={gt`Configuration`}
        headerAction={
          permissions.canEditRow ? (
            <Button size="xs" variant="outline" onClick={onEdit}>
              {projectId !== null && row.source === "environment" ? <T>Override</T> : <T>Edit</T>}
            </Button>
          ) : null
        }
      >
        <SettingsRow
          title={isHttp ? "URL" : gt`Command`}
          description={<span className="font-mono text-xs break-all">{summary}</span>}
        />
        {row.config.transport.type === "http" ? (
          <>
            <SettingsRow
              title={gt`Headers`}
              description={
                row.config.transport.headers.length === 0
                  ? gt`None`
                  : gt`${plural(
                      { count: row.config.transport.headers.length },
                      {
                        one: part`${{ count: row.config.transport.headers.length }} header`,
                        other: part`${{ count: row.config.transport.headers.length }} headers`,
                      },
                    )}: ${{
                      headers: row.config.transport.headers
                        .map((header) =>
                          header.sensitive ? `${header.name} (${gt`secret`})` : header.name,
                        )
                        .join(", "),
                    }}`
              }
            />
            {row.config.transport.oauth !== undefined ? (
              <SettingsRow
                title={gt`Custom OAuth client`}
                description={
                  <span className="font-mono text-xs">{row.config.transport.oauth.clientId}</span>
                }
              />
            ) : null}
          </>
        ) : (
          <SettingsRow
            title={gt`Environment variables`}
            description={
              row.config.transport.env.length === 0
                ? gt`None`
                : gt`${plural(
                    { count: row.config.transport.env.length },
                    {
                      one: part`${{ count: row.config.transport.env.length }} env var`,
                      other: part`${{ count: row.config.transport.env.length }} env vars`,
                    },
                  )}: ${{
                    variables: row.config.transport.env
                      .map((variable) =>
                        variable.sensitive ? `${variable.name} (${gt`secret`})` : variable.name,
                      )
                      .join(", "),
                  }}`
            }
          />
        )}
        <SettingsRow
          title={gt`Settings URL`}
          description={
            row.config.settingsUrl ? (
              <span className="font-mono text-xs break-all">{row.config.settingsUrl}</span>
            ) : settingsLink !== null ? (
              gt`Detected automatically (${{ url: settingsLink.url }})`
            ) : (
              gt`Not set`
            )
          }
        />
      </SettingsSection>

      {permissions.canRemoveRow ? (
        <SettingsSection title={gt`Danger zone`}>
          <SettingsRow
            title={gt`Remove server`}
            description={gt`Remove ${{ name: row.name }} from ${{ scope: scopeLabel }} and delete any stored secrets or OAuth tokens for it.`}
            control={
              <RemoveMcpServerButton name={row.name} scopeLabel={scopeLabel} onConfirm={onRemove} />
            }
          />
        </SettingsSection>
      ) : null}
    </div>
  );
}

function DisconnectMcpOAuthButton({
  name,
  scopeLabel,
  onConfirm,
}: {
  readonly name: McpServerName;
  readonly scopeLabel: string;
  readonly onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        <T>Disconnect</T>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Disconnect <Var>{name}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes the shared T3 Code sign-in for <Var>{name}</Var> on{" "}
                <Var>{scopeLabel}</Var>.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              <T>Disconnect</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function RemoveMcpServerButton({
  name,
  scopeLabel,
  onConfirm,
}: {
  readonly name: McpServerName;
  readonly scopeLabel: string;
  readonly onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button size="xs" variant="destructive-outline" onClick={() => setOpen(true)}>
        <T>Remove</T>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{name}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes the MCP server from <Var>{scopeLabel}</Var> and deletes any stored
                secrets for it.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                onConfirm();
                setOpen(false);
              }}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
