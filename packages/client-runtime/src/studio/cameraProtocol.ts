import type { CameraTakeRun } from "@t3tools/contracts";

import type { StudioChange, StudioValues } from "./coreProtocol.ts";

/** A model the phone's camera can run, and whether its file is on the phone. */
export interface StudioPhoneModel {
  readonly id: string;
  readonly ready: boolean;
  readonly sizeBytes: number | null;
}
export interface StudioCameraOps {
  /** Like `settings.save`, for what is kept only on this phone. */
  "phone.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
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
  readonly "phone.models": { readonly input: null; readonly data: readonly StudioPhoneModel[] };
}
