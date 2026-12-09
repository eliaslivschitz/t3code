import { describe, expect, it } from "vite-plus/test";

import { cameraTakeUploadInput, takesAwaitingUpload, type LocalCameraTake } from "./cameraTakes.ts";

const take = (overrides: Partial<LocalCameraTake>): LocalCameraTake => ({
  takeId: "take-0001-abcd",
  projectId: "project-1",
  projectTitle: "Vlog",
  fileName: "2026-12-08_221530_Back_2160p30.mp4",
  capturedAt: 10,
  state: "ready",
  sizeBytes: 1000,
  capture: { lens: "Back", width: 2160, height: 3840, fps: 30, audioDevice: "DJI Mic Mini" },
  upload: { state: "pending", receivedBytes: 0 },
  ...overrides,
});

describe("camera takes", () => {
  it("uploads finished and recovered takes, oldest first, and skips verified ones", () => {
    const queue = takesAwaitingUpload([
      take({ takeId: "b", capturedAt: 20 }),
      take({ takeId: "a", capturedAt: 10, state: "recovered" }),
      take({ takeId: "recording", state: "recording" }),
      take({ takeId: "empty", sizeBytes: 0 }),
      take({ takeId: "done", upload: { state: "verified", receivedBytes: 1000 } }),
    ]);
    expect(queue.map((entry) => entry.takeId)).toEqual(["a", "b"]);
  });

  it("fills capture fields the journal is missing so the server contract always decodes", () => {
    const input = cameraTakeUploadInput(take({ capture: { fps: 29.97 } }), "f".repeat(64));
    expect(input.capture).toMatchObject({
      lens: "camera",
      fps: 30,
      videoCodec: "hevc",
      audioDevice: "none",
    });
    expect(input.sizeBytes).toBe(1000);
  });
});
