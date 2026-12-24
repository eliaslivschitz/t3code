import type { CameraTakeRun } from "@t3tools/contracts";

import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import type { Json } from "./protocol.ts";

/** A model the phone's camera can run, and whether its file is on the phone. */
export interface StudioPhoneModel {
  readonly id: string;
  readonly ready: boolean;
  readonly sizeBytes: number | null;
}
/** The phone's camera while the studio looks through it. "busy" is the camera screen, or a take. */
export interface StudioLiveCamera {
  readonly state: "starting" | "on" | "busy" | "denied" | "failed";
  /** Why it failed, or with "on" why a step of the pipeline does not work. */
  readonly text?: string;
  /** The shape of the picture. A phone that is turned changes it, and then the frames tell. */
  readonly width?: number;
  readonly height?: number;
}
export interface StudioLiveView {
  readonly id: string;
  /** The picture after the pipeline's effect, or as the camera sees it. */
  readonly effect: boolean;
  readonly width: number;
}
export interface StudioLiveFrame {
  readonly id: string;
  /** In base64. */
  readonly jpeg: string;
}
export interface StudioCameraOps {
  /** Like `settings.save`, for what is kept only on this phone. */
  "phone.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
  /**
   * The next frame of each view, newer than the one before, or null when none came within two
   * seconds. Asking again only after drawing keeps a slow phone from building a queue.
   */
  "camera.frames": {
    readonly input: { readonly views: readonly StudioLiveView[] };
    readonly output: readonly (StudioLiveFrame | null)[];
  };
}
/**
 * What only the phone in hand knows. Paths of `phone`: `camera.pipelines`, `camera.clipTap`,
 * `camera.deleteAfterUpload`, `camera.autoDownload`, and to read only `camera.general` (what unset
 * fields of a pipeline follow) and `camera.receiver` (the computer that gets the next take, or null).
 */
export interface StudioCameraTopics {
  /** Newest first. The server keeps no push for these, so they are read again every few seconds. */
  readonly "camera.takes": {
    readonly input: { readonly limit: number };
    readonly data: readonly CameraTakeRun[];
  };
  readonly phone: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  /**
   * The camera runs for as long as this is followed. The input is a pipeline in the camera's own
   * format, saved or not, and null for the bare camera.
   */
  readonly "camera.live": {
    readonly input: { readonly pipeline: Json | null };
    readonly data: StudioLiveCamera;
  };
  readonly "phone.models": { readonly input: null; readonly data: readonly StudioPhoneModel[] };
}
