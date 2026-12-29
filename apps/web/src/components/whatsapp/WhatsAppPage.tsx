import { useAtomValue } from "@effect/atom-react";
import { AuthWhatsAppReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppAccount } from "@t3tools/contracts/whatsapp";
import { executeOpenWaRequest, isOpenWaRequest } from "@t3tools/client-runtime/state/openwa-bridge";
import {
  encodeComposerContextFragment,
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
} from "@t3tools/shared/composerContextClipboard";
import { whatsAppContextFragment } from "@t3tools/shared/composerContextReferences";
import { Link } from "@tanstack/react-router";
import { SettingsIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { T, useGT } from "gt-react";
import upstreamHtml from "../../../../../packages/shared/assets/openwa-personal.html?raw";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { isElectron } from "../../env";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WhatsAppIcon } from "./WhatsAppIcon";
import { Button } from "../ui/button";

export function WhatsAppPage({ visible = true }: { visible?: boolean }) {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const allowed = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
  const account = useEnvironmentQuery(
    environmentId && allowed
      ? serverEnvironment.whatsappAccount({ environmentId, input: {} })
      : null,
  );
  // The inbox reads this environment's gateway, so its settings must open on the same one.
  const settingsSearch = environmentId
    ? { machine: environmentId, project: undefined, checkout: undefined }
    : {};
  return (
    <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <WhatsAppIcon className="size-4" />
        <h1 className="text-sm font-semibold">WhatsApp</h1>
        <Button
          size="xs"
          variant="ghost"
          className="ms-auto"
          render={<Link to="/settings/openwa" search={settingsSearch} />}
        >
          <SettingsIcon className="size-3.5" />
          <T>Connection</T>
        </Button>
      </WorkspacePageHeader>
      {environmentId && allowed && account.isSuccess && account.data ? (
        <Inbox
          key={JSON.stringify([environmentId, account.data])}
          environmentId={environmentId}
          visible={visible}
          account={account.data}
        />
      ) : (
        <div className="p-5" role="status">
          {!allowed ? (
            <T>WhatsApp access is required.</T>
          ) : account.error ? (
            <>
              <T>WhatsApp is unavailable.</T>{" "}
              <Button onClick={account.refresh}>
                <T>Retry</T>
              </Button>{" "}
              <Button
                variant="outline"
                render={<Link to="/settings/openwa" search={settingsSearch} />}
              >
                <T>Check connection</T>
              </Button>
            </>
          ) : (
            <T>Connecting…</T>
          )}
        </div>
      )}
    </main>
  );
}
function Inbox({
  environmentId,
  account,
  visible,
}: {
  visible: boolean;
  environmentId: EnvironmentId;
  account: WhatsAppAccount;
}) {
  const gt = useGT();
  const [element, setElement] = useState<HTMLIFrameElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [validated, setValidated] = useState(true);
  const activity = useRef({ visible, id: 0, frame: null as Window | null });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A parked iframe keeps its DOM but suspends data work until the account is revalidated.
  useLayoutEffect(() => {
    const previous = activity.current;
    const frame = element?.contentWindow ?? null;
    const id = previous.id + 1;
    activity.current = { visible, id, frame };
    if (frame !== previous.frame) {
      setValidated(visible);
    } else if (frame && visible !== previous.visible) {
      setValidated(false);
      frame.postMessage({ type: "openwa-active", active: visible, id }, "*");
    }
  }, [element, visible]);

  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const canSend = useAtomValue(serverEnvironment.whatsappSend.permissionAtom(environmentId));
  const { phone, sessionId } = account;
  const copyLabel = gt`Copy chat for agent`;
  const draftLabel = gt`Use agent draft`;
  const sendError = gt`Delivery unconfirmed. Check the conversation before retrying.`;
  const unavailable = gt`WhatsApp is unavailable.`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The upstream frame exchanges scoped requests with its host window.
  useLayoutEffect(() => {
    const account = { phone, sessionId };
    const frame = element?.contentWindow;
    if (!frame) return;
    let active = true;
    async function onMessage(event: MessageEvent) {
      if (event.source !== frame || !frame) return;
      const message: unknown = event.data;
      if (!message || typeof message !== "object" || !("type" in message)) return;
      if (message.type === "openwa-ready") {
        frame.postMessage(
          {
            type: "openwa-init",
            account,
            canSend,
            active: activity.current.visible,
            lang: document.documentElement.lang || navigator.language,
            theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
            labels: { copy: copyLabel, draft: draftLabel },
          },
          "*",
        );
        setValidated(activity.current.visible);
      } else if (message.type === "openwa-validated") {
        if (activity.current.visible && "id" in message && message.id === activity.current.id)
          setValidated(true);
      } else if (message.type === "openwa-error") {
        setFailed(true);
      } else if (isOpenWaRequest(message)) {
        try {
          const data = await executeOpenWaRequest(
            {
              registry: appAtomRegistry,
              server: serverEnvironment,
              environmentId,
              account,
              newId: randomUUID,
              copy: async (chatId, name) => {
                const { text, fragment } = whatsAppContextFragment(
                  environmentId,
                  { ...account, chatId },
                  name,
                );
                await writeTextToClipboard(text, undefined, {
                  [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(fragment)!,
                });
                if (active) setCopyState("copied");
              },
            },
            message,
          );
          if (active)
            frame.postMessage({ type: "openwa-response", id: message.id, ok: true, data }, "*");
        } catch {
          if (active && message.operation === "copy") setCopyState("failed");
          if (active)
            frame.postMessage(
              {
                type: "openwa-response",
                id: message.id,
                ok: false,
                error: message.operation === "send" ? sendError : unavailable,
              },
              "*",
            );
        }
      }
    }
    window.addEventListener("message", onMessage);
    return () => {
      active = false;
      window.removeEventListener("message", onMessage);
    };
  }, [
    environmentId,
    phone,
    sessionId,
    canSend,
    element,
    copyLabel,
    draftLabel,
    sendError,
    unavailable,
  ]);
  if (failed)
    return (
      <div role="alert">
        <T>WhatsApp is unavailable.</T>{" "}
        <Button
          onClick={() => {
            setFailed(false);
          }}
        >
          <T>Retry</T>
        </Button>
      </div>
    );
  return (
    <>
      {copyState !== "idle" && (
        <div role="status" className="px-3 py-1 text-sm">
          {copyState === "copied" ? (
            <T>Paste into an agent prompt to attach this chat.</T>
          ) : (
            <T>Could not copy the conversation reference.</T>
          )}
        </div>
      )}
      <iframe
        inert={!visible || !validated}
        aria-hidden={!visible || !validated}
        key={String(canSend)}
        ref={setElement}
        title="WhatsApp"
        sandbox="allow-scripts allow-forms"
        srcDoc={upstreamHtml}
        className={
          validated ? "min-h-0 w-full flex-1 border-0" : "invisible min-h-0 w-full flex-1 border-0"
        }
      />
    </>
  );
}
