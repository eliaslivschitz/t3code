import { useAtomValue } from "@effect/atom-react";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
  type SidebarRowLayout,
  type SidebarRowToken,
} from "@t3tools/client-runtime/thread-row-layout";
import { DEFAULT_THREAD_SWIPES } from "@t3tools/client-runtime/state/thread-list";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";

const EMPTY_LAYOUT = {};

function singleLineTitle(tokens: ReadonlyArray<SidebarRowToken>) {
  const index = tokens.findIndex((token) => token.id === "title" && token.form !== "truncate");
  const token = tokens[index];
  if (!token) return tokens;
  const next = tokens.slice();
  next[index] = { ...token, form: "truncate" };
  return next;
}

/** A wrapped title is the only thing that makes one row taller than the rows around it. */
function listRowLayout(layout: SidebarRowLayout): SidebarRowLayout {
  const top = singleLineTitle(layout.top);
  const middle = singleLineTitle(layout.middle);
  const bottom = singleLineTitle(layout.bottom);
  const hidden = singleLineTitle(layout.hidden);
  if (
    top === layout.top &&
    middle === layout.middle &&
    bottom === layout.bottom &&
    hidden === layout.hidden
  ) {
    return layout;
  }
  return { ...layout, top, middle, bottom, hidden };
}

/** The thread list card layout saved on this device, resolved against mobile's defaults. */
export function useThreadRowLayout() {
  const stored = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadRowLayout ?? EMPTY_LAYOUT)
      : EMPTY_LAYOUT,
  );
  // The thread list does not track terminals, so the item never takes a line here.
  return useMemo(
    () =>
      listRowLayout(
        withoutSidebarRowItem(
          resolveSidebarRowLayout(stored, MOBILE_DEFAULT_STORED_LAYOUT),
          "terminals",
        ),
      ),
    [stored],
  );
}

export function useThreadSwipes() {
  return useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadSwipes ?? DEFAULT_THREAD_SWIPES)
      : DEFAULT_THREAD_SWIPES,
  );
}
