import { useAtomValue } from "@effect/atom-react";
import {
  isLinkedThreadWorking,
  linkedThreadFailure,
  linkedThreadSendError,
} from "@t3tools/client-runtime/linked-thread";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ORCHESTRATOR_MCP_PROMPT_MAX_LENGTH } from "@t3tools/contracts/orchestratorMcp";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowUpIcon, EyeIcon, PlugIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { SubagentPaneHeader } from "./SideThreadPane";

import { composerSubmissionIntentForKey } from "../../composer-logic";
import { useClientSettings } from "../../hooks/useSettings";
import {
  useHasSoftwareKeyboard,
  useSoftwareKeyboardOpen,
} from "../../hooks/useSoftwareKeyboardOpen";
import { randomUUID } from "../../lib/utils";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { Textarea } from "../ui/textarea";
import { useStableCallback } from "../../hooks/useStableCallback";
import { type LinkedThreadSurface, linkedThreadTitle } from "../../linkedThreadSurface";
import { useEnvironmentLabel } from "../../state/environments";
import {
  linkedThreadItemSource,
  useConnectLinkedEnvironment,
  useLinkedThreadView,
} from "../../state/linkedThreadView";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";
import { ComposerSurface } from "./ComposerSurface";
import {
  ReadOnlyComposerBar,
  ReadOnlyComposerLead,
  ReadOnlyComposerStatus,
} from "./ReadOnlyComposerBar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";
import { ReadOnlyThreadTimeline } from "./ReadOnlyThreadTimeline";

