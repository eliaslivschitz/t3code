import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { LayoutTemplateIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useThreadShell } from "../../state/entities";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { useThreadPage, useThreadPageSeenStore } from "./useThreadPage";

export function ThreadPagePanel(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const [reloads, setReloads] = useState(0);
  const page = useThreadPage(threadRef, { enabled: true, reloads });
  const markSeen = useThreadPageSeenStore((state) => state.markSeen);
  const seenRevision = page._tag === "Ready" ? page.revision : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the revision on screen in the persisted seen store that drives the header's updated dot
  useEffect(() => {
    if (seenRevision !== null) markSeen(scopedThreadKey(threadRef), seenRevision);
  }, [markSeen, seenRevision, threadRef]);

  const reload = () => setReloads((count) => count + 1);
  if (page._tag === "Loading") return null;
  if (page._tag !== "Ready") {
    const missing = page._tag === "Missing";
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LayoutTemplateIcon />
          </EmptyMedia>
          <EmptyTitle>
            {missing ? <T>No thread page yet</T> : <T>Thread page unavailable</T>}
          </EmptyTitle>
          <EmptyDescription>
            {missing ? (
              <T>
                Ask the agent to build this thread's page: status, decisions, links, files and
                commands in one place it keeps up to date.
              </T>
            ) : (
              <T>The page could not be loaded from this environment.</T>
            )}
          </EmptyDescription>
        </EmptyHeader>
        <Button variant="outline" size="sm" onClick={reload}>
          <RefreshCwIcon />
          <T>Check again</T>
        </Button>
      </Empty>
    );
  }
  return (
    <div className="relative size-full">
      {/* The frame keeps the URL it mounted with, so the reader's place survives re-mints
          until the file changes or they reload, which picks up the newest URL. */}
      <HtmlRenderDocument
        key={`${page.revision}:${reloads}`}
        src={page.src}
        title={shell?.title ?? gt`Thread page`}
        threadRef={threadRef}
        className="block size-full"
      />
      <div className="absolute top-2 right-2">
        <Button variant="ghost" size="icon-sm" aria-label={gt`Reload thread page`} onClick={reload}>
          <RefreshCwIcon />
        </Button>
      </div>
    </div>
  );
}
