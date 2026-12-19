import { expect, it } from "vite-plus/test";

import { resolveDictationLayout } from "./dictationLayout";

it("floats the level above the composer while the built-in recorder works", () => {
  expect(resolveDictationLayout({ phase: "recording", hexLiveMode: false })).toEqual({
    levelFloats: true,
  });
  expect(resolveDictationLayout({ phase: "transcribing", hexLiveMode: false })).toEqual({
    levelFloats: true,
  });
});

it("floats the Hex live level only while recording, so its finishing note keeps that spot", () => {
  expect(resolveDictationLayout({ phase: "recording", hexLiveMode: true })).toEqual({
    levelFloats: true,
  });
  expect(resolveDictationLayout({ phase: "transcribing", hexLiveMode: true })).toEqual({
    levelFloats: false,
  });
});
