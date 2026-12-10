import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  cameraTakeUploadInput,
  createCameraTakeEnvironmentAtoms,
  takesAwaitingUpload,
  type LocalCameraTake,
} from "@t3tools/client-runtime/state/camera-takes";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentSession, readEnvironmentScope } from "../../state/session";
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

/**
 * Sends every finished take that the computer does not have yet, one at a time. Safe to call
 * often: each take resumes from the bytes the server already holds.
 */
export function uploadPendingTakes(): Promise<ReadonlyArray<CameraUploadOutcome>> {
  const run = queue.then(async () => {
    const camera = nativeCamera;
    if (!camera) return [];
    const pending = takesAwaitingUpload(await camera.listTakes());
    const outcomes: CameraUploadOutcome[] = [];
    for (const take of pending) outcomes.push(await uploadTake(take));
    return outcomes;
  });
  queue = run.catch(() => undefined);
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
    const sha256 = await camera.hashTake(take.takeId);
    const minted = await runAtomCommand(
      appAtomRegistry,
      cameraTakeEnvironment.createUploadUrl,
      { environmentId, input: cameraTakeUploadInput(take, sha256) },
      { reportFailure: false },
    );
    if (minted._tag === "Failure") {
      const error = squashAtomCommandFailure(minted);
      return {
        takeId: take.takeId,
        status: "failed",
        reason: error instanceof Error ? { message: error.message } : "server-rejected",
      };
    }
    const url = resolveAssetUrl(connection.value.httpBaseUrl, minted.value.relativeUrl);
    if (!url) return { takeId: take.takeId, status: "waiting", reason: "offline" };
    const state = await camera.uploadTake(take.takeId, url, minted.value.receivedBytes);
    return state.complete
      ? { takeId: take.takeId, status: "verified", path: state.path }
      : {
          takeId: take.takeId,
          status: "waiting",
          reason: state.error ? { message: state.error } : "incomplete",
        };
  } catch (error) {
    return {
      takeId: take.takeId,
      status: "failed",
      reason: { message: error instanceof Error ? error.message : String(error) },
    };
  }
}
