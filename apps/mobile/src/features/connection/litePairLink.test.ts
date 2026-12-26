import { describe, expect, it } from "vite-plus/test";

import { parseLitePairingInput } from "./litePair";

describe("parseLitePairingInput", () => {
  it("parses t3code-lite deep links and raw pairing URLs", () => {
    const pairingUrl = "https://desk.example/#token=secret-code";
    const deepLink = `t3code-lite://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`;

    expect(parseLitePairingInput(deepLink)).toEqual({
      credential: "secret-code",
      httpBaseUrl: "https://desk.example/",
      wsBaseUrl: "wss://desk.example/",
    });
    expect(parseLitePairingInput(pairingUrl)).toEqual({
      credential: "secret-code",
      httpBaseUrl: "https://desk.example/",
      wsBaseUrl: "wss://desk.example/",
    });
  });

  it("rejects blank, non-pairing, and tokenless links", () => {
    expect(parseLitePairingInput("")).toBeNull();
    expect(parseLitePairingInput("t3code-lite://")).toBeNull();
    expect(parseLitePairingInput("t3code-lite://threads/1")).toBeNull();
    expect(parseLitePairingInput("https://desk.example/")).toBeNull();
  });
});
