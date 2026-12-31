import type { PristineThreadTool, ThreadPrivacy } from "@t3tools/contracts/threadPrivacy";
import { msg, T, useGT, useMessages } from "gt-react";
import { EyeOffIcon } from "lucide-react";

import { ThreadDetailsSection } from "./ThreadDetailsSection";

const TOOL_LABELS: Record<PristineThreadTool, string> = {
  browser: msg("Browser"),
  device: msg("Devices"),
  mcp: msg("MCP servers"),
};

/** Marks a private thread and lists the integrations it was given. */
export function ThreadDetailsPrivacy({ privacy }: { privacy: ThreadPrivacy }) {
  const gt = useGT();
  const m = useMessages();
  const pristine = privacy.mode === "pristine";
  return (
    <ThreadDetailsSection
      headingId="thread-details-privacy-heading"
      title={gt`Private thread`}
      data-thread-details-privacy
    >
      <dl className="m-0 grid gap-1.5 px-2.5 text-sm">
        <div className="flex items-center gap-2">
          <EyeOffIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <dt className="font-medium">{pristine ? <T>Pristine</T> : <T>Incognito</T>}</dt>
          <dd className="m-0 min-w-0 flex-1 text-end text-xs text-muted-foreground">
            {pristine ? <T>No memory or instructions</T> : <T>No memory, deleted when closed</T>}
          </dd>
        </div>
        {pristine ? (
          <div className="flex items-baseline gap-2">
            <dt className="text-muted-foreground">
              <T>Integrations</T>
            </dt>
            <dd className="m-0 min-w-0 flex-1 text-end">
              {privacy.tools.length === 0
                ? "0"
                : privacy.tools.map((tool) => m(TOOL_LABELS[tool])).join(", ")}
            </dd>
          </div>
        ) : null}
      </dl>
    </ThreadDetailsSection>
  );
}
