import {
  AuthOrchestrationReadScope,
  beadsIsSetUp,
  type BeadsProjectStatus,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CircleDotIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { cn } from "~/lib/utils";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

/**
 * The thread's main control while the project has a Beads database: its ready and in-progress
 * counts, and its ready beads. The Git menu stays beside it.
 */
function BeadsThreadControl(props: {
  readonly status: BeadsProjectStatus;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { copyToClipboard } = useCopyToClipboard();
  const { status } = props;
  const counts = status.counts;
  const unhealthy = status.state !== "running";
  const summary =
    counts === null
      ? null
      : gt`${{ ready: counts.ready }} ready · ${{ inProgress: counts.inProgress }} active`;

  return (
    <Menu
      onOpenChange={(open) => {
        if (open) props.onOpen();
      }}
    >
      <MenuTrigger
        render={
          <ThreadDetailsControl
            data-toolbar-control=""
            variant="ghost"
            size="xs"
            part="primary"
            panel
          />
        }
      >
        {unhealthy ? (
          <TriangleAlertIcon className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-warning")} />
        ) : (
          <CircleDotIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        )}
        <span className={cn("ml-0.5 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
          <T>Beads</T>
        </span>
        {summary ? " " : null}
        {summary ? (
          <span className="ms-auto ps-2 font-mono text-xs text-muted-foreground tabular-nums">
            {summary}
          </span>
        ) : null}
      </MenuTrigger>
      <MenuPopup align="start" className="w-80">
        {unhealthy ? (
          <MenuGroup>
            <MenuGroupLabel>
              {status.state === "embedded" ? (
                <T>Beads cannot open this database</T>
              ) : (
                <T>Beads is not running</T>
              )}
            </MenuGroupLabel>
            <p className="px-2 pb-1.5 text-xs text-muted-foreground wrap-anywhere">
              {status.error ?? gt`It starts the next time a thread or agent uses it.`}
            </p>
          </MenuGroup>
        ) : status.ready.length === 0 ? (
          <MenuItem disabled>
            <T>Nothing ready in this project</T>
          </MenuItem>
        ) : (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Ready in this project</T>
            </MenuGroupLabel>
            {status.ready.map((issue) => (
              <MenuItem
                key={issue.id}
                title={gt`Copy ${{ id: issue.id }}`}
                onClick={() => copyToClipboard(issue.id, undefined)}
              >
                <span className="w-7 shrink-0 font-mono text-xs text-muted-foreground">
                  P{issue.priority}
                </span>
                <span className="min-w-0 flex-1 truncate">{issue.title}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{issue.id}</span>
              </MenuItem>
            ))}
          </MenuGroup>
        )}
        <MenuSeparator />
        <MenuItem onClick={props.onOpen}>
          <T>Refresh</T>
        </MenuItem>
        <MenuItem onClick={() => void navigate({ to: "/settings/beads" })}>
          <T>Beads settings</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** Beads in the main control only once this project is known to have a database; Git otherwise. */
export function beadsPrimaryFor(
  status: BeadsProjectStatus | null,
  onOpen: () => void,
): ReactNode | undefined {
  if (status === null || !beadsIsSetUp(status.state)) return undefined;
  return <BeadsThreadControl status={status} onOpen={onOpen} />;
}

export function useBeadsPrimary(environmentId: EnvironmentId, projectId: ProjectId) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const enabled =
    useEnvironmentSettings(environmentId, (settings) => settings.beads.enabled) && canRead;
  const query = useEnvironmentQuery(
    enabled ? serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId } }) : null,
  );
  return enabled ? beadsPrimaryFor(query.data, query.refresh) : undefined;
}
