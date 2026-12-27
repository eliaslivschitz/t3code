import { Wakeups } from "@t3tools/client-runtime/connection";
import { describe, expect, it } from "vite-plus/test";

import { mobileApplicationActiveWakeup } from "./app-state-wakeups";

describe("mobileApplicationActiveWakeup", () => {
  it.each([
    ["inactive without background", null, 5_000, null],
    ["brief transient background under 1 s", 0, 999, null],
    ["background of 1 s", 0, 1_000, "application-active-probe"],
    ["background just under 10 s", 0, 9_999, "application-active-probe"],
    ["background of 10 s or more", 0, 10_000, "application-active-long"],
  ] as const)("%s", (_case, backgroundedAtMs, activeAtMs, expected) => {
    expect(mobileApplicationActiveWakeup(backgroundedAtMs, activeAtMs)).toBe(expected);
  });

  it.each([
    ["held for 1 s", 0, 1_000, "application-active-held"],
    ["held for 10 s", 0, 10_000, "application-active-held"],
    ["held overlay under 1 s", 0, 999, null],
    ["held without a background", null, 5_000, null],
  ] as const)("%s", (_case, backgroundedAtMs, activeAtMs, expected) => {
    expect(mobileApplicationActiveWakeup(backgroundedAtMs, activeAtMs, true)).toBe(expected);
  });

  it("does not resubscribe or relist when background sync held the connection", () => {
    expect(Wakeups.shouldResubscribeAfterWakeup("application-active-held")).toBe(false);
    expect(Wakeups.shouldRelistAccountAfterWakeup("application-active-held")).toBe(false);
    expect(Wakeups.resetsRetryBackoff("application-active-held")).toBe(true);
    expect(Wakeups.reachesConnectionSupervisor("application-active-held", "connected")).toBe(true);
  });
});
