import { describe, expect, it } from "vite-plus/test";

import { splitThreadPageSpeech, trackHeardWords } from "./threadPageSpeech.ts";

describe("splitThreadPageSpeech", () => {
  it("attaches the words heard after the hold began, including ones the live text never showed", () => {
    let heard = trackHeardWords([], "ship it", 1_000);
    // The engine revised a word it had already shown; the earlier ones keep their time.
    heard = trackHeardWords(heard, "ship it but", 3_000);
    expect(
      splitThreadPageSpeech({
        transcript: "Ship it, but rename this one.",
        heard,
        voiced: [],
        heldSince: 2_500,
      }),
    ).toEqual({ attached: "but rename this one.", pending: "Ship it," });
  });

  it("ignores silence before a hold when there is no live text", () => {
    const transcript = "fix this bug";
    // A minute of reading in silence, then three seconds of holding and talking.
    const voiced = [60_500, 61_000, 61_500, 62_000];
    expect(splitThreadPageSpeech({ transcript, heard: [], voiced, heldSince: 60_000 })).toEqual({
      attached: "fix this bug",
    });
    expect(
      splitThreadPageSpeech({
        transcript: "one two three four",
        heard: [],
        voiced: [1_000, 2_000, 61_000, 62_000],
        heldSince: 60_000,
      }),
    ).toEqual({ attached: "three four", pending: "one two" });
    expect(splitThreadPageSpeech({ transcript, heard: [], voiced: [], heldSince: 5 })).toEqual({
      attached: transcript,
    });
    expect(splitThreadPageSpeech({ transcript, heard: [], voiced, heldSince: undefined })).toEqual({
      pending: transcript,
    });
  });
});
