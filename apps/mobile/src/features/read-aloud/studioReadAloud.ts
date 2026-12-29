import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { StudioError, type StudioReadAloud } from "@t3tools/client-runtime/studio/host";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Speech from "expo-speech";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { readAloudController } from "./playback";

/** What the studio page can see and change of how this phone reads replies aloud. */
export const studioReadAloud: StudioReadAloud = {
  read: async () => {
    const preferences = await Effect.runPromise(
      AtomRegistry.getResult(appAtomRegistry, mobilePreferencesAtom),
    );
    return preferences.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS;
  },
  save: async (readAloud) => {
    const saved = await runAtomCommand(
      appAtomRegistry,
      saveMobilePreferences,
      { readAloud },
      { reportFailure: false, reportDefect: false },
    );
    if (saved._tag === "Failure") throw new StudioError("failed", "The phone could not store this");
  },
  onChanged: (listener) => appAtomRegistry.subscribe(mobilePreferencesAtom, listener),
  voices: async () =>
    (await Speech.getAvailableVoicesAsync()).map(
      ({ identifier, name }) => [identifier, name] as const,
    ),
  background: true,
  controller: readAloudController,
};
