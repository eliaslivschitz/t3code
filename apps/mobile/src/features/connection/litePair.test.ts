import { describe, expect, it, vi } from "vite-plus/test";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { answerLiteRequest, decodeLiteRequest, liteConnectionErrorKey } from "./litePair";
import { describePlusConnection, primaryEnvironmentAuth } from "./litePairClient";

const nativeRequest = vi.hoisted(() => vi.fn<(request: string) => Promise<string>>());
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ requestConnection: nativeRequest }),
}));

const environmentId = "env-1";
const endpoint = { environmentId, label: "Desk", httpBaseUrl: "https://desk.example/" };
const connection = {
  ...endpoint,
  openSocket: async () => "wss://desk.example/ws?wsTicket=fresh",
  headers: async (method: string, url: string) => ({
    authorization: "DPoP session",
    dpop: method + " " + url,
  }),
};
const request = (operation: "describe" | "socket") => ({ environmentId, operation });

describe("the Lite connection handoff", () => {
  it("exposes the live endpoint without serializing session secrets", async () => {
    expect(await answerLiteRequest(request("describe"), connection)).toEqual(endpoint);
  });
  it("opens and reopens the socket through Plus and authorizes the thread HTTP requests", async () => {
    let attempts = 0;
    const host = {
      ...connection,
      openSocket: async () => "wss://desk.example/ws?wsTicket=" + ++attempts,
    };
    nativeRequest.mockImplementation(async (raw) =>
      JSON.stringify(await answerLiteRequest(decodeLiteRequest(raw), host)),
    );
    const endpoint = await describePlusConnection(environmentId);
    const target = new PrimaryConnectionTarget({
      environmentId: EnvironmentId.make(endpoint.environmentId),
      label: endpoint.label,
      httpBaseUrl: endpoint.httpBaseUrl,
      wsBaseUrl: "wss://desk.example/",
    });
    const prepare = primaryEnvironmentAuth.prepareConnection!;
    const first = await Effect.runPromise(prepare(target));
    expect(first.socketUrl).toBe("wss://desk.example/ws?wsTicket=1");
    const auth = first.httpAuthorization;
    if (auth?._tag !== "Delegated") throw new Error("Expected Plus to own authorization");
    const url = endpoint.httpBaseUrl + "api/orchestration/threads/baked";
    await expect(Effect.runPromise(auth.headers("GET", url))).resolves.toEqual({
      authorization: "DPoP session",
      dpop: "GET " + url,
    });
    expect((await Effect.runPromise(prepare(target))).socketUrl).toBe(
      "wss://desk.example/ws?wsTicket=2",
    );
    nativeRequest.mockResolvedValueOnce(JSON.stringify({ ...endpoint, environmentId: "other" }));
    await expect(describePlusConnection(environmentId)).rejects.toThrow("not_connected");
  });
  it("requires the requested live environment even when Lite has opened it before", async () => {
    await expect(answerLiteRequest(request("describe"), null)).rejects.toThrow("not_connected");
    await expect(
      answerLiteRequest({ environmentId: "other", operation: "socket" }, connection),
    ).rejects.toThrow("not_connected");
  });
  it("authorizes HTTP for the current origin only", async () => {
    const url = "https://desk.example/api/auth/session";
    expect(
      await answerLiteRequest(
        { environmentId, operation: "headers", method: "GET", url },
        connection,
      ),
    ).toEqual({
      authorization: "DPoP session",
      dpop: "GET " + url,
    });
    await expect(
      answerLiteRequest(
        {
          environmentId,
          operation: "headers",
          method: "GET",
          url: "https://desk.example.evil.test/api/auth/session",
        },
        connection,
      ),
    ).rejects.toThrow("denied");
  });
  it.each(["plus_missing", "not_connected", "denied", "timeout"] as const)(
    "preserves retry feedback for %s",
    (reason) => {
      expect(liteConnectionErrorKey({ code: reason })).toBe(reason);
    },
  );
});
