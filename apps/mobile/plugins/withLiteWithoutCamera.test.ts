import { describe, expect, it } from "vite-plus/test";

import withLiteWithoutCamera from "./withLiteWithoutCamera.cjs";

const { excludeLiteModules } = withLiteWithoutCamera;

const SETTINGS = `plugins {
  id("expo-autolinking-settings")
}
expoAutolinking.useExpoModules()

include ':app'
`;

describe("withLiteWithoutCamera", () => {
  it("excludes the camera module before Expo autolinks modules", () => {
    const next = excludeLiteModules(SETTINGS);
    expect(next).toContain(
      'expoAutolinking.exclude = ["t3-camera","t3-image-gen"]\nexpoAutolinking.useExpoModules()',
    );
    expect(excludeLiteModules(next)).toBe(next);
  });

  it("fails loudly when the Expo template no longer autolinks this way", () => {
    expect(() => excludeLiteModules("include ':app'\n")).toThrow(/Expo template changed/);
  });
});
