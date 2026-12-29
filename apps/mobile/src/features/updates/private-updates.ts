import { reportAtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { holdsThreadPageAnswers } from "@t3tools/client-runtime/thread-page-relay";
import * as Atom from "effect/reactivity/Atom";
import * as Updates from "expo-updates";
import { Appearance, AppState, DeviceEventEmitter } from "react-native";

import { isAudioSessionHeld } from "../../lib/audioSession";
import { isForegroundHandoffActive } from "../../lib/foreground-handoff";
import { appAtomRegistry } from "../../state/atom-registry";
import { composerAttachmentUploadsAtom } from "../../state/composer-attachment-uploads";
import { hasUnsentAnswers } from "../../state/use-selected-thread-requests";
import {
  applyPendingAppUpdate,
  defaultFlushPendingWrites,
  type PendingAppUpdateInstallOptions,
} from "./app-updates";
import { restartWhileIdle } from "./private-update-rules";
import { restartReturnsHere, saveRestartPlace } from "./restart-place";
import { PRIVATE_UPDATES } from "./start-waiting-update";

/** The user asked for the waiting update while a restart would lose something. */
export const updateAskedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:update-asked"),
);

function restartLosesNothing(): boolean {
  return (
    restartReturnsHere() &&
    !isForegroundHandoffActive() &&
    !isAudioSessionHeld() &&
    !hasUnsentAnswers() &&
    !holdsThreadPageAnswers() &&
    !Object.values(appAtomRegistry.get(composerAttachmentUploadsAtom)).some(
      ({ status }) => status === "uploading",
    )
  );
}

const isIdle = () => AppState.currentState === "background" && restartLosesNothing();

let starting = false;

async function startWhileIdle(): Promise<void> {
  if (starting) return;
  starting = true;
  const restarted = await settlePromise(() =>
    restartWhileIdle({
      isIdle,
      save: defaultFlushPendingWrites,
      restart: () => {
        saveRestartPlace();
        return Updates.reloadAsync();
      },
    }),
  );
  // After a failure `starting` stays set: the next launch has the update anyway.
  if (restarted._tag === "Success") starting = restarted.value;
  else reportAtomCommandResult(restarted, { label: "app update start" });
}

/** Restarts into the waiting update because the user asked for it. */
export function startUpdateNow(
  options: Pick<PendingAppUpdateInstallOptions, "onFailure" | "onStateChange"> = {},
): Promise<boolean> {
  saveRestartPlace();
  const dark = Appearance.getColorScheme() === "dark";
  return applyPendingAppUpdate({
    ...options,
    client: {
      reloadAsync: () =>
        Updates.reloadAsync({
          reloadScreenOptions: {
            backgroundColor: dark ? "#0a0a0a" : "#ffffff",
            spinner: { color: dark ? "#ffffff" : "#000000" },
          },
        }),
    },
  });
}

/** Native code (`UpdateStart.kt`) knows when an update waits and for how long nobody looked. */
export function installPrivateUpdates(): () => void {
  if (!PRIVATE_UPDATES) return () => undefined;
  const subscription = DeviceEventEmitter.addListener("t3UpdateCanStart", (asked: boolean) => {
    if (!Updates.latestContext.isUpdatePending) return;
    if (!asked) void startWhileIdle();
    else if (restartLosesNothing()) void startUpdateNow();
    // A restart from the update screen must not cut a call or a recording: the notice asks once more.
    else appAtomRegistry.set(updateAskedAtom, true);
  });
  return () => subscription.remove();
}
