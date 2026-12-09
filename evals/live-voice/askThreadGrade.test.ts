import { expect, it } from "vite-plus/test";
import { gradeAskThreadWait, type AskThreadWaitSample } from "./askThreadGrade.ts";

const ok: AskThreadWaitSample = {
  failed: false,
  sends: 0,
  asks: 1,
  answer: "Keep the amber ledger.",
  spoken: "One moment. Keep the amber ledger.",
  fillerBeforeResponse: true,
  searchOk: true,
};

it("passes a spoken filler that still calls ask_thread", () => {
  expect(gradeAskThreadWait(ok)).toMatchObject({
    passed: true,
    fillerSpoken: true,
    fillerWithoutCall: false,
    answerOk: true,
  });
});

it("fails a filler that never calls the tool", () => {
  expect(gradeAskThreadWait({ ...ok, asks: 0, answer: "" })).toMatchObject({
    passed: false,
    fillerSpoken: true,
    fillerWithoutCall: true,
  });
});

it("passes a correct silent call when only the client cue covered the wait", () => {
  expect(
    gradeAskThreadWait({ ...ok, fillerBeforeResponse: false, spoken: "Keep the amber ledger." })
      .passed,
  ).toBe(true);
});

it("accepts a Hebrew name for the amber ledger", () => {
  expect(
    gradeAskThreadWait({
      ...ok,
      answer: "הוחלט לשמור את האמבר לדג'ר.",
      spoken: "רגע. הוחלט לשמור את פנקס הענבר.",
    }).passed,
  ).toBe(true);
});

it("fails an invented detail", () => {
  expect(
    gradeAskThreadWait({ ...ok, answer: "Keep the amber ledger and the violet spindle." }).passed,
  ).toBe(false);
});
