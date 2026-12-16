import type { MagicComposerRouteTask } from "@t3tools/contracts";
import { mSource, msg, plural, part, useGT } from "gt-react";
import { SplitIcon } from "lucide-react";

import type { MessageResolver } from "../../i18n/messages";
import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const MAGIC_COMPOSER_ASSESS_BANNER_ID = "magic-composer-assessing";
const MAGIC_COMPOSER_ROUTE_BANNER_ID = "magic-composer-route-proposal";

function RouteTitle({ count, auto }: { readonly count: number; readonly auto: boolean }) {
  const gt = useGT();
  if (auto) return <span>{gt`Routing now. Undo to keep it all here.`}</span>;
  return (
    <span>
      {gt`${plural(
        { count },
        { one: "Send this somewhere else?", other: part`Split into ${{ count }} tasks?` },
      )}`}
    </span>
  );
}

export function RouteTaskList({
  tasks,
}: {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
}) {
  const gt = useGT();
  const projects = useProjects();
  const projectTitle = (projectId: string) =>
    projects.find((project) => project.id === projectId)?.title ?? projectId;
  const where = (task: MagicComposerRouteTask) => {
    const destination = task.destination;
    switch (destination._tag) {
      case "here":
        return gt`Stays here`;
      case "thread":
        return gt`To "${{ title: destination.title }}"`;
      case "fork":
        return gt`Fork of this thread`;
      case "new":
        return gt`New thread in ${{ project: projectTitle(destination.projectId) }}`;
    }
  };
  return (
    <ul className="space-y-0.5">
      {tasks.map((task) => (
        <li key={task.id} className="truncate">
          <span className="font-medium text-foreground">{where(task)}</span>
          <span className="text-muted-foreground"> · {task.title}</span>
        </li>
      ))}
    </ul>
  );
}

export function magicComposerAssessingBannerItem(
  onCancel: () => void,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  return {
    id: MAGIC_COMPOSER_ASSESS_BANNER_ID,
    variant: "info",
    icon: <SplitIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />,
    title: resolve(msg("Checking where this belongs…")),
    actions: (
      <Button
        size="xs"
        variant="ghost"
        onPointerDown={(event) => event.preventDefault()}
        onClick={onCancel}
      >
        {resolve(msg("Send now"))}
      </Button>
    ),
  };
}

export function magicComposerRouteBannerItem(
  input: {
    readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
    readonly auto: boolean;
    readonly busy: boolean;
    readonly onRoute: () => void;
    readonly onSendHere: () => void;
    readonly onCancel: () => void;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const preventBlur = (event: { preventDefault: () => void }) => event.preventDefault();
  return {
    id: MAGIC_COMPOSER_ROUTE_BANNER_ID,
    variant: "info",
    icon: <SplitIcon className="size-3.5 text-primary" aria-hidden="true" />,
    title: <RouteTitle count={input.tasks.length} auto={input.auto} />,
    description: <RouteTaskList tasks={input.tasks} />,
    actions: (
      <div className="flex items-center gap-1">
        {input.auto ? null : (
          <Button
            size="xs"
            variant="default"
            disabled={input.busy}
            onPointerDown={preventBlur}
            onClick={input.onRoute}
          >
            {resolve(msg("Route"))}
          </Button>
        )}
        <Button
          size="xs"
          variant={input.auto ? "default" : "ghost"}
          disabled={input.busy}
          onPointerDown={preventBlur}
          onClick={input.onSendHere}
        >
          {input.auto ? resolve(msg("Undo")) : resolve(msg("Send here"))}
        </Button>
        {input.auto ? null : (
          <Button
            size="xs"
            variant="ghost"
            disabled={input.busy}
            onPointerDown={preventBlur}
            onClick={input.onCancel}
          >
            {resolve(msg("Cancel"))}
          </Button>
        )}
      </div>
    ),
  };
}
