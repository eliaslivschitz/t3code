import { McpServerName } from "@t3tools/contracts/agentTools";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { McpStartupFailure } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useAtomValue } from "@effect/atom-react";
import { writeAgentMcpServerOff } from "@t3tools/client-runtime/state/server";
import { isAgentMcpServerOff, isT3McpServer } from "@t3tools/shared/agentTools";
import { getMessages, T, useGT } from "gt-react";
import { useState, type KeyboardEvent } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { McpServerOAuthDialog } from "../settings/McpServerOAuthDialog";
import { InlineButton } from "../ui/button";
import { useMcpSignInDialog } from "./McpSignInDialog";

const stopRowToggle = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();
const decodeMcpServerName = Schema.decodeOption(McpServerName);

/**
 * Signs an MCP server in from the notice that says it needs one. "Turn off" keeps the agent's
 * own server out of T3's sessions on this environment without editing its config; a server T3
 * gives agents offers "Don't ask again", which stops the notice until it is signed in.
 */
export function McpSignInAction({
  environmentId,
  threadId,
  providerThreadId,
  server,
  noticeAt,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly server: string;
  /** When the environment raised the notice, in epoch milliseconds. */
  readonly noticeAt: number;
}) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const environmentLabel = environment?.label ?? gt`this environment`;
  const threadShell = useThreadShell({ environmentId, threadId });
  const projectId = threadShell?.projectId ?? null;
  const mcpServers = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const projectSettingsOverrides = useEnvironmentSettings(
    environmentId,
    (settings) => settings.projectSettingsOverrides,
  );
  const decodedServerName = Option.getOrNull(decodeMcpServerName(server));
  const projectOverride =
    decodedServerName !== null && projectId !== null
      ? projectSettingsOverrides[projectId]?.mcpServers?.[decodedServerName]
      : undefined;
  const envServer =
    decodedServerName !== null && Object.hasOwn(mcpServers, decodedServerName)
      ? mcpServers[decodedServerName]
      : undefined;
  const effectiveTransport = projectOverride?.transport ?? envServer?.transport;
  const usesT3OAuth =
    decodedServerName !== null &&
    effectiveTransport?.type === "http" &&
    !effectiveTransport.headers.some(
      (header) => header.name.trim().toLowerCase() === "authorization",
    );
  const oauthStatusQuery = useEnvironmentQuery(
    usesT3OAuth && threadShell !== null
      ? serverEnvironment.mcpOAuthStatus({
          environmentId,
          input: projectId === null ? {} : { projectId },
        })
      : null,
  );
  const t3OAuthEntry = usesT3OAuth
    ? (oauthStatusQuery.data?.servers.find((entry) => entry.name === decodedServerName) ?? null)
    : null;
  const t3OAuthConnectedAfterNotice =
    t3OAuthEntry?.connected === true &&
    t3OAuthEntry.connectedAt !== null &&
    Date.parse(t3OAuthEntry.connectedAt) >= noticeAt;
  const [t3ConnectingBefore, setT3ConnectingBefore] = useState<string | null | undefined>(
    undefined,
  );
  const providerSignInAllowed = useAtomValue(
    threadEnvironment.mcpSignInStart.permissionAtom(environmentId),
  );
  const t3OAuthAllowed = useAtomValue(
    serverEnvironment.mcpOAuthStart.permissionAtom(environmentId),
  );
  const allowed = usesT3OAuth ? t3OAuthAllowed : providerSignInAllowed;
  const signedIn =
    useAtomValue(
      threadEnvironment.mcpSignedInAtom(environmentId, { threadId, server, noticeAt }),
    ) || t3OAuthConnectedAfterNotice;
  const canDismiss = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const dismissedServers = settings?.dismissedMcpSignIns;
  // A server T3 gives agents is switched in Settings → Tools; the agent's own one is turned off.
  // Codex config overrides split keys on every dot, so a dotted name cannot be turned off there.
  const ownServer = settings != null && !isT3McpServer(settings, server) && !server.includes(".");
  const turnedOff = settings != null && isAgentMcpServerOff(settings, server);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  if (!allowed) return null;

  return (
    <>
      {signedIn ? (
        <span className="shrink-0 text-sm text-success-foreground">
          <T>Signed in</T>
        </span>
      ) : turnedOff ? (
        <span className="shrink-0 text-sm text-muted-foreground">
          <T context="an MCP server agents no longer load">Turned off</T>
        </span>
      ) : (
        <>
          {usesT3OAuth ? (
            <InlineButton
              aria-label={gt`Sign in to ${{ server }}`}
              disabled={threadShell === null || oauthStatusQuery.isPending}
              onClick={(event) => {
                event.stopPropagation();
                if (threadShell === null || oauthStatusQuery.isPending) return;
                if (oauthStatusQuery.error !== null) oauthStatusQuery.refresh();
                setT3ConnectingBefore(t3OAuthEntry?.connectedAt ?? null);
              }}
              onKeyDown={stopRowToggle}
            >
              <T>Sign in</T>
            </InlineButton>
          ) : (
            <McpSessionSignIn
              environmentId={environmentId}
              target={{ threadId, providerThreadId }}
              server={server}
            />
          )}
          {canDismiss && settings != null && ownServer ? (
            <InlineButton
              aria-label={gt`Turn off ${{ server }} for agents in T3 Code`}
              onClick={(event) => {
                event.stopPropagation();
                void writeAgentMcpServerOff(
                  environmentId,
                  settings.disabledAgentMcpServers,
                  { server, off: true },
                  (disabledAgentMcpServers) =>
                    updateSettings({
                      environmentId,
                      input: { patch: { disabledAgentMcpServers } },
                    }),
                );
              }}
              onKeyDown={stopRowToggle}
            >
              <T context="stops agents loading an MCP server">Turn off</T>
            </InlineButton>
          ) : canDismiss && dismissedServers !== undefined && !dismissedServers.includes(server) ? (
            <InlineButton
              aria-label={gt`Don't ask to sign in to ${{ server }} again`}
              onClick={(event) => {
                event.stopPropagation();
                void updateSettings({
                  environmentId,
                  input: { patch: { dismissedMcpSignIns: [...dismissedServers, server] } },
                });
              }}
              onKeyDown={stopRowToggle}
            >
              <T>Don't ask again</T>
            </InlineButton>
          ) : null}
        </>
      )}
      {usesT3OAuth && decodedServerName !== null && t3ConnectingBefore !== undefined ? (
        <McpServerOAuthDialog
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          projectId={projectId}
          serverName={decodedServerName}
          connectedAtBefore={t3ConnectingBefore}
          currentConnectedAt={t3OAuthEntry?.connectedAt ?? null}
          onRefreshStatus={oauthStatusQuery.refresh}
          onClose={() => setT3ConnectingBefore(undefined)}
        />
      ) : null}
    </>
  );
}

