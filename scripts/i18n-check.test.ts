import { describe, expect, it } from "vite-plus/test";

import { scannedFiles } from "./i18n-check.ts";

describe("scannedFiles", () => {
  it("keeps the files an app scans, from the app, and drops the ones its config excludes", () => {
    const src = [
      "src/**/*.{ts,tsx}",
      "../mobile-nitro/src/**/*.{ts,tsx}",
      "../../packages/shared/src/**/*.{ts,tsx}",
      "!../../packages/{client-runtime,shared}/src/**/*.test.{ts,tsx}",
      "!**/*.test.{ts,tsx}",
    ];
    const files = [
      "apps/mobile/src/features/home/Home.tsx",
      "apps/mobile/src/features/home/Home.test.tsx",
      "apps/mobile/babel.config.js",
      "apps/mobile-nitro/src/App.tsx",
      "apps/web/src/main.tsx",
      "packages/shared/src/usageLimitsCopy.ts",
      "packages/shared/src/usageLimits.test.ts",
    ];
    expect(scannedFiles("apps/mobile", src, files)).toEqual([
      "src/features/home/Home.tsx",
      "../mobile-nitro/src/App.tsx",
      "../../packages/shared/src/usageLimitsCopy.ts",
    ]);
    const windowsFiles = files.map((file) => file.replaceAll("/", "\\"));
    expect(scannedFiles("apps/mobile", src, windowsFiles)).toEqual(
      scannedFiles("apps/mobile", src, files),
    );
  });
});
