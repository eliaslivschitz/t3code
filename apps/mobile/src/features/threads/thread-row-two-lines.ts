interface TwoLineMetrics {
  readonly leadingIconSize: number;
  readonly titleLineHeight: number;
  readonly metadataLineHeight: number;
}

/** A card shows two lines at least, so a thread with little to show still fills its row. */
export function threadRowTwoLineMinHeight(metrics: TwoLineMetrics) {
  return Math.max(
    metrics.leadingIconSize,
    metrics.titleLineHeight + metrics.metadataLineHeight + 2,
  );
}

/**
 * Whether the lines sit in a two-line-high column. A layout that starts with the project icon
 * always does, whether the icon shows, is hidden by a project filter, or has no project to show.
 */
export function threadRowFillsTwoLines(firstTopItemId: string | undefined) {
  return firstTopItemId === "projectIcon";
}
