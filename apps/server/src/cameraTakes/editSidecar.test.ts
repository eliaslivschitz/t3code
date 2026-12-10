import { describe, expect, it } from "@effect/vitest";

import { editedDownloadName, isInsideDirectory, parseEditSidecar } from "./editSidecar.ts";

describe("camera take edit sidecar", () => {
  it("reads a finished edit and ignores junk", () => {
    expect(
      parseEditSidecar(
        JSON.stringify({
          version: 1,
          takeId: "take-0001-abcd",
          status: "ready",
          hook: "Stop scrolling",
          caption: "A short caption",
          outputPath: "C:/Videos/clip.captioned.mp4",
          error: null,
          extra: true,
        }),
      ),
    ).toMatchObject({
      status: "ready",
      hook: "Stop scrolling",
      caption: "A short caption",
    });
    expect(parseEditSidecar("{")).toBeNull();
    expect(
      parseEditSidecar(JSON.stringify({ version: 2, takeId: "take-0001-abcd", status: "ready" })),
    ).toBeNull();
  });

  it("keeps the edited file inside the media folder and names the download", () => {
    expect(
      isInsideDirectory("C:/Videos/T3 Camera", "C:/Videos/T3 Camera/Camera/clip.captioned.mp4"),
    ).toBe(true);
    expect(isInsideDirectory("C:/Videos/T3 Camera", "C:/Windows/notepad.exe")).toBe(false);
    expect(isInsideDirectory("C:/Videos/T3 Camera", "C:/Videos/T3 Camera/../outside.mp4")).toBe(
      false,
    );
    expect(isInsideDirectory("C:/Videos/T3 Camera", "C:/Videos/T3 Camera")).toBe(false);
    expect(editedDownloadName("../clip.captioned.mp4")).toBe("clip.captioned.mp4");
    expect(editedDownloadName("take name.mp4")).toBe("take_name.mp4");
  });
});
