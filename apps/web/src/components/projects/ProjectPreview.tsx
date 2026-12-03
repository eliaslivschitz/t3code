import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  PreviewSessionSnapshot,
  ProjectDashboard,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { ExternalLinkIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { ServerBrowserSurface } from "../../browser/ServerBrowserSurface";
import { useRendersServerTabNatively } from "../../browser/previewRuntime";
import { useActivePreviewSessions } from "../../previewStateStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { previewEnvironment } from "../../state/preview";
import { Button } from "../ui/button";

export function ProjectPreview({
  environmentId,
  threads,
}: {
  environmentId: EnvironmentId;
  threads: ProjectDashboard["threads"];
}) {
  const gt = useGT();
  const sessions = useActivePreviewSessions();
  let latest: { ref: ScopedThreadRef; tab: PreviewSessionSnapshot } | undefined;
  for (const thread of threads) {
    if (thread.archivedAt || thread.source === "bb") continue;
    const ref = scopeThreadRef(environmentId, thread.threadId);
    const state = sessions[scopedThreadKey(ref)];
    if (!state) continue;
    for (const tab of Object.values(state.sessions)) {
      if (tab.navStatus._tag === "Success" && (!latest || latest.tab.updatedAt < tab.updatedAt)) {
        latest = { ref, tab };
      }
    }
  }
  if (!latest) return null;
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold">{gt`Preview`}</h2>
      <ProjectPreviewTab
        key={scopedThreadKey(latest.ref) + latest.tab.tabId}
        threadRef={latest.ref}
        tab={latest.tab}
      />
    </section>
  );
}

export function ThreadPreviewLookup({ threadRef }: { threadRef: ScopedThreadRef }) {
  const result = useEnvironmentQuery(
    previewEnvironment.list({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
    useMessages(),
  );
  const latest = result.data?.sessions
    .filter((tab) => tab.navStatus._tag === "Success")
    .reduce<PreviewSessionSnapshot | null>(
      (last, tab) => (!last || last.updatedAt < tab.updatedAt ? tab : last),
      null,
    );
  return latest ? (
    <ProjectPreviewTab key={latest.tabId} threadRef={threadRef} tab={latest} />
  ) : null;
}

function ProjectPreviewTab({
  threadRef,
  tab,
}: {
  threadRef: ScopedThreadRef;
  tab: PreviewSessionSnapshot;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const native = useRendersServerTabNatively(threadRef.environmentId, tab);
  const [visible, setVisible] = useState(false);
  const open = (tabId: string) => {
    useRightPanelStore.getState().openBrowser(threadRef, tabId);
    void navigate({ to: "/$environmentId/$threadId", params: threadRef });
  };
  if (tab.navStatus._tag !== "Success") return null;
  return (
    <div className="overflow-hidden rounded-md border">
      <div className="flex flex-wrap items-center gap-3 p-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">
            {tab.navStatus.title || tab.navStatus.url}
          </div>
          {tab.navStatus.title && (
            <div className="truncate text-xs text-muted-foreground">{tab.navStatus.url}</div>
          )}
        </div>
        {tab.runtime === "server" && !native && (
          <Button
            variant="outline"
            size="sm"
            aria-expanded={visible}
            onClick={() => setVisible(!visible)}
          >
            {visible ? gt`Hide preview` : gt`Show preview`}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => open(tab.tabId)}>
          <ExternalLinkIcon />
          {gt`Open in thread`}
        </Button>
      </div>
      {visible && (
        <div className="relative aspect-video max-h-96 border-t">
          <ServerBrowserSurface
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            tabId={tab.tabId}
            visible
            followSize={false}
            onPopup={open}
            className="size-full"
          />
        </div>
      )}
    </div>
  );
}
