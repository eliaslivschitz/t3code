import { SpeechSteps } from "@t3tools/contracts/speechSteps";
import type { DeviceDictationWay } from "@t3tools/sound-studio/ways";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";

import { appAtomRegistry } from "../../state/atom-registry";

const key = "t3code.lite.dictation.steps.v1";
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NullOr(SpeechSteps)));
const lite = Constants.expoConfig?.extra?.appVariant === "lite";

function load() {
  if (!lite) return undefined;
  try {
    const raw = SecureStore.getItem(key);
    return raw ? decode(raw) : undefined;
  } catch {
    return undefined;
  }
}

// An explicit null selects the default device pipeline even when the PC has a pipeline.
export const liteStepsAtom = Atom.make<SpeechSteps | null | undefined>(load()).pipe(Atom.keepAlive);

export const liteDictation: DeviceDictationWay | undefined = lite
  ? {
      read: () => appAtomRegistry.get(liteStepsAtom),
      save: (steps) => {
        const raw = steps === undefined ? "" : JSON.stringify(steps);
        const checked = raw ? decode(raw) : undefined;
        SecureStore.setItem(key, raw);
        appAtomRegistry.set(liteStepsAtom, checked);
      },
    }
  : undefined;
