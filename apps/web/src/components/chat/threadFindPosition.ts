import type { ThreadFindStart } from "./threadFind";
import { collectThreadFindRanges, findMatchRect } from "./threadFindHighlights";

export function readThreadFindPosition(
  container: HTMLElement,
  query: string,
  resolveEntry: (rowId: string) => string | undefined,
  contentInsetEndAdjustment: number,
  topInset = 0,
): ThreadFindStart | undefined {
  const viewport = container.getBoundingClientRect();
  const viewportTop = viewport.top + topInset;
  for (const row of container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= viewportTop || rect.top >= viewport.bottom - contentInsetEndAdjustment)
      continue;
    const rowId = row.dataset.timelineRowId;
    const entryId = rowId ? resolveEntry(rowId) : undefined;
    if (!entryId) continue;
    if (entryId !== rowId) return { entryId, occurrence: 0 };
    const matches = collectThreadFindRanges(row, query);
    const next = matches.find((match) => findMatchRect(match.range, row).bottom > viewportTop);
    return { entryId, occurrence: next?.occurrence ?? matches.length };
  }
  return undefined;
}
