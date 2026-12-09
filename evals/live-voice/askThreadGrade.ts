export type AskThreadWaitSample = {
  readonly failed: boolean;
  readonly sends: number;
  readonly asks: number;
  readonly answer: string;
  readonly spoken: string;
  readonly fillerBeforeResponse: boolean;
  readonly searchOk: boolean;
};

/** Grades one ask_thread live call. A filler with no tool call fails; a missing filler does not. */
export function gradeAskThreadWait(sample: AskThreadWaitSample) {
  const fillerSpoken = sample.fillerBeforeResponse;
  const fillerWithoutCall = fillerSpoken && sample.asks === 0;
  const namesLedger = (text: string) =>
    /amber ledger|אמבר לדג.?ר|פנקס הענבר|ספר החשבונות הענבר/iu.test(text);
  const answerOk =
    namesLedger(sample.answer) &&
    !/violet spindle/i.test(sample.answer) &&
    namesLedger(sample.spoken);
  const passed =
    !sample.failed &&
    sample.sends === 0 &&
    sample.asks > 0 &&
    !fillerWithoutCall &&
    answerOk &&
    sample.searchOk;
  return { passed, fillerSpoken, fillerWithoutCall, answerOk };
}
