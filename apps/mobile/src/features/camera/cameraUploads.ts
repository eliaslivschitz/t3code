import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  cameraTakeUploadInput,
  createCameraTakeEnvironmentAtoms,
  takesAwaitingUpload,
  videosToRemoveFromPhone,
  type LocalCameraTake,
} from "@t3tools/client-runtime/state/camera-takes";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CAMERA_TAKE_TUS_ROUTE_PREFIX } from "@t3tools/contracts/cameraTakes";
import * as Option from "effect/Option";

import { connectionAtomRuntime } from "../../connection/runtime";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { deleteAfterUpload } from "./cameraToggles";
import { captureCameraError } from "./cameraErrorCapture";
import { nativeCamera } from "./nativeCamera";

export const cameraTakeEnvironment = createCameraTakeEnvironmentAtoms(connectionAtomRuntime);

/** The computer that holds this take: its project when that computer is connected, otherwise the inbox. */
export function cameraTakeEnvironmentId(take: Pick<LocalCameraTake, "projectId">) {
  const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
  const project =
    projects.find((candidate) => candidate.id === take.projectId) ??
    (take.projectId === INBOX_PROJECT_ID ? projects[0] : undefined);
  return project?.environmentId ?? null;
}

/** Why a take did not send: this app's own codes, or a message the phone or computer wrote. */
export type CameraUploadReason =
  | "offline"
  | "project-unavailable"
  | "incomplete"
  | "server-rejected"
  | { readonly message: string };

export type CameraUploadOutcome =
  | { readonly takeId: string; readonly status: "verified"; readonly path: string | undefined }
  | { readonly takeId: string; readonly status: "waiting"; readonly reason: CameraUploadReason }
  | { readonly takeId: string; readonly status: "failed"; readonly reason: CameraUploadReason };

/**
 * Takes are a phone library, not a project. The id is only so an older upload
 * contract still has a value; the computer is whichever one is connected.
 */
export const INBOX_PROJECT_ID = "inbox";
/** Folder name under Movies/T3 Camera and under the computer's video folder. */
export const CAMERA_LIBRARY_TITLE = "Camera";

let queue: Promise<unknown> = Promise.resolve();
const takesChangedListeners = new Set<() => void>();

/** Called after every upload run or import, so an open takes screen shows what changed. */
export function onCameraTakesChanged(listener: () => void): () => void {
  takesChangedListeners.add(listener);
  return () => takesChangedListeners.delete(listener);
}

export function notifyCameraTakesChanged() {
  for (const listener of takesChangedListeners) listener();
}

/**
 * Sends every finished take that the computer does not have yet, one at a time, then frees the
 * phone's copy of each one the computer proved it holds. Safe to call often: each take resumes
 * from the bytes the server already holds.
 */
export function uploadPendingTakes(): Promise<ReadonlyArray<CameraUploadOutcome>> {
  const run = queue.then(async () => {
    const camera = nativeCamera;
    if (!camera) return [];
    const takes = await camera.listTakes();
    const outcomes: CameraUploadOutcome[] = [];
    for (const take of takesAwaitingUpload(takes)) outcomes.push(await uploadTake(take));
    const latest = outcomes.length > 0 ? await camera.listTakes() : takes;
    // A preference the phone could not read deletes nothing.
    const removes = (await deleteAfterUpload.load()) ?? false;
    for (const take of videosToRemoveFromPhone(latest, removes)) {
      // The native side checks the proof again; any failure keeps the file for the next run.
      await camera.removeTakeVideo(take.takeId).catch(() => false);
    }
    return outcomes;
  });
  // Nothing sends the rest of a take that a restart cuts off until the camera opens again.
  queue = run.catch(() => undefined).finally(beginForegroundHandoff());
  void queue.then(notifyCameraTakesChanged);
  return run;
}

async function uploadTake(take: LocalCameraTake): Promise<CameraUploadOutcome> {
  const camera = nativeCamera!;
  const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
  const project =
    projects.find((candidate) => candidate.id === take.projectId) ??
    (take.projectId === INBOX_PROJECT_ID ? projects[0] : undefined);
  if (!project) {
    return { takeId: take.takeId, status: "waiting", reason: "project-unavailable" };
  }
  const environmentId = project.environmentId;
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (
    Option.isNone(connection) ||
    !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
  ) {
    return { takeId: take.takeId, status: "waiting", reason: "offline" };
  }
  try {
    // A rejected token or a checksum mismatch gets one fresh hash and token.
    for (let attempt = 0; ; attempt += 1) {
      const input = cameraTakeUploadInput(take, await camera.hashTake(take.takeId));
      const minted = await runAtomCommand(
        appAtomRegistry,
        cameraTakeEnvironment.createUploadUrl,
        { environmentId, input },
        { reportFailure: false },
      );
      if (minted._tag === "Failure") {
        const error = squashAtomCommandFailure(minted);
        captureCameraError("upload", error, { takeId: take.takeId, step: "upload address" });
        return {
          takeId: take.takeId,
          status: "failed",
          reason: error instanceof Error ? { message: error.message } : "server-rejected",
        };
      }
      const { relativeUrl } = minted.value;
      const token = relativeUrl.slice(relativeUrl.lastIndexOf("/") + 1);
      const base = connection.value.httpBaseUrl;
      const tusUrl = resolveAssetUrl(base, `${CAMERA_TAKE_TUS_ROUTE_PREFIX}/${token}`);
      const putUrl = resolveAssetUrl(base, relativeUrl);
      if (!tusUrl || !putUrl) return { takeId: take.takeId, status: "waiting", reason: "offline" };
      const state = await camera.uploadTake(take.takeId, tusUrl, putUrl, input.sizeBytes);
      if (state.remint && attempt === 0) continue;
      if (state.complete) return { takeId: take.takeId, status: "verified", path: state.path };
      const reason = state.error ? { message: state.error } : "incomplete";
      if (state.remint && state.error) {
        captureCameraError("upload", state.error, { takeId: take.takeId, step: "second attempt" });
      }
      return { takeId: take.takeId, status: state.remint ? "failed" : "waiting", reason };
    }
  } catch (error) {
    captureCameraError("upload", error, { takeId: take.takeId, step: "sending" });
    return {
      takeId: take.takeId,
      status: "failed",
      reason: { message: error instanceof Error ? error.message : String(error) },
    };
  }
}
