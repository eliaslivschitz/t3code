import { openDictationWays, type DictationWaysView } from "@t3tools/sound-studio/ways";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { createStudioHost } from "../studio/studioHost";
import { liteDictation } from "./liteDictation";

/** Follows the canvases of dictation, for a list that stands outside of the studio. */
export const followDictationWays = (on: (view: DictationWaysView) => void) =>
  openDictationWays(
    createStudioHost({
      navigation: rootNavigationRef,
      linking: undefined,
      chosenEnvironment: () => null,
      chooseSettingsEnvironment: () => undefined,
    }),
    on,
    liteDictation,
  );
