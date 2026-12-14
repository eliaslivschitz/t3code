import { expect, it } from "vite-plus/test";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { splitAndroidHeaderActions } from "../../components/ui/headerMenu.android";
import { buildThreadHeaderItems } from "./threadHeaderItems";

const noop = () => {};
const row = (title: string) => ({ title, icon: "circle", onPress: noop });
const gitMenu: AppBarMenu = {
  title: "Git controls",
  icon: "ellipsis",
  items: [{ id: "git-status", title: "main", onPress: noop }],
};

// Android shows one inline button plus an automatic overflow once a narrow bar has more than two
// actions, which would sit beside the explicit menu.
it("never gives the bar a third action or an overflow-only one", () => {
  const { actions, menu } = buildThreadHeaderItems({
    labels: { files: "Open files", threadPage: "Thread page", menu: "Thread actions" },
    files: { selected: false, disabled: false, onPress: noop },
    threadPage: noop,
    agents: row("Agents"),
    beads: { title: "Beads", icon: "circle.inset.filled", onPress: noop },
    gitMenu,
    terminal: row("Open terminal"),
    editor: row("Open in Devin"),
    mergeBack: row("Merge back to Source"),
  });
  expect(menu).not.toBeNull();
  expect(actions.some((action) => action.overflowOnly)).toBe(false);
  for (const wide of [false, true]) {
    expect(splitAndroidHeaderActions(actions, wide).overflowActions).toEqual([]);
  }
});
