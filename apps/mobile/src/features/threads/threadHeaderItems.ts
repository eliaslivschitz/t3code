import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";

interface MenuRow {
  readonly title: string;
  readonly icon: string;
  readonly subtitle?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly onPress: () => void;
}

export interface ThreadHeaderItemsInput {
  readonly labels: {
    readonly files: string;
    readonly threadPage: string;
    readonly menu: string;
  };
  /** Null when the thread has no workspace to browse. */
  readonly files: {
    readonly selected: boolean;
    readonly disabled: boolean;
    readonly onPress: () => void;
  } | null;
  readonly threadPage: (() => void) | undefined;
  readonly agents: MenuRow | null;
  readonly beads: MenuRow | null;
  /** The thread's git menu, whose rows lead the menu's workspace section as they are. */
  readonly gitMenu: AppBarMenu | null;
  readonly terminal: MenuRow | null;
  readonly editor: MenuRow | null;
  readonly mergeBack: MenuRow | null;
}

const row = (id: string, item: MenuRow): AppBarMenuItem => ({ id, ...item });

/**
 * The saved thread's bar: Files and the thread page as buttons, everything else in one menu.
 * Two buttons at most and none overflow-only, so Android's header never adds an automatic
 * overflow next to the menu, at any width.
 */
export function buildThreadHeaderItems(input: ThreadHeaderItemsInput): {
  readonly actions: ReadonlyArray<AppBarAction>;
  readonly menu: AppBarMenu | null;
} {
  const actions: AppBarAction[] = [];
  if (input.files !== null) {
    actions.push({
      accessibilityLabel: input.labels.files,
      icon: "folder",
      selected: input.files.selected,
      disabled: input.files.disabled,
      separateBackground: false,
      onPress: input.files.onPress,
    });
  }
  if (input.threadPage) {
    actions.push({
      accessibilityLabel: input.labels.threadPage,
      icon: "doc.text",
      separateBackground: false,
      onPress: input.threadPage,
    });
  }

  const panes = [
    input.agents ? row("thread-agents", input.agents) : null,
    input.beads ? row("thread-beads", input.beads) : null,
  ].filter((item) => item !== null);
  const tools = [
    input.terminal ? row("thread-terminal", input.terminal) : null,
    input.editor ? row("thread-editor", input.editor) : null,
  ].filter((item) => item !== null);
  const sections: AppBarMenuItem[] = [
    ...(panes.length > 0 ? [{ id: "thread-panes", inline: true, items: panes }] : []),
    ...(input.gitMenu !== null
      ? [{ id: "thread-git", inline: true, items: input.gitMenu.items }]
      : []),
    ...(tools.length > 0 ? [{ id: "thread-tools", inline: true, items: tools }] : []),
    ...(input.mergeBack
      ? [
          {
            id: "thread-relations",
            inline: true,
            items: [row("thread-merge-back", input.mergeBack)],
          },
        ]
      : []),
  ];
  return {
    actions,
    menu:
      sections.length === 0
        ? null
        : {
            title: input.labels.menu,
            icon: "ellipsis",
            separateBackground: false,
            wide: true,
            items: sections,
          },
  };
}