function LinkedThreadComposer(props: {
  readonly surface: LinkedThreadSurface;
  readonly via: string;
  readonly working: boolean;
  readonly connecting: boolean;
  readonly onConnect: () => void;
  readonly offline: boolean;
  readonly notice?: ComposerBannerStackItem | null;
}) {
  const { surface, via } = props;
  const { label } = surface;
  const gt = useGT();
  const m = useMessages();
  const reply = useAtomValue(peerLinkEnvironment.threadReply(surface));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const hasSoftwareKeyboard = useHasSoftwareKeyboard();
  const status = props.working
    ? gt`On ${{ label }} via ${{ via }} · Working`
    : gt`On ${{ label }} via ${{ via }}`;
  const disabled =
    props.offline || props.connecting || reply === null || reply.sending || !reply.text.trim();
  const connectLabel = reply === null ? gt`Connect to interact` : gt`Connect directly`;
  const connect = (
    <Button
      size="sm"
      variant={reply === null ? "outline" : "ghost"}
      disabled={props.connecting || reply?.sending}
      onClick={props.onConnect}
      aria-label={connectLabel}
    >
      <PlugIcon aria-hidden />
      <span className="@max-[320px]/composer-surface:sr-only">{connectLabel}</span>
    </Button>
  );
  return (
    <div className="chat-composer-lane flex shrink-0 flex-col gap-1 pt-1.5 pb-4 sm:pt-2 sm:pb-5">
      {props.notice ? <ComposerBannerStack items={[props.notice]} detached /> : null}
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <div className="relative z-10">
            {reply === null ? (
              <ReadOnlyComposerBar actions={connect}>
                <ReadOnlyComposerLead>
                  <EyeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate font-medium text-foreground">
                    <T>Read-only</T>
                  </span>
                </ReadOnlyComposerLead>
                <ReadOnlyComposerStatus role="status">{status}</ReadOnlyComposerStatus>
              </ReadOnlyComposerBar>
            ) : (
              <div className="flex flex-col gap-1 p-2">
                <div className="flex items-center justify-between gap-2 ps-3 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate" role="status">
                    {status}
                  </span>
                  {connect}
                </div>
                {reply.error === undefined ? null : (
                  <p className="px-3 text-sm text-destructive" role="alert">
                    {linkedThreadSendError(reply.error, m)}
                  </p>
                )}
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <Textarea
                      unstyled
                      rows={1}
                      dir="auto"
                      maxLength={ORCHESTRATOR_MCP_PROMPT_MAX_LENGTH}
                      aria-label={gt`Reply…`}
                      placeholder={gt`Reply…`}
                      value={reply.text}
                      readOnly={reply.sending}
                      onChange={(event) => reply.onChangeText(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (
                          composerSubmissionIntentForKey({
                            event: event.nativeEvent,
                            keybindings,
                            context: {},
                            isSoftwareKeyboardOpen,
                            hasSoftwareKeyboard,
                            isDraftThread: false,
                            isRunning: props.working,
                            sendShortcut,
                            prompt: reply.text,
                          }) !== "foreground"
                        )
                          return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (!disabled) void reply.send(randomUUID);
                      }}
                    />
                  </div>
                  <Button
                    size="icon-sm-pill"
                    aria-label={gt`Send message`}
                    disabled={disabled}
                    onClick={() => void reply.send(randomUUID)}
                  >
                    {reply.sending ? <Spinner size="sm" /> : <ArrowUpIcon aria-hidden />}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}

/** Environments an unasked connect was tried for; a failed one waits for the button after that. */
const autoConnectTried = new Set<string>();

const NO_ATTACHMENT_URLS: ReadonlyMap<string, string> = new Map();
const noAttachmentUrls = () => NO_ATTACHMENT_URLS;
const ignore = () => {};

/**
 * A linked environment's thread, streamed through the environment this client is connected to
 * and drawn by the usual timeline. Key it by its surface id.
 */
export function LinkedThread(props: {
  /** The thread whose panel shows it as a tab, or null on the main screen. */
  readonly panelRef: ScopedThreadRef | null;
  readonly surface: LinkedThreadSurface;
  /** Whether it is showing; the stream runs only while it is. */
  readonly visible: boolean;
  /** What sits above the timeline on the main screen; a tab already names the thread. */
  readonly renderHeader?: (title: string) => ReactNode;
  /** Connect once without being asked; what it cannot do alone is left to the button. */
  readonly autoConnect?: boolean;
}) {
  const { surface, panelRef } = props;
  const gt = useGT();
  const m = useMessages();
  const via = useEnvironmentLabel(surface.viaEnvironmentId) ?? gt`this environment`;
  const { view, error, retry } = useLinkedThreadView(panelRef, surface, props.visible);
  const [turnItemSource] = useState(() => linkedThreadItemSource(surface));
  const label = surface.label;
  const projection = view?.thread.projection ?? null;
  const connection = useConnectLinkedEnvironment(panelRef, surface);
  const connectState = connection.state;
  const connecting = connectState.phase === "connecting";
  const autoConnect = useEffectEvent(() => {
    if (props.autoConnect !== true || autoConnectTried.has(surface.environmentId)) return;
    autoConnectTried.add(surface.environmentId);
    void connection.connect({ unasked: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairing starts a network exchange with another machine, once when a moved thread opens
  useEffect(() => autoConnect(), []);
  const connect = async () => {
    const outcome = await connection.connect();
    if (outcome.type === "connected") {
      toastManager.add({
        type: "success",
        title: gt`Connected to ${{ label }}`,
        description: gt`This device is paired with it and can use its threads.`,
      });
    }
  };
  const connectNotice: ComposerBannerStackItem | null =
    connectState.phase === "connecting"
      ? {
          id: "connecting",
          variant: "info",
          icon: <Spinner size="sm" />,
          title: gt`Connecting to ${{ label }}…`,
        }
      : connectState.phase === "unreachable"
        ? {
            id: "unreachable",
            variant: "warning",
            icon: <PlugIcon />,
            title: gt`${{ label: connectState.label }} is not reachable from this device`,
            description: gt`Join a network it is on, such as its Tailscale network, and try again. You can keep reading here.`,
          }
        : connectState.phase === "manual"
          ? {
              id: "manual",
              variant: "info",
              icon: <PlugIcon />,
              title: gt`${{ label: connectState.prefill.label }} needs a pairing code`,
              description: gt`Create one on it, then add it to this device as an environment.`,
              actions: (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => connection.addWithCode(connectState.prefill)}
                >
                  <T>Enter code</T>
                </Button>
              ),
            }
          : null;
  const failure = error === null ? null : linkedThreadFailure(error, { via, label }, m);
  const retryAction = failure?.retryable ? (
    <AlertAction>
      <Button size="sm" variant="outline" onClick={retry}>
        <T>Try again</T>
      </Button>
    </AlertAction>
  ) : null;
  // A file or visual lives on the linked environment, which this client has no way to ask.
  const renderHtmlRender = useStableCallback(() => (
    <p className="chat-content-lane text-xs text-muted-foreground">
      {gt`Open this thread on ${{ label }} to see this visual.`}
    </p>
  ));
  const working = projection !== null && isLinkedThreadWorking(projection);
  const historyControls: MessagesTimelineHistoryControls | undefined =
    view === null || view.thread.historyCursor === null
      ? undefined
      : {
          hasMoreHistory: true,
          loading: view.history.loading,
          error: view.history.failed ? gt`Could not load earlier turns. Try again.` : null,
          onLoadEarlier: view.loadEarlier,
        };
  return (
    // `data-chat-canvas` gives the timeline the side gutters it has in a thread's own chat.
    <div
      data-chat-canvas
      className="flex h-full min-h-0 flex-col [--chat-lane-inset-end:0px] [--chat-lane-inset-start:0px] [--chat-timeline-gutter:0px]"
    >
      {props.renderHeader?.(
        linkedThreadTitle(
          { title: projection?.thread.title || surface.title },
          gt`Thread on ${{ label }}`,
        ),
      )}
      {projection === null ? (
        <>
          <div className="chat-composer-lane min-h-0 flex-1 overflow-y-auto py-3">
            <div className="chat-content-lane">
              {failure === null ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner size="sm" />
                  <T>
                    Reading from <Var>{label}</Var>…
                  </T>
                </div>
              ) : (
                <Alert variant="error">
                  <AlertTitle>{failure.title}</AlertTitle>
                  <AlertDescription>{failure.detail}</AlertDescription>
                  {retryAction}
                </Alert>
              )}
            </div>
          </div>
          <LinkedThreadComposer
            surface={surface}
            via={via}
            working={false}
            notice={connectNotice}
            offline={true}
            connecting={connecting}
            onConnect={() => void connect()}
          />
        </>
      ) : (
        <ReadOnlyThreadTimeline
          // No ":" so the timeline finds no environment thread behind the key.
          threadKey={`linked-${encodeURIComponent(surface.id)}`}
          projection={projection}
          historyControls={historyControls}
          turnItemSource={turnItemSource}
          attachmentUrls={noAttachmentUrls}
          onImageExpand={ignore}
          onFileOpen={ignore}
          renderHtmlRender={renderHtmlRender}
        >
          {() => (
            <>
              {failure === null ? null : (
                <div className="chat-composer-lane shrink-0 pb-2">
                  <div className="chat-content-lane">
                    <Alert variant="warning">
                      <AlertTitle>{failure.title}</AlertTitle>
                      <AlertDescription>
                        {failure.detail} <T>Showing what was read before.</T>
                      </AlertDescription>
                      {retryAction}
                    </Alert>
                  </div>
                </div>
              )}
              <LinkedThreadComposer
                surface={surface}
                via={via}
                working={working}
                notice={connectNotice}
                offline={failure !== null || !props.visible}
                connecting={connecting}
                onConnect={() => void connect()}
              />
            </>
          )}
        </ReadOnlyThreadTimeline>
      )}
    </div>
  );
}

/** A linked environment's thread as a right panel tab. Key it by its surface id. */
export function LinkedThreadPane(props: {
  /** The thread whose panel shows the tab. */
  readonly panelRef: ScopedThreadRef;
  readonly surface: LinkedThreadSurface;
  /** Whether the tab is showing. */
  readonly visible: boolean;
  readonly onBackToSubagents?: (() => void) | undefined;
  readonly onOpenInMainView?: (() => void) | undefined;
  readonly onClose?: (() => void) | undefined;
}) {
  const renderHeader =
    props.onBackToSubagents || props.onOpenInMainView
      ? (title: string) => (
          <SubagentPaneHeader
            title={title}
            onBackToSubagents={props.onBackToSubagents}
            onOpenInMainView={props.onOpenInMainView}
            onClose={props.onClose}
            trailing={
              <span className="shrink-0 text-2xs text-muted-foreground">
                <T>
                  on <Var>{props.surface.label}</Var>
                </T>
              </span>
            }
          />
        )
      : undefined;
  return (
    <LinkedThread
      panelRef={props.panelRef}
      surface={props.surface}
      visible={props.visible}
      {...(renderHeader ? { renderHeader } : {})}
    />
  );
}
