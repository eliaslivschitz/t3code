export function splitAndroidHeaderActions<
  Action extends { readonly overflowOnly?: boolean; readonly pinned?: boolean },
>(actions: ReadonlyArray<Action>, wide: boolean, room = Number.POSITIVE_INFINITY) {
  // Large text makes the buttons larger too; the last ones then share one menu.
  if (actions.length > room && actions.every((action) => action.pinned)) {
    return {
      visibleActions: actions.slice(0, Math.max(room - 1, 0)),
      overflowActions: actions.slice(Math.max(room - 1, 0)),
    };
  }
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
