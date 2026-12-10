import { describe, expect, it } from "@effect/vitest";

import { isSettled, shouldProcess } from "./pipeline.ts";
import type { EditSidecar } from "./sidecar.ts";

const base = {
  version: 1 as const,
  takeId: "take-1",
  hook: null,
  caption: null,
  outputPath: null,
  error: null,
  updatedAt: 1_000,
  attempt: 1,
};

function sidecar(patch: Partial<EditSidecar>): EditSidecar {
  return { ...base, status: "transcribing", ...patch };
}

describe("camera edit queue", () => {
  it("retries a failed take once and keeps a fresh transcription in place", () => {
    expect(shouldProcess(null)).toBe(true);
    expect(isSettled(null)).toBe(false);
    expect(shouldProcess(sidecar({ status: "failed", attempt: 1 }))).toBe(true);
    expect(shouldProcess(sidecar({ status: "failed", attempt: 2 }))).toBe(false);
    expect(isSettled(sidecar({ status: "failed", attempt: 2 }))).toBe(true);
    expect(
      isSettled(sidecar({ status: "ready", outputPath: "C:/Videos/clip.captioned.mp4" })),
    ).toBe(true);
    const now = 1_000 + 31 * 60_000;
    expect(shouldProcess(sidecar({ status: "transcribing", updatedAt: 1_000 }), 1_000)).toBe(false);
    expect(shouldProcess(sidecar({ status: "transcribing", updatedAt: 1_000 }), now)).toBe(true);
  });
});
