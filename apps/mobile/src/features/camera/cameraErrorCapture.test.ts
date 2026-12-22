import { describe, expect, it } from "vite-plus/test";

import {
  cameraErrorComputer,
  cameraErrorsToSend,
  isExpectedCameraCondition,
  recordCameraError,
  type CameraErrorRecord,
} from "./cameraErrorCaptureLogic";

const HOUR = 60 * 60 * 1000;

describe("camera error reports", () => {
  it("sends a fault once however often it repeats, and again after a day", () => {
    let records: ReadonlyArray<CameraErrorRecord> = [];
    const see = (message: string, now: number) => {
      records = recordCameraError(records, { source: "open", message }, now);
      return cameraErrorsToSend(records).map((record) => record.message);
    };
    const markSent = (now: number) => {
      records = records.map((record) => ({ ...record, sentAt: now }));
    };

    expect(see("Camera error 4", 0)).toEqual(["Camera error 4"]);
    markSent(0);
    expect(see("Camera error 5", HOUR)).toEqual([]);
    expect(records).toMatchObject([{ count: 2 }]);
    expect(see("This camera mode is not supported", HOUR)).toEqual([
      "This camera mode is not supported",
    ]);
    markSent(HOUR);
    expect(see("Camera error 4", 26 * HOUR)).toEqual(["Camera error 4"]);
    markSent(26 * HOUR);
    expect(see("The depth_v2 model did not start", 27 * HOUR)).toHaveLength(1);
    expect(see("The depth_v3 model did not start", 27 * HOUR)).toHaveLength(2);
    expect(see("Unknown take take-mf1x2y3z-a1b2c3d4", 27 * HOUR)).toHaveLength(3);
    expect(see("Unknown take take-mf9x8y7z-z9y8x7w6", 27 * HOUR)).toHaveLength(3);
  });

  it("goes to the computer that builds the app, not to a server or phone with a copy", () => {
    const server = { environmentId: "server", platform: { os: "linux", arch: "x64" } } as const;
    const laptop = { environmentId: "laptop", platform: { os: "windows", arch: "x64" } } as const;
    expect(cameraErrorComputer([server, laptop], null)).toBe(laptop);
    expect(cameraErrorComputer([server, laptop], "server")).toBe(server);
    expect(cameraErrorComputer([server], null)).toBeNull();
  });

  it("starts no agent for what the user or the phone has to resolve", () => {
    for (const message of [
      "Call to function 'T3Camera.open' has been rejected.\n→ Caused by: Camera error 1",
      "Download FastVLM 0.5B (SM8850) first.",
      "Enable FastVLM or Gemma 4 first.",
      "Phone storage is almost full.",
      "Camera disconnected. The take was saved.",
      'Unable to resolve host "example.com"',
      "Broken pipe",
      "Upload failed: HTTP 502",
    ]) {
      expect(isExpectedCameraCondition(message), message).toBe(true);
    }
    expect(isExpectedCameraCondition("Camera error 4")).toBe(false);
    expect(isExpectedCameraCondition("FastVLM is not loaded.")).toBe(false);
    expect(isExpectedCameraCondition("Upload failed: Unknown take (HTTP 400)")).toBe(false);
  });
});