export function McpSessionSignIn({
  environmentId,
  target,
  server,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: McpStartupFailure["signIn"];
  readonly server: string;
}) {
  const gt = useGT();
  const start = useAtomCommand(threadEnvironment.mcpSignInStart, { reportFailure: false });
  const complete = useAtomCommand(threadEnvironment.mcpSignInComplete, { reportFailure: false });
  const input = target && { ...target, server };
  const { begin, dialog } = useMcpSignInDialog(
    input
      ? {
          server,
          start: async () => {
            const result = await start({ environmentId, input });
            return result._tag === "Failure"
              ? {
                  ok: false,
                  message: formatEnvironmentQueryError(result.cause, await getMessages()),
                }
              : { ok: true, value: result.value.authorizationUrl };
          },
          complete: async (callbackUrl) => {
            const result = await complete({ environmentId, input: { ...input, callbackUrl } });
            return result._tag === "Failure"
              ? {
                  ok: false,
                  message: formatEnvironmentQueryError(result.cause, await getMessages()),
                }
              : { ok: true, value: result.value };
          },
        }
      : null,
  );
  return (
    <>
      {target ? (
        <InlineButton
          aria-label={gt`Sign in to ${{ server }}`}
          onClick={(event) => {
            event.stopPropagation();
            void begin();
          }}
          onKeyDown={stopRowToggle}
        >
          <T>Sign in</T>
        </InlineButton>
      ) : null}
      {dialog}
    </>
  );
}
