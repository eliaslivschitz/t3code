import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildEnvironmentMcpServerAvailabilityPatch,
  buildEnvironmentMcpServerRemovePatch,
  buildEnvironmentMcpServerSavePatch,
  buildProjectMcpServerAvailabilityPatch,
  buildProjectMcpServerRemovePatch,
  buildProjectMcpServerSavePatch,
  createMcpVariableDraft,
  type McpServerVariableDraft,
  draftFromMcpServer,
  emptyMcpServerDraft,
  listScopedMcpServers,
  mcpServerFromDraft,
  resolveMcpServerSettingsLink,
  type McpServerDraft,
} from "@t3tools/client-runtime/mcp-servers";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  mcpServerTransportSummary,
  resolveMcpServerAvailability,
  type McpServerAvailabilityMode,
  type McpServerConfig,
  type McpServerName,
} from "@t3tools/contracts/agentTools";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { isLoopbackHost } from "@t3tools/shared/preview";
import * as Result from "effect/Result";
import { mSource as m, T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { resolveMobileSettingsTargets } from "./settings-scoped-server";

type McpServerEntry = { readonly name: McpServerName; readonly config: McpServerConfig };

/** Rows and patches for one environment, or for one project's overrides of it. */
function mcpServerScope(settings: ServerSettings, projectId: ProjectId | null) {
  return {
    rows: listScopedMcpServers(settings, projectId),
    existingNames: new Set<string>([
      ...Object.keys(settings.mcpServers),
      ...Object.keys(
        projectId === null ? {} : (settings.projectSettingsOverrides[projectId]?.mcpServers ?? {}),
      ),
    ]),
    savePatch: (entry: McpServerEntry, originalName?: McpServerName) =>
      projectId === null
        ? buildEnvironmentMcpServerSavePatch(entry, originalName)
        : buildProjectMcpServerSavePatch(settings, projectId, entry, originalName),
    removePatch: (name: McpServerName) =>
      projectId === null
        ? buildEnvironmentMcpServerRemovePatch(name)
        : buildProjectMcpServerRemovePatch(settings, projectId, name),
    availabilityPatch: (
      name: McpServerName,
      config: McpServerConfig,
      availability: McpServerAvailabilityMode,
    ) =>
      projectId === null
        ? buildEnvironmentMcpServerAvailabilityPatch(name, config, availability)
        : buildProjectMcpServerAvailabilityPatch(settings, projectId, name, availability),
  };
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function useMcpServerMutation(environmentId: EnvironmentId) {
  const gt = useGT();
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: ServerSettingsPatch) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const result = await update({
      environmentId,
      input: { patch },
    });
    pendingRef.current = false;
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : gt`Could not save MCP server settings.`,
      );
    }
    return false;
  }

  return { save, pending, error, setError };
}

