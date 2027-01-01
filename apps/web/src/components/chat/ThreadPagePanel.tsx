import { useAtomValue } from "@effect/atom-react";
import { fileLinkPanelTarget } from "@t3tools/client-runtime/project-entry-path";
import { overviewRevision } from "@t3tools/client-runtime/thread-overview";
import { environmentThreadShells } from "../../state/threads";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import { parseThreadPageScripts } from "@t3tools/shared/threadPage";
import { T, useGT, useMessages } from "gt-react";
import {
  HouseIcon,
  LayoutGridIcon,
  LayoutTemplateIcon,
  MoreHorizontalIcon,
  PlayIcon,
  RefreshCwIcon,
  TerminalIcon,
} from "lucide-react";
import { Activity, useEffect, useRef, useState } from "react";

import { useThreadShell } from "../../state/entities";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { resolvePanelFilePath, threadPanelRoot } from "./ChatMarkdownMedia";
import { useThreadOpensOnPage } from "./ThreadOpensOnPageToggle";
import { ThreadOverview } from "./ThreadOverview";
import { ThreadStatisticsLine } from "./ThreadStatistics";
import { useThreadPage, useThreadPageSeenStore } from "./useThreadPage";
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
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const [reloads, setReloads] = useState(0);
  const latest = useThreadPage(threadRef, { enabled: true, reloads });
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
  const interactions = useThreadPageInteractions(threadRef, {
    visible: latest._tag === "Ready" && !showOverview,
  });
  // A new iframe commits in-progress text as though the reader had left.
  const [held, setHeld] = useState({ threadKey, page: latest, reloads });
  const hold =
    interactions.editing &&
    held.threadKey === threadKey &&
    held.page._tag === "Ready" &&
    latest._tag === "Ready";
  const page = hold ? held.page : latest;
  const generation = hold ? held.reloads : reloads;
  if (
    !hold &&
    (held.threadKey !== threadKey ||
      held.reloads !== reloads ||
      held.page._tag !== latest._tag ||
      (held.page._tag === "Ready" &&
        latest._tag === "Ready" &&
        held.page.revision !== latest.revision))
  ) {
    setHeld({ threadKey, page: latest, reloads });
  }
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

  const reload = () => setReloads((count) => count + 1);
  const actionsMenu = (
    <ThreadPageActionsMenu
      threadRef={threadRef}
      terminal={props.terminal}
      threadScripts={threadScripts}
      onReload={reload}
    />
  );
  if (page._tag === "Loading") return null;
  if (page._tag === "Missing")
    return (
      <ThreadOverview
        key={scopedThreadKey(threadRef)}
        threadRef={threadRef}
        terminalMenu={actionsMenu}
      />
    );
  if (page._tag !== "Ready") {
    return (
      <div className="relative size-full">
        <div className="absolute top-2 right-2 flex gap-1">{actionsMenu}</div>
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
  return (
    <div className="flex size-full min-h-0 flex-col">
      <div
        className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5"
        data-thread-page-subbar
      >
        <ToggleGroup
          aria-label={gt`Thread page view`}
          value={[showOverview ? "overview" : "page"]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "page" || next === "overview") {
              setOverview({ key: threadKey, open: next === "overview" });
            }
          }}
        >
          <ToggleGroupItem value="page">
            <LayoutTemplateIcon className="size-3.5" aria-hidden />
            <T context="thread page view switcher">Page</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="overview">
            <LayoutGridIcon className="size-3.5" aria-hidden />
            <T context="thread page view switcher">Overview</T>
          </ToggleGroupItem>
        </ToggleGroup>
        {!showOverview && <ThreadStatisticsLine threadRef={threadRef} />}
        {actionsMenu}
      </div>
      <div className="relative min-h-0 flex-1">
        {overview?.key === threadKey && (
          <Activity mode={showOverview ? "visible" : "hidden"}>
            <ThreadOverview
              key={threadKey}
              threadRef={threadRef}
              onOpenPage={() => setOverview({ key: threadKey, open: false })}
            />
          </Activity>
        )}
        <div className="size-full" hidden={showOverview}>
          {/* The frame keeps the URL it mounted with, so the reader's place survives re-mints
          until the file changes or they reload, which picks up the newest URL. */}
          <HtmlRenderDocument
            key={`${threadKey}:${page.revision}:${generation}`}
            src={page.src}
            title={shell?.title ?? gt`Thread page`}
            threadRef={threadRef}
            className="block size-full"
            threadPage={{
              state: interactions.state,
              onRequest: interactions.onRequest,
              onOpenFile: (href) => {
                const root = threadPanelRoot(threadRef);
                const file = fileLinkPanelTarget(href, root);
                if (file === null) return;
                const path = resolvePanelFilePath(threadRef, file.path, root);
                openFileLinkFromChat(threadRef, path, file.line);
              },
              page: { threadRef, fileRevision: page.fileRevision },
            }}
          />
        </div>
      </div>
    </div>
  );
}

function ThreadPageActionsMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly terminal: ThreadPageTerminalActions | undefined;
  readonly threadScripts: ReadonlyArray<ProjectScript>;
  readonly onReload: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const opensOnPage = useThreadOpensOnPage(props.threadRef);
  const { terminal, threadScripts, onReload } = props;
  const scriptItem = (script: ProjectScript) => (
    <MenuItem key={script.id} title={script.command} onClick={() => terminal?.onRunScript(script)}>
      <PlayIcon aria-hidden />
      <MenuItemLabel>{projectScriptMenuLabel(script, messages)}</MenuItemLabel>
    </MenuItem>
  );
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={gt`More actions`} />}>
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="w-72">
        {opensOnPage !== null ? (
          <MenuCheckboxItem
            checked={opensOnPage.enabled}
            disabled={!opensOnPage.canOperate}
            onCheckedChange={opensOnPage.setEnabled}
          >
            <HouseIcon aria-hidden />
            <MenuItemLabel>
              <T>Open here first</T>
            </MenuItemLabel>
          </MenuCheckboxItem>
        ) : null}
        <MenuItem onClick={onReload}>
          <RefreshCwIcon aria-hidden />
          <MenuItemLabel>
            <T>Reload thread page</T>
          </MenuItemLabel>
        </MenuItem>
        {terminal !== undefined ? (
          <>
            <MenuSeparator />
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
            {threadScripts.length > 0 || terminal.projectScripts.length > 0 ? (
              <MenuSeparator />
            ) : null}
            <MenuItem onClick={terminal.onOpenTerminal}>
              <TerminalIcon aria-hidden />
              <MenuItemLabel>
                <T>Open new terminal</T>
              </MenuItemLabel>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
