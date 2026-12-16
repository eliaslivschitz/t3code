import { describe, expect, it } from "vite-plus/test";

import { splitThreadPageSpeech, trackHeardWords } from "./threadPageSpeech.ts";

describe("splitThreadPageSpeech", () => {
  it("attaches the words that appeared after the hold began", () => {
    let heard = trackHeardWords([], "ship it", 1_000);
    heard = trackHeardWords(heard, "ship it but rename", 3_000);
    // The engine revised a word it had already shown; the earlier ones keep their time.
    heard = trackHeardWords(heard, "ship it but rename this one", 4_000);
    expect(
      splitThreadPageSpeech({
        transcript: "Ship it, but rename this one.",
        heard,
        startedAt: 0,
        endedAt: 5_000,
        heldSince: 2_500,
      }),
    ).toEqual({ attached: "but rename this one.", pending: "Ship it," });
  });

  it("keeps everything unattached without a hold, and splits by time without live text", () => {
    const base = { transcript: "one two three four", heard: [], startedAt: 0, endedAt: 4_000 };
    expect(splitThreadPageSpeech({ ...base, heldSince: undefined })).toEqual({
      pending: "one two three four",
    });
    expect(splitThreadPageSpeech({ ...base, heldSince: 2_000 })).toEqual({
      attached: "three four",
      pending: "one two",
    });
    expect(splitThreadPageSpeech({ ...base, transcript: "  ", heldSince: 2_000 })).toBeUndefined();
  });
});
