import { overviewRevision } from "@t3tools/client-runtime/thread-overview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import { parseThreadPageScripts, threadPageAttachmentId } from "@t3tools/shared/threadPage";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { Activity, useEffect, useEffectEvent, useRef, useState } from "react";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { FilePreviewModal } from "../../components/ui/FilePreviewModal";
import { useAttachmentDocument } from "../../lib/attachmentDocument";
import { useHardwareBack } from "../../lib/backHandler";
import { useSideChats, useThreadShell } from "../../state/entities";
import {
  requestThreadPageSync,
  saveCachedThreadPageState,
  useCachedThreadPage,
} from "../../state/threadPageCache";
import { AttachmentDocumentBody } from "../files/AttachmentDocumentBody";
import { useAttachmentFileMenu } from "../files/useAttachmentFileMenu";
import { threadTerminalMenu } from "./ThreadGitControls";
import { ThreadOverview } from "./ThreadOverview";
import { useOpensOnPageMenuItem } from "./useOpenOnThreadPage";
import { useThreadStatistics } from "./useThreadStatistics";
import { useThreadTerminalControls } from "./useThreadTerminalControls";

/** What the thread's bar shows and does while the page is open. */
export interface ThreadPageControls {
  readonly subtitle: string;
  readonly overviewShown: boolean;
  /** Missing while there is no page to switch to. */
  readonly showOverview: ((shown: boolean) => void) | undefined;
  readonly menu: AppBarMenu;
}

/** The thread's own page, in the place of its conversation. */
export function ThreadPagePane(props: {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly onClose: () => void;
  readonly publish: (controls: ThreadPageControls | null) => void;
}) {
  const { threadRef, publish } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const name = props.title || gt`Thread page`;
  const document = useAttachmentDocument({
    name,
    mimeType: "text/html",
    sizeBytes: 0,
    attachmentId: threadPageAttachmentId(threadId)!,
    environmentId,
    attachment: null,
  });
  const { uri, resource } = document;
  const cached = useCachedThreadPage(threadRef);
  const localPage =
    cached.entry && !cached.entry.meta.missing && cached.entry.html !== null
      ? { html: cached.entry.html, fileRevision: cached.entry.meta.fileRevision }
      : null;
  const missing =
    cached.entry?.meta.missing === true ||
    (cached.loaded && localPage === null && document.errorMissing);
  const [overviewAsked, setOverviewAsked] = useState<boolean | null>(null);
  const overviewShown = missing || overviewAsked === true;
  const { view: statistics } = useThreadStatistics(overviewShown ? null : threadRef);
  const [viewerOpen, setViewerOpen] = useState(false);
  const reload = () => {
    requestThreadPageSync(threadRef, { force: true });
    document.retry();
  };

  const [remoteScripts, setRemoteScripts] = useState<{
    readonly uri: string;
    readonly scripts: ReadonlyArray<ProjectScript>;
  } | null>(null);
  const readsRemoteScripts = localPage === null && cached.loaded;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads scripts from the remote page only when no cached copy is already on the phone
  useEffect(() => {
    if (!uri || !readsRemoteScripts) return;
    let cancelled = false;
    void fetch(uri, { headers: { "Cache-Control": "no-cache" } })
      .then((response) => (response.ok ? response.text() : ""))
      .then(
        (html) => {
          if (!cancelled) setRemoteScripts({ uri, scripts: parseThreadPageScripts(html) });
        },
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [uri, readsRemoteScripts]);
  const terminal = threadTerminalMenu(
    useThreadTerminalControls({
      enabled: navigation.getState()?.routeNames.includes("ThreadTerminal") === true,
      threadScripts:
        localPage !== null
          ? (cached.entry?.meta.scripts ?? [])
          : remoteScripts?.uri === uri
            ? remoteScripts.scripts
            : [],
    }),
    messages,
  );
  const opensHere = useOpensOnPageMenuItem(threadRef);
  const fileMenu = useAttachmentFileMenu(document, {
    onOpenViewer: () => setViewerOpen(true),
    rows: [
      // One menu for both: the bar also holds the thread's three views.
      ...(terminal === null
        ? []
        : [
            {
              id: "terminal",
              title: terminal.title,
              icon: "terminal",
              items: terminal.items,
            },
          ]),
      ...(opensHere ? [opensHere] : []),
    ],
  });
  const hasPage = localPage !== null || (uri !== null && !missing);
  const controls: ThreadPageControls = {
    subtitle: overviewShown ? gt`Thread overview` : (statistics?.line ?? gt`Thread page`),
    overviewShown,
    showOverview: hasPage ? setOverviewAsked : undefined,
    menu: fileMenu,
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the thread's bar lies outside this pane and shows what the page reports
  useEffect(() => publish(controls), [controls, publish]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the bar forgets the page once it is gone
  useEffect(() => () => publish(null), [publish]);

  const { onClose } = props;
  useHardwareBack(true, () => {
    onClose();
    return true;
  });

  return (
    <>
      <PageUpdates
        threadRef={threadRef}
        onOverview={() => {
          reload();
          setOverviewAsked(null);
        }}
      />
      {missing || overviewAsked !== null ? (
        <Activity mode={overviewShown ? "visible" : "hidden"}>
          <ThreadOverview
            threadRef={threadRef}
            onBack={onClose}
            reload={reload}
            onOpenPage={hasPage ? () => setOverviewAsked(false) : undefined}
          />
        </Activity>
      ) : null}
      {overviewShown ? null : (
        <AttachmentDocumentBody
          document={document}
          name={name}
          environmentId={environmentId}
          htmlRender
          threadPage
          threadPageOf={threadRef}
          localPage={localPage}
          localPageChecked={cached.loaded}
          localPageState={cached.entry?.meta.state ?? null}
          onThreadPageState={(state) => saveCachedThreadPageState(threadRef, state)}
          onRetry={reload}
          nativeViewer={null}
          nativeError={null}
          onOpenNative={() => setViewerOpen(true)}
        />
      )}
      {viewerOpen ? (
        <FilePreviewModal
          source={{ kind: "document", name, mimeType: "text/html", environmentId, resource }}
          onRequestClose={() => setViewerOpen(false)}
        />
      ) : null}
    </>
  );
}

/** Asks for a newer page as the pane opens and whenever something that writes the page moved. */
function PageUpdates(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOverview: () => void;
}) {
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const run = `${shell?.latestRun?.runId ?? ""}:${shell?.latestRun?.completedAt ?? ""}:${
    shell?.pendingBackgroundTasks.length ?? 0
  }`;
  const overviews = overviewRevision(useSideChats(threadRef));
  const previous = useRef({ run, overviews });
  const onMoved = useEffectEvent((before: typeof previous.current) => {
    if (before.overviews !== overviews) return props.onOverview();
    requestThreadPageSync(threadRef, { force: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the thread's run, its children and its overview side chats write the page on the server
  useEffect(() => {
    const before = previous.current;
    previous.current = { run, overviews };
    void onMoved(before);
  }, [run, overviews]);
  return null;
}
