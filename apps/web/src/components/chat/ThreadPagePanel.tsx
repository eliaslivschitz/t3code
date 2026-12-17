import { useAtomValue } from "@effect/atom-react";
import { overviewRevision } from "@t3tools/client-runtime/thread-overview";
import { environmentThreadShells } from "../../state/threads";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectScript, ScopedThreadRef } from "@t3tools/contracts";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import { parseThreadPageScripts } from "@t3tools/shared/threadPage";
import { T, useGT, useMessages } from "gt-react";
import {
  LayoutGridIcon,
  LayoutTemplateIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  TerminalIcon,
} from "lucide-react";
import { Activity, use, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useThreadShell } from "../../state/entities";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadOpensOnPageToggle } from "./ThreadOpensOnPageToggle";
import { ThreadPageToolbar } from "./threadPageToolbar";
import { ThreadOverview } from "./ThreadOverview";
import { useThreadPage, useThreadPageSeenStore } from "./useThreadPage";
import { ThreadPageVoice, type ThreadPageVoiceHandle } from "./ThreadPageVoice";
import { useThreadPageInteractions } from "./useThreadPageInteractions";

export interface ThreadPageTerminalActions {
  readonly projectScripts: ReadonlyArray<ProjectScript>;
  readonly onRunScript: (script: ProjectScript) => void;
  readonly onOpenTerminal: () => void;
}

