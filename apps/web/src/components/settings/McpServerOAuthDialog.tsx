import type { McpServerName } from "@t3tools/contracts/agentTools";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { getMessages, T, useGT, Var } from "gt-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";

type ConnectPhase =
  | { readonly phase: "starting" }
  | { readonly phase: "ready" | "finishing"; readonly url: string; readonly redirectUri: string }
  | {
      readonly phase: "failed";
      readonly url: string | null;
      readonly redirectUri: string | null;
      readonly message: string;
    };

// Dedupe mount-triggered OAuth starts (e.g. React StrictMode double-mount) so we don't register twice.
const inflightMountStarts = new Map<string, Promise<unknown>>();

const openAuthPage = (authUrl: string) => {
  void ensureLocalApi()
    .shell.openExternal(authUrl)
    .catch(() => undefined);
};

/** Mounted per open so each sign-in starts a fresh OAuth attempt. */
export function McpServerOAuthDialog({
  environmentId,
  environmentLabel,
  projectId,
  serverName,
  connectedAtBefore,
  currentConnectedAt,
  onRefreshStatus,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projectId: ProjectId | null;
  readonly serverName: McpServerName;
  readonly connectedAtBefore: string | null;
  readonly currentConnectedAt: string | null;
  readonly onRefreshStatus: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const formId = useId();
  const callbackInputId = useId();
  const start = useAtomCommand(serverEnvironment.mcpOAuthStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.mcpOAuthComplete, { reportFailure: false });
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [state, setState] = useState<ConnectPhase>({ phase: "starting" });
  const [callbackUrl, setCallbackUrl] = useState("");
  const [openedAtMs] = useState(() => Date.now());
  const attempt = useRef(0);
  const completedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- kick off the OAuth start RPC when the dialog mounts
  useEffect(() => {
    const current = ++attempt.current;
    const input = projectId === null ? { name: serverName } : { name: serverName, projectId };
    const startKey = `${environmentId}:${projectId ?? "env"}:${serverName}`;
    let pending = inflightMountStarts.get(startKey) as ReturnType<typeof start> | undefined;
    if (pending === undefined) {
      pending = start({ environmentId, input });
      inflightMountStarts.set(startKey, pending);
      void pending.finally(() => {
        if (inflightMountStarts.get(startKey) === pending) {
          inflightMountStarts.delete(startKey);
        }
      });
    }
    void pending.then(async (result) => {
      if (current !== attempt.current) return;
      if (result._tag === "Failure") {
        setState({
          phase: "failed",
          url: null,
          redirectUri: null,
          message: formatEnvironmentQueryError(result.cause, await getMessages()),
        });
        return;
      }
      const authUrl = result.value.authorizationUrl;
      setState({ phase: "ready", url: authUrl, redirectUri: result.value.redirectUri });
      openAuthPage(authUrl);
    });
    return () => {
      attempt.current += 1;
    };
  }, [environmentId, projectId, serverName, start]);

  const retry = async () => {
    const current = ++attempt.current;
    setState({ phase: "starting" });
    setCallbackUrl("");
    const input = projectId === null ? { name: serverName } : { name: serverName, projectId };
    const result = await start({ environmentId, input });
    if (current !== attempt.current) return;
    if (result._tag === "Failure") {
      setState({
        phase: "failed",
        url: null,
        redirectUri: null,
        message: formatEnvironmentQueryError(result.cause, await getMessages()),
      });
      return;
    }
    const authUrl = result.value.authorizationUrl;
    setState({ phase: "ready", url: authUrl, redirectUri: result.value.redirectUri });
    openAuthPage(authUrl);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- poll OAuth status while waiting for the loopback browser callback
  useEffect(() => {
    const shouldPoll = state.phase === "ready" || (state.phase === "failed" && state.url !== null);
    if (!shouldPoll) return;
    const interval = window.setInterval(() => {
      onRefreshStatus();
    }, 1500);
    return () => window.clearInterval(interval);
  }, [state, onRefreshStatus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- close automatically once the server's loopback callback stores a new connection
  useEffect(() => {
    if (
      completedRef.current ||
      currentConnectedAt === null ||
      currentConnectedAt === connectedAtBefore ||
      Date.parse(currentConnectedAt) < openedAtMs
    ) {
      return;
    }
    completedRef.current = true;
    toastManager.add({
      type: "success",
      title: gt`Connected to ${{ server: serverName }}`,
    });
    onClose();
  }, [currentConnectedAt, connectedAtBefore, openedAtMs, serverName, gt, onClose]);

  const finishManually = async (url: string, redirectUri: string) => {
    const trimmed = callbackUrl.trim();
    if (trimmed.length === 0) return;
    const current = attempt.current;
    setState({ phase: "finishing", url, redirectUri });
    const scopeInput = projectId === null ? { name: serverName } : { name: serverName, projectId };
    const result = await complete({
      environmentId,
      input: { ...scopeInput, callbackUrl: trimmed },
    });
    if (current !== attempt.current) return;
    if (result._tag === "Failure") {
      setState({
        phase: "failed",
        url,
        redirectUri,
        message: formatEnvironmentQueryError(result.cause, await getMessages()),
      });
      return;
    }
    completedRef.current = true;
    onRefreshStatus();
    toastManager.add({
      type: "success",
      title: gt`Connected to ${{ server: serverName }}`,
    });
    onClose();
  };

  const url = state.phase === "starting" ? null : state.url;
  const redirectUri = state.phase === "starting" ? null : state.redirectUri;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Connect ${{ server: serverName }} to T3 Code`}</DialogTitle>
          <DialogDescription>
            <T>
              Sign in once on <Var>{environmentLabel}</Var> so every provider (Claude, Codex,
              Antigravity, and others) shares this MCP connection.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {state.phase === "starting" ? (
            <p className="text-sm text-muted-foreground">
              <T>Discovering OAuth settings and registering T3 Code…</T>
            </p>
          ) : null}
          {url !== null ? (
            <form
              id={formId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void finishManually(
                  url,
                  redirectUri ?? "http://127.0.0.1:3773/oauth/mcp-client/callback",
                );
              }}
            >
              <p className="text-xs text-muted-foreground">
                <T>
                  Approve access in your browser. On this machine it finishes automatically; if you
                  approved from another device, paste the callback URL below.
                </T>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => openAuthPage(url)}>
                  <ExternalLinkIcon aria-hidden />
                  <T>Open sign-in page</T>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => copyToClipboard(url)}
                >
                  {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  <T>Copy link</T>
                </Button>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={callbackInputId}>
                  <T>Callback URL (only needed from another device)</T>
                </Label>
                <Input
                  id={callbackInputId}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- OAuth callback URL example
                  placeholder={`${redirectUri ?? "http://127.0.0.1:3773/oauth/mcp-client/callback"}?code=...`}
                  value={callbackUrl}
                  maxLength={16_384}
                  disabled={state.phase === "finishing"}
                  onChange={(event) => setCallbackUrl(event.target.value)}
                />
              </div>
            </form>
          ) : null}
          {state.phase === "failed" ? (
            <p role="alert" className="mt-3 text-sm text-destructive-foreground">
              {state.message}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          {state.phase === "failed" && url !== null ? (
            <Button variant="outline" onClick={() => void retry()}>
              <T>Start over</T>
            </Button>
          ) : null}
          {url === null && state.phase === "failed" ? (
            <Button onClick={() => void retry()}>
              <T>Try again</T>
            </Button>
          ) : (
            <Button
              type="submit"
              form={formId}
              disabled={
                url === null || state.phase === "finishing" || callbackUrl.trim().length === 0
              }
            >
              <T>Finish sign-in</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
