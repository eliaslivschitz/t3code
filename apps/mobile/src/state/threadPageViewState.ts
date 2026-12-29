import { createThreadPageViewStore } from "@t3tools/client-runtime/thread-page-view-state";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as MobileDatabase from "../persistence/mobile-database";

type Database = Pick<
  MobileDatabase.MobileDatabase["Service"],
  "loadCache" | "saveCache" | "removeCache"
>;

// Apart from the "thread-page" record, which goes whenever its HTML makes room for another page.
const CACHE_KIND = "thread-page-view";
const CACHE_SCHEMA_VERSION = 1;

let attached: Database | undefined;
let waiting: Array<(database: Database) => void> = [];

/** The environment cache clears views too and runs apart from the app's runtime, so it hands over its own. */
export function attachThreadPageViewDatabase(database: Database) {
  attached = database;
  for (const resolve of waiting) resolve(database);
  waiting = [];
}

const runDatabase = async <A, E>(use: (database: Database) => Effect.Effect<A, E>) => {
  const database = attached ?? (await new Promise<Database>((resolve) => waiting.push(resolve)));
  return Effect.runPromise(use(database));
};

const store = createThreadPageViewStore({
  load: (ref) =>
    runDatabase((database) =>
      database
        .loadCache(ref.environmentId, CACHE_KIND, ref.threadId)
        .pipe(Effect.map(Option.getOrNull)),
    ),
  save: (ref, payload) => {
    void runDatabase((database) =>
      database.saveCache(
        ref.environmentId,
        CACHE_KIND,
        ref.threadId,
        CACHE_SCHEMA_VERSION,
        payload,
      ),
    ).catch(() => undefined);
  },
});

/** Keeps the view of a thread page as it opens, and gives back the one from before. */
export const openThreadPageView = store.open;

/** Writes what is waiting: the app may be stopped once it is out of sight. */
export const flushThreadPageViews = store.flush;

/** The thread is deleted, so nothing will open its page again. */
export async function forgetThreadPageView(ref: ScopedThreadRef): Promise<void> {
  store.remove(ref);
  await runDatabase((database) =>
    database.removeCache(ref.environmentId, CACHE_KIND, ref.threadId),
  ).catch(() => undefined);
}

/** For a caller that clears the database rows itself, right after this. */
export function forgetThreadPageViews(environmentId?: EnvironmentId) {
  store.clear(environmentId);
}
