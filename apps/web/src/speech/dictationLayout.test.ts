import { expect, it } from "vite-plus/test";

import { resolveDictationLayout } from "./dictationLayout";

it("covers an empty draft while the built-in recorder holds the transcript", () => {
  expect(
    resolveDictationLayout({ phase: "recording", draftHadText: false, hexLiveMode: false }),
  ).toEqual({ coversDraft: true, levelFloats: false });
});

it("floats the level above a draft that already had text", () => {
  expect(
    resolveDictationLayout({ phase: "recording", draftHadText: true, hexLiveMode: false }),
  ).toEqual({ coversDraft: false, levelFloats: true });
});

it.each(["recording", "transcribing", "post-processing"] as const)(
  "never covers the editor in Hex live mode while %s",
  (phase) => {
    expect(resolveDictationLayout({ phase, draftHadText: false, hexLiveMode: true })).toMatchObject(
      { coversDraft: false },
    );
  },
);

it("floats the Hex live level over an empty draft", () => {
  expect(
    resolveDictationLayout({ phase: "recording", draftHadText: false, hexLiveMode: true }),
  ).toEqual({ coversDraft: false, levelFloats: true });
});

it("keeps the Hex live level off the spot its finishing note takes", () => {
  expect(
    resolveDictationLayout({ phase: "transcribing", draftHadText: true, hexLiveMode: true }),
  ).toEqual({ coversDraft: false, levelFloats: false });
  expect(
    resolveDictationLayout({ phase: "transcribing", draftHadText: true, hexLiveMode: false }),
  ).toEqual({ coversDraft: false, levelFloats: true });
});
