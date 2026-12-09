import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerSettings from "../serverSettings.ts";

/**
 * Whether task features may send task text to the Decision Engine ("Use for task tracking").
 * Off behaves exactly like having no key. Unreadable settings count as off; a host without the
 * settings service (tests) counts as on.
 */
export const makeTaskDecisionsEnabled = Effect.gen(function* () {
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  return settings === undefined
    ? Effect.succeed(true)
    : settings.getSettings.pipe(
        Effect.map((value) => value.decisionEngine.taskTracking),
        Effect.orElseSucceed(() => false),
      );
});