export function ThreadPagePanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly terminal?: ThreadPageTerminalActions | undefined;
}) {
  const gt = useGT();
  const toolbar = use(ThreadPageToolbar);
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const [reloads, setReloads] = useState(0);
  const page = useThreadPage(threadRef, { enabled: true, reloads });
  const markSeen = useThreadPageSeenStore((state) => state.markSeen);
  const threadKey = scopedThreadKey(threadRef);
  const [overview, setOverview] = useState<{ key: string; open: boolean } | null>(null);
  const completed = overviewRevision(
    useAtomValue(environmentThreadShells.sideChatsAtom(threadRef)),
  );
  const previous = useRef({ threadKey, completed });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a completed overview side chat can replace the server attachment without a parent run
  useEffect(() => {
    const before = previous.current;
    previous.current = { threadKey, completed };
    if (before.threadKey === threadKey && before.completed !== completed) {
      setReloads((count) => count + 1);
      setOverview(null);
    }
  }, [completed, threadKey]);
  const showOverview = overview?.key === threadKey && overview.open;
  const seenRevision = !showOverview && page._tag === "Ready" ? page.revision : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the revision on screen in the persisted seen store that drives the header's updated dot
  useEffect(() => {
    if (seenRevision !== null) markSeen(scopedThreadKey(threadRef), seenRevision);
  }, [markSeen, seenRevision, threadRef]);

  const pageSrc = page._tag === "Ready" ? page.src : null;
  const hasTerminal = props.terminal !== undefined;
  const [pageScripts, setPageScripts] = useState<{
    readonly src: string;
    readonly scripts: ReadonlyArray<ProjectScript>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the scripts the page declares from the server each time its file changes
  useEffect(() => {
    if (pageSrc === null || !hasTerminal) return;
    let cancelled = false;
    void fetch(pageSrc, { cache: "no-store" })
      .then((response) => (response.ok ? response.text() : ""))
      .then(
        (html) => {
          if (!cancelled) setPageScripts({ src: pageSrc, scripts: parseThreadPageScripts(html) });
        },
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [pageSrc, hasTerminal]);
  const threadScripts =
    pageScripts !== null && pageScripts.src === pageSrc ? pageScripts.scripts : [];

  const voice = useRef<ThreadPageVoiceHandle>(null);
  const [listening, setListening] = useState(false);
  const interactions = useThreadPageInteractions(threadRef, {
    visible: pageSrc !== null && !showOverview,
    speech: {
      take: (heldMs) => voice.current?.take(heldMs) ?? Promise.resolve(undefined),
      restore: (said) => voice.current?.restore(said),
    },
  });

  const reload = () => setReloads((count) => count + 1);
  const terminalMenu =
    props.terminal === undefined ? null : (
      <ThreadPageTerminalMenu terminal={props.terminal} threadScripts={threadScripts} />
    );
  const opensOnPageToggle = <ThreadOpensOnPageToggle threadRef={threadRef} />;
  if (page._tag === "Loading") return null;
  if (page._tag === "Missing")
    return (
      <ThreadOverview
        key={scopedThreadKey(threadRef)}
        threadRef={threadRef}
        terminalMenu={
          <>
            {opensOnPageToggle}
            {terminalMenu}
          </>
        }
        reload={reload}
      />
    );
  if (page._tag !== "Ready") {
    return (
      <div className="relative size-full">
        <div className="absolute top-2 right-2 flex gap-1">
          {opensOnPageToggle}
          {terminalMenu}
        </div>
        <Empty className="h-full">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutTemplateIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>Thread page unavailable</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>The page could not be loaded from this environment.</T>
            </EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" size="sm" onClick={reload}>
            <RefreshCwIcon />
            <T>Check again</T>
          </Button>
        </Empty>
      </div>
    );
  }
  const destination = showOverview ? gt`Thread page` : gt`Thread overview`;
  return (
    <div className="size-full">
      {toolbar &&
        createPortal(
          <>
            {opensOnPageToggle}
            <SharedTooltipTrigger
              label={destination}
              side="bottom"
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Switch to ${{ label: destination }}`}
                  onClick={() => setOverview({ key: threadKey, open: !showOverview })}
                />
              }
            >
              {showOverview ? <LayoutTemplateIcon /> : <LayoutGridIcon />}
            </SharedTooltipTrigger>
            {interactions.canOperate && !showOverview ? (
              <ThreadPageVoice ref={voice} threadRef={threadRef} onListeningChange={setListening} />
            ) : null}
            {terminalMenu}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Reload thread page`}
              onClick={reload}
            >
              <RefreshCwIcon />
            </Button>
          </>,
          toolbar,
        )}
      {overview?.key === threadKey && (
        <Activity mode={showOverview ? "visible" : "hidden"}>
          <ThreadOverview key={threadKey} threadRef={threadRef} />
        </Activity>
      )}
      <div className="size-full" hidden={showOverview}>
        {/* The frame keeps the URL it mounted with, so the reader's place survives re-mints
          until the file changes or they reload, which picks up the newest URL. */}
        <HtmlRenderDocument
          key={`${page.revision}:${reloads}`}
          src={page.src}
          title={shell?.title ?? gt`Thread page`}
          threadRef={threadRef}
          className="block size-full"
          threadPage={{
            state: interactions.state,
            listening,
            onRequest: interactions.onRequest,
          }}
        />
      </div>
    </div>
  );
}

function ThreadPageTerminalMenu(props: {
  readonly terminal: ThreadPageTerminalActions;
  readonly threadScripts: ReadonlyArray<ProjectScript>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { terminal, threadScripts } = props;
  const scriptItem = (script: ProjectScript) => (
    <MenuItem key={script.id} title={script.command} onClick={() => terminal.onRunScript(script)}>
      <PlayIcon aria-hidden />
      <MenuItemLabel>{projectScriptMenuLabel(script, messages)}</MenuItemLabel>
    </MenuItem>
  );
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={gt`Terminal and scripts`} />}
      >
        <TerminalIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="w-80">
        {threadScripts.length > 0 ? (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Thread scripts</T>
            </MenuGroupLabel>
            {threadScripts.map(scriptItem)}
          </MenuGroup>
        ) : null}
        {terminal.projectScripts.length > 0 ? (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Project scripts</T>
            </MenuGroupLabel>
            {terminal.projectScripts.map(scriptItem)}
          </MenuGroup>
        ) : null}
        {threadScripts.length > 0 || terminal.projectScripts.length > 0 ? <MenuSeparator /> : null}
        <MenuItem onClick={terminal.onOpenTerminal}>
          <PlusIcon aria-hidden />
          <MenuItemLabel>
            <T>Open new terminal</T>
          </MenuItemLabel>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
