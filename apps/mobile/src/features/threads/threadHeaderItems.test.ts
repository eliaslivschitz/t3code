import { expect, it } from "vite-plus/test";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { splitAndroidHeaderActions } from "../../components/ui/headerMenu.android";
import { buildDraftThreadMenu, buildThreadHeaderActions } from "./threadHeaderItems";

const noop = () => {};
const gitMenu: AppBarMenu = {
  title: "Git controls",
  icon: "ellipsis",
  items: [{ id: "git-status", title: "main", onPress: noop }],
};

// A narrow Android bar keeps one unpinned action and folds the rest into an automatic overflow.
it("keeps a saved thread's three buttons in the bar at any width", () => {
  const actions = buildThreadHeaderActions({
    labels: { threadPage: "Thread page", actions: "Thread actions" },
    beads: { title: "Beads", icon: "circle.inset.filled", onPress: noop },
    threadPage: noop,
    threadPageQuestions: 2,
    actionsPane: { selected: false, onPress: noop },
  });
  expect(actions.map((action) => action.pinned)).toEqual([true, true, true]);
  for (const wide of [false, true]) {
    expect(splitAndroidHeaderActions(actions, wide).overflowActions).toEqual([]);
  }
});

it("folds the last buttons into one menu when large text leaves no room for them", () => {
  const actions = ["Canvas", "Page", "Chat", "Beads", "Actions"].map((id) => ({
    id,
    pinned: true,
  }));
  const ids = (list: typeof actions) => list.map(({ id }) => id);
  const fits = splitAndroidHeaderActions(actions, false, 5);
  expect(ids(fits.visibleActions)).toEqual(ids(actions));
  const tight = splitAndroidHeaderActions(actions, false, 4);
  expect(ids(tight.visibleActions)).toEqual(["Canvas", "Page", "Chat"]);
  expect(ids(tight.overflowActions)).toEqual(["Beads", "Actions"]);
});

// A titled group would become a submenu on Android.
it("gives a draft one menu of untitled inline sections", () => {
  const menu = buildDraftThreadMenu({
    title: "Thread actions",
    files: { title: "Open files", icon: "folder", onPress: noop },
    gitMenu,
    editor: { title: "Open in Devin", icon: "desktopcomputer", onPress: noop },
  });
  expect(menu?.items).toHaveLength(3);
  for (const section of menu?.items ?? []) {
    expect(section).toMatchObject({ inline: true });
    expect(section.title).toBeUndefined();
  }
});
