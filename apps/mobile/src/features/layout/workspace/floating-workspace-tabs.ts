// Keep the native drawing inset out of the visible size and edge margins.
export const FLOATING_TABS = { edge: 16, bottom: 6, gap: 12, shadow: 8 };

export function androidDockTabs<T extends string>(
  enabled: readonly T[],
  width: number,
  rail: boolean,
  floating: boolean,
) {
  const fixedSpace = floating ? 2 * FLOATING_TABS.edge + FLOATING_TABS.gap : 0;
  // Reserve one 48dp cell each for Settings and Compose. More uses one remaining cell.
  const available = rail ? enabled.length : Math.max(1, Math.floor((width - fixedSpace) / 48) - 2);
  const count = enabled.length > available ? available - 1 : available;
  return { direct: enabled.slice(0, count), overflow: enabled.slice(count) };
}

export function floatingTabsMetrics(
  count: number,
  scale: number,
  fabSize: number,
  paneWidth?: number,
  fillWidth = false,
) {
  const unit = Math.max(1, scale);
  const spacing = 2 * FLOATING_TABS.edge + FLOATING_TABS.gap;
  // Square cells. A 48dp floor makes the cell taller than it is wide once more tabs share the row,
  // and the round highlight becomes a tall oval.
  const share = paneWidth === undefined ? fabSize : (paneWidth - spacing) / (count + 1);
  const height = Math.min(fabSize, share);
  const beside = spacing + height;
  const room = paneWidth === undefined ? count * 60 * unit : paneWidth - beside;
  return {
    // Reserve the compose slot even while its button is hidden.
    pill: Math.max(0, fillWidth ? room : Math.min(count * 72 * unit, room)),
    height,
    row: beside + count * 60 * unit,
  };
}
