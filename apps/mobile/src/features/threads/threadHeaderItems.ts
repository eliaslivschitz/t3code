import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";

export interface ThreadMenuRow {
  readonly title: string;
  readonly icon: string;
  readonly subtitle?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly onPress: () => void;
}

/**
 * The saved thread's bar: Beads, the thread page and the Thread actions pane toggle. All are
 * pinned, so Android never folds one into an automatic overflow menu, at any width.
 */
export function buildThreadHeaderActions(input: {
  readonly labels: { readonly threadPage: string; readonly actions: string };
  readonly beads: (Omit<ThreadMenuRow, "icon"> & { readonly icon: AppSymbolName }) | null;
  readonly threadPage: (() => void) | undefined;
  /** Questions on the page that wait for the reader. */
  readonly threadPageQuestions: number;
  readonly actionsPane: { readonly selected: boolean; readonly onPress: () => void };
}): ReadonlyArray<AppBarAction> {
  const actions: AppBarAction[] = [];
  if (input.beads) {
    actions.push({
      accessibilityLabel: input.beads.subtitle
        ? `${input.beads.title}, ${input.beads.subtitle}`
        : input.beads.title,
      icon: input.beads.icon,
      selected: input.beads.selected,
      disabled: input.beads.disabled,
      separateBackground: false,
      pinned: true,
      onPress: input.beads.onPress,
    });
  }
  if (input.threadPage) {
    actions.push({
      accessibilityLabel: input.labels.threadPage,
      icon: "doc.text",
      ...(input.threadPageQuestions > 0 ? { badge: input.threadPageQuestions } : {}),
      separateBackground: false,
      pinned: true,
      onPress: input.threadPage,
    });
  }
  actions.push({
    accessibilityLabel: input.labels.actions,
    icon: "sidebar.right",
    selected: input.actionsPane.selected,
    separateBackground: false,
    pinned: true,
    onPress: input.actionsPane.onPress,
  });
  return actions;
}

/**
 * A draft has no inspector, so its actions stay in one menu. Its sections carry no title: a
 * titled group becomes a submenu on Android.
 */
export function buildDraftThreadMenu(input: {
  readonly title: string;
  readonly files: ThreadMenuRow | null;
  readonly gitMenu: AppBarMenu | null;
  readonly editor: ThreadMenuRow | null;
}): AppBarMenu | null {
  const sections: AppBarMenuItem[] = [
    ...(input.files
      ? [{ id: "thread-panes", inline: true, items: [{ id: "thread-files", ...input.files }] }]
      : []),
    ...(input.gitMenu !== null
      ? [{ id: "thread-git", inline: true, items: input.gitMenu.items }]
      : []),
    ...(input.editor
      ? [{ id: "thread-tools", inline: true, items: [{ id: "thread-editor", ...input.editor }] }]
      : []),
  ];
  return sections.length === 0
    ? null
    : {
        title: input.title,
        icon: "ellipsis",
        separateBackground: false,
        wide: true,
        items: sections,
      };
}
