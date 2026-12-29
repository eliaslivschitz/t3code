import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_THREAD_LIST_DENSITY,
  parseThreadListDensity,
  type ThreadListDensity,
} from "@t3tools/client-runtime/semantic-zoom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { useCallback } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListDensityPreference() {
  const density = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? parseThreadListDensity(preferences.value.threadListDensity)
      : DEFAULT_THREAD_LIST_DENSITY,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const setDensity = useCallback(
    (next: ThreadListDensity) => {
      if (next === density) return;
      void Haptics.selectionAsync().catch(() => undefined);
      void savePreferences({ threadListDensity: next });
    },
    [density, savePreferences],
  );
  return [density, setDensity] as const;
}
