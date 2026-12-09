import type { MagicComposerSegment } from "@t3tools/contracts";
import { msg, part, plural, useGT } from "gt-react";
import { SplitIcon } from "lucide-react";

import { m, type MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const MAGIC_COMPOSER_ASSESS_BANNER_ID = "magic-composer-assessing";
const MAGIC_COMPOSER_SPLIT_BANNER_ID = "magic-composer-split-proposal";

function SplitBannerTitle({ count }: { readonly count: number }) {
  const gt = useGT();
  return (
    <span>
      {gt`${plural(
        { count },
        {
          one: "Split into 1 thread?",
          other: part`Split into ${{ count }} threads?`,
        },
      )}`}
    </span>
  );
}

export function magicComposerAssessingBannerItem(
  onCancel: () => void,
  resolve: MessageResolver = m,
): ComposerBannerStackItem {
  return {
    id: MAGIC_COMPOSER_ASSESS_BANNER_ID,
    variant: "info",
    icon: <SplitIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />,
    title: resolve(msg("Checking whether to split topics…")),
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

export function magicComposerSplitBannerItem(
  input: {
    readonly segments: ReadonlyArray<MagicComposerSegment>;
    readonly busy: boolean;
    readonly onSplit: () => void;
    readonly onSendHere: () => void;
    readonly onCancel: () => void;
  },
  resolve: MessageResolver = m,
): ComposerBannerStackItem {
  const preview = input.segments
    .map((segment, index) => `${index + 1}. ${segment.title}`)
    .join(" · ");

  return {
    id: MAGIC_COMPOSER_SPLIT_BANNER_ID,
    variant: "info",
    icon: <SplitIcon className="size-3.5 text-primary" aria-hidden="true" />,
    title: <SplitBannerTitle count={input.segments.length} />,
    description: <span className="line-clamp-2">{preview}</span>,
    actions: (
      <div className="flex items-center gap-1">
        <Button
          size="xs"
          variant="default"
          disabled={input.busy}
          onPointerDown={(event) => event.preventDefault()}
          onClick={input.onSplit}
        >
          {resolve(msg("Split"))}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={input.busy}
          onPointerDown={(event) => event.preventDefault()}
          onClick={input.onSendHere}
        >
          {resolve(msg("Send here"))}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={input.busy}
          onPointerDown={(event) => event.preventDefault()}
          onClick={input.onCancel}
        >
          {resolve(msg("Cancel"))}
        </Button>
      </div>
    ),
  };
}
