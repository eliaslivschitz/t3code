import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { describe, expect, it } from "vite-plus/test";

import {
  fulfillLitePairRequest,
  litePairErrorKey,
  pairingUrlForLite,
  parseLitePairRequest,
  watchPreparedBaseUrl,
} from "./litePair";

describe("parseLitePairRequest", () => {
  it("reads the environment and the request generation", () => {
    expect(parseLitePairRequest('{"environmentId":"env_1","generation":2}')).toEqual({
      environmentId: "env_1",
      generation: 2,
    });
  });

  it("rejects a payload that is not a pairing request", () => {
    expect(parseLitePairRequest("{")).toBeNull();
    expect(parseLitePairRequest('{"environmentId":1,"generation":2}')).toBeNull();
  });
});

describe("pairingUrlForLite", () => {
  it("builds a one-time link on the address Plus is using", () => {
    const pairingUrl = pairingUrlForLite("http://192.168.1.20:3773/ws?x=1", "pairing-token");
    expect(pairingUrl).toBe("http://192.168.1.20:3773/#token=pairing-token");
    expect(resolveRemotePairingTarget({ pairingUrl: pairingUrl! })).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "http://192.168.1.20:3773/",
      wsBaseUrl: "ws://192.168.1.20:3773/",
    });
  });

  it("rejects a credential-less or non-http address", () => {
    expect(pairingUrlForLite("http://192.168.1.20:3773/", "  ")).toBeNull();
    expect(pairingUrlForLite("file:///tmp/host", "pairing-token")).toBeNull();
  });
});

describe("litePairErrorKey", () => {
  it("maps Plus replies onto the screen the user sees", () => {
    expect(litePairErrorKey(Object.assign(new Error("cancelled"), { code: "PLUS_MISSING" }))).toBe(
      "plus_missing",
    );
    expect(litePairErrorKey(Object.assign(new Error("not_connected"), { code: "PLUS_REFUSED" }))).toBe(
      "not_connected",
    );
    expect(litePairErrorKey(Object.assign(new Error("denied"), { code: "PLUS_REFUSED" }))).toBe(
      "denied",
    );
    expect(litePairErrorKey(Object.assign(new Error("timeout"), { code: "PLUS_REFUSED" }))).toBe(
      "timeout",
    );
    expect(litePairErrorKey(new Error("mint exploded"))).toBe("failed");
  });
});

describe("watchPreparedBaseUrl", () => {
  it("uses a url that is already prepared", async () => {
    await expect(
      watchPreparedBaseUrl({ get: () => "https://host.example/", subscribe: () => () => {} }, 1_000),
    ).resolves.toBe("https://host.example/");
  });

  it("keeps a url delivered while subscribe is still returning", async () => {
    await expect(
      watchPreparedBaseUrl(
        {
          get: () => null,
          subscribe: (listener) => {
            listener("https://host.example/");
            return () => {};
          },
        },
        1_000,
      ),
    ).resolves.toBe("https://host.example/");
  });

  it("resolves a url that arrives later and stops listening", async () => {
    const captured: { notify?: (url: string | null) => void } = {};
    let stopped = false;
    const pending = watchPreparedBaseUrl(
      {
        get: () => null,
        subscribe: (next) => {
          captured.notify = next;
          return () => {
            stopped = true;
          };
        },
      },
      1_000,
    );
    const notify = captured.notify;
    if (notify === undefined) throw new Error("The update source did not subscribe.");
    notify("https://later.example/");
    await expect(pending).resolves.toBe("https://later.example/");
    expect(stopped).toBe(true);
  });
});

describe("fulfillLitePairRequest", () => {
  it("returns a signed pairing url for the connected environment", async () => {
    const finished: unknown[] = [];
    await fulfillLitePairRequest(
      { environmentId: "env_1", generation: 4 },
      {
        baseUrl: async () => "https://desk.tailnet.ts.net/pair",
        mint: async () => "pairing-token",
        finish: async (generation, result) => {
          finished.push([generation, result]);
        },
      },
    );
    expect(finished).toEqual([
      [
        4,
        { ok: true, url: "https://desk.tailnet.ts.net/#token=pairing-token" },
      ],
    ]);
  });

  it("reports that Plus is not connected instead of minting a link", async () => {
    let minted = false;
    const finished: unknown[] = [];
    await fulfillLitePairRequest(
      { environmentId: "env_1", generation: 5 },
      {
        baseUrl: async () => null,
        mint: async () => {
          minted = true;
          return "pairing-token";
        },
        finish: async (generation, result) => {
          finished.push([generation, result]);
        },
      },
    );
    expect(minted).toBe(false);
    expect(finished).toEqual([[5, { ok: false, reason: "not_connected" }]]);
  });
});
