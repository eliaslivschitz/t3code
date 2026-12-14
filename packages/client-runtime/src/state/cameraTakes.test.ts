import { describe, expect, it } from "vite-plus/test";

import {
  cameraTakeUploadInput,
  nextClipIndex,
  openTakeGroup,
  takesAwaitingUpload,
  videosToRemoveFromPhone,
  type LocalCameraTake,
} from "./cameraTakes.ts";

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

  describe("take groups", () => {
    const clip = (takeId: string, index: number, capturedAt: number, extra = {}) =>
      take({ takeId, capturedAt, group: { id: "group-1", index }, ...extra });
    const clipIds = (takes: ReadonlyArray<LocalCameraTake>) =>
      openTakeGroup(takes)?.clips.map((entry) => entry.takeId);

    it("orders the open group's clips by shooting index without failed or recording ones", () => {
      const takes = [
        take({
          takeId: "kept",
          capturedAt: 90,
          group: { id: "kept-1", index: 0, kept: true, count: 1 },
        }),
        clip("third", 2, 30),
        clip("first", 0, 10),
        clip("broken", 3, 40, { state: "failed" }),
        clip("live", 4, 50, { state: "recording" }),
        clip("second", 1, 20, { state: "recovered" }),
        take({ takeId: "single", capturedAt: 60 }),
      ];
      expect(openTakeGroup(takes)?.groupId).toBe("group-1");
      expect(clipIds(takes)).toEqual(["first", "second", "third"]);
      expect(openTakeGroup(takes.slice(0, 1))).toBeNull();
    });

    it("undo takes the last clip, and the next clip records in its place", () => {
      const takes = [clip("a", 0, 10), clip("b", 1, 20)];
      const last = openTakeGroup(takes)!.clips.at(-1)!;
      expect(last.takeId).toBe("b");
      const afterUndo = openTakeGroup(takes.filter((entry) => entry !== last))!;
      expect(afterUndo.clips.map((entry) => entry.takeId)).toEqual(["a"]);
      expect(nextClipIndex(afterUndo.clips)).toBe(1);
      expect(nextClipIndex([])).toBe(0);
    });

    it("holds clips back until the group is kept, then sends their place in it", () => {
      const pending = clip("pending", 0, 10);
      const kept = take({
        takeId: "kept-clip",
        group: { id: "group-2", index: 1, kept: true, count: 3 },
      });
      expect(takesAwaitingUpload([pending, kept]).map((entry) => entry.takeId)).toEqual([
        "kept-clip",
      ]);
      expect(cameraTakeUploadInput(kept, "f".repeat(64))).toMatchObject({
        groupId: "group-2",
        clipIndex: 1,
        clipCount: 3,
      });
      expect(cameraTakeUploadInput(take({}), "f".repeat(64))).not.toHaveProperty("groupId");
    });
  });

  describe("removing the phone's copy", () => {
    const phoneSha = "a".repeat(64);
    const proven = (overrides: Partial<LocalCameraTake> = {}) =>
      take({
        sha256: phoneSha,
        upload: {
          state: "verified",
          receivedBytes: 1000,
          proof: { complete: true, receivedBytes: 1000, sha256: phoneSha },
        },
        ...overrides,
      });
    const removed = (takes: ReadonlyArray<LocalCameraTake>, enabled = true) =>
      videosToRemoveFromPhone(takes, enabled).map((entry) => entry.takeId);
    const withProof = (proof: NonNullable<LocalCameraTake["upload"]["proof"]>) => ({
      upload: { state: "verified" as const, receivedBytes: 1000, proof },
    });

    it("removes only a video whose SHA-256 and size the computer confirmed", () => {
      expect(
        removed([
          proven({ takeId: "match" }),
          proven({
            takeId: "other-sha",
            ...withProof({ complete: true, receivedBytes: 1000, sha256: "b".repeat(64) }),
          }),
          proven({
            takeId: "no-computer-sha",
            ...withProof({ complete: true, receivedBytes: 1000 }),
          }),
          take({ takeId: "no-phone-sha", upload: proven().upload }),
          proven({
            takeId: "short",
            ...withProof({ complete: true, receivedBytes: 999, sha256: phoneSha }),
          }),
          proven({
            takeId: "incomplete",
            ...withProof({ complete: false, receivedBytes: 1000, sha256: phoneSha }),
          }),
          proven({ takeId: "legacy-verified", upload: { state: "verified", receivedBytes: 1000 } }),
          proven({ takeId: "already-removed", videoRemoved: true }),
          proven({ takeId: "unkept-clip", group: { id: "group-3", index: 0 } }),
        ]),
      ).toEqual(["match"]);
    });

    it("removes nothing when the setting is off", () => {
      expect(removed([proven({ takeId: "match" })], false)).toEqual([]);
    });
  });
});
