import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { NavigationTab } from "../layout/workspace/navigation-tab-order";
import { isDraftThreadRoute } from "../threads/thread-route-state";

export interface PlaceOnScreen {
  readonly pathname: string;
  readonly tab: NavigationTab;
  /** Something would be lost, such as an open WhatsApp conversation or a page under this one. */
  readonly inUse: boolean;
}

/**
 * Whether a restart nobody asked for would come back to exactly what is on screen: a chat or one of
 * the main lists. Every other page can hold something a restart loses, such as a form or an unsent
 * comment.
 */
export function restartReturnsTo(place: PlaceOnScreen): boolean {
  return !place.inUse && /^\/(?:threads\/[^/]+\/[^/]+)?$/.test(place.pathname);
}

/** Whether Back leads to a page that a restart does not open again, such as the studio under a chat. */
export function coversPage(stack: {
  readonly index: number;
  readonly routes: readonly { readonly name: string; readonly params?: object }[];
}): boolean {
  return stack.routes
    .slice(0, stack.index)
    .some(
      (route) => isDraftThreadRoute(route) || (route.name !== "Home" && route.name !== "Thread"),
    );
}

/** Restarts, or returns false because the app is or came into use. */
export async function restartWhileIdle(app: {
  readonly isIdle: () => boolean;
  readonly save: () => Promise<void>;
  readonly restart: () => Promise<void>;
}): Promise<boolean> {
  if (!app.isIdle()) return false;
  await app.save();
  // Someone may have come back meanwhile.
  if (!app.isIdle()) return false;
  await app.restart();
  return true;
}

const decodeManifest = Schema.decodeUnknownOption(
  Schema.Struct({
    extra: Schema.Struct({
      /**
       * Commit, subject and the pages it changes. A commit without them brings this app nothing.
       * Written by `scripts/pack-plus-update.ts`.
       */
      t3Changes: Schema.Array(
        Schema.Struct({
          c: Schema.String,
          s: Schema.optional(Schema.String),
          p: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    }),
  }),
);

export interface UpdateChange {
  readonly subject: string;
  readonly pages: readonly string[];
}

/** What a downloaded update adds to the running version, newest first. */
export function updateChanges(
  manifest: unknown,
  runningVersion: string | undefined,
): readonly UpdateChange[] {
  const changes = Option.match(decodeManifest(manifest), {
    onNone: () => [],
    onSome: ({ extra }) => extra.t3Changes,
  });
  const running = runningVersion?.split("+")[1];
  const known = changes.findIndex((change) => change.c === running);
  return (known < 0 ? changes : changes.slice(0, known)).flatMap(({ s, p }) =>
    s === undefined ? [] : [{ subject: s, pages: p ?? [] }],
  );
}

/** The names `t3Changes` uses for the page on screen: its path, or the selected main list. */
export function pagesOnScreen(pathname: string, tab: NavigationTab): readonly string[] {
  if (pathname !== "/") return pathname.split("/");
  return [tab.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)];
}
