import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_PROJECT_DIRECTORY_DENSITY,
  parseProjectDirectoryDensity,
  type ProjectDirectoryDensity,
} from "@t3tools/client-runtime/semantic-zoom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { useCallback } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useProjectDirectoryDensityPreference() {
  const density = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? parseProjectDirectoryDensity(preferences.value.projectDirectoryDensity)
      : DEFAULT_PROJECT_DIRECTORY_DENSITY,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const setDensity = useCallback(
    (next: ProjectDirectoryDensity) => {
      if (next === density) return;
      void Haptics.selectionAsync().catch(() => undefined);
      void savePreferences({ projectDirectoryDensity: next });
    },
    [density, savePreferences],
  );
  return [density, setDensity] as const;
}
