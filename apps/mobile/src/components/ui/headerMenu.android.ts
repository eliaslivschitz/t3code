export function splitAndroidHeaderActions<
  Action extends { readonly overflowOnly?: boolean; readonly pinned?: boolean },
>(actions: ReadonlyArray<Action>, wide: boolean) {
  const pinnedCount = actions.filter((action) => action.pinned).length;
  const inline = actions.filter((action) => !action.overflowOnly && !action.pinned);
  const directCount =
    actions.length > 2 ? Math.max((wide ? 3 : 1) - pinnedCount, 0) : inline.length;
  const direct = inline.slice(0, directCount);
  const visibleActions = actions.filter((action) => action.pinned || direct.includes(action));
  return {
    visibleActions,
    overflowActions: actions.filter((action) => !visibleActions.includes(action)),
  };
}
