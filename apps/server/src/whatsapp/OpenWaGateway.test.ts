import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { makeOpenWaGateway } from "./OpenWaGateway.ts";

const file = {
  sessionId: "2766afda-dc04-4f43-a345-be2c34dbf131",
  phone: "+12025550101",
  apiUrl: "http://127.0.0.1:2785/api",
  apiKeyFile: "agent-key",
  clientApiKeyFile: "client-key",
};
const account = { sessionId: file.sessionId, phone: file.phone };
const files: Record<string, string> = {
  "openwa.json": JSON.stringify(file),
  "agent-key": "agent-secret\n",
  "client-key": "client-secret\n",
};
const readText = (path: string) =>
  path in files
    ? Effect.succeed(files[path]!)
    : Effect.fail(
        PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method: "read" }),
      );

describe("OpenWA gateway", () => {
  it.effect("reports the session with the client key and never returns key values", () =>
    Effect.gen(function* () {
      const transport = vi.fn<typeof fetch>(async () =>
        Response.json({
          id: file.sessionId,
          status: "qr_ready",
          phone: null,
          pushName: "Fixture",
          lastError: null,
        }),
      );
      const status = yield* makeOpenWaGateway(readText, "openwa.json", transport).status();
      expect(transport.mock.calls[0]?.[1]?.headers).toMatchObject({ "X-API-Key": "client-secret" });
      expect(status).toMatchObject({
        gateway: "ok",
        binding: { dashboardUrl: "http://127.0.0.1:2785/", agentKey: "file", clientKey: "file" },
        session: { status: "qr_ready", pushName: "Fixture" },
      });
      expect(JSON.stringify(status)).not.toContain("secret");
      const other = vi.fn<typeof fetch>(async () =>
        Response.json({ id: "another-session", status: "ready" }),
      );
      const moved = yield* makeOpenWaGateway(readText, "openwa.json", other).status();
      expect(moved).toMatchObject({ gateway: "missingSession", session: null });
    }),
  );

  it.effect("tells a missing file, an unreachable gateway and a rejected key apart", () =>
    Effect.gen(function* () {
      const missing = yield* makeOpenWaGateway(readText, "absent.json").status();
      expect(missing.gateway).toBe("unconfigured");
      const down = vi.fn<typeof fetch>(async () => {
        throw new TypeError("fetch failed");
      });
      expect((yield* makeOpenWaGateway(readText, "openwa.json", down).status()).gateway).toBe(
        "unreachable",
      );
      const denied = vi.fn<typeof fetch>(async () => new Response(null, { status: 403 }));
      expect((yield* makeOpenWaGateway(readText, "openwa.json", denied).status()).gateway).toBe(
        "forbidden",
      );
    }),
  );

  it.effect("treats OpenWA's 400 as no pending QR and as an already started session", () =>
    Effect.gen(function* () {
      const busy = vi.fn<typeof fetch>(async () =>
        Response.json({ message: "Session is already started" }, { status: 400 }),
      );
      const gateway = makeOpenWaGateway(readText, "openwa.json", busy);
      expect(yield* gateway.pairingQr(account)).toEqual({ qrCode: null });
      yield* gateway.start(account);
      expect(busy.mock.calls.map(([url]) => String(url))).toEqual([
        "http://127.0.0.1:2785/api/sessions/2766afda-dc04-4f43-a345-be2c34dbf131/qr",
        "http://127.0.0.1:2785/api/sessions/2766afda-dc04-4f43-a345-be2c34dbf131/start",
      ]);
    }),
  );

  it.effect("requests a pairing code only for the bound number", () =>
    Effect.gen(function* () {
      const transport = vi.fn<typeof fetch>(async () => Response.json({ pairingCode: "ABCD1234" }));
      const gateway = makeOpenWaGateway(readText, "openwa.json", transport);
      const code = yield* gateway.pairingCode(account);
      expect(code).toBe("ABCD1234");
      expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toEqual({
        phoneNumber: "12025550101",
      });
      const stale = yield* Effect.flip(gateway.pairingCode({ ...account, phone: "+12025550199" }));
      expect(stale).toMatchObject({ reason: "wrongAccount" });
      expect(transport).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("reports a start OpenWA refused, such as its session cap", () =>
    Effect.gen(function* () {
      const capped = vi.fn<typeof fetch>(async () =>
        Response.json({ message: "Maximum concurrent sessions reached (1)" }, { status: 400 }),
      );
      const error = yield* Effect.flip(
        makeOpenWaGateway(readText, "openwa.json", capped).start(account),
      );
      expect(error).toMatchObject({ reason: "unavailable" });
    }),
  );

  it.effect("opens the dashboard with a single-session handoff in the URL fragment", () =>
    Effect.gen(function* () {
      const code = "x".repeat(43);
      const transport = vi.fn<typeof fetch>(async () => Response.json({ code }));
      const gateway = makeOpenWaGateway(readText, "openwa.json", transport);
      const dashboard = yield* gateway.dashboard(account);
      expect(dashboard.url).toBe(`http://127.0.0.1:2785/api/auth/session/handoff#${code}`);
      expect(transport.mock.calls[0]?.[1]).toMatchObject({
        method: "POST",
        redirect: "error",
        headers: { "X-API-Key": "client-secret" },
        body: JSON.stringify({ sessionId: file.sessionId }),
      });
      expect(
        yield* Effect.flip(gateway.dashboard({ ...account, sessionId: "changed" })),
      ).toMatchObject({
        reason: "wrongAccount",
      });
      expect(transport).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("refuses a QR that is not an inline image", () =>
    Effect.gen(function* () {
      const remote = vi.fn<typeof fetch>(async () =>
        Response.json({ qrCode: "https://example.test/qr.png" }),
      );
      const error = yield* Effect.flip(
        makeOpenWaGateway(readText, "openwa.json", remote).pairingQr(account),
      );
      expect(error).toMatchObject({ reason: "unavailable" });
    }),
  );
});
