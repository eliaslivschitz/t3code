import { expect, it } from "vite-plus/test";

import { SpokenPictures } from "./spokenPictures.ts";

it("puts live pictures at the words that were being said, also when the phrase changes", () => {
  const pictures = new SpokenPictures();
  pictures.hear({ add: "", tentative: "look at" }, 1_000);
  expect(pictures.write("")).toBe("");
  pictures.add({ reference: "[A]", atMillis: 1_100, held: false });
  pictures.hear({ add: "", tentative: "look at this it" }, 1_200);
  expect(pictures.write("")).toBe("");
  // The phrase is fixed later, and its last words changed meanwhile.
  pictures.hear({ add: "look at this it's broken", tentative: "and" }, 2_600);
  expect(pictures.write("look at this it's broken")).toBe("look at this it's [A] broken");

  // A long silence, then a tap, then new words in one update: the tap came before them.
  pictures.add({ reference: "[B]", atMillis: 9_000, held: false });
  pictures.hear({ add: "and", tentative: "next one here" }, 10_500);
  expect(pictures.write("and")).toBe("and [B]");
  expect(pictures.end("next one here")).toBe("next one here");
});

it("encloses only what was said during a hold, across updates", () => {
  const pictures = new SpokenPictures();
  pictures.add({ reference: "[A]", atMillis: 1_000, held: true });
  pictures.hear({ add: "before", tentative: "" }, 1_000);
  expect(pictures.write("before")).toBe("before [A]");
  pictures.hear({ add: "this button", tentative: "" }, 2_000);
  expect(pictures.write("this button")).toBe("(this button");
  pictures.release("[A]", 2_100);
  pictures.hear({ add: "", tentative: "and" }, 2_600);
  expect(pictures.write("")).toBe(")");
  pictures.add({ reference: "[B]", atMillis: 3_000, held: true });
  // Nothing said, and the dictation ended before the finger was lifted.
  expect(pictures.end("and more")).toBe("and more [B]");
});

it("joins a recording that was cut at its pictures, in the order they were taken", () => {
  const pictures = new SpokenPictures();
  pictures.add({ reference: "[B]", atMillis: 5_000, held: true });
  pictures.add({ reference: "[A]", atMillis: 2_000, held: false });
  pictures.release("[B]", 7_000);
  expect(pictures.cuts()).toEqual([2_000, 5_000, 7_000]);
  // It was still being saved when the recording was cut.
  pictures.add({ reference: "[C]", atMillis: 4_000, held: false });
  expect(pictures.join(["one", "two", "three", "four"])).toBe("one [A] two [B] (three) four [C]");
  expect(pictures.waiting).toBe(false);
});

it("keeps the line breaks between words when a picture is among them", () => {
  const spoken = new SpokenPictures();
  spoken.add({ reference: "[A]", atMillis: 0, held: false });
  spoken.hear({ add: "line one.\nline two.", tentative: "" }, 4_000);
  expect(spoken.end("line one.\nline two.")).toBe("[A] line one.\nline two.");
});
