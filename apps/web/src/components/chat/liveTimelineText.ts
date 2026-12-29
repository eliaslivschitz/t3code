import { proposedPlanTitle } from "@t3tools/shared/proposedPlanText";
import { buildCollapsedProposedPlanPreviewMarkdown } from "../../proposedPlan";
import { isThreadMoveMessage } from "@t3tools/contracts/orchestratorMcp";
import { liveMessageAuthor, visibleLiveMessage } from "@t3tools/client-runtime/voice-input";
import type { WorkflowOpening } from "@t3tools/client-runtime/state/subagentRuntime";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

// innerText includes overflow-clipped content. Read text ranges within each closed fold's painted bounds.
function renderedText(element: HTMLElement) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (
      !parent ||
      !node.textContent?.trim() ||
      parent.closest('[hidden], [aria-hidden="true"], .sr-only, script, style')
    )
      continue;
    if (parent.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false)
      continue;
    const closed = parent.closest("details:not([open])");
    if (closed && !closed.querySelector(":scope > summary")?.contains(parent)) continue;
    const clip = parent.closest(
      '[data-thread-find-fold], [data-user-message-collapsed="true"], .line-clamp-1, .line-clamp-2, .line-clamp-3, .truncate',
    );
    let text = node.textContent;
    if (clip) {
      const bounds = clip.getBoundingClientRect();
      const range = document.createRange();
      range.setStart(node, 0);
      let low = 0,
        high = text.length;
      while (low < high) {
        const end = Math.ceil((low + high) / 2);
        range.setEnd(node, end);
        const rect = range.getBoundingClientRect();
        if (rect.bottom > bounds.bottom + 1 || rect.right > bounds.right + 1) high = end - 1;
        else low = end;
      }
      text = text.slice(0, low);
    }
    parts.push(text);
  }
  return parts.join(" ").trim();
}

export function readLiveTimelineRows(
  rows: readonly MessagesTimelineRow[],
  viewport: HTMLElement | null,
  opening: WorkflowOpening | null,
) {
  const mounted = new Map(
    Array.from(
      viewport?.querySelectorAll<HTMLElement>("[data-timeline-row-id]") ?? [],
      (el) => [el.dataset.timelineRowId, el] as const,
    ),
  );
  return rows.flatMap((row) => {
    const el = mounted.get(row.id);
    if (el) {
      const text = renderedText(el);
      if (!text) return [];
      return [row.kind === "message" ? liveMessageAuthor(row.message) + ": " + text : text];
    }
    switch (row.kind) {
      case "message": {
        if (opening?.messageId === row.message.id) return [opening.name ?? "Workflow"];
        if (isThreadMoveMessage(row.message)) return ["Thread moved"];
        const text = visibleLiveMessage(row.message, "unmeasured");
        return text ? [liveMessageAuthor(row.message) + ": " + text] : [];
      }
      case "proposed-plan": {
        const markdown = row.proposedPlan.planMarkdown;
        const preview = buildCollapsedProposedPlanPreviewMarkdown(markdown, { maxLines: 10 });
        return [
          visibleLiveMessage(
            {
              role: "assistant",
              text: [proposedPlanTitle(markdown), preview].filter(Boolean).join("\n"),
            },
            "open",
          ),
        ];
      }
      case "sent-message":
        return ["assistant: " + visibleLiveMessage({ role: "assistant", text: row.text }, "open")];
      case "turn-fold":
      case "attempt-fold":
      case "context-compaction":
        return [row.label];
      case "work-toggle":
        return [row.summary];
      case "work":
        return row.groupedEntries.map((entry) => entry.label);
      case "work-live":
        return [row.entry.label];
      default:
        return [];
    }
  });
}
