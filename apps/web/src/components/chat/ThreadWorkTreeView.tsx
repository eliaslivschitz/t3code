import type { ThreadWorkTree, WorkBranch } from "@t3tools/client-runtime/thread-overview";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  GitForkIcon,
  TriangleAlertIcon,
  Clock3Icon,
  ChevronDownIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

const tones = {
  active: { Icon: CircleDotIcon, color: "text-sky-600 dark:text-sky-400" },
  waiting: { Icon: Clock3Icon, color: "text-amber-700 dark:text-amber-400" },
  done: { Icon: CircleCheckIcon, color: "text-emerald-700 dark:text-emerald-400" },
  failed: { Icon: TriangleAlertIcon, color: "text-destructive" },
  neutral: { Icon: CircleDashedIcon, color: "text-muted-foreground" },
};
export function ThreadWorkTreeView({ tree }: { tree: ThreadWorkTree }) {
  const { Icon, color } = tones[tree.tone];
  return (
    <section aria-label={tree.title} className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <h3 className="flex grow items-center gap-2 font-medium text-foreground">
          <GitForkIcon className="size-4 rotate-180" />
          {tree.title}
        </h3>
        <span className="tabular-nums">{tree.stats}</span>
      </div>
      <div className="mt-3 rounded-xl border border-border bg-muted/35 px-3 py-2.5" role="status">
        <div className="flex items-center gap-2 font-semibold">
          <Icon className={cn("size-4 shrink-0", color)} />
          <span dir="auto" className="[overflow-wrap:anywhere]">
            {tree.status}
          </span>
        </div>
        {tree.detail && (
          <p
            dir="auto"
            className="mt-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
          >
            {tree.detail}
          </p>
        )}
      </div>
      <ol className="ms-3.5">
        {tree.branches.map((row) => (
          <Branch key={row.id} row={row} tree={tree} />
        ))}
      </ol>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{tree.method}</p>
    </section>
  );
}
function Branch({ row, tree }: { row: WorkBranch; tree: ThreadWorkTree }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(5);
  const { Icon, color } = tones[row.tone];
  const size = row.children.length;
  const expandable =
    size > 0 || row.text.length > 95 || row.text.includes("\n") || row.detail.length > 65;
  const content = (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        <span className="font-medium">{row.label}</span>
        <span
          dir="auto"
          className={cn(
            "text-muted-foreground tabular-nums [overflow-wrap:anywhere]",
            !open && "line-clamp-2",
          )}
        >
          {row.detail}
        </span>
        {expandable && (
          <ChevronDownIcon
            aria-hidden
            className={cn("ms-auto size-3.5 shrink-0 text-muted-foreground", open && "rotate-180")}
          />
        )}
      </span>
      <span
        dir="auto"
        className={cn(
          "mt-0.5 block whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]",
          !open && expandable && "line-clamp-2",
        )}
      >
        {row.text}
      </span>
    </>
  );
  return (
    <li className="relative min-w-0 ps-5 pt-2 before:absolute before:inset-s-0 before:inset-y-0 before:border-s before:border-border last:before:bottom-auto last:before:h-6">
      <span aria-hidden className="absolute start-0 top-6 w-4 border-t border-border" />
      <Icon
        aria-hidden
        className={cn("absolute -start-1.5 top-[18px] size-3.5 rounded-full bg-background", color)}
      />
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="block w-full min-w-0 rounded-lg px-2 py-2 text-start hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {content}
        </button>
      ) : (
        <div className="px-2 py-2">{content}</div>
      )}
      {open && size > 0 && (
        <>
          <ol className="ms-3">
            {row.children.slice(0, limit).map((child) => (
              <Branch row={child} key={child.id} tree={tree} />
            ))}
          </ol>
          {size > limit && (
            <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 20)}>
              {tree.more}
            </Button>
          )}
        </>
      )}
    </li>
  );
}
