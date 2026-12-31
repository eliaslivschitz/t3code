import { expect, it } from "vite-plus/test";

import { assistantSessionStep } from "./assistantSession.ts";

const asked = {
  asked: true,
  inCall: false,
  dictation: ["idle", "idle"] as const,
  ready: true,
  offline: false,
  tooLate: false,
};

it("starts a call only after the user asked, beside no other recording", () => {
  expect(assistantSessionStep(asked)).toBe("start");
  expect(assistantSessionStep({ ...asked, dictation: ["error", "idle"] })).toBe("start");
  expect(assistantSessionStep({ ...asked, asked: false })).toBe("ask");
  expect(assistantSessionStep({ ...asked, inCall: true })).toBe("call");
  for (const phase of ["preparing", "recording", "transcribing", "post-processing"] as const) {
    expect(assistantSessionStep({ ...asked, dictation: ["idle", phase] })).toBe("stop-dictation");
    expect(assistantSessionStep({ ...asked, asked: false, dictation: [phase] })).toBe("ask");
  }
});

it("waits for a cold start, and never listens for a press from too long ago", () => {
  expect(assistantSessionStep({ ...asked, ready: false })).toBe("wait");
  expect(assistantSessionStep({ ...asked, ready: false, tooLate: true })).toBe("unavailable");
  expect(assistantSessionStep({ ...asked, tooLate: true })).toBe("unavailable");
  expect(assistantSessionStep({ ...asked, tooLate: true, dictation: ["recording"] })).toBe(
    "unavailable",
  );
  expect(assistantSessionStep({ ...asked, tooLate: true, offline: true })).toBe("offline");
  expect(assistantSessionStep({ ...asked, offline: true })).toBe("offline");
});
