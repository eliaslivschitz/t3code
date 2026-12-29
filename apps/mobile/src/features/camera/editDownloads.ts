import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { getMessages, msg } from "gt-react-native";
import { ToastAndroid } from "react-native";

import {
  getAndroidBridgeSnapshot,
  subscribeAndroidBridgeState,
} from "../../connection/android-bridge";
import { connectionAtomRuntime } from "../../connection/runtime";
import { isAppActive, subscribeAppActive } from "../../lib/appState";
import { coalescedRun } from "../../lib/coalescedRun";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { autoDownload } from "./cameraToggles";
import {
  cameraTakeEnvironment,
  cameraTakeEnvironmentId,
  onCameraTakesChanged,
} from "./cameraUploads";
import { nativeCamera } from "./nativeCamera";
import { storedValue } from "./storedValue";

// A video too long for the server's time limit would otherwise start over on every return to the app.
const MAX_TRIES = 3;
/** Far more than the last 50 takes that each computer lists, so none is forgotten while it can come again. */
const MAX_REMEMBERED = 500;
const RECHECK_MS = 60_000;

const listTakes = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:camera-takes:list",
  tag: WS_METHODS.cameraTakesList,
});

interface EditTries {
  readonly revision: string;
  readonly tries: number;
}
/**
 * How often the newest edit of each take was tried. One that is here, or was given up, has no
 * tries left. Kept on the phone: a lost answer hides that a video arrived, and each try is all of it.
 */
const editTries = storedValue<Readonly<Record<string, EditTries>>>({
  key: "t3code.camera.edit-downloads.v1",
  fallback: {},
  read: (saved) => JSON.parse(saved) as Readonly<Record<string, EditTries>>,
  write: JSON.stringify,
});
let recheck: ReturnType<typeof setTimeout> | undefined;

const triesOf = (takeId: string, revision: string) => {
  const known = editTries.snapshot()[takeId];
  return known?.revision === revision ? known.tries : 0;
};
const keepTries = (takeId: string, entry: EditTries) =>
  editTries.update((all) => {
    const others = Object.entries(all).filter(([known]) => known !== takeId);
    return Object.fromEntries([...others, [takeId, entry] as const].slice(-MAX_REMEMBERED));
  });

/** An edit that is here, also one that was downloaded by hand, is not downloaded again by itself. */
export const rememberDownloadedEdit = (takeId: string, revision: string) =>
  keepTries(takeId, { revision, tries: MAX_TRIES });

/** Brings every finished edit of this phone's last takes that it does not have yet, one at a time. */
export const downloadFinishedEdits = coalescedRun(async () => {
  clearTimeout(recheck);
  if (!nativeCamera || !(await autoDownload.load())) return;
  const takes = (await nativeCamera.listTakes()).filter((take) => take.upload.state === "verified");
  const own = new Set(takes.map((take) => take.takeId));
  // Without knowing what is here already, all of it would come again.
  if (!(await editTries.load())) return;
  for (const environmentId of new Set(takes.map(cameraTakeEnvironmentId))) {
    const tried = new Set<string>();
    // The list is read again after every download: another edit may have finished meanwhile.
    while (autoDownload.snapshot()) {
      const { clientId, connectedEnvironmentIds } = getAndroidBridgeSnapshot();
      // Without the phone's own id the computer would send the video to any phone.
      if (!environmentId || !clientId || !connectedEnvironmentIds.includes(environmentId)) break;
      const listed = await runAtomCommand(
        appAtomRegistry,
        listTakes,
        { environmentId, input: { limit: 50 } },
        { reportFailure: false, reportDefect: false },
      );
      if (listed._tag === "Failure") break;
      // Nothing tells the phone that the computer finished one it still works on.
      const working = listed.value.some(
        ({ takeId, status }) =>
          own.has(takeId) && !["ready", "transcribed", "failed"].includes(status),
      );
      if (working) {
        clearTimeout(recheck);
        recheck = setTimeout(() => {
          // Returning to the app checks again.
          if (isAppActive()) void downloadFinishedEdits().catch(() => undefined);
        }, RECHECK_MS);
      }
      const next = listed.value.flatMap(({ takeId, status, revision, editedAt = 0 }) => {
        if (status !== "ready" || !revision || !own.has(takeId)) return [];
        if (editedAt < autoDownload.since()) return [];
        const tries = triesOf(takeId, revision);
        return tries >= MAX_TRIES || tried.has(`${takeId}/${revision}`)
          ? []
          : [{ takeId, revision, tries: tries + 1 }];
      })[0];
      // The switch or the phone's id can change while the list is on its way.
      if (!next || !autoDownload.snapshot()) break;
      if (getAndroidBridgeSnapshot().clientId !== clientId) break;
      tried.add(`${next.takeId}/${next.revision}`);
      // Counted before it starts. A phone that cannot keep the count would try without end.
      const { takeId, revision, tries } = next;
      if (!(await keepTries(takeId, { revision, tries }))) break;
      const delivered = await runAtomCommand(
        appAtomRegistry,
        cameraTakeEnvironment.deliverEdit,
        { environmentId, input: { takeId: next.takeId, clientId } },
        { reportFailure: false, reportDefect: false },
      ).finally(beginForegroundHandoff());
      const m = await getMessages();
      if (delivered._tag === "Failure") {
        if (next.tries < MAX_TRIES) continue;
        const gaveUp = m(
          msg("An edited video did not arrive. Download it from the camera's takes."),
        );
        ToastAndroid.show(gaveUp, ToastAndroid.LONG);
        continue;
      }
      await rememberDownloadedEdit(next.takeId, next.revision);
      ToastAndroid.show(m(msg("Edited video saved in Downloads, T3 Camera")), ToastAndroid.LONG);
    }
  }
});

/** Looks for finished edits whenever there may be one to bring: a phone that was away gets it later. */
export function installEditDownloads(): () => void {
  if (!nativeCamera) return () => undefined;
  const check = () => void downloadFinishedEdits().catch(() => undefined);
  const computers = () =>
    [...new Set(appAtomRegistry.get(environmentProjects.projectsAtom).map((p) => p.environmentId))]
      .sort()
      .join();
  let known = computers();
  const stops = [
    autoDownload.subscribe(check),
    // A take is found through its project, and the projects can come after the connection.
    appAtomRegistry.subscribe(environmentProjects.projectsAtom, () => {
      const now = computers();
      if (now === known) return;
      known = now;
      check();
    }),
    onCameraTakesChanged(check),
    subscribeAppActive(check),
    subscribeAndroidBridgeState(check),
  ];
  check();
  return () => {
    clearTimeout(recheck);
    for (const stop of stops) stop();
  };
}