export function SettingsMcpServersRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    selectedProjectKey === null
      ? null
      : (selectedProject?.members.map((member) => member.project) ?? []),
  );
  const permittedEnvironments = useEnvironmentsWithScope(selectedTargets, AuthProvidersManageScope);
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`MCP servers`} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {targets.length === 0 ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          targets.map(({ environment, projectId }) => (
            <EnvironmentMcpSection
              key={`${environment.environmentId}:${projectId ?? "env"}`}
              environment={environment}
              projectId={projectId}
              projectLabel={projectId === null ? null : (selectedProject?.label ?? null)}
              canManage={permittedEnvironments.has(environment.environmentId)}
              canWriteSettings={writableEnvironments.has(environment.environmentId)}
            />
          ))
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function EnvironmentMcpSection({
  environment,
  projectId,
  projectLabel,
  canManage,
  canWriteSettings,
}: {
  readonly environment: SettingsTarget;
  readonly projectId: ProjectId | null;
  readonly projectLabel: string | null;
  readonly canManage: boolean;
  readonly canWriteSettings: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const [adding, setAdding] = useState(false);
  const managedPolicy = environment.serverConfig.managedPolicy;
  const scope = mcpServerScope(environment.serverConfig.settings, projectId);
  const rows = scope.rows;
  const sectionLocked = isManagedSettingPath(managedPolicy, "mcpServers");
  const oauthStatusQuery = useEnvironmentQuery(
    serverEnvironment.mcpOAuthStatus({
      environmentId: environment.environmentId,
      input: projectId === null ? {} : { projectId },
    }),
  );
  const oauthByServer = new Map(
    (oauthStatusQuery.data?.servers ?? []).map((entry) => [entry.name, entry] as const),
  );

  return (
    <SettingsSection
      title={projectLabel === null ? environment.label : `${projectLabel} · ${environment.label}`}
    >
      {!canManage ? (
        <View className="gap-1 p-4">
          <Text className="text-base text-foreground">
            <T>Limited permissions</T>
          </Text>
          <Text className="text-sm text-foreground-muted">
            {projectId !== null && canWriteSettings
              ? gt`You can toggle inherited servers for this project, but adding or editing MCP server definitions requires provider management access.`
              : gt`This session can view ${{ environment: environment.label }}'s MCP servers but cannot change them.`}
          </Text>
        </View>
      ) : null}

      {rows.length === 0 ? (
        <Text className="p-4 text-foreground-muted">
          <T>No MCP servers configured.</T>
        </Text>
      ) : (
        rows.map((row, index) => {
          const isHttp = row.config.transport.type === "http";
          const transportLabel = isHttp ? "HTTP" : "stdio";
          const oauthEntry = isHttp ? oauthByServer.get(row.name) : undefined;
          const oauthConnected = oauthEntry?.connected === true;
          const oauthNeedsReauth = oauthEntry?.needsReauth === true;
          const summary = mcpServerTransportSummary(row.config.transport);
          const availability = resolveMcpServerAvailability(row.config);
          const statusLabel =
            availability === "always"
              ? gt`Always`
              : availability === "on-demand"
                ? gt`On demand`
                : gt`Off`;
          const isMemoryEngine = row.name === "honcho" || row.name === "lobu";
          const isOpenWaProject = projectId !== null && row.name === "openwa";
          const detailParts = [
            transportLabel,
            isMemoryEngine ? gt`Memory` : null,
            isOpenWaProject ? gt`WhatsApp` : null,
            row.source === "project"
              ? gt`Project`
              : row.source === "overridden"
                ? gt`Overridden`
                : null,
            oauthConnected ? gt`Connected` : oauthNeedsReauth ? gt`Reconnect required` : null,
            summary,
          ].filter(Boolean);

          return (
            <View
              key={row.name}
              className={index > 0 || !canManage ? "border-t border-border-subtle" : undefined}
            >
              <ListRow
                label={row.name}
                description={detailParts.join(" · ")}
                detail={statusLabel}
                onPress={() =>
                  navigation.navigate("SettingsMcpServerDetail", {
                    environmentId: environment.environmentId,
                    environmentLabel: environment.label,
                    serverName: row.name,
                    ...(projectId === null
                      ? {}
                      : { projectId, ...(projectLabel === null ? {} : { projectLabel }) }),
                  })
                }
              />
            </View>
          );
        })
      )}

      {canManage && !sectionLocked ? (
        <View className="border-t border-border-subtle">
          {adding ? (
            <McpServerForm
              environmentId={environment.environmentId}
              existingNames={scope.existingNames}
              existing={null}
              buildPatch={scope.savePatch}
              onDone={() => setAdding(false)}
            />
          ) : (
            <ListActionRow
              icon="plus"
              label={gt`Add MCP server`}
              description={gt`Connect an HTTP or stdio MCP server for agents on this environment.`}
              onPress={() => setAdding(true)}
            />
          )}
        </View>
      ) : null}
    </SettingsSection>
  );
}

export function SettingsMcpServerDetailRouteScreen({
  route,
}: StaticScreenProps<{
  environmentId: EnvironmentId;
  environmentLabel?: string;
  serverName: McpServerName;
  projectId?: ProjectId;
  projectLabel?: string;
}>) {
  const { environmentId, environmentLabel, serverName, projectLabel } = route.params;
  const projectId = route.params.projectId ?? null;
  const projectInput = projectId === null ? {} : { projectId };
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [editing, setEditing] = useState(false);
  const [oauthState, setOAuthState] = useState<{
    readonly url: string;
    readonly redirectUri: string;
    readonly callbackUrl: string;
    readonly busy: boolean;
    readonly error: string | null;
  } | null>(null);
  const oauthAttemptRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidate in-flight OAuth requests when leaving the screen
  useEffect(
    () => () => {
      oauthAttemptRef.current += 1;
    },
    [],
  );

  const { save, pending, error } = useMcpServerMutation(environmentId);
  const startOAuth = useAtomCommand(serverEnvironment.mcpOAuthStart, {
    reportFailure: false,
    reportDefect: false,
  });
  const completeOAuth = useAtomCommand(serverEnvironment.mcpOAuthComplete, {
    reportFailure: false,
    reportDefect: false,
  });
  const disconnectOAuth = useAtomCommand(serverEnvironment.mcpOAuthDisconnect, {
    reportFailure: false,
    reportDefect: false,
  });
  const oauthStatusQuery = useEnvironmentQuery(
    serverEnvironment.mcpOAuthStatus({
      environmentId,
      input: projectInput,
    }),
  );

  const managedPolicy = serverConfig?.managedPolicy;
  const scope = serverConfig ? mcpServerScope(serverConfig.settings, projectId) : null;
  const row = scope?.rows.find((candidate) => candidate.name === serverName);
  const config = row?.config;

  const sectionLocked = isManagedSettingPath(managedPolicy, "mcpServers");
  const entryLocked =
    sectionLocked ||
    isManagedSettingPath(managedPolicy, `mcpServers.${serverName}`) ||
    isManagedSettingPath(managedPolicy, `mcpServers.${serverName}.enabled`);
  const editable = canManage && !entryLocked;
  // A project may switch inherited servers on or off with settings access alone.
  const canChangeAvailability =
    !entryLocked &&
    (projectId === null || row?.overridesTransport === true ? canManage : canWriteSettings);
  const canResetOverride =
    projectId !== null && row?.source === "overridden" && canChangeAvailability;
  const canRemove = editable && (projectId === null || row?.source === "project");

  const isHttp = config?.transport.type === "http";
  const hasManualAuthHeader =
    config?.transport.type === "http" &&
    config.transport.headers.some((header) => header.name.trim().toLowerCase() === "authorization");
  const canConnectOAuth = Boolean(isHttp && !hasManualAuthHeader);
  const oauthEntry = isHttp
    ? oauthStatusQuery.data?.servers.find((entry) => entry.name === serverName)
    : undefined;
  const oauthConnected = oauthEntry?.connected === true;
  const oauthNeedsReauth = oauthEntry?.needsReauth === true;
  const settingsLink = config ? resolveMcpServerSettingsLink(serverName, config) : null;
  const scopeLabel = projectLabel ?? environmentLabel ?? gt`this environment`;

  async function beginOAuth() {
    const current = ++oauthAttemptRef.current;
    setOAuthState({ url: "", redirectUri: "", callbackUrl: "", busy: true, error: null });
    const result = await startOAuth({
      environmentId,
      input: { name: serverName, ...projectInput },
    });
    if (current !== oauthAttemptRef.current) return;
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setOAuthState({
        url: "",
        redirectUri: "",
        callbackUrl: "",
        busy: false,
        error:
          failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : gt`Couldn't start OAuth sign-in.`,
      });
      return;
    }
    const url = result.value.authorizationUrl;
    setOAuthState({
      url,
      redirectUri: result.value.redirectUri,
      callbackUrl: "",
      busy: false,
      error: null,
    });
    void tryOpenExternalUrl(url);
  }

  async function finishOAuth() {
    if (!oauthState || oauthState.callbackUrl.trim().length === 0) return;
    const current = oauthAttemptRef.current;
    setOAuthState({ ...oauthState, busy: true, error: null });
    const result = await completeOAuth({
      environmentId,
      input: { name: serverName, ...projectInput, callbackUrl: oauthState.callbackUrl.trim() },
    });
    if (current !== oauthAttemptRef.current) return;
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setOAuthState({
        ...oauthState,
        busy: false,
        error:
          failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : gt`Couldn't complete OAuth sign-in.`,
      });
      return;
    }
    setOAuthState(null);
    oauthStatusQuery.refresh();
  }

  function disconnect() {
    Dialog.alert(
      gt`Disconnect ${{ name: serverName }}?`,
      gt`This removes the shared T3 Code sign-in for ${{ name: serverName }} on ${{ environment: scopeLabel }}.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Disconnect`,
          style: "destructive",
          onPress: () => {
            void disconnectOAuth({
              environmentId,
              input: { name: serverName, ...projectInput },
            }).then((result) => {
              if (result._tag === "Failure") {
                const failure = squashAtomCommandFailure(result);
                Dialog.alert(
                  gt`Couldn't disconnect ${{ name: serverName }}`,
                  failure instanceof Error
                    ? (errorDisplayMessage(failure, m) ?? failure.message)
                    : gt`Try again in a moment.`,
                );
                return;
              }
              oauthStatusQuery.refresh();
            });
          },
        },
      ],
    );
  }

  function remove() {
    Dialog.alert(
      gt`Remove ${{ name: serverName }}?`,
      gt`This removes the MCP server from ${{ environment: scopeLabel }} and deletes any stored secrets for it.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove`,
          style: "destructive",
          onPress: () => {
            if (scope === null) return;
            void save(scope.removePatch(serverName)).then((ok) => {
              if (ok) navigation.goBack();
            });
          },
        },
      ],
    );
  }

  function openSettingsUrl(url: string) {
    if (isLoopbackUrl(url)) {
      navigation.navigate("ThreadLocalPreview", { environmentId, url });
      return;
    }
    void tryOpenExternalUrl(url);
  }

  return (
    <SettingsScreen title={serverName}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {scope === null || row === undefined || config === undefined ? (
          <Text className="text-foreground-muted">
            <T>This MCP server is no longer configured.</T>
          </Text>
        ) : (
          <>
            {serverName === "honcho" || serverName === "lobu" ? (
              <SettingsSection title={gt`Memory`}>
                <ListActionRow
                  icon="brain"
                  label={gt`Open in Memory`}
                  description={gt`Inspect workspace memory records and continuity settings.`}
                  onPress={() =>
                    navigation.navigate("SettingsMemoryService", {
                      environmentId,
                      service: serverName,
                    })
                  }
                />
              </SettingsSection>
            ) : null}
            <SettingsSection title={gt`Availability`}>
              {(
                [
                  {
                    mode: "always" as const,
                    label: gt`Always`,
                    description: gt`Attach to every agent session automatically.`,
                  },
                  {
                    mode: "on-demand" as const,
                    label: gt`On demand`,
                    description: gt`Let agents discover and call tools when needed.`,
                  },
                  {
                    mode: "off" as const,
                    label: gt`Off`,
                    description: gt`Do not attach or allow on-demand calls.`,
                  },
                ] satisfies ReadonlyArray<{
                  readonly mode: McpServerAvailabilityMode;
                  readonly label: string;
                  readonly description: string;
                }>
              ).map((option, index) => {
                const selected = resolveMcpServerAvailability(config) === option.mode;
                return (
                  <View
                    key={option.mode}
                    className={index > 0 ? "border-t border-border-subtle" : undefined}
                  >
                    <ListActionRow
                      icon={selected ? "checkmark.circle.fill" : "circle"}
                      label={option.label}
                      description={option.description}
                      disabled={!canChangeAvailability || pending || selected}
                      onPress={() => {
                        void save(scope.availabilityPatch(serverName, config, option.mode));
                      }}
                    />
                  </View>
                );
              })}
              {canResetOverride ? (
                <View className="border-t border-border-subtle">
                  <ListActionRow
                    icon="arrow.clockwise"
                    label={gt`Reset project override`}
                    description={gt`This project overrides the environment setting for ${{ name: serverName }}.`}
                    disabled={pending}
                    onPress={() => void save(scope.removePatch(serverName))}
                  />
                </View>
              ) : null}
            </SettingsSection>

            {settingsLink !== null ? (
              <SettingsSection title={gt`Settings page`}>
                <ListActionRow
                  icon="globe"
                  label={settingsLink.label ?? gt`Open in browser`}
                  description={settingsLink.url}
                  onPress={() => openSettingsUrl(settingsLink.url)}
                />
              </SettingsSection>
            ) : null}

            {canConnectOAuth ? (
              <SettingsSection title={gt`Account`}>
                <View className="gap-1 px-4 py-3">
                  <Text textRole="body" className="text-foreground">
                    {oauthConnected
                      ? gt`Connected to T3 Code`
                      : oauthNeedsReauth
                        ? gt`Reconnect required`
                        : gt`Not connected`}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {oauthConnected
                      ? oauthEntry?.scope
                        ? gt`Shared across every provider on ${{ environment: scopeLabel }}. Scopes: ${{ scopes: oauthEntry.scope }}.`
                        : gt`Shared across every provider on ${{ environment: scopeLabel }}.`
                      : oauthNeedsReauth
                        ? gt`Your saved OAuth token expired or was revoked. Reconnect to keep sharing this server across providers on ${{ environment: scopeLabel }}.`
                        : gt`Sign in once on ${{ environment: scopeLabel }} so every provider shares this MCP connection.`}
                  </Text>
                </View>
                {editable ? (
                  <View className="border-t border-border-subtle">
                    <ListActionRow
                      icon="link"
                      label={oauthConnected || oauthNeedsReauth ? gt`Reconnect` : gt`Connect`}
                      disabled={pending || oauthState?.busy}
                      onPress={() => void beginOAuth()}
                    />
                    {oauthConnected || oauthNeedsReauth ? (
                      <View className="border-t border-border-subtle">
                        <ListActionRow
                          icon="xmark"
                          label={gt`Disconnect`}
                          disabled={pending || oauthState?.busy}
                          onPress={disconnect}
                        />
                      </View>
                    ) : null}
                  </View>
                ) : null}
                {oauthState !== null ? (
                  <View className="gap-2 border-t border-border-subtle px-4 py-3">
                    {oauthState.url.length > 0 ? (
                      <>
                        <Text textRole="footnote" className="text-foreground-muted">
                          <T>
                            Approve access in your browser. It then opens a localhost page that
                            won't load on your phone: copy that page's address and paste it below.
                          </T>
                        </Text>
                        <View className="flex-row gap-2">
                          <ControlPill
                            variant="pill"
                            label={gt`Open sign-in page`}
                            disabled={oauthState.busy}
                            onPress={() => void tryOpenExternalUrl(oauthState.url)}
                          />
                        </View>
                        <TextInput
                          accessibilityLabel={gt`Callback URL`}
                          className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
                          placeholderTextColorClassName="accent-foreground-muted"
                          // oxlint-disable-next-line t3code/no-untranslated-copy -- OAuth callback URL example
                          placeholder={`${oauthState.redirectUri || "http://127.0.0.1:3773/oauth/mcp-client/callback"}?code=...`}
                          autoCapitalize="none"
                          autoCorrect={false}
                          editable={!oauthState.busy}
                          value={oauthState.callbackUrl}
                          onChangeText={(callbackUrl) =>
                            setOAuthState((current) =>
                              current ? { ...current, callbackUrl } : null,
                            )
                          }
                        />
                      </>
                    ) : null}
                    {oauthState.error ? (
                      <Text accessibilityRole="alert" className="text-danger-foreground">
                        {oauthState.error}
                      </Text>
                    ) : null}
                    <View className="flex-row justify-end gap-2">
                      <ControlPill
                        variant="pill"
                        label={gt`Cancel`}
                        disabled={oauthState.busy}
                        onPress={() => {
                          oauthAttemptRef.current += 1;
                          setOAuthState(null);
                        }}
                      />
                      {oauthState.error ? (
                        <ControlPill
                          variant="pill"
                          label={oauthState.url.length > 0 ? gt`Start over` : gt`Try again`}
                          disabled={oauthState.busy}
                          onPress={() => void beginOAuth()}
                        />
                      ) : null}
                      {oauthState.url.length > 0 ? (
                        <ControlPill
                          variant="primary"
                          label={gt`Finish sign-in`}
                          disabled={oauthState.busy || oauthState.callbackUrl.trim().length === 0}
                          onPress={() => void finishOAuth()}
                        />
                      ) : null}
                    </View>
                  </View>
                ) : null}
              </SettingsSection>
            ) : null}

            <SettingsSection title={gt`Configuration`}>
              <View className="gap-1 px-4 py-3">
                <Text textRole="footnote" className="text-foreground-muted">
                  {config.transport.type === "http" ? "HTTP" : "stdio"}
                </Text>
                <Text textRole="body" className="text-foreground">
                  {mcpServerTransportSummary(config.transport)}
                </Text>
              </View>
              {editable ? (
                <View className="border-t border-border-subtle">
                  {editing ? (
                    <McpServerForm
                      environmentId={environmentId}
                      existingNames={scope.existingNames}
                      existing={{ name: serverName, config }}
                      buildPatch={scope.savePatch}
                      lockName={projectId !== null && row.source !== "project"}
                      onDone={(savedName) => {
                        setEditing(false);
                        if (savedName && savedName !== serverName) {
                          navigation.setParams({ serverName: savedName });
                        }
                      }}
                    />
                  ) : (
                    <ListActionRow
                      icon="pencil"
                      label={
                        projectId !== null && row.source === "environment"
                          ? gt`Override for this project`
                          : gt`Edit configuration`
                      }
                      onPress={() => setEditing(true)}
                    />
                  )}
                </View>
              ) : null}
              {error ? (
                <Text accessibilityRole="alert" className="px-4 pb-3 text-danger-foreground">
                  {error}
                </Text>
              ) : null}
            </SettingsSection>

            {canRemove ? (
              <SettingsSection title={gt`Danger zone`}>
                <ListActionRow
                  icon="trash"
                  tone="danger"
                  label={gt`Remove server`}
                  disabled={pending}
                  onPress={remove}
                />
              </SettingsSection>
            ) : null}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function McpServerForm({
  environmentId,
  existingNames,
  existing,
  buildPatch,
  lockName = false,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly existingNames: ReadonlySet<string>;
  readonly existing: McpServerEntry | null;
  readonly buildPatch: (entry: McpServerEntry, originalName?: McpServerName) => ServerSettingsPatch;
  readonly lockName?: boolean;
  readonly onDone: (savedName?: McpServerName) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [draft, setDraft] = useState<McpServerDraft>(
    existing ? draftFromMcpServer(existing.name, existing.config) : emptyMcpServerDraft("http"),
  );
  const { save, pending, error, setError } = useMcpServerMutation(environmentId);

  const variables = draft.transportType === "http" ? "headers" : "env";
  function updateVariable(id: string, patch: Partial<McpServerVariableDraft>) {
    setDraft((current) => ({
      ...current,
      [variables]: current[variables].map((row) => (row.id === id ? { ...row, ...patch } : row)),
    }));
  }
  function field(
    label: string,
    value: string,
    onChangeText: (text: string) => void,
    secret = false,
    stored = false,
  ) {
    return (
      <TextInput
        accessibilityLabel={label}
        placeholder={stored ? gt`Stored secret (leave blank to keep)` : label}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
        placeholderTextColorClassName="accent-foreground-muted"
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={secret}
        editable={!pending}
        value={value}
        onChangeText={onChangeText}
      />
    );
  }

  function submit() {
    const parsed = mcpServerFromDraft(
      draft,
      existingNames,
      existing ? { mode: "edit", name: existing.name } : { mode: "add" },
      messages,
    );
    if (Result.isFailure(parsed)) {
      const firstIssue =
        parsed.failure.name ??
        parsed.failure.settingsUrl ??
        parsed.failure.url ??
        parsed.failure.command ??
        parsed.failure.oauthClientId ??
        parsed.failure.headers ??
        parsed.failure.env;
      setError(firstIssue ?? gt`Check the server details and try again.`);
      return;
    }
    void save(buildPatch(parsed.success, existing?.name)).then((ok) => {
      if (ok) onDone(parsed.success.name);
    });
  }

  return (
    <View className="gap-2.5 px-4 py-3">
      <TextInput
        accessibilityLabel={gt`Server name`}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
        placeholderTextColorClassName="accent-foreground-muted"
        placeholder="lovable"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!pending && !lockName}
        value={draft.name}
        onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
      />
      <View className="flex-row gap-2">
        <ControlPill
          variant={draft.transportType === "http" ? "primary" : "pill"}
          label="HTTP"
          disabled={pending}
          onPress={() => setDraft((current) => ({ ...current, transportType: "http" }))}
        />
        <ControlPill
          variant={draft.transportType === "stdio" ? "primary" : "pill"}
          label="stdio"
          disabled={pending}
          onPress={() => setDraft((current) => ({ ...current, transportType: "stdio" }))}
        />
      </View>
      {draft.transportType === "http" ? (
        <TextInput
          accessibilityLabel="URL"
          className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
          placeholderTextColorClassName="accent-foreground-muted"
          placeholder="https://mcp.example.com/"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          editable={!pending}
          value={draft.url}
          onChangeText={(url) => setDraft((current) => ({ ...current, url }))}
        />
      ) : (
        <>
          <TextInput
            accessibilityLabel={gt`Command`}
            className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
            placeholderTextColorClassName="accent-foreground-muted"
            placeholder="npx"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!pending}
            value={draft.command}
            onChangeText={(command) => setDraft((current) => ({ ...current, command }))}
          />
          <TextInput
            accessibilityLabel={gt`Arguments (one per line)`}
            className="min-h-20 rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
            placeholderTextColorClassName="accent-foreground-muted"
            placeholder={gt`Arguments, one per line`}
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            editable={!pending}
            value={draft.argsText}
            onChangeText={(argsText) => setDraft((current) => ({ ...current, argsText }))}
          />
        </>
      )}
      <TextInput
        accessibilityLabel={gt`Settings URL (optional)`}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
        placeholderTextColorClassName="accent-foreground-muted"
        placeholder={gt`Settings URL (optional)`}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        editable={!pending}
        value={draft.settingsUrl}
        onChangeText={(settingsUrl) => setDraft((current) => ({ ...current, settingsUrl }))}
      />
      {draft[variables].map((row) => (
        <View key={row.id} className="gap-2">
          {field(variables === "headers" ? gt`Header name` : gt`Variable name`, row.name, (name) =>
            updateVariable(row.id, { name }),
          )}
          {field(
            gt`Value`,
            row.value,
            (value) => updateVariable(row.id, { value }),
            row.sensitive,
            row.valueRedacted,
          )}
          <ListToggleRow
            label={gt`Sensitive`}
            value={row.sensitive}
            disabled={pending}
            onValueChange={(sensitive) =>
              updateVariable(row.id, { sensitive, valueRedacted: sensitive && row.valueRedacted })
            }
          />
          <ControlPill
            label={gt`Remove`}
            disabled={pending}
            onPress={() =>
              setDraft((current) => ({
                ...current,
                [variables]: current[variables].filter((item) => item.id !== row.id),
              }))
            }
          />
        </View>
      ))}
      <ControlPill
        label={variables === "headers" ? gt`Add header` : gt`Add environment variable`}
        disabled={pending}
        onPress={() =>
          setDraft((current) => ({
            ...current,
            [variables]: [...current[variables], createMcpVariableDraft()],
          }))
        }
      />
      {variables === "headers" ? (
        <>
          <ListToggleRow
            label={gt`Custom OAuth client`}
            disabled={pending}
            value={draft.oauthEnabled}
            onValueChange={(oauthEnabled) => setDraft((current) => ({ ...current, oauthEnabled }))}
          />
          {draft.oauthEnabled ? (
            <>
              {field(gt`Client ID`, draft.oauthClientId, (oauthClientId) =>
                setDraft((current) => ({ ...current, oauthClientId })),
              )}
              {field(
                gt`Client secret`,
                draft.oauthClientSecret,
                (oauthClientSecret) => setDraft((current) => ({ ...current, oauthClientSecret })),
                draft.oauthClientSecretSensitive,
                draft.oauthClientSecretRedacted,
              )}
              <ListToggleRow
                label={gt`Sensitive`}
                value={draft.oauthClientSecretSensitive}
                disabled={pending}
                onValueChange={(sensitive) =>
                  setDraft((current) => ({
                    ...current,
                    oauthClientSecretSensitive: sensitive,
                    oauthClientSecretRedacted: sensitive && current.oauthClientSecretRedacted,
                  }))
                }
              />
            </>
          ) : null}
        </>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <View className="flex-row justify-end gap-2">
        <ControlPill
          variant="pill"
          label={gt`Cancel`}
          disabled={pending}
          onPress={() => onDone()}
        />
        <ControlPill
          variant="primary"
          label={existing === null ? gt`Add` : gt`Save`}
          disabled={pending}
          onPress={submit}
        />
      </View>
    </View>
  );
}
